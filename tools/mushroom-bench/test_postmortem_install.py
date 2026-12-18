"""Exercise each minimal postmortem installation without modules from the checkout."""

from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


TOOLS = Path(__file__).resolve().parents[1]


class PostmortemInstallTest(unittest.TestCase):
    def test_standalone_imports(self):
        for script in ('mushroom-dojo/linux-dojo.sh', 'mushroom-tight-loop/install.sh'):
            with self.subTest(script=script), TemporaryDirectory() as tmp:
                script = TOOLS / script
                folder = Path(tmp) / 'tools/mushroom-bench'
                folder.mkdir(parents=True)
                shell = 'sh' if script.name == 'linux-dojo.sh' else 'zsh'
                if not shutil.which(shell):
                    continue
                source = script.read_text()
                if shell == 'sh':
                    start = source.index('if [ -f "$SRC/tools/mushroom-bench/postmortem.py"')
                    command = source[start:source.index('\nfi\n', start) + 3]
                else:
                    start = source.index('mkdir -p "$app/bench"')
                    command = source[start:source.index('/usr/bin/swiftc', start)]
                subprocess.run([shell, '-ec', command], check=True, env={
                    'src': str(script.parent), 'SRC': str(TOOLS.parent), 'WORK': tmp,
                    'app': tmp, 'PATH': '/bin:/usr/bin',
                })
                installed = folder if shell == 'sh' else Path(tmp) / 'bench'
                subprocess.run([sys.executable, '-I', '-c',
                                'import sys; sys.path.insert(0,sys.argv[1]); import postmortem',
                                str(installed)], cwd=tmp, check=True)
