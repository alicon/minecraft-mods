import platform
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest


@unittest.skipUnless(platform.system() == "Darwin", "The window helper requires macOS")
class WindowTest(unittest.TestCase):
    def test_blockintosh_restores_the_configured_profile_and_build_before_play(self):
        source = Path(__file__).resolve().parent
        with TemporaryDirectory() as folder:
            binary = Path(folder) / "test-build-selection"
            subprocess.run([
                "/usr/bin/swiftc", "-parse-as-library", "-D", "MUSHROOM_WINDOW_TEST",
                source / "Window.swift", source / "test-fixtures/BuildSelection.swift", "-o", binary,
            ], check=True, timeout=60)
            subprocess.run([binary], check=True, timeout=10)
