"""2IFROE left a crashed integrated server parked until the 45 minute limit."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Event
import unittest
from unittest.mock import Mock, patch

import linux_job
import results
import worker


REPORT = """---- Minecraft Crash Report ----
// Interrupted during chunk generation.

Time: 2026-12-22 21:17:10
Description: Exception generating new chunk

java.lang.NullPointerException: Cannot invoke "net.minecraft.world.level.MoonPhase.index()" because "moonPhase" is null
    at net.minecraft.server.level.ServerLevel.getMoonBrightness(ServerLevel.java:705)

-- System Details --
Details:
    Minecraft Version: 1.21.11
"""
PASS = {'status': 'finished', 'log_markers': ['Benchmark native | Expedition Survival adoption reopened:']}


class NativeCrashTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.report = self.root / 'expedition-survival.2IFROE'
        self.report.mkdir()
        self.game = self.report / 'game.log'
        (self.report / 'status').write_text('failed')
        (self.report / 'controller.log').write_text('Error: Native bridge movement unavailable: action still running')

    def test_report_explains_the_lost_bridge_even_after_a_timeout(self):
        self.game.write_text('Starting\n' + REPORT)
        for expired in (False, True):
            outcome, message = results.classify(self.report, PASS, 143, expired)
            self.assertEqual(outcome, 'fail-harness')
            self.assertIn('Exception generating new chunk', message)
            self.assertIn('MoonPhase.index()', message)
        (self.report / 'mushroom-invariant-violation').write_text('Dog lost its owner')
        self.assertEqual(results.classify(self.report, PASS, 143, True), ('fail-mushroom', 'Dog lost its owner'))

    def test_normal_log_errors_and_other_reports_do_not_stop_a_live_client(self):
        self.game.write_text('[Render thread/ERROR] Failed to open OpenAL device\n[CHAT] ' + REPORT)
        self.assertFalse(results.crashed_client(self.root))
        self.game.write_text(REPORT.split('-- System Details --')[0])
        self.assertFalse(results.crashed_client(self.root))
        self.game.write_text(REPORT)
        self.assertTrue(results.crashed_client(self.root))
        (self.root / 'expedition-survival.second').mkdir()
        self.assertFalse(results.crashed_client(self.root))

    def test_client_without_a_window_is_a_harness_failure_not_a_timeout(self):
        # Trial 7hvDCH: GLX refused a context on the Linux display and the client waited 22 minutes.
        self.game.write_text('press enter to continue [07:14:01] [Render thread/WARN] (Minecraft) Failed to create window: \n\n'
                             'com.mojang.blaze3d.platform.Window$WindowInitFailed: GLFW error 65543: GLX: Failed to create context\n')
        self.assertTrue(results.crashed_client(self.root))
        outcome, message = results.classify(self.report, PASS, 143, True)
        self.assertEqual(outcome, 'fail-harness')
        self.assertIn('could not open a window', message)

    def test_mac_uses_normal_close_grace_instead_of_the_deadline(self):
        source = self.root / 'source'
        source.mkdir()
        root = self.root / 'trial'
        game = Mock(pid=1001)

        def wait(timeout):
            if timeout == 1:
                target = root / self.report.name
                target.mkdir()
                (target / 'status').write_text('failed')
                (target / 'game.log').write_text(REPORT)
                raise subprocess.TimeoutExpired('native', timeout)
            self.assertEqual(timeout, worker.CLOSE_GRACE_SECONDS)
            return 143

        game.wait.side_effect = wait
        segment = {'stage': 'adoption', 'max_ticks': 26000, 'pass': PASS, 'start': {'origin': 'natural'}}
        with patch('worker.subprocess.Popen', return_value=game), patch('worker.legacy_debug_view'), \
                patch('worker.hud_debug_value', return_value='1'), patch('worker.stop_group') as force:
            trial = worker.launch_trial(self.root / 'mac-runtime', self.root / 'bridge.jar', 'a' * 40, source,
                                        root, segment, ('seed-1', 1, None), 0, Mock(), 20, Event())
        force.assert_not_called()
        self.assertEqual(trial['outcome'], 'fail-harness')
        self.assertFalse(trial['timed_out'])
        self.assertIn('MoonPhase.index()', trial['category'])
        stop = json.loads((root / self.report.name / 'benchmark-stop.json').read_text())
        self.assertEqual((stop['reason'], stop['method']), ('minecraft-crash', 'launcher-exit'))

    def test_linux_closes_a_stalled_process_group_after_the_report_and_keeps_the_save(self):
        # Run the real wait and signal code against an isolated launcher, with no Minecraft process.
        program = """
import json
from pathlib import Path
import subprocess
import signal, sys, time
def close(*_):
    Path("saved-world").mkdir()
    Path("saved-world/level.dat").write_bytes(b"closed")
    sys.exit(143)
signal.signal(signal.SIGTERM, close)
Path('game.log').write_text(sys.argv[1])
time.sleep(10)
"""
        with patch.object(linux_job, 'CRASH_POLL_SECONDS', 0.1, create=True):
            with (self.root / 'launcher.log').open('wb') as log:
                code, expired = linux_job.wait_for_launcher(
                    [sys.executable, '-c', program, REPORT], self.report,
                    {'MUSHROOM_EXPEDITION_REPORT_ROOT': str(self.root)}, log, 2)
        self.assertEqual((code, expired), (143, False))
        self.assertEqual((self.report / 'saved-world/level.dat').read_bytes(), b'closed')
        self.assertEqual(self.game.read_text(), REPORT)
