"""Submit short curriculum batches through the existing Java benchmark admission."""
from argparse import ArgumentParser, Namespace
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
from math import log, sqrt
import json
import sqlite3
from pathlib import Path
from random import Random
import subprocess
import sys

from bench_mix import mix, partition
from dojo_order import FOUNDATIONS, wave
from information_value import information_yield
from dojo_transfer import PRODUCTION_CONTROLS, uses_production_control

from file_violations import filing_lock
from fixtures import read_json, write_json
from fixtures import sha256 as file_sha256
from world_variety import seed_case

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/mushroom-dojo'))
sys.path.append(str(ROOT / 'tools/mushroom-multiverse'))
from dojo_highlights import import_native_clips, prune_old_clips, read_clip, reel  # noqa: E402
from curriculum import FINGERPRINT, SHA, success, DRILLS, MINIMUM, board, matching, recommend, rows_in  # noqa: E402

SCHEDULES = ('fast-cool', 'slow-cool', 'high-reheat')


def resume_stats(state, limit=36):
    level = state.get('level')
    elites = [profile['params'] for profile in
              (state.get('approachElites') or {}).get(str(level), {}).values()]
    records = ((key, record) for key, record in (state.get('stats') or {}).items()
               if record['level'] == level)
    return dict(sorted(records, key=lambda row: (row[1]['params'] not in elites, -row[1]['n']))[:limit])


def installed(revision):
    paths = ['tools/playtest-harness/src/dojo-curriculum.json', 'tools/mushroom-dojo/curriculum.json']
    return bool(subprocess.check_output(['git', 'ls-tree', '-r', '--name-only', revision, '--', *paths],
                                        cwd=ROOT, text=True).strip())


def tuning_path(qa, revision, lane, drill):
    return qa / 'dojo' / drill / 'tuning' / lane / f'{revision}.json'


def rejected_transfers(db, lane, revision):
    """Map a drill to its latest verified transfer rejection for this platform and base."""
    found = {}
    rows = db.execute("""SELECT receipt_sha256, receipt FROM gate_generation
                          WHERE host=? AND base=? AND verdict='REJECT' ORDER BY generation DESC""",
                      (lane, revision))
    for digest, path in rows:
        try:
            bundle = read_json(Path(path))
            receipt = bundle['hosts'][lane]
        except (OSError, KeyError, TypeError, ValueError):
            continue
        exact = sha256(json.dumps(receipt, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        if exact != digest or (receipt.get('base'), receipt.get('host'), receipt.get('verdict')) != (revision, lane, 'REJECT'):
            continue
        for drill in (receipt.get('dojo_transfer') or {}):
            if drill in DRILLS:
                found.setdefault(drill, digest)
    return found


def run_sessions(qa, revision, lane, profiles, count, *, priority=False, bridge_source=None, tune_pairs=None,
                 resume_tuning=False, transfer_rejects=None, on_native_receipt=None, sample_fps=False, watch_frames=False):
    from bench import installed_walk_profile, production_pin, run, walking_profile
    from gate_runtime import prepare_linux_revisions

    if not installed(revision):
        raise ValueError('The revision does not contain the curriculum runtime')
    walking = installed_walk_profile(qa, lane)
    baritone = None
    if lane == 'linux':
        prepare_linux_revisions(qa, bridge_source or production_pin(qa, lane), [revision])
    elif walking.get('driver') == 'baritone':
        expected = walking['baritone_sha256']
        artifact = qa / 'mac-runtime' / f'baritone-{expected}.jar'
        baritone, actual = walking_profile(artifact, lane)
        if actual != expected:
            raise ValueError('The Dojo walking artifact differs from the production profile')
    if tune_pairs is not None and not (2 <= tune_pairs and 2 * tune_pairs <= count and count % 2 == 0):
        raise ValueError('A tuning session must contain one or more complete pairs of arms')
    segments = {}
    roster = {}
    for name, profile in profiles.items():
        planned_tries = profile.get('tries', count)
        member = profile.get('chain')
        marker = f"Dojo {profile['drill']} finished "
        launch_id = f"dojo-{profile['drill']}-level-{profile['level']}-tries-{planned_tries}"
        if tune_pairs:
            launch_id += f'-tune-{tune_pairs}'
            if member:
                launch_id += f'-{member}'
        segments[name] = {'id': launch_id, 'stage': 'dojo', 'start': {'kind': 'fresh', 'origin': 'assisted'},
                          'max_ticks': planned_tries * 1_500 + 400,
                          'pass': {'status': 'finished', 'native_markers': [marker],
                                   'log_markers': ['Benchmark native | ' + marker]},
                          'environment': {'MUSHROOM_DOJO_DRILL': profile['drill'],
                                          'MUSHROOM_DOJO_LEVEL': str(profile['level']),
                                          'MUSHROOM_DOJO_TRIES': str(planned_tries)}}
        if tune_pairs and member:
            segments[name]['environment']['MUSHROOM_DOJO_CHAIN'] = member
        env = segments[name]['environment']
        if axis := profile.get('practice_stress'):
            if priority or tune_pairs or profile.get('champion') or profile.get('variety'):
                raise ValueError('Stress draws require isolated fixed practice')
            env['MUSHROOM_DOJO_PRACTICE_STRESS'] = axis
        if profile.get('champion'):
            env.update(MUSHROOM_DOJO_MODE='confirm', MUSHROOM_DOJO_CHAMPION=json.dumps(profile['champion']),
                       MUSHROOM_DOJO_STATE_IN_REPORT='1')
        if profile.get('watch') is False:
            env['MUSHROOM_DOJO_WATCH'] = '0'
        if profile.get('camera') == 'follow' and lane == 'mac':
            env['MUSHROOM_DOJO_CAMERA'] = 'follow'
        if profile.get('variety', bool(tune_pairs)):
            env['MUSHROOM_DOJO_VARIETY'] = '1'
        best_clip = read_clip(qa / 'dojo' / profile['drill'] / 'best-clip')
        if best_clip and best_clip.get('level') == profile['level']:
            env['MUSHROOM_DOJO_WATCH_BEST'] = str(best_clip['score'])
        if tune_pairs and resume_tuning:
            path = tuning_path(qa, revision, lane, profile['drill'])
            if path.exists():
                state = read_json(path)
                if member:
                    state = state.get('members', {}).get(member, {})
                compact = {key: value for key, value in state.items() if key not in ('history', 'stats')}
                # Carry the current level's observations across short sessions. Bound the request size.
                compact['stats'] = resume_stats(state)
                if state:
                    segments[name]['environment']['MUSHROOM_DOJO_RESUME'] = json.dumps(compact, separators=(',', ':'))
        reject = (transfer_rejects or {}).get(profile['drill'])
        if tune_pairs and reject:
            segments[name]['environment']['MUSHROOM_DOJO_TRANSFER_REJECT'] = reject
        roster[name] = [seed_case(seed) for seed in profile['seeds']]
    return run(Namespace(revision=revision, segments=list(profiles), k=max(map(len, roster.values())), host=lane,
                         baseline=False, tick_rate=20, slot_wait=3600 if priority or tune_pairs else 600,
                         hud_debug=None, chat_debug=True, baritone_jar=baritone,
                         bridge_sha256=walking.get('bridge_sha256'), gate_preview=True,
                         gate_priority=priority, world_roster=roster, world_pool={'purpose': 'Dojo curriculum'},
                         resume=[], reattach=[], reattach_mac=[], on_native_receipt=on_native_receipt,
                         sample_hud_fps=sample_fps, watch=watch_frames and lane == 'linux'), qa, segments)


def native_rows(result, item, drill, level, count):
    if item['outcome'] != 'pass':
        raise ValueError(f"Dojo {drill} batch has no complete native receipt ({item['outcome']})")
    report = Path(item['report'])
    rows = list(rows_in(report / 'dojo-results.jsonl'))
    if len(rows) != count or any(row.get('drill') != drill or row.get('level') != level
                                 or not row.get('committed_profile') or row.get('session_seed') != item['seed']
                                 for row in rows):
        raise ValueError(f'Incomplete or non-production Dojo tries for {drill}')
    for row in rows:
        row.update(source_revision=result['revision'], platform=item['host'], fps_cap=item.get('fps_cap', 120),
                   tick_rate=20, bridge_sha256=result['bridge_sha256'], hud_debug=result['hud_debug'], chat_debug=result['chat_debug'],
                   origin='assisted', report=str(report), slot=item.get('slot'))
    return rows


def batch(qa, revision, lane, drill, level, seed, count, directory, *, priority=False, bridge_source=None):
    directory.mkdir(parents=True, exist_ok=True)
    output = directory / 'results.jsonl'
    if output.is_file():
        return output
    name = f'dojo-{drill}'
    result = run_sessions(qa, revision, lane, {name: {'drill': drill, 'level': level, 'seeds': [seed]}},
                          count, priority=priority, bridge_source=bridge_source)
    item, = result['segments'][name]['runs']
    rows = native_rows(result, item, drill, level, count)
    staging = output.with_suffix('.tmp')
    staging.write_text(''.join(json.dumps(row) + '\n' for row in rows), encoding='utf-8')
    staging.replace(output)
    return output


def matched_drills(qa, row, candidate, directory):
    """Give each matching category a cheap preflight before claiming the full natural gate."""
    if not installed(row['base']):
        return []
    if not installed(candidate):
        raise ValueError('The candidate removed the production curriculum runtime')
    lane = row['lane']
    grades = {grade['drill']: grade for grade in board(qa / 'dojo', {lane: row['base']})}
    matches = matching(row.get('category') or row['target'])
    ranked = sorted((drill for drill in matches if drill in PRODUCTION_CONTROLS),
                    key=lambda drill: (grades.get(drill, {}).get('rate') is not None,
                                       grades.get(drill, {}).get('rate') or 0, drill))
    primary = row.get('offer_drill') or next(iter(ranked), None)
    if primary is None:
        return []
    if primary not in PRODUCTION_CONTROLS:
        raise ValueError(f'{primary} Dojo transfer needs a shared production control')
    group = DRILLS[primary]['group']
    related = [drill for drill in ranked if drill != primary and DRILLS[drill]['group'] == group]
    selected = [primary, *related[:1]]
    seed = int(sha256(f"{row['issue']}:{candidate}:{lane}".encode()).hexdigest()[:10], 16)
    path = directory / 'dojo-transfer.json'
    if path.is_file():
        cached = read_json(path)
        if cached['base'] != row['base'] or cached['candidate'] != candidate or cached['host'] != lane:
            raise ValueError('The Dojo transfer plan belongs to a different revision or host')
        profiles = cached['drills']
        if not profiles.keys() <= PRODUCTION_CONTROLS.keys():
            raise ValueError('The saved Dojo transfer plan includes a drill-local control')
    else:
        profiles = {drill: grades.get(drill, {}).get('level', 1) for drill in selected}
        if row.get('offer_level'):
            profiles[primary] = row['offer_level']
        write_json(path, {'base': row['base'], 'candidate': candidate, 'host': lane, 'drills': profiles})
    args = []
    for drill, level in profiles.items():
        pair = [batch(qa, sha, lane, drill, level, seed, MINIMUM + 3, directory / 'dojo' / drill / role,
                      priority=True, bridge_source=row['base'])
                for role, sha in (('base', row['base']), ('candidate', candidate))]
        args.extend(['--dojo-evidence', *map(str, pair)])
    return args


def profiles_for(sessions, seed):
    profiles = {}
    for index, (drill, level) in enumerate(sessions):
        key = f'dojo-{drill}-L{level}'
        profile = profiles.setdefault(key, {'drill': drill, 'level': level, 'seeds': []})
        profile['seeds'].append(seed + index)
    return profiles


def biome_group(biome):
    name = biome.removeprefix('minecraft:')
    for group, features in (
        ('dry', ('desert', 'badlands', 'savanna')),
        ('cold', ('ice', 'snow', 'frozen', 'grove')),
        ('wet', ('ocean', 'river', 'swamp', 'beach')),
        ('wooded', ('forest', 'taiga', 'jungle')),
        ('mountain', ('peaks', 'hills', 'slopes', 'windswept')),
    ):
        if any(feature in name for feature in features):
            return group
    return name


def practice_pool(qa, drill, level, lane, revision):
    """Most recent 256 distinct public fixed arenas at this level, one vote per start."""
    recent = {}
    used = set()
    for row in rows_in(qa / 'dojo' / drill / 'results.jsonl', public_root=qa / 'dojo'):
        seed, arena = row.get('session_seed'), row.get('arena')
        if (row.get('drill') != drill or row.get('level') != level or row.get('arm') != 'fixed'
                or row.get('mode') != 'fixed' or row.get('origin') != 'assisted' or row.get('dogVariant')
                or row.get('committed_profile') is not True or row.get('platform') not in ('mac', 'linux')
                or type(row.get('score')) not in (float, int) or not 0 <= row['score'] <= 100
                or type(seed) is not int or type(arena) is not int or success(row) is None
                or not isinstance(row.get('biome'), str) or not row['biome'].startswith('minecraft:')
                or not SHA.fullmatch(str(row.get('source_revision')))
                or not FINGERPRINT.fullmatch(str(row.get('fingerprint')))):
            continue
        if row.get('platform') == lane and row['source_revision'] == revision:
            used.add(seed)
        key = seed, arena
        if key not in recent or str(row.get('at')) > str(recent[key].get('at')):
            recent[key] = row
    rows = sorted(recent.values(), key=lambda r: str(r.get('at')))[-256:]
    groups, worlds = defaultdict(list), defaultdict(list)
    for row in rows:
        group = biome_group(row['biome'])
        groups[group].append(not success(row))
        worlds[row['session_seed']].append((group, not success(row)))
    pool = []
    for seed, starts in sorted(worlds.items()):
        if seed in used:
            continue
        failures = sum(failed for _, failed in starts)
        rates = {g: sum(groups[g]) / len(groups[g]) for g, _ in starts}
        # A world generates multiple arenas. Average their group risks, keeping a positive success floor.
        weight = 1 + 8 * failures / len(starts) + 2 * sum(rates[g] for g, _ in starts) / len(starts)
        pool.append(dict(seed=seed, failures=failures, arenas=len(starts),
                         biome_rates=rates, weight=round(weight, 5)))
    return pool


def practice_profiles(qa, sessions, seed, lane, revision):
    profiles = profiles_for(sessions, seed)
    reserved = set(range(seed, seed + len(sessions)))
    for profile in profiles.values():
        drill, level = profile['drill'], profile['level']
        pool = practice_pool(qa, drill, level, lane, revision)
        if not any(row['failures'] for row in pool):
            continue
        profile['practice_draws'] = []
        for index, fresh in enumerate(profile['seeds']):
            rng = Random(f'failure-weighted-world:{drill}:{level}:{fresh}')
            candidates = [r for r in pool if r['seed'] not in reserved]
            # In each pair keep one fresh start. Single-session waves alternate by seeded coin toss.
            replay = (index % 2 == 1 if len(profile['seeds']) > 1 else rng.randrange(2) == 1)
            if candidates and replay:
                selected = rng.choices(candidates, [r['weight'] for r in candidates])[0]['seed']
                profile['seeds'][index] = selected
                reserved.add(selected)
            profile['practice_draws'].append(dict(axis='failure-weighted-world', draw_seed=fresh,
                selected=profile['seeds'][index], candidates=candidates, replay=fresh != profile['seeds'][index]))
    return profiles


def portfolio_profiles(qa, plan, profiles):
    """One native worker per schedule, sharing only the drill's measurement and admission rules."""
    expanded = {}
    lane, revision = plan['lane'], plan['revision']
    for name, profile in profiles.items():
        path = tuning_path(qa, revision, lane, profile['drill'])
        members = read_json(path).get('members', {}) if path.exists() else {}
        chains = {member: state['chains'][0] for member, state in members.items()}
        total = 1 + sum(chain.get('pairs', 0) for chain in chains.values())
        leaders = sorted(SCHEDULES, key=lambda member: (
            chains.get(member, {}).get('reward', 0)
            + 1.5 * sqrt(log(total) / max(1, chains.get(member, {}).get('pairs', 0)))), reverse=True)
        for index, schedule in enumerate(SCHEDULES):
            # Everyone gets a round. Spend additional attempts on stronger or under-measured schedules.
            tries = (22, 16, 12)[leaders.index(schedule)] if len(chains) == len(SCHEDULES) else 16
            expanded[f'{name}-{schedule}'] = {**profile, 'chain': schedule, 'tries': tries,
                                              'seeds': [profile['seeds'][0] * len(SCHEDULES) + index]}
    # Give every drill its first schedule before sending a second schedule to the same drill.
    return dict(sorted(expanded.items(), key=lambda entry: SCHEDULES.index(entry[1]['chain'])))


def store_portfolio(qa, plan, drill, learned):
    lane, revision = plan['lane'], plan['revision']
    path = tuning_path(qa, revision, lane, drill)
    with filing_lock(path.with_suffix('.lock')):
        previous = read_json(path) if path.exists() else {}
        members = {**previous.get('members', {}), **learned}
        states = list(members.values())
        leader = max(states, key=lambda state: (
            state['level'], (state.get('best') or {}).get('score') or 0,
            (state.get('provisional') or {}).get('score') or 0))
        histories = [entry for state in states for entry in state.get('history', [])]
        write_json(path, {'optimizer': 'portfolio', 'drill': drill, 'members': members,
                          'chains': [state['chains'][0] for state in states], 'level': leader['level'],
                          'best': leader['best'], 'elites': leader.get('elites', {}),
                          'provisional': leader.get('provisional'),
                          'history': histories[-12:], 'round': sum(state['round'] for state in states),
                          'platform': lane, 'source_revision': revision,
                          'updated_at': datetime.now(timezone.utc).isoformat(), 'preview': plan['preview']})


def queue_practice(qa, pins, busy, db, as_of, *, transfer_lanes=()):
    config = read_json(qa / 'dads-beast' / 'pool-config.json')
    for lane, revision in pins.items():
        allocation = mix(config, lane)
        if not installed(revision) or lane in busy and not allocation:
            continue
        recent = {}
        ratings = board(qa / 'dojo', {lane: revision}, practice_history=recent)
        known = {row['drill']: row for row in ratings}
        hour = int(as_of.timestamp() // 3600)
        focus = [item['drill'] for item in recommend(db, as_of, ratings=ratings, pins=(revision,),
                                                    public_runs=qa / 'bench/runs')]
        transfer = lane in transfer_lanes and lane not in busy
        drills = ('walk', 'log') if transfer else FOUNDATIONS
        if transfer:
            focus = list(dict.fromkeys([*drills, *focus]))
        slots = partition(config['bench_slots'][lane], allocation).count('dojo') if allocation else 1
        count = 4
        gains = {} if transfer else {
            name: information_yield([(r['fingerprint'], 'pass' if success(r) else 'fail',
                                      str(r.get('category') or r.get('reason') or 'miss')) for r in rows], None)
            for name, rows in recent.items()
        }
        sessions = wave(DRILLS, known, focus, slots, MINIMUM, count, hour, gains=gains)
        # Alternate the broad practice wave with one full knob comparison per foundation.
        # Older production pins can still run their existing curriculum.
        supports_tuning = (
            subprocess.run(['git', 'grep', '-q', 'reheatFromTransfer', revision, '--', 'tools/playtest-harness/src/dojo.mjs'],
                           cwd=ROOT, check=False).returncode == 0
            and all(known.get(drill, {}).get('baseline_count', 0) >= MINIMUM for drill in drills)
        )
        tuning = allocation and supports_tuning and slots >= len(drills) and (transfer or hour % 2 == 1)
        if tuning:
            sessions = [(drill, known[drill]['level']) for drill in drills]
            count = 44
        if not sessions:
            continue
        if not allocation:
            sessions = sessions[:1]
        directory = qa / 'dojo' / '.queue' / lane / str(hour)
        directory.mkdir(parents=True, exist_ok=True)
        scheduled = directory / 'scheduled.json'
        with filing_lock(directory / 'dispatch.lock'):
            if scheduled.exists():
                continue
            seed = hour * 1_000 + (500 if lane == 'linux' else 0)
            weighted = not tuning and not transfer
            profiles = practice_profiles(qa, sessions, seed, lane, revision) if weighted else profiles_for(sessions, seed)
            write_json(scheduled, {'revision': revision, 'lane': lane, 'count': count,
                                   'profiles': profiles, 'failure_weighted': weighted, 'preview': False,
                                   **({'expected_novelty': gains} if weighted else {}),
                                   'hour': hour, 'seed': seed, 'seats': slots,
                                   'wave_limit': 1 if tuning or not allocation else 4,
                                   **({'tune_pairs': 6, 'parallel': True,
                                      'transfer_rejects': rejected_transfers(db, lane, revision)} if tuning else {})})
            with (directory / 'job.log').open('ab') as log:
                subprocess.Popen([sys.executable, '-B', str(Path(__file__)), 'cohort', str(qa), str(directory)],
                                 cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)


def append_receipts(target, rows):
    target.parent.mkdir(parents=True, exist_ok=True)
    with filing_lock(target.with_suffix('.lock')):
        fields = ('source_revision', 'platform', 'session_seed', 'arena')
        key = lambda row: tuple(row[field] for field in fields)
        existing = {key(row) for row in rows_in(target) if all(field in row for field in fields)}
        with target.open('a', encoding='utf-8') as evidence:
            for row in rows:
                if key(row) not in existing:
                    evidence.write(json.dumps(row) + '\n')
                    existing.add(key(row))


def import_sessions(qa, directory, plan, profiles, result):
    evidence = []
    learned = {}
    for name, profile in profiles.items():
        drill = profile['drill']
        draws = {draw['selected']: draw for draw in profile.get('practice_draws', [])}
        for item in result['segments'][name]['runs']:
            if item['outcome'] == 'pass' and item.get('report'):
                clips_root = qa / 'dojo'
                with filing_lock(clips_root / drill / 'highlights.lock'):
                    import_native_clips(clips_root, drill, Path(item['report']))
                    prune_old_clips(clips_root / drill, datetime.now(timezone.utc).date())
            if plan.get('tune_pairs'):
                report = Path(item['report'])
                rows = list(rows_in(report / 'dojo-results.jsonl'))
                tuning = report / 'dojo-tuning.json'
                entry = {'drill': drill, 'seed': item['seed'], 'report': str(report)}
                member = profile.get('chain')
                if member:
                    entry['chain'] = member
                if item['outcome'] == 'pass' and tuning.is_file():
                    result_path = directory / drill / f"{item['seed']}-tuning.json"
                    result_path.parent.mkdir(parents=True, exist_ok=True)
                    state = read_json(tuning)
                    write_json(result_path, state)
                    if member and [chain['name'] for chain in state.get('chains', [])] == [member]:
                        learned.setdefault(drill, {})[member] = state
                    elif member:
                        evidence.append({**entry, 'error': 'Worker did not run its assigned annealing schedule'})
                        continue
                    elif state.get('optimizer') == 'portfolio' or not plan['preview']:
                        path = tuning_path(qa, plan['revision'], plan['lane'], drill)
                        path.parent.mkdir(parents=True, exist_ok=True)
                        write_json(path, {**state, 'platform': plan['lane'], 'source_revision': plan['revision'],
                                          'updated_at': datetime.now(timezone.utc).isoformat(),
                                          'preview': plan['preview']})
                    entry.update(tries=len(rows), rounds=state['round'], tuning=str(result_path))
                else:
                    entry.update(error=f"Tuning session incomplete ({item['outcome']})", scored=len(rows))
                evidence.append(entry)
                continue
            receipt = {'practice_draw': draws[item['seed']]} if item['seed'] in draws else {}
            try:
                rows = native_rows(result, item, drill, profile['level'], plan['count'])
            except ValueError as failure:
                evidence.append({**receipt, 'drill': drill, 'seed': item['seed'], 'error': str(failure),
                                 'report': item['report']})
                continue
            destination = directory / drill / 'results.jsonl' if plan['preview'] else qa / 'dojo' / drill / 'results.jsonl'
            append_receipts(destination, rows)
            evidence.append({**receipt, 'drill': drill, 'seed': item['seed'], 'tries': len(rows), 'report': item['report']})
    for drill, members in learned.items():
        store_portfolio(qa, plan, drill, members)
    return evidence



def confirmation_candidates(drill, tuning):
    """Use observed improvement to spend confirmation trials on new strategies."""
    from dojo_dispatch import MIN_GAIN, TRANSFER_TARGETS

    if drill not in TRANSFER_TARGETS or drill not in PRODUCTION_CONTROLS:
        return
    minimum = MIN_GAIN / 2
    states = tuning.get('members') or {'single': tuning}
    for state in states.values():
        production = state['production']['params']
        for round in state.get('history', []):
            knobs = round.get('candidateParams')
            gain = round['delta']
            promising = round.get('clearWin') or (
                round.get('accepted') and len(round.get('arenas', ())) >= 4 and gain >= MIN_GAIN)
            if knobs and knobs != production and promising and gain >= minimum:
                yield round['level'], knobs, gain
        approach_elites = (elite for profiles in state.get('approachElites', {}).values()
                           for elite in profiles.values())
        for elite in (*state.get('elites', {}).values(), *approach_elites):
            level, knobs = elite['level'], elite['params']
            if knobs == production or elite.get('score') is None or elite.get('samples', 0) < MINIMUM:
                continue
            baseline = next((record for record in state.get('stats', {}).values()
                             if record['level'] == level and record['params'] == production
                             and record['n'] >= 3), None)
            if baseline is not None:
                gain = elite['score'] - baseline['sum'] / baseline['n']
                if gain >= minimum:
                    yield level, knobs, gain


def confirm_elite(qa, plan, evidence):
    """Confirm the strongest new drill improvement on fresh paired arenas."""
    lane, revision = plan['lane'], plan['revision']
    attempted = qa / 'dojo' / '.confirmations' / lane / revision
    offers = []
    for drill in sorted({item['drill'] for item in evidence if item.get('tries')}):
        tuning = read_json(tuning_path(qa, revision, lane, drill))
        for level, knobs, gain in confirmation_candidates(drill, tuning):
            encoded = json.dumps([drill, level, knobs], sort_keys=True, separators=(',', ':'))
            identity = sha256(encoded.encode()).hexdigest()
            if not (attempted / f'{identity}.json').is_file():
                offers.append((gain, identity, drill, level, knobs))
    if not offers:
        return None
    _, identity, drill, level, knobs = max(offers, key=lambda offer: (offer[0], offer[1]))
    seed = int(identity[:12], 16)
    name = f'dojo-{drill}-confirm'
    profile = {'drill': drill, 'level': level, 'champion': knobs, 'watch': False, 'variety': True, 'seeds': [seed]}
    # Linux's smaller heap exhausted after 40 arena tries. That still supplies 20 matched pairs.
    tries = 40 if lane == 'linux' else 48
    result = run_sessions(qa, revision, lane, {name: profile}, tries)
    run, = result['segments'][name]['runs']
    if run['outcome'] != 'pass':
        return None
    native = Path(run['report']) / 'dojo-tuning.json'
    summary, = read_json(native)['confirmations']
    if (summary['drill'], summary['level']) != (drill, level):
        raise ValueError('Dojo confirmation returned a different arena level')
    if not uses_production_control(drill, summary.get('production_control'), summary.get('production')):
        raise ValueError('Dojo confirmation did not run the shared production control')
    attempted.mkdir(parents=True, exist_ok=True)
    receipt = {'id': identity, 'base': revision, 'lane': lane, 'seed': seed,
               'summary': summary, 'report': str(native.parent), 'sha256': file_sha256(native)}
    write_json(attempted / f'{identity}.json', receipt)
    return identity


def following_wave(qa, lane, revision, plan, index):
    from kb import KNOWLEDGE_DATABASE

    ratings = board(qa / 'dojo', {lane: revision})
    db_uri = (qa / KNOWLEDGE_DATABASE).resolve().as_uri() + '?mode=ro'
    with closing(sqlite3.connect(db_uri, uri=True)) as db:
        focus = [item['drill'] for item in recommend(db, datetime.now(timezone.utc),
                                                    ratings=ratings, pins=(revision,), public_runs=qa / 'bench/runs')]
    known = {row['drill']: row for row in ratings}
    sessions = wave(DRILLS, known, focus, plan['seats'], MINIMUM, plan['count'], plan['hour'])
    seed = plan['seed'] + 40 * index
    if plan.get('failure_weighted') and not plan.get('preview') and not plan.get('tune_pairs'):
        return practice_profiles(qa, sessions, seed, lane, revision)
    return profiles_for(sessions, seed)


def cohort(qa, directory):
    from bench import production_pin

    plan = read_json(directory / 'scheduled.json')
    lane = plan['lane']
    revision = plan['revision']
    preview = plan['preview']
    lock = directory / 'cohort.lock' if preview else qa / 'dojo' / '.queue' / lane / 'lane.lock'
    with filing_lock(lock, blocking=True):
        done = directory / 'imported.json'
        if done.exists() or not preview and production_pin(qa, lane) != revision:
            return
        profiles = plan['profiles']
        if plan.get('parallel'):
            profiles = portfolio_profiles(qa, plan, profiles)
        history = []
        for index in range(plan.get('wave_limit', 1)):
            if not profiles:
                break
            checkpoint = directory / f'wave-{index}.json'
            if checkpoint.exists():
                evidence = read_json(checkpoint)
            else:
                def publish_member(name, item):
                    try:
                        report = {'segments': {name: {'runs': [item]}}}
                        import_sessions(qa, directory, plan, {name: profiles[name]}, report)
                    except (OSError, ValueError) as error:
                        print(f'Dojo dashboard will retry {name} after the cohort: {error}', file=sys.stderr)

                result = run_sessions(qa, revision, lane, profiles, plan['count'], tune_pairs=plan.get('tune_pairs'),
                                      resume_tuning=plan.get('resume_tuning', not preview), transfer_rejects=plan.get('transfer_rejects'),
                                      on_native_receipt=publish_member if plan.get('parallel') else None,
                                      sample_fps=plan.get('sample_fps', False), watch_frames=plan.get('watch_frames', False))
                evidence = import_sessions(qa, directory, plan, profiles, result)
                write_json(checkpoint, evidence)
            history.extend(evidence)
            if (index + 1 >= plan.get('wave_limit', 1)
                    or not any(item.get('tries') for item in evidence)
                    or int(datetime.now(timezone.utc).timestamp() // 3600) != plan['hour']
                    or production_pin(qa, lane) != revision):
                break
            draw = directory / f'wave-{index + 1}-profiles.json'
            if draw.is_file():
                profiles = read_json(draw)
            else:
                profiles = following_wave(qa, lane, revision, plan, index + 1)
                write_json(draw, profiles)
        confirmation = None
        if plan.get('tune_pairs') and not preview and production_pin(qa, lane) == revision:
            try:
                confirmation = confirm_elite(qa, plan, history)
            except (OSError, ValueError, KeyError) as error:
                print(f'Dojo elite confirmation is pending: {error}', file=sys.stderr)
        write_json(done, {'revision': revision, 'lane': lane, 'preview': preview, 'sessions': history,
                          **({'confirmation': confirmation} if confirmation else {})})
    if confirmation:
        from bet_factory import start_workers
        from converge import settings

        config = settings(qa)
        if config['autonomous_selection'] or config['dojo_selection']:
            start_workers(qa, ROOT, dojo_only=not config['autonomous_selection'])


def practice(qa, directory, lane, revision, drill, level, seed):
    # Finish schedules written by the previous runner during a coordinator rollout.
    write_json(directory / 'scheduled.json', {'lane': lane, 'revision': revision, 'count': 8,
                                               'profiles': profiles_for([(drill, level)], seed), 'preview': False})
    cohort(qa, directory)


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    if len(sys.argv) > 1 and sys.argv[1] == 'cohort':
        parser.add_argument('qa', type=Path)
        parser.add_argument('directory', type=Path)
        args = parser.parse_args(sys.argv[2:])
        cohort(**vars(args))
    else:
        parser.add_argument('qa', type=Path)
        parser.add_argument('directory', type=Path)
        parser.add_argument('lane', choices=('mac', 'linux'))
        parser.add_argument('revision')
        parser.add_argument('drill', choices=tuple(DRILLS))
        parser.add_argument('level', type=int)
        parser.add_argument('seed', type=int)
        args = parser.parse_args()
        practice(**vars(args))
