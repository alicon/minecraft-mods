import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import trial_wake as wake


class TrialWakeTest(unittest.TestCase):
    def test_queue_failure_retries_same_review_then_stays_quiet(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(wake, QA=root, HERE=root, PUBLIC=root, STATE=root / "state"), patch.dict(
                wake.os.environ, CODEX_THREAD_ID="01234567-89ab-cdef-0123-456789abcdef"
            ), patch.object(wake.subprocess, "run") as run:
                (root / "active-profile.json").write_text('{"Harness":"Codex"}')
                wake.register()
                report = root / "bench/runs/public-trial"
                (root / "one.complete.json").write_text(json.dumps({"report": str(report)}))
                reviewed = subprocess.CompletedProcess([], 0, stdout="sheet: test.png")
                run.side_effect = [reviewed, subprocess.CalledProcessError(1, []), reviewed, reviewed]
                with self.assertRaises(subprocess.CalledProcessError):
                    wake.tick()
                wake.register()
                wake.tick()
                self.assertIn("sheet: test.png", run.call_args.args[0][-2])
                wake.tick()
                self.assertEqual(run.call_count, 4)
