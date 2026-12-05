"""Curriculum levels and recommendations built from scored native Dojo receipts."""
from collections import Counter, defaultdict
from datetime import timedelta
import json
from pathlib import Path
import re

CONFIG = json.loads((Path(__file__).resolve().parents[1] / 'playtest-harness/src/dojo-curriculum.json').read_text())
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


def board(root, pins=None):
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
    from postmortem_metrics import recent_kinds
    watched = recent_kinds(db, since, as_of.isoformat(), pins)
    targets = {'idle': ('walk', 'shelter'), 'cycle': ('walk', 'log', 'survive'),
               'hollow-arrival': ('log', 'pet-terrain', 'regroup')}
    for category, count in [*sources, *((f'postmortem: {kind}', n) for kind, n in watched.items())]:
        drills = targets.get(category.removeprefix('postmortem: ')) if category.startswith('postmortem: ') else matching(category)
        if not drills:
            continue
        for drill in drills:
            known = items.get(drill, {})
            weakness = 1 - (known['rate'] if known.get('rate') is not None and known.get('n', 0) >= MINIMUM else 0)
            points[drill] += count * max(weakness, 0.1) / len(drills)
            contributors[drill][category] = count
    ranking = sorted(points, key=lambda drill: (-points[drill], drill))
    return [{'drill': key, 'level': items.get(key, {}).get('level', 1),
             'pressure': round(points[key], 2),
             'failure_kinds': [kind for kind, _ in sorted(contributors[key].items(), key=lambda item: (-item[1], item[0]))[:3]]}
            for key in ranking[:limit]]
