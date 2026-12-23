"""Build verified revision snapshots and launch disposable Mac clients."""

from concurrent.futures import CancelledError
from contextlib import contextmanager, suppress
from datetime import datetime, timezone
import fcntl
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time

from bench_mix import WORK, mix, partition, seat_order, waiting
from fixtures import SnapshotUnavailable, prepare_restore, read_json, sha256, unpack as unpack_verified, write_json
from gate import BARITONE_OVERLAY
from java_information import hud_debug_value
from mac_retention import mac_launcher_alive, mac_trial_disk_has_room, make_room_for_mac_trial, source_cache_lock
from results import (LAUNCH_PASS, classify, crashed_client, native_scenario_score, read_log, record_creative_kit,
                     record_native_proof, violation_counts, wall_timeout_seconds)


REPO = Path(__file__).resolve().parents[2]
DEBUG_VIEW = Path('tools/playtest-harness/src/expedition-debug-view.mjs')
QA_BRIGHTNESS_HOOK = Path(__file__).with_name('qa-brightness.init.gradle')
OBSERVER_HANDOFF = Path('tools/playtest-harness/src/expedition-observer-stop.mjs')
CLOSE_GRACE_SECONDS = 45
ACTIVE_NATIVE_STATES = {'ready', 'resuming', 'held', 'victory'}
sys.path.insert(0, str(REPO / 'tools/mushroom-pool'))
from linux_benchmark import LinuxBenchmark, launch_budget  # noqa: E402
from mac_disk import MAC_DISK_CEILING_PERCENT  # noqa: E402
from pool_supervisor import (MAC_BENCH_CLIENT_LOCK, acquire_pool_lock, benchmark_slots, mac_available_memory_gib,
                             ssh_base_cmd, windows_available_gib)  # noqa: E402
from windows_admission import SAMPLE_TTL_SECONDS, live_windows_bench_sample  # noqa: E402

_QA_TOOLS = REPO / 'tools/mushroom-qa'
if _QA_TOOLS.is_dir() and str(_QA_TOOLS) not in sys.path:
    sys.path.insert(0, str(_QA_TOOLS))
try:
    import live_telemetry
except ImportError:
    live_telemetry = None


class _TrackedLease:
    """Delegate all file/lock operations while clearing sibling .owner.json on close."""

    def __init__(self, handle, lock_path, pid):
        self._handle = handle
        self._lock_path = lock_path
        self._pid = pid
        self._cleared = False

    def _clear(self):
        if not self._cleared:
            self._cleared = True
            if live_telemetry is not None:
                live_telemetry.clear_slot_owner(self._lock_path, pid=self._pid)

    def close(self):
        try:
            self._clear()
        finally:
            self._handle.close()

    def __enter__(self):
        self._handle.__enter__()
        return self

    def __exit__(self, exc_type, exc, tb):
        try:
            self._clear()
        finally:
            return self._handle.__exit__(exc_type, exc, tb)

    def fileno(self):
        return self._handle.fileno()

    def __getattr__(self, name):
        return getattr(self._handle, name)


@contextmanager
def pool_lock(pool, timeout=60):
    with (pool / 'pool-supervisor.lock').open('a') as handle:
        acquire_pool_lock(handle, timeout)
        yield


def gate_queue_path(pool, host):
    return pool / f'bench-{host}-gate-queue.lock'


@contextmanager
def queue_gate_trials(pool, host, timeout, stop):
    """Give one host's gate first claim on new leases while it has unassigned trials."""
    deadline = time.monotonic() + timeout
    queue_lock = gate_queue_path(pool, host)
    with queue_lock.open('a') as request:
        while not stop.is_set():
            try:
                with pool_lock(pool, min(0.5, max(0, deadline - time.monotonic()))):
                    fcntl.flock(request, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except (BlockingIOError, TimeoutError):
                pass
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f'Could not queue the {host} gate before the admission deadline')
            stop.wait(min(0.5, remaining))
        else:
            raise RuntimeError(f'Interrupted while queuing {host} gate trials')
        if live_telemetry is not None:
            live_telemetry.write_slot_owner(
                queue_lock,
                owner_script=Path(sys.argv[0]).name if sys.argv else 'worker.py',
                role='exam-queue',
                host=host,
            )
        try:
            yield request
        finally:
            if live_telemetry is not None:
                live_telemetry.clear_slot_owner(queue_lock, pid=os.getpid())


def yield_to_gate(pool, host):
    if not gate_queue_path(pool, host).is_file():
        return
    with gate_queue_path(pool, host).open('a') as request:
        try:
            fcntl.flock(request, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise TimeoutError(f'The {host} gate is first in the benchmark queue') from error


def linux_gate_budget(sample, reserved, occupied, settings, gate_priority):
    scoped = settings.get('gate_admission_when_paused')
    if gate_priority and scoped and settings.get('reserve_gib', 0) >= 1024:
        reserved = min(reserved, scoped['active_limit'])
        settings = {**settings, 'reserve_gib': scoped['reserve_gib']}
    return launch_budget(sample, reserved, occupied, settings)


def admit_workers(pool, wanted, timeout, host='mac', *, local_starting=0, defer_to_gate=False,
                  work_type=None, gate_priority=False, release_smoke=False, cancelled=None, bedrock_waiter=False):
    role = work_type or 'exploration'
    if role not in WORK:
        raise ValueError('Unknown benchmark work type')
    deadline = time.monotonic() + timeout
    if host == 'mac' and not make_room_for_mac_trial(pool.parent):
        raise TimeoutError(f'Mac benchmark admission is paused at {MAC_DISK_CEILING_PERCENT}% disk usage')
    while True:
        live_windows = None
        live_linux, linux_settings = None, None
        sampled_slots = 0
        if host == 'windows':
            sampled_slots = benchmark_slots(read_json(pool / 'pool-config.json'), 'windows')
            if sampled_slots:
                live_windows = live_windows_bench_sample(pool, ssh_base_cmd(), sampled_slots)
        elif host == 'linux':
            settings = read_json(pool / 'pool-config.json')
            sampled_slots = benchmark_slots(settings, 'linux')
            if sampled_slots:
                linux_settings = settings.get('linux_benchmark')
                with suppress(OSError, ValueError, subprocess.SubprocessError):
                    live_linux = LinuxBenchmark(linux_settings).worker('capacity')
        with pool_lock(pool, max(0, min(timeout, deadline - time.monotonic()))):
            if cancelled is not None and cancelled():
                raise CancelledError(f'Withdrew pending {host} benchmark request')
            config = read_json(pool / 'pool-config.json')
            allocation = mix(config, host)
            if defer_to_gate and not release_smoke and waiting(pool, host, 'release'):
                raise TimeoutError(f'The {host.capitalize()} release smoke has first claim on the next benchmark slot')
            if defer_to_gate and allocation is None:
                yield_to_gate(pool, host)
            if host == 'mac' and not mac_trial_disk_has_room(pool.parent):
                raise TimeoutError(f'Mac benchmark admission is paused at {MAC_DISK_CEILING_PERCENT}% disk usage')
            reserved = benchmark_slots(config, host)
            if not reserved:
                raise ValueError(f'The pool has no configured {host} benchmark slots')
            state = read_json(pool / 'pool-state.json')
            observed = datetime.fromisoformat(state['at_utc'])
            age = (datetime.now(timezone.utc) - observed).total_seconds()
            fresh = 0 <= age <= 180
            acknowledged = fresh and state.get('bench_slots', {}).get(host) == reserved
            memory_slots = 0
            remote_slots = set()
            remote_starting = set()
            serial_smoke = release_smoke and host == 'mac' and config.get('mac_target_active') == 0
            mac = (state.get('mac') or {}) if acknowledged and host == 'mac' else {}
            mac_target = 1 if serial_smoke else config.get('mac_target_active')
            mac_active = mac.get('active_count')
            # A fresh supervisor snapshot can still contain only an inspection error.
            if (acknowledged and host == 'mac' and not mac.get('inspection_error')
                    and (mac_target is None or type(mac_active) is int)):
                available, pressure = mac_available_memory_gib()
                headroom = available - float(config.get('mac_min_avail_gib', 5.5))
                booting = mac.get('starting_count', 0) + local_starting
                if allocation:
                    held = 0
                    for slot in range(reserved):
                        with (pool / f'bench-mac-{slot}.lock').open('a') as probe:
                            try:
                                fcntl.flock(probe, fcntl.LOCK_SH | fcntl.LOCK_NB)
                            except BlockingIOError:
                                held += 1
                    # Sampled starts and the caller's own local starts can describe the same JVM.
                    unsampled = max(0, held - mac.get('bench_active_count', 0))
                    booting = max(booting, unsampled)
                if pressure <= 1:
                    memory_slots = max(0, int(headroom // 2.5) - booting)
                if mac_target is not None:
                    memory_slots = min(memory_slots, int(mac_target) - mac_active - booting)
            if acknowledged and host == 'windows':
                current = state['windows']
                if live_windows is not None and sampled_slots == reserved:
                    current = {**current, **live_windows}
                elif age > SAMPLE_TTL_SECONDS:
                    # Keep the fleet's acknowledgement, but wait for fresh Windows memory.
                    current = {**current, 'available_gib': 0, 'commit_headroom_gib': 0}
                available = windows_available_gib(current) - float(config.get('windows_min_free_gib', 6.5))
                commit = current.get('commit_headroom_gib', 0) - float(config.get('windows_min_commit_headroom_gib', 3.2))
                ordinary = current.get('active_count', 0) + current.get('starting_count', 0)
                fleet_target = int(config.get('windows_target_active', 7))
                memory_slots = max(0, min(int(min(available, commit) // 2.2), fleet_target - ordinary))
                remote_starting = set(current.get('bench_starting_slots', []))
                remote_slots = (set(current.get('bench_active_slots', [])) | remote_starting
                                | set(current.get('bench_listening_slots', [])))
            order = seat_order(pool, host, partition(reserved, allocation), role) if allocation else list(range(reserved))
            if serial_smoke:
                # The serial deep-dive dispatcher takes this same seat.
                order = [0]
            ranked = set(order)
            # Account for Linux leases on other roles too, even if this caller cannot claim them.
            inspect = [*order, *(slot for slot in range(reserved) if slot not in ranked)] if host == 'linux' else order
            claimed = []
            occupied = 0
            for slot in inspect:
                if slot in remote_slots:
                    continue
                if host == 'mac' and len(claimed) >= min(wanted, memory_slots):
                    break
                handle = (pool / f'bench-{host}-{slot}.lock').open('a')
                try:
                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    if slot in ranked:
                        claimed.append((slot, handle))
                    else:
                        handle.close()
                except BlockingIOError:
                    occupied += 1
                    handle.close()
            if host == 'linux':
                budget = 0
                if (acknowledged and live_linux is not None and sampled_slots == reserved
                        and linux_settings == config.get('linux_benchmark')):
                    available = linux_gate_budget(live_linux, reserved, occupied, linux_settings, gate_priority)
                    # A Bedrock circuit that already waited one interval gets one ordinary
                    # exploration opening. Never grant extra memory or hold back a release.
                    if (role == 'exploration' and not (bedrock_waiter or gate_priority or release_smoke)
                            and waiting(pool, host, 'bedrock')):
                        available = max(0, min(available, len(claimed)) - 1)
                    budget = min(wanted, available)
                for _, handle in claimed[budget:]:
                    handle.close()
                claimed = claimed[:budget]
            elif host == 'windows':
                # A Windows lease can still be transferring or building when
                # its JVM's footprint is absent from the last fleet sample.
                if acknowledged and 'bench_active_slots' in current:
                    unsampled = occupied + len(remote_starting)
                else:
                    known_active = current.get('bench_active_count', 0) if acknowledged else 0
                    unsampled = max(0, occupied - known_active)
                budget = min(wanted, max(0, memory_slots - unsampled))
                for _, handle in claimed[budget:]:
                    handle.close()
                claimed = claimed[:budget]
            if claimed:
                if live_telemetry is not None:
                    owner_script = Path(sys.argv[0]).name if sys.argv else 'worker.py'
                    pid = os.getpid()
                    tracked = []
                    for slot, handle in claimed:
                        lock_path = pool / f'bench-{host}-{slot}.lock'
                        live_telemetry.write_slot_owner(
                            lock_path,
                            owner_script=owner_script,
                            role=role,
                            host=host,
                            slot=slot,
                            pid=pid,
                            extra={'gate_priority': bool(gate_priority), 'release_smoke': bool(release_smoke)},
                        )
                        tracked.append((slot, _TrackedLease(handle, lock_path, pid)))
                    return tracked
                return claimed
        if time.monotonic() >= deadline:
            raise TimeoutError(f'No reserved {host} benchmark slot became available with sufficient memory')
        time.sleep(min(2.0, max(0, deadline - time.monotonic())))


def snapshot(revision, target):
    # Use the same immutable git-archive builder as the worker pool.
    builder = REPO / 'tools/mushroom-pool/build-worker-snapshot.sh'
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target, prefix='.build-') as scratch:
        built = Path(subprocess.check_output(
            ['/bin/sh', str(builder), revision, scratch], cwd=REPO, text=True,
        ).strip())
        digest = sha256(built)
        archive = target / f'{revision}-{digest}.zip'
        with source_cache_lock(target):
            with suppress(FileExistsError):
                os.link(built, archive)
            if sha256(archive) != digest:
                os.replace(built, archive)
                if sha256(archive) != digest:
                    raise SnapshotUnavailable(f'Worker archive SHA-256 mismatch after repair: {archive}')
            archive.touch()
        return archive, digest


def unpack(archive, digest, source, revision):
    try:
        unpack_verified(archive, digest, source, revision)
    except SnapshotUnavailable:
        repaired, rebuilt_digest = snapshot(revision, archive.parent)
        if rebuilt_digest != digest:
            raise SnapshotUnavailable(f'Rebuilt archive differs from the declared SHA-256: {archive}')
        unpack_verified(repaired, digest, source, revision)


def environment(runtime, revision, root, segment, seed, port, restore, tick_rate):
    java = runtime / 'jdk21/Contents/Home'
    env = {
        'HOME': str(Path.home()),
        'USER': Path.home().name,
        'JAVA_HOME': str(java),
        'GRADLE_USER_HOME': str(runtime / 'gradle'),
        # Disposable clients need remapped binaries, but no IDE source attachments.
        'GRADLE_OPTS': '-Dorg.gradle.daemon=false -Dfabric.loom.ci=true',
        'PATH': f'{java / "bin"}:{runtime / "bin"}:/usr/bin:/bin:/usr/sbin:/sbin',
        'MUSHROOM_EXPEDITION_NODE': str(runtime / 'bin/node'),
        'MUSHROOM_EXPEDITION_REPORT_ROOT': str(root),
        'MUSHROOM_EXPEDITION_REVISION': revision,
        'MUSHROOM_EXPEDITION_STAGE': segment['stage'],
        'MUSHROOM_EXPEDITION_SEED': str(seed),
        'MUSHROOM_EXPEDITION_SPAWN_RADIUS': '0',
        'MUSHROOM_EXPEDITION_BRIDGE_PORT': str(port),
        'MUSHROOM_EXPEDITION_CLIENT_FPS': '120',
        'MUSHROOM_EXPEDITION_POLICY': 'rules',
        'MUSHROOM_EXPEDITION_TICK_RATE': str(tick_rate),
        # Avoid the live repair inbox and keep the benchmark's runs private.
        'MUSHROOM_EXPEDITION_RECOVERY_INBOX': str(root / 'recovery-inbox'),
        'MUSHROOM_EXPEDITION_CHAT_DEBUG': '1',
        'MUSHROOM_EXPEDITION_SEGMENT': segment.get('id', segment['stage']),
        'MUSHROOM_EXPEDITION_LANE': 'Mac',
        'MUSHROOM_EXPEDITION_HUD_DEBUG': hud_debug_value(revision, segment),
        'MUSHROOM_EXPEDITION_LIVE_VIEW': '1',
    }
    env.update(segment.get('environment', {}))
    if restore is not None:
        env.update(MUSHROOM_EXPEDITION_RESTORE_MANIFEST=str(restore),
                   MUSHROOM_EXPEDITION_CHECKPOINTS='1', MUSHROOM_EXPEDITION_CHECKPOINT_CHILD='1')
    return env


def stop_group(process):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            break
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            continue
        if sig == signal.SIGTERM:
            # The launcher can exit before Gradle or its JVM does.
            continue


def close_trial(process, root, reason):
    reports = list(root.glob('expedition-survival.*'))
    if len(reports) != 1 or reports[0].is_symlink():
        stop_group(process)
        return None
    report = reports[0]
    status = report / 'status'
    method = 'forced'
    try:
        current = status.read_text(encoding='utf-8').strip() if not status.is_symlink() else ''
        if current in ACTIVE_NATIVE_STATES:
            with tempfile.NamedTemporaryFile(mode='w', dir=report, prefix='.benchmark-close-', delete=False) as file:
                pending = Path(file.name)
                try:
                    file.write('failed')
                    file.flush()
                    if status.read_text(encoding='utf-8').strip() == current:
                        pending.replace(status)
                finally:
                    pending.unlink(missing_ok=True)
        if current in ACTIVE_NATIVE_STATES or current in ('finished', 'failed'):
            result = process.wait(timeout=CLOSE_GRACE_SECONDS)
            method = 'launcher-exit'
            return result
    except (OSError, subprocess.TimeoutExpired):
        pass
    finally:
        if method == 'forced':
            stop_group(process)
        with suppress(OSError):
            write_json(report / 'benchmark-stop.json', {'reason': reason, 'method': method,
                'saved_world': (report / 'saved-world/level.dat').is_file()})
    return None


@contextmanager
def legacy_debug_view(runtime, source, root, timeout, env, *, enabled):
    """Project logs outside snapshots that predate the native launcher hook."""
    viewer = None
    launcher = source / 'scripts/run-mushroom-java-survival.sh'
    if enabled and (not launcher.is_file() or str(DEBUG_VIEW) not in launcher.read_text()):
        projector = source / DEBUG_VIEW
        if not projector.is_file():
            projector = REPO / DEBUG_VIEW
        with suppress(OSError), (root / 'debug-view-launcher.log').open('w', encoding='utf-8') as log:
            viewer = subprocess.Popen(
                [str(runtime / 'bin/node'), str(projector), '--benchmark-root', str(root), str(timeout)],
                env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            )
    try:
        yield
    finally:
        if viewer is not None and viewer.poll() is None:
            with suppress(ProcessLookupError):
                viewer.terminate()
            try:
                viewer.wait(timeout=2)
            except subprocess.TimeoutExpired:
                with suppress(ProcessLookupError):
                    viewer.kill()
                viewer.wait()


def clean_source_build(report, revision, baritone_sha256=None):
    lines = [f'Revision {revision}']
    if baritone_sha256:
        lines.append(f'Baritone 1.17.0 SHA-256 {baritone_sha256}')
    if read_log(report, 'source-build.txt').splitlines() != lines:
        return False
    return not baritone_sha256 or 'walk_driver=baritone' in read_log(report, 'campaign-launch').splitlines()


def attach_observer(qa_home, root, revision, launcher_pid, implementer):
    reports = list(root.glob('expedition-survival.*'))
    if len(reports) != 1 or reports[0].is_symlink():
        return None
    report = reports[0]
    if (read_log(report, 'status').strip() != 'ready'
            or not (report / 'live-view-enabled').is_file()
            or not (report / 'observer-stop-enabled').is_file()
            or not (report / 'actions.jsonl').is_file()):
        return None
    cli = Path(__file__).with_name('observe_live.py')
    with (root / 'observer.log').open('a', encoding='utf-8') as log:
        try:
            observer = subprocess.Popen(
                [sys.executable, '-uB', str(cli), str(report), '--revision', revision,
                 '--qa-home', str(qa_home), '--implementer-thread', str(implementer),
                 '--launcher-pid', str(launcher_pid)],
                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
            )
        except OSError as error:
            log.write(f'Observer could not launch: {type(error).__name__}\n')
            return None
    write_json(root / 'observer-launch.json', {'pid': observer.pid, 'launcher_pid': launcher_pid,
                                              'revision': revision, 'report': report.name})
    return observer


def install_qa_brightness_hook(gradle_home):
    hook = gradle_home / 'init.d' / QA_BRIGHTNESS_HOOK.name
    expected = QA_BRIGHTNESS_HOOK.read_bytes()
    if hook.is_file() and hook.read_bytes() == expected:
        return
    hook.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=hook.parent, delete=False) as output:
        pending = Path(output.name)
        try:
            output.write(expected)
            output.flush()
            os.replace(pending, hook)
        finally:
            pending.unlink(missing_ok=True)


@contextmanager
def mac_bench_client_lease(source):
    with (source / MAC_BENCH_CLIENT_LOCK).open('a') as client_lock:
        fcntl.flock(client_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield client_lock


def launch_trial(runtime, jar, revision, source, root, segment, case, slot, handle, tick_rate, stop, *,
                 observer_thread=None):
    _, seed, fixture = case
    root.mkdir(parents=True, exist_ok=False)
    criteria = segment['pass']
    returncode = None
    timed_out = False
    armed = False
    report = root
    try:
        restore = prepare_restore(fixture, root) if fixture else None
        # The capacity lease owns a worker slot. Give each client a fresh port
        # so a previous bridge's TCP connections can finish closing independently.
        baritone_sha256 = segment.get('baritone_sha256')
        with socket.socket() as probe, socket.socket() as path_probe:
            probe.bind(('127.0.0.1', 0))
            port = probe.getsockname()[1]
            if baritone_sha256:
                path_probe.bind(('127.0.0.1', 0))
                path_port = path_probe.getsockname()[1]
        env = environment(runtime, revision, root, segment, seed, port, restore, tick_rate)
        if baritone_sha256:
            env['MUSHROOM_EXPEDITION_BARITONE_PORT'] = str(path_port)
            env['MUSHROOM_EXPEDITION_BARITONE_RENDER_DEBUG'] = '1'
        live_view = env['MUSHROOM_EXPEDITION_LIVE_VIEW'] != '0'
        if not live_view:
            env['MUSHROOM_EXPEDITION_WATCHER'] = '0'
            (source / '.mushroom-private-benchmark').touch()
            if env.get('MUSHROOM_EXPEDITION_PRIVATE_RUN') == '1' or env.get('MUSHROOM_EXPEDITION_OWNER_THOUGHT_VIEW') != '1':
                (root / '.mushroom-private-benchmark').touch()
            else:
                (root / '.mushroom-text-only').touch()
        else:
            write_json(source / 'benchmark-view.json',
                       {'stage': segment['stage'], 'segment': segment.get('id'), 'report_root': str(root)})
        # Local frame capture is independent of Multiverse publication or the watcher.
        env['MUSHROOM_EXPEDITION_LIVE_VIEW'] = '1'
        armed = bool(observer_thread and live_view and (source / OBSERVER_HANDOFF).is_file())
        if armed:
            env['MUSHROOM_EXPEDITION_OBSERVER_HANDOFF'] = '1'
        # Native stage windows bound game ticks. The wall-clock backstop
        # leaves space for the first Gradle build and client startup.
        wall_timeout = wall_timeout_seconds(segment['max_ticks'], tick_rate, startup_seconds=600)
        show_thoughts = (live_view or env.get('MUSHROOM_EXPEDITION_HUD_DEBUG') == '1'
                         or env.get('MUSHROOM_EXPEDITION_OWNER_THOUGHT_VIEW') == '1')
        install_qa_brightness_hook(Path(env['GRADLE_USER_HOME']))
        with mac_bench_client_lease(source) as client_lock, \
                (root / 'launcher.log').open('w', encoding='utf-8') as log, \
                legacy_debug_view(runtime, source, root, wall_timeout, env, enabled=show_thoughts):
            process = subprocess.Popen(
                ['/bin/sh', 'scripts/run-mushroom-java-survival.sh', str(jar)], cwd=source,
                env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                start_new_session=True, pass_fds=(handle.fileno(), client_lock.fileno()),
            )
            write_json(root / 'launch.json', {
                'pid': process.pid, 'revision': revision, 'slot': slot, 'port': port, 'seed': seed,
                'stage': segment['stage'], 'wall_timeout_seconds': wall_timeout,
                'work_type': segment.get('work_type'),
                'chat_debug': env.get('MUSHROOM_EXPEDITION_CHAT_DEBUG') != '0',
                'hud_debug': env.get('MUSHROOM_EXPEDITION_HUD_DEBUG') == '1',
                'observer_handoff': armed,
            })
            observer = None
            try:
                deadline = time.monotonic() + wall_timeout
                while not stop.is_set() and time.monotonic() < deadline:
                    try:
                        returncode = process.wait(timeout=1)
                        break
                    except subprocess.TimeoutExpired:
                        if crashed_client(root):
                            returncode = close_trial(process, root, 'minecraft-crash')
                            break
                        if armed and observer is None:
                            observer = attach_observer(runtime.parent, root, revision, process.pid, observer_thread)
                else:
                    timed_out = not stop.is_set()
                    reason = 'wall-clock-deadline' if timed_out else 'stop-requested'
                    returncode = close_trial(process, root, reason)
            except BaseException:
                stop_group(process)
                raise
            finally:
                if observer is not None:
                    observer.poll()
        report = next(root.glob('expedition-survival.*'), root)
        if report == root and returncode:
            detail = (root / 'launcher.log').read_text(encoding='utf-8', errors='replace').strip()
            raise ValueError(detail or 'The native launcher exited before creating a report')
        if baritone_sha256 and not clean_source_build(report, revision, baritone_sha256):
            raise ValueError('Native report did not attest the exact tested Baritone artifact')
        record_native_proof(report, criteria, returncode)
    except (OSError, ValueError, KeyError) as error:
        (report / 'benchmark-setup-error').write_text(f'{type(error).__name__}: {error}\n', encoding='utf-8')
    return mac_trial_result(report, segment, case, returncode, timed_out, observer_handoff=armed)


def mac_trial_result(report, segment, case, returncode, timed_out, *, observer_handoff=False):
    fixture_id, seed, fixture = case
    outcome, category = classify(report, segment['pass'], returncode, timed_out)
    result = {
        'fixture': fixture_id,
        'seed': seed,
        'origin': segment['start']['origin'],
        'host': 'mac',
        'mushroom_violations': violation_counts(report),
        'player_violations': violation_counts(report, subject='player'),
        'outcome': outcome,
        'category': category,
        'report': str(report),
        'returncode': returncode,
        'timed_out': timed_out,
        'observer_handoff': observer_handoff,
        'fixture_sha256': read_json(fixture / 'fixture.json')['sha256_of_tar'] if fixture else None,
    }
    result.update(native_scenario_score(report, segment.get('stage')))
    if baritone_sha256 := segment.get('baritone_sha256'):
        settings = report / 'baritone-settings.json'
        result['baritone_sha256'] = baritone_sha256
        result['walk_driver'] = 'baritone'
        observed = read_json(settings) if settings.is_file() else {}
        result['baritone_settings'] = observed or None
        if outcome != 'fail-harness' and any(observed.get(key) is not value for key, value in BARITONE_OVERLAY.items()):
            result.update(outcome='fail-harness', category='Native Baritone goal and path overlay setting differs')
    return record_creative_kit(result, report, segment.get('stage'), segment.get('environment', {}))


def collect_mac_trial(root, request, segment, case, stop):
    """Use the original launcher’s terminal marker after it closes its own save."""
    deadline = (root / 'launch.json').stat().st_mtime + request['wall_timeout_seconds'] + 300
    while mac_launcher_alive(request['pid']):
        if stop.is_set():
            return None
        if time.time() >= deadline:
            raise TimeoutError(f'The original Mac launcher still owns {root}')
        stop.wait(2)
    if stop.is_set():
        return None
    reports = list(root.glob('expedition-survival.*'))
    if len(reports) != 1:
        return None
    report = reports[0]
    revisions = [line for line in read_log(report, 'source-build.txt').splitlines()
                 if line.startswith('Revision ')]
    if (revisions != [f'Revision {request["revision"]}']
            or f'stage={request["stage"]}' not in read_log(report, 'campaign-launch').splitlines()
            or f'Expedition Survival ready: seed={request["seed"]} world=' not in read_log(report, 'game.log')):
        raise ValueError(f'The original Mac report did not confirm the requested start: {report}')
    for line in reversed(read_log(report, 'playtest.log').splitlines()):
        if line.endswith(LAUNCH_PASS):
            record_native_proof(report, segment['pass'], 0)
            return mac_trial_result(report, segment, case, 0, False,
                                    observer_handoff=request.get('observer_handoff', False))
        failed = re.search(r'Verification \| The native game test exited with code (\d+)\. See game\.log\.$', line)
        if failed:
            return mac_trial_result(report, segment, case, int(failed[1]), False,
                                    observer_handoff=request.get('observer_handoff', False))
    return None
