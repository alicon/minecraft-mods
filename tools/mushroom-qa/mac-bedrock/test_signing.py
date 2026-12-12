from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import install


class SigningTest(unittest.TestCase):
    def test_change_identity_once_then_keep_it_on_unattended_updates(self):
        with TemporaryDirectory() as folder, patch.object(install, 'run') as run:
            home = Path(folder)
            source = home / 'Window.swift'
            source.write_text('original')
            install.install_app(source, home)
            install.install_app(source, home, signing_identity='Apple Development:')
            install.install_app(source, home)
            source.write_text('new build')
            install.install_app(source, home)
            signing = [call.args[3] for call in run.call_args_list if '--sign' in call.args]
            self.assertEqual(signing, ['-', 'Apple Development:', 'Apple Development:'])
            self.assertEqual(sum('--verify' in call.args for call in run.call_args_list), 3)

    def test_failed_signature_check_preserves_the_installed_helper_and_its_identity(self):
        with TemporaryDirectory() as folder, patch.object(install, 'run') as run:
            home = Path(folder)
            source = home / 'Window.swift'
            source.write_text('first')
            install.install_app(source, home, signing_identity='First')
            app = home / (install.APP + '.app')
            original = app.stat().st_ino
            stamp = home / 'window-source-sha256'
            digest = stamp.read_text()
            source.write_text('new build')
            run.side_effect = [None, None, subprocess.CalledProcessError(1, 'codesign')]
            with self.assertRaises(subprocess.CalledProcessError):
                install.install_app(source, home, signing_identity='Second')
            self.assertEqual(app.stat().st_ino, original)
            self.assertEqual(stamp.read_text(), digest)
            self.assertEqual((home / 'window-signing-identity').read_text(), 'First')
