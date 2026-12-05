"""Retain scored Mac benchmark evidence while removing disposable work."""

from contextlib import suppress
import fcntl
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import time

from fixtures import now, read_json

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-pool'))
from mac_disk import mac_disk_has_room, volume_has_room  # noqa: E402

MAC_WORKSPACE = Path('/private/tmp') if Path('/private/tmp').is_dir() else Path(tempfile.gettempdir())


def mac_launcher_alive(pid):
    probe = subprocess.run(['/bin/ps', '-p', str(pid), '-o', 'pgid=', '-o', 'stat=', '-o', 'command='],
                           capture_output=True, text=True, check=False)
    if probe.returncode:
        return False
    fields = probe.stdout.strip().split(maxsplit=2)
    return (len(fields) == 3 and fields[0] == str(pid) and not fields[1].startswith('Z')
            and 'scripts/run-mushroom-java-survival.sh' in fields[2])


def mac_trial_disk_has_room(qa_home):
    return mac_disk_has_room(qa_home, MAC_WORKSPACE)


def discard_mac_fixture_copy(root, result, log_path):
    """Remove the verified disposable input copy after the score is durable."""
    if result.get('host') != 'mac' or type(result.get('returncode')) is not int or not result.get('fixture_sha256'):
        return
    copy = root / 'fixture-world'
    if copy.is_symlink() or not copy.is_dir():
        return
    try:
        manifest = read_json(root / 'restore.json')
        if not isinstance(manifest, dict) or manifest.get('source') != str(copy.resolve()):
            return
        request = read_json(root / 'launch.json')
        pid = request.get('pid') if isinstance(request, dict) else None
        if type(pid) is not int or pid <= 1 or mac_launcher_alive(pid):
            return
        removed_bytes = 0
        # copytree preserves directory modes from the read-only fixture.
        for _, _, files, directory in os.fwalk(copy):
            mode = stat.S_IMODE(os.fstat(directory).st_mode)
            if not mode & stat.S_IWUSR:
                os.fchmod(directory, mode | stat.S_IWUSR)
            for file in files:
                removed_bytes += os.stat(file, dir_fd=directory, follow_symlinks=False).st_size
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open('a', encoding='utf-8') as log:
            shutil.rmtree(copy)
            log.write(json.dumps({'at': now(), 'removed': str(copy), 'logical_bytes': removed_bytes,
                                  'report': result.get('report'), 'fixture_sha256': result['fixture_sha256']}) + '\n')
    except (OSError, ValueError) as error:
        print(f'Mac fixture cleanup skipped for {root}: {error}', file=sys.stderr, flush=True)


def scored_mac_copies(qa_home):
    """Yield archived Mac input copies in order of their native launch time."""
    copies = {}
    bench = qa_home / 'bench'
    ladders = (bench / 'ladders/mac').glob('v[0-9]*')
    for lane in (bench, qa_home / 'knowledge/replays', *ladders):
        runs = (lane / 'runs').resolve()
        for receipt in (lane / 'results').glob('*/*.json'):
            with suppress(OSError, ValueError, TypeError, KeyError, AttributeError):
                for segment in read_json(receipt).get('segments', {}).values():
                    for row in segment['runs']:
                        if row.get('host') != 'mac' or type(row.get('returncode')) is not int:
                            continue
                        report = Path(row['report']).resolve()
                        root = report.parent
                        if (report.name.startswith('expedition-survival.') and root.is_relative_to(runs)
                                and len(root.relative_to(runs).parts) == 4 and (root / 'fixture-world').is_dir()):
                            copies[root] = (root.joinpath('launch.json').stat().st_mtime_ns, row)
    return sorted(copies.items(), key=lambda pair: (pair[1][0], pair[0]))


def make_room_for_mac_trial(qa_home):
    if mac_trial_disk_has_room(qa_home):
        return True
    if os.stat(qa_home).st_dev != os.stat(MAC_WORKSPACE).st_dev and volume_has_room(qa_home):
        return False
    bench = qa_home / 'bench'
    bench.mkdir(parents=True, exist_ok=True)
    with (bench / 'retention.lock').open('a+') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return False
        lock.seek(0)
        if lock.read() and time.time() - os.fstat(lock.fileno()).st_mtime < 15:
            return mac_trial_disk_has_room(qa_home)
        lock.seek(0)
        lock.truncate()
        lock.write('sweep\n')
        lock.flush()
        for root, (_, row) in scored_mac_copies(qa_home):
            if mac_trial_disk_has_room(qa_home):
                break
            discard_mac_fixture_copy(root, row, bench / 'retention.jsonl')
    return mac_trial_disk_has_room(qa_home)
