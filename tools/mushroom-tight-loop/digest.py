"""Daily owner digest (#881): one short comment on #699 with what the loop did in the last 24 hours.

Posted by the tight loop once a day after DIGEST_HOUR local time. GitHub notifies the owner; no new channel (#211).
"""
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

DIGEST_HOUR = 8
NOELLE_TARGET = 0.65


def since(rows, cutoff):
    return [r for r in rows if r.get('at', '') >= cutoff]


def github_activity(listing, now):
    end = now.astimezone(timezone.utc)
    start = end - timedelta(days=1)
    cutoff = start.strftime('%Y-%m-%dT%H:%M:%SZ')
    through = end.strftime('%Y-%m-%dT%H:%M:%SZ')

    def recent(resource, state, event, field, *args):
        rows = listing(resource, 'list', '--state', state, '--search', f'{event}:>={start:%Y-%m-%d}',
                       '--json', f'number,title,{field}', *args)
        return [row for row in rows if cutoff <= (row.get(event + 'At') or '') <= through]

    bugs = ('--label', 'mushroom-bug')
    merged = recent('pr', 'merged', 'merged', 'mergedAt')
    opened = recent('issue', 'all', 'created', 'createdAt', *bugs)
    closed = recent('issue', 'closed', 'closed', 'closedAt,stateReason', *bugs)
    return merged, opened, [row for row in closed if row.get('stateReason') == 'COMPLETED']


def play_totals(rows):
    """The review span measures first-to-last gameplay action. Never infer it from process uptime."""
    totals = {name: dict(count=0, seconds=0, measured=0) for name in ('noelle', 'creative', 'other')}
    seen = set()
    for row in rows:
        if row.get('event') != 'trial':
            continue
        path = row.get('trial', '')
        if path and path in seen:
            continue
        seen.add(path)
        if row.get('rung', '').startswith('noelle-'):
            group = 'noelle'
        else:
            group = 'creative' if '/bench/creative/' in path else 'other'
        item = totals[group]
        item['count'] += 1
        span = re.search(r'\bspan\s*(\d+)\b', (row.get('review') or '').split('|', 1)[0])
        if span:
            item['seconds'] += int(span[1])
            item['measured'] += 1
    return totals


def recent_ledger(path, now):
    start = cutoff_iso(now)
    end = now.strftime('%Y-%m-%dT%H:%M:%S')
    if path.exists():
        with path.open() as ledger:
            for line in ledger:
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if start <= row.get('at', '') <= end:
                    yield row


def review_coverage(home, rows, now):
    """Group public native failures without a model call or inferring review from delivery."""
    from visual_review import opportunity

    pending = None
    try:
        state = json.loads((home / 'chief-of-staff/standing-review-backlog.json').read_bytes())
        age = now.timestamp() - datetime.fromisoformat(state['observed_at']).timestamp()
        counts = {lane: state['pending'][lane] for lane in ('mac', 'linux')}
        if 0 <= age <= 1200 and all(type(n) is int and n >= 0 for n in counts.values()):
            pending = counts
    except (OSError, ValueError, KeyError, TypeError):
        pass
    groups = {}
    for row in rows:
        if (row.get('event') != 'trial' or row.get('scope') == 'bedrock'
                or row.get('outcome') not in ('fail-bot', 'fail-mushroom') or not row.get('trial')):
            continue
        report = Path(row['trial'])
        runs = home / 'bench/runs'
        evidence = opportunity(runs, report)
        if not evidence:
            continue
        revision, rung, fixture, attempt = report.relative_to(runs).parts[:4]
        lane = next((h for h in ('mac', 'linux') if attempt.endswith('-standing-' + h)), None)
        sheet, log = report / 'contact-sheet.png', report / 'playtest.log'
        if not lane or sheet.is_symlink() or log.is_symlink() or not sheet.is_file():
            continue
        try:
            with log.open('rb') as handle:
                handle.seek(max(0, log.stat().st_size - 16384))
                reasons = re.findall(r'Result \| Run stopped\. (.+)', handle.read().decode(errors='replace'))
        except OSError:
            continue
        if not reasons or not reasons[-1].strip():
            continue
        reason = reasons[-1].strip()
        key = (lane, revision, rung, fixture, tuple(sorted(evidence['context'].items())), row['outcome'], reason)
        group = groups.setdefault(key, dict(lane=lane, revision=revision, rung=rung, fixture=fixture,
                                            reason=reason, sheet=str(sheet), reports=[]))
        if str(report) not in group['reports']:
            group['reports'].append(str(report))
    return dict(pending=pending, groups=sorted(groups.values(), key=lambda g: -len(g['reports'])))


def owner_coverage(home, rows, now):
    coverage = review_coverage(home, rows, now)
    try:
        wake = json.loads((home / 'chief-of-staff/trial-wake.json').read_bytes())
        age = now.timestamp() - datetime.fromisoformat(str(wake['observed_at']).replace('Z', '+00:00')).timestamp()
        count = wake['pending_public']
        if 0 <= age <= 1200 and type(count) is int and count >= 0:
            coverage['public'] = count
    except (OSError, ValueError, KeyError, TypeError):
        pass
    # Bedrock writes separate receipts and never appears in the Java trial ledger.
    evidence = home / 'background-bedrock/evidence'
    if evidence.is_dir():
        total = passed = paired = 0
        cutoff = now.timestamp() - 86400
        earliest = datetime.fromtimestamp(cutoff, timezone.utc) - timedelta(days=1)
        for directory in evidence.glob('bedrock-server-*'):
            if directory.name < earliest.strftime('bedrock-server-%Y%m%d') or directory.is_symlink():
                continue
            path = directory / 'result.json'
            try:
                if path.is_symlink():
                    continue
                result = json.loads(path.read_bytes())
                finished = datetime.fromisoformat(str(result['observed_at']).replace('Z', '+00:00')).timestamp()
                if result['run'] != directory.name or not cutoff <= finished <= now.timestamp():
                    continue
                status = result['status']
            except (OSError, ValueError, KeyError, TypeError):
                continue
            total += 1
            passed += status == 'passed'
            paired += status == 'passed' and result.get('paired_rejoin_passed') is True
        coverage['bedrock'] = (passed, total, paired)
    return coverage


def compose(rows, merged, bugs_opened, bugs_closed, plateaus, now, snapshot=None, *, coverage=None):
    """Markdown digest from the tight-loop ledger rows (last 24 h) and GitHub lists of {number,title}."""
    trials = [r for r in rows if r.get('event') == 'trial']
    snapshot = snapshot or {}
    stale = now.timestamp() - snapshot.get('observed_at', 0) > 1200
    play = play_totals(rows) if stale or not snapshot.get('play') else snapshot['play']
    noelle, creative = play['noelle'], play['creative']
    count = sum(item['count'] for item in play.values())
    failed = [r for r in trials if r.get('status') not in ('finished', 'passed')]
    share = noelle['count'] / count if count else 0
    passes = {}
    for r in trials:
        ok, total = passes.get(r['rung'], (0, 0))
        passes[r['rung']] = (ok + (r.get('status') in ('finished', 'passed')), total + 1)
    worst = sorted((ok / total, rung, ok, total) for rung, (ok, total) in passes.items() if total >= 2)[:5]
    lines = [f'## Mushroom daily digest · {now:%a %b %d}',
             f'- **{len(trials)} trials**, {len(failed)} failed. Noelle scenarios **{share:.0%}** of trials (target {NOELLE_TARGET:.0%}).',
             f"- Named Noelle play · {noelle['count']} trials · {noelle['seconds'] / 60:.1f} min measured in {noelle['measured']}. "
             f"Other Creative · {creative['count']} trials · {creative['seconds'] / 60:.1f} min measured in {creative['measured']}.",
             f'- **{len(merged)} PRs merged**' + (': ' + ', '.join(f'#{p["number"]}' for p in merged[:15]) if merged else ''),
             f'- Mushroom bugs: **{len(bugs_opened)} new**, **{len(bugs_closed)} closed on GitHub**'
             + (' · new: ' + '; '.join(f'#{b["number"]} {b["title"].removeprefix("Mushroom ")}' for b in bugs_opened[:5])
                if bugs_opened else ''),
             '- Plateaus (deep investigation, no small patches): ' + (', '.join(plateaus) if plateaus else 'none'),
             '- Weakest rungs: ' + (', '.join(f'{rung} {ok}/{total}' for _, rung, ok, total in worst) if worst else 'n/a'),
             ]
    if coverage is not None:
        pending = coverage['pending']
        if pending is None:
            lines.append('- Standing review count unavailable or stale.')
        else:
            lines.append(f"- {sum(pending.values())} standing sheets await review · Mac {pending['mac']} · Linux {pending['linux']}.")
        if 'public' in coverage:
            lines.append(f"- {coverage['public']} additional public reports await review.")
        if 'bedrock' in coverage:
            passed, total, paired = coverage['bedrock']
            lines.append(f"- Bedrock server · {passed}/{total} passed · {paired} paired rejoin passes.")
        repeats = [g for g in coverage['groups'] if len(g['reports']) > 1]
        sample = ', '.join(f"{g['rung']} ×{len(g['reports'])} on {g['revision'][:8]}" for g in repeats[:3])
        lines.append(f"- Public Java runs with sheets · {len(repeats)} repeated failure groups "
                     f"on matching starts · {len(coverage['groups']) - len(repeats)} single failures."
                     + (' ' + sample if sample else ''))
    if stale:
        lines.append('- Backlog inventory is stale or unavailable. Refresh before acting on the counts.')
    else:
        items = snapshot['items']
        at = snapshot['observed_at']
        overdue = [r for r in items if r['review_at'] <= at]
        held = [r for r in items if r['state'] in ('held', 'blocked', 'escalated')]
        replay = [r for r in items if r['state'] in ('awaiting-replay', 'needs-replay')]
        lines.append(f'- Backlog · {len(items)} open · {len(overdue)} overdue · {len(held)} held or blocked · '
                     f'{len(replay)} need replay. Inventory at {snapshot.get("as_of", "last scan")}.')
        delays = snapshot.get('review_delays', 0)
        if delays:
            noun = 'review' if delays == 1 else 'reviews'
            lines.append(f'- Chief queue · {delays} overdue {noun} waiting for delivery for at least 30 minutes.')
        closed = [c for c in snapshot.get('history', []) if c.get('check_pr') and c.get('owner')
                  and not c.get('decision')]
        if closed:
            lines.append(f"- PR closures awaiting review · {len(closed)} · " +
                         ', '.join(f"#{c['number']} (PR #{c['check_pr']})" for c in closed[:5]))
        for name, g in sorted(snapshot.get('effort', {}).items()):
            elapsed = g['median_resolution_s']
            time_label = 'pending' if elapsed is None else f'{elapsed / 60:.1f} min'
            lines.append(f"- Invariant reviews · {name} · retained history · {g['issues']} issues · "
                         f"{g['attempts']} attempts · {g['retries']} retries · {g['escalated']} escalated · "
                         f"{g['reported_tokens']:,} reported tokens ({g['partial_usage']} with incomplete usage) · "
                         f"{g['worker_s'] / 60:.1f} min measured in {g['timed']}/{g['jobs']} jobs · "
                         f"{g['verified']} verified · {g['reopened']} reopened · median to verification {time_label}.")
        for row in (overdue or held or replay)[:3]:
            lines.append(f"  - #{row['number']} · {row['owner']} · {row['next_action']}")
    return '\n'.join(lines) + '\n'


def due(last_posted, now):
    """True once per local day after DIGEST_HOUR."""
    return now.hour >= DIGEST_HOUR and last_posted != now.strftime('%Y-%m-%d')


def cutoff_iso(now):
    local_cutoff = (now.astimezone(timezone.utc) - timedelta(days=1)).astimezone()
    return local_cutoff.strftime('%Y-%m-%dT%H:%M:%S')
