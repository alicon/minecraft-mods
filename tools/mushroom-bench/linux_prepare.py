"""Build a reusable native Linux benchmark runtime from an exact pool archive."""

import argparse
from contextlib import contextmanager, suppress
import fcntl
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from fixtures import read_json, sha256, unpack, write_json
from linux_storage import RETENTION_TARGET_PERCENT, reuse_mapped_jars, sweep, volume_has_room


@contextmanager
def source_archive(bench, archive):
    if archive != Path('-'):
        yield archive.resolve()
        return
    # The kernel releases this private inode even if the SSH session or prepare process dies.
    # Reopen via procfs so digest verification and ZIP extraction each start at offset zero.
    with tempfile.TemporaryFile(dir=bench) as staged:
        shutil.copyfileobj(sys.stdin.buffer, staged)
        staged.flush()
        yield Path('/proc/self/fd') / str(staged.fileno())


def prepare(bench, archive, revision, archive_digest, bridge, bridge_digest, node, node_digest,
            baritone=None, baritone_digest=None):
    if not re.fullmatch(r'[a-f0-9]{40}', revision):
        raise ValueError('Linux runtime preparation requires an exact source revision')
    for path, expected in ((archive, archive_digest), (bridge, bridge_digest), (node, node_digest)):
        if sha256(path) != expected:
            raise ValueError(f'Linux runtime input failed its digest check: {path}')
    if not volume_has_room(bench, RETENTION_TARGET_PERCENT) and not sweep(bench):
        raise ValueError('Linux benchmark admission is paused at 85% disk usage')
    directory = bench / 'runtime' / revision
    directory.mkdir(parents=True, exist_ok=True)
    installer = Path(__file__).with_name('linux-runtime.init.gradle').resolve()
    expected = {'revision': revision, 'archive_sha256': archive_digest,
                'bridge': str(bridge), 'bridge_sha256': bridge_digest, 'node': str(node),
                'node_sha256': node_digest, 'exporter_sha256': sha256(installer)}
    extra = []
    if baritone is not None:
        if sha256(baritone) != baritone_digest:
            raise ValueError('Linux Baritone artifact failed its digest check')
        expected.update(baritone=str(baritone), baritone_sha256=baritone_digest)
        extra = [f'-Pyorkie_expedition_baritone_jar={baritone}', '-Pyorkie_expedition_baritone_bridge_port=42971']
    final = directory / 'runtime.json'
    pending = directory / 'runtime.pending.json'
    with (directory / 'build.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if final.is_file():
            existing = read_json(final)
            if all(existing.get(key) == value for key, value in expected.items()):
                pending.unlink(missing_ok=True)
                return final
            raise ValueError('A different input set already owns this Linux runtime revision')
        subprocess.run([str(node), '-e', 'if (typeof Map.groupBy !== "function") process.exit(1)'], check=True)
        source = directory / 'source'
        source.mkdir(exist_ok=True)
        unpack(archive, archive_digest, source, revision)
        pending.unlink(missing_ok=True)
        env = {**os.environ, 'GRADLE_USER_HOME': str(bench/'gradle'),
               'MUSHROOM_LINUX_RUNTIME_MANIFEST': str(pending)}
        subprocess.run(['./gradlew', '--no-daemon', '-Dfabric.loom.ci=true', '--console=plain', '--max-workers=4',
                        '--init-script', str(installer), ':mushroom-the-yorkie:runClientGameTest',
                        '-Pclient_game_tests', '-Pyorkie_expedition_survival',
                        f'-Pyorkie_expedition_agent_jar={bridge}', *extra], cwd=source, env=env, check=True)
        spec = read_json(pending)
        if spec['bridge'] != str(bridge) or '-Dmushroom.expedition.survivalTest=true' not in spec['jvm']:
            raise ValueError('The exported JVM specification is missing the pinned Survival bridge or test')
        if any(not Path(path).is_file() for path in spec['classpath'] if path.endswith('.jar')):
            raise ValueError('The exported Linux runtime has a missing dependency')
        write_json(final, {**spec, **expected})
        pending.unlink()
        with suppress(OSError):
            reuse_mapped_jars(bench, directory, spec['classpath'])
    return final


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bench', type=Path)
    parser.add_argument('--revision', required=True)
    for name in ('archive', 'bridge', 'node'):
        parser.add_argument(f'--{name}', type=Path, required=True)
        parser.add_argument(f'--{name}-sha256', required=True)
    parser.add_argument('--baritone', type=Path)
    parser.add_argument('--baritone-sha256')
    args = parser.parse_args()
    with source_archive(args.bench, args.archive) as archive:
        print(prepare(args.bench.resolve(), archive, args.revision, args.archive_sha256,
                      args.bridge.resolve(), args.bridge_sha256, args.node.resolve(), args.node_sha256,
                      args.baritone.resolve() if args.baritone else None, args.baritone_sha256))
