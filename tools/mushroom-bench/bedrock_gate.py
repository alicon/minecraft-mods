#!/usr/bin/env python3
"""Evaluate Bedrock add-on promotion gates by reusing the shared #194 rung gate."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile

_BENCH_DIR = Path(__file__).resolve().parent
if str(_BENCH_DIR) not in sys.path:
    sys.path.insert(0, str(_BENCH_DIR))

from gate import BEDROCK_PLATFORMS, compare_gate, gate_table
from results import summarize


PLATFORM_HOST = {
    'linux-bedrock': 'linux',
    'mac-bedrock': 'mac',
    'windows-bedrock': 'windows',
    'switch': 'switch',
}

PLATFORM_LANE = {
    'linux-bedrock': 'Linux · Bedrock',
    'mac-bedrock': 'Mac · Bedrock',
    'windows-bedrock': 'Windows · Bedrock',
    'switch': 'Switch · Bedrock',
}

HEX_ID = re.compile(r'^[0-9a-f]{7,64}$')
SAFE_ID = re.compile(r'^[A-Za-z0-9._-]{1,128}$')


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _read_json(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _write_json_atomic(path: Path, payload: dict) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f'.{path.name}.')
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            json.dump(payload, handle, indent=2, sort_keys=True)
            handle.write('\n')
        os.replace(tmp_path, path)
    finally:
        tmp_path.unlink(missing_ok=True)
    return path


def _validate_platform(platform: str) -> str:
    if platform not in BEDROCK_PLATFORMS:
        raise ValueError(f'Unknown Bedrock platform: {platform!r}')
    return platform


def gate_receipt_path(qa_home: Path, platform: str, candidate: str) -> Path:
    _validate_platform(platform)
    if not isinstance(candidate, str) or not SAFE_ID.fullmatch(candidate):
        raise ValueError(f'Invalid Bedrock gate candidate identifier: {candidate!r}')
    return Path(qa_home) / 'bench' / 'gates' / 'bedrock' / f'{platform}-{candidate}.json'


def write_gate_receipt(qa_home: Path, decision: dict) -> Path:
    platform = _validate_platform(decision['platform'])
    candidate = decision['candidate']
    path = gate_receipt_path(qa_home, platform, candidate)
    return _write_json_atomic(path, decision)


def _normalize_trial(segment: str, trial: dict, *, platform: str, lane: str) -> dict:
    host = trial.get('host') or PLATFORM_HOST[platform]
    fixture = str(trial.get('fixture') or trial.get('world') or segment)
    seed = trial.get('seed')
    if seed is None:
        seed = 0
    origin = str(trial.get('origin') or 'prepared')
    fixture_sha = str(
        trial.get('fixture_sha256')
        or trial.get('server_sha256')
        or hashlib.sha256(f'{platform}:{segment}:{fixture}'.encode('utf-8')).hexdigest()
    )
    normalized = dict(trial)
    normalized.update(
        host=host,
        platform=platform,
        lane=trial.get('lane') or lane,
        fixture=fixture,
        seed=seed,
        origin=origin,
        fixture_sha256=fixture_sha,
    )
    if 'category' not in normalized:
        normalized['category'] = None
    return normalized


def _trial_key(trial: dict) -> tuple:
    return (trial['fixture'], trial['seed'], trial['origin'], trial['fixture_sha256'])


def load_bedrock_trials(
    qa_home: Path,
    *,
    platform: str,
    revision: str | None = None,
    addon_sha256: str | None = None,
    lane: str | None = None,
) -> dict[str, list[dict]]:
    """Load shared bench/results/<rev>/bedrock-*.json trials for one Bedrock platform."""
    _validate_platform(platform)
    results_root = Path(qa_home) / 'bench' / 'results'
    if not results_root.is_dir():
        return {}

    expected_lane = lane or PLATFORM_LANE[platform]
    if revision:
        rev_dirs = [results_root / revision]
    else:
        rev_dirs = sorted(p for p in results_root.iterdir() if p.is_dir())

    by_segment: dict[str, list[tuple[str, dict]]] = {}
    for rev_dir in rev_dirs:
        if not rev_dir.is_dir():
            continue
        for receipt_path in sorted(rev_dir.glob('bedrock-*.json')):
            receipt = _read_json(receipt_path)
            if not receipt or receipt.get('scope') != 'bedrock':
                continue
            if receipt.get('platform') != platform:
                continue
            if lane and receipt.get('lane') != lane:
                continue
            finished_at = str(receipt.get('finished_at') or '')
            receipt_lane = receipt.get('lane') or expected_lane
            for seg_name, seg_data in (receipt.get('segments') or {}).items():
                if not isinstance(seg_data, dict):
                    continue
                for raw_trial in seg_data.get('runs') or ():
                    if not isinstance(raw_trial, dict):
                        continue
                    if addon_sha256 and raw_trial.get('addon_sha256') != addon_sha256:
                        continue
                    trial = _normalize_trial(seg_name, raw_trial, platform=platform, lane=receipt_lane)
                    if receipt.get('observer_handoff') is True:
                        trial['observer_handoff'] = True
                    if receipt.get('watcher_enabled') is True:
                        trial['watcher_enabled'] = True
                    trial.setdefault('revision', receipt.get('revision'))
                    trial.setdefault('run_id', receipt.get('run_id'))
                    trial.setdefault('finished_at', finished_at)
                    by_segment.setdefault(seg_name, []).append((finished_at, trial))

    ordered: dict[str, list[dict]] = {}
    for seg_name, entries in by_segment.items():
        entries.sort(key=lambda item: (item[0], str(item[1].get('run_id') or '')))
        ordered[seg_name] = [trial for _, trial in entries]
    return ordered


def _dedupe_latest(trials: list[dict]) -> dict[tuple, dict]:
    """Keep the most recent trial for each unique roster key."""
    latest: dict[tuple, dict] = {}
    for trial in trials:
        latest[_trial_key(trial)] = trial
    return latest


def evaluate_owner_smoke(
    qa_home: Path,
    *,
    platform: str,
    candidate: str,
    addon_sha256: str | None = None,
    lane: str | None = None,
    smoke_receipt: dict | None = None,
) -> dict:
    """Path 1 (owner-requested): verify a passing native Bedrock smoke canary."""
    _validate_platform(platform)
    resolved_lane = lane or PLATFORM_LANE[platform]
    matched_passes = []
    rejected_reasons = []

    if smoke_receipt is not None:
        if smoke_receipt.get('observer_handoff') is True:
            rejected_reasons.append('observer intervention is disallowed')
        elif smoke_receipt.get('watcher_enabled') is True:
            rejected_reasons.append('watcher-assisted evidence is disallowed')
        elif addon_sha256 and smoke_receipt.get('addon_sha256') and smoke_receipt['addon_sha256'] != addon_sha256:
            rejected_reasons.append('smoke receipt addon_sha256 mismatch')
        elif smoke_receipt.get('verified') is True or smoke_receipt.get('status') == 'passed' or smoke_receipt.get('outcome') == 'pass':
            matched_passes.append({
                'segment': smoke_receipt.get('scenario_id') or smoke_receipt.get('case') or 'native-smoke',
                'run_id': smoke_receipt.get('run') or smoke_receipt.get('run_id') or candidate,
                'evidence_sha256': smoke_receipt.get('evidence_sha256'),
                'addon_sha256': smoke_receipt.get('addon_sha256') or addon_sha256,
            })
        else:
            rejected_reasons.append(str(smoke_receipt.get('reason') or 'native smoke did not pass'))
    else:
        trials_by_seg = load_bedrock_trials(
            qa_home, platform=platform, revision=candidate, addon_sha256=addon_sha256, lane=lane,
        )
        for seg_name, trials in sorted(trials_by_seg.items()):
            for trial in trials:
                if trial.get('observer_handoff') is True or trial.get('watcher_enabled') is True:
                    continue
                if trial.get('outcome') == 'pass':
                    matched_passes.append({
                        'segment': seg_name,
                        'run_id': trial.get('run_id'),
                        'report': trial.get('report'),
                        'addon_sha256': trial.get('addon_sha256'),
                    })

    passed = bool(matched_passes) and not rejected_reasons
    return {
        'version': 1,
        'scope': 'bedrock',
        'path': 'owner-smoke',
        'change_origin': 'owner',
        'platform': platform,
        'lane': resolved_lane,
        'hosts': [PLATFORM_HOST[platform]],
        'candidate': candidate,
        'candidate_addon_sha256': addon_sha256,
        'verdict': 'PASS' if passed else 'REJECT',
        'reason': (
            f'Owner-requested native smoke passed ({len(matched_passes)} verified receipt(s))'
            if passed
            else ('; '.join(rejected_reasons) or f'No verified passing {platform} native smoke receipt for {candidate}')
        ),
        'smoke_trials': matched_passes,
        'evaluated_at': _utc_now(),
    }


def evaluate_bedrock_rung_gate(
    qa_home: Path,
    *,
    platform: str,
    base: str,
    candidate: str,
    segments: list[str] | tuple[str, ...] | None = None,
    claims: list[str] | tuple[str, ...] = (),
    change_kind: str = 'fix',
    lane: str | None = None,
    base_addon_sha256: str | None = None,
    candidate_addon_sha256: str | None = None,
    suite_sha256: str | None = None,
) -> dict:
    """Path 2 (agent-found): evaluate matched base vs candidate Bedrock rungs with gate.compare_gate."""
    _validate_platform(platform)
    resolved_lane = lane or PLATFORM_LANE[platform]
    host = PLATFORM_HOST[platform]

    base_all = load_bedrock_trials(
        qa_home, platform=platform, revision=base, addon_sha256=base_addon_sha256, lane=lane,
    )
    cand_all = load_bedrock_trials(
        qa_home, platform=platform, revision=candidate, addon_sha256=candidate_addon_sha256, lane=lane,
    )

    requested_segments = list(segments) if segments else sorted(set(base_all) & set(cand_all))
    if not requested_segments:
        return {
            'version': 1,
            'scope': 'bedrock',
            'path': 'rung-gate',
            'change_origin': 'agent',
            'platform': platform,
            'lane': resolved_lane,
            'hosts': [host],
            'base': base,
            'candidate': candidate,
            'base_addon_sha256': base_addon_sha256,
            'candidate_addon_sha256': candidate_addon_sha256,
            'verdict': 'REJECT',
            'reason': f'No overlapping {platform} rung receipts found for base {base} and candidate {candidate}',
            'segments': {},
            'evaluated_segments': [],
            'matched_pairs': 0,
            'evaluated_at': _utc_now(),
        }

    base_segments = {}
    cand_segments = {}
    evaluated = []
    matched_pairs = 0
    for seg_name in requested_segments:
        a_map = _dedupe_latest(base_all.get(seg_name, []))
        b_map = _dedupe_latest(cand_all.get(seg_name, []))
        shared_keys = sorted(set(a_map) & set(b_map))
        if not shared_keys:
            continue
        base_segments[seg_name] = summarize([a_map[k] for k in shared_keys])
        cand_segments[seg_name] = summarize([b_map[k] for k in shared_keys])
        evaluated.append(seg_name)
        matched_pairs += len(shared_keys)

    if not evaluated:
        return {
            'version': 1,
            'scope': 'bedrock',
            'path': 'rung-gate',
            'change_origin': 'agent',
            'platform': platform,
            'lane': resolved_lane,
            'hosts': [host],
            'base': base,
            'candidate': candidate,
            'base_addon_sha256': base_addon_sha256,
            'candidate_addon_sha256': candidate_addon_sha256,
            'verdict': 'REJECT',
            'reason': f'No matched fixture/seed pairs found across segments {requested_segments}',
            'segments': {},
            'evaluated_segments': [],
            'matched_pairs': 0,
            'evaluated_at': _utc_now(),
        }

    cohort_suite = suite_sha256 or hashlib.sha256(
        json.dumps({'platform': platform, 'segments': sorted(evaluated)}, sort_keys=True).encode('utf-8')
    ).hexdigest()

    base_cohort = {
        'scope': 'bedrock',
        'platform': platform,
        'lane': resolved_lane,
        'hosts': [host],
        'revision': base,
        'suite_sha256': cohort_suite,
        'segments': base_segments,
    }
    cand_cohort = {
        'scope': 'bedrock',
        'platform': platform,
        'lane': resolved_lane,
        'hosts': [host],
        'revision': candidate,
        'suite_sha256': cohort_suite,
        'segments': cand_segments,
    }

    resolved_claims = list(claims) if claims else list(evaluated)
    decision = compare_gate(base_cohort, cand_cohort, evaluated, claims=resolved_claims, change_kind=change_kind)
    table = gate_table(decision)
    return {
        **decision,
        'version': 1,
        'path': 'rung-gate',
        'change_origin': 'agent',
        'hosts': [host],
        'base': base,
        'candidate': candidate,
        'base_addon_sha256': base_addon_sha256,
        'candidate_addon_sha256': candidate_addon_sha256,
        'evaluated_segments': evaluated,
        'matched_pairs': matched_pairs,
        'table': table,
        'evaluated_at': _utc_now(),
    }


def _switch_trial_from_native(stage: str, packet: dict, pin: dict, segment: str) -> dict:
    native = packet.get('native') or {}
    request = packet.get('request') or {}
    status = native.get('status')
    if status == 'passed':
        outcome, category = 'pass', None
    elif status == 'blocked' or native.get('failure_scope') == 'rig':
        outcome, category = 'fail-harness', str(native.get('reason') or 'blocked')
    else:
        outcome, category = 'fail-mushroom', str(native.get('reason') or status or 'failed')
    seed = request.get('seed') if request.get('seed') is not None else native.get('variation_seed', 0)
    return _normalize_trial(
        segment,
        {
            'host': 'switch',
            'platform': 'switch',
            'lane': PLATFORM_LANE['switch'],
            'fixture': native.get('world') or segment,
            'seed': seed,
            'origin': 'prepared',
            'fixture_sha256': pin.get('fixture_sha256') or '',
            'addon_sha256': native.get('addon_sha256'),
            'outcome': outcome,
            'category': category,
            'run_id': request.get('run') or native.get('run'),
            'stage': stage,
        },
        platform='switch',
        lane=PLATFORM_LANE['switch'],
    )


def evaluate_switch_comparison_gate(
    qa_home: Path,
    comparison_id: str,
    *,
    claims: list[str] | tuple[str, ...] | None = None,
    change_kind: str = 'fix',
) -> dict:
    """Evaluate a Switch supervisor causeway/rescue A/B comparison through gate.compare_gate."""
    if not isinstance(comparison_id, str) or not SAFE_ID.fullmatch(comparison_id):
        raise ValueError(f'Invalid Switch comparison ID: {comparison_id!r}')
    comp_dir = Path(qa_home) / 'switch-supervisor' / 'native-comparisons' / comparison_id
    plan = _read_json(comp_dir / 'comparison.json')
    if not plan:
        raise FileNotFoundError(f'Switch comparison plan not found: {comp_dir / "comparison.json"}')

    pin = plan.get('pin') or {}
    recipe = str(plan.get('recipe') or 'switch-causeway')
    segment = 'companion-rescue' if 'rescue' in recipe else 'causeway'
    baseline_packet = _read_json(comp_dir / 'baseline' / 'result.json')
    candidate_packet = _read_json(comp_dir / 'candidate' / 'result.json')
    guard_packet = _read_json(comp_dir / 'guard' / 'result.json')

    if not baseline_packet or not candidate_packet:
        return {
            'version': 1,
            'scope': 'bedrock',
            'path': 'rung-gate',
            'change_origin': 'agent',
            'platform': 'switch',
            'lane': PLATFORM_LANE['switch'],
            'hosts': ['switch'],
            'comparison_id': comparison_id,
            'recipe': recipe,
            'base': pin.get('baseline_pack') or 'baseline',
            'candidate': pin.get('candidate_pack') or comparison_id,
            'base_addon_sha256': pin.get('baseline_pack'),
            'candidate_addon_sha256': pin.get('candidate_pack'),
            'verdict': 'REJECT',
            'reason': f'Switch comparison {comparison_id} is missing baseline or candidate result.json',
            'segments': {},
            'evaluated_segments': [],
            'matched_pairs': 0,
            'evaluated_at': _utc_now(),
        }

    base_trial = _switch_trial_from_native('baseline', baseline_packet, pin, segment)
    cand_trial = _switch_trial_from_native('candidate', candidate_packet, pin, segment)
    suite_sha = pin.get('verifier_sha256') or hashlib.sha256(recipe.encode('utf-8')).hexdigest()

    base_cohort = {
        'scope': 'bedrock',
        'platform': 'switch',
        'lane': PLATFORM_LANE['switch'],
        'hosts': ['switch'],
        'revision': pin.get('baseline_pack') or 'baseline',
        'suite_sha256': suite_sha,
        'segments': {segment: summarize([base_trial])},
    }
    cand_cohort = {
        'scope': 'bedrock',
        'platform': 'switch',
        'lane': PLATFORM_LANE['switch'],
        'hosts': ['switch'],
        'revision': pin.get('candidate_pack') or comparison_id,
        'suite_sha256': suite_sha,
        'segments': {segment: summarize([cand_trial])},
    }
    resolved_claims = list(claims) if claims else [segment]
    decision = compare_gate(base_cohort, cand_cohort, [segment], claims=resolved_claims, change_kind=change_kind)

    guard_outcome = None
    if guard_packet:
        guard_trial = _switch_trial_from_native('guard', guard_packet, pin, segment)
        guard_outcome = guard_trial['outcome']
        if guard_outcome != 'pass' and decision['verdict'] == 'PASS':
            decision = dict(decision, verdict='REJECT', reason=f'Switch guard trial did not pass ({guard_outcome})')

    return {
        **decision,
        'version': 1,
        'path': 'rung-gate',
        'change_origin': 'agent',
        'hosts': ['switch'],
        'comparison_id': comparison_id,
        'recipe': recipe,
        'base': pin.get('baseline_pack') or 'baseline',
        'candidate': pin.get('candidate_pack') or comparison_id,
        'base_addon_sha256': pin.get('baseline_pack'),
        'candidate_addon_sha256': pin.get('candidate_pack'),
        'guard_outcome': guard_outcome,
        'evaluated_segments': [segment],
        'matched_pairs': 1,
        'table': gate_table(decision),
        'evaluated_at': _utc_now(),
    }


def require_bedrock_gate_pass(
    qa_home: Path,
    candidate: str,
    *,
    platform: str,
    base: str | None = None,
    addon_sha256: str | None = None,
) -> dict:
    """Require a verified PASS rung-gate receipt for an agent-found Bedrock add-on promotion."""
    path = gate_receipt_path(qa_home, platform, candidate)
    receipt = _read_json(path)
    if not receipt:
        raise RuntimeError(
            f'Agent-found Bedrock change requires a verified rung gate receipt at {path}'
        )
    if receipt.get('scope') != 'bedrock' or receipt.get('platform') != platform:
        raise RuntimeError(f'Bedrock gate receipt {path} does not match platform {platform}')
    if receipt.get('path') != 'rung-gate':
        raise RuntimeError(f'Agent-found Bedrock change requires path="rung-gate", got {receipt.get("path")!r}')
    if receipt.get('candidate') != candidate:
        raise RuntimeError(f'Bedrock gate receipt {path} candidate mismatch')
    if base and receipt.get('base') != base:
        raise RuntimeError(f'Bedrock gate receipt {path} was evaluated against {receipt.get("base")!r}, not {base!r}')
    if addon_sha256 and receipt.get('candidate_addon_sha256') and receipt['candidate_addon_sha256'] != addon_sha256:
        raise RuntimeError(f'Bedrock gate receipt {path} addon_sha256 mismatch')
    if receipt.get('verdict') != 'PASS':
        raise RuntimeError(f'Bedrock rung gate rejected {candidate}: {receipt.get("reason")}')
    return receipt


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        '--qa-home',
        type=Path,
        default=Path.home() / 'Library/Application Support/MushroomQA',
        help='Path to MushroomQA data directory',
    )
    parser.add_argument('--platform', choices=sorted(BEDROCK_PLATFORMS), default='switch')
    parser.add_argument('--lane', help='Optional display lane filter')
    parser.add_argument('--change-origin', choices=('owner', 'agent'), default='agent')
    parser.add_argument('--change-kind', choices=('fix', 'refactor', 'feature'), default='fix')
    parser.add_argument('--base', help='Base revision SHA (required for agent rung gate unless --comparison)')
    parser.add_argument('--candidate', help='Candidate revision SHA (or pack ID)')
    parser.add_argument('--base-addon-sha256', help='Optional base addon SHA-256 filter')
    parser.add_argument('--candidate-addon-sha256', help='Optional candidate addon SHA-256 filter')
    parser.add_argument('--segments', help='Comma-separated rung/segment names to compare')
    parser.add_argument('--claims', help='Comma-separated claimed segments or category:<name>')
    parser.add_argument('--comparison', help='Evaluate a Switch native-comparisons/<id> A/B comparison')
    parser.add_argument('--write-receipt', action='store_true', help='Write decision JSON under bench/gates/bedrock/')
    parser.add_argument('--json', action='store_true', dest='as_json', help='Output JSON instead of markdown')
    args = parser.parse_args(argv)

    segments = [s.strip() for s in args.segments.split(',') if s.strip()] if args.segments else None
    claims = [c.strip() for c in args.claims.split(',') if c.strip()] if args.claims else ()

    if args.comparison:
        decision = evaluate_switch_comparison_gate(
            args.qa_home, args.comparison, claims=claims or None, change_kind=args.change_kind,
        )
    elif args.change_origin == 'owner':
        if not args.candidate:
            parser.error('--candidate is required for --change-origin owner')
        decision = evaluate_owner_smoke(
            args.qa_home,
            platform=args.platform,
            candidate=args.candidate,
            addon_sha256=args.candidate_addon_sha256,
            lane=args.lane,
        )
    else:
        if not args.base or not args.candidate:
            parser.error('--base and --candidate are required for --change-origin agent')
        decision = evaluate_bedrock_rung_gate(
            args.qa_home,
            platform=args.platform,
            base=args.base,
            candidate=args.candidate,
            segments=segments,
            claims=claims,
            change_kind=args.change_kind,
            lane=args.lane,
            base_addon_sha256=args.base_addon_sha256,
            candidate_addon_sha256=args.candidate_addon_sha256,
        )

    if args.write_receipt:
        written = write_gate_receipt(args.qa_home, decision)
        decision['receipt_path'] = str(written)

    if args.as_json:
        print(json.dumps(decision, indent=2, sort_keys=True))
    else:
        header = f'Bedrock gate ({decision["path"]} · {decision["platform"]})'
        print(header)
        if decision.get('table'):
            print()
            print(decision['table'])
        else:
            print(f'**{decision["verdict"]}** · {decision["reason"]}')
    return 0 if decision['verdict'] == 'PASS' else 1


if __name__ == '__main__':
    raise SystemExit(main())
