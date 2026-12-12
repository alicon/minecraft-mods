"""Reconcile the existing gate, ship and public judgment receipts on the application tick."""
import argparse
from contextlib import closing
import fcntl
import json
from hashlib import sha256
from pathlib import Path
import re
import sqlite3

from bedrock_canary import DEFAULT_CASES, PAIRS_PER_CASE, comparison_dir
from measure_visual import latest_visual_outcome, visual_findings
from supervisor import QA_HOME, epoch, read_json, write_json
from visual_review import SHA, SLUG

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
    if not spec:
        return None
    stage, base, candidate = (spec[key] for key in ('stage', 'base', 'candidate'))
    host, pairs = spec['host'], spec['pairs']
    root = Path(spec['gate_home'])
    if (not matches(SHA, base) or not matches(SHA, candidate) or base == candidate
            or not matches(SLUG, stage) or host not in ('linux', 'mac') or type(pairs) is not int or pairs < 1
            or root.parts[:1] != ('feature-evidence',) or root.name != 'gate-home'
            or any(not matches(r'[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*', p)
                   or p in ('held-out', 'sealed', 'private') for p in root.parts)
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
    if row.get('reason') == 'Benchmark evaluation in progress':
        output['state'] = 'in progress'
        return output
    if not epoch(row.get('completed_at')):
        output['state'] = 'awaiting completed evidence'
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


def comparison_directory(home, base, candidate, stages):
    key = sha256(f"{base}:{candidate}:{','.join(sorted(stages))}".encode()).hexdigest()
    return home / 'releases' / 'java-comparisons' / key


def latest_comparison(home):
    queue = home / 'releases'
    latest = None
    latest_at = 0
    for path in queue.glob('*-java-*/post-release.json'):
        if not matches(r'(linux|mac)-java-' + SHA, path.parent.name):
            continue
        release = aggregate(home, path.with_name('release.json'))
        base, candidate = release.get('based_on'), release.get('revision')
        if (not matches(SHA, base) or not matches(SHA, candidate) or release.get('status') != 'live'
                or release.get('id') != path.parent.name or path.parent.name != f'{release.get("target")}-{candidate}'):
            continue
        post = aggregate(home, path)
        completed = epoch(post.get('at'))
        if completed <= latest_at:
            continue
        results = post.get('results', {})
        if not results or not all(matches(SLUG, stage) for stage in results):
            continue
        directory = comparison_directory(home, base, candidate, results)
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
            latest_at = completed
            latest = dict(host='linux', base=base, candidate=candidate, stages=stages, at=post['at'])
    return latest or {'state': 'awaiting completed matched comparison'}


def ship_comparison_progress(home, pins):
    progress = {}
    for host, pin in pins.items():
        base, candidate = pin.get('previous'), pin.get('revision')
        if host not in ('mac', 'linux') or not matches(SHA, base) or not matches(SHA, candidate):
            continue
        target = f'{host}-java'
        work = home / 'releases' / f'{target}-{candidate}'
        release = aggregate(home, work / 'release.json')
        if (release.get('based_on') != base or release.get('revision') != candidate
                or release.get('id') != work.name or release.get('target') != target or release.get('status') != 'live'):
            continue
        qualification = aggregate(home, work / 'qualification.json')
        stages = qualification.get('stages')
        if (qualification.get('revision') != candidate or qualification.get('target') != target
                or qualification.get('forwarded_gate') or not isinstance(stages, list) or not stages):
            continue
        if not all(matches(SLUG, stage) for stage in stages) or len(set(stages)) != len(stages):
            continue
        directory = comparison_directory(home, base, candidate, stages)
        plan = aggregate(home, directory / 'plan.json')
        planned = (plan.get('base') == base and plan.get('candidate') == candidate and plan.get('host') == 'linux'
                   and plan.get('stages') == stages and plan.get('needed_per_stage') == 8)
        results = aggregate(home, directory / 'summary.json') if planned else {}
        pairs = {stage: 0 for stage in stages}
        for stage in stages:
            row = results.get(stage)
            count = row.get('pairs') if isinstance(row, dict) else None
            if type(count) is int and 0 <= count <= 8:
                pairs[stage] = count
        post = aggregate(home, work / 'post-release.json')
        if planned and post.get('comparison') == str(directory) and post.get('results') == results:
            if all(pairs[stage] == 8 and results[stage].get('complete') is True for stage in stages):
                continue  # The completed comparison has its own digest entry.
        state = 'started' if any(pairs.values()) else 'planned' if planned else 'queued'
        progress[host] = dict(state=state, host='linux', base=base, candidate=candidate,
                              pairs=pairs, needed_per_stage=8)
    return progress


def held_lock(home, lock):
    if not lock.is_file() or lock.resolve() != home.resolve() / lock.relative_to(home):
        return False
    try:
        with lock.open('rb') as stream:
            try:
                fcntl.flock(stream, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                return True
    except OSError:
        pass
    return False


def current_arm(home, directory, progress, status):
    # The comparison can also be waiting for a seat or generating starts. Only a held
    # seat with a matching public launch establishes which side is actually playing.
    for path in (home / 'dads-beast').glob('bench-linux-*.lock.owner.json'):
        owner = aggregate(home, path)
        slot, key, since = (owner.get(k) for k in ('slot', 'target', 'acquired_at'))
        if (type(slot) is not int or path.name != f'bench-linux-{slot}.lock.owner.json'
                or owner.get('host') != 'linux' or owner.get('role') != 'release-compare'
                or owner.get('owner_script') != 'java_autopilot.py' or owner.get('pid') != status.get('pid')
                or type(owner.get('pid')) is not int or owner['pid'] <= 0
                or not epoch(since) >= epoch(status.get('updated_at')) > 0
                or not matches(r'[a-zA-Z0-9_-]+', key)
                or not held_lock(home, path.with_name(f'bench-linux-{slot}.lock'))):
            continue
        root = directory / key
        job = aggregate(home, root / 'linux-job.json')
        request = job.get('request')
        if not isinstance(request, dict) or job.get('slot') != slot or request.get('slot') != slot:
            continue
        stage, fixture = request.get('segment'), request.get('fixture')
        side = key.rsplit('-', 1)[-1]
        if (matches(SLUG, stage) and stage in progress['pairs'] and side in ('base', 'candidate')
                and matches(r'seed--?[0-9]+-[0-9a-f]{16}', fixture) and key == f'{stage}-{fixture}-{side}'
                and request.get('revision') == owner.get('revision') == progress[side]
                and not (root / 'scored.json').exists()):
            return dict(stage=stage, side=side, since=since)
    return None


def active_ship_comparison(home, pins):
    # The queue can finish an older pair after main advances. Its status file also outlives the worker.
    status = aggregate(home, home / 'release-autopilot/compare-status.json')
    target, candidate = status.get('target'), status.get('revision')
    if (status.get('mode') != 'compare' or status.get('phase') != 'comparing'
            or target not in ('mac-java', 'linux-java') or not matches(SHA, candidate)):
        return None
    host = target.split('-')[0]
    record = aggregate(home, home / 'releases' / f'{target}-{candidate}' / 'release.json')
    base = record.get('based_on')
    progress = ship_comparison_progress(home, {host: dict(previous=base, revision=candidate)}).get(host)
    if not progress or progress['state'] == 'queued' or status.get('step') != 'pairs:' + ','.join(progress['pairs']):
        return None
    directory = comparison_directory(home, base, candidate, progress['pairs'])
    if not held_lock(home, directory / 'comparison.lock'):
        return None
    current = [lane for lane, pin in pins.items()
               if (pin.get('previous'), pin.get('revision')) == (base, candidate)]
    return dict(progress, state='running', current_for=current, arm=current_arm(home, directory, progress, status))


def candidate_queue(home):
    """The convergence phase already owns assignment, gate workers and forward promotion."""
    database = home / 'knowledge/knowledge.sqlite3'
    try:
        with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True, timeout=1)) as db:
            with db:
                db.execute('BEGIN')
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


def bedrock_comparison(home, base, candidate):
    if not matches(SHA, base) or base == candidate:
        return None
    work = comparison_dir(home, base, candidate, DEFAULT_CASES)
    plan = aggregate(home, work / 'plan.json')
    expected = dict(base=base, candidate=candidate, platform='linux-bedrock',
                    cases=list(DEFAULT_CASES), pairs_per_case=PAIRS_PER_CASE)
    if any(plan.get(key) != value for key, value in expected.items()):
        return dict(state='queued', **expected)

    summary = aggregate(home, work / 'summary.json')
    scores = {}
    keys = ('pairs', 'base_passes', 'candidate_passes')
    for case in DEFAULT_CASES:
        row = summary.get(case, {})
        if not isinstance(row, dict) or not all(type(row.get(key)) is int for key in keys):
            continue
        pairs = row['pairs']
        if not 0 <= row['base_passes'] <= pairs <= PAIRS_PER_CASE or not 0 <= row['candidate_passes'] <= pairs:
            continue
        scores[case] = {key: row[key] for key in keys}

    all_scored = all(scores.get(case, {}).get('pairs') == PAIRS_PER_CASE for case in DEFAULT_CASES)
    exhausted = all(case in scores and summary[case].get('complete') is True for case in DEFAULT_CASES)
    state = 'complete' if all_scored else 'running'
    if exhausted and not all_scored:
        state = 'insufficient evidence'
    return dict(state=state, scores=scores, **expected)


def bedrock_status(home):
    result = {}
    for host, target in (('mac', 'mac-bedrock'), ('linux', 'background-bedrock')):
        pin = aggregate(home, home / 'releases' / f'production-{target}.json')
        rev, at = pin.get('revision'), pin.get('at')
        result[host] = {'state': 'awaiting verified pin'}
        if not matches(SHA, rev) or pin.get('candidate') != f'{target}-{rev}' or not epoch(at):
            continue
        lane = home / target
        if host == 'linux':
            config = aggregate(home, lane / 'config.json')
            gameplay = config.get('linux_gameplay', {})
            if (gameplay.get('revision') != rev or config.get('bundle_sha256') != pin.get('bundle_sha256')
                    or not matches(DIGEST, pin.get('bundle_sha256')) or pin.get('native', {}).get('verified') is not True
                    or gameplay.get('addon_sha256') != pin.get('addon_sha256')
                    or not matches(DIGEST, pin.get('addon_sha256'))):
                continue
            result[host] = dict(revision=rev, at=at, comparison=bedrock_comparison(home, pin.get('previous_pin'), rev))
        else:
            source = aggregate(home, lane / 'bench-source.json')
            if source.get('revision') != rev or not pin.get('bench_source') or source.get('files') != pin['bench_source']:
                continue
            result[host] = dict(revision=rev, at=at, scheduled={'state': 'awaiting first result'})
            rotation = aggregate(home, lane / 'rotation.json').get('result', {})
            run = rotation.get('run')
            if not matches(r'mac-bedrock-[0-9TZ]+', run):
                continue
            receipt = aggregate(home, lane / 'evidence' / run / 'mac-bedrock-result.json')
            if (receipt == rotation and receipt.get('revision') == rev and epoch(receipt.get('observed_at')) >= epoch(at)
                    and receipt.get('status') in ('passed', 'failed', 'blocked')):
                result[host]['scheduled'] = dict(state=receipt['status'], run=run, at=receipt['observed_at'])
    return result


def startup(home, previous, pins):
    """Record evidence since the first observed app start on this Mac boot."""
    app = aggregate(home, home / 'meta-supervisor/application-status.json')
    boot = app.get('boot_session')
    started = app.get('started_at')
    if (app.get('state') != 'running' or not epoch(started)
            or not matches(r'(?i)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', boot)):
        return None
    tag = sha256(boot.lower().encode()).hexdigest()
    old = previous if isinstance(previous, dict) else {}
    same = old.get('session') == tag
    first = old.get('first_start') if same else started
    if not 0 < epoch(first) <= epoch(started):
        first = started
    changed = old.get('boot_changed') is True if same else bool(matches(DIGEST, old.get('session')))
    exits = app.get('last_exit')
    completed = []
    for name in ('coordinator', 'java_experiment', 'trial_judgment', 'ship', 'measure'):
        row = exits.get(name) if isinstance(exits, dict) else None
        if (isinstance(row, dict) and type(row.get('code')) is int and row['code'] == 0
                and epoch(row.get('at')) >= epoch(started)):
            completed.append(name)
    evidence = dict(session=tag, boot_changed=changed, first_start=first, app_start=started, completed=completed)
    menu = aggregate(home, home / 'menu-bar/qa-running.json')
    if (menu.get('app_started_at') == started and menu.get('enabled') is True
            and menu.get('available') is True and menu.get('status_label') == 'Running'):
        evidence['menu_confirmed'] = True
    revision = pins['mac'].get('revision')
    if matches(SHA, revision) and pins['linux'].get('revision') == revision:
        for host in ('mac', 'linux'):
            lane = host + '-java'
            receipt = aggregate(home, home / 'releases' / f'{lane}-{revision}' / 'qualification.json')
            if (epoch(pins[host].get('at')) <= epoch(first) or receipt.get('source') != 'main'
                    or receipt.get('revision') != revision or receipt.get('target') != lane):
                break
        else:
            evidence['shared_main'] = revision
    return evidence


def reconcile(home):
    meta = home / 'meta-supervisor'
    with (meta / 'measure.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        gate = declared_round(home, aggregate(home, meta / 'declared-round.json'))
        pins = read_json(home / 'dads-beast/pool-config.json').get('fleet_campaign_rollout', {})
        worst, drift = visual_findings(home, aggregate)
        released = {h: shipped(home, h, pins.get(h, {})) for h in ('mac', 'linux')}
        result = dict(declared_gate=gate, candidate_queue=candidate_queue(home),
                      shipped=released, ship_comparison_progress=ship_comparison_progress(home, released),
                      active_ship_comparison=active_ship_comparison(home, released), bedrock=bedrock_status(home),
                      latest_completed_ship_comparison=latest_comparison(home), worst_public_issue=worst,
                      score_vs_screen=drift, latest_visual_outcome=latest_visual_outcome(meta))
        path = meta / 'owner-digest.json'
        previous = aggregate(home, path)
        evidence = startup(home, previous.get('startup'), released)
        if evidence:
            result['startup'] = evidence
        backlog = aggregate(home, home / 'chief-of-staff/standing-review-backlog.json')
        if backlog:
            result['standing_visual_review_backlog'] = backlog
        if result != previous:
            write_json(path, result)
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    args = parser.parse_args()
    reconcile(args.qa_home)
