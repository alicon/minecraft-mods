"""Curriculum levels and recommendations built from scored native Dojo receipts."""
from collections import Counter, defaultdict
from datetime import timedelta
import json
from pathlib import Path
import re

CURRICULUM = Path(__file__).with_name('dojo-curriculum.json')
if not CURRICULUM.is_file():
    CURRICULUM = Path(__file__).resolve().parents[1] / 'playtest-harness/src/dojo-curriculum.json'
CONFIG = json.loads(CURRICULUM.read_text())
DRILLS = CONFIG['drills']
BELTS = CONFIG['belts']
MINIMUM = CONFIG['mastery']['minimum']
MASTERED = CONFIG['mastery']['rate']
SHA = re.compile(r'[a-f0-9]{40}')
FINGERPRINT = re.compile(r'[a-f0-9]{16}')


def success(row):
    for key in ('completed', 'reached', 'collected', 'survived'):
        if type(row.get(key)) is bool:
            return row[key]
    return None


def rows_in(path):
    if not path.is_file():
        return
    with path.open(encoding='utf-8') as source:
        for line in source:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if isinstance(row, dict):
                yield row


def board(root, pins=None, *, practice_history=None):
    """Set production levels from distinct, ordered production receipts at each level."""
    groups = defaultdict(list)
    for file in sorted(Path(root).glob('*/results.jsonl')):
        for row in rows_in(file):
            drill = row.get('drill')
            platform = row.get('platform')
            revision = row.get('source_revision')
            if (drill != file.parent.name or drill not in DRILLS or row.get('arm') != 'fixed'
                    or row.get('origin') != 'assisted' or row.get('dogVariant') or not row.get('committed_profile')
                    or not isinstance(platform, str) or not SHA.fullmatch(str(revision))
                    or pins is not None and pins.get(platform) != revision
                    or success(row) is None or type(row.get('level')) is not int
                    or type(row.get('score')) not in (float, int) or not 0 <= row['score'] <= 100
                    or not FINGERPRINT.fullmatch(str(row.get('fingerprint')))):
                continue
            groups[drill, platform, revision].append(row)
    result = []
    for (drill, platform, revision), rows in groups.items():
        cap = DRILLS[drill]['max_level']
        by_level = defaultdict(dict)
        for row in sorted(rows, key=lambda row: str(row.get('at', ''))):
            by_level[row['level']].setdefault(row['fingerprint'], row)
        level, earned, mastered_score = 1, 0, None
        while level <= cap:
            courses = list(by_level[level].values())
            qualifying = next((courses[end - MINIMUM:end] for end in range(MINIMUM, len(courses) + 1)
                               if sum(success(row) for row in courses[end - MINIMUM:end]) / MINIMUM >= MASTERED), None)
            if qualifying is None:
                break
            mastered_score = sum(row['score'] for row in qualifying) / MINIMUM
            earned = level
            level += 1
        level = min(level, cap)
        cohort = list(by_level[level].values())[-MINIMUM:]
        if practice_history is not None:
            practice_history[drill] = [r for r in cohort if not r.get('private') and not r.get('sealed')
                                       and 'held-out' not in str(r.get('report', ''))]
        n = len(cohort)
        score = sum(row['score'] for row in cohort) / n if n else None
        rate = sum(success(row) for row in cohort) / n if n else None
        grade_score = max(score if n >= MINIMUM else 0, mastered_score or 0)
        grade = next(name for name, floor in reversed(BELTS) if grade_score >= floor)
        result.append({'drill': drill, 'platform': platform, 'revision': revision, 'level': level, 'mastered': earned,
                       'belt': grade, 'n': n, 'rate': rate, 'score': score, 'course_count': len(rows),
                       'last_at': max(str(row.get('at', '')) for row in rows),
                       'baseline_count': len(by_level[1])})
    return result


def matching(failure):
    name = str(failure).casefold()
    return [key for key, drill in DRILLS.items() if any(tag in name for tag in drill['failure'])]


def recommend(db, as_of, *, ratings=(), pins=(), limit=6):
    """Rank gaps by terminal Survival failures. Each failure contributes one vote in total."""
    since = (as_of - timedelta(days=7)).isoformat()
    revisions = (*tuple(pins)[:2], None, None)[:2]
    sources = db.execute("""SELECT category, count(DISTINCT id) FROM run
        WHERE source IN ('bench','bench-linux') AND segment GLOB 'S[0-8]-*' AND outcome IN ('fail-bot','fail-mushroom','timeout')
          AND category IS NOT NULL AND julianday(finished_at) BETWEEN julianday(?) AND julianday(?)
          AND (? OR revision IN (?,?))
        GROUP BY category""", (since, as_of.isoformat(), not pins, *revisions))
    points = Counter()
    contributors = defaultdict(dict)
    items = {row['drill']: row for row in ratings}
    for category, count in sources:
        drills = matching(category)
        for drill in drills:
            known = items.get(drill, {})
            weakness = 1 - (known['rate'] if known.get('rate') is not None and known.get('n', 0) >= MINIMUM else 0)
            points[drill] += count * max(weakness, 0.1) / len(drills)
            contributors[drill][category] = count
    rates = defaultdict(dict)
    repeats = defaultdict(set)
    chunks = defaultdict(list)
    for name, rate in prediction_rates(db, since, as_of.isoformat(), pins, revisions, repeats).items():
        drill = SKILL_DRILLS[name]
        rates[drill][name] = rate
    for drill, observed in rates.items():
        # At most one additional vote per drill, even for repeated failures.
        if max(observed.values()):
            points[drill] += max(observed.values())
    for (revision, stage, situation, objective, sequence), starts in sorted(repeats.items()):
        if len(starts) < 2:
            continue
        drill = PRACTICE[sequence]
        if not chunks[drill]:
            points[drill] += 0.5
        chunks[drill].append(dict(revision=revision, stage=stage, situation=situation, objective=objective,
                                  sequence=list(sequence), starts=len(starts)))
    ranking = sorted(points, key=lambda drill: (-points[drill], drill))
    return [{'drill': key, 'level': items.get(key, {}).get('level', 1),
             'pressure': round(points[key], 2),
             **({'skill_chunks': chunks[key][:3]} if chunks[key] else {}),
             **({'skill_error_rates': rates[key]} if rates[key] else {}),
             'failure_kinds': [kind for kind, _ in sorted(contributors[key].items(), key=lambda item: (-item[1], item[0]))[:3]]}
            for key in ranking[:limit]]


SKILL_DRILLS = {
    'can_reach': 'reach-log', 'throw': 'skeleton', 'go_to': 'walk', 'eat': 'eat',
    'shoot_at': 'skeleton', 'strike': 'zombie', 'flee_to_cover': 'retreat', 'pillar_up': 'climb',
    'bridge_across': 'gap', 'mine_block': 'tunnel', 'mine_vein': 'vein', 'place_water': 'clutch',
    'waterfall': 'clutch', 'escape_water': 'swim',
}


# Only exercises with a matching sequence. A practice vote never authorizes registry changes.
PRACTICE = {
    ('mine_block', 'go_to'): 'tunnel', ('go_to', 'mine_block'): 'log',
    ('go_to', 'go_to'): 'walk', ('go_to', 'strike'): 'zombie',
    ('go_to', 'mine_vein'): 'vein', ('pillar_up', 'go_to'): 'climb',
}


def prediction_rates(db, since, until, pins, revisions, repeats):
    """Read bounded summaries, keeping skill learning separate from terminal failure votes."""
    if not any(column[1] == 'report' for column in db.execute('PRAGMA table_info(run)')):
        return {}
    trials = """SELECT report, revision, segment, finished_at FROM run
        WHERE source IN ('bench','bench-linux') AND outcome IN ('pass','fail-bot','fail-mushroom','timeout')"""
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='run_postmortem'").fetchone():
        trials += ' UNION ALL SELECT report, revision, segment, finished_at FROM run_postmortem'
    paths = db.execute(f"""SELECT report, segment, revision FROM ({trials})
        WHERE segment GLOB 'S[0-8]-*' AND report IS NOT NULL
          AND julianday(finished_at) BETWEEN julianday(?) AND julianday(?) AND (? OR revision IN (?,?))
        GROUP BY report ORDER BY max(finished_at) DESC LIMIT 64""", (since, until, not pins, *revisions))
    misses, attempts = Counter(), Counter()
    for path, stage, revision in paths:
        try:
            summary = json.loads((Path(path) / 'postmortem.json').read_text())
        except (OSError, ValueError, TypeError):
            continue
        if not isinstance(summary, dict):
            continue
        seed = next((m[1] for part in Path(path).parts if (m := re.fullmatch(r'seed-(-?[0-9]+)(?:-.*)?', part))), None)
        if seed and isinstance(revision, str) and revision and isinstance(summary.get('skill_chunks'), list):
            for entry in summary['skill_chunks']:
                if not isinstance(entry, dict) or entry.get('situation') not in ('watcher', 'skills'):
                    continue
                seq = entry.get('sequence')
                if (isinstance(seq, list) and all(isinstance(name, str) for name in seq) and tuple(seq) in PRACTICE
                        and isinstance(entry.get('objective'), str) and type(entry.get('gain')) in (int, float)
                        and entry['gain'] > 0):
                    repeats[revision, stage, entry['situation'], entry['objective'], tuple(seq)].add(seed)
        values = summary.get('skill_predictions')
        if not isinstance(values, dict):
            continue
        for name, pair in values.items():
            if (name in SKILL_DRILLS and isinstance(pair, list) and len(pair) == 2
                    and all(type(v) is int for v in pair) and 0 <= pair[0] <= pair[1] and pair[1]):
                misses[name] += pair[0]
                attempts[name] += pair[1]
    return {name: round(misses[name] / n, 4) for name, n in attempts.items()}
