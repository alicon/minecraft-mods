"""Real-time QA Architecture Observatory aggregator & shared SSE snapshot hub.

Synthesizes live state from $QA_HOME (active model calls, handoff events,
host/process telemetry, slot owners, fleet pool state, meta-supervisor,
tight-loop, watcher brains, convergence/dojo, release autopilots, chief of
staff, and SQLite audit/mission/knowledge/control stores) into a single
versioned JSON graph with graceful degradation when optional files are absent.
"""

from contextlib import closing, suppress
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
from threading import Lock
import time

from audit import QA_HOME, connect as audit_connect
from control import status as control_status
from incident_queue import incident_queue
from release_status import release_status
import watch_spend

VERSION = 1
LIVE_EDGE_WINDOW_S = 25
RECENT_COUNT_WINDOW_S = 600
STALE_HEARTBEAT_S = {
    'meta-supervisor': 120,
    'tight-loop': 120,
    'watch-all': 45,
    'noelle-lane': 180,
    'pool': 180,
    'mac-bedrock': 180,
    'background-bedrock': 420,
    'switch-bedrock': 180,
    'host-health': 180,
}

LOOPS = (
    {
        'id': 'execution-fleet',
        'name': 'Test Execution Fleet',
        'short': 'Test Fleet',
        'subtitle': 'All 7 Java & Bedrock test modalities, slots, and Noelle standing lane',
        'color': 'emerald',
        'ring': 'center',
        'pos': {'x': 500, 'y': 310},
        'view_hash': '#live',
    },
    {
        'id': 'watcher-brains',
        'name': 'Live Watcher Brains',
        'short': 'Watcher Brains',
        'subtitle': 'Fast look/drive vision, slow deep planner, sleep lessons & WTF observer',
        'color': 'amber',
        'ring': 'inner',
        'pos': {'x': 195, 'y': 145},
        'view_hash': '#live',
    },
    {
        'id': 'tight-loop',
        'name': 'Fast-Feedback Fix Loop',
        'short': 'Tight Loop',
        'subtitle': 'Trial sweep, plateau radar, concurrent Codex/Agy fix workers & violation filer',
        'color': 'gold',
        'ring': 'inner',
        'pos': {'x': 805, 'y': 145},
        'view_hash': '#timeline',
    },
    {
        'id': 'meta-supervisor',
        'name': 'Meta-Supervisor & Triage',
        'short': 'Supervisor',
        'subtitle': '16 supervised phases, Astra incident review, Sol patch builder & Steward',
        'color': 'rose',
        'ring': 'inner',
        'pos': {'x': 845, 'y': 435},
        'view_hash': '#incidents',
    },
    {
        'id': 'convergence-dojo',
        'name': 'Convergence & Skill Dojo',
        'short': 'Convergence',
        'subtitle': 'Knowledge store, 4 Dreamer lenses, Bet Factory paired gates & Dojo annealing',
        'color': 'blue',
        'ring': 'inner',
        'pos': {'x': 155, 'y': 435},
        'view_hash': '#dojo',
    },
    {
        'id': 'release-pipeline',
        'name': 'Release & Promotion Pipeline',
        'short': 'Releases',
        'subtitle': 'GitHub main CI qualification, Java & Bedrock autopilots & pin rollout',
        'color': 'amber',
        'ring': 'outer',
        'pos': {'x': 500, 'y': 82},
        'view_hash': '#jobs',
    },
    {
        'id': 'executive-control',
        'name': 'Executive Control & Audit',
        'short': 'Control & CoS',
        'subtitle': 'Chief of Staff, Owner approvals/pokes/guidance, Runner control & Audit DB',
        'color': 'blue',
        'ring': 'outer',
        'pos': {'x': 500, 'y': 545},
        'view_hash': '#control',
    },
)

LOOP_IDS = frozenset(item['id'] for item in LOOPS)


def _utc_iso(ts=None):
    moment = time.time() if ts is None else float(ts)
    return datetime.fromtimestamp(moment, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _parse_ts(value):
    """Normalize mixed epoch ints/floats, UTC ISO-8601, or naive local ISO strings to Unix epoch."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        val = float(value)
        return val if val > 1_000_000_000 else None
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    try:
        if text.endswith('Z'):
            return datetime.fromisoformat(text[:-1] + '+00:00').timestamp()
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is None:
            return parsed.astimezone().timestamp()
        return parsed.timestamp()
    except ValueError:
        return None


def _read_json(path, default=None):
    try:
        data = json.loads(Path(path).read_text(encoding='utf-8'))
        return data if data is not None else default
    except (OSError, ValueError):
        return default


def _pid_alive(pid):
    if type(pid) is not int or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def _parse_ps_etime(raw):
    """Parse ps etime ([[dd-]hh:]mm:ss) into elapsed seconds."""
    text = (raw or '').strip()
    if not text:
        return 0.0
    days = 0
    if '-' in text:
        d_part, text = text.split('-', 1)
        try:
            days = int(d_part)
        except ValueError:
            return 0.0
    parts = text.split(':')
    try:
        nums = [int(p) for p in parts]
    except ValueError:
        return 0.0
    if len(nums) == 2:
        return float(days * 86400 + nums[0] * 60 + nums[1])
    if len(nums) == 3:
        return float(days * 86400 + nums[0] * 3600 + nums[1] * 60 + nums[2])
    return 0.0


def _probe_live_model_processes(now, existing_pids):
    """Read-only fallback detecting live codex exec / agy worker subprocesses not yet in active-calls/."""
    found = []
    try:
        out = subprocess.run(
            ['/bin/ps', '-axo', 'pid=,etime=,command='],
            capture_output=True, text=True, timeout=2, check=True,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return found
    for line in out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 3:
            continue
        pid_s, etime_s, cmd = parts
        try:
            pid = int(pid_s)
        except ValueError:
            continue
        if pid in existing_pids:
            continue
        is_codex_exec = ('CodexCLI.app/Contents/MacOS/codex' in cmd or '/bin/codex ' in cmd) and ' exec ' in cmd
        is_agy_worker = ('/.local/bin/agy ' in cmd or ' agy --' in cmd) and '--output-format' in cmd
        if not (is_codex_exec or is_agy_worker):
            continue
        harness = 'agy' if is_agy_worker else 'codex'
        model_match = re.search(r'(?:--model|-m)\s+([A-Za-z0-9._:/-]+)', cmd)
        model = model_match.group(1) if model_match else ('agy-default' if is_agy_worker else 'codex-default')
        subsystem = 'providers'
        role = 'worker'
        target_id = None
        if 'tight-loop/workers/' in cmd:
            subsystem = 'tight-loop'
            m = re.search(r'tight-loop/workers/([a-f0-9]+)', cmd)
            target_id = m.group(1)[:12] if m else None
            t = re.search(r'(expedition-survival\.[A-Za-z0-9_-]+)', cmd)
            if t:
                target_id = t.group(1)
        elif 'convergence' in cmd:
            subsystem = 'convergence'
            role = 'dreamer'
        elif 'candidate-jobs/' in cmd:
            subsystem = 'bet-factory'
            role = 'builder'
        elif 'mushroom-strategy-' in cmd:
            subsystem = 'strategy-research'
            role = 'research'
        elapsed = round(_parse_ps_etime(etime_s), 1)
        found.append({
            'id': f'proc-{pid}',
            'subsystem': subsystem,
            'role': role,
            'harness': harness,
            'model': model,
            'effort': None,
            'target_id': target_id,
            'lane': None,
            'rung': None,
            'stage': 'running',
            'pid': pid,
            'started_epoch': round(now - elapsed, 3),
            'elapsed_s': elapsed,
        })
    return found


def _read_active_calls(qa_home, now, *, probe_processes=True):
    directory = Path(qa_home) / 'telemetry/active-calls'
    calls = []
    seen_pids = set()
    if directory.is_dir():
        for entry in sorted(directory.glob('*.json')):
            data = _read_json(entry)
            if not isinstance(data, dict):
                continue
            pid = data.get('pid')
            started = data.get('started_epoch') or _parse_ts(data.get('started_at'))
            elapsed = max(0.0, now - float(started)) if isinstance(started, (int, float)) else 0.0
            timeout_s = data.get('timeout_s')
            if pid is not None and not _pid_alive(pid):
                continue
            if isinstance(timeout_s, (int, float)) and timeout_s > 0 and elapsed > timeout_s + 120:
                continue
            item = dict(data)
            item['elapsed_s'] = round(elapsed, 1)
            calls.append(item)
            if type(pid) is int:
                seen_pids.add(pid)
            if type(data.get('child_pid')) is int:
                seen_pids.add(data['child_pid'])
    if probe_processes and Path(qa_home) == Path(QA_HOME):
        calls.extend(_probe_live_model_processes(now, seen_pids))
    calls.sort(key=lambda row: row.get('started_epoch') or 0)
    return calls


def _read_handoffs(qa_home, limit=80):
    target = Path(qa_home) / 'telemetry/handoffs.jsonl'
    if not target.is_file():
        return []
    events = []
    try:
        with target.open('rb') as handle:
            size = target.stat().st_size
            if size > 350_000:
                handle.seek(size - 350_000)
                handle.readline()
            raw = handle.read().decode('utf-8', errors='replace')
    except OSError:
        return []
    for line in raw.splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            events.append(row)
    return events[-limit:]


def _read_slot_owners(pool_dir):
    directory = Path(pool_dir)
    if not directory.is_dir():
        return {}
    owners = {}
    for entry in sorted(directory.glob('bench-*.lock.owner.json')):
        data = _read_json(entry)
        if not isinstance(data, dict):
            continue
        pid = data.get('pid')
        if pid is not None and not _pid_alive(pid):
            continue
        owners[entry.name.removesuffix('.owner.json')] = data
    return owners


def _tail_jsonl(path, limit=40):
    file_path = Path(path)
    if not file_path.is_file():
        return []
    try:
        with file_path.open('rb') as handle:
            size = file_path.stat().st_size
            if size > 260_000:
                handle.seek(size - 260_000)
                handle.readline()
            raw = handle.read().decode('utf-8', errors='replace')
    except OSError:
        return []
    rows = []
    for line in raw.splitlines():
        if not line.strip():
            continue
        with suppress(ValueError):
            obj = json.loads(line)
            if isinstance(obj, dict):
                rows.append(obj)
    return rows[-limit:]


def _query_sqlite_ro(db_path, callback, default):
    path = Path(db_path)
    if not path.is_file():
        return default
    try:
        with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            db.row_factory = sqlite3.Row
            return callback(db)
    except (OSError, sqlite3.Error):
        return default


def _tone_for_state(state):
    text = str(state or 'idle').lower()
    if text in {'running', 'active', 'playing', 'healthy', 'online', 'live', 'available', 'working'}:
        return 'ok'
    if text in {'starting', 'draining', 'queued', 'waiting', 'waiting_for_idle', 'looks-only',
                'capacity_limited', 'at_capacity', 'retrying', 'researching', 'coverage_complete',
                'stationary', 'assisted'}:
        return 'warn'
    if text in {'stalled', 'blocked', 'error', 'errors', 'failed', 'overdue', 'attention',
                'no_progress', 'plateau', 'offline', 'budget_paused', 'stale'}:
        return 'bad'
    if text in {'paused', 'held', 'stopped', 'off', 'idle', 'disabled'}:
        return 'idle'
    return 'idle'


def _stall_age(ts, threshold, now):
    parsed = _parse_ts(ts)
    if parsed is None:
        return None
    age = max(0.0, now - parsed)
    return round(age, 1) if age > threshold else None


def _build_modalities(qa_home, pool_config, pool_state, control_data, slot_owners, now):
    lane_map = {}
    for runner in (control_data or {}).get('runners', []):
        for lane in runner.get('lanes', []):
            lane_map[lane.get('platform')] = (runner, lane)

    mac_info = (pool_state or {}).get('mac') or {}
    linux_info = (pool_state or {}).get('linux') or {}
    win_info = (pool_state or {}).get('windows') or {}
    bench_slots = (pool_config or {}).get('bench_slots') or {'mac': 8, 'linux': 11, 'windows': 0}
    work_mix = (pool_config or {}).get('bench_work_mix') or {}
    dispatch_paused = bool((pool_state or {}).get('dispatch_paused') or (Path(qa_home) / 'dads-beast/paused').exists())

    def _slots_list(host, total, active_count):
        items = []
        for idx in range(int(total or 0)):
            key = f'bench-{host}-{idx}.lock'
            owner = slot_owners.get(key)
            items.append({
                'slot': idx,
                'occupied': bool(owner),
                'owner_script': owner.get('owner_script') if owner else None,
                'role': owner.get('role') if owner else None,
                'target': owner.get('target') if owner else None,
                'revision': owner.get('revision') if owner else None,
                'pid': owner.get('pid') if owner else None,
            })
        used = max(sum(1 for s in items if s['occupied']), int(active_count or 0))
        return items, min(int(total or 0), used)

    mac_slots, mac_used = _slots_list('mac', bench_slots.get('mac', 8),
                                      (mac_info.get('bench_active_count') or 0) + (mac_info.get('active_count') or 0))
    linux_slots, linux_used = _slots_list('linux', bench_slots.get('linux', 11),
                                          (linux_info.get('bench_active_count') or 0))
    win_slots, win_used = _slots_list('windows', bench_slots.get('windows', 0),
                                      (win_info.get('bench_active_count') or 0) + (win_info.get('active_count') or 0))

    daycare = _read_json(Path(qa_home) / 'java-daycare/status.json', {}) or {}
    mac_bedrock = _read_json(Path(qa_home) / 'mac-bedrock/status.json', {}) or {}
    bg_bedrock = _read_json(Path(qa_home) / 'background-bedrock/status.json', {}) or {}
    switch_status = _read_json(Path(qa_home) / 'switch-supervisor/status.json', {}) or {}

    def _ctrl(platform):
        runner, lane = lane_map.get(platform, ({}, {}))
        return runner, lane

    mac_runner, mac_lane = _ctrl('Mac · Java')
    linux_runner, linux_lane = _ctrl('Linux · Java')
    win_runner, win_lane = _ctrl('Windows · Java')
    mb_runner, mb_lane = _ctrl('Mac · Bedrock')
    bg_runner, bg_lane = _ctrl('Windows · Bedrock server')
    sw_runner, sw_lane = _ctrl('Switch · Bedrock')

    mac_java_state = (
        'running' if (mac_used > 0 or (mac_lane.get('active') or 0) > 0) else
        'paused' if dispatch_paused else
        mac_lane.get('state') or 'idle'
    )
    linux_java_state = (
        'offline' if linux_info.get('status') == 'offline' else
        'running' if (linux_used > 0 or (linux_info.get('bench_active_count') or 0) > 0 or (linux_lane.get('active') or 0) > 0) else
        'paused' if dispatch_paused else
        linux_lane.get('state') or ('idle' if linux_info.get('status') == 'online' else 'unknown')
    )
    win_java_state = (
        'offline' if win_info.get('status') == 'offline' else
        'running' if win_used > 0 else
        win_lane.get('state') or 'idle'
    )
    daycare_state = daycare.get('state') or ('paused' if dispatch_paused else 'idle')
    mb_paused = (Path(qa_home) / 'mac-bedrock/paused').exists() or bool(mb_runner.get('paused'))
    mb_state = 'paused' if mb_paused else (mac_bedrock.get('status') or mb_lane.get('state') or 'idle')
    bg_paused = (Path(qa_home) / 'background-bedrock/paused').exists() or bool(bg_runner.get('paused'))
    bg_state = 'paused' if bg_paused else (bg_bedrock.get('status') or bg_lane.get('state') or 'idle')
    sw_paused = (Path(qa_home) / 'switch-supervisor/paused').exists() or bool(sw_runner.get('paused'))
    sw_state = 'held' if sw_paused else (switch_status.get('status') or sw_lane.get('state') or 'idle')

    linux_avail_gib = None
    if isinstance(linux_info.get('available_bytes'), (int, float)):
        linux_avail_gib = round(linux_info['available_bytes'] / (1024 ** 3), 2)
    linux_disk_gib = None
    if isinstance((linux_info.get('disk') or {}).get('available_bytes'), (int, float)):
        linux_disk_gib = round(linux_info['disk']['available_bytes'] / (1024 ** 3), 2)

    return [
        {
            'id': 'lane-mac-java',
            'platform': 'Mac · Java',
            'family': 'Java',
            'host': 'mac',
            'state': mac_java_state,
            'tone': _tone_for_state(mac_java_state),
            'paused': dispatch_paused,
            'active': mac_used,
            'starting': int(mac_info.get('starting_count') or mac_lane.get('starting') or 0),
            'slots_total': len(mac_slots),
            'slots_used': mac_used,
            'slots': mac_slots,
            'memory_gib': mac_info.get('avail_gib'),
            'memory_pressure': mac_info.get('memory_pressure'),
            'disk_free_gib': None,
            'work_mix': work_mix,
            'scenario': mac_lane.get('scenario'),
            'reason': mac_lane.get('problem') or mac_lane.get('reason') or ('Pool dispatch paused (standing/bench active)' if dispatch_paused else None),
            'stall_age_s': _stall_age((pool_state or {}).get('at_utc'), STALE_HEARTBEAT_S['pool'], now),
            'revision': mac_info.get('latest_revision'),
        },
        {
            'id': 'lane-linux-java',
            'platform': "Dad's Beast · Linux Java",
            'family': 'Java',
            'host': 'linux',
            'state': linux_java_state,
            'tone': _tone_for_state(linux_java_state),
            'paused': dispatch_paused,
            'active': linux_used,
            'starting': int(linux_info.get('starting_count') or linux_lane.get('starting') or 0),
            'slots_total': len(linux_slots),
            'slots_used': linux_used,
            'slots': linux_slots,
            'memory_gib': linux_avail_gib,
            'memory_pressure': None,
            'disk_free_gib': linux_disk_gib,
            'work_mix': work_mix,
            'scenario': linux_lane.get('scenario'),
            'reason': linux_lane.get('problem') or linux_lane.get('reason'),
            'stall_age_s': _stall_age((pool_state or {}).get('at_utc'), STALE_HEARTBEAT_S['pool'], now),
            'revision': ((pool_config or {}).get('fleet_campaign_rollout') or {}).get('linux', {}).get('exact_revision'),
        },
        {
            'id': 'lane-windows-java',
            'platform': "Dad's Beast · Windows Java",
            'family': 'Java',
            'host': 'windows',
            'state': win_java_state,
            'tone': 'idle' if win_java_state == 'offline' else _tone_for_state(win_java_state),
            'paused': False,
            'active': win_used,
            'starting': int(win_info.get('starting_count') or 0),
            'slots_total': len(win_slots),
            'slots_used': win_used,
            'slots': win_slots,
            'memory_gib': win_info.get('available_gib'),
            'memory_pressure': None,
            'disk_free_gib': None,
            'work_mix': {},
            'scenario': win_lane.get('scenario'),
            'reason': 'Booted on demand' if win_java_state == 'offline' else (win_lane.get('problem') or win_lane.get('reason')),
            'stall_age_s': None,
            'revision': ((pool_config or {}).get('fleet_campaign_rollout') or {}).get('windows', {}).get('exact_revision'),
        },
        {
            'id': 'lane-java-daycare',
            'platform': 'Mac · Java Daycare',
            'family': 'Java',
            'host': 'mac',
            'state': daycare_state,
            'tone': _tone_for_state(daycare_state),
            'paused': daycare_state == 'paused',
            'active': 1 if daycare_state in {'running', 'active'} else 0,
            'starting': 0,
            'slots_total': 1,
            'slots_used': 1 if daycare_state in {'running', 'active'} else 0,
            'slots': [],
            'memory_gib': mac_info.get('avail_gib'),
            'memory_pressure': mac_info.get('memory_pressure'),
            'disk_free_gib': None,
            'work_mix': {},
            'scenario': '2-client guest rejoin',
            'reason': daycare.get('reason'),
            'stall_age_s': None,
            'revision': None,
        },
        {
            'id': 'lane-mac-bedrock',
            'platform': 'Mac · Bedrock',
            'family': 'Bedrock',
            'host': 'mac',
            'state': mb_state,
            'tone': _tone_for_state(mb_state),
            'paused': mb_paused,
            'active': 1 if mb_state in {'playing', 'running', 'active'} else 0,
            'starting': 1 if mb_state == 'starting' else 0,
            'slots_total': 1,
            'slots_used': 1 if mb_state in {'playing', 'running', 'active', 'starting'} else 0,
            'slots': [],
            'memory_gib': mac_info.get('avail_gib'),
            'memory_pressure': mac_info.get('memory_pressure'),
            'disk_free_gib': None,
            'work_mix': {},
            'scenario': mac_bedrock.get('scenario') or mb_lane.get('scenario'),
            'reason': mac_bedrock.get('reason') or mb_lane.get('problem'),
            'stall_age_s': None if mb_paused else _stall_age(mac_bedrock.get('observed_at'), STALE_HEARTBEAT_S['mac-bedrock'], now),
            'revision': mac_bedrock.get('revision'),
        },
        {
            'id': 'lane-background-bedrock',
            'platform': 'Background Bedrock Server',
            'family': 'Bedrock',
            'host': 'linux',
            'state': bg_state,
            'tone': 'ok' if bg_state == 'coverage_complete' else _tone_for_state(bg_state),
            'paused': bg_paused,
            'active': 1 if bg_state in {'running', 'playing', 'active'} else 0,
            'starting': 0,
            'slots_total': 1,
            'slots_used': 1 if bg_state in {'running', 'playing', 'active'} else 0,
            'slots': [],
            'memory_gib': linux_avail_gib,
            'memory_pressure': None,
            'disk_free_gib': linux_disk_gib,
            'work_mix': {},
            'scenario': bg_bedrock.get('scenario') or bg_lane.get('scenario'),
            'reason': bg_bedrock.get('reason') or bg_lane.get('problem'),
            'stall_age_s': None if bg_paused else _stall_age(bg_bedrock.get('observed_at'), STALE_HEARTBEAT_S['background-bedrock'], now),
            'revision': (bg_bedrock.get('linux_gameplay') or {}).get('revision') or bg_bedrock.get('revision'),
        },
        {
            'id': 'lane-switch-bedrock',
            'platform': 'Switch · Bedrock',
            'family': 'Bedrock',
            'host': 'switch',
            'state': sw_state,
            'tone': _tone_for_state(sw_state),
            'paused': sw_paused,
            'active': 1 if sw_state in {'running', 'playing', 'active', 'in_game'} else 0,
            'starting': 1 if sw_state == 'starting' else 0,
            'slots_total': 1,
            'slots_used': 1 if sw_state in {'running', 'playing', 'active', 'in_game'} else 0,
            'slots': [],
            'memory_gib': None,
            'memory_pressure': None,
            'disk_free_gib': None,
            'work_mix': {},
            'scenario': switch_status.get('scenario') or sw_lane.get('scenario'),
            'reason': switch_status.get('reason') or sw_lane.get('problem'),
            'stall_age_s': None if sw_paused else _stall_age(switch_status.get('observed_at'), STALE_HEARTBEAT_S['switch-bedrock'], now),
            'revision': switch_status.get('revision'),
        },
    ]


def _collect_hosts(qa_home, host_health, pool_state, switch_status, now):
    mac_mem = (host_health or {}).get('mac', {}).get('memory') or {}
    mac_disk = (host_health or {}).get('mac', {}).get('disk') or {}
    pool_mac = (pool_state or {}).get('mac') or {}
    pool_linux = (pool_state or {}).get('linux') or {}
    pool_win = (pool_state or {}).get('windows') or {}

    if not mac_disk:
        with suppress(OSError):
            st = os.statvfs(qa_home)
            total = st.f_blocks * st.f_frsize
            free = st.f_bavail * st.f_frsize
            mac_disk = {
                'total_gib': round(total / (1024 ** 3), 2),
                'free_gib': round(free / (1024 ** 3), 2),
                'used_pct': round((1.0 - (free / total)) * 100.0, 1) if total > 0 else None,
            }

    mac_avail = mac_mem.get('available_gib') if mac_mem.get('available_gib') is not None else pool_mac.get('avail_gib')
    mac_total = mac_mem.get('total_gib')
    linux_avail = round(pool_linux['available_bytes'] / (1024 ** 3), 2) if isinstance(pool_linux.get('available_bytes'), (int, float)) else None
    linux_disk = pool_linux.get('disk') or {}
    linux_disk_free = round(linux_disk['available_bytes'] / (1024 ** 3), 2) if isinstance(linux_disk.get('available_bytes'), (int, float)) else None
    linux_disk_used = round(linux_disk['used_bytes'] / (1024 ** 3), 2) if isinstance(linux_disk.get('used_bytes'), (int, float)) else None
    linux_disk_total = round((linux_disk_free or 0) + (linux_disk_used or 0), 2) if (linux_disk_free is not None and linux_disk_used is not None) else None

    return [
        {
            'id': 'mac',
            'name': 'Mac Studio / Host',
            'status': 'online',
            'tone': 'warn' if (mac_mem.get('pressure') or 0) > 1 or (mac_disk.get('used_pct') or 0) >= 90 else 'ok',
            'cpu_count': (host_health or {}).get('mac', {}).get('cpu_count'),
            'load_avg': (host_health or {}).get('mac', {}).get('load_avg'),
            'memory_total_gib': mac_total,
            'memory_available_gib': mac_avail,
            'memory_used_gib': mac_mem.get('used_gib'),
            'swap_used_mib': mac_mem.get('swap_used_mib'),
            'memory_pressure': mac_mem.get('pressure') if mac_mem.get('pressure') is not None else pool_mac.get('memory_pressure'),
            'disk_total_gib': mac_disk.get('total_gib'),
            'disk_free_gib': mac_disk.get('free_gib'),
            'disk_used_pct': mac_disk.get('used_pct'),
            'subsystems': (host_health or {}).get('subsystems') or {},
            'observed_at': (host_health or {}).get('observed_at') or (pool_state or {}).get('at_utc'),
        },
        {
            'id': 'linux',
            'name': "Dad's Beast · Linux",
            'status': pool_linux.get('status') or 'unknown',
            'tone': 'ok' if pool_linux.get('status') == 'online' else 'warn',
            'memory_total_gib': None,
            'memory_available_gib': linux_avail,
            'disk_total_gib': linux_disk_total,
            'disk_free_gib': linux_disk_free,
            'disk_used_pct': round((linux_disk_used / linux_disk_total) * 100.0, 1) if linux_disk_total else None,
            'observed_at': (pool_state or {}).get('at_utc'),
        },
        {
            'id': 'windows',
            'name': "Dad's Beast · Windows",
            'status': pool_win.get('status') or 'offline',
            'tone': 'ok' if pool_win.get('status') == 'online' else 'idle',
            'memory_available_gib': pool_win.get('available_gib'),
            'observed_at': (pool_state or {}).get('at_utc'),
        },
        {
            'id': 'switch',
            'name': 'Nintendo Switch Rig',
            'status': (switch_status or {}).get('status') or 'held',
            'tone': _tone_for_state((switch_status or {}).get('status') or 'held'),
            'reason': (switch_status or {}).get('reason'),
            'observed_at': (switch_status or {}).get('observed_at'),
        },
    ]


def _missing_public_rosters(home):
    """Scoped Dojo manifests can exist before the full promotion route is ready."""
    config = _read_json(home / 'knowledge/convergence-config.json', {})
    if not isinstance(config, dict) or config.get('autonomous_selection') is not True:
        return None
    lanes = config.get('candidate_lanes', ['mac', 'linux'])
    if not isinstance(lanes, list) or not lanes:
        return None
    missing = []
    for lane in lanes:
        if lane not in ('mac', 'linux'):
            return None
        root = home / 'bench/ladders' / lane
        version = max((int(p.parent.name[1:]) for p in root.glob('v*/roster*.json')
                       if re.fullmatch(r'v[1-9][0-9]{0,5}', p.parent.name)
                       and re.fullmatch(r'roster(?:-[a-f0-9]{16})?\.json', p.name)), default=0)
        if version < 2 or (root / f'v{version}/roster.json').is_file():
            return None
        missing.append(f'{lane.title()} v{version}')
    return 'Full public promotion roster missing for ' + ', '.join(missing)


def _read_knowledge_summary(qa_home):
    db_path = Path(qa_home) / 'knowledge/knowledge.sqlite3'

    def _query(db):
        out = {'runs': 0, 'wtf_flagged': 0, 'bets_active': 0, 'bets_queued': 0, 'pokes_pending': 0, 'thermostat': None, 'recent_bets': []}
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if 'run' in tables:
            out['runs'] = db.execute('SELECT count(*) FROM run').fetchone()[0]
        if 'wtf' in tables:
            out['wtf_flagged'] = db.execute("SELECT count(*) FROM wtf WHERE score >= 2").fetchone()[0]
        if 'candidate_bet' in tables:
            for state, cnt in db.execute('SELECT state, count(*) FROM candidate_bet GROUP BY state'):
                if state in ('building', 'gating'):
                    out['bets_active'] += cnt
                elif state == 'queued':
                    out['bets_queued'] += cnt
            rows = db.execute(
                'SELECT issue, lane, state, updated_at FROM candidate_bet ORDER BY updated_at DESC LIMIT 6'
            ).fetchall()
            out['recent_bets'] = [dict(r) for r in rows]
        if 'poke' in tables:
            out['pokes_pending'] = db.execute(
                "SELECT count(*) FROM poke WHERE status IN ('queued', 'received', 'delivering', 'in_progress')"
            ).fetchone()[0]
        if 'improvement_cycle' in tables:
            row = db.execute('SELECT snapshot FROM improvement_cycle ORDER BY rowid DESC LIMIT 1').fetchone()
            if row and row[0]:
                with suppress(ValueError):
                    out['thermostat'] = json.loads(row[0])
        return out

    return _query_sqlite_ro(db_path, _query, {
        'runs': 0, 'wtf_flagged': 0, 'bets_active': 0, 'bets_queued': 0,
        'pokes_pending': 0, 'thermostat': None, 'recent_bets': [],
    })


def _read_mission_summary(qa_home):
    db_path = Path(qa_home) / 'meta-supervisor/mission.sqlite3'

    def _query(db):
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        out = {'jobs_active': 0, 'jobs_queued': 0, 'active_guidance': 0, 'ideas': 0}
        if 'jobs' in tables:
            for state, cnt in db.execute('SELECT state, count(*) FROM jobs GROUP BY state'):
                if state == 'running':
                    out['jobs_active'] += cnt
                elif state == 'queued':
                    out['jobs_queued'] += cnt
        if 'qa_guidance' in tables:
            now_s = int(time.time())
            out['active_guidance'] = db.execute('SELECT count(*) FROM qa_guidance WHERE expires > ?', (now_s,)).fetchone()[0]
        if 'qa_ideas' in tables:
            out['ideas'] = db.execute('SELECT count(*) FROM qa_ideas').fetchone()[0]
        return out

    return _query_sqlite_ro(db_path, _query, {'jobs_active': 0, 'jobs_queued': 0, 'active_guidance': 0, 'ideas': 0})


def _audit_for(qa):
    if Path(qa) == Path(QA_HOME):
        return audit_connect()
    # A disposable home must never borrow the installed database or create a new one on a read.
    path = Path(qa) / 'multiverse/audit.sqlite3'
    if not path.is_file():
        raise FileNotFoundError(path)
    return audit_connect(path)


def _read_audit_summary(db=None, qa=QA_HOME):
    def _query(conn):
        out = {'pending_approvals': 0, 'open_reviews': 0, 'last_sync': None, 'recent_records': []}
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if 'approvals' in tables:
            out['pending_approvals'] = conn.execute("SELECT count(*) FROM approvals WHERE state='pending'").fetchone()[0]
        if 'feedback' in tables:
            out['open_reviews'] = conn.execute("SELECT count(*) FROM feedback WHERE parent IS NULL AND state='open'").fetchone()[0]
        if 'metadata' in tables:
            row = conn.execute("SELECT value FROM metadata WHERE key='last_sync'").fetchone()
            out['last_sync'] = row[0] if row else None
        if 'records' in tables:
            rows = conn.execute(
                "SELECT id, kind, at, platform, run_id, title FROM records ORDER BY at DESC LIMIT 12"
            ).fetchall()
            out['recent_records'] = [dict(r) for r in rows]
        return out

    if db is not None:
        try:
            return _query(db)
        except sqlite3.Error:
            return {'pending_approvals': 0, 'open_reviews': 0, 'last_sync': None, 'recent_records': []}
    try:
        with _audit_for(qa) as conn:
            return _query(conn)
    except Exception:
        return {'pending_approvals': 0, 'open_reviews': 0, 'last_sync': None, 'recent_records': []}


def _read_dojo_summary(qa_home):
    root = Path(qa_home) / 'dojo'
    if not root.is_dir():
        return {'drills': [], 'total_rounds': 0}
    drills = []
    total_rounds = 0
    for entry in sorted(root.iterdir()):
        if not entry.is_dir() or entry.name.startswith('.'):
            continue
        state = _read_json(entry / 'state.json')
        if not isinstance(state, dict):
            continue
        rounds = int(state.get('round') or 0)
        total_rounds += rounds
        drills.append({
            'drill': entry.name,
            'round': rounds,
            'best_score': (state.get('best') or {}).get('score'),
            'chains': len(state.get('chains') or []),
        })
    return {'drills': drills, 'total_rounds': total_rounds}


def _read_strategy_summary(qa_home):
    status = _read_json(Path(qa_home) / 'strategy-research/status.json', {}) or {}
    queued = _query_sqlite_ro(
        Path(qa_home) / 'strategy-research/strategy.sqlite3',
        lambda db: db.execute("SELECT count(*) FROM jobs WHERE status IN ('queued','researching')").fetchone()[0],
        0,
    )
    return {'status': status, 'queued': queued}


def _synthesize_recent_entities(qa_home, handoffs, tl_ledger, incidents_list, release_queue, knowledge, audit_summary, now):
    entities = []

    for row in handoffs:
        entities.append({
            'id': f"ho-{row.get('entity_type')}-{row.get('entity_id')}-{int(row.get('at_epoch') or 0)}",
            'at': row.get('at') or _utc_iso(now),
            'at_epoch': row.get('at_epoch') or _parse_ts(row.get('at')) or now,
            'entity_type': row.get('entity_type', 'artifact'),
            'entity_id': str(row.get('entity_id', '')),
            'from_node': row.get('from_node', 'execution-fleet'),
            'to_node': row.get('to_node', 'tight-loop'),
            'status': row.get('status', 'ok'),
            'lane': row.get('lane'),
            'rung': row.get('rung'),
            'revision': row.get('revision'),
            'summary': row.get('summary'),
            'source': 'handoff',
        })

    for row in tl_ledger[-20:]:
        ev = row.get('event')
        ts = _parse_ts(row.get('at') or row.get('completed_at')) or now
        if ev == 'trial':
            entities.append({
                'id': f"tl-trial-{row.get('id', '')}-{int(ts)}",
                'at': _utc_iso(ts),
                'at_epoch': ts,
                'entity_type': 'trial_artifact',
                'entity_id': str(row.get('id') or row.get('rung') or 'trial'),
                'from_node': 'execution-fleet',
                'to_node': 'tight-loop',
                'status': row.get('status') or ('queued' if row.get('why') else 'pass'),
                'rung': row.get('rung'),
                'revision': row.get('revision'),
                'summary': row.get('why') or f"{row.get('rung', '')} ({row.get('status', 'ok')})",
                'source': 'tight-loop',
            })
        elif ev == 'rung-fix':
            entities.append({
                'id': f"tl-pr-{row.get('pr', '')}-{int(ts)}",
                'at': _utc_iso(ts),
                'at_epoch': ts,
                'entity_type': 'patch_pr',
                'entity_id': f"#{row.get('pr')}",
                'from_node': 'tight-loop',
                'to_node': 'release-pipeline',
                'status': 'merged',
                'rung': row.get('rung'),
                'revision': row.get('revision'),
                'summary': f"Merged rung fix for {row.get('rung')}",
                'source': 'tight-loop',
            })
        elif ev == 'worker':
            entities.append({
                'id': f"tl-worker-{row.get('claim', '')}-{int(ts)}",
                'at': _utc_iso(ts),
                'at_epoch': ts,
                'entity_type': 'visual_review',
                'entity_id': str(row.get('id') or row.get('claim')),
                'from_node': 'tight-loop',
                'to_node': 'executive-control',
                'status': 'done',
                'rung': row.get('rung'),
                'summary': str(row.get('result', ''))[:140],
                'source': 'tight-loop',
            })

    for inc in (incidents_list or [])[:8]:
        ts = _parse_ts(inc.get('updated_at') or inc.get('last_at') or inc.get('first_at')) or now
        entities.append({
            'id': f"inc-{inc.get('id')}",
            'at': _utc_iso(ts),
            'at_epoch': ts,
            'entity_type': 'incident',
            'entity_id': str(inc.get('id')),
            'from_node': 'execution-fleet',
            'to_node': 'meta-supervisor',
            'status': inc.get('state') or inc.get('group') or 'open',
            'lane': inc.get('platform'),
            'summary': inc.get('scenario') or inc.get('reason') or inc.get('label'),
            'source': 'incidents',
        })

    for prod in (release_queue.get('production') or [])[:6]:
        ts = _parse_ts(prod.get('at')) or now
        entities.append({
            'id': f"pin-{prod.get('target')}-{(prod.get('revision') or '')[:8]}",
            'at': _utc_iso(ts),
            'at_epoch': ts,
            'entity_type': 'release_pin',
            'entity_id': f"{prod.get('target')} @ {(prod.get('revision') or '')[:8]}",
            'from_node': 'release-pipeline',
            'to_node': 'execution-fleet',
            'status': 'live',
            'lane': prod.get('target'),
            'revision': prod.get('revision'),
            'summary': f"Production pin active on {prod.get('target')}",
            'source': 'releases',
        })

    for bet in knowledge.get('recent_bets') or []:
        ts = _parse_ts(bet.get('updated_at')) or now
        entities.append({
            'id': f"bet-{bet.get('issue')}",
            'at': _utc_iso(ts),
            'at_epoch': ts,
            'entity_type': 'candidate_bet',
            'entity_id': f"#{bet.get('issue')}",
            'from_node': 'convergence-dojo',
            'to_node': 'release-pipeline' if bet.get('state') == 'passed' else 'execution-fleet',
            'status': bet.get('state') or 'queued',
            'lane': bet.get('lane'),
            'summary': f"Structural bet #{bet.get('issue')} ({bet.get('state')})",
            'source': 'knowledge',
        })

    for rec in (audit_summary.get('recent_records') or [])[:6]:
        ts = _parse_ts(rec.get('at')) or now
        entities.append({
            'id': f"rec-{rec.get('id')}",
            'at': _utc_iso(ts),
            'at_epoch': ts,
            'entity_type': 'audit_record',
            'entity_id': str(rec.get('id')),
            'from_node': 'execution-fleet',
            'to_node': 'executive-control',
            'status': rec.get('kind', 'run'),
            'lane': rec.get('platform'),
            'summary': rec.get('title'),
            'record_id': rec.get('id'),
            'source': 'audit',
        })

    entities.sort(key=lambda item: item.get('at_epoch') or 0, reverse=True)
    return entities[:80]


def snapshot(qa_home=QA_HOME, *, db=None, now=None):
    """Build a complete real-time architecture snapshot from $QA_HOME."""
    qa = Path(qa_home)
    ts = time.time() if now is None else float(now)

    # Read primary state files gracefully
    app_status = _read_json(qa / 'meta-supervisor/application-status.json', {}) or {}
    ms_status = _read_json(qa / 'meta-supervisor/status.json', {}) or {}
    providers_state = _read_json(qa / 'meta-supervisor/providers.json', {}) or {}
    steward = _read_json(qa / 'meta-supervisor/steward.json', {}) or {}
    scout = _read_json(qa / 'meta-supervisor/scenario-scout.json', {}) or {}
    pool_config = _read_json(qa / 'dads-beast/pool-config.json', {}) or {}
    pool_state = _read_json(qa / 'dads-beast/pool-state.json', {}) or {}
    tl_hb = _read_json(qa / 'tight-loop/heartbeat.json', {}) or {}
    tl_plateaus = _read_json(qa / 'tight-loop/plateaus.json', {}) or {}
    watch_all_status = _read_json(qa / 'brain/watch-all-status.json', {}) or {}
    avatar_policy = _read_json(qa / 'avatar-policy.json', {}) or {}
    noelle_status = _read_json(qa / 'noelle-lane/status.json', {}) or {}
    promote_status = _read_json(qa / 'release-autopilot/promote-status.json', {}) or {}
    compare_status = _read_json(qa / 'release-autopilot/compare-status.json', {}) or {}
    bedrock_promote_status = _read_json(qa / 'release-autopilot/bedrock-promote-status.json', {}) or {}
    cos_profile = _read_json(qa / 'chief-of-staff/active-profile.json') or _read_json(qa / 'chief-of-staff/profile.json', {}) or {}
    cos_wake = _read_json(qa / 'chief-of-staff/trial-wake.json', {}) or {}
    cos_backlog = _read_json(qa / 'chief-of-staff/standing-review-backlog.json', {}) or {}
    conv_last = _read_json(qa / 'knowledge/convergence-last-review.json', {}) or {}
    host_health = _read_json(qa / 'telemetry/host-health.json', {}) or {}
    switch_status = _read_json(qa / 'switch-supervisor/status.json', {}) or {}
    lessons_data = _read_json(qa / 'brain/lessons.json', [])

    try:
        ctrl = control_status(qa)
    except Exception:
        ctrl = {'runners': [], 'commands': []}
    try:
        rel_queue = release_status(qa)
    except Exception:
        rel_queue = {'production': [], 'candidates': []}
    try:
        spend = watch_spend.snapshot(qa)
    except Exception:
        spend = {'daily_usd': 0.0, 'spent_usd': 0.0, 'phase': 'available', 'look_ceiling_usd': 0.0}

    incidents_list = []
    if db is not None:
        with suppress(Exception):
            incidents_list = incident_queue(db).get('items', [])
    else:
        with suppress(Exception):
            with _audit_for(qa) as conn:
                incidents_list = incident_queue(conn).get('items', [])

    active_calls = _read_active_calls(qa, ts)
    handoffs = _read_handoffs(qa, limit=80)
    slot_owners = _read_slot_owners(qa / 'dads-beast')
    tl_ledger = _tail_jsonl(qa / 'tight-loop/ledger.jsonl', limit=30)
    knowledge = _read_knowledge_summary(qa)
    mission_summary = _read_mission_summary(qa)
    audit_summary = _read_audit_summary(db, qa)
    dojo_summary = _read_dojo_summary(qa)
    strategy_summary = _read_strategy_summary(qa)

    modalities = _build_modalities(qa, pool_config, pool_state, ctrl, slot_owners, ts)
    hosts = _collect_hosts(qa, host_health, pool_state, switch_status, ts)
    recent_entities = _synthesize_recent_entities(
        qa, handoffs, tl_ledger, incidents_list, rel_queue, knowledge, audit_summary, ts,
    )

    # Active calls grouped by subsystem for quick lookup
    calls_by_sub = {}
    for call in active_calls:
        calls_by_sub.setdefault(call.get('subsystem', 'other'), []).append(call)

    # Synthesize active workers from tight-loop heartbeat & application-status when not yet in active-calls
    tl_workers_map = tl_hb.get('workers') if isinstance(tl_hb.get('workers'), dict) else {}
    app_workers = app_status.get('workers') if isinstance(app_status.get('workers'), dict) else {}
    subsystems_proc = (host_health or {}).get('subsystems') or {}

    # Incidents by group
    inc_active = [i for i in incidents_list if i.get('group') == 'active']
    inc_queued = [i for i in incidents_list if i.get('group') == 'queued']
    inc_waiting = [i for i in incidents_list if i.get('group') == 'waiting']

    # Build Nodes across all 7 loops
    nodes = []

    # 1. Execution Fleet nodes (the 7 modalities + Noelle standing lane)
    for mod in modalities:
        nodes.append({
            'id': mod['id'],
            'loop': 'execution-fleet',
            'label': mod['platform'],
            'kind': 'modality',
            'family': mod['family'],
            'host': mod['host'],
            'state': mod['state'],
            'tone': mod['tone'],
            'harness': 'native-runner',
            'model': None,
            'effort': None,
            'active_count': mod['active'],
            'queue_depth': mod['starting'],
            'stall_age_s': mod['stall_age_s'],
            'stall_reason': mod['reason'] if mod['tone'] in ('bad', 'warn') else None,
            'metrics': {
                'slots_used': mod['slots_used'],
                'slots_total': mod['slots_total'],
                'memory_gib': mod['memory_gib'],
                'disk_free_gib': mod['disk_free_gib'],
                'scenario': mod['scenario'],
                'revision': (mod.get('revision') or '')[:12] or None,
            },
            'workers': [
                {'id': f"slot-{s['slot']}", 'label': s.get('owner_script') or f"Slot {s['slot']}",
                 'stage': s.get('role') or 'active', 'target': s.get('target'), 'pid': s.get('pid')}
                for s in mod['slots'] if s['occupied']
            ],
            'view_hash': '#live',
        })

    noelle_state = (
        'draining' if noelle_status.get('draining') else
        'running' if (noelle_status.get('standing_pid') or (subsystems_proc.get('noelle-lane') or {}).get('count')) else
        'idle'
    )
    nodes.append({
        'id': 'noelle-standing',
        'loop': 'execution-fleet',
        'label': 'Noelle Standing Lane',
        'kind': 'scheduler',
        'state': noelle_state,
        'tone': _tone_for_state(noelle_state),
        'harness': 'scripted',
        'model': None,
        'effort': None,
        'active_count': 1 if noelle_state in ('running', 'draining') else 0,
        'queue_depth': 0,
        'stall_age_s': _stall_age(noelle_status.get('observed_at'), STALE_HEARTBEAT_S['noelle-lane'], ts),
        'stall_reason': 'Draining pin switch' if noelle_state == 'draining' else None,
        'metrics': {
            'active_revision': (noelle_status.get('active_revision') or '')[:12] or None,
            'live_pin': (noelle_status.get('live_pin_revision') or '')[:12] or None,
            'draining': bool(noelle_status.get('draining')),
        },
        'workers': ([{'id': 'standing', 'label': 'standing.py', 'stage': noelle_state,
                      'pid': noelle_status.get('standing_pid')}] if noelle_status.get('standing_pid') else []),
        'view_hash': '#scenarios',
    })

    # 2. Watcher Brains nodes
    wa_active = int(watch_all_status.get('active_count') or (subsystems_proc.get('watch-agent') or {}).get('count') or 0)
    wa_running = bool(watch_all_status.get('observed_at') or (subsystems_proc.get('watch-all') or {}).get('count'))
    wa_state = 'running' if wa_running else 'idle'
    watcher_calls = calls_by_sub.get('watcher', [])
    fast_calls = [c for c in watcher_calls if c.get('role') in ('look', 'drive')]
    slow_calls = [c for c in watcher_calls if c.get('role') == 'deep']
    sleep_calls = calls_by_sub.get('sleep-consolidation', [])
    obs_calls = [c for c in calls_by_sub.get('providers', []) if c.get('role') == 'campaign-vision']

    nodes.extend([
        {
            'id': 'watch-all',
            'loop': 'watcher-brains',
            'label': 'Watch-All Daemon',
            'kind': 'daemon',
            'state': wa_state,
            'tone': _tone_for_state(wa_state),
            'harness': 'scripted',
            'model': None,
            'effort': None,
            'active_count': wa_active,
            'queue_depth': 0,
            'stall_age_s': _stall_age(watch_all_status.get('observed_at'), STALE_HEARTBEAT_S['watch-all'], ts),
            'stall_reason': None,
            'metrics': {
                'watched': wa_active,
                'max_watchers': watch_all_status.get('max', 12),
                'scan_ms': watch_all_status.get('scan_ms'),
                'cpu_pct': (subsystems_proc.get('watch-all') or {}).get('cpu_pct'),
            },
            'workers': [
                {'id': name, 'label': name, 'stage': 'watching', 'pid': info.get('pid')}
                for name, info in (watch_all_status.get('watched') or {}).items()
            ],
            'view_hash': '#live',
        },
        {
            'id': 'fast-brain',
            'loop': 'watcher-brains',
            'label': 'Fast Brain (Look & Drive)',
            'kind': 'model',
            'state': 'paused' if spend.get('phase') == 'paused' else ('running' if fast_calls or wa_active else 'idle'),
            'tone': 'bad' if spend.get('phase') == 'paused' else ('warn' if spend.get('phase') == 'looks-only' else ('ok' if fast_calls or wa_active else 'idle')),
            'harness': 'openai',
            'model': (fast_calls[0].get('model') if fast_calls else 'gpt-5-mini'),
            'effort': 'minimal',
            'active_count': len(fast_calls),
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': f"Watcher budget {spend.get('phase')}" if spend.get('phase') != 'available' else None,
            'metrics': {
                'spent_usd': spend.get('spent_usd'),
                'daily_usd': spend.get('daily_usd'),
                'phase': spend.get('phase'),
            },
            'workers': [
                {'id': c['id'], 'label': c.get('target_id') or c.get('role'), 'stage': c.get('stage'),
                 'elapsed_s': c.get('elapsed_s'), 'model': c.get('model')}
                for c in fast_calls
            ],
            'view_hash': '#live',
        },
        {
            'id': 'slow-brain',
            'loop': 'watcher-brains',
            'label': 'Slow Brain (Deep Planner)',
            'kind': 'model',
            'state': 'running' if slow_calls else 'idle',
            'tone': 'ok' if slow_calls else 'idle',
            'harness': (slow_calls[0].get('harness') if slow_calls else 'codex'),
            'model': (slow_calls[0].get('model') if slow_calls else 'gpt-6.1-terra'),
            'effort': (slow_calls[0].get('effort') if slow_calls else 'low'),
            'active_count': len(slow_calls),
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {'active_calls': len(slow_calls)},
            'workers': [
                {'id': c['id'], 'label': c.get('target_id') or 'deep', 'stage': c.get('stage'),
                 'elapsed_s': c.get('elapsed_s'), 'model': c.get('model')}
                for c in slow_calls
            ],
            'view_hash': '#live',
        },
        {
            'id': 'sleep-consolidation',
            'loop': 'watcher-brains',
            'label': 'Sleep Consolidation',
            'kind': 'model',
            'state': 'running' if sleep_calls or 'watcher_lessons' in app_workers else 'idle',
            'tone': 'ok' if sleep_calls or 'watcher_lessons' in app_workers else 'idle',
            'harness': (sleep_calls[0].get('harness') if sleep_calls else 'codex'),
            'model': (sleep_calls[0].get('model') if sleep_calls else 'gpt-6.2-sol'),
            'effort': 'medium',
            'active_count': len(sleep_calls) or (1 if 'watcher_lessons' in app_workers else 0),
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {'lessons_count': len(lessons_data) if isinstance(lessons_data, list) else 0},
            'workers': [{'id': c['id'], 'label': 'sleep.py', 'stage': 'consolidating', 'elapsed_s': c.get('elapsed_s')} for c in sleep_calls],
            'view_hash': '#lessons',
        },
        {
            'id': 'observer-vision',
            'loop': 'watcher-brains',
            'label': 'Observer · WTF Vision',
            'kind': 'model',
            'state': 'running' if obs_calls else 'idle',
            'tone': 'ok' if obs_calls else 'idle',
            'harness': (obs_calls[0].get('harness') if obs_calls else 'codex'),
            'model': (obs_calls[0].get('model') if obs_calls else 'gpt-6.1-terra'),
            'effort': 'low',
            'active_count': len(obs_calls),
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {'wtf_flagged': knowledge.get('wtf_flagged', 0)},
            'workers': [{'id': c['id'], 'label': c.get('role'), 'stage': c.get('stage'), 'elapsed_s': c.get('elapsed_s')} for c in obs_calls],
            'view_hash': '#live',
        },
        {
            'id': 'budget-policy',
            'loop': 'watcher-brains',
            'label': 'Policy & Budget Governor',
            'kind': 'policy',
            'state': spend.get('phase', 'available'),
            'tone': 'ok' if spend.get('phase') == 'available' else ('warn' if spend.get('phase') == 'looks-only' else 'bad'),
            'harness': 'scripted',
            'model': None,
            'effort': None,
            'active_count': 0,
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': f"OpenAI watcher spend ${spend.get('spent_usd', 0):.2f} / ${spend.get('daily_usd', 0):.2f}" if spend.get('phase') != 'available' else None,
            'metrics': {
                'avatar_policy': avatar_policy.get('policy', 'default'),
                'spent_usd': spend.get('spent_usd'),
                'daily_usd': spend.get('daily_usd'),
                'phase': spend.get('phase'),
            },
            'workers': [],
            'view_hash': '#control',
        },
    ])

    # 3. Tight Loop nodes
    tl_calls = calls_by_sub.get('tight-loop', [])
    tl_queued = int(tl_hb.get('queued') or 0)
    tl_plateau_list = tl_hb.get('plateaus') if isinstance(tl_hb.get('plateaus'), list) else sorted(tl_plateaus)
    tl_deferred = tl_hb.get('deferred')
    tl_ts = tl_hb.get('observed_at') or tl_hb.get('at')
    tl_stall = None if tl_deferred else _stall_age(tl_ts, STALE_HEARTBEAT_S['tight-loop'], ts)
    tl_worker_count = max(len(tl_calls), len(tl_workers_map))

    tl_worker_entries = [
        {'id': c['id'], 'label': c.get('target_id') or c.get('rung') or 'worker',
         'stage': c.get('stage'), 'rung': c.get('rung'), 'model': c.get('model'),
         'harness': c.get('harness'), 'elapsed_s': c.get('elapsed_s'), 'pid': c.get('pid')}
        for c in tl_calls
    ]
    seen_targets = {w['label'] for w in tl_worker_entries}
    for claim, trial_id in tl_workers_map.items():
        if trial_id not in seen_targets:
            tl_worker_entries.append({'id': claim, 'label': trial_id, 'stage': 'claimed', 'claim': claim})

    nodes.extend([
        {
            'id': 'tl-scanner',
            'loop': 'tight-loop',
            'label': 'Trial Scanner & Sweep',
            'kind': 'daemon',
            'state': 'paused' if tl_deferred else ('stale' if tl_stall else ('running' if tl_ts else 'idle')),
            'tone': 'idle' if tl_deferred else ('bad' if tl_stall else ('ok' if tl_ts else 'idle')),
            'harness': 'scripted',
            'model': None,
            'effort': None,
            'active_count': 1 if (tl_ts and not tl_deferred) else 0,
            'queue_depth': tl_queued,
            'stall_age_s': tl_stall,
            'stall_reason': tl_deferred or (f'Tight-loop heartbeat stale ({int(tl_stall)}s)' if tl_stall else None),
            'metrics': {'strategy': tl_hb.get('strategy'), 'queued_claims': tl_queued},
            'workers': [],
            'view_hash': '#timeline',
        },
        {
            'id': 'tl-plateaus',
            'loop': 'tight-loop',
            'label': 'Plateau Detector',
            'kind': 'detector',
            'state': 'plateau' if tl_plateau_list else 'healthy',
            'tone': 'warn' if tl_plateau_list else 'ok',
            'harness': 'scripted',
            'model': None,
            'effort': None,
            'active_count': len(tl_plateau_list),
            'queue_depth': len(tl_plateau_list),
            'stall_age_s': None,
            'stall_reason': f"Plateaus active: {', '.join(tl_plateau_list[:4])}" if tl_plateau_list else None,
            'metrics': {'plateaus': tl_plateau_list},
            'workers': [],
            'view_hash': '#rungs',
        },
        {
            'id': 'tl-workers',
            'loop': 'tight-loop',
            'label': 'Tight-Loop Fix Workers',
            'kind': 'worker-pool',
            'state': 'paused' if tl_deferred else ('running' if tl_worker_count else 'idle'),
            'tone': 'idle' if tl_deferred else ('ok' if tl_worker_count else 'idle'),
            'harness': (tl_calls[0].get('harness') if tl_calls else 'codex'),
            'model': (tl_calls[0].get('model') if tl_calls else 'codex-default'),
            'effort': (tl_calls[0].get('effort') if tl_calls else None),
            'active_count': tl_worker_count,
            'queue_depth': tl_queued,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {'active_workers': tl_worker_count, 'queued_claims': tl_queued, 'strategy': tl_hb.get('strategy')},
            'workers': tl_worker_entries,
            'view_hash': '#agents',
        },
        {
            'id': 'tl-violations',
            'loop': 'tight-loop',
            'label': 'Violation Filer & Digest',
            'kind': 'daemon',
            'state': 'running' if (qa / 'mushroom-violation-sweep.json').is_file() else 'idle',
            'tone': 'ok' if (qa / 'mushroom-violation-sweep.json').is_file() else 'idle',
            'harness': 'scripted',
            'model': None,
            'effort': None,
            'active_count': 0,
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {},
            'workers': [],
            'view_hash': '#failures',
        },
    ])

    # 4. Meta-Supervisor & Incident Triage nodes
    ms_stall = _stall_age(app_status.get('observed_at'), STALE_HEARTBEAT_S['meta-supervisor'], ts)
    ms_state = app_status.get('state') or ('stale' if ms_stall else 'idle')
    astra_calls = [c for c in calls_by_sub.get('providers', []) if c.get('role') in ('incident', 'guidance')]
    sol_calls = calls_by_sub.get('incident-worker', [])
    strat_calls = calls_by_sub.get('strategy-research', [])
    steward_paused = steward.get('paused_lanes') if isinstance(steward.get('paused_lanes'), list) else []

    nodes.extend([
        {
            'id': 'ms-coordinator',
            'loop': 'meta-supervisor',
            'label': 'QA App Coordinator',
            'kind': 'orchestrator',
            'state': 'stale' if ms_stall else ms_state,
            'tone': 'bad' if ms_stall else _tone_for_state(ms_state),
            'harness': 'scripted',
            'model': None,
            'effort': None,
            'active_count': len(app_workers),
            'queue_depth': len(inc_queued),
            'stall_age_s': ms_stall,
            'stall_reason': f'Supervisor heartbeat stale ({int(ms_stall)}s)' if ms_stall else None,
            'metrics': {
                'active_phases': sorted(app_workers.keys()),
                'pid': app_status.get('pid'),
                'frontier': (ms_status.get('java_frontier') or {}).get('milestone'),
            },
            'workers': [{'id': phase, 'label': phase, 'stage': 'active', 'pid': pid} for phase, pid in app_workers.items()],
            'view_hash': '#control',
        },
        {
            'id': 'ms-astra',
            'loop': 'meta-supervisor',
            'label': 'Astra · Incident Reviewer',
            'kind': 'model',
            'state': 'running' if (astra_calls or inc_active) else ('queued' if inc_queued else 'idle'),
            'tone': 'ok' if (astra_calls or inc_active) else ('warn' if inc_queued else 'idle'),
            'harness': (astra_calls[0].get('harness') if astra_calls else 'codex'),
            'model': (astra_calls[0].get('model') if astra_calls else 'gpt-6.2-astra'),
            'effort': (astra_calls[0].get('effort') if astra_calls else 'high'),
            'active_count': len(astra_calls) or len(inc_active),
            'queue_depth': len(inc_queued),
            'stall_age_s': None,
            'stall_reason': f'{len(inc_waiting)} incident(s) waiting on owner' if inc_waiting else None,
            'metrics': {'active_incidents': len(inc_active), 'queued_incidents': len(inc_queued), 'waiting_owner': len(inc_waiting)},
            'workers': [
                {'id': c['id'], 'label': c.get('target_id') or c.get('role'), 'stage': c.get('stage'),
                 'elapsed_s': c.get('elapsed_s'), 'model': c.get('model')}
                for c in astra_calls
            ],
            'view_hash': '#incidents',
        },
        {
            'id': 'ms-sol',
            'loop': 'meta-supervisor',
            'label': 'Sol · Patch Builder',
            'kind': 'model',
            'state': 'running' if sol_calls else 'idle',
            'tone': 'ok' if sol_calls else 'idle',
            'harness': (sol_calls[0].get('harness') if sol_calls else 'codex'),
            'model': (sol_calls[0].get('model') if sol_calls else 'gpt-6.2-sol'),
            'effort': (sol_calls[0].get('effort') if sol_calls else 'low'),
            'active_count': len(sol_calls),
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {'active_builds': len(sol_calls)},
            'workers': [
                {'id': c['id'], 'label': c.get('target_id') or 'patch', 'stage': c.get('stage'),
                 'elapsed_s': c.get('elapsed_s'), 'model': c.get('model')}
                for c in sol_calls
            ],
            'view_hash': '#incidents',
        },
        {
            'id': 'ms-steward',
            'loop': 'meta-supervisor',
            'label': 'Steward Loop Detector',
            'kind': 'detector',
            'state': 'attention' if steward_paused else ('running' if steward else 'idle'),
            'tone': 'warn' if steward_paused else ('ok' if steward else 'idle'),
            'harness': 'codex',
            'model': 'gpt-6.1-terra',
            'effort': 'low',
            'active_count': 1 if 'steward' in app_workers else 0,
            'queue_depth': len(steward_paused),
            'stall_age_s': None,
            'stall_reason': f"Steward paused: {', '.join(map(str, steward_paused))}" if steward_paused else None,
            'metrics': {'paused_lanes': steward_paused, 'observed_at': steward.get('at')},
            'workers': [],
            'view_hash': '#control',
        },
        {
            'id': 'ms-research',
            'loop': 'meta-supervisor',
            'label': 'Strategy Research & Scout',
            'kind': 'model',
            'state': 'running' if (strat_calls or (strategy_summary['status'].get('status') == 'researching')) else 'idle',
            'tone': 'ok' if strat_calls else 'idle',
            'harness': (strat_calls[0].get('harness') if strat_calls else 'codex'),
            'model': (strat_calls[0].get('model') if strat_calls else strategy_summary['status'].get('model') or 'gpt-6.2-sol'),
            'effort': None,
            'active_count': len(strat_calls),
            'queue_depth': strategy_summary['queued'],
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {
                'topic': strategy_summary['status'].get('topic'),
                'status': strategy_summary['status'].get('status'),
                'ideas_queued': mission_summary['ideas'],
                'scout_at': scout.get('checked_at'),
            },
            'workers': [
                {'id': c['id'], 'label': c.get('target_id') or 'search', 'stage': c.get('stage'),
                 'elapsed_s': c.get('elapsed_s'), 'model': c.get('model')}
                for c in strat_calls
            ],
            'view_hash': '#scenarios',
        },
        {
            'id': 'ms-replays',
            'loop': 'meta-supervisor',
            'label': 'Canary & Native Replays',
            'kind': 'verifier',
            'state': 'running' if any(p in app_workers for p in ('bedrock_canary', 'native_replay', 'switch_comparison')) else 'idle',
            'tone': 'ok' if any(p in app_workers for p in ('bedrock_canary', 'native_replay', 'switch_comparison')) else 'idle',
            'harness': 'scripted',
            'model': None,
            'effort': None,
            'active_count': sum(1 for p in ('bedrock_canary', 'native_replay', 'switch_comparison', 'windows_feeding') if p in app_workers),
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {},
            'workers': [],
            'view_hash': '#incidents',
        },
    ])

    # 5. Convergence & Skill Dojo nodes
    conv_calls = calls_by_sub.get('convergence', [])
    bet_calls = calls_by_sub.get('bet-factory', [])
    thermo = knowledge.get('thermostat') or {}

    nodes.extend([
        {
            'id': 'cd-knowledge',
            'loop': 'convergence-dojo',
            'label': 'Knowledge Store',
            'kind': 'store',
            'state': 'healthy' if knowledge['runs'] > 0 else 'idle',
            'tone': 'ok' if knowledge['runs'] > 0 else 'idle',
            'harness': 'sqlite',
            'model': None,
            'effort': None,
            'active_count': 0,
            'queue_depth': knowledge['bets_queued'],
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {
                'runs': knowledge['runs'],
                'wtf_flagged': knowledge['wtf_flagged'],
                'temperature': thermo.get('temperature'),
                'entropy': thermo.get('entropy'),
            },
            'workers': [],
            'view_hash': '#dojo',
        },
        {
            'id': 'cd-dreamers',
            'loop': 'convergence-dojo',
            'label': '4 Parallel Dreamer Lenses',
            'kind': 'model',
            'state': 'running' if (conv_calls or 'convergence' in app_workers) else 'idle',
            'tone': 'ok' if (conv_calls or 'convergence' in app_workers) else 'idle',
            'harness': (conv_calls[0].get('harness') if conv_calls else 'codex'),
            'model': (conv_calls[0].get('model') if conv_calls else 'codex-default'),
            'effort': (conv_calls[0].get('effort') if conv_calls else None),
            'active_count': len(conv_calls) or (1 if 'convergence' in app_workers else 0),
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {'last_review': conv_last.get('reviewed_at') or conv_last.get('at')},
            'workers': [
                {'id': c['id'], 'label': c.get('role') or 'dreamer', 'stage': c.get('stage'),
                 'elapsed_s': c.get('elapsed_s'), 'model': c.get('model')}
                for c in conv_calls
            ],
            'view_hash': '#guidance',
        },
        {
            'id': 'cd-bet-factory',
            'loop': 'convergence-dojo',
            'label': 'Bet Factory & Paired Gates',
            'kind': 'worker-pool',
            'state': 'running' if (bet_calls or knowledge['bets_active']) else ('queued' if knowledge['bets_queued'] else 'idle'),
            'tone': 'ok' if (bet_calls or knowledge['bets_active']) else ('warn' if knowledge['bets_queued'] else 'idle'),
            'harness': (bet_calls[0].get('harness') if bet_calls else 'codex'),
            'model': (bet_calls[0].get('model') if bet_calls else 'codex-default'),
            'effort': (bet_calls[0].get('effort') if bet_calls else None),
            'active_count': max(len(bet_calls), knowledge['bets_active']),
            'queue_depth': knowledge['bets_queued'],
            'stall_age_s': None,
            'stall_reason': (_missing_public_rosters(qa) if knowledge['bets_queued']
                             and not (bet_calls or knowledge['bets_active']) else None),
            'metrics': {'active_bets': knowledge['bets_active'], 'queued_bets': knowledge['bets_queued']},
            'workers': [
                {'id': c['id'], 'label': c.get('target_id') or 'bet', 'stage': c.get('stage'),
                 'elapsed_s': c.get('elapsed_s'), 'model': c.get('model')}
                for c in bet_calls
            ],
            'view_hash': '#jobs',
        },
        {
            'id': 'cd-dojo',
            'loop': 'convergence-dojo',
            'label': 'Skill Dojo Annealer',
            'kind': 'optimizer',
            'state': 'running' if any(o.get('role') == 'dojo' for o in slot_owners.values()) else ('healthy' if dojo_summary['drills'] else 'idle'),
            'tone': 'ok' if dojo_summary['drills'] else 'idle',
            'harness': 'annealer',
            'model': None,
            'effort': None,
            'active_count': sum(1 for o in slot_owners.values() if o.get('role') == 'dojo'),
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {
                'drills': len(dojo_summary['drills']),
                'total_rounds': dojo_summary['total_rounds'],
                'drill_names': [d['drill'] for d in dojo_summary['drills'][:6]],
            },
            'workers': [],
            'view_hash': '#dojo',
        },
    ])

    # 6. Release & Promotion Pipeline nodes
    rel_candidates = rel_queue.get('candidates') or []
    rel_production = rel_queue.get('production') or []
    java_auto_active = (
        promote_status.get('phase') not in (None, 'idle')
        or compare_status.get('phase') not in (None, 'idle')
        or 'ship' in app_workers
        or 'release_compare' in app_workers
    )
    bedrock_auto_active = bedrock_promote_status.get('phase') not in (None, 'idle', 'live')

    nodes.extend([
        {
            'id': 'rel-main-ci',
            'loop': 'release-pipeline',
            'label': 'GitHub main Qualification',
            'kind': 'gate',
            'state': 'running' if (promote_status.get('phase') == 'qualifying-main' or rel_candidates) else 'healthy',
            'tone': 'ok',
            'harness': 'github-ci',
            'model': None,
            'effort': None,
            'active_count': len(rel_candidates),
            'queue_depth': len(rel_candidates),
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {'candidates': len(rel_candidates)},
            'workers': [],
            'view_hash': '#jobs',
        },
        {
            'id': 'rel-java-autopilot',
            'loop': 'release-pipeline',
            'label': 'Java Release Autopilot',
            'kind': 'orchestrator',
            'state': 'running' if java_auto_active else 'idle',
            'tone': 'ok' if java_auto_active else 'idle',
            'harness': 'scripted',
            'model': None,
            'effort': None,
            'active_count': int('ship' in app_workers) + int('release_compare' in app_workers),
            'queue_depth': sum(1 for c in rel_candidates if 'java' in str(c.get('target', ''))),
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {
                'promote_phase': promote_status.get('phase'),
                'promote_step': promote_status.get('step'),
                'compare_phase': compare_status.get('phase'),
                'compare_step': compare_status.get('step'),
            },
            'workers': [
                w for w in (
                    ({'id': 'promote', 'label': 'promote', 'stage': promote_status.get('phase'), 'target': promote_status.get('step')}
                     if promote_status.get('phase') and promote_status.get('phase') != 'idle' else None),
                    ({'id': 'compare', 'label': 'compare', 'stage': compare_status.get('phase'), 'target': compare_status.get('step')}
                     if compare_status.get('phase') and compare_status.get('phase') != 'idle' else None),
                ) if w
            ],
            'view_hash': '#jobs',
        },
        {
            'id': 'rel-bedrock-autopilot',
            'loop': 'release-pipeline',
            'label': 'Bedrock Release Autopilot',
            'kind': 'orchestrator',
            'state': bedrock_promote_status.get('phase') or 'idle',
            'tone': _tone_for_state(bedrock_promote_status.get('phase') or 'idle'),
            'harness': 'scripted',
            'model': None,
            'effort': None,
            'active_count': 1 if bedrock_auto_active else 0,
            'queue_depth': sum(1 for c in rel_candidates if 'bedrock' in str(c.get('target', ''))),
            'stall_age_s': None,
            'stall_reason': bedrock_promote_status.get('step') if bedrock_promote_status.get('phase') == 'failed' else None,
            'metrics': {
                'phase': bedrock_promote_status.get('phase'),
                'step': bedrock_promote_status.get('step'),
                'revision': (bedrock_promote_status.get('revision') or '')[:12] or None,
            },
            'workers': [],
            'view_hash': '#jobs',
        },
        {
            'id': 'rel-pins',
            'loop': 'release-pipeline',
            'label': 'Production Pins & Rollout',
            'kind': 'store',
            'state': 'live' if rel_production else 'idle',
            'tone': 'ok' if rel_production else 'idle',
            'harness': 'release-queue',
            'model': None,
            'effort': None,
            'active_count': len(rel_production),
            'queue_depth': 0,
            'stall_age_s': None,
            'stall_reason': None,
            'metrics': {
                'pins': {p.get('target'): (p.get('revision') or '')[:10] for p in rel_production if p.get('target')},
            },
            'workers': [],
            'view_hash': '#jobs',
        },
    ])

    # 7. Executive Control & Audit nodes
    cos_running = bool((subsystems_proc.get('chief-of-staff') or {}).get('count') or (qa / 'chief-of-staff/session.pid').is_file())
    cos_pending_pub = int(cos_wake.get('pending_public') or 0)
    cos_pending_st = int(cos_wake.get('pending_standing') or 0)
    if not cos_pending_st and isinstance(cos_backlog.get('pending'), dict):
        cos_pending_st = sum(int(v or 0) for v in cos_backlog['pending'].values())
    cos_queue_depth = cos_wake.get('queue_depth')
    cos_blocked = bool(cos_wake.get('queue_blocked'))
    cos_harness = str(cos_profile.get('Harness') or 'Codex').lower()
    cos_model = (cos_profile.get('Codex Model') or cos_profile.get('Agy Model')
                 or cos_profile.get('Claude Model') or 'gpt-6.2-sol')
    cos_effort = cos_profile.get('Codex Effort') or cos_profile.get('Agy Effort')

    owner_queue = audit_summary['pending_approvals'] + knowledge['pokes_pending'] + audit_summary['open_reviews']
    nodes.extend([
        {
            'id': 'exec-chief',
            'loop': 'executive-control',
            'label': 'Chief of Staff',
            'kind': 'model',
            'state': 'blocked' if cos_blocked else ('running' if cos_running else 'idle'),
            'tone': 'warn' if cos_blocked else ('ok' if cos_running else 'idle'),
            'harness': cos_harness,
            'model': cos_model,
            'effort': cos_effort,
            'active_count': 1 if cos_running else 0,
            'queue_depth': cos_pending_pub + cos_pending_st + (int(cos_queue_depth) if isinstance(cos_queue_depth, int) else 0),
            'stall_age_s': None,
            'stall_reason': 'Wake queue backpressure active' if cos_blocked else None,
            'metrics': {
                'pending_public': cos_pending_pub,
                'pending_standing': cos_pending_st,
                'queue_depth': cos_queue_depth,
                'queue_blocked': cos_blocked,
                'last_wake': _utc_iso(cos_wake['last_wake']) if isinstance(cos_wake.get('last_wake'), (int, float)) else None,
            },
            'workers': ([{'id': 'cos-session', 'label': f'{cos_harness} · {cos_model}', 'stage': 'standing-charter'}] if cos_running else []),
            'view_hash': '#agents',
        },
        {
            'id': 'exec-owner',
            'loop': 'executive-control',
            'label': 'Owner Controls & Requests',
            'kind': 'human-gate',
            'state': 'attention' if (audit_summary['pending_approvals'] or knowledge['pokes_pending']) else 'healthy',
            'tone': 'warn' if (audit_summary['pending_approvals'] or knowledge['pokes_pending']) else 'ok',
            'harness': 'owner',
            'model': None,
            'effort': None,
            'active_count': mission_summary['active_guidance'],
            'queue_depth': owner_queue,
            'stall_age_s': None,
            'stall_reason': f"{audit_summary['pending_approvals']} approval(s) pending" if audit_summary['pending_approvals'] else None,
            'metrics': {
                'pending_approvals': audit_summary['pending_approvals'],
                'pending_pokes': knowledge['pokes_pending'],
                'active_guidance': mission_summary['active_guidance'],
                'open_reviews': audit_summary['open_reviews'],
            },
            'workers': [],
            'view_hash': '#approvals',
        },
        {
            'id': 'exec-multiverse',
            'loop': 'executive-control',
            'label': 'Multiverse Audit & Telemetry',
            'kind': 'store',
            'state': 'running',
            'tone': 'ok',
            'harness': 'sqlite-sse',
            'model': None,
            'effort': None,
            'active_count': 1,
            'queue_depth': 0,
            'stall_age_s': _stall_age((host_health or {}).get('observed_at'), STALE_HEARTBEAT_S['host-health'], ts),
            'stall_reason': None,
            'metrics': {
                'last_sync': audit_summary['last_sync'],
                'launch_agents': len((host_health or {}).get('launch_agents') or {}),
            },
            'workers': [],
            'view_hash': '#overview',
        },
    ])

    # Build inter-loop & intra-loop edges with strict second-to-second live semantics
    live_window = ts - LIVE_EDGE_WINDOW_S
    recent_window = ts - RECENT_COUNT_WINDOW_S
    live_counts = {}
    pair_counts = {}
    pair_latest = {}
    for ent in recent_entities:
        key = (ent.get('from_node'), ent.get('to_node'))
        ep = ent.get('at_epoch') or 0
        if ep >= live_window:
            live_counts[key] = live_counts.get(key, 0) + 1
        if ep >= recent_window:
            pair_counts[key] = pair_counts.get(key, 0) + 1
        if key not in pair_latest:
            pair_latest[key] = ent

    def _edge(eid, src, dst, src_loop, dst_loop, entity_type, label, *, active_hint=False, intra=False):
        live_cnt = live_counts.get((src, dst), 0) if intra else (
            live_counts.get((src_loop, dst_loop), 0) + live_counts.get((src, dst), 0)
        )
        recent_cnt = pair_counts.get((src, dst), 0) if intra else (
            pair_counts.get((src_loop, dst_loop), 0) + pair_counts.get((src, dst), 0)
        )
        sample = pair_latest.get((src, dst)) if intra else (
            pair_latest.get((src, dst)) or pair_latest.get((src_loop, dst_loop))
        )
        last_epoch = sample.get('at_epoch') if sample else None
        last_age_s = round(max(0.0, ts - float(last_epoch)), 1) if isinstance(last_epoch, (int, float)) else None
        return {
            'id': eid,
            'from': src,
            'to': dst,
            'from_loop': src_loop,
            'to_loop': dst_loop,
            'intra': intra,
            'entity_type': entity_type,
            'label': label,
            'live_count': live_cnt,
            'recent_count': recent_cnt,
            'active': bool(active_hint or live_cnt > 0),
            'last_at': sample.get('at') if sample else None,
            'last_age_s': last_age_s,
            'sample_entity': (
                {'entity_id': sample.get('entity_id'), 'status': sample.get('status'), 'summary': sample.get('summary')}
                if sample else None
            ),
        }

    replay_active = any(p in app_workers for p in ('bedrock_canary', 'native_replay', 'switch_comparison', 'windows_feeding'))
    mac_java_live = any(m['id'] == 'lane-mac-java' and m['active'] > 0 for m in modalities)
    linux_java_live = any(m['id'] == 'lane-linux-java' and m['active'] > 0 for m in modalities)
    edges = [
        # Inter-loop macro pipes — strictly spartan: ONLY active on real live calls or traffic in last 25s
        _edge('e-fleet-watcher', 'lane-mac-java', 'watch-all', 'execution-fleet', 'watcher-brains',
              'screenshot_frame', 'Live game frames', active_hint=wa_active > 0),
        _edge('e-watcher-fleet', 'fast-brain', 'lane-mac-java', 'watcher-brains', 'execution-fleet',
              'watcher_plan', 'Wheel skills & plans', active_hint=bool(fast_calls or slow_calls)),
        _edge('e-fleet-tl', 'lane-linux-java', 'tl-scanner', 'execution-fleet', 'tight-loop',
              'trial_artifact', 'Trials & contact sheets', active_hint=False),
        _edge('e-tl-rel', 'tl-workers', 'rel-main-ci', 'tight-loop', 'release-pipeline',
              'patch_pr', 'Merged rung-fix PRs', active_hint=False),
        _edge('e-tl-exec', 'tl-workers', 'exec-chief', 'tight-loop', 'executive-control',
              'wake_signal', 'Trial reviews & wakes', active_hint=False),
        _edge('e-fleet-ms', 'lane-mac-bedrock', 'ms-coordinator', 'execution-fleet', 'meta-supervisor',
              'incident', 'Failures & blocked lanes', active_hint=bool(inc_active)),
        _edge('e-ms-fleet', 'ms-replays', 'lane-background-bedrock', 'meta-supervisor', 'execution-fleet',
              'control_signal', 'Replays, briefs & pauses', active_hint=bool(sol_calls or strat_calls or replay_active)),
        _edge('e-fleet-cd', 'lane-linux-java', 'cd-knowledge', 'execution-fleet', 'convergence-dojo',
              'postmortem', 'Runs & postmortems', active_hint=False),
        _edge('e-watcher-cd', 'observer-vision', 'cd-knowledge', 'watcher-brains', 'convergence-dojo',
              'lesson', 'WTF verdicts & lessons', active_hint=bool(obs_calls or sleep_calls)),
        _edge('e-cd-rel', 'cd-bet-factory', 'rel-main-ci', 'convergence-dojo', 'release-pipeline',
              'candidate_bet', 'Gate-verified bets', active_hint=bool(bet_calls)),
        _edge('e-rel-fleet', 'rel-pins', 'noelle-standing', 'release-pipeline', 'execution-fleet',
              'release_pin', 'Promoted release pins', active_hint=bool(promote_status.get('phase') == 'promoting' or bedrock_promote_status.get('phase') == 'promoting')),
        _edge('e-exec-ms', 'exec-owner', 'ms-coordinator', 'executive-control', 'meta-supervisor',
              'operator_directive', 'Approvals, pokes & guidance', active_hint=False),
        _edge('e-fleet-audit', 'lane-mac-java', 'exec-multiverse', 'execution-fleet', 'executive-control',
              'audit_record', '45s telemetry & evidence', active_hint=False),

        # Intra-loop detail pipes (Level 1 Focus) — strictly live
        _edge('i-wa-fast', 'watch-all', 'fast-brain', 'watcher-brains', 'watcher-brains', 'screenshot_frame', 'Frames', active_hint=bool(fast_calls), intra=True),
        _edge('i-fast-slow', 'fast-brain', 'slow-brain', 'watcher-brains', 'watcher-brains', 'cortisol_trigger', 'High cortisol', active_hint=bool(slow_calls), intra=True),
        _edge('i-slow-sleep', 'slow-brain', 'sleep-consolidation', 'watcher-brains', 'watcher-brains', 'lesson', 'Episode trace', active_hint=bool(sleep_calls), intra=True),
        _edge('i-policy-fast', 'budget-policy', 'fast-brain', 'watcher-brains', 'watcher-brains', 'budget_gate', 'Spend & policy', active_hint=bool(fast_calls), intra=True),
        _edge('i-tl-scan-plat', 'tl-scanner', 'tl-plateaus', 'tight-loop', 'tight-loop', 'trial_artifact', 'Rung outcomes', active_hint=False, intra=True),
        _edge('i-tl-plat-work', 'tl-plateaus', 'tl-workers', 'tight-loop', 'tight-loop', 'trial_claim', 'Claim dispatch', active_hint=bool(tl_calls), intra=True),
        _edge('i-tl-scan-viol', 'tl-scanner', 'tl-violations', 'tight-loop', 'tight-loop', 'violation', 'Invariant sweeps', active_hint=False, intra=True),
        _edge('i-ms-coord-astra', 'ms-coordinator', 'ms-astra', 'meta-supervisor', 'meta-supervisor', 'incident', 'Triage queue', active_hint=bool(astra_calls or inc_active), intra=True),
        _edge('i-ms-astra-sol', 'ms-astra', 'ms-sol', 'meta-supervisor', 'meta-supervisor', 'diagnosis', 'Fix plan', active_hint=bool(sol_calls), intra=True),
        _edge('i-ms-sol-replays', 'ms-sol', 'ms-replays', 'meta-supervisor', 'meta-supervisor', 'patch_candidate', 'Candidate patch', active_hint=bool(sol_calls or replay_active), intra=True),
        _edge('i-ms-coord-steward', 'ms-coordinator', 'ms-steward', 'meta-supervisor', 'meta-supervisor', 'loop_check', 'Novelty audit', active_hint='steward' in app_workers, intra=True),
        _edge('i-cd-kb-dream', 'cd-knowledge', 'cd-dreamers', 'convergence-dojo', 'convergence-dojo', 'knowledge_brief', 'Evidence brief', active_hint=bool(conv_calls), intra=True),
        _edge('i-cd-dream-bet', 'cd-dreamers', 'cd-bet-factory', 'convergence-dojo', 'convergence-dojo', 'candidate_bet', 'Structural bets', active_hint=bool(bet_calls), intra=True),
        _edge('i-cd-dojo-bet', 'cd-dojo', 'cd-bet-factory', 'convergence-dojo', 'convergence-dojo', 'dojo_winner', 'Annealed params', active_hint=any(o.get('role') == 'dojo' for o in slot_owners.values()), intra=True),
        _edge('i-rel-ci-java', 'rel-main-ci', 'rel-java-autopilot', 'release-pipeline', 'release-pipeline', 'commit', 'Green Java main', active_hint=java_auto_active, intra=True),
        _edge('i-rel-ci-bed', 'rel-main-ci', 'rel-bedrock-autopilot', 'release-pipeline', 'release-pipeline', 'commit', 'Green Bedrock main', active_hint=bedrock_auto_active, intra=True),
        _edge('i-rel-java-pins', 'rel-java-autopilot', 'rel-pins', 'release-pipeline', 'release-pipeline', 'release_pin', 'Promote Java pin', active_hint=promote_status.get('phase') == 'promoting', intra=True),
        _edge('i-rel-bed-pins', 'rel-bedrock-autopilot', 'rel-pins', 'release-pipeline', 'release-pipeline', 'release_pin', 'Promote Bedrock pin', active_hint=bedrock_promote_status.get('phase') == 'promoting', intra=True),
        _edge('i-noelle-mac', 'noelle-standing', 'lane-mac-java', 'execution-fleet', 'execution-fleet', 'scenario_dispatch', 'Creative & heartbeat', active_hint=noelle_state == 'running' and mac_java_live, intra=True),
        _edge('i-noelle-linux', 'noelle-standing', 'lane-linux-java', 'execution-fleet', 'execution-fleet', 'scenario_dispatch', 'Creative & heartbeat', active_hint=noelle_state == 'running' and linux_java_live, intra=True),
        _edge('i-exec-audit-cos', 'exec-multiverse', 'exec-chief', 'executive-control', 'executive-control', 'digest', 'Owner digest', active_hint=False, intra=True),
        _edge('i-exec-owner-cos', 'exec-owner', 'exec-chief', 'executive-control', 'executive-control', 'operator_directive', 'Guidance & pokes', active_hint=False, intra=True),
    ]

    # Build Models breakdown
    models_map = {}

    def _register_model(model_name, harness_name, effort=None, role=None, active=False, provider_status=None):
        key = f"{harness_name}:{model_name}"
        entry = models_map.setdefault(key, {
            'id': key,
            'model': model_name,
            'harness': harness_name,
            'effort': effort,
            'roles': [],
            'active_calls': 0,
            'status': provider_status or 'available',
            'calls': [],
        })
        if role and role not in entry['roles']:
            entry['roles'].append(role)
        if effort and not entry['effort']:
            entry['effort'] = effort
        if provider_status and provider_status != 'available':
            entry['status'] = provider_status
        return entry

    # Seed known configured models
    _register_model('gpt-5-mini', 'openai', 'minimal', 'watcher-look/drive',
                    provider_status='paused' if spend.get('phase') == 'paused' else ('looks-only' if spend.get('phase') == 'looks-only' else 'available'))
    _register_model('gpt-6.1-terra', 'codex', 'low', 'slow-brain / campaign-vision',
                    provider_status=(providers_state.get('codex-terra') or {}).get('status', 'available'))
    _register_model('gpt-6.2-astra', 'codex', 'high', 'incident-review / guidance',
                    provider_status=(providers_state.get('codex-guidance') or {}).get('status', 'available'))
    _register_model('gpt-6.2-sol', 'codex', 'medium', 'implementation / sleep / chief-of-staff',
                    provider_status=(providers_state.get('codex-implementation') or {}).get('status', 'available'))
    _register_model('gemini-4-carbon-medium', 'agy', 'medium', 'research / hourly',
                    provider_status=(providers_state.get('carbon') or {}).get('status', 'available'))
    _register_model('gemini-4-neon-high', 'agy', 'high', 'deep / worker / guidance',
                    provider_status=(providers_state.get('agy-guidance') or {}).get('status', 'available'))

    for call in active_calls:
        entry = _register_model(
            call.get('model') or 'default',
            call.get('harness') or 'unknown',
            call.get('effort'),
            f"{call.get('subsystem')}:{call.get('role')}",
        )
        entry['active_calls'] += 1
        entry['calls'].append(call)

    models_list = sorted(models_map.values(), key=lambda m: (-m['active_calls'], m['harness'], m['model']))

    # Build Queues radar
    queues = [
        {'id': 'tight-loop-claims', 'label': 'Tight-Loop Claims', 'loop': 'tight-loop', 'depth': tl_queued,
         'active': tl_worker_count, 'tone': 'warn' if tl_queued >= 10 else ('ok' if tl_queued else 'idle'), 'view_hash': '#timeline'},
        {'id': 'cos-wake-queue', 'label': 'Chief of Staff Wakes', 'loop': 'executive-control',
         'depth': cos_pending_pub + cos_pending_st, 'active': int(cos_queue_depth) if isinstance(cos_queue_depth, int) else 0,
         'blocked': cos_blocked, 'tone': 'bad' if cos_blocked else ('warn' if (cos_pending_pub + cos_pending_st) >= 8 else 'ok'), 'view_hash': '#agents'},
        {'id': 'incident-queue', 'label': 'QA Incidents', 'loop': 'meta-supervisor', 'depth': len(inc_queued) + len(inc_waiting),
         'active': len(inc_active), 'tone': 'warn' if inc_waiting else ('ok' if not inc_queued else 'warn'), 'view_hash': '#incidents'},
        {'id': 'release-candidates', 'label': 'Release Candidates', 'loop': 'release-pipeline', 'depth': len(rel_candidates),
         'active': int(java_auto_active) + int(bedrock_auto_active), 'tone': 'warn' if len(rel_candidates) >= 5 else 'ok', 'view_hash': '#jobs'},
        {'id': 'candidate-bets', 'label': 'Convergence Bets', 'loop': 'convergence-dojo', 'depth': knowledge['bets_queued'],
         'active': knowledge['bets_active'], 'tone': 'ok', 'view_hash': '#dojo'},
        {'id': 'owner-approvals', 'label': 'Agent Approvals', 'loop': 'executive-control', 'depth': audit_summary['pending_approvals'],
         'active': 0, 'tone': 'warn' if audit_summary['pending_approvals'] else 'ok', 'view_hash': '#approvals'},
        {'id': 'owner-pokes', 'label': 'Owner Pokes', 'loop': 'executive-control', 'depth': knowledge['pokes_pending'],
         'active': 0, 'tone': 'warn' if knowledge['pokes_pending'] else 'ok', 'view_hash': '#pokes'},
        {'id': 'strategy-jobs', 'label': 'Strategy Research', 'loop': 'meta-supervisor', 'depth': strategy_summary['queued'],
         'active': len(strat_calls), 'tone': 'ok', 'view_hash': '#scenarios'},
        {'id': 'mission-jobs', 'label': 'Mission QA Jobs', 'loop': 'release-pipeline', 'depth': mission_summary['jobs_queued'],
         'active': mission_summary['jobs_active'], 'tone': 'ok', 'view_hash': '#jobs'},
    ]

    # Build Unified Stalls radar
    stalls = []
    for node in nodes:
        if node.get('stall_age_s') is not None:
            stalls.append({
                'id': f"stale-{node['id']}",
                'severity': 'bad',
                'kind': 'stale_heartbeat',
                'node_id': node['id'],
                'loop_id': node['loop'],
                'label': node['label'],
                'stall_age_s': node['stall_age_s'],
                'reason': node.get('stall_reason') or f"Heartbeat stale for {int(node['stall_age_s'])}s",
                'view_hash': node.get('view_hash'),
            })
        elif node.get('tone') == 'bad' and node.get('state') not in ('offline',):
            stalls.append({
                'id': f"bad-{node['id']}",
                'severity': 'bad',
                'kind': node.get('state') or 'blocked',
                'node_id': node['id'],
                'loop_id': node['loop'],
                'label': node['label'],
                'stall_age_s': None,
                'reason': node.get('stall_reason') or f"State is {node.get('state')}",
                'view_hash': node.get('view_hash'),
            })
        elif node.get('stall_reason') and node.get('tone') == 'warn':
            stalls.append({
                'id': f"warn-{node['id']}",
                'severity': 'warn',
                'kind': node.get('state') or 'attention',
                'node_id': node['id'],
                'loop_id': node['loop'],
                'label': node['label'],
                'stall_age_s': None,
                'reason': node['stall_reason'],
                'view_hash': node.get('view_hash'),
            })
    stalls.sort(key=lambda s: (0 if s['severity'] == 'bad' else 1, -(s.get('stall_age_s') or 0)))

    # Aggregate Loop summaries
    loops_out = []
    for spec in LOOPS:
        lid = spec['id']
        members = [n for n in nodes if n['loop'] == lid]
        loop_stalls = [s for s in stalls if s['loop_id'] == lid]
        active_cnt = sum(int(n.get('active_count') or 0) for n in members)
        queue_cnt = sum(int(n.get('queue_depth') or 0) for n in members)
        tones = {n['tone'] for n in members}
        if any(s['severity'] == 'bad' for s in loop_stalls) or 'bad' in tones:
            tone = 'bad'
        elif loop_stalls or 'warn' in tones:
            tone = 'warn'
        elif active_cnt > 0 or 'ok' in tones:
            tone = 'ok'
        else:
            tone = 'idle'
        loops_out.append({
            **spec,
            'tone': tone,
            'active_count': active_cnt,
            'queue_depth': queue_cnt,
            'stall_count': len(loop_stalls),
            'node_count': len(members),
            'node_ids': [n['id'] for n in members],
            'models': sorted({n['model'] for n in members if n.get('model')}),
        })

    overall_tone = 'bad' if any(s['severity'] == 'bad' for s in stalls) else ('warn' if stalls else 'ok')
    summary = {
        'overall_tone': overall_tone,
        'active_loops': sum(1 for lp in loops_out if lp['active_count'] > 0),
        'total_loops': len(loops_out),
        'active_calls': len(active_calls),
        'active_workers': sum(len(n.get('workers') or []) for n in nodes),
        'live_modalities': sum(1 for m in modalities if m['active'] > 0),
        'total_modalities': len(modalities),
        'total_queue_depth': sum(int(q.get('depth') or 0) for q in queues),
        'stall_count': len(stalls),
        'watcher_spend': spend,
    }

    return {
        'version': VERSION,
        'observed_at': _utc_iso(ts),
        'observed_epoch': round(ts, 3),
        'summary': summary,
        'loops': loops_out,
        'nodes': nodes,
        'edges': edges,
        'active_calls': active_calls,
        'models': models_list,
        'modalities': modalities,
        'queues': queues,
        'stalls': stalls,
        'hosts': hosts,
        'recent_entities': recent_entities,
    }


def loop_detail(qa_home, loop_id, *, db=None, now=None):
    """Focused snapshot for one loop (Level 1 zoom)."""
    if loop_id not in LOOP_IDS:
        return None
    full = snapshot(qa_home, db=db, now=now)
    loop_meta = next(lp for lp in full['loops'] if lp['id'] == loop_id)
    loop_nodes = [n for n in full['nodes'] if n['loop'] == loop_id]
    loop_edges = [e for e in full['edges'] if e['from_loop'] == loop_id or e['to_loop'] == loop_id]
    loop_queues = [q for q in full['queues'] if q['loop'] == loop_id]
    loop_stalls = [s for s in full['stalls'] if s['loop_id'] == loop_id]
    loop_entities = [
        ent for ent in full['recent_entities']
        if ent.get('from_node') == loop_id or ent.get('to_node') == loop_id
        or ent.get('from_node') in set(loop_meta['node_ids'])
        or ent.get('to_node') in set(loop_meta['node_ids'])
    ]
    return {
        'version': full['version'],
        'observed_at': full['observed_at'],
        'observed_epoch': full['observed_epoch'],
        'loop': loop_meta,
        'nodes': loop_nodes,
        'edges': loop_edges,
        'queues': loop_queues,
        'stalls': loop_stalls,
        'recent_entities': loop_entities[:40],
        'active_calls': [c for c in full['active_calls'] if any(
            w.get('id') == c.get('id') for n in loop_nodes for w in (n.get('workers') or [])
        )],
    }


class ArchitectureHub:
    """Thread-safe TTL cache so concurrent SSE & polling viewers share one scan."""

    def __init__(self, ttl=1.5):
        self.ttl = float(ttl)
        self._lock = Lock()
        self._cached_at = 0.0
        self._cached_home = None
        self._cached_payload = None
        self._cached_json = None

    def get(self, qa_home=QA_HOME, *, force=False):
        qa = Path(qa_home)
        now = time.monotonic()
        with self._lock:
            if (not force and self._cached_payload is not None
                    and self._cached_home == qa and now - self._cached_at < self.ttl):
                return self._cached_payload, self._cached_json
        payload = snapshot(qa)
        encoded = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
        with self._lock:
            self._cached_at = time.monotonic()
            self._cached_home = qa
            self._cached_payload = payload
            self._cached_json = encoded
            return payload, encoded
