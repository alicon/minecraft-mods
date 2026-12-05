"""Verify parkour improvement on independent, matched, fixed-dojo samples."""

from hashlib import sha256
import json
from math import comb, isfinite
import re

AGILITY_PROFILE = 'tools/playtest-harness/src/expedition-agility-profile.json'
AGILITY_PATHS = frozenset(('tools/playtest-harness/src/expedition-agility.mjs', AGILITY_PROFILE))
REQUIRED_NATURAL = frozenset(('S0', 'S1', 'S2'))
MIN_PAIRS = 12


def parkour_samples(payload, revision, host, profile):
    samples = {}
    for line in payload.splitlines():
        row = json.loads(line)
        if not isinstance(row, dict):
            raise ValueError('A parkour receipt must be a JSON object')
        if (row.get('source_revision') != revision or row.get('platform') != host
                or row.get('drill') != 'parkour' or row.get('arm') != 'fixed'
                or row.get('origin') != 'assisted' or row.get('dogVariant') is not False
                or row.get('params') != profile):
            raise ValueError('Parkour evidence must contain fixed player-only receipts for the exact SHA, platform and committed agility profile')
        fingerprint = row.get('fingerprint')
        key = (row.get('session_seed'), row.get('arena'), row.get('level'))
        score = row.get('score')
        if (not all(type(value) is int for value in key) or not re.fullmatch('[0-9a-f]{16}', fingerprint or '')
                or type(score) not in (int, float) or not isfinite(score) or not 0 <= score <= 100
                or key in samples or type(row.get('hud_debug')) is not bool or type(row.get('fps_cap')) is not int
                or not re.fullmatch('[0-9a-f]{64}', row.get('bridge_sha256') or '') or row.get('tick_rate') != 20):
            raise ValueError('Parkour evidence contains an invalid or repeated course')
        samples[key] = (fingerprint, row['fps_cap'], row['hud_debug'], row['bridge_sha256'], score)
    return samples


def verify_parkour_transfer(baseline, challenger, base, candidate, host, base_profile, candidate_profile):
    before_bytes, after_bytes = baseline.read_bytes(), challenger.read_bytes()
    before = parkour_samples(before_bytes, base, host, base_profile)
    after = parkour_samples(after_bytes, candidate, host, candidate_profile)
    if before.keys() != after.keys() or len(before) < MIN_PAIRS:
        raise ValueError(f'Parkour needs at least {MIN_PAIRS} distinct matched courses')
    differences = []
    fingerprints = set()
    for key, (*conditions, score) in before.items():
        *other_conditions, candidate_score = after[key]
        if conditions != other_conditions:
            raise ValueError('Parkour fingerprints, HUD, frame caps and input bridge must match across arms')
        fingerprint = conditions[0]
        if fingerprint not in fingerprints:
            differences.append(candidate_score - score)
            fingerprints.add(fingerprint)
    if len(differences) < MIN_PAIRS:
        raise ValueError(f'Parkour needs at least {MIN_PAIRS} distinct course fingerprints')
    wins = sum(delta > 0 for delta in differences)
    losses = sum(delta < 0 for delta in differences)
    n = wins + losses
    p = sum(comb(n, k) for k in range(wins, n + 1)) / (2 ** n)
    mean = sum(differences) / len(differences)
    if mean <= 0 or p >= 0.05:
        raise ValueError('The candidate did not improve the matched parkour scores')
    return {'pairs': len(differences), 'wins': wins, 'losses': losses, 'mean_gain': mean, 'one_sided_p': p,
            'sha256': {'base': sha256(before_bytes).hexdigest(), 'candidate': sha256(after_bytes).hexdigest()}}
