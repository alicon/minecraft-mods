"""Estimate repeatability within public Bedrock input cohorts."""

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
from pathlib import Path
import re

from memo import BEDROCK_LANES, verified_bedrock_results
from plateau import utc
from results import wilson95


SHA256 = re.compile(r'[a-f0-9]{64}')


def cohort_input(platform, scenario, trial, source):
    artifact = trial.get('addon_sha256')
    generated = source.get('generated_fixture_sha256')
    fixture = generated or trial.get('fixture_sha256')
    seed = trial.get('seed')
    if platform == 'linux-bedrock':
        # The ordinary simulated circuits record the actual server archive.
        # A seedless transport or rejoin receipt is coverage only.
        client = trial.get('server_sha256')
        if not isinstance(client, str) or not SHA256.fullmatch(client) or type(seed) is not int:
            return None
        controls = 'simulated BDS players'
        route = 'disposable Linux BDS circuit'
    else:
        client = (trial.get('host_client_version') if platform == 'windows-bedrock'
                  else trial.get('observed_client_version') or trial.get('client'))
        controls, route = trial.get('input'), trial.get('route')
        if not isinstance(client, str) or not re.search(r'\b\d+\.\d+(?:\.\d+)*\b', client):
            return None
    if not all(isinstance(value, str) and value for value in (client, controls, route)):
        return None

    if isinstance(fixture, str) and SHA256.fullmatch(fixture):
        identity = 'fixture-digest'
    elif (isinstance(artifact, str) and SHA256.fullmatch(artifact) and type(seed) is int):
        identity = 'reported-seed'
    else:
        return None
    return {
        'scenario': scenario, 'identity': identity, 'client_or_server': client, 'input': controls, 'route': route,
        'fixture_sha256': fixture, 'addon_sha256': artifact, 'seed': seed,
        'world': trial.get('world'),
        'named_retail_scenario': bool(source.get('scenario_id')) if platform == 'mac-bedrock' else None,
    }


def baselines(qa_home, since, until):
    """Keep observations, repeated cohorts and missing provenance separate per lane."""
    outcomes = {platform: Counter() for platform in BEDROCK_LANES}
    unknown = Counter()
    cohorts = defaultdict(list)
    for receipt, source in verified_bedrock_results(qa_home, since, until):
        platform = receipt['platform']
        (scenario, segment), = receipt['segments'].items()
        trial, = segment['runs']
        outcome = trial['outcome']
        outcomes[platform][outcome] += 1
        identity = cohort_input(platform, scenario, trial, source)
        if identity is None:
            unknown[platform] += 1
            continue
        identity['revision'] = receipt['revision']
        cohorts[platform, json.dumps(identity, sort_keys=True)].append((receipt['run_id'], outcome))
    result = {platform: {'outcomes': dict(outcomes[platform]), 'insufficient_input_identity': unknown[platform],
                         'unrepeated_inputs': 0, 'repeats': []} for platform in BEDROCK_LANES}
    for (platform, key), episodes in sorted(cohorts.items()):
        counts = Counter(outcome for _, outcome in episodes)
        scored = len(episodes) - counts['fail-harness']
        if scored < 2:
            result[platform]['unrepeated_inputs'] += 1
            continue
        wins = counts['pass']
        result[platform]['repeats'].append({
            'input': json.loads(key), 'episodes': [{'run': run, 'outcome': outcome} for run, outcome in sorted(episodes)],
            'passed': wins, 'scored': scored, 'unscored_harness': counts['fail-harness'],
            'pass_rate_wilson95': wilson95(wins, scored),
            'observed_pair_disagreement': 2 * wins * (scored - wins) / (scored * (scored - 1)),
        })
    return {'since': since.isoformat(), 'until': until.isoformat(), 'lanes': result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, required=True)
    parser.add_argument('--since', type=utc, required=True)
    parser.add_argument('--until', type=utc, default=datetime.now(timezone.utc))
    args = parser.parse_args()
    if args.since > args.until:
        parser.error('The start must be on or before the end')
    print(json.dumps(baselines(args.qa_home.absolute(), args.since, args.until), indent=2))


if __name__ == '__main__':
    main()
