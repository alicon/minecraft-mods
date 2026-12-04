import base64
from pathlib import Path
import shutil
import subprocess
import unittest

from windows_ssh import LEGACY_LOADERS, legacy_reaper_script, powershell_stdin, shared_connection


class WindowsSshTests(unittest.TestCase):
    def test_powershell_payload_is_length_prefixed_and_wait_is_bounded(self):
        source = "[Console]::WriteLine('Mushroom')"
        encoded, payload = powershell_stdin(source, timeout_ms=1500)
        bootstrap = base64.b64decode(encoded).decode('utf-16le')
        self.assertEqual(base64.b64decode(payload).decode('utf-8'), source)
        self.assertIn(f'[byte[]]::new({len(payload)})', bootstrap)
        self.assertIn('1500 - $elapsed.ElapsedMilliseconds', bootstrap)
        self.assertIn('$pipe.Dispose()', bootstrap)
        self.assertNotIn('ReadToEnd', bootstrap)

    def test_secret_only_travels_over_stdin(self):
        secret = 'a fake test credential'
        encoded, payload = powershell_stdin('Write-Output alive', secret=secret)
        self.assertEqual(payload, secret.encode())
        self.assertNotIn(secret, base64.b64decode(encoded).decode('utf-16le'))

    def test_connection_options_keep_the_destination_last(self):
        command = ['/usr/bin/ssh', '-o', 'BatchMode=yes', 'test-host']
        result = shared_connection(command)
        self.assertEqual(result[-1], command[-1])
        self.assertIn('ControlMaster=auto', result)
        self.assertIn('ControlPersist=45', result)
        self.assertIn('BatchMode=yes', result)

    def test_reaper_matches_only_exact_legacy_loaders_and_checks_identity(self):
        source = legacy_reaper_script()
        for loader in LEGACY_LOADERS:
            self.assertIn(base64.b64encode(loader.encode('utf-16le')).decode(), source)
        self.assertIn('TotalMinutes -lt 30', source)
        self.assertIn('GetOwner', source)
        self.assertIn('$current.CreationDate -ne $item.CreationDate', source)
        fresh, _ = powershell_stdin("Write-Output 'not legacy'")
        self.assertNotIn(fresh, source)

    @unittest.skipUnless(shutil.which('pwsh'), 'PowerShell is needed for the process-tree check')
    def test_session_reaper_preserves_protected_process_trees(self):
        fixture = Path(__file__).with_name('test_windows_sshd_reaper.ps1')
        subprocess.run(['pwsh', '-NoProfile', '-NonInteractive', '-File', str(fixture)],
                       check=True, timeout=30)
