"""Launch a pinned Loom client in an isolated Linux benchmark workspace."""

import json
import os
from pathlib import Path
import sys

from fixtures import read_json


RUN_DIRECTORY = Path('mods/mushroom-the-yorkie/build/run/clientGameTest')
REFLEXES = ('autoDefend', 'evadeCreepers', 'chargeRanged', 'autoEat', 'autoArmor', 'escapeFluids')
TASK_ARGS = (':mushroom-the-yorkie:runClientGameTest', '-Pclient_game_tests', '-Pyorkie_expedition_survival')


def launch(manifest, launcher_args, env):
    runtime = read_json(manifest)
    java = runtime['java']
    expected = (*TASK_ARGS, f'-Pyorkie_expedition_agent_jar={runtime["bridge"]}')
    path_port = env.get('MUSHROOM_EXPEDITION_BARITONE_PORT')
    if runtime.get('baritone'):
        expected += (f'-Pyorkie_expedition_baritone_jar={runtime["baritone"]}',
                     f'-Pyorkie_expedition_baritone_bridge_port={path_port}')
    if tuple(launcher_args) != expected:
        raise ValueError('The pinned runtime does not support these launcher arguments')
    heap = int(env['MUSHROOM_LINUX_HEAP_MIB'])
    if not 1024 <= heap <= 4096:
        raise ValueError('Linux benchmark max heap must be between 1024 and 4096 MiB')
    port = int(env['MUSHROOM_EXPEDITION_BRIDGE_PORT'])
    if not 1024 <= port <= 65535:
        raise ValueError('Linux benchmark requires a dedicated loopback bridge port')
    config = {'bindAddress': '127.0.0.1', 'allowCommands': False, 'port': port}
    if env.get('MUSHROOM_EXPEDITION_RESTORE_MANIFEST'):
        config['reflexes'] = dict.fromkeys(REFLEXES, False)
        Path(env['MUSHROOM_EXPEDITION_STATUS']).with_name('restored-reflexes.json').write_text(
            json.dumps(dict.fromkeys(REFLEXES, True)))
    config_path = RUN_DIRECTORY / 'config/mcagent.json'
    config_path.parent.mkdir(parents=True)
    config_path.write_text(json.dumps(config))
    vm_flags = [arg for arg in runtime['jvm'] if not arg.startswith(('-Xms', '-Xmx'))]
    if path_port:
        vm_flags = [arg for arg in vm_flags if not arg.startswith('-Dplaytest.bridge.port=')]
        vm_flags.append(f'-Dplaytest.bridge.port={int(path_port)}')
    argv = [java, *vm_flags, '-Xms256m', f'-Xmx{heap}m', '-cp', os.pathsep.join(runtime['classpath']),
            runtime['main'], *runtime['args']]
    os.chdir(RUN_DIRECTORY)
    os.execve(java, argv, env)


if __name__ == '__main__':
    launch(Path(sys.argv[1]), sys.argv[2:], dict(os.environ))
