"""Enter independently confirmed dojo winners into the existing bet queue."""

import json
from math import isfinite
from pathlib import Path

from bet_queue import register, rejection_reason
from file_violations import filing_lock, reconcile
from fixture_adapters import prepared_comparison
from fixtures import K, read_json, sha256
from heldout import configured_holdout
from ladders import load_roster, require_prepared_route, roster_manifest


# Two outcomes in a full rung cohort is a meaningful minimum on the dojo's 0–100 scale.
MIN_GAIN = 200 / K
TRAVERSAL = {'walk', 'parkour', 'climb', 'ledge', 'hole', 'gap', 'safe-descent', 'tunnel'}
WOOD_GATHERING = {'log', 'reach-log', 'nearest-tree', 'tree'}
TRANSFER_TARGETS = {
    **dict.fromkeys(TRAVERSAL, ('find-exposed-iron', 'reach-portal-room')),
    **dict.fromkeys(WOOD_GATHERING, ('gather-wood',)),
    'vein': ('mine-three-iron',),
    'stone-tools': ('craft-wooden-pickaxe', 'mine-cobblestone', 'craft-stone-pickaxe'),
    'smelt': ('iron-smelt',),
}
TRANSFER_CONTROLS = {'reach-log': {'logRoute': 'harvest'}}
TRANSFER_FIXTURE_VARIANTS = {
    ('reach-log', 'logRoute', 'dig'): frozenset({'leaf-obstruction', 'dojo-leaf-obstruction'}),
}


def available_scopes(home, lane, version, core, pin):
    if version is None:
        return []
    public = home / 'bench/ladders' / lane / f'v{version}'
    choices = []
    for path in sorted(public.glob('roster-*.json')):
        try:
            scope = tuple(sorted(read_json(path)['rungs']))
            if not scope or roster_manifest(scope) != path.name:
                continue
            ladder = load_roster(home, lane, version, core, scope=scope)
            require_prepared_route(ladder, core, scope=scope)
            repo = Path(__file__).resolve().parents[2]
            prepared_comparison(repo, pin, pin, ladder.calibration_revision, scope)
            if configured_holdout(home, lane, ladder.definitions, ladder=ladder):
                choices.append(ladder)
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return choices


def qualifying_receipts(home, lane, pin):
    root = home / 'dojo' / '.confirmations' / lane / pin
    for path in sorted(root.glob('*.json')):
        try:
            row = read_json(path)
            summary = row['summary']
            if (row['base'], row['lane'], row['id']) != (pin, lane, path.stem):
                continue
            gain = summary['meanDiff']
            drill = summary['drill']
            if (drill not in TRANSFER_TARGETS or summary['complete'] is not True
                    or summary['n'] < 20 or not isfinite(gain) or gain < MIN_GAIN
                    or summary['ci95'][0] <= 0 or not 0 <= summary['p'] < 0.05):
                continue
            control = TRANSFER_CONTROLS.get(drill)
            production = summary.get('production')
            if control and (not isinstance(production, dict)
                            or any(production.get(key) != value for key, value in control.items())):
                continue
            report = Path(row['report']) / 'dojo-tuning.json'
            if sha256(report) != row['sha256'] or read_json(report)['confirmations'] != [summary]:
                continue
        except (OSError, ValueError, KeyError, TypeError, IndexError):
            continue
        yield row


def covers_approach(ladder, rung, drill, differences):
    required = [TRANSFER_FIXTURE_VARIANTS[drill, key, value] for key, value in differences.items()
                if isinstance(value, str) and (drill, key, value) in TRANSFER_FIXTURE_VARIANTS]
    if not required:
        return True
    starts = ladder.starts.get(rung, ())
    if not starts:
        return False
    try:
        # Keep the claim on a public cohort that repeatedly exercises the proposed mechanism.
        variants = [read_json(fixture / 'restore.json').get('fixture_variant') for _, _, fixture in starts if fixture]
    except (OSError, ValueError, TypeError):
        return False
    return all(2 * sum(isinstance(variant, str) and variant in eligible for variant in variants) >= len(starts)
               for eligible in required)


def proposal(home, lane, pin, version, core, db):
    ladders = available_scopes(home, lane, version, core, pin)
    if not ladders:
        return None
    progress = home / 'bench/ladders' / f'progress-{lane}.json'
    live = read_json(progress) if progress.is_file() else {}
    rungs = live.get('rungs', {}) if live.get('version') == version else {}
    consumed = {row[0] for row in db.execute('SELECT confirmation FROM dojo_offer WHERE lane=? AND base=?',
                                               (lane, pin))}
    for receipt in sorted(qualifying_receipts(home, lane, pin),
                          key=lambda item: (-item['summary']['meanDiff'], item['id'])):
        if receipt['id'] in consumed:
            continue
        summary = receipt['summary']
        drill = summary['drill']
        differences = {key: value for key, value in summary['champion'].items()
                       if summary['production'].get(key) != value}
        if not differences:
            continue
        scopes = [(rung, ladder) for ladder in ladders for rung in TRANSFER_TARGETS[drill]
                  if rung in ladder.definitions and covers_approach(ladder, rung, drill, differences)]
        if not scopes:
            continue
        target, ladder = min(scopes, key=lambda item: (
            rungs.get(item[0], {}).get('rate') or 0, len(item[1].definitions), item[0], item[1].manifest))
        settings = json.dumps(differences, sort_keys=True)
        mechanism = f'Transfer the {drill} dojo winner {settings} from {lane} at {pin}.'
        effect = f"{summary['meanDiff']:+.1f} over {summary['n']} matched drill attempts"
        segment = ladder.definitions[target]['parent']
        bet = {'title': f'{drill} dojo transfer on {lane}', 'hypothesis': mechanism, 'target': target,
               'segment': segment, 'category': None, 'mechanism': mechanism, 'lens': 'skill-dojo',
               'novelty': 'structural' if any(type(value) is str for value in differences.values()) else 'tweak',
               'experiment': f'Confirmed at level {summary["level"]}, {effect}. Test {target} on the paired prepared gate.',
               'expected_change': 'Apply the shipped controller primitive exercised by the winning dojo profile. Parent #445.',
               'success': f'Reduce the measured time lost to stalls on {target} while guarding completion across all ready rungs.',
               'refuted': 'The exact build does not repeat the drill win or pass the prepared gate.'}
        if not rejection_reason(db, bet):
            return bet, receipt, target, ladder
    return None


def submit_winner(home, lane, pin, version, core):
    from convergence_filing import github_client, issue_item
    from kb import KNOWLEDGE_DATABASE, writer

    directory = home / 'dojo' / '.transfer'
    directory.mkdir(parents=True, exist_ok=True)
    with filing_lock(directory / f'{lane}.lock'):
        with writer(home / KNOWLEDGE_DATABASE) as db:
            winner = proposal(home, lane, pin, version, core, db)
        if winner is None:
            return None
        bet, evidence, target, ladder = winner
        item = issue_item(bet, evidence['id'])
        github = github_client(home)
        filing = directory / f'{lane}-filings.json'
        reconcile(github, [item], filing)
        issue = read_json(filing)[github.repository][item['marker']]
        with writer(home / KNOWLEDGE_DATABASE) as db:
            register(db, bet, issue)
            db.execute('''INSERT OR IGNORE INTO dojo_offer
                          (issue, lane, base, drill, level, effect, confirmation, version, scope, claim)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                       (issue, lane, pin, evidence['summary']['drill'], evidence['summary']['level'],
                        evidence['summary']['meanDiff'], evidence['id'], version, json.dumps(sorted(ladder.definitions)), target))
        return issue
