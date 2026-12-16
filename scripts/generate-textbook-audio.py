#!/usr/bin/env python3
"""Generate vocabulary MP3/OGG files for the active English wordbook.

English terms containing "/" are synthesized one segment at a time, trimmed,
and joined with a short pause so the slash is never sent to TTS.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUTPUT_ROOT = Path(
    os.environ.get("VOCAB_AUDIO_DIR", ROOT / "data" / "vocab-audio")
).expanduser().resolve()
MANIFEST_PATH = OUTPUT_ROOT / "manifest.json"
BUCKET = "en"
VOICE = "en-US-AriaNeural"
RATE = "-12%"
SLASH_HASH_NAMESPACE = "slash-v1:"
SLASH_PAUSE_SECONDS = 0.16
SEGMENT_EDGE_PADDING_SECONDS = 0.04
SILENCE_THRESHOLD = "-45dB"
MP3_SAMPLE_RATE = 24000
MP3_CHANNELS = 1
MP3_BITRATE = "48k"


def fetch_json(url: str):
    request = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "study-audio-generator/1"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read().decode("utf-8"))


def normalize_term(value: str) -> str:
    return str(value or "").strip().lower()


def audio_hash(term: str) -> str:
    normalized = normalize_term(term)
    namespace = SLASH_HASH_NAMESPACE if "/" in normalized else ""
    return hashlib.sha1(
        f"{BUCKET}:{namespace}{normalized}".encode("utf-8")
    ).hexdigest()[:12]


def load_manifest() -> dict:
    if not MANIFEST_PATH.is_file():
        return {"version": 1, "formats": ["mp3", "ogg"], "zh": {}, "en": {}}
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


def select_slash_terms(manifest: dict) -> set[str]:
    return {
        term
        for term in (manifest.get("en") or {})
        if "/" in normalize_term(term)
    }


def spoken_segments(term: str) -> list[str]:
    segments = [
        segment.strip()
        for segment in normalize_term(term).split("/")
        if segment.strip()
    ]
    if not segments:
        raise ValueError(f"词条 {term!r} 没有可朗读片段")
    return segments


def resolve_ffmpeg(explicit: str | None = None) -> str:
    candidate = (
        explicit
        or os.environ.get("FFMPEG_PATH")
        or shutil.which("ffmpeg")
    )
    if not candidate:
        raise RuntimeError("ffmpeg with libmp3lame and libopus support is required")
    return candidate


def build_mp3_merge_command(
    ffmpeg: str,
    segment_paths: list[Path],
    target: Path,
    pause_seconds: float = SLASH_PAUSE_SECONDS,
) -> list[str]:
    if len(segment_paths) < 2:
        raise ValueError("斜杠词条至少需要两个有效片段")
    inputs: list[str] = []
    filters: list[str] = []
    sequence: list[str] = []
    for index, path in enumerate(segment_paths):
        inputs.extend(["-i", str(path)])
        filters.append(
            f"[{index}:a]"
            f"silenceremove=start_periods=1:"
            f"start_threshold={SILENCE_THRESHOLD}:"
            f"start_silence={SEGMENT_EDGE_PADDING_SECONDS},"
            f"areverse,"
            f"silenceremove=start_periods=1:"
            f"start_threshold={SILENCE_THRESHOLD}:"
            f"start_silence={SEGMENT_EDGE_PADDING_SECONDS},"
            f"areverse,asetpts=PTS-STARTPTS[voice{index}]"
        )
        sequence.append(f"[voice{index}]")
        if index < len(segment_paths) - 1:
            filters.append(
                f"anullsrc=r={MP3_SAMPLE_RATE}:cl=mono,"
                f"atrim=duration={pause_seconds},"
                f"asetpts=PTS-STARTPTS[silence{index}]"
            )
            sequence.append(f"[silence{index}]")
    filters.append(
        f"{''.join(sequence)}concat=n={len(sequence)}:v=0:a=1[out]"
    )
    return [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        *inputs,
        "-filter_complex",
        ";".join(filters),
        "-map",
        "[out]",
        "-c:a",
        "libmp3lame",
        "-b:a",
        MP3_BITRATE,
        "-ar",
        str(MP3_SAMPLE_RATE),
        "-ac",
        str(MP3_CHANNELS),
        "-f",
        "mp3",
        str(target),
    ]


def merge_mp3_segments(
    ffmpeg: str,
    segment_paths: list[Path],
    target: Path,
    pause_seconds: float = SLASH_PAUSE_SECONDS,
) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    command = build_mp3_merge_command(
        ffmpeg,
        segment_paths,
        target,
        pause_seconds,
    )
    completed = subprocess.run(
        command,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        check=False,
    )
    if (
        completed.returncode != 0
        or not target.is_file()
        or target.stat().st_size == 0
    ):
        detail = completed.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(detail or "ffmpeg merge failed")


def collect_terms(base_url: str, expected_textbook_id: int | None) -> tuple[int, set[str]]:
    textbooks = fetch_json(f"{base_url}/api/vocab/textbooks?subject=english")
    current_id = int(textbooks.get("currentTextbookId") or 0)
    if not current_id:
        raise RuntimeError("当前没有配置英语词书")
    if expected_textbook_id is not None and current_id != expected_textbook_id:
        raise RuntimeError(
            f"当前英语词书是 {current_id}，不是预期 {expected_textbook_id}"
        )
    terms: set[str] = set()
    page = 1
    while True:
        data = fetch_json(
            f"{base_url}/api/vocab/items?subject=english&scope=textbook"
            f"&includeUnstarted=true&page={page}&pageSize=100"
        )
        for item in data.get("items", []):
            term = normalize_term(item.get("term"))
            if term:
                terms.add(term)
        if not data.get("hasNext"):
            break
        page += 1
    return current_id, terms


async def synthesize_raw_text(
    text: str,
    target: Path,
    semaphore: asyncio.Semaphore,
) -> tuple[str, str | None]:
    async with semaphore:
        import edge_tts

        tmp = target.with_suffix(".mp3.part")
        for attempt in range(1, 5):
            try:
                communicate = edge_tts.Communicate(text, VOICE, rate=RATE)
                await communicate.save(str(tmp))
                if not tmp.is_file() or tmp.stat().st_size == 0:
                    raise RuntimeError("edge-tts produced an empty file")
                tmp.replace(target)
                return "generated", None
            except Exception as exc:
                tmp.unlink(missing_ok=True)
                if attempt == 4:
                    return "failed", f"{text}: {exc}"
                await asyncio.sleep(1.5 * attempt)
        return "failed", f"{text}: unknown error"


async def synthesize_slash_term(
    term: str,
    target: Path,
    semaphore: asyncio.Semaphore,
    ffmpeg: str,
) -> tuple[str, str | None]:
    try:
        segments = spoken_segments(term)
        with tempfile.TemporaryDirectory(prefix="vocab-audio-slash-") as directory:
            part_paths: list[Path] = []
            for index, segment in enumerate(segments):
                part_path = Path(directory) / f"{index}.mp3"
                status, error = await synthesize_raw_text(
                    segment,
                    part_path,
                    semaphore,
                )
                if status != "generated":
                    return "failed", error
                part_paths.append(part_path)
            merged_tmp = target.with_suffix(".mp3.part")
            try:
                merge_mp3_segments(ffmpeg, part_paths, merged_tmp)
                merged_tmp.replace(target)
            finally:
                merged_tmp.unlink(missing_ok=True)
        return "generated", None
    except Exception as exc:
        return "failed", f"{term}: {exc}"


async def synthesize_term(
    term: str,
    target: Path,
    semaphore: asyncio.Semaphore,
    ffmpeg: str,
) -> tuple[str, str | None]:
    normalized = normalize_term(term)
    if "/" in normalized:
        return await synthesize_slash_term(
            normalized,
            target,
            semaphore,
            ffmpeg,
        )
    return await synthesize_raw_text(normalized, target, semaphore)


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url")
    parser.add_argument("--expected-textbook-id", type=int)
    parser.add_argument(
        "--repair-slash-terms",
        action="store_true",
        help="only regenerate English manifest terms containing '/'",
    )
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--concurrency", type=int, default=6)
    parser.add_argument("--ffmpeg")
    args = parser.parse_args()

    if args.repair_slash_terms and args.base_url:
        parser.error("--repair-slash-terms 不能与 --base-url 同时使用")
    if not args.repair_slash_terms and not args.base_url:
        parser.error("未指定 --repair-slash-terms 时必须提供 --base-url")

    manifest = load_manifest()
    if args.repair_slash_terms:
        textbook_id = None
        terms = select_slash_terms(manifest)
    else:
        textbook_id, terms = collect_terms(
            args.base_url.rstrip("/"),
            args.expected_textbook_id,
        )
    try:
        ffmpeg = resolve_ffmpeg(args.ffmpeg)
    except RuntimeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    scope_label = (
        "manifest-slash-terms"
        if args.repair_slash_terms
        else f"textbook={textbook_id}"
    )
    if not terms:
        print(
            f"{scope_label} terms=0 mp3_generated=0 mp3_reused=0 failed=0",
            flush=True,
        )
        return 0

    en = manifest.setdefault("en", {})
    jobs = []
    skipped = 0
    (OUTPUT_ROOT / BUCKET).mkdir(parents=True, exist_ok=True)
    for term in sorted(terms):
        hashed = audio_hash(term)
        target = OUTPUT_ROOT / BUCKET / f"{hashed}.mp3"
        if not args.force and target.is_file() and target.stat().st_size > 0:
            en[term] = hashed
            skipped += 1
            continue
        jobs.append((term, hashed, target))

    generated = 0
    failures: list[str] = []
    if jobs:
        semaphore = asyncio.Semaphore(max(1, args.concurrency))
        async def run_job(term: str, hashed: str, target: Path):
            status, error = await synthesize_term(
                term,
                target,
                semaphore,
                ffmpeg,
            )
            return term, hashed, status, error

        tasks = [
            run_job(term, hashed, target)
            for term, hashed, target in jobs
        ]
        for index, task in enumerate(asyncio.as_completed(tasks), start=1):
            term, hashed, status, error = await task
            if status == "generated":
                en[term] = hashed
                generated += 1
            else:
                failures.append(error or "unknown failure")
            if index % 25 == 0 or index == len(tasks):
                print(
                    f"mp3 progress: {index}/{len(tasks)} "
                    f"(generated={generated} failed={len(failures)})",
                    flush=True,
                )

    manifest["version"] = 1
    manifest["formats"] = ["mp3", "ogg"]
    MANIFEST_PATH.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(
        f"{scope_label} unique_terms={len(terms)} "
        f"mp3_generated={generated} mp3_reused={skipped} "
        f"failed={len(failures)}",
        flush=True,
    )
    for failure in failures[:20]:
        print(f"FAILED {failure}", file=sys.stderr)
    if failures:
        return 1

    converted = subprocess.run(
        [
            sys.executable,
            str(ROOT / "scripts" / "generate-vocab-ogg.py"),
            "--bucket",
            BUCKET,
            "--sample-rate",
            "16000",
            "--concurrency",
            str(max(1, args.concurrency)),
            "--ffmpeg",
            ffmpeg,
            *(["--force"] if args.force else []),
            *(["--only-slash"] if args.repair_slash_terms else []),
        ],
        check=False,
    )
    return converted.returncode


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
