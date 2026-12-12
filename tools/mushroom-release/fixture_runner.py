"""Run the Mac comparison builder and drain its private Gradle processes."""

import os
import signal
import subprocess
import time


BUILD_SECONDS = 900
DRAIN_SECONDS = 10


class FixtureDrainError(RuntimeError):
    """The writer may still be running in its source directory."""


def live_groups(groups):
    # The Mac single-use Gradle JVM creates a new process group. Capture child
    # groups before signalling the wrapper, while parentage is still visible.
    listing = subprocess.check_output(['/bin/ps', '-axo', 'pid=,ppid=,pgid=,stat='], text=True)
    rows = [row.split() for row in listing.splitlines() if row.strip()]
    parents = {int(pid): int(group) for pid, _, group, _ in rows}
    while True:
        children = {int(group) for _, parent, group, _ in rows if parents.get(int(parent)) in groups}
        if children <= groups:
            break
        groups.update(children)
    return groups.intersection(int(group) for _, _, group, state in rows if not state.startswith('Z'))


def drain(process, registry, timed_out):
    groups = {process.pid}
    # Even if the wrapper has exited, a detached JVM or its client can still
    # belong to the group named in this invocation's private daemon registry.
    for log in registry.glob('*/daemon-*.out.log'):
        pid = log.name[len('daemon-'):-len('.out.log')]
        if pid.isdecimal():
            groups.add(int(pid))
    signals = (signal.SIGTERM, signal.SIGKILL) if timed_out else (None, signal.SIGTERM, signal.SIGKILL)
    for sig in signals:
        deadline = time.monotonic() + DRAIN_SECONDS
        signalled = set()
        while True:
            process.poll()
            active = live_groups(groups)
            if not active:
                return
            if sig:
                for group in active - signalled:
                    try:
                        os.killpg(group, sig)
                    except ProcessLookupError:
                        pass
                signalled.update(active)
            if time.monotonic() >= deadline:
                break
            time.sleep(0.1)
    raise TimeoutError(f'active process groups {sorted(active)}')


def run_builder(source, env, log, seat):
    registry = source / '.fixture-daemons'
    command = ['./gradlew', '--no-daemon', '-Dfabric.loom.ci=true', f'-Dorg.gradle.daemon.registry.base={registry}',
               '--max-workers=2', '-Ptarget_minecraft_version=1.21.11', '-Pclient_game_tests',
               '-Pyorkie_benchmark_fixtures', ':mushroom-the-yorkie:runClientGameTest']
    process = subprocess.Popen(command, cwd=source, env=env, stdin=subprocess.DEVNULL,
                               stdout=log, stderr=subprocess.STDOUT, start_new_session=True, pass_fds=(seat.fileno(),))
    timed_out = True
    try:
        code = process.wait(timeout=BUILD_SECONDS)
        timed_out = False
        return f'exit {code}'
    except subprocess.TimeoutExpired:
        return f'timed out after {BUILD_SECONDS}s'
    finally:
        try:
            drain(process, registry, timed_out)
        except (OSError, subprocess.SubprocessError) as error:
            raise FixtureDrainError(f'Could not drain fixture builder. Preserved {source}: {error}') from error
