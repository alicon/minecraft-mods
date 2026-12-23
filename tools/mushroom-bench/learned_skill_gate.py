"""Bind a declared skill registration to public native learning and Dojo evidence."""

from collections import defaultdict
import json
from hashlib import sha256
from math import isfinite
from pathlib import Path
import re

from fixtures import canonical_json
from public_rules_practice import linux_receipt, public_evidence, public_receipt, public_survival_rows, timber_sequence
from skill_chunks import candidates
from curriculum import practice_drill

REGISTRY = 'tools/playtest-harness/src/learned-skills.json'
RULES_TIMBER = {('go_to', 'mine_block'), ('go_to', 'mine_block', 'go_to')}
SHA = re.compile(r'[a-f0-9]{40}')
SKILL = re.compile(r'[a-z][a-z0-9_]{1,47}')
ENTRY_FIELDS = {'drill', 'evidence_revision', 'stage', 'situation', 'objective', 'sequence', 'params'}
FIELDS = ('drill', 'mode', 'arm', 'origin', 'committed_profile', 'session_seed', 'arena', 'level',
          'fingerprint', 'params', 'production_control', 'score')


def registry_delta(before, after):
    """Validate the changed entries in the candidate's source-controlled manifest."""
    if not isinstance(before, dict) or not isinstance(after, dict):
        raise ValueError('The learned-skill registry must map names to entries')
    if not before.keys() <= after.keys():
        raise ValueError('A registration gate cannot remove an existing earned skill')
    changed = {}
    for name, entry in after.items():
        if (not isinstance(name, str) or not SKILL.fullmatch(name)
                or not isinstance(entry, dict) or entry.keys() != ENTRY_FIELDS):
            raise ValueError('Invalid learned-skill registry entry')
        revision, stage, mode, objective, sequence, params = (entry.get(key) for key in (
            'evidence_revision', 'stage', 'situation', 'objective', 'sequence', 'params'))
        if (not isinstance(revision, str) or not SHA.fullmatch(revision) or stage not in ('S0-adopt', 'S1-stone')
                or mode not in ('rules', 'skills', 'watcher') or not isinstance(objective, str) or not objective
                or not isinstance(sequence, list) or not all(isinstance(step, str) for step in sequence)
                or not isinstance(params, dict) or not params):
            raise ValueError(f'Invalid practice provenance for {name}')
        if mode == 'rules':
            drill = 'log' if tuple(sequence) in RULES_TIMBER and objective == 'starter-wood' else None
        else:
            drill = practice_drill(tuple(sequence), mode, objective)
        if not drill or entry.get('drill') != drill:
            raise ValueError(f'{name} does not declare the practiced Dojo drill')
        encoded = canonical_json(entry)
        if name not in before or canonical_json(before[name]) != encoded:
            changed[name] = entry
    return changed


def earned_starts(reports, root):
    starts = defaultdict(set)
    for revision, stage, seed, rows in public_survival_rows(reports, root):
        earned = candidates(rows, require_confirmed=True)
        if sequence := timber_sequence(rows):
            earned.append(dict(situation='rules', objective='starter-wood', sequence=sequence))
        for chunk in earned:
            key = (revision, stage, chunk['situation'], chunk['objective'], tuple(chunk['sequence']))
            starts[key].add(seed)
    return starts


def native_dojo_rows(report, root, revision, drill):
    if not public_evidence(report, root) or not report.is_dir():
        raise ValueError('Registry Dojo evidence must link a public native report')
    request = linux_receipt(report, root)
    parts = report.relative_to(root).parts
    if (request is None or request.get('origin') != 'assisted' or request.get('stage') != 'dojo'
            or request.get('revision') != revision or request.get('environment', {}).get('MUSHROOM_DOJO_DRILL') != drill
            or len(parts) != 6 or parts[0] != revision or parts[4] != 'reports'
            or type(request.get('seed')) is not int or type(request.get('fps_cap')) is not int
            or parts[2] != f"seed-{request.get('seed')}" or request.get('fixture') != parts[2]):
        raise ValueError('Registry Dojo evidence does not match the admitted drill and build')
    results, game, build, status = (report / key for key in ('dojo-results.jsonl', 'game.log', 'source-build.txt', 'status'))
    if not all(public_evidence(path, root) and path.is_file() for path in (results, game, build, status)):
        raise ValueError('Registry Dojo evidence is incomplete or protected')
    if status.read_text().strip() != 'finished' or re.findall(r'^Revision ([a-f0-9]{40})\b', build.read_text(), re.M) != [revision]:
        raise ValueError('Registry Dojo native completion or build differs from the claim')
    count = request['environment'].get('MUSHROOM_DOJO_TRIES')
    if not isinstance(count, str) or not re.fullmatch(r'[1-9][0-9]*', count):
        raise ValueError('Registry Dojo request has no native try count')
    marker = re.compile(rf'\bDojo {re.escape(drill)} finished (?:after )?{count} tries\b')
    with game.open(encoding='utf-8', errors='replace') as log:
        if not any(marker.search(line) for line in log):
            raise ValueError('Registry Dojo result lacks its native completion witness')
    rows = {}
    for line in results.read_text().splitlines():
        row = json.loads(line)
        if not isinstance(row, dict) or not public_receipt(row, root.parent.parent / 'dojo'):
            raise ValueError('Registry Dojo result contains protected or malformed rows')
        if ((row.get('mode'), row.get('arm'), row.get('origin')) != ('fixed', 'fixed', 'assisted')
                or row.get('committed_profile') is not True or row.get('dogVariant') is not False):
            raise ValueError('Registry Dojo result must use the committed player-only fixed profile')
        key = (row.get('session_seed'), row.get('arena'), row.get('level'))
        if not all(type(part) is int for part in key) or key[0] != request.get('seed') or key in rows:
            raise ValueError('Registry Dojo result has an invalid or repeated live arena')
        rows[key] = row
    if len(rows) != int(count):
        raise ValueError('Registry Dojo result lacks the complete native batch')
    return request, rows


def checked_arm(path, qa, revision):
    runs = qa / 'bench/runs'
    if not any(public_evidence(path, root) for root in (qa / 'knowledge/candidate-jobs', runs)) or not path.is_file():
        raise ValueError('Registry Dojo proof must stay under an ordinary public evidence root')
    payload = path.read_bytes()
    receipts = {}
    covered = defaultdict(set)
    rows = [json.loads(line) for line in payload.splitlines()]
    if not rows:
        raise ValueError('Registry Dojo proof is empty')
    for row in rows:
        if (not isinstance(row, dict) or not public_receipt(row, qa / 'dojo')
                or not isinstance(row.get('report'), str) or not isinstance(row.get('drill'), str)
                or row.get('source_revision') != revision or row.get('platform') != 'linux'):
            raise ValueError('Registry Dojo rows must link exact public Linux reports')
        report = Path(row['report'])
        drill = row['drill']
        identity = (row.get('session_seed'), row.get('arena'), row.get('level'))
        if not all(type(part) is int for part in identity):
            raise ValueError('Registry Dojo row uses invalid arena identity')
        if (report, drill) not in receipts:
            receipts[report, drill] = native_dojo_rows(report, runs, revision, drill)
        request, native = receipts[report, drill]
        observed = native.get(identity)
        if (observed is None or not all(key in row and key in observed for key in FIELDS)
                or canonical_json([row[key] for key in FIELDS]) != canonical_json([observed[key] for key in FIELDS])
                or canonical_json([row.get(key) for key in ('bridge_sha256', 'fps_cap', 'tick_rate')]) !=
                canonical_json([request.get(key) for key in ('bridge_sha256', 'fps_cap', 'tick_rate')])
                or any(request['environment'].get(flag) not in ('0', '1')
                       or row.get(key) is not (request['environment'][flag] == '1')
                       for key, flag in (('hud_debug', 'MUSHROOM_EXPEDITION_HUD_DEBUG'),
                                         ('chat_debug', 'MUSHROOM_EXPEDITION_CHAT_DEBUG')))):
            raise ValueError('Registry Dojo proof differs from the native course outcome')
        if identity in covered[report, drill]:
            raise ValueError('Registry Dojo proof repeats a native attempt')
        covered[report, drill].add(identity)
    if any(covered[key] != rows.keys() for key, (_, rows) in receipts.items()):
        raise ValueError('Registry Dojo proof must contain the complete native batch')
    return rows, sha256(payload).hexdigest()


def checked_registry_arms(pairs, qa, base, candidate, host):
    if host != 'linux':
        raise ValueError('The learned-skill proof requires public Linux native receipts')
    checked = {}
    for reference, challenger in pairs:
        base_rows, before = checked_arm(reference, qa, base)
        candidate_rows, after = checked_arm(challenger, qa, candidate)
        drills = {row['drill'] for row in (*base_rows, *candidate_rows)}
        if len(drills) != 1:
            raise ValueError('Registry Dojo proof mixes different drills')
        drill = drills.pop()
        if drill in checked:
            raise ValueError('Registry Dojo proof repeats a drill')
        checked[drill] = ([row['params'] for row in candidate_rows], dict(base=before, candidate=after))
    return checked


def verify_registration(registrations, starts, checked, transfer):
    proved = {}
    for name, entry in registrations.items():
        key = (entry['evidence_revision'], entry['stage'], entry['situation'], entry['objective'], tuple(entry['sequence']))
        if len(starts.get(key, ())) < 2:
            raise ValueError(f'{name} needs two distinct public starts for the same learned sequence')
        drill = entry['drill']
        if drill not in checked or drill not in transfer:
            raise ValueError(f'{name} lacks matched Dojo evidence for its own drill')
        stats = transfer[drill]
        profiles, digests = checked[drill]
        gain, p = stats.get('mean_gain'), stats.get('improvement_p')
        profile_key = canonical_json(entry['params'])
        if (stats.get('sha256') != digests or not profiles or any(canonical_json(profile) != profile_key for profile in profiles)
                or type(gain) not in (int, float) or not isfinite(gain) or gain <= 0
                or type(p) not in (int, float) or not 0 <= p < 0.05):
            raise ValueError(f'{name} did not win its own drill on the exact registered profile')
        proved[name] = dict(drill=drill, stage=entry['stage'], situation=entry['situation'], sequence=entry['sequence'],
                            objective=entry['objective'], evidence_revision=entry['evidence_revision'],
                            starts=len(starts[key]), dojo_sha256=digests)
    return proved
