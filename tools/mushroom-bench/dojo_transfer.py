"""Require a Dojo win and reject measured guard-drill regressions before natural transfer."""
from hashlib import sha256
import json
from math import comb, isfinite
from pathlib import Path
import re

MIN_PAIRS = 12
NATURAL_SUITE = frozenset(('S0-adopt', 'S1-stone', 'S2-iron', 'S3-portal', 'S4-blaze',
                           'S5-eyes', 'S6-end-entry', 'S7-crystals', 'S8-dragon'))


CURRICULUM = Path(__file__).resolve().parents[1] / 'playtest-harness/src/dojo-curriculum.json'
PRODUCTION_CONTROLS = {name: drill['production_control']
                       for name, drill in json.loads(CURRICULUM.read_text())['drills'].items()
                       if 'production_control' in drill}


def uses_production_control(drill, control, params):
    expected = PRODUCTION_CONTROLS.get(drill)
    return (expected is not None and control == expected and isinstance(params, dict)
            and all(params.get(key) == value for key, value in expected['params'].items()))


def read_arm(path, revision, platform, *, control=False):
    payload = path.read_bytes()
    rows = {}
    drills = set()
    for line in payload.splitlines():
        row = json.loads(line)
        if not isinstance(row, dict) or (row.get('source_revision'), row.get('platform'), row.get('arm'),
                                         row.get('origin'), row.get('committed_profile')) != (
                revision, platform, 'fixed', 'assisted', True):
            raise ValueError('Dojo rows must witness the committed fixed profile on the exact SHA and platform')
        drill = row['drill']
        if control and not uses_production_control(drill, row.get('production_control'), row.get('params')):
            raise ValueError(f'{drill} Dojo control must run the shared production routine')
        fingerprint = row.get('fingerprint')
        score = row.get('score')
        identity = (row.get('session_seed'), row.get('arena'), row.get('level'))
        fps, hud, chat = (row.get(key) for key in ('fps_cap', 'hud_debug', 'chat_debug'))
        bridge, tick_rate = row.get('bridge_sha256'), row.get('tick_rate')
        conditions = (fingerprint, fps, hud, chat, bridge, tick_rate)
        if (identity in rows or not all(type(part) is int for part in identity)
                or not re.fullmatch(r'[a-z][a-z-]{1,23}', drill)
                or not re.fullmatch(r'[a-f0-9]{16}', str(fingerprint))
                or not re.fullmatch(r'[a-f0-9]{64}', str(bridge))
                or type(fps) is not int or type(hud) is not bool or type(chat) is not bool or tick_rate != 20
                or type(score) not in (float, int) or not isfinite(score) or not 0 <= score <= 100):
            raise ValueError('Dojo evidence has a repeated course or invalid run conditions')
        drills.add(drill)
        rows[identity] = (conditions, score)
    if len(drills) != 1:
        raise ValueError('Each arm must report one Dojo drill')
    return drills.pop(), rows, sha256(payload).hexdigest()


def p_tail(wins, losses):
    n = wins + losses
    return sum(comb(n, k) for k in range(wins, n + 1)) / 2**n


def compare_dojo(pairs, base, candidate, host):
    result = {}
    for control, challenger in pairs:
        drill, a, before = read_arm(control, base, host, control=True)
        other, b, after = read_arm(challenger, candidate, host)
        if drill in result or drill != other or a.keys() != b.keys():
            raise ValueError('Dojo transfer needs identical, independent matched courses per drill')
        differences = {}
        for key, (conditions, score) in a.items():
            next_conditions, next_score = b[key]
            if conditions != next_conditions:
                raise ValueError(f'{drill} fingerprints, bridge, FPS, tick rate, HUD, and chat settings must match')
            differences.setdefault(conditions[0], next_score - score)
        if len(differences) < MIN_PAIRS:
            raise ValueError(f'{drill} needs at least {MIN_PAIRS} distinct matched arenas')
        wins = sum(delta > 0 for delta in differences.values())
        losses = sum(delta < 0 for delta in differences.values())
        gain = sum(differences.values()) / len(differences)
        improvement = p_tail(wins, losses)
        regression = p_tail(losses, wins)
        if gain < 0 and regression < 0.05:
            raise ValueError(f'{drill} Dojo scores regressed on matched courses')
        result[drill] = dict(pairs=len(differences), mean_gain=gain, improvement_p=improvement,
                             regression_p=regression, sha256={'base': before, 'candidate': after})
    if not any(row['mean_gain'] > 0 and row['improvement_p'] < 0.05 for row in result.values()):
        raise ValueError('The candidate did not improve any matched Dojo drill')
    return result
