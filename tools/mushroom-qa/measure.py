"""Reconcile the existing gate, ship and public judgment receipts on the application tick."""
import argparse
from contextlib import closing
import fcntl
import json
from hashlib import sha256
from pathlib import Path
import re
import sqlite3

from class_outcomes import COMMENT, SAMPLE
from supervisor import QA_HOME, epoch, read_json, write_json
from visual_review import SHA, SLUG, opportunity, validate

PROJECT = 'https://github.com/alicon/minecraft-mods'
RUN = r'expedition-survival\.[a-zA-Z0-9_-]+'
DIGEST = r'[a-f0-9]{64}'


def matches(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def aggregate(home, path):
    # Inputs are named public control files. Never follow a link into another evidence tree.
    if path.resolve() != home.resolve() / path.relative_to(home):
        return {}
    return read_json(path)


def counts(cohort, stage, pairs):
    segment = cohort.get('segments', {}).get(stage, {})
    result = []
    for arm in ('base', 'candidate'):
        row = segment.get(arm + '_counts', {})
        passed = row.get('passes')
        if (type(passed) is not int or not 0 <= passed <= pairs or row.get('trials') != pairs
                or segment.get(arm + '_rate') != passed / pairs):
            return None
        result.append(passed)
    return result


def declared_round(home, spec):
    stage, base, candidate = (spec[key] for key in ('stage', 'base', 'candidate'))
    host, pairs = spec['host'], spec['pairs']
    root = Path(spec['gate_home'])
    if (not matches(SHA, base) or not matches(SHA, candidate) or base == candidate
            or not matches(SLUG, stage) or host not in ('linux', 'mac') or type(pairs) is not int or pairs < 1
            or root.parts[:1] != ('feature-evidence',) or root.name != 'gate-home'
            or any(not matches(r'[a-zA-Z0-9_-]+', p) or p in ('held-out', 'sealed', 'private') for p in root.parts)
            or not all(matches(DIGEST, spec[k]) for k in ('public_roster', 'held_out_commitment'))
            or not matches(re.escape(f'{PROJECT}/issues/{spec["issue"]}#issuecomment-') + '[0-9]+', spec['declaration'])):
        raise ValueError('Invalid public gate declaration')
    output = dict(host=host, base=base, candidate=candidate, stage=stage, pairs_per_cohort=pairs,
                  declaration=spec['declaration'], state='awaiting matching aggregate')
    packet = aggregate(home, home / root / 'bench/gates' / (candidate + '.json'))
    row = packet.get('hosts', {}).get(host, {})
    if (packet.get('version') != 2 or packet.get('candidate') != candidate or row.get('candidate') != candidate
            or row.get('base') != base or row.get('host') != host or row.get('watcher_enabled') is not False
            or row.get('tick_rate') != 20 or row.get('scope') != [stage] or row.get('prepared_cohort_size') != pairs
            or row.get('prepared_ladder', {}).get('sha256') != spec['public_roster']):
        return output
    if not epoch(row.get('completed_at')):
        output['state'] = ('in progress' if row.get('reason') == 'Benchmark evaluation in progress'
                           else 'awaiting completed evidence')
        return output
    visible = counts(row, stage, pairs)
    blind = row.get('held_out', {})
    if (not all(matches(DIGEST, row.get(k)) and row[k] == blind.get(k) for k in ('suite_sha256', 'bridge_sha256'))
            or not visible or row.get('measured_scope') != [stage] or row.get('invalid_segments') != []
            or row.get('override') or row.get('verdict') not in ('PASS', 'REJECT')
            or stage not in row.get('claims', {}) or blind.get('invalid_segments') != []
            or not counts(blind, stage, pairs) or stage not in blind.get('claims', {})
            or row.get('held_out_roster', {}).get('sha256') != spec['held_out_commitment']):
        output['state'] = 'incomplete declared comparison'
        return output
    output.update(state='complete', verdict=row['verdict'], public_base_passes=visible[0],
                  public_candidate_passes=visible[1], completed_at=row['completed_at'])
    url = row.get('issue_comment', {}).get('url')
    if matches(re.escape(f'{PROJECT}/issues/{spec["issue"]}#issuecomment-') + '[0-9]+', url):
        output['result'] = url
    return output


def shipped(home, host, configured):
    pin = aggregate(home, home / 'releases' / f'production-{host}-java.json')
    rev = pin.get('revision')
    target = host + '-java'
    name = f'{target}-{rev}'
    native = pin.get('native', {})
    if (not matches(SHA, rev) or configured != pin.get('pin') or configured.get('exact_revision') != rev
            or configured.get('enabled') is not True or pin.get('candidate') != name
            or not matches(RUN, native.get('run')) or not epoch(pin.get('at'))):
        return {'state': 'awaiting verified pin'}
    work = home / 'releases' / name
    release = aggregate(home, work / 'release.json')
    previous = pin.get('previous_pin', {}).get('exact_revision')
    if (release.get('target') != target or release.get('id') != name or release.get('revision') != rev
            or release.get('status') != 'live' or release.get('based_on') != previous or not matches(SHA, previous)):
        return {'state': 'awaiting verified release'}
    qualified = pin.get('qualified_release', {})
    if qualified:
        evidence = aggregate(home, work / 'qualification.json')
        smoke = evidence.get('smoke', {})
        if (evidence.get('revision') != rev or evidence.get('target') != target
                or native.get('verified') is not True or qualified.get('base') != previous
                or not matches(DIGEST, native.get('evidence_sha256'))
                or native['evidence_sha256'] != smoke.get('sha256') or native.get('smoke') != smoke.get('name')
                or any(qualified.get(k) != native.get(k) for k in ('verified', 'run', 'smoke', 'evidence_sha256'))
                or Path(smoke.get('log', '')).parent.name != native['run'] or smoke.get('exit_code') != 0):
            return {'state': 'awaiting matched native smoke'}
    elif not epoch(native.get('verified_at')):
        return {'state': 'awaiting verified native run'}
    return dict(revision=rev, previous=previous, at=pin['at'], native_run=native['run'],
                smoke=native.get('smoke', 'native release canary'), changes=f'{PROJECT}/compare/{previous}...{rev}')


def latest_comparison(home):
    queue = home / 'releases'
    receipts = sorted(queue.glob('*-java-*/post-release.json'), key=lambda p: p.stat().st_mtime, reverse=True)
    for path in receipts:
        if not matches(r'(linux|mac)-java-' + SHA, path.parent.name):
            continue
        release = aggregate(home, path.with_name('release.json'))
        base, candidate = release.get('based_on'), release.get('revision')
        if (not matches(SHA, base) or not matches(SHA, candidate) or release.get('status') != 'live'
                or release.get('id') != path.parent.name or path.parent.name != f'{release.get("target")}-{candidate}'):
            continue
        post = aggregate(home, path)
        results = post.get('results', {})
        if not results or not all(matches(SLUG, stage) for stage in results):
            continue
        key = sha256(f"{base}:{candidate}:{','.join(sorted(results))}".encode()).hexdigest()
        directory = queue / 'java-comparisons' / key
        if post.get('comparison') != str(directory):
            continue
        plan = aggregate(home, directory / 'plan.json')
        if (plan.get('base') != base or plan.get('candidate') != candidate or plan.get('host') != 'linux'
                or set(plan.get('stages', [])) != set(results) or plan.get('needed_per_stage') != 8
                or results != aggregate(home, directory / 'summary.json')):
            continue
        stages = {}
        for stage, row in results.items():
            n, old, new = (row.get(k) for k in ('pairs', 'base_wins', 'candidate_wins'))
            if (row.get('complete') is not True or n != 8 or
                    not all(type(v) is int and 0 <= v <= n for v in (old, new))):
                break
            stages[stage] = dict(pairs=n, base_passes=old, candidate_passes=new)
        else:
            return dict(host='linux', base=base, candidate=candidate, stages=stages, at=post.get('at'))
    return {'state': 'awaiting completed matched comparison'}


def visual_findings(home):
    meta = home / 'meta-supervisor'
    incidents = read_json(meta / 'incidents.json').get('incidents', {}).values()
    ranked = []
    mismatches = []
    for item in incidents:
        slug = item.get('scenario')
        if item.get('scope') != 'visual' or not matches(SLUG, slug):
            continue
        case = aggregate(home, meta / 'visual-classes' / (slug + '.json'))
        issue = case.get('issue')
        if type(issue) is not int or issue <= 0 or case.get('slug') != slug:
            continue
        filed = {n for n in case.get('filed_proofs', []) if matches(RUN, n)}
        if len(filed) < SAMPLE:
            continue
        link = f'{PROJECT}/issues/{issue}'
        history = {e['run']: e for e in item.get('history', []) if e.get('run') in filed}
        batches = [b for b in case.get('batches', []) if b.get('disposition') in ('open', 'closed')]
        if not batches or batches[-1]['disposition'] != 'closed':
            occurrences = {e.get('run') for e in item.get('history', []) if e.get('class') == slug}
            ranked.append((len(occurrences), max((e['at'] for e in history.values()), default=0), slug,
                           dict(behavior=slug, evidence=link, filed_public_trials=len(filed), measurement=case.get('status'))))
        for name, event in history.items():
            trial = (home / event['report']).parent
            if trial.name != name or home / event['report'] != trial / 'visual-review.json':
                continue
            context = opportunity(home / 'bench/runs', trial)
            if not context:
                continue
            review = aggregate(home, trial / 'visual-review.json')
            try:
                validate(review, trial)
            except ValueError:
                continue
            claim = sha256(str(trial).encode()).hexdigest()[:24]
            proof = aggregate(home, home / 'tight-loop/workers' / claim / 'receipt.json')
            url = proof.get('result', '')
            if (proof.get('evidence') != str(trial) or review['class'] != slug or not matches(COMMENT, url)):
                continue
            with (trial / 'playtest.log').open('rb') as log:
                log.seek(max(0, log.seek(0, 2) - 4096))
                tail = log.read().decode(errors='replace')
            if ('] Verification | The native game test passed.' in tail and
                    re.search(r'^Benchmark native \| [^\n]+ passed: ' + re.escape(context['rung']) + r'$', tail, re.M)):
                mismatches.append((context['at'], dict(native_score='pass', stage=context['rung'], run=name,
                                                       visible_behavior=slug, review=url, frames=link)))
    return (max(ranked, key=lambda row: row[:3])[-1] if ranked else None,
            max(mismatches, key=lambda row: row[0])[1] if mismatches else None)


def candidate_queue(home):
    """The convergence phase already owns assignment, gate workers and forward promotion."""
    database = home / 'knowledge/knowledge.sqlite3'
    try:
        with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True, timeout=1)) as db:
            with db:
                rows = db.execute("""SELECT issue, lane, base, candidate, state FROM candidate_bet
                    WHERE state IN ('building','gating','passed') ORDER BY updated_at DESC LIMIT 4""").fetchall()
                last = db.execute("""SELECT g.candidate, g.base, g.host, g.receipt_sha256, b.issue
                    FROM candidate_bet b JOIN gate_generation g USING (generation)
                    WHERE b.state IN ('passed','retired','promoted') AND b.candidate=g.candidate
                    AND b.base=g.base AND b.lane=g.host ORDER BY g.generation DESC LIMIT 1""").fetchone()
                queued, = db.execute("SELECT count(*) FROM candidate_bet WHERE state='queued'").fetchone()
    except sqlite3.Error:
        return {'state': 'awaiting candidate queue'}
    queue = dict(queued=queued, assigned=[
        dict(issue=f'{PROJECT}/issues/{issue}', host=lane, base=base, candidate=candidate, state=state)
        for issue, lane, base, candidate, state in rows
        if lane in ('mac', 'linux') and matches(SHA, base) and (candidate is None or matches(SHA, candidate))
    ])
    if last:
        candidate, base, host, digest, issue = last
        if matches(SHA, candidate) and matches(SHA, base) and host in ('linux', 'mac'):
            packet = aggregate(home, home / 'bench/gates' / (candidate + '.json'))
            row = packet.get('hosts', {}).get(host, {})
            fingerprint = sha256(json.dumps(row, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
            if (fingerprint == digest and row.get('base') == base and row.get('candidate') == candidate
                    and row.get('host') == host and epoch(row.get('completed_at')) and row.get('measured_scope')
                    and not row.get('invalid_segments') and row.get('verdict') in ('PASS', 'REJECT')):
                queue['last_measured'] = dict(host=host, candidate=candidate, base=base, verdict=row['verdict'],
                                              at=row['completed_at'], issue=f'{PROJECT}/issues/{issue}')
    return queue


def reconcile(home, spec):
    meta = home / 'meta-supervisor'
    with (meta / 'measure.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        gate = declared_round(home, spec)
        pins = read_json(home / 'dads-beast/pool-config.json').get('fleet_campaign_rollout', {})
        worst, drift = visual_findings(home)
        result = dict(declared_gate=gate, candidate_queue=candidate_queue(home), shipped={h: shipped(home, h, pins.get(h, {})) for h in ('mac', 'linux')},
                      latest_completed_ship_comparison=latest_comparison(home), worst_public_issue=worst,
                      score_vs_screen=drift)
        path = meta / 'owner-digest.json'
        if result != read_json(path):
            write_json(path, result)
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    args = parser.parse_args()
    reconcile(args.qa_home, read_json(Path(__file__).with_name('declared-round.json')))
