"""Build a reusable native Linux benchmark runtime from an exact pool archive."""

import argparse
import fcntl
import os
from pathlib import Path
import re
import subprocess

from fixtures import read_json, sha256, write_json
from linux_storage import linux_disk_has_room
from worker import unpack


def prepare(bench, archive, revision, archive_digest, bridge, bridge_digest, node, node_digest):
    if not re.fullmatch(r'[a-f0-9]{40}', revision):
        raise ValueError('Linux runtime preparation requires an exact source revision')
    for path, expected in ((archive, archive_digest), (bridge, bridge_digest), (node, node_digest)):
        if sha256(path) != expected:
            raise ValueError(f'Linux runtime input failed its digest check: {path}')
    if not linux_disk_has_room(bench):
        raise ValueError('Linux benchmark admission is paused at 85% disk usage')
    directory = bench / 'runtime' / revision
    directory.mkdir(parents=True, exist_ok=True)
    installer = Path(__file__).with_name('linux-runtime.init.gradle').resolve()
    expected = {'revision': revision, 'archive_sha256': archive_digest,
                'bridge': str(bridge), 'bridge_sha256': bridge_digest, 'node': str(node),
                'node_sha256': node_digest, 'exporter_sha256': sha256(installer)}
    final = directory / 'runtime.json'
    with (directory / 'build.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if final.is_file():
            existing = read_json(final)
            if all(existing.get(key) == value for key, value in expected.items()):
                return final
            raise ValueError('A different input set already owns this Linux runtime revision')
        subprocess.run([str(node), '-e', 'if (typeof Map.groupBy !== "function") process.exit(1)'], check=True)
        source = directory / 'source'
        source.mkdir(exist_ok=True)
        unpack(archive, archive_digest, source, revision)
        pending = directory / 'runtime.pending.json'
        pending.unlink(missing_ok=True)
        env = {**os.environ, 'GRADLE_USER_HOME': str(bench/'gradle'),
               'MUSHROOM_LINUX_RUNTIME_MANIFEST': str(pending)}
        subprocess.run(['./gradlew', '--no-daemon', '--console=plain', '--max-workers=4',
                        '--init-script', str(installer), ':mushroom-the-yorkie:runClientGameTest',
                        '-Pclient_game_tests', '-Pyorkie_expedition_survival',
                        f'-Pyorkie_expedition_agent_jar={bridge}'], cwd=source, env=env, check=True)
        spec = read_json(pending)
        if spec['bridge'] != str(bridge) or '-Dmushroom.expedition.survivalTest=true' not in spec['jvm']:
            raise ValueError('The exported JVM specification is missing the pinned Survival bridge or test')
        if any(not Path(path).is_file() for path in spec['classpath'] if path.endswith('.jar')):
            raise ValueError('The exported Linux runtime has a missing dependency')
        write_json(final, {**spec, **expected})
        pending.unlink()
    return final


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bench', type=Path)
    parser.add_argument('--revision', required=True)
    for name in ('archive', 'bridge', 'node'):
        parser.add_argument(f'--{name}', type=Path, required=True)
        parser.add_argument(f'--{name}-sha256', required=True)
    args = parser.parse_args()
    print(prepare(args.bench.resolve(), args.archive.resolve(), args.revision, args.archive_sha256,
                  args.bridge.resolve(), args.bridge_sha256, args.node.resolve(), args.node_sha256))
