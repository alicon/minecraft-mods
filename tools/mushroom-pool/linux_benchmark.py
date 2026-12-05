"""Talk to the bare-metal Linux benchmark executor from the existing pool."""

import json
from pathlib import Path, PurePosixPath
import re
import shlex
import subprocess


def launch_budget(sample, slots, leases, settings):
    if not sample.get('disk_admission'):
        return 0
    reserve = settings.get('reserve_gib', 6.5)
    startup = settings.get('startup_gib', 2.5)
    if not 0 < startup or not 0 <= reserve:
        raise ValueError('Linux benchmark memory admission requires a positive startup budget')
    available = sample['available_bytes'] / 1024**3
    running = sample['bench_active_count']
    starting = sample['starting_count']
    pending = max(0, leases - running - starting)
    return max(0, min(slots - running - starting - pending,
                      int((available - reserve) // startup) - starting - pending))


class LinuxBenchmark:
    def __init__(self, settings):
        required = {'bench_root', 'host', 'user', 'host_key_alias', 'known_hosts', 'identity'}
        if not isinstance(settings, dict) or not required <= settings.keys():
            raise ValueError('Linux benchmark SSH configuration is incomplete')
        root = PurePosixPath(settings['bench_root'])
        if not root.is_absolute() or '..' in root.parts:
            raise ValueError('Linux bench_root must identify its installed workspace')
        self.root = root
        self.runner = root / 'runner/tools/mushroom-bench/linux_job.py'
        host = settings['host']
        user = settings['user']
        alias = settings['host_key_alias']
        if not all(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*', item) for item in (host, user, alias)):
            raise ValueError('Invalid configured Linux benchmark SSH destination')
        known_hosts = Path(settings['known_hosts']).expanduser()
        identity = Path(settings['identity']).expanduser()
        self.ssh = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5',
                    '-o', 'ControlMaster=auto', '-o', 'ControlPersist=30',
                    '-o', f'ControlPath={identity.parent}/qa-linux-%C',
                    '-o', f'HostKeyAlias={alias}', '-o', f'UserKnownHostsFile={known_hosts}',
                    '-o', 'IdentitiesOnly=yes', '-i', str(identity), f'{user}@{host}']
        self.user = user

    def command(self, *arguments, payload=None, stdin=None, stdout=subprocess.PIPE, timeout=20):
        return subprocess.run([*self.ssh, shlex.join(map(str, arguments))], input=payload, stdin=stdin, stdout=stdout,
                              stderr=subprocess.PIPE, check=True, timeout=timeout).stdout

    def worker(self, operation, *arguments, inputs=None, timeout=20):
        payload = json.dumps(inputs).encode() if inputs is not None else None
        result = self.command('/usr/bin/python3', '-B', self.runner, self.root, operation, *arguments,
                              payload=payload, timeout=timeout)
        return json.loads(result)
