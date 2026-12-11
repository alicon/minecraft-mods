"""Allocate the existing benchmark leases across training, exams, and exploration."""

from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import sys

_QA_TOOLS = Path(__file__).resolve().parents[1] / 'mushroom-qa'
if _QA_TOOLS.is_dir() and str(_QA_TOOLS) not in sys.path:
    sys.path.insert(0, str(_QA_TOOLS))
try:
    import live_telemetry
except ImportError:
    live_telemetry = None

WORK = ('dojo', 'exam', 'exploration')
TRAINING_FIRST = dict(zip(WORK, (60, 25, 15)))


def mix(config, host):
    weights = config.get('bench_work_mix') if host in ('mac', 'linux') else None
    if weights is None:
        return None
    if (not isinstance(weights, dict) or weights.keys() != set(WORK)
            or any(type(value) is not int or value < 1 for value in weights.values())
            or sum(weights.values()) != 100):
        raise ValueError('bench_work_mix requires positive dojo, exam, and exploration percentages totaling 100')
    return weights


def partition(slots, weights):
    """Use largest remainders for small pools and stable role boundaries for live leases."""
    scaled = {role: slots * weights[role] for role in WORK}
    counts = {role: value // 100 for role, value in scaled.items()}
    order = sorted(WORK, key=lambda role: scaled[role] % 100, reverse=True)
    for role in order[:slots - sum(counts.values())]:
        counts[role] += 1
    # Keep exam leases low, so rollout naturally retains the original gate's first leases.
    return tuple(role for role in ('exam', 'dojo', 'exploration') for _ in range(counts[role]))


def demand_path(pool, host, role):
    return pool / (f'bench-{host}-gate-queue.lock' if role == 'exam' else f'bench-{host}-{role}-demand.lock')


@contextmanager
def request_work(pool, host, role, enabled=True):
    """Mark eligible work while pending. The exam uses its existing exclusive queue."""
    if not enabled or role == 'exam' or host not in ('mac', 'linux'):
        yield None
        return
    demand = demand_path(pool, host, role)
    with demand.open('a') as handle:
        fcntl.flock(handle, fcntl.LOCK_SH)
        if live_telemetry is not None:
            live_telemetry.write_slot_owner(
                demand,
                owner_script=Path(sys.argv[0]).name if sys.argv else 'bench_mix.py',
                role=f'{role}-demand',
                host=host,
            )
        try:
            yield handle
        finally:
            if live_telemetry is not None:
                live_telemetry.clear_slot_owner(demand, pid=os.getpid())


def waiting(pool, host, role):
    path = demand_path(pool, host, role)
    try:
        handle = path.open('r')
    except FileNotFoundError:
        return False
    with handle:
        lock = fcntl.LOCK_SH if role == 'exam' else fcntl.LOCK_EX
        try:
            fcntl.flock(handle, lock | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
    return False


def seat_order(pool, host, assigned, role):
    """Use the role's seats first. A loan lasts only until the admitted trial ends."""
    ordinary = [slot for slot, owner in enumerate(assigned) if owner == role]
    loans = {owner for owner in WORK if owner != role and not waiting(pool, host, owner)}
    return [*ordinary, *(slot for slot, owner in enumerate(assigned) if owner in loans)]
