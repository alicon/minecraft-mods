import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


@unittest.skipUnless(sys.platform.startswith("linux"), "requires the disposable Linux server tools")
class LaneServerRetention(unittest.TestCase):
    def test_keeps_newest_owned_copies_across_scenarios(self):
        script = Path(__file__).with_name("lane_server.sh").read_text()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            runs = root / "runs"
            runs.mkdir()
            (root / "causeway-template" / "worlds").mkdir(parents=True)
            prior = []
            for index, scenario in enumerate(("companion-stay", "companion-feed", "causeway") * 4):
                name = f"supervised-{scenario}-20261202T1700{index:02d}000000Z"
                previous = runs / name
                previous.mkdir()
                marker = previous / ".lane-copy"
                marker.touch()
                os.utime(marker, (1000 + index, 1000 + index))
                prior.append(name)
            unowned = "supervised-companion-stay-20261202T170159000000Z"
            (runs / unowned).mkdir()

            # Keep the launcher and pruning path intact, with sandbox paths
            # and a stub for the network check and final BDS process.
            executable = root / "bin"
            executable.mkdir()
            discovery = executable / "ss"
            discovery.write_text("#!/bin/sh\nexit 0\n")
            discovery.chmod(0o755)
            script = script.replace('root="$HOME/.local/share/MushroomQA/switch-lane"', f'root="{root}"')
            launcher, separator, _ = script.partition("\nexec timeout --signal")
            self.assertTrue(separator)
            isolated = root / "lane-test.sh"
            isolated.write_text(launcher + "\nexit 0\n")
            current = "supervised-causeway-20261202T170130000000Z"
            env = {**os.environ, "SSH_ORIGINAL_COMMAND": current, "PATH": f"{executable}:{os.environ['PATH']}"}
            subprocess.run(["bash", str(isolated)], env=env, check=True, timeout=10)

            self.assertEqual({path.name for path in runs.iterdir()}, {*prior[-7:], current, unowned})


if __name__ == "__main__":
    unittest.main()
