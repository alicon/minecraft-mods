"""Measure exploration and request the next autonomous convergence review."""

from collections import Counter
from datetime import datetime, timezone
from itertools import groupby
import json

import bet_queue
from fixtures import read_json
from information_value import information
from java_information import JAVA_LANES


SCHEMA = """
CREATE TABLE IF NOT EXISTS improvement_cycle (
    hour INTEGER PRIMARY KEY,
    snapshot TEXT NOT NULL
);
"""
FLOOR = 2
CAP = 3
STEP = 0.1
MINIMUM = 0.25


def sample_metrics(db, start, end):
    """Measure consumed slot-hours using only scores known when each trial started."""
    rows = db.execute("""WITH active AS (
        SELECT DISTINCT fingerprint FROM qa_sample
        WHERE started < ? AND (finished IS NULL OR julianday(finished) > julianday(?, 'unixepoch'))
          AND lane IN (?, ?)
    )
    SELECT q.fingerprint, q.started, q.finished, q.outcome, q.inputs, w.identity
    FROM qa_sample q JOIN active USING(fingerprint) LEFT JOIN qa_sample_world w USING (run_id)
    WHERE q.started < ?
    ORDER BY q.fingerprint, julianday(q.finished), q.run_id""",
                      (end, start, JAVA_LANES['mac'], JAVA_LANES['linux'], end))
    total = uncertain = unknown = 0.0
    worlds, seeds, biomes, rungs, scenarios = set(), set(), set(), set(), set()
    for _, group in groupby(rows, lambda row: row[0]):
        samples = list(group)
        outcomes = iter((datetime.fromisoformat(finished).timestamp(), outcome)
                        for _, _, finished, outcome, _, _ in samples if finished and outcome in ('pass', 'fail'))
        observed = []
        following = next(outcomes, None)
        for _, started, finished, _, inputs, world in sorted(samples, key=lambda row: row[1]):
            if finished is None and started < start:
                continue
            if finished and datetime.fromisoformat(finished).timestamp() <= start:
                continue
            identity = json.loads(inputs)
            scenarios.add(identity['scenario'])
            if world and world.startswith('{'):
                profile = json.loads(world)
                worlds.add(profile['identity'])
                seeds.add(profile['seed'])
                if biome := profile.get('spawn_biome') or profile.get('screened_biome'):
                    biomes.add(biome)
                if profile['rung'] is not None:
                    rungs.add(profile['rung'])
            else:
                worlds.add(world or (identity['scenario'], identity['fixture']))
            if finished is None:
                continue  # An abandoned reservation has no measured slot duration.
            stop = min(end, datetime.fromisoformat(finished).timestamp())
            seconds = stop - max(start, started)
            if seconds <= 0:
                continue
            while following is not None and following[0] <= started:
                observed.append(following[1])
                following = next(outcomes, None)
            entropy = information(observed)['entropy']
            total += seconds
            uncertain += seconds if entropy else 0
            unknown += seconds if entropy is None else 0
    return {'slot_hours': total / 3600, 'uncertain_slot_hours': uncertain / 3600,
            'unknown_slot_hours': unknown / 3600, 'uncertain_share': uncertain / total if total else 0,
            'worlds_sampled': len(worlds), 'seeds_sampled': len(seeds),
            'biomes_sampled': len(biomes), 'rungs_sampled': len(rungs), 'scenarios_sampled': len(scenarios)}


def reconcile_gates(qa_home, db, record):
    """Import final receipts from gates launched before the queue integration."""
    for row in bet_queue.inventory(db):
        if row['state'] != 'gating':
            continue
        path = qa_home / 'bench/gates' / f'{row["candidate"]}.json'
        if not path.is_file():
            continue
        bundle = read_json(path)
        receipt = bundle.get('hosts', {}).get(row['lane'], {})
        if (receipt.get('version') == 1 and 'measured_scope' in receipt
                and receipt.get('verdict') in ('PASS', 'REJECT')
                and (receipt.get('candidate'), receipt.get('base'), receipt.get('host'))
                == (row['candidate'], row['base'], row['lane'])):
            record(db, path, receipt)


def cycle(db, as_of, *, dry_run=False, qa_home=None):
    hour = int(as_of.timestamp() // 3600)
    latest = db.execute('SELECT hour, snapshot FROM improvement_cycle ORDER BY hour DESC LIMIT 1').fetchone()
    if latest and latest[0] == hour:
        return json.loads(latest[1])
    previous = json.loads(latest[1]) if latest else {}
    end = as_of.timestamp()
    start = previous.get('measured_at', end - 3600)
    bets = bet_queue.inventory(db)
    active = [row for row in bets if row['state'] in bet_queue.PENDING]
    on_bench = [row for row in active if row['state'] in ('building', 'gating')]
    promotions = sum(row['state'] == 'promoted' and datetime.fromisoformat(row['updated_at']).timestamp() > start
                     for row in bets)
    gates = sum(row['generation'] is not None and row['state'] in ('passed', 'retired', 'blocked')
                and datetime.fromisoformat(row['updated_at']).timestamp() > start for row in bets)
    temperature = previous.get('temperature', MINIMUM)
    temperature = max(MINIMUM, temperature - STEP * promotions) if promotions else min(1.0, temperature + STEP)
    samples = sample_metrics(db, end - 24 * 3600, end)
    mechanisms = len({bet_queue.normalized(row['mechanism']) for row in on_bench})
    diversity = min(1, mechanisms / CAP)
    hourly = sample_metrics(db, end - 3600, end)
    world_diversity = (min(1, hourly['biomes_sampled'] / 5) + min(1, hourly['scenarios_sampled'] / 5)) / 2
    entropy = (samples['uncertain_share'] + diversity + world_diversity) / 3
    empty = previous.get('empty_cycles', 0) + 1 if promotions == 0 else 0
    stalled_since = previous.get('stalled_since', hour) if empty > 1 else hour
    snapshot = {**samples, 'hour': hour, 'measured_at': end, 'temperature': round(temperature, 3), 'entropy': round(entropy, 3),
                'active_mechanisms': mechanisms, 'world_diversity': world_diversity,
                'world_biomes_per_hour': hourly['biomes_sampled'], 'world_scenarios_per_hour': hourly['scenarios_sampled'],
                'states': dict(Counter(row['state'] for row in bets)), 'in_flight': len(active),
                'gates_completed': gates, 'promotions': promotions, 'empty_cycles': empty, 'stalled_since': stalled_since}
    if qa_home is not None:
        from dojo_jobs import board, recommend
        from pool_supervisor import recorded_java_pin

        pins = {}
        try:
            config = read_json(qa_home / 'dads-beast/pool-config.json')
        except (OSError, ValueError):
            config = {}
        for lane in ('mac', 'linux'):
            try:
                pin = recorded_java_pin(qa_home, config, lane)
                if pin:
                    pins[lane] = pin
            except (OSError, ValueError, TypeError):
                continue
        snapshot['dojo_belts'] = board(qa_home / 'dojo', pins)
        from postmortem_metrics import collect_mac_campaigns, recent_kinds
        if not dry_run:
            collect_mac_campaigns(db, qa_home, end - 7200)
        snapshot['postmortem_kinds'] = dict(recent_kinds(db, datetime.fromtimestamp(start, timezone.utc).isoformat(),
                                                       as_of.isoformat(), tuple(pins.values())))
        snapshot['dojo_focus'] = recommend(db, as_of, ratings=snapshot['dojo_belts'], pins=tuple(pins.values()))
    if not dry_run:
        db.execute('INSERT INTO improvement_cycle VALUES (?, ?)', (hour, json.dumps(snapshot, sort_keys=True)))
    return snapshot


def review_triggers(snapshot):
    triggers = []
    hour, count = snapshot['hour'], snapshot['in_flight']
    if count < FLOOR:
        active_issues = ','.join(map(str, snapshot.get('active_issues', ())))
        key = f'candidate-floor:{hour}:{active_issues}'
        triggers.append({'key': key, 'kind': 'candidate-floor',
                         'minimum': FLOOR, 'in_flight': count})
    if snapshot['entropy'] < snapshot['temperature'] or snapshot['empty_cycles'] >= 2:
        triggers.append({'key': f'exploration-thermostat:{hour}', 'kind': 'exploration-thermostat',
                         'structural': True, 'temperature': snapshot['temperature'],
                         'entropy': snapshot['entropy'], 'empty_cycles': snapshot['empty_cycles'],
                         **({'dojo_focus': snapshot['dojo_focus']} if snapshot.get('dojo_focus') else {}),
                         **({'postmortem_kinds': snapshot['postmortem_kinds']} if snapshot.get('postmortem_kinds') else {})})
    return triggers



def heat_requests_variety(db, at):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='improvement_cycle'").fetchone():
        return False
    row = db.execute('SELECT snapshot FROM improvement_cycle ORDER BY hour DESC LIMIT 1').fetchone()
    if row is None:
        return False
    latest = json.loads(row[0])
    return at - latest['measured_at'] < 7200 and latest['entropy'] < latest['temperature']
