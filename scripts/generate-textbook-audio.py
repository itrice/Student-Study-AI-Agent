#!/usr/bin/env python3
"""Generate vocabulary MP3/OGG files for the active English wordbook."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

import edge_tts

ROOT = Path(__file__).resolve().parent.parent
OUTPUT_ROOT = Path(
    os.environ.get("VOCAB_AUDIO_DIR", ROOT / "data" / "vocab-audio")
).expanduser().resolve()
MANIFEST_PATH = OUTPUT_ROOT / "manifest.json"
BUCKET = "en"
VOICE = "en-US-AriaNeural"
RATE = "-12%"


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
    return hashlib.sha1(f"{BUCKET}:{term}".encode("utf-8")).hexdigest()[:12]


def load_manifest() -> dict:
    if not MANIFEST_PATH.is_file():
        return {"version": 1, "formats": ["mp3", "ogg"], "zh": {}, "en": {}}
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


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


async def synthesize_one(
    term: str,
    target: Path,
    semaphore: asyncio.Semaphore,
) -> tuple[str, str | None]:
    async with semaphore:
        tmp = target.with_suffix(".mp3.part")
        for attempt in range(1, 5):
            try:
                communicate = edge_tts.Communicate(term, VOICE, rate=RATE)
                await communicate.save(str(tmp))
                if not tmp.is_file() or tmp.stat().st_size == 0:
                    raise RuntimeError("edge-tts produced an empty file")
                tmp.replace(target)
                return "generated", None
            except Exception as exc:
                tmp.unlink(missing_ok=True)
                if attempt == 4:
                    return "failed", f"{term}: {exc}"
                await asyncio.sleep(1.5 * attempt)
        return "failed", f"{term}: unknown error"


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--expected-textbook-id", type=int)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--concurrency", type=int, default=6)
    args = parser.parse_args()

    base_url = args.base_url.rstrip("/")
    textbook_id, terms = collect_terms(base_url, args.expected_textbook_id)
    manifest = load_manifest()
    en = manifest.setdefault("en", {})
    jobs = []
    skipped = 0
    (OUTPUT_ROOT / BUCKET).mkdir(parents=True, exist_ok=True)
    for term in sorted(terms):
        hashed = audio_hash(term)
        en[term] = hashed
        target = OUTPUT_ROOT / BUCKET / f"{hashed}.mp3"
        if not args.force and target.is_file() and target.stat().st_size > 0:
            skipped += 1
            continue
        jobs.append((term, target))

    generated = 0
    failures: list[str] = []
    if jobs:
        semaphore = asyncio.Semaphore(max(1, args.concurrency))
        tasks = [
            synthesize_one(term, target, semaphore)
            for term, target in jobs
        ]
        for index, task in enumerate(asyncio.as_completed(tasks), start=1):
            status, error = await task
            if status == "generated":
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
        f"textbook={textbook_id} unique_terms={len(terms)} "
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
        ],
        check=False,
    )
    return converted.returncode


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
