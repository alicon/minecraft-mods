import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import MagicMock


SCRIPTS = Path(__file__).resolve().parents[1]
REPO = SCRIPTS.parent


def load_module():
    spec = importlib.util.spec_from_file_location("publish_bedrock_release", SCRIPTS / "publish-bedrock-release.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PublishBedrockReleaseTests(unittest.TestCase):
    def test_build_and_verify_packages_addon_and_writes_sha256(self):
        pub = load_module()
        with tempfile.TemporaryDirectory() as scratch:
            out = Path(scratch)
            meta = pub.build_and_verify("mushroom-the-yorkie", out, repo_root=REPO)
            self.assertTrue(meta["addon"].is_file())
            self.assertTrue(meta["checksum_file"].is_file())
            checksum_line = meta["checksum_file"].read_text(encoding="utf-8").strip()
            self.assertEqual(checksum_line, f"{meta['addon_sha256']}  {meta['addon'].name}")
            self.assertEqual(meta["checks"], ["manifest-validation"])

    def test_build_and_verify_rejects_mismatched_bds_sha256(self):
        pub = load_module()
        with tempfile.TemporaryDirectory() as scratch:
            out = Path(scratch)
            fake_bds = out / "bedrock-server.zip"
            fake_bds.write_bytes(b"not-a-real-server")
            with self.assertRaisesRegex(ValueError, "BDS archive SHA-256 mismatch"):
                pub.build_and_verify(
                    "narwhal-together", out, repo_root=REPO,
                    server_zip=fake_bds, server_sha256="0" * 64,
                )

    def test_build_and_verify_runs_bds_smoke_with_companions(self):
        pub = load_module()
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append(cmd)
            return subprocess.CompletedProcess(cmd, 0)

        with tempfile.TemporaryDirectory() as scratch:
            out = Path(scratch)
            fake_bds = out / "bedrock-server-1.26.70.3.zip"
            fake_bds.write_bytes(b"fake-bds")
            digest = pub.sha256_file(fake_bds)
            meta = pub.build_and_verify(
                "mushroom-the-yorkie", out, repo_root=REPO,
                server_zip=fake_bds, server_sha256=digest, run=fake_run,
            )
            self.assertEqual(len(calls), 1)
            self.assertIn("smoke-mushroom-bedrock.py", calls[0][2])
            self.assertIn("--verify-expedition-travel", calls[0])
            self.assertIn("--verify-boat", calls[0])
            self.assertEqual(calls[0].count("--with-addon"), 2)
            self.assertEqual(meta["bds"]["archive"], fake_bds.name)

    def test_publish_release_creates_new_prerelease_when_tag_missing(self):
        pub = load_module()
        commands = []

        def fake_run(cmd, **kwargs):
            commands.append(cmd)
            if cmd[:3] == ["gh", "release", "view"]:
                return subprocess.CompletedProcess(cmd, 1)
            return subprocess.CompletedProcess(cmd, 0)

        with tempfile.TemporaryDirectory() as scratch:
            out = Path(scratch)
            meta = pub.build_and_verify("cops-and-robbers", out, repo_root=REPO)
            result = pub.publish_release(
                meta, revision="a" * 40, channel="prerelease", gh="gh", run=fake_run
            )
            self.assertEqual(result["tag"], f"cops-and-robbers-bedrock-v{meta['version']}")
            self.assertEqual(commands[1][:4], ["gh", "release", "create", result["tag"]])
            self.assertIn("--prerelease", commands[1])
            self.assertIn("a" * 40, commands[1])

    def test_publish_release_edits_and_clobbers_when_tag_exists(self):
        pub = load_module()
        commands = []

        def fake_run(cmd, **kwargs):
            commands.append(cmd)
            return subprocess.CompletedProcess(cmd, 0)

        with tempfile.TemporaryDirectory() as scratch:
            out = Path(scratch)
            meta = pub.build_and_verify("narwhal-together", out, repo_root=REPO)
            result = pub.publish_release(
                meta, revision="b" * 40, channel="release", tag="narwhal-together-bedrock-v0.1.2",
                gh="gh", run=fake_run,
            )
            self.assertEqual(commands[1][:4], ["gh", "release", "edit", "narwhal-together-bedrock-v0.1.2"])
            self.assertIn("--prerelease=false", commands[1])
            self.assertEqual(commands[2][:4], ["gh", "release", "upload", "narwhal-together-bedrock-v0.1.2"])
            self.assertIn("--clobber", commands[2])

    def test_dry_run_skips_github_calls(self):
        pub = load_module()
        runner = MagicMock()
        with tempfile.TemporaryDirectory() as scratch:
            out = Path(scratch)
            meta = pub.build_and_verify("mushroom-the-yorkie", out, repo_root=REPO)
            result = pub.publish_release(meta, revision="c" * 40, dry_run=True, run=runner)
            runner.assert_not_called()
            self.assertTrue(result["dry_run"])
            self.assertIn(meta["addon_sha256"], result["notes"])

    def test_publish_bedrock_workflow_uses_pinned_bds_and_publisher_script(self):
        import sys
        sys.path.insert(0, str(SCRIPTS))
        from bedrock_smoke import PINNED_BDS_ARCHIVE, PINNED_BDS_SHA256

        workflow = (REPO / ".github/workflows/publish-bedrock.yml").read_text(encoding="utf-8")
        self.assertIn("scripts/publish-bedrock-release.py", workflow)
        self.assertIn("npm --prefix tools/bedrock ci", workflow)
        self.assertIn(PINNED_BDS_ARCHIVE, workflow)
        self.assertIn(PINNED_BDS_SHA256, workflow)
        self.assertIn("workflow_dispatch:", workflow)


if __name__ == "__main__":
    unittest.main()
