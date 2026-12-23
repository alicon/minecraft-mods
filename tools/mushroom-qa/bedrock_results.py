"""Adapt terminal Bedrock receipts to the shared native benchmark format."""

from datetime import datetime, timezone
from pathlib import Path
import re
import sys

bench = Path(__file__).resolve().parents[1] / 'mushroom-bench'
if bench.is_dir():
    sys.path.insert(0, str(bench))
from results import normalize_category, summarize

RETAIL_HUD_INVARIANTS = {"M1-exists", "M2-identity", "M6-care"}


def bench_receipts(lane, path, source, at):
    revision = source.get('revision')
    run = path.parent.name
    if not isinstance(revision, str) or not re.fullmatch(r'[0-9a-f]{40}', revision):
        return
    if not re.fullmatch(r'[\w-]+', run, re.ASCII):
        return

    if lane == 'Switch · Bedrock':
        host, platform = 'switch', 'switch'
    elif lane == 'Mac · Bedrock':
        host, platform = 'mac', 'mac-bedrock'
    elif source.get('execution_platform') == 'linux' or source.get('worker') == 'dads-beast-linux':
        host, platform = 'linux', 'linux-bedrock'
    else:
        host, platform = 'windows', 'windows-bedrock'

    status = source['status']
    if status == 'passed':
        outcome, category = 'pass', None
    else:
        outcome = 'fail-harness' if status == 'blocked' or source.get('failure_scope') == 'rig' else 'fail-mushroom'
        category = normalize_category(str(source.get('reason') or status))
    segment = next((source[key] for key in ('scenario_id', 'case', 'qa_check', 'scenario')
                    if isinstance(source.get(key), str) and source[key]), 'Bedrock native smoke')
    provenance = {key: source[key] for key in (
        'addon_sha256', 'bundle_sha256', 'fixture_sha256', 'server_sha256', 'worker',
        'execution_platform', 'client', 'observed_client_version', 'input', 'route', 'world',
        'scenario', 'rung_id', 'variation', 'failure_scope', 'host_platform', 'host_client_version',
        'host_input', 'guest_platform', 'gameplay_evidence',
    ) if key in source}
    perspectives = [(host, platform, lane, source.get('input'))]
    if host == 'switch' and status == 'passed' and source.get('retail_host_verified') is True:
        perspectives.append(('windows', 'windows-bedrock', 'Windows · Bedrock', source.get('host_input')))
    for host, platform, lane, controls in perspectives:
        trial = {**provenance, 'host': host, 'platform': platform, 'lane': lane, 'input': controls,
                 'outcome': outcome, 'category': category, 'native_status': status, 'native_reason': source.get('reason'),
                 'seed': source.get('variation_seed', source.get('seed')), 'fixture': source.get('world'),
                 'report': str(path.parent), 'native_receipt': str(path), 'returncode': source.get('returncode')}
        invariant = source.get('mushroom_invariant')
        if (platform == 'mac-bedrock' and outcome == 'fail-mushroom'
                and isinstance(invariant, str) and invariant in RETAIL_HUD_INVARIANTS):
            trial['mushroom_violations'] = {invariant: 1}
        yield {'revision': revision, 'run_id': run, 'platform': platform, 'lane': lane, 'hosts': [host],
               'scope': 'bedrock', 'finished_at': datetime.fromtimestamp(at, timezone.utc).isoformat(),
               'segments': {segment: summarize([trial])}, 'headline': {'product_of_pass_rates': None}}
