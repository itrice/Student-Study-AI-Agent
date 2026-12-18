from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import tempfile
import unittest
from pathlib import Path


SCRIPT_PATH = (
    Path(__file__).resolve().parent.parent
    / "scripts"
    / "generate-textbook-audio.py"
)


def load_generator():
    spec = importlib.util.spec_from_file_location(
        "generate_textbook_audio",
        SCRIPT_PATH,
    )
    if spec is None or spec.loader is None:
        raise RuntimeError("无法加载英语音频生成脚本")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class SlashTermAudioTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.generator = load_generator()

    def test_split_slash_term_trims_and_ignores_empty_segments(self):
        self.assertEqual(
            self.generator.spoken_segments("a / an"),
            ["a", "an"],
        )
        self.assertEqual(
            self.generator.spoken_segments("a // an /"),
            ["a", "an"],
        )
        with self.assertRaises(ValueError):
            self.generator.spoken_segments(" / ")

    def test_manifest_selection_only_includes_english_slash_terms(self):
        manifest = {
            "zh": {"甲/乙": "zh-hash"},
            "en": {
                "apple": "old-apple",
                "a/an": "old-slash",
                "ok / o.k. / okay": "old-ok",
            },
        }
        self.assertEqual(
            self.generator.select_slash_terms(manifest),
            {"a/an", "ok / o.k. / okay"},
        )

    def test_slash_hash_is_new_and_regular_hash_is_compatible(self):
        regular = self.generator.audio_hash("apple")
        expected_regular = hashlib.sha1(b"en:apple").hexdigest()[:12]
        self.assertEqual(regular, expected_regular)

        old_slash = hashlib.sha1(b"en:a/an").hexdigest()[:12]
        new_slash = self.generator.audio_hash(" a/an ")
        self.assertEqual(new_slash, self.generator.audio_hash("a/an"))
        self.assertNotEqual(new_slash, old_slash)
        self.assertRegex(new_slash, r"^[0-9a-f]{12}$")

    def test_merge_command_keeps_format_and_inserts_short_pause(self):
        paths = [Path("part0.mp3"), Path("part1.mp3"), Path("part2.mp3")]
        command = self.generator.build_mp3_merge_command(
            "ffmpeg",
            paths,
            Path("merged.mp3"),
            0.16,
        )
        joined = " ".join(command)
        self.assertEqual(command.count("-i"), 3)
        self.assertIn("anullsrc=r=24000:cl=mono", joined)
        self.assertEqual(joined.count("atrim=duration=0.16"), 2)
        self.assertEqual(joined.count("silenceremove=start_periods=1"), 6)
        self.assertIn(
            "[voice0][silence0][voice1][silence1][voice2]",
            joined,
        )
        self.assertIn("concat=n=5:v=0:a=1[out]", joined)
        self.assertIn("-b:a 48k", joined)
        self.assertIn("-ar 24000", joined)
        self.assertIn("-ac 1", joined)

    def test_slash_term_sends_only_separate_segments_to_tts(self):
        generator = self.generator
        original_raw = generator.synthesize_raw_text
        original_merge = generator.merge_mp3_segments
        captured: list[str] = []

        async def fake_raw(text, target, semaphore):
            captured.append(text)
            target.write_bytes(f"tts:{text}".encode("utf-8"))
            return "generated", None

        def fake_merge(ffmpeg, part_paths, target, pause_seconds=0.16):
            target.write_bytes(
                b"|".join(path.read_bytes() for path in part_paths)
            )

        generator.synthesize_raw_text = fake_raw
        generator.merge_mp3_segments = fake_merge
        try:
            async def run_case():
                with tempfile.TemporaryDirectory() as directory:
                    target = Path(directory) / "merged.mp3"
                    status, error = await generator.synthesize_term(
                        "a / an",
                        target,
                        asyncio.Semaphore(1),
                        "ffmpeg",
                    )
                    return status, error, target.read_bytes()

            status, error, merged = asyncio.run(run_case())
        finally:
            generator.synthesize_raw_text = original_raw
            generator.merge_mp3_segments = original_merge

        self.assertEqual(status, "generated")
        self.assertIsNone(error)
        self.assertEqual(captured, ["a", "an"])
        self.assertEqual(merged, b"tts:a|tts:an")
        self.assertNotIn("slash", captured)


if __name__ == "__main__":
    unittest.main()
