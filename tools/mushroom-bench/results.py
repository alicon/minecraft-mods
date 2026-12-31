"""Classify native reports and calculate the benchmark's statistics."""

from collections import Counter
from datetime import datetime
from itertools import chain
import json
from pathlib import Path
from math import comb, isfinite, sqrt
import re

from idle_score import idle_score


OUTCOMES = ('pass', 'fail-bot', 'fail-mushroom', 'fail-harness', 'timeout')
LAUNCH_PASS = 'Verification | The native game test passed.'
WALL_TIMEOUT = 'Benchmark exceeded its wall-clock deadline'
BOT_ERROR = re.compile(
    r'^(?:AssertionError|Error|Expedition\w+Error|ExpeditionOwnerDeath)(?: \[\w+\])?:\s*\S',
)
NATIVE_ERROR = re.compile(r'(?:java\.lang\.(?:AssertionError|IllegalStateException)|Caused by:|^Error:)')
TRANSPORT = re.compile(
    r'ECONNREFUSED|ECONNRESET|ETIMEDOUT|EADDRINUSE|ENOTFOUND|socket hang up|'
    r'Local controller returned HTTP (?:401|403)\b|fetch failed|bridge .*unavailable|could not connect|connect.*refused',
    re.IGNORECASE,
)
NATIVE_DEADLINES = (
    'The prepared rung exceeded its native tick budget',
    'The Survival controller did not finish the selected stage within its window',
    'The controller did not complete and cross the native End portal',
    'The controller did not clear the generated End crystals',
    'The controller did not finish the native End crystal replay',
)
NATIVE_OWNER_DEATH = 'java.lang.AssertionError: The Survival player is dead'
WORLD_CLOSED_ERRORS = {
    prefix + message
    for prefix in ('Error: ', 'Run stopped. ')
    for message in ('The world closed during the wool search', 'The world closed while waiting in the dugout',
                    'The world closed while waiting beside the bed')
}
OWNER_DEATH_CATEGORY = 'ExpeditionOwnerDeath [Error]: The Survival player died and needs to recover before continuing'
MUSHROOM_INVARIANT = re.compile(
    r'(?:Expected the original living dog after reopening|'
    r'java\.lang\.AssertionError: Expedition lost the original companion:|'
    r"The dog at the end was not the dog first adopted|"
    r"The original dog's harness and vest did not reload)",
)


def normalize_category(error):
    return re.sub(r'\d+', 'N', ' '.join(error.split()))


def read_log(report, name):
    path = report / name
    return path.read_text(encoding='utf-8', errors='replace') if path.is_file() else ''


def mac_standing_verdict(report):
    """Read the settled benchmark verdict for this exact standing Mac report."""
    run = report.parent
    if not run.name.endswith('-standing-mac') or len(run.parents) < 4:
        return None
    revision, lane = run.parents[2], run.parents[3]
    receipt = (run / 'creative-result.json' if lane.name == 'creative' else
               lane.parent / 'results' / revision.name / f'{run.name}.json')
    try:
        record = json.loads(receipt.read_text())
        if record['revision'] != revision.name:
            return None
        completed = datetime.fromisoformat(record['finished_at'])
        result = next((result for segment in record['segments'].values() for result in segment['runs']
                       if result.get('report') == str(report)), None)
        if result and result.get('outcome') in OUTCOMES and completed.utcoffset() is not None:
            return result['outcome'], completed, result.get('category')
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return None
    return None


def review_with_verdict(line, outcome, category):
    if outcome == 'pass':
        return line
    stats, separator, summary = line.partition(' | ')
    _, sheet_separator, sheet = summary.rpartition(' | sheet: ')
    if not separator or not sheet_separator:
        return line
    stats = re.sub(r'^(REVIEW\s+\S+\s+\S+\s+)\S+', r'\g<1>failed', stats, count=1)
    reason = category.partition(': {')[0] if isinstance(category, str) else outcome
    reason = ' '.join(reason.replace('|', '/').split())[:140] or outcome
    return f'{stats}{separator}{reason}{sheet_separator}{sheet}'


def record_chat_condition(result, requested):
    if result is None or result['outcome'] == 'fail-harness':
        return result
    modes = set(re.findall(r'^chat_debug=([01])\s*$', read_log(Path(result['report']), 'campaign-launch'), re.M))
    if not modes:
        return result  # Older pinned launchers did not publish a native setting marker.
    if modes == {'1' if requested else '0'}:
        return {**result, 'chat_debug': requested}
    return {**result, 'outcome': 'fail-harness', 'category': 'Native launcher set a different chat condition'}


def native_combat_damage(report):
    lines = read_log(report, 'combat-damage.jsonl').splitlines()
    if not lines:
        return {}
    totals = dict.fromkeys(('damage_dealt', 'damage_taken_from_mobs'), 0.0)
    for line in lines:
        try:
            record = json.loads(line)
        except ValueError:
            return {}
        if not isinstance(record, dict):
            return {}
        for name in totals:
            amount = record.get(name)
            if type(amount) not in (int, float) or not isfinite(amount) or amount < 0:
                return {}
            totals[name] += amount
    return totals


def native_scenario_score(report, stage):
    key = {'strip-mining': 'strip_mining', 'cave-expedition': 'cave_expedition',
           'forest-fire': 'forest_fire', 'deep-dive': 'deep_dive'}.get(stage)
    metrics = native_combat_damage(report)
    if not key:
        return metrics
    try:
        score = json.loads(read_log(report, f'{stage}-native.json'))
    except ValueError:
        return metrics
    if isinstance(score, dict):
        metrics[key] = score
    return metrics


def deep_dive_failure(report):
    score = native_scenario_score(report, 'deep-dive').get('deep_dive')
    if not score or score.get('passed') is True:
        return None
    if score.get('measurement_valid') is not True:
        # A completed task requires zero deaths. The native dive can still tell us why it stopped.
        deaths, depth = score.get('player_deaths'), score.get('player_depth_below_surface')
        if type(deaths) is int and deaths > 0 and type(depth) in (int, float) and depth > 0:
            return 'fail-bot', 'Deep dive: the player died during the dive'
        return 'fail-harness', 'Deep dive did not witness a completed underwater task'
    if score.get('dog_drowned') is True and score.get('dog_deaths') == 1:
        return 'fail-mushroom', 'companion-drowning: Mushroom drowned during the deep dive'
    if score.get('dog_deaths') == 1:
        return 'fail-mushroom', 'deep-dive: Mushroom died during the dive'
    if score.get('dog_regrouped') is False:
        return 'fail-mushroom', 'deep-dive: Mushroom did not regroup at the pier'
    return 'fail-bot', 'Deep dive missed the required native air trick'


def forest_fire_failure(report):
    score = native_scenario_score(report, 'forest-fire').get('forest_fire')
    if not score or score.get('passed') is True:
        return None
    fields = ('passed', 'measurement_valid', 'survived', 'autonomous_escape', 'regrouped')
    if any(type(score.get(field)) is not bool for field in fields) or score['measurement_valid'] is not True:
        return 'fail-harness', 'Forest fire did not produce a valid autonomous observation'
    if not score.get('survived'):
        return 'fail-mushroom', 'forest-fire-escape: Mushroom died'
    if not score.get('autonomous_escape'):
        return 'fail-mushroom', 'forest-fire-escape: Mushroom stayed within the fire hazard'
    if not score.get('regrouped'):
        return 'fail-mushroom', 'forest-fire-escape: Mushroom did not regroup'
    return 'fail-mushroom', 'forest-fire-escape: Mushroom crossed fire without extinguishing himself'


def record_creative_kit(result, report, stage, environment):
    expected = environment.get('MUSHROOM_EXPEDITION_KIT_ID')
    raw = read_log(report, 'creative-kit.json')
    if not raw and not expected:
        return result

    try:
        receipt = json.loads(raw) if raw else None
    except ValueError:
        receipt = None
    kit = receipt.get('kit_id') if isinstance(receipt, dict) else None
    defaults = {'cave-expedition': ('cave-explorer', 'ravine-adventurer'), 'strip-mining': ('strip-miner',), 'forest-fire': ('pyro',),
                'deep-dive': ('dive-standard',)}
    if expected:
        valid = (kit == expected and receipt.get('scenario') == environment.get('MUSHROOM_EXPEDITION_KIT_SCENARIO')
                 and receipt.get('kit_roll') == environment.get('MUSHROOM_EXPEDITION_KIT_ROLL'))
    else:
        valid = kit in defaults.get(stage, ())
    if (result.get('origin') == 'assisted' and valid and receipt.get('origin') == 'assisted'
            and receipt.get('delivery') in ('inventory', 'chest') and receipt.get('items')):
        return {**result, 'kit_id': kit, 'creative_kit': receipt}
    return {**result, 'outcome': 'fail-harness', 'category': 'Native Survival kit attestation does not match the assisted start',
            **({'requested_kit_id': expected} if expected else {})}


def record_hud_condition(result, requested):
    if result is None or result['outcome'] == 'fail-harness':
        return result
    log = read_log(Path(result['report']), 'game.log')
    modes = set(re.findall(r'Expedition debug HUD setting: (on|off)\b', log))
    if not modes and 'Expedition debug HUD enabled' in log:
        modes.add('on')
    if modes == {'on' if requested else 'off'}:
        return {**result, 'hud_debug': requested}
    if not modes and not requested:
        return result  # Historical HUD-off clients did not write a setting marker.
    return {**result, 'outcome': 'fail-harness', 'category': 'Native client did not attest the requested thought HUD'}


def wall_timeout_seconds(max_ticks, requested_rate, startup_seconds):
    # A faster test can still advance at vanilla cadence when the client
    # and integrated server synchronize.
    return startup_seconds + max_ticks / min(requested_rate, 20) * 2


def violation_events(report, *, subject=None):
    events = []
    for line in read_log(report, 'mushroom-violations.jsonl').splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if (isinstance(event, dict) and isinstance(event.get('id'), str)
                and isinstance(event.get('detail'), str)
                and (subject is None or event.get('subject', 'mushroom') == subject)):
            events.append(event)
    return events


def violation_counts(report, *, subject='mushroom'):
    return dict(Counter(event['id'] for event in violation_events(report, subject=subject)))


def violation_category(event):
    return f'{event["id"]}: {normalize_category(event["detail"])}'


def asserted_native_deadline(game):
    return next((reason for reason in NATIVE_DEADLINES if f'java.lang.AssertionError: {reason}' in game), None)


def record_native_proof(report, criteria, returncode):
    """Copy exact native evidence from historical or current pinned launchers."""
    playtest = read_log(report, 'playtest.log')
    if returncode != 0 or LAUNCH_PASS not in playtest:
        return
    game = read_log(report, 'game.log').splitlines()
    with (report / 'playtest.log').open('a', encoding='utf-8') as stream:
        for proof in criteria['native_markers']:
            # Gradle routes verifier output into game.log, separate from bot narration.
            line = next((line for line in reversed(game) if proof in line), None)
            if line is not None:
                verified = 'Benchmark native | ' + line[line.index(proof):].strip()
                if verified not in playtest.splitlines():
                    stream.write(verified + '\n')


def observer_category(report, status, playtest):
    if status != 'failed':
        return
    try:
        receipt = json.loads(read_log(report, 'observer-stop-receipt.json'))
    except ValueError:
        return
    if not isinstance(receipt, dict):
        return
    kind, tick, safe_tick = (receipt.get(key) for key in ('kind', 'tick', 'safe_tick'))
    if (receipt.get('score') != 3 or not isinstance(kind, str)
            or not re.fullmatch(r'(?:other:)?[a-z][a-z0-9-]{0,35}', kind)
            or not re.fullmatch(r'[a-f0-9]{64}', str(receipt.get('id', '')))
            or type(tick) is not int or type(safe_tick) is not int or safe_tick < tick):
        return
    category = f'wtf:{kind}'
    if any(line.endswith(f' | Run stopped. {category}') for line in playtest.splitlines()):
        return category


def startup_failure(report, controller=None):
    """Recognize a recorded path bridge setup failure before the controller played."""
    try:
        actions = report / 'actions.jsonl'
        if actions.is_file() and actions.stat().st_size:
            return None
        if controller is None:
            controller = (report / 'controller.log').read_text(errors='replace')
    except OSError:
        return None
    port_error = 'Set MUSHROOM_EXPEDITION_BARITONE_PORT to the path bridge port'
    return next((line.strip() for line in controller.splitlines()
                 if line.lstrip().startswith('AssertionError') and port_error in line), None)


def window_failure(game):
    # Noelle-sheep-chase plateau (7hvDCH, 808zxj, reJUyN, R2wyMF, MUpEFp, JF2Wq6): the Linux display refused a GL context
    # (GLFW error 65543), the client sat at "press enter to continue" and every trial burned 22 minutes into a
    # bot-looking timeout. A client with no window never played; it is a host fault, not a gameplay result.
    found = re.search(r'^.*WindowInitFailed: (GLFW error \d+: [^\r\n]*)', game, re.MULTILINE)
    if found:
        return f'Minecraft client could not open a window: {found[1]}'


def native_crash(game):
    # 2IFROE: an integrated server can crash while the launcher and the bridge linger.
    # Require Minecraft's report, not an ordinary Java exception, a chat line or a partial dump.
    header = re.search(r'^---- Minecraft Crash Report ----\r?\n(?:[^\n]*\n){1,8}'
                       r'Description: ([^\r\n]+)\r?\n\r?\n([^\r\n]+)', game, re.MULTILINE)
    if header and '\n-- System Details --' in game[header.end():]:
        return f'Minecraft crash: {header[1]} ({header[2]})'


def crashed_client(root):
    reports = list(root.glob('expedition-survival.*'))
    if len(reports) != 1 or reports[0].is_symlink():
        return False
    log = reports[0] / 'game.log'
    try:
        if log.is_symlink() or not log.is_file():
            return False
        # Bound each check even during day-long expeditions.
        with log.open('rb') as stream:
            if stream.seek(0, 2) > 256 * 1024:
                stream.seek(-256 * 1024, 2)
                stream.readline(256 * 1024)
            else:
                stream.seek(0)
            tail = stream.read(256 * 1024)
        text = tail.decode('utf-8', 'replace')
        return (b'-- System Details --' in tail and bool(native_crash(text))) or bool(window_failure(text))
    except OSError:
        return False


def classify(report, criteria, returncode, timed_out=False, *, include_passive=True):
    status = read_log(report, 'status').strip()
    playtest = read_log(report, 'playtest.log')
    controller = read_log(report, 'controller.log')
    game = read_log(report, 'game.log')
    staged_error = read_log(report, 'benchmark-setup-error').strip()
    if not timed_out and returncode == 0 and status == criteria['status'] and all(
        any(line.startswith(marker) for line in playtest.splitlines())
        for marker in criteria['log_markers']
    ):
        return 'pass', None
    if not timed_out and returncode:
        scenario_failure = deep_dive_failure(report) or forest_fire_failure(report)
        if scenario_failure:
            return scenario_failure
    events = violation_events(report, subject='mushroom') if include_passive else []
    monitor = read_log(report, 'mushroom-invariant-violation').strip()
    if events:
        return 'fail-mushroom', violation_category(events[-1])
    if monitor:
        outcome, error = 'fail-mushroom', monitor
    elif crash := native_crash(game) or window_failure(game):
        outcome, error = 'fail-harness', crash
    elif timed_out:
        outcome, error = 'timeout', WALL_TIMEOUT
    elif staged_error:
        outcome, error = 'fail-harness', staged_error
    else:
        bot_errors = [line.strip() for line in controller.splitlines() if BOT_ERROR.match(line.strip())]
        native_errors = [line.strip() for line in game.splitlines() if NATIVE_ERROR.search(line)]
        reported_errors = [line.split(' | ', 1)[-1] for line in playtest.splitlines() if ' | Run stopped. ' in line]
        terminal_errors = bot_errors or reported_errors
        matched = list(chain(bot_errors, reported_errors, native_errors))
        startup_error = startup_failure(report, controller)
        transport_error = next((line for line in reversed(matched) if TRANSPORT.search(line)), None)
        starting_dimension = next((line for line in bot_errors
                                   if line.endswith('The controller was not in its expected starting dimension')), None)
        dog_error = next((line for line in reversed(native_errors) if MUSHROOM_INVARIANT.search(line)), None)
        deadline = asserted_native_deadline(game)
        if dog_error:
            outcome, error = 'fail-mushroom', dog_error
        elif returncode and returncode > 0 and any(line.endswith(NATIVE_OWNER_DEATH) for line in native_errors):
            # Minecraft can close the bridge after the server has already verified the death.
            outcome, error = 'fail-bot', OWNER_DEATH_CATEGORY
        elif observer_failure := observer_category(report, status, playtest):
            return 'fail-bot', observer_failure
        elif deadline and returncode and returncode > 0 and all(
                TRANSPORT.search(line) or line in WORLD_CLOSED_ERRORS
                for line in terminal_errors):
            # The timer can close the client before the bridge returns, or the bridge can report the closed world.
            outcome, error = 'timeout', deadline
        elif startup_error:
            outcome, error = 'fail-harness', startup_error
        elif transport_error:
            outcome, error = 'fail-harness', transport_error
        elif starting_dimension:
            outcome, error = 'fail-harness', starting_dimension
        elif status in ('ready', 'resuming', 'held', 'failed') and terminal_errors:
            outcome, error = 'fail-bot', terminal_errors[-1]
        elif status == 'ready' and any(message in game for message in NATIVE_DEADLINES):
            outcome, error = 'timeout', next(message for message in NATIVE_DEADLINES if message in game)
        elif status == 'finished' and returncode and native_errors:
            outcome, error = 'fail-bot', native_errors[-1]
        else:
            outcome = 'fail-harness'
            error = (native_errors or bot_errors or [
                f'Missing native milestone verification (status={status or "absent"}, exit={returncode})'
            ])[-1]
    return outcome, normalize_category(error.splitlines()[-1])


def wilson95(passes, trials):
    if not trials:
        return None
    z = 1.959963984540054
    proportion = passes / trials
    divisor = 1 + z * z / trials
    middle = (proportion + z * z / (2 * trials)) / divisor
    radius = z * sqrt(proportion * (1 - proportion) / trials + z * z / (4 * trials * trials)) / divisor
    return [0.0 if passes == 0 else middle - radius,
            1.0 if passes == trials else middle + radius]


def fisher_exact(a_pass, a_fail, b_pass, b_fail, alternative='two-sided'):
    """Compare fixed margins, with one-sided alternatives describing B relative to A."""
    if alternative not in ('two-sided', 'less', 'greater'):
        raise ValueError(f'Unknown Fisher alternative: {alternative}')
    first = a_pass + a_fail
    second = b_pass + b_fail
    successes = a_pass + b_pass
    if not first or not second:
        return None
    observed_weight = comb(first, a_pass) * comb(second, b_pass)
    low, high = max(0, successes - second), min(first, successes)
    if alternative == 'less':
        low = a_pass
    elif alternative == 'greater':
        high = a_pass
    weights = (comb(first, x) * comb(second, successes - x) for x in range(low, high + 1))
    included = (weight for weight in weights if alternative != 'two-sided' or weight <= observed_weight)
    return sum(included) / comb(first + second, successes)


def record_idle_score(run):
    if 'idle_penalty' in run:
        return run
    measured = idle_score(run['report']) if run.get('report') and run['outcome'] != 'fail-harness' else None
    if measured is None:
        run.update(idle_seconds=None, idle_penalty=None, play_score=None)
    else:
        run.update(measured, play_score=max(0, 100 * (run['outcome'] == 'pass') - measured['idle_penalty']))
    return run


def summarize(runs, unavailable=None):
    counts = Counter(run['outcome'] for run in runs)
    trials = len(runs) - counts['fail-harness']
    invalid = bool(runs and 5 * counts['fail-harness'] > len(runs))
    invariant_counts = Counter()
    player_counts = Counter()
    measured = []
    for run in runs:
        record_idle_score(run)
        if run['outcome'] != 'fail-harness' and run.get('play_score') is not None:
            measured.append(run)
        invariant_counts.update(run.get('mushroom_violations', {}))
        player_counts.update(run.get('player_violations', {}))
    summary = {
        'k': len(runs),
        **{key: counts[key] for key in OUTCOMES},
        'pass_rate': counts['pass'] / trials if trials else None,
        'wilson95': wilson95(counts['pass'], trials),
        'mushroom_violations': sum(invariant_counts.values()),
        'mushroom_violations_by_id': dict(invariant_counts),
        'player_violations': sum(player_counts.values()),
        'player_violations_by_id': dict(player_counts),
        'failure_categories': dict(Counter(run['category'] for run in runs if run['category'])),
        'runs': runs,
        'invalid': invalid,
    }
    summary['idle_scored_trials'] = len(measured)
    summary['mean_idle_penalty'] = (sum(run['idle_penalty'] for run in measured) / len(measured)
                                    if measured else None)
    # A partially measured cohort keeps its pass rate but has no comparable adjusted score.
    summary['play_score'] = (sum(run['play_score'] for run in measured) / trials
                             if trials and len(measured) == trials else None)
    if unavailable:
        summary['unavailable'] = unavailable
    return summary


def headline(segments):
    product = 1
    for segment in segments:
        rate = segment['pass_rate']
        if rate is None or segment['invalid']:
            return None
        product *= rate
    return product


def compare(before, after):
    def fmt(value):
        return f'{value:.4f}' if value is not None else '—'

    lines = [
        '| Segment | A rate | B rate | Difference | Fisher p | A play score | B play score |',
        '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ]
    for name in dict.fromkeys((*before['segments'], *after['segments'])):
        a, b = (result['segments'].get(name, {}) for result in (before, after))
        a_rate, b_rate = a.get('pass_rate'), b.get('pass_rate')
        valid = all(rate is not None and not row.get('invalid') for rate, row in ((a_rate, a), (b_rate, b)))
        diff = b_rate - a_rate if valid else None
        exact = (fisher_exact(a['pass'], a['k'] - a['fail-harness'] - a['pass'],
                              b['pass'], b['k'] - b['fail-harness'] - b['pass']) if valid else None)
        a_display = 'invalid' if a.get('invalid') else fmt(a_rate)
        b_display = 'invalid' if b.get('invalid') else fmt(b_rate)
        play = [fmt(summarize(row['runs']).get('play_score') if 'runs' in row else row.get('play_score'))
                for row in (a, b)]
        lines.append(f'| {name} | {a_display} | {b_display} | {fmt(diff)} | {fmt(exact)} | {play[0]} | {play[1]} |')
    a_head, b_head = (row['headline']['product_of_pass_rates'] for row in (before, after))
    diff = b_head - a_head if a_head is not None and b_head is not None else None
    lines.extend(('', f'Headline A {fmt(a_head)}, B {fmt(b_head)}, difference {fmt(diff)}'))
    return '\n'.join(lines)
