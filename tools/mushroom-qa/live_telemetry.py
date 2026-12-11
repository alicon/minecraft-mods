#!/usr/bin/env python3
"""Fail-open, atomic live telemetry helpers for the Mushroom QA harness.

Every write in this module is strictly fail-open: serialization, permission, or
disk errors return False / no-op instead of interrupting tests or agents.
Lock semantics (flock on existing *.lock files) are never altered.
"""

from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import time

HANDOFF_MAX_BYTES = 4 * 1024 * 1024
STALE_CALL_GRACE_S = 120
_CURRENT_CALL = ContextVar('mushroom_live_telemetry_active_call', default=None)


def note_child_pid(pid):
    """Record a spawned subprocess PID on the enclosing active_call, if any. Never raises."""
    try:
        current = _CURRENT_CALL.get()
        if current is not None and type(pid) is int and pid > 0:
            return current.update(child_pid=pid)
        return False
    except Exception:
        return False


def default_qa_home():
    if override := os.environ.get('MUSHROOM_QA_HOME'):
        return Path(override).expanduser()
    if sys.platform == 'linux':
        return Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'MushroomQA'
    return Path.home() / 'Library/Application Support/MushroomQA'


def _qa_path(qa_home=None):
    return Path(qa_home) if qa_home is not None else default_qa_home()


def utc_now(ts=None):
    moment = time.time() if ts is None else float(ts)
    return datetime.fromtimestamp(moment, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def telemetry_dir(qa_home=None):
    return _qa_path(qa_home) / 'telemetry'


def active_calls_dir(qa_home=None):
    return telemetry_dir(qa_home) / 'active-calls'


def handoffs_path(qa_home=None):
    return telemetry_dir(qa_home) / 'handoffs.jsonl'


def host_health_path(qa_home=None):
    return telemetry_dir(qa_home) / 'host-health.json'


def slot_owner_path(lock_path):
    lock = Path(lock_path)
    return lock.with_name(lock.name + '.owner.json')


def write_json_atomic(path, payload):
    """Write JSON atomically via temp file + os.replace. Never raises."""
    temp_name = None
    try:
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode='w',
            encoding='utf-8',
            dir=target.parent,
            prefix=f'.{target.name}.',
            suffix='.tmp',
            delete=False,
        ) as handle:
            temp_name = handle.name
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write('\n')
        os.replace(temp_name, target)
        temp_name = None
        return True
    except Exception:
        if temp_name:
            try:
                os.unlink(temp_name)
            except OSError:
                pass
        return False


def pid_alive(pid):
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


class ActiveCallHandle:
    """Mutable handle for an in-flight model or agent execution."""

    def __init__(self, path, record):
        self.path = Path(path) if path is not None else None
        self.record = dict(record)
        self._closed = False

    def flush(self):
        if self._closed or self.path is None:
            return False
        self.record['updated_at'] = utc_now()
        return write_json_atomic(self.path, self.record)

    def update(self, **fields):
        if self._closed:
            return False
        for key, value in fields.items():
            if value is not None:
                self.record[key] = value
        return self.flush()

    def close(self):
        if self._closed:
            return
        self._closed = True
        if self.path is None:
            return
        try:
            self.path.unlink(missing_ok=True)
        except Exception:
            pass


@contextmanager
def active_call(
    qa_home=None,
    *,
    subsystem,
    role,
    harness=None,
    model=None,
    effort=None,
    target_id=None,
    lane=None,
    rung=None,
    stage='running',
    timeout_s=None,
    pid=None,
    child_pid=None,
    extra=None,
):
    """Track an in-flight LLM/agent invocation in $QA_HOME/telemetry/active-calls/."""
    now = time.time()
    owner_pid = os.getpid() if pid is None else pid
    call_id = f'{owner_pid}-{secrets.token_hex(4)}'
    record = {
        'id': call_id,
        'subsystem': str(subsystem),
        'role': str(role),
        'harness': harness,
        'model': model,
        'effort': effort,
        'target_id': target_id,
        'lane': lane,
        'rung': rung,
        'stage': stage,
        'pid': owner_pid,
        'child_pid': child_pid,
        'started_at': utc_now(now),
        'started_epoch': round(now, 3),
        'updated_at': utc_now(now),
        'timeout_s': timeout_s,
    }
    if isinstance(extra, dict) and extra:
        record['extra'] = extra
    path = None
    try:
        path = active_calls_dir(qa_home) / f'{call_id}.json'
    except Exception:
        path = None
    handle = ActiveCallHandle(path, record)
    handle.flush()
    token = _CURRENT_CALL.set(handle)
    try:
        yield handle
    finally:
        _CURRENT_CALL.reset(token)
        handle.close()


def read_active_calls(qa_home=None, *, prune=True, now=None):
    """Read live active-call records, optionally pruning dead PIDs or expired calls."""
    current = time.time() if now is None else float(now)
    directory = active_calls_dir(qa_home)
    if not directory.is_dir():
        return []
    live = []
    try:
        entries = sorted(directory.glob('*.json'))
    except OSError:
        return []
    for entry in entries:
        try:
            data = json.loads(entry.read_text(encoding='utf-8'))
        except Exception:
            if prune:
                try:
                    if current - entry.stat().st_mtime > 30:
                        entry.unlink(missing_ok=True)
                except OSError:
                    pass
            continue
        if not isinstance(data, dict):
            continue
        pid = data.get('pid')
        started = data.get('started_epoch')
        timeout_s = data.get('timeout_s')
        elapsed = max(0.0, current - float(started)) if isinstance(started, (int, float)) else 0.0
        expired = isinstance(timeout_s, (int, float)) and timeout_s > 0 and elapsed > (timeout_s + STALE_CALL_GRACE_S)
        alive = pid_alive(pid)
        if not alive or expired:
            if prune:
                try:
                    entry.unlink(missing_ok=True)
                except OSError:
                    pass
            continue
        item = dict(data)
        item['elapsed_s'] = round(elapsed, 1)
        live.append(item)
    live.sort(key=lambda item: item.get('started_epoch', 0))
    return live


def record_handoff(
    qa_home=None,
    *,
    entity_type,
    entity_id,
    from_node,
    to_node,
    status='ok',
    lane=None,
    rung=None,
    revision=None,
    issue=None,
    pr=None,
    summary=None,
    extra=None,
    max_bytes=HANDOFF_MAX_BYTES,
):
    """Append a cross-subsystem entity handoff event with bounded size rotation."""
    try:
        now = time.time()
        event = {
            'at': utc_now(now),
            'at_epoch': round(now, 3),
            'entity_type': str(entity_type),
            'entity_id': str(entity_id),
            'from_node': str(from_node),
            'to_node': str(to_node),
            'status': str(status),
        }
        for key, value in (
            ('lane', lane),
            ('rung', rung),
            ('revision', revision),
            ('issue', issue),
            ('pr', pr),
            ('summary', summary),
            ('extra', extra),
        ):
            if value is not None:
                event[key] = value
        target = handoffs_path(qa_home)
        target.parent.mkdir(parents=True, exist_ok=True)
        lock_file = target.with_suffix('.lock')
        line = json.dumps(event, ensure_ascii=False, separators=(',', ':')) + '\n'
        with lock_file.open('a', encoding='utf-8') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if target.is_file() and max_bytes and target.stat().st_size >= max_bytes:
                rotated = target.with_name(target.name + '.1')
                os.replace(target, rotated)
            with target.open('a', encoding='utf-8') as stream:
                stream.write(line)
        return True
    except Exception:
        return False


def read_handoffs(qa_home=None, *, limit=100, since_epoch=None):
    """Read recent handoff events (newest last, up to limit)."""
    target = handoffs_path(qa_home)
    files = []
    rotated = target.with_name(target.name + '.1')
    if rotated.is_file():
        files.append(rotated)
    if target.is_file():
        files.append(target)
    if not files:
        return []
    events = []
    for path in files:
        try:
            with path.open('rb') as handle:
                size = path.stat().st_size
                if size > 512_000:
                    handle.seek(size - 512_000)
                    handle.readline()
                raw = handle.read().decode('utf-8', errors='replace')
        except OSError:
            continue
        for line in raw.splitlines():
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue
            if since_epoch is not None:
                at_epoch = row.get('at_epoch')
                if not isinstance(at_epoch, (int, float)) or at_epoch < since_epoch:
                    continue
            events.append(row)
    if limit is not None and len(events) > limit:
        events = events[-limit:]
    return events


def write_slot_owner(
    lock_path,
    *,
    owner_script,
    role=None,
    target=None,
    revision=None,
    host=None,
    slot=None,
    pid=None,
    extra=None,
):
    """Write sibling .owner.json metadata next to a held flock file. Never raises."""
    now = time.time()
    payload = {
        'lock': Path(lock_path).name,
        'pid': os.getpid() if pid is None else pid,
        'owner_script': str(owner_script),
        'role': role,
        'target': target,
        'revision': revision,
        'host': host,
        'slot': slot,
        'acquired_at': utc_now(now),
        'acquired_epoch': round(now, 3),
    }
    if isinstance(extra, dict) and extra:
        payload['extra'] = extra
    return write_json_atomic(slot_owner_path(lock_path), payload)


def clear_slot_owner(lock_path, *, pid=None):
    """Remove sibling .owner.json metadata if owned by pid (or unconditionally if pid is None)."""
    try:
        meta = slot_owner_path(lock_path)
        if not meta.is_file():
            return True
        if pid is not None:
            try:
                existing = json.loads(meta.read_text(encoding='utf-8'))
                if isinstance(existing, dict) and existing.get('pid') not in (None, pid):
                    return False
            except Exception:
                pass
        meta.unlink(missing_ok=True)
        return True
    except Exception:
        return False


def _lock_is_held(lock_path):
    try:
        with Path(lock_path).open('r') as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                return True
        return False
    except OSError:
        return False


def read_slot_owners(pool_dir, *, prune=False):
    """Return {lock_filename: owner_dict} for active benchmark/demand locks."""
    directory = Path(pool_dir)
    if not directory.is_dir():
        return {}
    owners = {}
    try:
        entries = sorted(directory.glob('bench-*.lock.owner.json'))
    except OSError:
        return {}
    for entry in entries:
        try:
            data = json.loads(entry.read_text(encoding='utf-8'))
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        lock_name = entry.name.removesuffix('.owner.json')
        lock_file = directory / lock_name
        pid = data.get('pid')
        held = _lock_is_held(lock_file)
        alive = pid_alive(pid)
        if not held and not alive:
            if prune:
                try:
                    entry.unlink(missing_ok=True)
                except OSError:
                    pass
            continue
        item = dict(data)
        item['lock_held'] = held
        item['pid_alive'] = alive
        owners[lock_name] = item
    return owners
