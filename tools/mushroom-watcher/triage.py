#!/usr/bin/env python3
"""Turn failures that keep happening into GitHub issues under epic #191, as soon as they repeat.

  triage.py [--every 300] [--dry-run] [--notify-thread <codex thread id>]

Sleep (sleep.py) turns games into lessons for the bot's brains. This turns them into work for the people and
agents who fix the harness. Every cycle it reads the benchmark result files (both hosts write them), groups failed
runs from the last WINDOW by their failure reason (numbers stripped, so "at 12, 64" and "at 80, 70" match), and when
a reason has failed at least REPEATS runs it makes sure an issue tracks it:

- an open issue already tracks it (the triage key is in its body, or its text names the failure): add the new
  counts to it once they have doubled;
- an issue tracked it but was closed and the failure is still happening since: reopen it with the evidence;
- otherwise file a new issue under #191 and, with --notify-thread, queue Sol a one-line notice.

Plain code errors (a name that's not defined, a type error, a harness failure) come first, then the most frequent.
At most MAX_OPEN issues it filed are open at once, so the backlog stays something Sol can work through. Held-out
runs are never read, so their seeds can't leak into an issue.

State lives in QA_HOME/brain/triage.json.
"""
import argparse
import fcntl
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sleep import QA_HOME, load, save  # noqa: E402

REPO = 'alicon/minecraft-mods'
EPIC = 191
WINDOW = 6 * 3600   # seconds of runs considered
STALL_SECONDS = 3600
STATUS_MAX_AGE = 120
BEDROCK_LANES = ('Switch · Bedrock', 'Mac · Bedrock', 'Windows · Bedrock server')
BLOCKED_LANE_STATES = {'awaiting_driver', 'blocked', 'cooldown', 'stale'}
REPEATS = 3         # failed runs before it's a pattern
MAX_OPEN = 8        # open issues this job filed, at most
MAX_NEW = 2         # new issues per cycle, at most
CODE_ERROR = re.compile(r'is not defined|TypeError|ReferenceError|SyntaxError|KeyError|AttributeError|'
                        r'CalledProcessError|Traceback|cannot read propert', re.I)
NUMBER = re.compile(r'(?<![A-Za-z\d.-])[-+]?\d+(?:\.\d+)?')
PATH = re.compile(r'(?:~|/)(?:[\w.\- ]+/)+[\w.\-]*')
COMMAND = re.compile(r"'\[[^\]]*\]'")


def normalize(reason):
    """The failure reason without the parts that change from run to run."""
    text = COMMAND.sub('<command>', str(reason))
    text = PATH.sub('<path>', text)
    text = NUMBER.sub('#', text)
    return re.sub(r'\s+', ' ', text).strip()[:200]


def key_of(reason):
    return hashlib.sha256(normalize(reason).encode()).hexdigest()[:10]


def finished(stamp):
    try:
        return datetime.fromisoformat(str(stamp).replace('Z', '+00:00')).timestamp()
    except ValueError:
        return 0.0


OWNER_DEATH = 'ExpeditionOwnerDeath [Error]: The Survival player died and needs to recover before continuing'
SERVER_OWNER = re.compile(r'^(?:\[[\d:]+\] )?\[Server thread/INFO\] (?:\(Minecraft\) )?Player0 (.*)$')
CAUSES = (
    ('fell from a high place', 'fall'), ('hit the ground too hard', 'fall'),
    ('drowned', 'drowning'), ('tried to swim in lava', 'lava'),
    ('burned to death', 'fire'), ('went up in flames', 'fire'),
    ('was blown up by Creeper', 'Creeper explosion'), ('was slain by Enderman', 'Enderman melee'),
    ('was shot by Skeleton', 'Skeleton projectile'), ('was slain by Zombie', 'Zombie melee'),
    ('was killed by Ender Dragon using magic', 'dragon magic'),
    ('was killed by magic', 'magic'), ('was fireballed by Blaze', 'Blaze fireball'),
    ('suffocated in a wall', 'suffocation'), ('fell out of the world', 'void'),
)


def failure_reason(run):
    """Keep the score untouched. Only split generic deaths with a native server receipt."""
    reason = str(run['category'])
    if reason != OWNER_DEATH or run.get('outcome') != 'fail-bot' or not run.get('report'):
        return reason
    try:
        with (Path(run['report']) / 'game.log').open('rb') as log:
            log.seek(0, os.SEEK_END)
            log.seek(max(0, log.tell() - 512 * 1024))
            lines = log.read().decode(errors='replace').splitlines()
    except (OSError, TypeError, ValueError):
        return reason
    for line in reversed(lines):
        match = SERVER_OWNER.fullmatch(line)
        if not match:
            continue
        message = match[1]
        if message.startswith(('lost connection:', 'left the game')):
            continue
        for prefix, cause in CAUSES:
            if message == prefix or message.startswith(prefix + ' '):
                return f'Survival player death from {cause}'
        # An unrecognized latest event is not evidence for an earlier death.
        break
    return reason


def failed_runs(results, now, window=WINDOW):
    """Failed runs from result files finished in the window: dicts with reason, rung, host, revision, report."""
    out = []
    for path in results:
        try:
            if now - path.stat().st_mtime > window:
                continue
            result = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        at = finished(result.get('finished_at'))
        if now - at > window:
            continue
        for rung, segment in (result.get('segments') or {}).items():
            for run in segment.get('runs') or []:
                if not isinstance(run, dict) or run.get('outcome') in (None, 'pass') or not run.get('category'):
                    continue
                if 'held-out' in str(run.get('report', '')) or run.get('origin') == 'held-out':
                    continue
                out.append({'reason': failure_reason(run), 'outcome': run.get('outcome'), 'rung': rung,
                            'host': run.get('host') or result.get('platform'), 'revision': result.get('revision'),
                            'report': str(run.get('report', '')), 'at': at})
    return out


def patterns(runs, repeats=REPEATS):
    """Reasons that failed at least `repeats` distinct runs, plain code errors first, then the most frequent."""
    groups = defaultdict(dict)
    for run in runs:
        groups[key_of(run['reason'])][run['report'] or id(run)] = run
    found = [(key, list(by_report.values())) for key, by_report in groups.items() if len(by_report) >= repeats]
    return sorted(found, key=lambda item: (not is_code_error(item[1]), -len(item[1])))


def coverage_stalls(home, now):
    """A long loss of coverage can occur without a single terminal test receipt."""
    meta = home / 'meta-supervisor'
    status = load(meta / 'status.json', {})
    observed = finished(status.get('observed_at'))
    if status.get('paused') or not 0 <= now - observed <= STATUS_MAX_AGE:
        return
    progress = load(meta / 'incidents.json', {}).get('progress', {})
    for lane in BEDROCK_LANES:
        heartbeat = (status.get('lanes') or {}).get(lane, {})
        since = progress.get(f'{lane}|no-native-play')
        reason = heartbeat.get('reason')
        if (heartbeat.get('state') in BLOCKED_LANE_STATES and isinstance(reason, str) and reason
                and isinstance(since, (int, float)) and 0 < since <= observed - STALL_SECONDS):
            yield {'coverage': True, 'host': lane, 'reason': reason, 'outcome': 'fail-harness',
                   'at': observed, 'since': since, 'state': heartbeat['state'],
                   'report': 'meta-supervisor/status.json'}


def is_code_error(runs):
    return any(CODE_ERROR.search(run['reason']) or run['outcome'] == 'fail-harness' for run in runs)


def evidence(runs):
    if runs[0].get('coverage'):
        stall = runs[0]
        stamp = lambda value: datetime.fromtimestamp(value).astimezone().isoformat(timespec='seconds')
        return (f"**{stall['host']}** was `{stall['state']}` after at least "
                f"{int((stall['at'] - stall['since']) / 60)} minutes without verified native play.\n\n"
                f"- Last covered or first observed without coverage: {stamp(stall['since'])}\n"
                f"- Supervisor observation: {stamp(stall['at'])}\n"
                f"- Lane status: `{stall['report']}`\n"
                f"- Reason: {normalize(stall['reason'])}")
    by_rung, by_host, by_revision = defaultdict(int), defaultdict(int), defaultdict(int)
    for run in runs:
        by_rung[run['rung']] += 1
        by_host[run['host']] += 1
        by_revision[str(run['revision'])[:8]] += 1
    show = lambda counts: ', '.join(f'{name} ×{count}' for name, count in sorted(counts.items(), key=lambda c: -c[1]))
    latest = sorted(runs, key=lambda run: -run['at'])[:5]
    reports = '\n'.join(f"- `{run['host']}` {run['rung']} · {Path(run['report']).parent.name}/{Path(run['report']).name}"
                        for run in latest)
    return (f'**{len(runs)} failed runs** in the last {WINDOW // 3600} h.\n\n'
            f'- Rungs: {show(by_rung)}\n- Hosts: {show(by_host)}\n- Revisions: {show(by_revision)}\n'
            f"- Outcome: {', '.join(sorted({run['outcome'] for run in runs}))}\n\nLatest reports:\n{reports}")


class GitHub:
    def __init__(self, home=QA_HOME):
        installed = home / 'hourly-review/gh'
        if installed.is_file():
            auth = subprocess.run([installed, 'auth', 'token', '--hostname', 'github.com'],
                                  stdin=subprocess.DEVNULL, capture_output=True, text=True, check=True, timeout=15)
            self.token = auth.stdout.strip()
            if not self.token:
                raise ValueError('GitHub CLI returned no credentials')
            return
        fill = subprocess.run(['git', 'credential', 'fill'], input='protocol=https\nhost=github.com\n\n',
                              capture_output=True, text=True, cwd=Path(__file__).resolve().parent, check=True)
        self.token = next(line.split('=', 1)[1] for line in fill.stdout.splitlines() if line.startswith('password='))

    def call(self, path, data=None, method=None):
        request = urllib.request.Request('https://api.github.com' + path, method=method,
                                         data=json.dumps(data).encode() if data is not None else None,
                                         headers={'Authorization': 'Bearer ' + self.token,
                                                  'Accept': 'application/vnd.github+json'})
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)

    def open_issues(self, pages=5):
        """Open issues (not pull requests), newest first. The search API's 30-a-minute limit is too tight to share."""
        issues = []
        for page in range(1, pages + 1):
            batch = self.call(f'/repos/{REPO}/issues?state=open&per_page=100&page={page}')
            issues += [issue for issue in batch if 'pull_request' not in issue]
            if len(batch) < 100:
                break
        return issues


def tracking(issues, key, reason=''):
    """The open issue that already tracks this failure: its triage key, or the failure's phrase, in its text."""
    words = phrase(reason).lower()
    for issue in issues:
        text = f"{issue.get('title', '')}\n{issue.get('body') or ''}".lower()
        if key in text or (len(words) >= 20 and words in ' '.join(re.sub(r'[^\w\s’\']', ' ', text).split())):
            return issue
    return None


def phrase(reason):
    """A short distinctive phrase from the reason to look for in existing issues."""
    words = re.sub(r'^[\w.]*(Error|Exception)?\s*(\[[A-Z_]+\])?:?\s*', '', normalize(reason)).replace('#', ' ')
    words = re.sub(r'[^\w\s’\']', ' ', words).split()
    return ' '.join(words[:8])


def title_for(reason, runs):
    if runs[0].get('coverage'):
        return f"{runs[0]['host']} coverage stalled: {normalize(reason)[:84]}"
    short = re.sub(r'^[\w.]*(Error|Exception)?\s*(\[[A-Z_]+\])?:\s*', '', normalize(reason)).strip()
    rungs = sorted({run['rung'] for run in runs})
    return f"Recurring failure: {short[:90]} ({len(runs)} runs, {', '.join(rungs[:2])}{'…' if len(rungs) > 2 else ''})"


def coverage_lane(issue):
    """Recognize only the coverage issues emitted by this job, including old reason-based keys."""
    if not re.search(r'^Triage key: `[0-9a-f]{10}`$', issue.get('body') or '', re.M):
        return None
    return next((lane for lane in BEDROCK_LANES
                 if issue.get('title', '').startswith(f'{lane} coverage stalled: ')), None)


def initial_observation(entry, issue):
    """A migrated ticket already describes the observation in its body."""
    if 'since' in entry:
        return
    body = issue.get('body') or ''
    start = re.search(r'^- Last covered or first observed without coverage: (.+)$', body, re.M)
    reason = re.search(r'^- Reason: (.+)$', body, re.M)
    if start and reason and (since := finished(start.group(1))) > 0:
        entry.update(since=since, symptoms=[key_of(reason.group(1))])


def coverage_key(lane):
    return key_of(f'{lane} coverage')


def coverage_entry(filed, issues, stall):
    """Follow one lane through changes in the reported blocker, even after losing local state."""
    lane = stall['host']
    key = coverage_key(lane)
    old = key_of(f"{lane} coverage {stall['reason']}")
    if key not in filed and old in filed:
        filed[key] = filed.pop(old)
    entry = filed.get(key)
    if not entry or entry.get('state') != 'open':
        issue = tracking(issues, key) or next((item for item in issues if coverage_lane(item) == lane), None)
        if issue:
            entry = filed[key] = {'issue': issue['number'], 'state': 'open', 'counted': 1, 'mine': True}
            initial_observation(entry, issue)
    return entry


def note_coverage(entry, stall, github):
    """Keep one observation of each normalized symptom per uninterrupted gap."""
    symptom = key_of(stall['reason'])
    seen = entry.get('symptoms', []) if entry.get('since') == stall['since'] else []
    if symptom in seen:
        return False
    if github:
        github.call(f"/repos/{REPO}/issues/{entry['issue']}/comments",
                    {'body': f"Coverage update.\n\n{evidence([stall])}\n\n_triage.py (#428)_"})
    entry.update(since=stall['since'], symptoms=seen + [symptom])
    return True


def triage_once(github, state, now, results, dry_run=False, notify=None, *, stalls=()):
    found = [(coverage_key(stall['host']), [stall]) for stall in stalls]
    found.extend(patterns(failed_runs(results, now)))
    filed = state.setdefault('filed', {})
    issues = github.open_issues() if github and not dry_run and found else []
    new = 0
    actions = []
    open_mine = sum(1 for entry in filed.values() if entry.get('state') == 'open' and entry.get('mine'))
    for key, runs in found:
        reason = runs[0]['reason']
        coverage = runs[0].get('coverage')
        entry = coverage_entry(filed, issues, runs[0]) if coverage else filed.get(key)
        if entry is None and not coverage and (issue := tracking(issues, key, reason)):
            entry = filed[key] = {'issue': issue['number'], 'state': 'open', 'counted': len(runs)}
            actions.append(f"#{issue['number']} already tracks {key}")
        if entry and entry.get('state') == 'open':
            if coverage:
                if github and not dry_run and note_coverage(entry, runs[0], github):
                    actions.append(f"#{entry['issue']} updated with a new coverage observation")
            elif len(runs) >= 2 * entry.get('counted', 1) and github and not dry_run:
                github.call(f"/repos/{REPO}/issues/{entry['issue']}/comments",
                            {'body': f'Still happening, and more often.\n\n{evidence(runs)}\n\n_triage.py (#428)_'})
                entry['counted'] = len(runs)
                actions.append(f"#{entry['issue']} updated: {len(runs)} runs")
            continue
        if entry and entry.get('state') == 'closed':
            since = [run for run in runs if run.get('since', run['at']) > entry.get('closed_at', 0)]
            if len(since) >= (1 if coverage else REPEATS):
                detail = 'a new coverage gap' if coverage else f'{len(since)} runs since it closed'
                actions.append(f"reopen #{entry['issue']}: {detail}")
                if github and not dry_run:
                    github.call(f"/repos/{REPO}/issues/{entry['issue']}", {'state': 'open'}, 'PATCH')
                    github.call(f"/repos/{REPO}/issues/{entry['issue']}/comments",
                                {'body': f'Reopened: still failing since this closed.\n\n{evidence(since)}\n\n_triage.py (#428)_'})
                    entry.update(state='open', counted=len(since))
                    if coverage:
                        note_coverage(entry, runs[0], None)
            continue
        if new >= MAX_NEW or open_mine >= MAX_OPEN:
            continue
        title = title_for(reason, runs)
        actions.append(f'file: {title}')
        new += 1
        open_mine += 1
        if not github or dry_run:
            continue
        trigger = 'a Bedrock lane missed its native coverage deadline' if coverage else 'this failure keeps repeating'
        body = (f'Parent: #{EPIC} · filed automatically by the findings-to-tickets job (#428) because {trigger}.'
                f'\n\n**Failure:** `{normalize(reason)}`\n\n{evidence(runs)}\n\nTriage key: `{key}`')
        issue = github.call(f'/repos/{REPO}/issues', {'title': title, 'body': body})
        filed[key] = {'issue': issue['number'], 'state': 'open', 'counted': len(runs), 'mine': True}
        if coverage:
            note_coverage(filed[key], runs[0], None)
        if notify:
            detail = 'a prolonged Bedrock coverage gap' if coverage else f'a failure repeating across {len(runs)} runs'
            subprocess.run(['codex', 'queue', '--thread', notify, '--message',
                            f"Relayed by Claude (Claude Code) triage job: new ticket #{issue['number']} "
                            f"under #191, {detail}. Fit it into your priority order."],
                           capture_output=True, timeout=60)
    return actions


def refresh(github, state):
    """Learn which tracked issues were closed or reopened by someone else."""
    filed = state.get('filed', {})
    coverage = defaultdict(list)
    for key, entry in list(filed.items()):
        try:
            issue = github.call(f"/repos/{REPO}/issues/{entry['issue']}")
        except urllib.error.HTTPError:
            continue
        entry['state'] = issue['state']
        if issue.get('closed_at'):
            entry['closed_at'] = finished(issue['closed_at'])
        lane = coverage_lane(issue)
        if lane:
            initial_observation(entry, issue)
            coverage[coverage_key(lane)].append(key)
    # A lane could have several old tickets. Prefer a live one or respect the latest closure.
    for canonical, keys in coverage.items():
        if canonical in filed and canonical not in keys:
            continue  # incomplete refresh
        entries = [filed.pop(key) for key in keys]
        filed[canonical] = max(entries, key=lambda row: (
            row['state'] == 'open', row.get('closed_at', 0) if row['state'] == 'closed' else 0, row['issue']))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--every', type=float, default=0, help='check again every N seconds (0: once)')
    parser.add_argument('--dry-run', action='store_true', help='print what it would file, change nothing')
    parser.add_argument('--notify-thread', help='codex thread to queue a one-line notice to for each new issue')
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('--coverage-only', action='store_true', help='check prolonged Bedrock coverage gaps')
    args = parser.parse_args()
    home = args.qa_home
    state_path = home / 'brain/triage.json'
    while True:
        now = time.time()
        stalls = list(coverage_stalls(home, now))
        results = [] if args.coverage_only else list((home / 'bench/results').glob('*/*.json'))
        if args.dry_run:
            actions = triage_once(None, load(state_path, {}), now, results, True, stalls=stalls)
        elif stalls or results:
            state_path.parent.mkdir(parents=True, exist_ok=True)
            with state_path.with_suffix('.lock').open('a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                state = load(state_path, {})
                actions = []
                try:
                    github = GitHub(home)
                    refresh(github, state)
                    actions = triage_once(github, state, now, results, notify=args.notify_thread, stalls=stalls)
                except Exception as error:  # one bad cycle shouldn't stop the next
                    print(f'triage error: {error}', file=sys.stderr, flush=True)
                finally:
                    save(state_path, state)
        else:
            actions = []
        for line in actions:
            print(f"{time.strftime('%H:%M:%S')} {line}", flush=True)
        if not args.every:
            return 0
        time.sleep(args.every)


if __name__ == '__main__':
    sys.exit(main())
