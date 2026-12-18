"""Evaluate comparable native benchmark runs for promotion."""

from collections import Counter
from functools import partial
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from urllib.request import Request, urlopen

from idle_score import CAP as IDLE_PENALTY_CAP
from postmortem import instant, parse, read_rows, verified_tags, review as postmortem_review
from results import fisher_exact, read_log, summarize
from postmortem_metrics import matched_rates


SIGNIFICANCE = 0.10
# Owner policy (2026-12-06): maximum entropy, ship by default, fix forward. A declared fix whose claims moved
# the right way promotes even when the sample is too small to prove the gain, and other-segment regressions
# do not block it: they are reported so the next bet fixes them. No rollback.
SHIP_DIRECTIONAL = True
FIRST_LOOK = 5
FIRST_LOOK_SIGNIFICANCE = 0.025
IDLE_STALL = 'idle-stall'
BARITONE_OVERLAY = {'renderGoal': True, 'renderPath': True}
DECISIVE_RATE_CHANGE = 0.60
# Continuous paired claims, judged on the same trials as the pass/fail table. Stage completion stays the
# no-regression guard; a declared improvement can instead be shown as less time spent idle, looping or
# arriving without acting (postmortem.py), or faster natively verified completion.
METRIC_PREFIX = 'metric:'
METRICS = {'dumb-share', 'completion-seconds'}
PERMUTATION_SAMPLES = 20000
APPLIED_TICK_RATE = re.compile(r'^\ufeff?\[[^\n]+\] Tick rate \| (\d+)$', re.MULTILINE)
GATE_CONDITIONS = ('revision', 'snapshot_sha256', 'suite_sha256', 'bridge_sha256', 'hosts', 'tick_rate',
                   'launcher_policy', 'chat_debug', 'hud_debug', 'baritone_sha256', 'walk_driver', 'live_view',
                   'baritone_overlay', 'watcher_enabled')
DEFAULT_CONDITIONS = {'chat_debug': False, 'hud_debug': False, 'live_view': True,
                      'baritone_overlay': BARITONE_OVERLAY, 'watcher_enabled': False}
BEDROCK_PLATFORMS = frozenset({'linux-bedrock', 'mac-bedrock', 'windows-bedrock', 'switch'})
BEDROCK_HOSTS = frozenset({'linux', 'mac', 'windows', 'switch'})


def is_bedrock_arm(arm):
    return arm.get('scope') == 'bedrock' or arm.get('platform') in BEDROCK_PLATFORMS


def gate_conditions(result):
    return {key: result.get(key, DEFAULT_CONDITIONS.get(key)) for key in GATE_CONDITIONS}


def post_gate_comment(issue, body):
    token = os.environ.get('GH_TOKEN') or os.environ.get('GITHUB_TOKEN')
    if not token:
        raise ValueError('Set GH_TOKEN or GITHUB_TOKEN to post benchmark decisions')
    request = Request(f'https://api.github.com/repos/alicon/minecraft-mods/issues/{issue}/comments',
                      data=json.dumps({'body': body}).encode('utf-8'),
                      headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json',
                               'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'})
    with urlopen(request, timeout=20) as response:
        comment = json.load(response)
    return {'author': comment['user']['login'], 'url': comment['html_url']}


def trial_roster(runs):
    return sorted(roster_key(item) for item in runs)


def eligible(runs):
    return [item for item in runs if item['outcome'] != 'fail-harness']


def tick_rate_mismatches(runs, expected):
    mismatches = []
    for trial in eligible(runs):
        report = trial.get('report')
        log = read_log(Path(report), 'playtest.log') if report else ''
        markers = APPLIED_TICK_RATE.findall(log)
        # Archived launchers used vanilla's 20 TPS before emitting this marker.
        if markers != [str(expected)] and (markers or expected != 20):
            mismatches.append(trial['fixture'])
    return mismatches


def one_sided(a_count, a_total, b_count, b_total, alternative):
    return fisher_exact(a_count, a_total - a_count, b_count, b_total - b_count, alternative)


def parse_metric(claim, segments, groups=None):
    """Resolve a declared continuous metric and its optional rung or segment group."""
    name, _, segment = claim[len(METRIC_PREFIX):].partition(':')
    groups = groups or {}
    if name not in METRICS or (segment and segment not in segments and segment not in groups):
        raise ValueError(f'Unknown benchmark claim: {claim}')
    names = [segment] if segment in segments else groups.get(segment, segments)
    return name, list(names)


def dumb_share(trial, cache):
    report = trial.get('report')
    if not report:
        return None
    if report not in cache:
        try:
            summary = postmortem_review(Path(report))
        except OSError:
            summary = None
        cache[report] = (summary['dumb_seconds'] / summary['span_seconds']
                         if summary and summary['span_seconds'] > 0 else None)
    return cache[report]


def completion_seconds(trial, cache):
    """Elapsed controller time for a natively verified completion."""
    report = trial.get('report')
    if not report or trial.get('outcome') != 'pass':
        return None
    if report not in cache:
        cache[report] = None
        try:
            lines = read_log(Path(report), 'playtest.log').splitlines()
            start = next(line for line in lines if ' Run | Started the Survival controller.' in line)
            finish = next(line for line in lines if ' Result | The controller finished its stage.' in line)
            first = instant(start.partition(']')[0].removeprefix('['))
            last = instant(finish.partition(']')[0].removeprefix('['))
            elapsed = (last - first).total_seconds()
        except (OSError, StopIteration, TypeError, ValueError):
            return None
        if elapsed > 0:
            cache[report] = elapsed
    return cache[report]


def capped_completion_seconds(trial, cache, limit):
    if trial['outcome'] != 'pass':
        return limit
    elapsed = completion_seconds(trial, cache)
    return min(elapsed, limit) if elapsed is not None else None


def paired_differences(base, candidate, names, measure):
    """Candidate minus base per matched fixture, skipping trials either side could not measure."""
    differences = []
    for name in names:
        after = {roster_key(trial): trial for trial in candidate['segments'][name]['runs']}
        for trial in base['segments'][name]['runs']:
            other = after.get(roster_key(trial))
            if not other or 'fail-harness' in (trial['outcome'], other['outcome']):
                continue
            a, b = measure(trial), measure(other)
            if a is not None and b is not None:
                differences.append(b - a)
    return differences


def roster_key(item):
    return (item['fixture'], item['seed'], item['origin'], item['fixture_sha256'])


def sign_flip_p(differences, alternative='less'):
    """One-sided paired permutation p for the mean difference (exact up to 16 pairs, seeded beyond)."""
    if not differences:
        return None
    observed = sum(differences) / len(differences)
    extreme = (lambda mean: mean <= observed + 1e-12) if alternative == 'less' else \
        (lambda mean: mean >= observed - 1e-12)
    n = len(differences)
    if n <= 16:
        hits = 0
        for mask in range(1 << n):
            mean = sum(-d if mask >> i & 1 else d for i, d in enumerate(differences)) / n
            hits += extreme(mean)
        return hits / (1 << n)
    import random
    rng = random.Random(0x5eed)
    hits = sum(extreme(sum(d if rng.random() < 0.5 else -d for d in differences) / n)
               for _ in range(PERMUTATION_SAMPLES))
    return (hits + 1) / (PERMUTATION_SAMPLES + 1)


def public_findings(runs):
    """Summarize existing public evidence without running a reviewer or changing gate scores."""
    counts, notices = Counter(), Counter()
    for run in runs:
        if (run.get('private') or run.get('sealed')
                or not isinstance(run.get('report'), str) or not run['report']):
            continue
        report = Path(run['report'])
        try:
            if report.is_symlink():
                continue
            report = report.resolve()
            if 'held-out' in report.parts or any((d / name).exists() for d in (report, *report.parents)
                                          for name in ('.mushroom-private-benchmark', '.mushroom-text-only')):
                continue
            # A model label or an old postmortem is not evidence of a game event.
            trace = report / 'actions.jsonl'
            if trace.is_file() and not trace.is_symlink():
                if str(run.get('outcome')).startswith('fail-'):
                    rows = read_rows(trace)
                    counts.update(verified_tags(report, rows).keys())
                    notices.update(notice_kinds(rows))
                else:
                    with trace.open(errors='replace') as lines:
                        notices.update(notice_kinds(parse(line) for line in lines if '"noticed"' in line[:160]))
        except (OSError, ValueError, AttributeError, TypeError, RuntimeError):
            continue
    return dict(sorted(counts.items())), dict(sorted(notices.items()))


def notice_kinds(rows):
    for row in rows:
        if isinstance(row, dict) and row.get('action') == 'noticed':
            kind = row.get('kind')
            if isinstance(kind, str) and re.fullmatch(r'[a-z][a-z0-9_-]{0,47}', kind):
                yield kind


def compare_cohort(base, candidate, segments, claims, change_kind, category_evidence, *, private=False,
                   require_postmortem=False, claim_groups=None, max_ticks=None):
    if any(arm.get('observer_handoff', False) for arm in (base, candidate)):
        raise ValueError('Promotion requires evidence without observer intervention')
    if any(arm.get('watcher_enabled') is True for arm in (base, candidate)):
        raise ValueError('Promotion requires evidence with the watcher disabled')
    bedrock = is_bedrock_arm(base) or is_bedrock_arm(candidate)
    if bedrock:
        if not (is_bedrock_arm(base) and is_bedrock_arm(candidate)):
            raise ValueError('Benchmark evidence mixes Java and Bedrock arms')
        platform = base.get('platform')
        if platform not in BEDROCK_PLATFORMS or platform != candidate.get('platform'):
            raise ValueError('Benchmark evidence differs in platform')
        if base.get('lane') != candidate.get('lane'):
            raise ValueError('Benchmark evidence differs in lane')
        if (not base.get('hosts') or base['hosts'] != candidate.get('hosts')
                or len(base['hosts']) != 1 or base['hosts'][0] not in BEDROCK_HOSTS):
            raise ValueError('A Bedrock benchmark gate requires evidence from one Bedrock host')
        if base.get('suite_sha256') != candidate.get('suite_sha256'):
            raise ValueError('Benchmark evidence differs in suite_sha256')
        host = base['hosts'][0]
    else:
        for key in ('suite_sha256', 'bridge_sha256', 'tick_rate', 'hosts'):
            if not base.get(key) or base[key] != candidate.get(key):
                raise ValueError(f'Benchmark evidence differs in {key}')
        if base['hosts'] not in (['mac'], ['windows'], ['linux']):
            raise ValueError('A benchmark gate requires evidence from one Java host')
        host = base['hosts'][0]
        if base.get('chat_debug', False) != candidate.get('chat_debug', False):
            raise ValueError('Benchmark evidence differs in chat_debug')
        if base.get('hud_debug', False) != candidate.get('hud_debug', False):
            raise ValueError('Benchmark evidence differs in hud_debug')
        if base.get('live_view', True) != candidate.get('live_view', True):
            raise ValueError('Benchmark evidence differs in live_view')
        if gate_conditions(base)['baritone_overlay'] != gate_conditions(candidate)['baritone_overlay']:
            raise ValueError('Benchmark evidence differs in baritone_overlay')

    rows = {}
    rosters = {}
    invalid = []
    regressions = []
    stall_regressions = []
    categories = (Counter(), Counter())
    totals = [0, 0]
    measures_categories = any(claim.startswith('category:') for claim in claims)
    measures_idle = f'category:{IDLE_STALL}' in claims
    for name in segments:
        before = base['segments'][name]['runs']
        after = candidate['segments'][name]['runs']
        if any(run.get('observer_handoff', False) for side in (before, after) for run in side):
            raise ValueError('Promotion requires evidence without observer intervention')
        if any(run.get('watcher_enabled') is True for side in (before, after) for run in side):
            raise ValueError('Promotion requires evidence with the watcher disabled')
        if any(run.get('host') != host for side in (before, after) for run in side):
            raise ValueError(f'Benchmark evidence includes another host for {name}')
        roster = trial_roster(before)
        if not roster or roster != trial_roster(after) or len(roster) != len(set(roster)):
            raise ValueError(f'Benchmark evidence has different or repeated fixtures for {name}')
        rosters[name] = roster
        if host == 'linux' and not bedrock:
            def runtime_conditions(runs):
                return {row['fixture']: (row.get('display'), row.get('fps_cap'), row.get('heap_mib')) for row in runs}

            conditions = runtime_conditions(before)
            if any(None in fields for fields in conditions.values()) or conditions != runtime_conditions(after):
                raise ValueError(f'Linux benchmark display conditions differ for {name}')
        a, b = summarize(before), summarize(after)
        row = {'base_rate': a['pass_rate'], 'candidate_rate': b['pass_rate'],
               'base_play_score': a['play_score'], 'candidate_play_score': b['play_score'],
               'base_idle_penalty': a['mean_idle_penalty'], 'candidate_idle_penalty': b['mean_idle_penalty'],
               'regression_p': None, 'improvement_p': None}
        rows[name] = row
        if not private and not bedrock:
            base_tags, base_notices = public_findings(before)
            candidate_tags, candidate_notices = public_findings(after)
            if base_notices or candidate_notices:
                row['notices'] = {'base': base_notices, 'candidate': candidate_notices}
            tags = {'base': base_tags, 'candidate': candidate_tags}
            if any(tags.values()):
                row['film_tags'] = tags
        if not bedrock:
            mismatches = {side: tick_rate_mismatches(runs, base['tick_rate'])
                          for side, runs in (('base', before), ('candidate', after))}
            if any(mismatches.values()):
                row['tick_rate_mismatches'] = ({side: len(fixtures) for side, fixtures in mismatches.items()}
                                              if private else mismatches)
        if ('tick_rate_mismatches' in row or a['invalid'] or b['invalid']
                or a['pass_rate'] is None or b['pass_rate'] is None):
            invalid.append(name)
            continue
        if measures_idle and (a['play_score'] is None or b['play_score'] is None):
            row['idle_trace_missing'] = True
            invalid.append(name)
            continue
        a_runs, b_runs = eligible(before), eligible(after)
        if claim_groups:
            pairs = paired_differences(base, candidate, [name], lambda trial: int(trial['outcome'] == 'pass'))
            regression, improvement = sign_flip_p(pairs, 'less'), sign_flip_p(pairs, 'greater')
        else:
            regression = one_sided(a['pass'], len(a_runs), b['pass'], len(b_runs), 'less')
            improvement = one_sided(a['pass'], len(a_runs), b['pass'], len(b_runs), 'greater')
        row.update(
            base_counts={'passes': a['pass'], 'trials': len(a_runs)},
            candidate_counts={'passes': b['pass'], 'trials': len(b_runs)},
            regression_p=regression,
            improvement_p=improvement,
        )
        if row['regression_p'] < SIGNIFICANCE:
            regressions.append(name)
        if re.match(r'^S[0-8]-', name) and (
                require_postmortem or base.get('postmortem_sampled') or candidate.get('postmortem_sampled')):
            natural = [[trial for trial in runs if trial.get('origin') != 'assisted'] for runs in (a_runs, b_runs)]
            if any(natural):
                rate = matched_rates(*natural)
                row['dumb_seconds_per_hour'] = rate
                if not rate['complete']:
                    invalid.append(name)
                elif rate['regression_p'] < 0.10:
                    stall_regressions.append(name)
                    if name not in regressions:
                        regressions.append(name)
        if measures_categories:
            for side, runs in enumerate((a_runs, b_runs)):
                totals[side] += len(runs)
                for trial in runs:
                    keys = category_evidence(name, trial) if category_evidence else (trial.get('category'),)
                    observed = set(filter(None, keys))
                    if measures_idle and trial['idle_penalty'] >= IDLE_PENALTY_CAP:
                        observed.add(IDLE_STALL)
                    categories[side].update(observed)

    measured = {}
    category_counts = {}
    metric_effects = {}
    missed = []
    adverse = []
    metric_cache = {name: {} for name in METRICS}
    for claim in dict.fromkeys(claims):
        count_decreased = True
        if claim.startswith(METRIC_PREFIX):
            metric, names = parse_metric(claim, segments, claim_groups)
            names = [name for name in names if name not in invalid]
            cache = metric_cache[metric]
            effect = {}
            if metric == 'completion-seconds':
                if any(type((max_ticks or {}).get(name)) is not int or max_ticks[name] <= 0 for name in names):
                    raise ValueError('A completion-time claim needs the native tick limit of every measured rung')
                limits = {name: max_ticks[name] / base['tick_rate'] for name in names}
                differences = []
                for name, limit in limits.items():
                    score = partial(capped_completion_seconds, cache=cache, limit=limit)
                    differences.extend(paired_differences(base, candidate, [name], score))
                expected = sum(rows[name]['base_counts']['trials'] for name in names)
                effect.update(limits_seconds=limits, expected_pairs=expected)
                complete = len(differences) == expected
            else:
                differences = paired_differences(base, candidate, names, partial(dumb_share, cache=cache))
                complete = True
            p_value = sign_flip_p(differences, 'less') if complete else None
            mean = sum(differences) / len(differences) if differences and complete else None
            metric_effects[claim] = {**effect, 'pairs': len(differences), 'mean_difference': mean}
            count_decreased = mean is not None and mean < 0
        elif claim.startswith('category:') and claim[9:]:
            key = claim[9:]
            a, b = (counts[key] for counts in categories)
            category_counts[claim] = {'base': a, 'candidate': b}
            count_decreased = b < a
            p_value = one_sided(a, totals[0], b, totals[1], 'less')
        elif claim in rows:
            p_value = rows[claim]['improvement_p']
            count_decreased = (rows[claim]['candidate_rate'] or 0) > (rows[claim]['base_rate'] or 0)
        else:
            raise ValueError(f'Unknown benchmark claim: {claim}')
        measured[claim] = p_value
        if not count_decreased or p_value is None or p_value >= SIGNIFICANCE:
            missed.append(claim)
        if not count_decreased:
            adverse.append(claim)

    if invalid:
        verdict, reason = 'REJECT', 'Invalid benchmark segments require a new run'
    elif SHIP_DIRECTIONAL and measured and not adverse:
        verdict = 'PASS'
        reason = ('Directional improvement; fix forward: ' + ', '.join(regressions)) if regressions else (
            'Declared improvement measured' if not missed else 'Directional improvement without regression')
    elif stall_regressions:
        verdict, reason = 'REJECT', 'Dumb-seconds per logged hour increased on matched natural starts'
    elif regressions:
        verdict, reason = 'REJECT', 'Measured regression'
    elif missed and change_kind == 'fix' and SHIP_DIRECTIONAL and measured and not adverse:
        verdict, reason = 'PASS', 'Directional improvement without regression'
    elif missed and change_kind == 'fix':
        verdict, reason = 'REJECT', 'no measurable effect for the declared fix'
    elif missed or not measured:
        verdict, reason = 'PASS', 'no measurable effect'
    else:
        verdict, reason = 'PASS', 'Declared improvement measured'
    decision = {
        'verdict': verdict, 'reason': reason, 'segments': rows, 'invalid_segments': invalid,
        'regressions': regressions, 'claims': measured, 'category_counts': category_counts,
        'category_trial_totals': dict(zip(('base', 'candidate'), totals)), 'metric_effects': metric_effects,
        'roster_sha256': sha256(json.dumps(rosters, sort_keys=True).encode()).hexdigest(),
        'suite_sha256': base.get('suite_sha256'), 'bridge_sha256': base.get('bridge_sha256'),
        'unmet_claims': missed, 'adverse_claims': adverse,
    }
    if bedrock:
        decision['scope'] = 'bedrock'
        decision['platform'] = base['platform']
        if base.get('lane') is not None:
            decision['lane'] = base['lane']
    return decision


def validate_held_out(visible, held_out, segments):
    def fixture_ids(cohort):
        seeds, archives, reports = set(), set(), set()
        for result in cohort:
            for name in segments:
                for row in result['segments'][name]['runs']:
                    if type(row['seed']) is not int:
                        raise ValueError('A held-out comparison requires exact integer fixture seeds')
                    seeds.add(row['seed'])
                    if row['fixture_sha256']:
                        archives.add(row['fixture_sha256'])
                    if row.get('report'):
                        reports.add(row['report'])
        return seeds, archives, reports

    for public, private in zip(visible, held_out):
        for name in segments:
            before = public.get('conditions_by_segment', {}).get(name, gate_conditions(public))
            after = private.get('conditions_by_segment', {}).get(name, gate_conditions(private))
            if not all(before.get(key) for key in ('revision', 'snapshot_sha256')):
                raise ValueError(f'A held-out comparison requires exact revisions and snapshots for {name}')
            for key in GATE_CONDITIONS:
                if before.get(key) != after.get(key):
                    raise ValueError(f'Visible and held-out evidence differs in {key} for {name}')
    if any(public & private for public, private in zip(fixture_ids(visible), fixture_ids(held_out))):
        raise ValueError('Held-out evidence may not reuse visible seeds, archives or native reports')


def measured_gains(decision):
    segments = {name for name, row in decision['segments'].items()
                if row['improvement_p'] is not None and row['improvement_p'] < SIGNIFICANCE}
    claimed = set(decision['category_counts']) | set(decision['metric_effects'])
    return segments | (claimed - set(decision['unmet_claims']))


def compare_gate(base, candidate, segments, claims=(), *, change_kind='fix', category_evidence=None,
                 held_out=None, require_postmortem=False, claim_groups=None, max_ticks=None):
    """Apply promotion rules to matched visible and, when supplied, held-out evidence."""
    decision = compare_cohort(base, candidate, segments, claims, change_kind, category_evidence,
                              require_postmortem=require_postmortem, claim_groups=claim_groups, max_ticks=max_ticks)
    if held_out is None:
        return decision
    held_out_base, held_out_candidate = held_out
    validate_held_out((base, candidate), (held_out_base, held_out_candidate), segments)
    blind = compare_cohort(held_out_base, held_out_candidate, segments, claims, change_kind, category_evidence,
                           private=True, require_postmortem=require_postmortem, claim_groups=claim_groups, max_ticks=max_ticks)
    decision['held_out'] = blind
    if decision['invalid_segments'] or blind['invalid_segments']:
        decision['overfit_suspect'] = []
        decision.update(verdict='REJECT', reason='Invalid visible or held-out benchmark segments require a new run')
    else:
        suspects = sorted(measured_gains(decision) - measured_gains(blind))
        if SHIP_DIRECTIONAL and blind['claims'] and blind['verdict'] == 'PASS' and not blind.get('adverse_claims'):
            suspects = []  # the held-out starts moved the same way; small samples need not reproduce significance
        decision['overfit_suspect'] = suspects
        if SHIP_DIRECTIONAL and blind['claims'] and blind['verdict'] == 'PASS' and not blind.get('adverse_claims'):
            pass  # held-out moved the same way; ship and fix forward
        elif blind['regressions']:
            decision.update(verdict='REJECT', reason='Measured regression on held-out fixtures')
        elif suspects and not decision['regressions']:
            decision.update(verdict='REJECT', reason='overfit-suspect: measurable gain on visible fixtures only')
        elif blind['verdict'] != 'PASS':
            decision.update(verdict='REJECT', reason='Held-out gate did not pass')
    return decision


def decisive_gate(decision):
    """Allow a first-look decision only for a large, clearly measured change."""
    cohorts = (decision, decision['held_out']) if 'held_out' in decision else (decision,)
    for cohort in cohorts:
        for row in cohort['segments'].values():
            if (row['regression_p'] is not None and row['regression_p'] <= FIRST_LOOK_SIGNIFICANCE
                    and row['base_rate'] - row['candidate_rate'] >= DECISIVE_RATE_CHANGE):
                return 'REJECT'
    if decision['verdict'] != 'PASS' or not decision['claims']:
        return None
    for cohort in cohorts:
        if any(value is None or value > FIRST_LOOK_SIGNIFICANCE for value in cohort['claims'].values()):
            return None
        segment_gain = any(name in cohort['segments']
                           and cohort['segments'][name]['candidate_rate'] - cohort['segments'][name]['base_rate']
                           >= DECISIVE_RATE_CHANGE for name in cohort['claims'])
        category_gain = any(row['base'] >= 4 and row['candidate'] <= row['base'] * 0.35
                            for row in cohort['category_counts'].values())
        if not segment_gain and not category_gain:
            return None
    return 'PASS'


def cohort_table(decision):
    def display(number):
        return '—' if number is None else f'{number:.4f}'

    rows = ['| Segment | Base rate | Candidate rate | Regression p | Improvement p |',
            '| --- | ---: | ---: | ---: | ---: |']
    for name, segment in decision['segments'].items():
        values = (display(segment[key]) for key in ('base_rate', 'candidate_rate', 'regression_p', 'improvement_p'))
        label = f'{name} (regression guard)' if segment.get('regression_guard') else name
        rows.append(f'| {label} | ' + ' | '.join(values) + ' |')
    for name, segment in decision['segments'].items():
        for arm, notices in segment.get('notices', {}).items():
            if notices:
                rows.append(f'\n{name} {arm} notices · ' + ', '.join(f'{k} ×{n}' for k, n in notices.items()))
        for arm, tags in segment.get('film_tags', {}).items():
            if tags:
                rows.append(f'\n{name} {arm} film findings · ' + ', '.join(f'{k} ×{n}' for k, n in tags.items()))
        if rate := segment.get('dumb_seconds_per_hour'):
            if rate['complete']:
                rows.append(f'\n{name} dumb-seconds per logged hour {rate["base"]:.1f} → {rate["candidate"]:.1f} '
                            f'across {rate["pairs"]} matched starts (one-sided p={display(rate.get("regression_p"))}).')
            else:
                rows.append(f'\n{name} has postmortems for {rate["pairs"]}/{rate["expected"]} matched starts.')
        if segment.get('idle_trace_missing'):
            rows.append(f'\n{name} has missing native idle observations.')
        if mismatches := segment.get('tick_rate_mismatches'):
            a, b = (value if isinstance(value, int) else len(value)
                    for value in (mismatches['base'], mismatches['candidate']))
            rows.append(f'\n{name} has missing or mismatched native tick-rate markers '
                        f'in {a} base and {b} candidate trials.')
    for claim, p_value in decision['claims'].items():
        counts = decision.get('category_counts', {}).get(claim)
        counts_text = f'count {counts["base"]} → {counts["candidate"]}, ' if counts is not None else ''
        status = ' Improvement criteria unmet.' if claim in decision.get('unmet_claims', ()) else ''
        rows.append(f'\nClaim `{claim}` ({counts_text}one-sided p {display(p_value)}).{status}')
        effect = decision.get('metric_effects', {}).get(claim, {})
        if effect.get('limits_seconds'):
            if effect.get('mean_difference') is None:
                rows.append(f'Timing evidence covered {effect["pairs"]}/{effect["expected_pairs"]} matched starts.')
            else:
                rows.append(f'Across {effect["pairs"]} matched starts, the candidate took '
                            f'{effect["mean_difference"]:+.2f} seconds relative to control, '
                            'with failures charged at the rung limit.')
        elif claim.startswith('metric:completion-seconds') and effect.get('mean_difference') is not None:
            rows.append(f'Across {effect["pairs"]} matched completions, the candidate took '
                        f'{effect["mean_difference"]:+.2f} seconds relative to control.')
    return rows


def gate_table(decision):
    rows = cohort_table(decision)
    if 'held_out' in decision:
        rows.extend(('', '### Held-out results', '', *cohort_table(decision['held_out'])))
        if decision['overfit_suspect']:
            rows.extend(('', 'overfit-suspect: ' + ', '.join(decision['overfit_suspect'])))
    rows.extend(('', f'**{decision["verdict"]}** · {decision["reason"]}'))
    return '\n'.join(rows)
