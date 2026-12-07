import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest


LAUNCHER = Path(__file__).resolve().parents[1] / 'run-mushroom-java-survival.sh'


class SurvivalRecorderTests(unittest.TestCase):
    def test_linux_launcher_runs_the_recorder_and_postmortem_from_the_pinned_runtime(self):
        with TemporaryDirectory(prefix='linux runtime ') as temp:
            root = Path(temp).resolve()
            work = root / 'job'
            (work / 'scripts').mkdir(parents=True)
            shutil.copy(LAUNCHER, work / 'scripts')
            runtime = root / 'runtime'
            tools = runtime / 'source/tools/mushroom-bench'
            tools.mkdir(parents=True)
            (tools / 'deep_record.py').write_text(
                'from pathlib import Path\nimport sys\nPath(sys.argv[1], "campaign-progress-view").touch()\n')
            (tools / 'postmortem.py').write_text(
                'from pathlib import Path\nimport sys\nPath(sys.argv[1], "contact-sheet.png").touch()\n')
            (work / 'bridge.jar').touch()
            client = work / 'gradlew'
            client.write_text('#!/bin/sh\nprintf ready > "$MUSHROOM_EXPEDITION_STATUS"\n'
                              'while [ "$(cat "$MUSHROOM_EXPEDITION_STATUS")" = ready ]; do sleep 0.1; done\n')
            node = work / 'node'
            node.write_text('''#!/bin/sh
case "$1" in
  *expedition-supplies.mjs)
    report=${MUSHROOM_EXPEDITION_STATUS%/*}
    for attempt in 1 2 3 4 5 6 7 8 9 10; do
      [ -f "$report/campaign-progress-view" ] && break
      sleep 0.1
    done
    printf 'failed' > "$MUSHROOM_EXPEDITION_STATUS"
    echo '{}'
    ;;
esac
''')
            for program in (client, node):
                program.chmod(0o700)
            env = {**os.environ, 'HOME': str(root), 'MUSHROOM_LINUX_MANIFEST': str(runtime / 'runtime.json'),
                   'MUSHROOM_EXPEDITION_REPORT_ROOT': str(root / 'reports'), 'MUSHROOM_EXPEDITION_NODE': str(node),
                   'MUSHROOM_EXPEDITION_STAGE': 'adoption', 'MUSHROOM_DEEP_DIVE': '1',
                   'MUSHROOM_EXPEDITION_LIVE_VIEW': '1', 'MUSHROOM_EXPEDITION_PRIVATE_RUN': '0'}
            subprocess.run(['sh', 'scripts/run-mushroom-java-survival.sh', 'bridge.jar'], cwd=work,
                           env=env, capture_output=True, text=True, timeout=15)
            report, = (root / 'reports').glob('expedition-survival.*')
            self.assertTrue((report / 'campaign-progress-view').is_file())
            self.assertTrue((report / 'contact-sheet.png').is_file())
            self.assertIn('Archive | Failure contact sheet: contact-sheet.png', (report / 'playtest.log').read_text())
