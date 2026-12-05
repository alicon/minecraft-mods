"""Information value of scored outcomes from identical QA inputs."""

from hashlib import sha256
import json
from math import log2

from results import wilson95


INPUTS = ('mod_build', 'harness', 'minecraft', 'scenario', 'fixture', 'platform', 'lane')
IDENTICAL_LIMIT = 5
CI_WIDTH_LIMIT = 0.20
HEARTBEAT_SECONDS = 4 * 60 * 60


def fingerprint(inputs):
    if set(inputs) != set(INPUTS) or any(not isinstance(value, str) or not value.strip() for value in inputs.values()):
        raise ValueError('A QA fingerprint requires all seven immutable inputs')
    canonical = json.dumps({field: inputs[field] for field in INPUTS}, separators=(',', ':'))
    return sha256(canonical.encode()).hexdigest()


def information(outcomes):
    """Summarize chronological valid gameplay outcomes, excluding rig failures."""
    scored = [outcome for outcome in outcomes if outcome in ('pass', 'fail')]
    n = len(scored)
    if not n:
        return {'n': 0, 'p': None, 'entropy': None, 'ci95_width': None,
                'streak': 0, 'settled': False, 'known_failure': False}
    passes = scored.count('pass')
    p = passes / n
    entropy = -(p * log2(p) + (1 - p) * log2(1 - p)) if 0 < p < 1 else 0.0
    low, high = wilson95(passes, n)
    last = scored[-1]
    streak = 0
    for outcome in reversed(scored):
        if outcome != last:
            break
        streak += 1
    deterministic = streak >= IDENTICAL_LIMIT
    return {'n': n, 'p': p, 'entropy': entropy, 'ci95_width': high - low, 'streak': streak,
            'settled': deterministic or high - low <= CI_WIDTH_LIMIT,
            'known_failure': deterministic and last == 'fail'}
