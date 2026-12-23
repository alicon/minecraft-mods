"""Build and publish the one-screen Mushroom QA owner memo."""

import argparse
from contextlib import closing
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from fractions import Fraction
from math import prod
import os
import re
from pathlib import Path
import sqlite3
from stat import S_ISDIR, S_ISREG
import subprocess
import sys
from urllib.error import URLError
from uuid import UUID

from bench import benchmark_host_receipts, production_pin
from bedrock_results import bench_receipts
from convergence_filing import github_client, post_memo
from dojo_jobs import reel as dojo_reel
from display_profile import display_runtime
from file_violations import filing_lock
from fixtures import read_json, sha256, write_json
from information_value import samples
from incidents import RUNNERS
from java_information import java_build
from java_priority import ROOT, JavaEvidence, gate_omissions
from kb import DEFAULT_QA_HOME, KNOWLEDGE_DATABASE, REVISION
from ladders import available_roster, baseline_scores, prior_ladder_revisions, rung_specs
from plateau import LAST_REVIEW, SEGMENTS, utc
from visual_review import MARKERS, public_trial


BEDROCK_LANES = {
    'switch': ('Switch Bedrock', 'Switch · Bedrock'),
    'mac-bedrock': ('Mac Bedrock', 'Mac · Bedrock'),
    'windows-bedrock': ('Windows Bedrock', 'Switch · Bedrock'),
    'linux-bedrock': ('Linux BDS', 'Windows · Bedrock server'),
}
BEDROCK_RESULT = re.compile(r'bedrock-(switch|mac-bedrock|windows-bedrock|linux-bedrock)-([\w-]+)\.json', re.ASCII)


def reference(root, path):
    return {'path': str(path.relative_to(root)), 'sha256': sha256(path)}


def tally(row):
    trials = row['k'] - row['fail-harness']
    wins = row['pass']
    return None if row.get('invalid') or trials < 1 else [wins, trials]


def measured_pin(qa_home, pin, names, at, host='mac'):
    gates = qa_home / 'bench/gates'
    results = qa_home / 'bench/results'
    newest = None
    for path in gates.glob('*.json'):
        if not REVISION.fullmatch(path.stem):
            continue
        row = benchmark_host_receipts(path, path.stem).get(host, {})
        stamp = row.get('at')
        side = next((arm for arm in ('candidate', 'base') if row.get(arm) == pin), None)
        omitted = gate_omissions(row)
        expected = set(names) - omitted
        if (not side or row.get('verdict') != 'PASS' or row.get('tick_rate') != 20 or not stamp
                or utc(stamp) > at or row.get('invalid_segments') or not expected
                or set(row.get('segments', {})) != expected):
            continue
        if row.get('world_pool'):
            continue  # Rotating comparisons have their own scoreboard.
        attempts = row.get('attempts', {}).get(pin) or []
        scores, source = {}, []
        for attempt in attempts:
            matches = list(results.glob(f'*/{attempt}.json'))
            if len(matches) != 1:
                continue
            result = read_json(matches[0])
            for name, segment in result.get('segments', {}).items():
                value = tally(segment)
                expected_rate = row['segments'].get(name, {}).get(f'{side}_rate')
                if (value is not None and expected_rate is not None and value[0] / value[1] == expected_rate
                        and value[1] > 0 and segment['k'] >= 10):
                    scores[name] = value
            source.append(reference(qa_home, matches[0]))
        if set(scores) != expected:
            continue
        if newest is None or utc(stamp) > utc(newest['measurement_at']):
            adapter = row.get('fixture_adapter') or {}
            baritone = row.get('baritone_sha256') or {}
            newest = {'segments': {name: scores.get(name) for name in names}, 'measurement_at': stamp,
                      'omitted_regression_guards': sorted(omitted),
                      'play_scores': {name: row['segments'][name].get(f'{side}_play_score') for name in scores},
                      'cohort': [host, row['tick_rate'], row.get('suite_sha256'), row.get('bridge_sha256'),
                                 baritone.get(side), adapter.get('diff_sha256')],
                      'result': reference(qa_home, path), 'attempts': source}
    return newest


def frozen_score(qa_home, pin, at, host='mac'):
    root = qa_home / 'bench' / 'results'
    names = [segment['id'] for segment in read_json(SEGMENTS)]
    measured = measured_pin(qa_home, pin, names, at, host)
    key = f'linux-{pin}' if host == 'linux' else pin
    baseline = root / f'baseline-{key}.json'
    newest = None
    for path in [baseline, root / f'{key}.json', *(root / key).glob('*.json')]:
        if path.name.startswith('bedrock-') or not path.is_file():
            continue
        result = read_json(path)
        stamp = result.get('finished_at')
        segments = result.get('segments', {})
        omitted = result.get('omitted_regression_guards', [])
        if not isinstance(omitted, list) or not set(omitted) < set(names):
            continue
        expected = set(names) - set(omitted)
        linux = result.get('platform') == 'linux' or 'linux' in (result.get('hosts') or ())
        if (result.get('revision') != pin or result.get('scope') or not stamp or utc(stamp) > at
                or linux != (host == 'linux') or set(segments) != expected or result.get('tick_rate') != 20):
            continue
        scores = {name: tally(segments[name]) if name in segments else None for name in names}
        available = sum(score is not None for score in scores.values())
        if measured and (path != baseline or available != len(expected) or utc(stamp) <= utc(measured['measurement_at'])):
            continue
        # A recorded ten-trial baseline outranks a short full-suite retry.
        complete_size = all(segments[name]['k'] >= 10 for name in names if scores[name] is not None)
        if not complete_size:
            continue
        rank = (available, utc(stamp))
        if newest is None or rank > newest[0]:
            newest = rank, {'segments': scores, 'measurement_at': stamp, 'omitted_regression_guards': omitted,
                            'play_scores': {name: segments[name].get('play_score') for name in expected},
                            'cohort': [result.get(key) for key in
                                       ('hosts', 'tick_rate', 'suite_sha256', 'bridge_sha256', 'baritone_sha256')],
                            'result': reference(qa_home, path)}
    if newest is not None:
        return newest[1]
    if measured:
        return measured
    return {'segments': dict.fromkeys(names), 'measurement_at': None, 'cohort': None, 'result': None}


def weekly_releases(qa_home, since, until):
    """Separate automatic main deployments from forward promotions of measured candidates."""
    releases = qa_home / 'releases'
    results = []
    main = {'mac': 0, 'linux': 0}
    for path in releases.glob('*-java-*/qualification.json'):
        match = re.fullmatch(r'(linux|mac)-java-([0-9a-f]{40})', path.parent.name)
        if not match:
            continue
        host, revision = match.groups()
        target = host + '-java'
        try:
            if path.resolve() != qa_home.resolve() / path.relative_to(qa_home):
                continue
            proof = read_json(path)
            gate = proof.get('forwarded_gate')
            receipt = path.with_name('release.json')
            if receipt.is_symlink():
                continue
            release = read_json(receipt)
            if (release['status'] != 'live' or release['id'] != path.parent.name
                    or release['target'] != target or proof['target'] != target
                    or release['revision'] != revision or proof['revision'] != revision
                    or not since <= utc(release['updated_at']) <= until):
                continue
            if not gate:
                if (proof.get('source') == 'main' and REVISION.fullmatch(release['based_on'])
                        and proof['smoke']['exit_code'] == 0 and re.fullmatch(r'[a-f0-9]{64}', proof['smoke']['sha256'])):
                    main[host] += 1
                continue
            if (release['based_on'] != gate['live_base']
                    or not all(REVISION.fullmatch(gate[key]) for key in ('candidate', 'base', 'live_base'))
                    or not re.fullmatch(r'[a-f0-9]{64}', gate['receipt_sha256'])):
                continue
            results.append(dict(host=host, candidate=gate['candidate'], revision=revision,
                                at=release['updated_at'], receipt_sha256=gate['receipt_sha256']))
        except (OSError, ValueError, TypeError, KeyError, AttributeError, RuntimeError):
            continue
    return sorted(results, key=lambda item: utc(item['at'])), main


def latest_pairs(qa_home, since, until):
    """Freeze the measure loop's verified comparison separately from the production scoreboard."""
    path = qa_home / 'meta-supervisor/owner-digest.json'
    try:
        if path.resolve() != qa_home.resolve() / path.relative_to(qa_home):
            return None
        row = read_json(path)['latest_completed_ship_comparison']
        if (row['host'] != 'linux' or not since <= utc(row['at']) <= until
                or not all(REVISION.fullmatch(row[key]) for key in ('base', 'candidate')) or not row['stages']):
            return None
        for stage, scores in row['stages'].items():
            if (not re.fullmatch(r'[a-z0-9-]+', stage) or scores['pairs'] != 8
                    or not all(type(v) is int and 0 <= v <= 8 for v in (scores['base_passes'], scores['candidate_passes']))):
                return None
        return row
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RuntimeError):
        return None


def weekly_exploration(qa_home, since, until):
    """Count public fresh starts across revisions, separately from the frozen suite."""
    bench = qa_home / 'bench'
    fresh = {row['id'] for row in read_json(SEGMENTS) if row['start']['kind'] == 'fresh'}
    rows = {}
    for path in (bench / 'results').glob('*/*-standing-*.json'):
        if path.is_symlink() or path.parent.is_symlink() or not REVISION.fullmatch(path.parent.name):
            continue
        try:
            receipt = read_json(path)
            host, = receipt['hosts']
            if (host not in ('linux', 'mac') or receipt['run_id'] != path.stem
                    or not path.stem.endswith(f'-standing-{host}') or receipt['revision'] != path.parent.name
                    or receipt['standing_backlog'] != 'world-exploration' or receipt.get('scenario')
                    or receipt['launcher_policy'] != 'rules' or receipt['tick_rate'] != 20
                    or receipt.get('observer_handoff') or not since <= utc(receipt['finished_at']) <= until):
                continue
            (segment, section), = receipt['segments'].items()
            trial, = section['runs']
            outcome = trial['outcome']
            if (segment not in fresh or trial['host'] != host
                    or trial.get('segment', segment) != segment or section['k'] != 1
                    or outcome not in ('pass', 'fail-bot', 'fail-mushroom', 'timeout', 'fail-harness')
                    or section[outcome] != 1 or not re.fullmatch(r'seed--?[0-9]+', trial['fixture'])):
                continue
            report = Path(trial['report'])
            root = bench / 'runs' / receipt['revision'] / segment / trial['fixture'] / path.stem
            expected = root / 'reports' if host == 'linux' else root
            if report.parent != expected or not report.is_dir() or not public_trial(bench / 'runs', report):
                continue
        except (AttributeError, KeyError, OSError, TypeError, ValueError):
            continue
        counts = rows.setdefault(host, {}).setdefault(segment, {})
        counts[outcome] = counts.get(outcome, 0) + 1
    return rows


def exploration_lines(rows):
    for host in ('mac', 'linux'):
        if host not in rows:
            continue
        parts = []
        for name, counts in sorted(rows[host].items()):
            scored = sum(counts.values()) - counts.get('fail-harness', 0)
            if scored:
                parts.append(f'{name.split("-", 1)[0]} {counts.get("pass", 0)}/{scored}')
        for outcome, label in [('fail-bot', 'bot failure'), ('fail-mushroom', 'Mushroom failure'),
                               ('timeout', 'timeout'), ('fail-harness', 'harness failure')]:
            count = sum(row.get(outcome, 0) for row in rows[host].values())
            if count:
                parts.append(f'{count} {label}' + ('s' if count != 1 else '')
                             + (' excluded' if outcome == 'fail-harness' else ''))
        yield f'**{host.title()} exploration this week** ' + ' · '.join(parts) + ' · all builds'


RESTRICTED_BEDROCK = {'held-out', 'heldout', 'sealed', 'private', 'private-run', 'private-benchmark', 'text-only'}


def public_bedrock_metadata(row):
    if not isinstance(row, dict) or any(row.get(key) for key in (
            'private', 'sealed', 'held_out', 'text_only', 'watcher_enabled', 'observer_handoff')):
        return False
    return all(str(row.get(key)).casefold().strip().replace('_', '-') not in RESTRICTED_BEDROCK
               for key in ('origin', 'scope'))


def public_bedrock_path(home, path, *, directory=False):
    """Check the public receipt layout without following a linked file or directory."""
    relative = path.relative_to(home)
    if any(part == '..' or part.casefold().replace('_', '-') in RESTRICTED_BEDROCK for part in relative.parts):
        return False
    try:
        folders = list(path.parents)[:len(relative.parts)]
        for folder in [*reversed(folders), *([path] if directory else [])]:
            if not S_ISDIR(folder.lstat().st_mode) or any(
                    (folder / flag).is_symlink() or (folder / flag).exists() for flag in MARKERS):
                return False
        if directory:
            return True
        stat = path.lstat()
        return S_ISREG(stat.st_mode) and stat.st_nlink == 1
    except OSError:
        return False


def verified_bedrock_results(qa_home, since, until):
    """Read ordinary native reports whose shared receipt still matches the source."""
    root = qa_home / 'bench/results'
    if not public_bedrock_path(qa_home, root, directory=True):
        return
    for revision in sorted(root.iterdir()):
        if not REVISION.fullmatch(revision.name) or not public_bedrock_path(qa_home, revision, directory=True):
            continue
        for receipt_path in sorted(revision.iterdir()):
            match = BEDROCK_RESULT.fullmatch(receipt_path.name)
            if not match or not public_bedrock_path(qa_home, receipt_path):
                continue
            platform, run = match.groups()
            _, runner = BEDROCK_LANES[platform]
            folder, prefix, filename = RUNNERS[runner]
            if not run.startswith(prefix):
                continue
            native = qa_home / folder / run / filename
            try:
                receipt = read_json(receipt_path)
                stamp = utc(receipt['finished_at'])
                if (receipt.get('scope') != 'bedrock' or receipt.get('platform') != platform
                        or receipt.get('revision') != revision.name or receipt.get('run_id') != run
                        or not since <= stamp <= until or not public_bedrock_metadata(receipt)
                        or not public_bedrock_path(qa_home, native)):
                    continue
                source = read_json(native)
                if (source.get('run', run) != run or source.get('revision') != revision.name
                        or source.get('status') not in {'passed', 'failed', 'blocked'}
                        or not public_bedrock_metadata(source)
                        or utc(source.get('finished_utc') or source['observed_at']) != stamp):
                    continue
                lane = next((packet for packet in bench_receipts(runner, native, source, stamp.timestamp())
                             if packet['platform'] == platform), None)
                if lane is None or any(receipt.get(key) != value for key, value in lane.items()):
                    continue
                yield lane, source
            except (AttributeError, KeyError, OSError, TypeError, ValueError):
                continue


def weekly_bedrock(qa_home, since, until):
    counts = {platform: {} for platform in BEDROCK_LANES}
    for receipt, _ in verified_bedrock_results(qa_home, since, until):
        section, = receipt['segments'].values()
        trial, = section['runs']
        outcome = trial['outcome']
        platform = counts[receipt['platform']]
        platform[outcome] = platform.get(outcome, 0) + 1
    return counts


def bedrock_lines(lanes):
    for platform, (label, _) in BEDROCK_LANES.items():
        counts = lanes[platform]
        if not counts:
            yield f'**{label}** No verified results'
            continue
        harness = counts.get('fail-harness', 0)
        scored = sum(counts.values()) - harness
        score = f'{counts.get("pass", 0)}/{scored} passed' if scored else 'No scored results'
        if harness:
            score += f' · {harness} harness ' + ('failure' if harness == 1 else 'failures') + ' excluded'
        yield f'**{label}** {score}'


def knowledge_facts(database, pin, since, until, *, confirmed=()):
    window = (since.isoformat(), until.isoformat())
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        failures = [dict(row) for row in db.execute("""SELECT run.category AS kind, COUNT(DISTINCT COALESCE(report, id)) AS count,
                EXISTS (SELECT 1 FROM fix_attempt WHERE category = run.category) AS patching
            FROM run WHERE revision = ? AND source = 'bench'
                AND outcome IN ('fail-bot','fail-mushroom','timeout') AND category IS NOT NULL
                AND julianday(finished_at) BETWEEN julianday(?) AND julianday(?)
            GROUP BY run.category ORDER BY count DESC, kind LIMIT 3""", (pin, *window))]
        bets = [dict(row) for row in db.execute("""SELECT b.issue,h.claim,h.experiment,h.status,b.success,b.refuted
            FROM structural_bet b JOIN hypothesis h ON h.id = b.hypothesis_id
            WHERE h.status = 'open' ORDER BY b.issue""")] if 'structural_bet' in tables else []
        highlights = []
        if 'wtf' in tables:
            highlights = [dict(row) for row in db.execute("""SELECT id,kind,what,screenshot,score FROM wtf
                WHERE purpose = 'live' AND score >= 2 AND julianday(observed_at) BETWEEN julianday(?) AND julianday(?)
                ORDER BY score DESC, observed_at DESC,id LIMIT 3""", window)]
        scheduling = None
        if 'qa_sample' in tables:
            spent, exceptions = db.execute('''SELECT count(*), count(CASE WHEN intent IN ('heartbeat','soak','gate') THEN 1 END)
                    FROM qa_sample WHERE settled_at_start=1 AND started BETWEEN ? AND ?''',
                                           (since.timestamp(), until.timestamp())).fetchone()
            scheduling = {'settled_runs': spent, 'declared_exceptions': exceptions, 'waste': spent - exceptions}
        improvement = None
        if 'improvement_cycle' in tables:
            cycle = db.execute('SELECT snapshot FROM improvement_cycle ORDER BY hour DESC LIMIT 1').fetchone()
            if cycle:
                import json
                from bet_queue import PENDING

                improvement = json.loads(cycle[0])
                # An autonomous forward promotion can also have a candidate_bet row.
                promoted = {(lane, candidate) for lane, candidate in db.execute(
                    """SELECT lane, candidate FROM candidate_bet WHERE state='promoted'
                    AND julianday(updated_at) BETWEEN julianday(?) AND julianday(?)""", window)}
                improvement['weekly_promotions'] = len(promoted.union(confirmed))
                labels = ','.join('?' for _ in PENDING)
                improvement['bets'] = [dict(row) for row in db.execute(
                    f'SELECT issue, mechanism, lens, state FROM candidate_bet WHERE state IN ({labels}) ORDER BY issue',
                    PENDING)]
    facts = {'failures': failures, 'bets': bets, 'highlights': highlights}
    if scheduling is not None:
        facts['scheduling'] = scheduling
    if improvement:
        facts['improvement'] = improvement
    return facts


def weekly_java_weights(home, mac_pin, at):
    names = [row['id'] for row in read_json(SEGMENTS)]
    result = {}
    with samples(home) as db:
        for host in ('mac', 'linux'):
            evidence = JavaEvidence(db, host, at.timestamp())
            if not evidence.by_stage:
                continue
            try:
                pin = mac_pin if host == 'mac' else production_pin(home, host)
                version = java_build(pin, '')[2]
                runtime = display_runtime(ROOT, pin)
            except (OSError, ValueError, subprocess.SubprocessError):
                continue
            result[host] = {name: asdict(value) | {'faded': value.faded}
                            for name, value in evidence.stages(runtime, names, version).items()}
    return result


def promotion(qa_home, pin, since, until):
    release = qa_home / 'releases/production-mac-java.json'
    gate = qa_home / 'bench/gates' / f'{pin}.json'
    if not release.is_file() or not gate.is_file():
        return None
    deployed = read_json(release)
    if deployed.get('revision') != pin or not since <= utc(deployed['at']) <= until:
        return None
    bundle = read_json(gate)
    record = bundle.get('hosts', {}).get('mac') if bundle.get('version') == 2 else bundle
    if (not record or record.get('verdict') != 'PASS' or record.get('candidate') != pin
            or record.get('host') != 'mac' or utc(record['at']) > utc(deployed['at'])):
        return None
    claims = record.get('category_counts', {})
    effect = next((f'{claim.removeprefix("category:")} ({row["base"]} → {row["candidate"]})'
                   for claim, row in claims.items()), record['reason'])
    return {'revision': pin, 'effect': effect, 'deployment': reference(qa_home, release),
            'gate': reference(qa_home, gate)}


def inline(text):
    return ' '.join(str(text).split()).replace('<', '&lt;').replace('>', '&gt;')


def preview(text, limit=155):
    text = inline(text)
    return text if len(text) <= limit else text[:limit - 1].rstrip() + '…'


def score_lines(score, previous):
    before = previous['segments'] if previous and score['cohort'] and score['cohort'] == previous['cohort'] else {}
    tokens = []
    for segment, pair in score['segments'].items():
        old = before.get(segment)
        count = '/'.join(map(str, pair)) if pair else 'unavailable'
        if segment in score.get('omitted_regression_guards', []):
            count = 'regression guard'
        if pair and old:
            difference = Fraction(*pair) - Fraction(*old)
            direction = '▲' if difference > 0 else '▼' if difference < 0 else '='
            count = f'{direction} {count} ({old[0]}/{old[1]})'
        play_score = score.get('play_scores', {}).get(segment)
        if play_score is not None:
            count += f' ({play_score:.0f} pts)'
        tokens.append(f'{segment.split("-", 1)[0]} {count}')
    return [' · '.join(tokens[i:i + 3]) for i in range(0, len(tokens), 3)], before


def ladder_facts(qa_home, host, pin, at, core_score):
    core = {segment['id']: segment for segment in read_json(SEGMENTS)}
    _, rungs = rung_specs(core)
    measured = {}
    calibration = {}
    calibration_revision = None
    earlier = {}
    try:
        roster = available_roster(qa_home, host, core)
        if roster:
            _, rungs = rung_specs(core, roster.version)
            bridge = core_score['cohort'][3] if core_score['cohort'] else None
            measured = baseline_scores(roster, pin, at, bridge=bridge)
            calibration_revision = roster.calibration_revision
            if calibration_revision and calibration_revision != pin:
                calibration = baseline_scores(roster, calibration_revision, at, bridge=bridge)
            missing = set(rungs) - measured.keys() - calibration.keys()
            for previous in prior_ladder_revisions(roster, pin):
                if not missing:
                    break
                if previous == calibration_revision:
                    continue
                try:
                    scores = baseline_scores(roster, previous, at, bridge=bridge)
                except (OSError, KeyError, TypeError, ValueError):
                    continue
                for name in missing.intersection(scores):
                    earlier[name] = previous, scores[name]
                    missing.remove(name)
    except (OSError, KeyError, TypeError, ValueError) as error:
        print(f'Ladder scoreboard unavailable for {host}. {error}', file=sys.stderr)
    return [{'parent': rung['parent'], 'level': rung['level'], 'label': rung['label'],
             'score': measured.get(name) or calibration.get(name) or (earlier[name][1] if name in earlier else None),
             'earlier': earlier[name][0] if name in earlier else None,
             'calibration': calibration_revision if name not in measured and name in calibration else None}
            for name, rung in rungs.items()]


def ladder_line(host, rows, *, group_unmeasured=False):
    scores = []
    unmeasured = sum(1 for row in rows if not row['score']) if group_unmeasured else 0
    # Keep a short list of upcoming drills readable by name.
    summarize = unmeasured > 3
    for rung in rows:
        if summarize and not rung['score']:
            continue
        segment = rung['parent'].split('-', 1)[0]
        score = rung['score']
        count = f'{score["pass"]}/{score["scored"]}' if score else 'unmeasured'
        if rung.get('calibration'):
            count += f' (calibration `{rung["calibration"][:8]}`)'
        elif rung.get('earlier'):
            count += f' (earlier build `{rung["earlier"][:8]}`)'
        scores.append(f'{segment}.{rung["level"]} {rung["label"]} {count}')
    if summarize:
        scores.append(f'{unmeasured} unmeasured')
    return f'**{host} ladders** ' + ' · '.join(scores)


def relative_image(root, value):
    try:
        path = Path(value).resolve().relative_to(root.resolve())
    except ValueError:
        return 'local evidence'
    return 'operator-held evidence' if 'held-out' in path.parts else f'`{str(path).replace(chr(96), "")}`'


def render(qa_home, facts):
    this = facts['score']
    scoreboard, previous = score_lines(this, facts['previous_score'])
    omitted = this.get('omitted_regression_guards', [])
    scored_names = [key for key in this['segments'] if key not in omitted]
    new = [this['segments'][key] for key in scored_names]
    old = [previous.get(key) for key in scored_names]
    headline_label = 'active-stage product' if omitted else 'frozen-suite headline'
    product = prod(Fraction(*pair) for pair in new) if all(new) else None
    if product is not None and all(old):
        delta = product - prod(Fraction(*pair) for pair in old)
        direction = 'better' if delta > 0 else 'worse' if delta < 0 else 'flat'
        bottom = f'{direction.capitalize()} on the comparable {headline_label}.'
    elif this['measurement_at']:
        zero = [key.split('-', 1)[0] for key, pair in this['segments'].items() if pair and pair[0] == 0]
        signal = f'{", ".join(zero)} have zero passes' if zero else 'the current pin has a measured baseline'
        bottom = f'Week-over-week change is unmeasured. In the current benchmark, {signal}.'
    else:
        bottom = 'Week-over-week change is unmeasured because there is no production score.'
    shipped = []
    # Receipts from before the Linux release column reported only Mac promotions.
    mac_only = 'forward_promotions' not in facts
    if mac := facts['promotion']:
        prefix = '' if mac_only else 'Mac '
        shipped.append(prefix + f'`{mac["revision"][:12]}` · ' + preview(mac['effect']))
    elif mac_only:
        shipped.append('No gated Mac promotion recorded this week.')
    for row in facts.get('forward_promotions', []):
        host = 'Linux' if row['host'] == 'linux' else 'Mac'
        shipped.append(f'{host} `{row["candidate"][:12]}` → `{row["revision"][:12]}`')
    if (main := facts.get('main_deployments')) and any(main.values()):
        shipped.append(f'Main deployments this week · Mac {main["mac"]} · Linux {main["linux"]}')
    paired = []
    if row := facts.get('latest_pairs'):
        results = ' · '.join(f'{stage} {score["base_passes"]}/8 → {score["candidate_passes"]}/8'
                             for stage, score in row['stages'].items())
        paired.append(f'**Latest Linux pairs** `{row["base"][:8]}` → `{row["candidate"][:8]}` · {results}')
    title = 'Mushroom QA stall memo' if facts['stall'] else 'Mushroom QA'
    bedrock = ['**Bedrock checks this week**', *bedrock_lines(facts['bedrock'])] if 'bedrock' in facts else []
    lines = [f'# {title}, week of {facts["week"]}', '', f'**Bottom line** {bottom}', '',
             f'**Scoreboard** Mac production `{facts["pin"][:12]}`'
             + (f' · measured {this["measurement_at"][:10]}' if this['measurement_at'] else ''),
             *scoreboard,
             (f'{"Active-stage" if omitted else "Headline"} product {float(product):.2%}'
              if product is not None else 'Headline product unavailable'),
             *(ladder_line(host, rows, group_unmeasured=facts.get('group_unmeasured_rungs', False))
               for host, rows in facts.get('ladders', {}).items()), '',
             *bedrock,
             '**What shipped** ' + (' · '.join(shipped) or 'No matching gated release receipt this week.'),
             *(paired or ['']), '**What’s stuck**']
    if linux := facts.get('linux_score'):
        score = linux['score']
        displayed, before = score_lines(score, facts.get('previous_linux_score'))
        trend = ' · previous comparable' if before else ''
        lines[4:4] = [f'**Linux scoreboard** {linux["pin"][:12]}{trend} · ' + ' · '.join(displayed)]
    if improvement := facts.get('improvement'):
        lines[2:2] = [f'**Gated promotions this week** {improvement["weekly_promotions"]}',
                      f'**Target temperature / measured exploration** {improvement["temperature"]:.0%} / '
                      f'{improvement["entropy"]:.0%}']
        # Before the curriculum, a stored focus did not appear in the memo.
        if 'dojo_belts' in improvement and (focus := improvement.get('dojo_focus')):
            ranked = improvement.get('dojo_recommendations', [])
            drills = [focus] if isinstance(focus, str) else [row['drill'] for row in focus]
            drills = list(dict.fromkeys([*drills, *(row['drill'] for row in ranked)]))
            belts = {row['drill']: row for row in improvement.get('dojo_belts', []) if row['platform'] == 'mac'}
            skills = []
            for drill in drills[:4]:
                grade = belts.get(drill)
                title = drill.replace('-', ' ')
                skills.append(f'{title} L{grade["level"]} {grade["belt"]}' if grade else f'{title} unmeasured')
            lines.insert(4, '**Dojo focus** ' + ' · '.join(skills))
        if 'world_biomes_per_hour' in improvement:
            lines.insert(4, f'**World variety, last hour** {improvement["world_biomes_per_hour"]} biomes · '
                         f'{improvement["world_scenarios_per_hour"]} scenarios')
    lines.extend(f'- {preview(row["kind"], 95)} · {row["count"]} · '
                 f'{"patching" if row["patching"] else "triage"}' for row in facts['failures'])
    if 'exploration' in facts:
        if not facts['failures']:
            lines.append('No frozen-suite failure categories recorded for the current Mac pin this week.')
        lines.extend(exploration_lines(facts['exploration']))
    elif not facts['failures']:
        # Keep the original wording when rendering an archived receipt.
        lines.append('No scored production failures recorded for the week.')
    if facts.get('stall_signals'):
        lines.append('Stall signals ' + ', '.join(facts['stall_signals']) + '.')
    if scheduling := facts.get('scheduling'):
        lines.append(f'Runs spent on settled scenarios {scheduling["settled_runs"]} · '
                     f'{scheduling["declared_exceptions"]} declared · {scheduling["waste"]} unplanned')
    for host, weights in facts.get('java_weights', {}).items():
        scores = ' · '.join(f'{name.split("-", 1)[0]} {row["weight"]:.2f}'
                            + ('↓' if row['faded'] else '↑' if row['churn'] else '')
                            for name, row in weights.items())
        lines.append(f'**{host.title()} test weights** {scores}')
    if facts.get('java_weights'):
        lines[-1] += ' · ↓ faded, ↑ changed'
    lines += ['', '**Structural bets**']
    if improvement:
        for row in improvement['bets']:
            lines.append(f'- [#{row["issue"]}](https://github.com/alicon/minecraft-mods/issues/{row["issue"]}) '
                         f'· {row["lens"]} · {row["state"]} · {preview(row["mechanism"], 90)}')
        if not improvement['bets']:
            lines.append('None in flight.')
    for row in ([] if improvement else facts['bets'][:5]):
        lines.append(f'- [#{row["issue"]}](https://github.com/alicon/minecraft-mods/issues/{row["issue"]}) · '
                     f'{preview(row["claim"], 105)} · {row["status"]}')
        lines.append(f'  Test {preview(row["experiment"], 110)}')
        lines.append(f'  Exit {preview(row["success"], 110)}')
    if not improvement and len(facts['bets']) > 5:
        lines.append(f'{len(facts["bets"]) - 5} more open in the evidence receipt.')
    elif not improvement and not facts['bets']:
        lines.append('None open.')
    highlights = facts.get('dojo_highlights', [])
    clip_links = [f"[{entry['drill'].replace('-', ' ')} {entry['kind']}]"
                  f"(https://mushroommultiverse.com/#dojo-{entry['drill']}-{entry['day']}-{entry['kind']})"
                  for entry in highlights[:3]]
    lines += ['', '**Taste check**' + (' · ' + ' · '.join(clip_links) if clip_links else '')]
    lines.extend(f'- {row["kind"]} ({row["score"]}/3) · {preview(row["what"], 100)} · '
                 f'{relative_image(qa_home, row["screenshot"])}' for row in facts['highlights'])
    if not facts['highlights']:
        lines.append('No live observer examples this week.')
    lines += ['', '**Decision needed** None.']
    while len(lines) > 40 and '' in lines:
        lines.remove('')
    if len(lines) > 40 and bedrock:
        start = lines.index(bedrock[0])
        lines[start:start + len(bedrock)] = [f'{bedrock[0]} ' + ' · '.join(bedrock[1:])]
        if len(lines) > 40:
            lines[start - 1:start + 1] = [' · '.join(lines[start - 1:start + 1])]
    if len(lines) > 40:
        raise ValueError('Memo exceeds the one-screen line budget')
    return '\n'.join(lines) + '\n'


def owner_memo(qa_home, *, at, stall=None, publish=False):
    week = at.date() - timedelta(days=at.weekday())
    since = datetime.combine(week, datetime.min.time(), tzinfo=timezone.utc)
    key = f'{week}-stall-{UUID(stall)}' if stall else str(week)
    root = qa_home / 'knowledge' / 'memos'
    output = root / f'{key}.md'
    archive = root / '.receipts' / key
    with filing_lock(archive / 'memo.lock'):
        evidence = archive / 'facts.json'
        if not evidence.is_file():
            prior = root / '.receipts' / str(week - timedelta(days=7)) / 'facts.json'
            pin = production_pin(qa_home, 'mac')
            signals = []
            if stall:
                document = read_json(qa_home / 'knowledge' / 'convergence' / str(UUID(stall)) / 'evidence.json')
                if document['request']['id'] != stall:
                    raise ValueError('Stall memo requires evidence for the matching convergence request')
                signals = list(dict.fromkeys(item['kind'] for item in document['request']['triggers']))
            mac = promotion(qa_home, pin, since, at)
            forwarded, main = weekly_releases(qa_home, since, at)
            confirmed = {(row['host'], row['candidate']) for row in forwarded}
            if mac:
                confirmed.add(('mac', mac['revision']))
            facts = {'week': str(week), 'at': at.isoformat(), 'stall': stall, 'stall_signals': signals, 'pin': pin,
                     'score': frozen_score(qa_home, pin, at),
                     'previous_score': read_json(prior)['score'] if prior.is_file() else None,
                     'promotion': mac, 'forward_promotions': forwarded,
                     'main_deployments': main, 'latest_pairs': latest_pairs(qa_home, since, at),
                     'exploration': weekly_exploration(qa_home, since, at),
                     'bedrock': weekly_bedrock(qa_home, since, at),
                     'dojo_highlights': [{key: row[key] for key in ('drill', 'day', 'kind')}
                                         for row in dojo_reel(qa_home / 'dojo', at.date())],
                     'java_weights': weekly_java_weights(qa_home, pin, at),
                     **knowledge_facts(qa_home / KNOWLEDGE_DATABASE, pin, since, at, confirmed=confirmed)}
            # Older receipts must still render exactly as they were published.
            facts['group_unmeasured_rungs'] = True
            facts['ladders'] = {'Mac': ladder_facts(qa_home, 'mac', pin, at, facts['score'])}
            if facts.get('improvement'):
                try:
                    linux = production_pin(qa_home, 'linux')
                except (OSError, ValueError, subprocess.SubprocessError):
                    linux = None
                if linux:
                    facts['linux_score'] = {'pin': linux, 'score': frozen_score(qa_home, linux, at, 'linux')}
                    facts['ladders']['Linux'] = ladder_facts(qa_home, 'linux', linux, at, facts['linux_score']['score'])
                    previous_linux = read_json(prior).get('linux_score') if prior.is_file() else None
                    facts['previous_linux_score'] = previous_linux['score'] if previous_linux else None
            write_json(evidence, facts)
        body = render(qa_home, read_json(evidence))
        if not output.is_file():
            output.write_text(body, encoding='utf-8')
        elif output.read_text(encoding='utf-8') != body:
            raise ValueError('Memo text differs from its frozen facts')
        receipt = post_memo(github_client(qa_home), archive, key, body, marker_namespace='mushroom-owner-memo') if publish else None
        return output, receipt


def publish_improvement_card(qa_home, snapshot):
    if snapshot['empty_cycles'] < 2:
        return
    key = f'improvement-stall-{snapshot["stalled_since"]}'
    archive = qa_home / 'knowledge' / 'memos' / '.receipts' / key
    with filing_lock(archive / 'memo.lock'):
        card = archive / 'card.md'
        if not card.is_file():
            states = ', '.join(f'{count} {state}' for state, count in sorted(snapshot['states'].items()))
            card.write_text('## Mushroom QA decision card\n\n'
                            f'Two consecutive hourly checks recorded no gated promotion. '
                            f'Current candidates are {states or "absent"}. '
                            f'Target temperature is {snapshot["temperature"]:.0%}, with '
                            f'{snapshot["entropy"]:.0%} measured exploration.\n\n'
                            'The next convergence review is looking for a structural bet. '
                            'Send a priority change through the existing owner channel if you want a different '
                            'failure addressed first.\n', encoding='utf-8')
        return post_memo(github_client(qa_home), archive, key, card.read_text(encoding='utf-8'),
                         marker_namespace='mushroom-owner-memo')


def publish_due_memos(qa_home, at):
    """The approved hourly convergence phase uses the durable memo receipts."""
    owner_memo(qa_home, at=at, publish=True)
    last_path = qa_home / 'knowledge' / LAST_REVIEW
    if not last_path.is_file():
        return
    last = read_json(last_path)
    review_at = utc(last['finished_at'])
    request = str(UUID(last['id']))
    evidence = qa_home / 'knowledge' / 'convergence' / request / 'evidence.json'
    if not evidence.is_file():
        return
    triggers = read_json(evidence)['request']['triggers']
    if any(trigger['kind'] != 'weekly-cadence' for trigger in triggers):
        owner_memo(qa_home, at=review_at, stall=request, publish=True)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('--at', type=utc, default=datetime.now(timezone.utc))
    parser.add_argument('--stall', help='completed convergence request ID')
    parser.add_argument('--publish', action='store_true')
    args = parser.parse_args()
    try:
        output, receipt = owner_memo(args.qa_home.resolve(), at=args.at, stall=args.stall, publish=args.publish)
        print(output.read_text(encoding='utf-8'), end='')
        if receipt:
            print(receipt['url'])
    except (KeyError, OSError, ValueError, sqlite3.Error, URLError) as error:
        print(f'Owner memo stopped. {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
