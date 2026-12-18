"""Public native trial judgments shared by the tight-loop writer and incident reader."""
import hashlib
import json
import re
from pathlib import Path

WINDOW = 24 * 3600
MARKERS = ('.mushroom-private-benchmark', '.mushroom-text-only')
SLUG = r'[a-z][a-z0-9]*(?:-[a-z0-9]+)*'
FRAME = r'95-deep-[0-9]+\.png'
TEXT = {'type': 'string', 'minLength': 1, 'maxLength': 500}
FIELDS = {
    'class': {'type': 'string', 'pattern': '^' + SLUG + '$', 'maxLength': 64},
    'evidence_frames': {'type': 'array', 'minItems': 1, 'maxItems': 12,
                        'items': {'type': 'string', 'pattern': '^' + FRAME + '$'}},
    'player_would': TEXT, 'rule': TEXT,
    'confidence': {'type': 'number', 'minimum': 0, 'maximum': 1},
}
SCHEMA = {'type': 'object', 'additionalProperties': False, 'properties': FIELDS, 'required': list(FIELDS)}
ANSWER_SCHEMA = {'type': 'object', 'additionalProperties': False, 'required': ['disposition', 'visual_review'],
                 'properties': {'disposition': {'type': 'string'},
                                'visual_review': {'anyOf': [SCHEMA, {'type': 'null'}]}}}


def public_trial(runs, trial):
    if runs.is_symlink() or not trial.is_relative_to(runs):
        return False
    relative = trial.relative_to(runs)
    if trial.resolve() != runs.resolve() / relative:
        return False
    parts = relative.parts
    collected = len(parts) == 6 and parts[3].endswith('-standing-linux') and parts[4] == 'reports'
    if 'held-out' in parts or (len(parts) != 5 and not collected):
        return False
    if not re.fullmatch(r'expedition-survival\.[a-zA-Z0-9_-]+', trial.name):
        return False
    return not any((directory / flag).exists() for directory in (trial, *list(trial.parents)[:len(parts)])
                   for flag in MARKERS)


def validate(review, trial, *, native_frames=None):
    if not isinstance(review, dict) or review.keys() != FIELDS.keys():
        raise ValueError('Unexpected visual review fields')
    for name in ('player_would', 'rule'):
        value = review[name]
        if not isinstance(value, str) or not value.strip() or len(value) > 500 or len(value.splitlines()) != 1:
            raise ValueError('Expected a single line for ' + name)
    return validate_evidence(review, trial, native_frames=native_frames)


def validate_evidence(review, trial, *, native_frames=None):
    """Check frame citations shared by coaching reviews and independent film notes."""
    slug = review['class']
    if not isinstance(slug, str) or len(slug) > 64 or not re.fullmatch(SLUG, slug):
        raise ValueError('Invalid behavior class')
    confidence = review['confidence']
    if type(confidence) not in (int, float) or not 0 <= confidence <= 1:
        raise ValueError('Invalid confidence')
    frames = review['evidence_frames']
    if not isinstance(frames, list) or not 1 <= len(frames) <= 12:
        raise ValueError('Expected one to twelve evidence frames')
    for frame in frames:
        if native_frames is None:
            directory = trial / 'progress-screenshots'
            valid = isinstance(frame, str) and re.fullmatch(FRAME, frame)
        else:
            directory = trial
            valid = (isinstance(frame, str) and frame in native_frames and Path(frame).name == frame
                     and Path(frame).suffix.lower() in {'.jpg', '.jpeg', '.png'})
        if not valid:
            raise ValueError('Invalid frame name')
        path = directory / frame
        if (directory.is_symlink() or path.resolve() != directory.resolve() / frame
                or not path.is_file() or frames.count(frame) != 1):
            raise ValueError('Missing, linked or duplicated frame')
    return review


def visual_review_events(home, now):
    # The existing dispatch claims are an index, including reviews completed out of order.
    for claim in (home / 'tight-loop/claims').glob('*.json'):
        try:
            trial = Path(json.loads(claim.read_text())['trial'])
            if not public_trial(home / 'bench/runs', trial):
                continue
            path = trial / 'visual-review.json'
            if not path.is_file() or path.is_symlink():
                continue
            at = (trial / 'status').stat().st_mtime
            if not now - WINDOW <= at <= now:
                continue
            review = validate(json.loads(path.read_text()), trial)
        except (KeyError, ValueError, TypeError, OSError, RuntimeError):
            continue
        host = 'Linux' if trial.parent.name == 'reports' else 'Mac'
        yield dict(review, key='visual|' + trial.name, platform=f'{host} · Java', run=trial.name,
                   at=at, scenario=review['class'], status='failed', scope='visual', kind='Visual behavior',
                   transition=review['class'], reason=review['player_would'], report=str(path.relative_to(home)))


def recent_classes(home):
    """Keep independent reviews of the same behavior groupable under a stable class."""
    try:
        agenda = json.loads((home / 'meta-supervisor/incidents.json').read_text())
        items = [*agenda.get('candidates', {}).values(), *agenda.get('incidents', {}).values()]
        classes = {item['scenario'] for item in items if item.get('scope') == 'visual'
                   and re.fullmatch(SLUG, item['scenario'])}
    except (KeyError, TypeError, OSError, ValueError):
        return []
    return sorted(classes)[:64]


SHA = r'[0-9a-f]{40}'
REVIEW_PROTOCOL = 2
TARGET_FIELDS = {
    'class': FIELDS['class'],
    'outcome': {'enum': ['present', 'absent', 'unclear']},
    'evidence_frames': {**FIELDS['evidence_frames'], 'minItems': 0},
}
MEASUREMENT_SCHEMA = {
    'type': 'object', 'additionalProperties': False, 'required': ['disposition', 'measurement'],
    'properties': {'disposition': {'type': 'string'}, 'measurement': {
        'type': 'object', 'additionalProperties': False, 'required': list(TARGET_FIELDS),
        'properties': TARGET_FIELDS,
    }},
}


def opportunity(runs, trial):
    """Bind a native opportunity to exact clean source, stage, and launch conditions."""
    try:
        if not public_trial(runs, trial):
            return None
        revision, rung, seed = trial.relative_to(runs).parts[:3]
        if not re.fullmatch(SHA, revision) or not re.fullmatch(r'(?:S[0-9]+-)?' + SLUG, rung):
            return None
        seed_key = re.fullmatch(r'seed-(?P<seed>-?[0-9]+)(?:-(?P<archive>[0-9a-f]+))?', seed)
        if not seed_key:
            return None
        for filename in ('source-build.txt', 'status', 'campaign-launch', 'playtest.log', 'start'):
            if (trial / filename).is_symlink():
                return None
        build = (trial / 'source-build.txt').read_text().splitlines()
        if not build or build[0] != f'Revision {revision}' or any('dirty' in line.lower() for line in build):
            return None
        status = trial / 'status'
        if status.read_text().strip() not in {'finished', 'passed', 'failed'}:
            return None
        launch = dict(line.split('=', 1) for line in (trial / 'campaign-launch').read_text().splitlines() if '=' in line)
        context = {key: launch.get(key, '') for key in ('mode', 'stage', 'walk_driver', 'drill')}
        with (trial / 'playtest.log').open(errors='replace') as log:
            started = re.search(r'Started the Survival controller\. Stage ([\w-]+), policy ([\w-]+)\.',
                                log.read(16_384))
        # Fresh natural trials use the plain seed name. Restores require the archive suffix.
        if (context['mode'] not in {'fresh', 'restore'}
                or (context['mode'] == 'restore' and not seed_key['archive']) or not context['walk_driver']
                or not started or started[1] != context['stage']):
            return None
        context['policy'] = started[2]
        return {'trial': str(trial), 'revision': revision, 'rung': rung, 'seed': seed_key['seed'], 'context': context,
                'started': (trial / 'start').stat().st_mtime, 'at': status.stat().st_mtime}
    except (OSError, ValueError, RuntimeError):
        return None


def measurement_claim(request, trial):
    identity = f'{request["id"]}|{trial}'
    if request.get('protocol'):
        identity += f'|{request["protocol"]}'
    return hashlib.sha256(identity.encode()).hexdigest()[:24]


def measurement_reference(runs, trial, slug):
    if not public_trial(runs, trial):
        return '', ()
    path = trial / 'visual-review.json'
    if path.is_symlink():
        return '', ()
    try:
        review = validate(json.loads(path.read_text()), trial)
    except (OSError, ValueError):
        return '', ()
    if review['class'] != slug:
        return '', ()
    frames = tuple(trial / 'progress-screenshots' / frame for frame in review['evidence_frames'][:2])
    return review['player_would'], frames


def validate_measurement(review, trial, slug):
    if (not isinstance(review, dict) or review.keys() != TARGET_FIELDS.keys() or review.get('class') != slug
            or review.get('outcome') not in ('present', 'absent', 'unclear')):
        raise ValueError('Invalid targeted judgment')
    if review['outcome'] == 'unclear' and review['evidence_frames'] == []:
        return review
    validate({'class': slug, 'evidence_frames': review['evidence_frames'], 'rule': 'targeted review',
              'player_would': 'targeted review', 'confidence': 1}, trial)
    for frame in review['evidence_frames']:
        try:
            with (trial / 'progress-screenshots' / frame).open('rb') as source:
                if source.read(8) != b'\x89PNG\r\n\x1a\n':
                    raise ValueError('Expected a native PNG')
        except OSError as error:
            raise ValueError('Native frame is unavailable') from error
    return review


def pair_path(runs, trial):
    return runs.parent / 'review-pairs' / (hashlib.sha256(str(trial).encode()).hexdigest() + '.json')


def index_winners(runs, arms, names):
    """Index only matched public arms after comparison. Never read held-out attempts."""
    from fixtures import write_json

    def identity(run):
        return tuple(run.get(k) for k in ('host', 'fixture', 'seed', 'origin', 'fixture_sha256'))

    for name in names:
        sides = [arm.get('segments', {}).get(name, {}).get('runs', []) for arm in arms]
        if len(sides) != 2 or not all(sides):
            continue
        for failures, passes in (sides, sides[::-1]):
            winners = {identity(r): r for r in passes if r.get('outcome') == 'pass'}
            for run in failures:
                key = identity(run)
                if (run.get('outcome') not in ('fail-bot', 'fail-mushroom', 'timeout')
                        or None in key or not re.fullmatch('[0-9a-f]{64}', str(key[-1])) or key not in winners):
                    continue
                pair = (run, winners[key])
                if any(r.get('private') or r.get('sealed') or not r.get('report') for r in pair):
                    continue
                failed, passed = (Path(r['report']) for r in pair)
                if (failed != passed and all(public_trial(runs, p) and p.is_dir() for p in (failed, passed))):
                    write_json(pair_path(runs, failed), dict(failed=str(failed), passed=str(passed), match=key))


def paired_frames(runs, trial):
    """Recheck visibility at review time. Up to six chronological frames from each arm."""
    try:
        index = pair_path(runs, trial)
        if not index.is_file() or index.is_symlink():
            return []
        pair = json.loads(index.read_text())
        if pair['failed'] != str(trial):
            return []
        selected = []
        for report in (trial, Path(pair['passed'])):
            folder = report / 'progress-screenshots'
            if not public_trial(runs, report) or folder.is_symlink():
                return []
            frames = sorted((f for f in folder.glob('95-deep-*.png')
                             if re.fullmatch(FRAME, f.name) and not f.is_symlink() and f.is_file()),
                            key=lambda f: int(f.stem.split('-')[-1]))
            if not frames:
                return []
            selected.append(frames)
        count = min(6, *(len(frames) for frames in selected))
        return [frames[i * (len(frames) - 1) // max(1, count - 1)]
                for frames in selected for i in range(count)]
    except (OSError, ValueError, KeyError, TypeError, RuntimeError):
        return []
