"""Policy for qualified Java releases and matched post-release observations."""

from math import comb
from pathlib import Path
from zipfile import ZipFile
import re


SHA = re.compile(r'[a-f0-9]{64}')
OUTCOMES = {'pass', 'fail-bot', 'fail-mushroom', 'timeout'}
PAIR_COUNT = 8

HARNESS = 'tools/playtest-harness/src/'
JAVA_CONTENT = {
    HARNESS + 'expedition-home.mjs': {
        '#521 aligned drop': b'if (alignedStair && rise <= -3) levels.push(-3)',
        '#523 infested recovery terrain': (
            b'nether_bricks|(?:infested_)?(?:cracked_|mossy_|chiseled_)?stone_bricks|'
            b'infested_(?:stone|cobblestone|deepslate)'),
        'ec8d0ab0 recovery scope': b'withWalkRecovery(() => cutOrTraverseWalkRoute(...args))',
        '#524 diagonal descent': b'rise <= -2 && across(center) >= 3',
        '#525/#528 reachable openings': b"action: 'walk_opening'",
        '#529 route chest logic': b'function lootRouteChest(',
        '#539 diagonal ascent': b'const ascend = masonry && rise >= 2',
    },
    HARNESS + 'expedition-end-entry.mjs': {
        '#529 stronghold chest call': b'await lootRouteChest(action, player, room.cells',
        '#532 progress budget': b'spent = Math.min(spent, 75)',
    },
    HARNESS + 'expedition-supplies.mjs': {
        '#517 compact survey logging': b'recordSurveys(',
        'ec8d0ab0 defer scent during recovery': b'!practicingCampRecall && !duringWalkRecovery()',
    },
    'mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/dev/alicon/mushroomyorkie/entity/ExpeditionSound.java': {
        '721756ec mute volume record': b'"Expedition test-game master volume: " + volume.get()',
    },
}


def verify_java_content(archive):
    missing = []
    with ZipFile(archive) as bundle:
        paths = set(bundle.namelist())
        for filename, features in JAVA_CONTENT.items():
            code = bundle.read(filename) if filename in paths else b''
            missing.extend(label for label, fragment in features.items() if fragment not in code)
    if missing:
        raise RuntimeError('Java release archive is missing accepted fixes: ' + ', '.join(missing))


def digest(value):
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise ValueError('The receipt requires an exact SHA-256')
    return value


def verify_file(check, sha):
    path = Path(check['log'])
    if sha(path) != digest(check['sha256']):
        raise ValueError(f'Evidence changed after the check: {path}')
    marker = check['marker']
    if not isinstance(marker, str) or not marker.strip() or check['exit_code'] != 0:
        raise ValueError(f'Check did not pass: {path}')
    if marker not in path.read_text(errors='replace'):
        raise ValueError(f'Pass marker missing from {path}')
    return path


def qualified(candidate, receipt, sha):
    if receipt['revision'] != candidate['revision'] or receipt['target'] != candidate['target']:
        raise ValueError('The qualification belongs to another commit or target')
    verify_file(receipt['build'], sha)
    if not receipt['tests']:
        raise ValueError('Include a test receipt')
    for test in receipt['tests']:
        verify_file(test, sha)
    smoke = receipt['smoke']
    path = verify_file(smoke, sha)
    if not path.read_text(errors='replace').startswith(f"Revision {candidate['revision']}\n"):
        stamp = path.with_name('source-build.txt')
        if stamp.read_text().splitlines()[0] != f"Revision {candidate['revision']}":
            raise ValueError('The native smoke must identify the exact commit')
    if not isinstance(smoke['name'], str) or not smoke['name']:
        raise ValueError('Name the feature exercised by the native smoke')
    digest(receipt['bridge_sha256'])
    forward = receipt.get('forwarded_gate')
    if forward:
        for field in ('base', 'candidate', 'live_base'):
            if not re.fullmatch(r'[a-f0-9]{40}', forward[field]):
                raise ValueError('The forward port requires exact commit identities')
        digest(forward['receipt_sha256'])
    if receipt['baritone_sha256'] is not None or not forward:
        digest(receipt['baritone_sha256'])
    stages = receipt['stages']
    if not stages or len(stages) != len(set(stages)) or not all(re.fullmatch(r'[a-z0-9-]+', x) for x in stages):
        raise ValueError('Specify the measured stages for this release')
    return {'smoke': smoke['name'], 'run': path.parent.name,
            'evidence_sha256': sha(path), 'verified': True}


def matched_stage(pairs, minimum=PAIR_COUNT):
    keys = set()
    base_wins = candidate_wins = gains = losses = 0
    for pair in pairs:
        key = pair['fixture_sha256']
        if key in keys:
            raise ValueError('A comparison cannot count the same fresh start twice')
        keys.add(digest(key))
        base, candidate = pair['base'], pair['candidate']
        if base not in OUTCOMES or candidate not in OUTCOMES:
            continue
        base_wins += base == 'pass'
        candidate_wins += candidate == 'pass'
        gains += base != 'pass' and candidate == 'pass'
        losses += base == 'pass' and candidate != 'pass'
    n = sum(p['base'] in OUTCOMES and p['candidate'] in OUTCOMES for p in pairs)
    discordant = gains + losses
    probability = sum(comb(discordant, i) for i in range(losses, discordant + 1)) / 2**discordant
    clear = n >= minimum and losses - gains >= 4 and (base_wins - candidate_wins) / n >= .25 and probability <= .05
    return {'pairs': n, 'base_wins': base_wins, 'candidate_wins': candidate_wins, 'gains': gains, 'losses': losses,
            'one_sided_p': probability, 'clear_drop': clear, 'complete': n >= minimum}
