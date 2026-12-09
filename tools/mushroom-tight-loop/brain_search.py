#!/usr/bin/env python3
"""Search over how much each brain is relied on (#191).

Every trial gets one set of brain knobs (see tools/playtest-harness/src/brain-knobs.mjs for what each one does). The
launcher asks sample() for the next set and records it in the trial's dispatch receipt; once the trial completes, its
outcome counts for every knob value it used. Each knob is chosen on its own by Thompson sampling: every value keeps a
Beta(passes + 1, failures + 1) belief, one draw is taken from each, and the highest draw wins. Values that pass more
get picked more, values nobody has tried still get tried, and nothing is ever ruled out for good.

  brain_search.py report [RECEIPT_DIR]   per-knob pass rates so far
  brain_search.py sample [RECEIPT_DIR]   the knob set the next trial would get

The search space is QA_HOME/brain-space.json when present (same shape as SPACE), else SPACE.
"""
import json
import random
import sys
from collections import defaultdict
from pathlib import Path

QA_HOME = Path.home() / 'Library' / 'Application Support' / 'MushroomQA'
SPACE = {
    'coach': [True, False],
    'jevModel': ['typesafe/jev-1.14', 'typesafe/jev-1.13'],
    'jevStages': ['all', 'none'],
    'jevQuota': [0.5, 1, 2, 4],
    'jevGapTicks': [20, 45, 100],
    'jevTimeoutMs': [2000, 4000, 8000],
    'watcherEvery': [6, 12, 24],
    'watcherDrive': [True, False],
    'slowBrain': [True, False],
    'handbackGrace': [15, 30, 60],
}


def space(home=QA_HOME):
    try:
        chosen = json.loads((home / 'brain-space.json').read_text())
        if isinstance(chosen, dict) and all(isinstance(v, list) and v for v in chosen.values()):
            return chosen
    except (OSError, ValueError):
        pass
    return SPACE


def key(value):
    return json.dumps(value, sort_keys=True)


def tallies(receipts):
    """{knob: {value-key: [passes, failures]}} from dispatch receipts that have a completion beside them."""
    counts = defaultdict(lambda: defaultdict(lambda: [0, 0]))
    for dispatched in sorted(Path(receipts).glob('*.dispatched.json')):
        complete = dispatched.with_name(dispatched.name.replace('.dispatched.json', '.complete.json'))
        try:
            knobs = json.loads(dispatched.read_text()).get('knobs')
            outcome = json.loads(complete.read_text()).get('outcome')
        except (OSError, ValueError):
            continue
        if not isinstance(knobs, dict) or outcome is None:
            continue
        for name, value in knobs.items():
            counts[name][key(value)][0 if outcome == 'pass' else 1] += 1
    return counts


def sample(receipts, choices=None, rng=random):
    choices = choices or space()
    counts = tallies(receipts)
    picked = {}
    for name, values in choices.items():
        draws = [(rng.betavariate(counts[name][key(v)][0] + 1, counts[name][key(v)][1] + 1), i) for i, v in enumerate(values)]
        picked[name] = values[max(draws)[1]]
    return picked


def report(receipts, choices=None):
    choices = choices or space()
    counts = tallies(receipts)
    lines = []
    for name, values in choices.items():
        cells = []
        for value in values:
            passes, failures = counts[name][key(value)]
            total = passes + failures
            cells.append(f'{key(value)} {passes}/{total}' + (f' ({passes / total:.0%})' if total else ''))
        lines.append(f'{name:14} ' + ' · '.join(cells))
    return '\n'.join(lines)


if __name__ == '__main__':
    folder = Path(sys.argv[2]) if len(sys.argv) > 2 else QA_HOME / 'feature-evidence' / 'deep-dive-mode-191'
    if len(sys.argv) > 1 and sys.argv[1] == 'sample':
        print(json.dumps(sample(folder)))
    else:
        print(report(folder))
