"""Daily owner digest (#881): one short comment on #699 with what the loop did in the last 24 hours.

Posted by the tight loop once a day after DIGEST_HOUR local time. GitHub notifies the owner; no new channel (#211).
"""
import json
import time
from datetime import datetime, timedelta, timezone

DIGEST_HOUR = 8
NOELLE_TARGET = 0.65


def since(rows, cutoff):
    return [r for r in rows if r.get('at', '') >= cutoff]


def compose(rows, merged, bugs_opened, bugs_closed, plateaus, now):
    """Markdown digest from the tight-loop ledger rows (last 24 h) and GitHub lists of {number,title}."""
    trials = [r for r in rows if r.get('event') == 'trial']
    noelle = [r for r in trials if '/bench/creative/' in r.get('trial', '')]
    failed = [r for r in trials if r.get('status') not in ('finished', 'passed')]
    share = len(noelle) / len(trials) if trials else 0
    passes = {}
    for r in trials:
        ok, total = passes.get(r['rung'], (0, 0))
        passes[r['rung']] = (ok + (r.get('status') in ('finished', 'passed')), total + 1)
    worst = sorted((ok / total, rung, ok, total) for rung, (ok, total) in passes.items() if total >= 2)[:5]
    lines = [f'## Mushroom daily digest · {now:%a %b %d}',
             f'- **{len(trials)} trials**, {len(failed)} failed. Noelle scenarios **{share:.0%}** of trials (target {NOELLE_TARGET:.0%}).',
             f'- **{len(merged)} PRs merged**' + (': ' + ', '.join(f'#{p["number"]}' for p in merged[:15]) if merged else ''),
             f'- Mushroom bugs: **{len(bugs_opened)} new**, **{len(bugs_closed)} fixed**'
             + (' · new: ' + '; '.join(f'#{b["number"]} {b["title"].removeprefix("Mushroom ")}' for b in bugs_opened[:5])
                if bugs_opened else ''),
             '- Plateaus (deep investigation, no small patches): ' + (', '.join(plateaus) if plateaus else 'none'),
             '- Weakest rungs: ' + (', '.join(f'{rung} {ok}/{total}' for _, rung, ok, total in worst) if worst else 'n/a'),
             '- Needs you: nothing, unless something above looks wrong.']
    return '\n'.join(lines) + '\n'


def due(last_posted, now):
    """True once per local day after DIGEST_HOUR."""
    return now.hour >= DIGEST_HOUR and last_posted != now.strftime('%Y-%m-%d')


def cutoff_iso(now):
    return (now - timedelta(days=1)).strftime('%Y-%m-%dT%H:%M:%S')
