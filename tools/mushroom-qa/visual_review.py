"""Public native trial judgments shared by the tight-loop writer and incident reader."""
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
    if 'held-out' in parts or len(parts) != 5 or not re.fullmatch(r'expedition-survival\.[a-zA-Z0-9_-]+', trial.name):
        return False
    return not any((directory / flag).exists() for directory in (trial, *list(trial.parents)[:5]) for flag in MARKERS)


def validate(review, trial):
    if not isinstance(review, dict) or review.keys() != FIELDS.keys():
        raise ValueError('Unexpected visual review fields')
    slug = review['class']
    if not isinstance(slug, str) or len(slug) > 64 or not re.fullmatch(SLUG, slug):
        raise ValueError('Invalid behavior class')
    for name in ('player_would', 'rule'):
        value = review[name]
        if not isinstance(value, str) or not value.strip() or len(value) > 500 or len(value.splitlines()) != 1:
            raise ValueError('Expected a single line for ' + name)
    confidence = review['confidence']
    if type(confidence) not in (int, float) or not 0 <= confidence <= 1:
        raise ValueError('Invalid confidence')
    frames = review['evidence_frames']
    if not isinstance(frames, list) or not 1 <= len(frames) <= 12:
        raise ValueError('Expected one to twelve evidence frames')
    for frame in frames:
        if not isinstance(frame, str) or not re.fullmatch(FRAME, frame):
            raise ValueError('Invalid frame name')
        path = trial / 'progress-screenshots' / frame
        if path.resolve() != trial.resolve() / 'progress-screenshots' / frame or not path.is_file() or frames.count(frame) != 1:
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
        yield dict(review, key='visual|' + trial.name, platform='Mac · Java', run=trial.name,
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
