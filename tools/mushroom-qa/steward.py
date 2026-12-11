#!/usr/bin/env python3
"""Fleet steward: pause native test lanes that stop producing new information, report why, relaunch on change.

Runs as a meta-supervisor worker every few minutes. It reads only each lane's result files and acts only
through the lane's pause file, GitHub issues and a one-line Codex queue notice. It never edits code or data.

One rule: every stretch of rig time has to buy new information. A run is new information when the current
release hasn't produced the same outcome in the last LOOKBACK:
  - a pass: its scenario and variation seed (an unseeded pass repeats itself);
  - a failure: its scenario and failure reason (IDs, numbers and paths stripped);
  - a blocked run (nothing was tested): only its reason, whatever the scenario.
Held runs (an operator or another driver took the rig) are ignored. When a lane has run at least MIN_RUNS times
over at least MIN_SPAN since its last new run, it is in a loop (fast or slow, the same rule):
  1. pause it (its pause file, marked as the steward's),
  2. open or update one GitHub issue with the evidence and queue the chief a one-line notice,
  3. relaunch it on new in-flight evidence, a code/config change or issue closure.

Once an hour a slow-brain review (spend-capped by the watcher's budget) reviews recent recorded runs
from unpaused lanes and files anything odd the rule can't see. It reports; only the rule pauses.

State: meta-supervisor/steward.json (also the heartbeat). Log: meta-supervisor/steward.log.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import urllib.request

REPO = 'alicon/minecraft-mods'
CODEX_APP = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
OWNER = 'mushroom-qa-steward'
LOOKBACK = 6 * 3600   # an outcome seen this recently is not news
HISTORY = 24 * 3600   # how far back the steward reads
MIN_RUNS = 4          # runs since the lane last learned anything...
MIN_SPAN = 15 * 60    # ...spread over at least this long
REVIEW_EVERY = 3600
# platform: (evidence folder, result file, pause file, install folder, epic)
LANES = {
    'Switch · Bedrock': ('switch-evidence', 'lane-result.json', 'switch-supervisor/paused', 'switch-supervisor', 216),
    'Mac · Bedrock': ('mac-bedrock/evidence', 'mac-bedrock-result.json', 'mac-bedrock/paused', 'mac-bedrock', 216),
    'Windows · Bedrock server': ('background-bedrock/evidence', 'result.json', 'background-bedrock/paused',
                                 'background-bedrock', 216),
}
PRODUCTION_PINS = {
    'Switch · Bedrock': 'production-switch-bedrock.json',
    'Mac · Bedrock': 'production-mac-bedrock.json',
    'Windows · Bedrock server': 'production-background-bedrock.json',
}
STATE_FILES = {'status.json', 'rotation.json', 'paused', 'config.before', 'supervisor.lock'}
NUMBER = re.compile(r'(?<![A-Za-z\d.-])[-+]?\d+(?:\.\d+)?')
IDENTIFIER = re.compile(r'[\w.-]*\d[\w.-]*')  # run IDs, timestamps, coordinates: anything with a digit in it
PATH = re.compile(r'(?:~|/)(?:[\w.\- ]+/)+[\w.\-]*')
SEED = re.compile(r'-s(\d+)$')


def normalize(reason):
    return re.sub(r'\s+', ' ', IDENTIFIER.sub('#', PATH.sub('<path>', str(reason or '')))).strip()[:160]


def stamp(value):
    try:
        return datetime.fromisoformat(str(value).replace('Z', '+00:00')).timestamp()
    except ValueError:
        return 0.0


def read_json(path):
    try:
        value = json.loads(path.read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def runs(home, lane, since):
    folder, name = LANES[lane][:2]
    out = []
    for path in (home / folder).glob(f'*/{name}'):
        try:
            if path.stat().st_mtime < since:
                continue
        except OSError:
            continue
        result = read_json(path)
        status = str(result.get('status') or '')
        at = stamp(result.get('finished_utc') or result.get('observed_at')) or path.stat().st_mtime
        if not status or status in ('running', 'held') or at < since:
            continue
        run = str(result.get('run') or path.parent.name)
        seed = result.get('seed') or (m.group(1) if (m := SEED.search(run)) else None)
        scenario = str(result.get('scenario_id') or result.get('scenario') or '?')
        if status in ('passed', 'pass'):
            key = (scenario, 'pass', str(seed))  # a new variation is information; an unseeded pass repeats itself
        elif status in ('failed', 'fail'):
            key = (scenario, status, normalize(result.get('reason')))  # the game was tested and failed this way
        else:
            key = ('*', status, normalize(result.get('reason')))  # blocked: nothing tested, only a new cause is news
        out.append({'at': at, 'run': run, 'key': key, 'status': status, 'scenario': scenario,
                    'reason': str(result.get('reason') or ''), 'folder': str(path.parent),
                    'revision': result.get('revision'), 'started': stamp(result.get('started_utc'))})
    return sorted(out, key=lambda row: row['at'])


def production_runs(home, lane, since):
    pin = read_json(home / 'releases' / PRODUCTION_PINS[lane])
    shipped_at = stamp(pin.get('at'))
    revisions = tuple(value for key in ('revision', 'rejoin_revision') if (value := pin.get(key)))
    return [
        row for row in runs(home, lane, max(since, shipped_at))
        if (row['started'] or row['at']) >= shipped_at
        and (not revisions or not row['revision'] or row['revision'] in revisions)
    ]


def novelty(history):
    """Mark each run new when its outcome key hadn't happened in the LOOKBACK before it."""
    for index, row in enumerate(history):
        row['new'] = not any(older['key'] == row['key'] and row['at'] - LOOKBACK <= older['at']
                             for older in history[:index])
    return history


def loop_verdict(history, now, after=0):
    """None, or why the lane has run MIN_RUNS times over MIN_SPAN since it last learned anything.

    Runs before `after` (the last relaunch) don't count toward a loop, so a relaunched lane gets a fresh chance."""
    novelty(history)
    tail = []
    for row in history:
        tail = [] if row['new'] else tail + [row]
    tail = [row for row in tail if row['at'] >= after]
    if len(tail) < MIN_RUNS or now - tail[0]['at'] < MIN_SPAN:
        return None
    counts = Counter(row['key'] for row in tail)
    return {'runs': len(tail), 'minutes': round((now - tail[0]['at']) / 60),
            'repeats': [{'scenario': k[0], 'status': k[1], 'detail': k[2], 'count': c} for k, c in counts.most_common(4)],
            'latest': tail[-1]['folder']}


def fingerprint(home, lane):
    """The lane's installed code and config, without its changing state files."""
    root = home / LANES[lane][3]
    digest = hashlib.sha256()
    for path in sorted([*root.glob('*'), *root.glob('source/*')]):
        if (path.is_file() and path.suffix in ('.py', '.json', '.ps1', '.sh', '.js', '.swift')
                and path.name not in STATE_FILES and not path.name.startswith('.') and path.stat().st_size < 4_000_000):
            digest.update(path.name.encode())
            digest.update(path.read_bytes())
    return digest.hexdigest()[:16]


class GitHub:
    def __init__(self, home):
        # Launchd cannot prompt an interactive Git credential helper.
        installed = home / 'hourly-review/gh'
        gh = installed if installed.is_file() else shutil.which('gh') or 'gh'
        auth = subprocess.run([gh, 'auth', 'token', '--hostname', 'github.com'],
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, check=True, timeout=15)
        self.token = auth.stdout.strip()
        if not self.token:
            raise ValueError('GitHub CLI returned no credentials')

    def call(self, path, data=None, method=None):
        request = urllib.request.Request('https://api.github.com' + path, method=method,
                                         data=json.dumps(data).encode() if data is not None else None,
                                         headers={'Authorization': 'Bearer ' + self.token,
                                                  'Accept': 'application/vnd.github+json'})
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)


def evidence(lane, verdict):
    lines = '\n'.join(f"- {r['count']}× `{r['scenario']}` {r['status']}: {r['detail'] or '(no reason)'}"
                      for r in verdict['repeats'])
    return (f"**{lane}** ran {verdict['runs']} times over {verdict['minutes']} min and none of it was new "
            f"information (each outcome had already happened in the last {LOOKBACK // 3600} h):\n\n{lines}\n\n"
            f"Latest evidence: `{verdict['latest']}`")


def report(github, lane, verdict, state, notify):
    entry = state.setdefault('lanes', {}).setdefault(lane, {})
    body = evidence(lane, verdict)
    issue = entry.get('issue')
    if github and issue:
        current = github.call(f'/repos/{REPO}/issues/{issue}')
        if current.get('state') == 'closed':
            github.call(f'/repos/{REPO}/issues/{issue}', {'state': 'open'}, 'PATCH')
        github.call(f'/repos/{REPO}/issues/{issue}/comments',
                    {'body': f'Looping again, so the steward paused the lane again.\n\n{body}\n\n_fleet steward_'})
    elif github:
        top = verdict['repeats'][0]
        created = github.call(f'/repos/{REPO}/issues', {
            'title': f"{lane} lane looped: {top['scenario']} {top['status']} ×{top['count']}"[:120],
            'body': (f"Parent: #{LANES[lane][4]} · filed by the fleet steward, which paused this lane.\n\n{body}\n\n"
                     f"The lane resumes when its installed code or config changes, an in-flight run contributes new "
                     f"evidence, or this issue is closed. If it loops again, the steward pauses it and reopens this issue.\n\n"
                     f"Steward lane: `{lane}`")})
        entry['issue'] = issue = created['number']
    if notify and issue:
        subprocess.run([shutil.which('codex') or CODEX_APP, 'queue', '--thread', notify, '--message',
                        f'Fleet steward paused the {lane} lane after repeated outcomes. See #{issue}. It resumes '
                        'on new evidence, a code/config change, or issue closure.', '--resume'],
                       capture_output=True, check=True, timeout=60)
    return issue


def step(home, now, github=None, notify=None, log=print):
    state = read_json(home / 'meta-supervisor/steward.json')
    lanes = state.setdefault('lanes', {})
    for lane, (_, _, pause_name, _, _) in LANES.items():
        entry = lanes.setdefault(lane, {})
        pause = home / pause_name
        ours = pause.is_file() and pause.read_text().startswith(OWNER)
        if entry.get('paused_at') and not ours:
            entry.pop('paused_at', None)  # someone else resumed or took it over
        if ours:
            closed = False
            if github and entry.get('issue'):
                try:
                    closed = github.call(f"/repos/{REPO}/issues/{entry['issue']}").get('state') == 'closed'
                except OSError:
                    pass
            resumed_because = None
            if fingerprint(home, lane) != entry.get('fingerprint'):
                resumed_because = 'code or config changed'
            elif closed:
                resumed_because = 'issue closed'
            elif entry.get('paused_at'):
                history = novelty(production_runs(home, lane, now - HISTORY))
                if any(row['new'] and row['at'] > entry['paused_at'] for row in history):
                    resumed_because = 'new evidence after pause'
            if resumed_because:
                pause.unlink(missing_ok=True)
                entry.update(resumed_at=now, resumed_because=resumed_because)
                entry.pop('paused_at', None)
                log(f"{lane}: relaunched ({entry['resumed_because']})")
            continue
        if pause.exists():
            continue  # paused by the owner or another tool: not ours to judge or resume
        history = production_runs(home, lane, now - HISTORY)
        verdict = loop_verdict(history, now, after=entry.get('resumed_at', 0))
        if verdict:
            reason = f"{OWNER}\npaused at {datetime.fromtimestamp(now, timezone.utc).isoformat(timespec='seconds')}: " \
                     f"{verdict['runs']} runs in {verdict['minutes']} min with no new information\n"
            try:
                with pause.open('x') as stream:
                    stream.write(reason)
            except FileExistsError:
                continue
            entry.update(paused_at=now, fingerprint=fingerprint(home, lane), verdict=verdict)
            try:
                entry['issue'] = report(github, lane, verdict, state, notify)
            except Exception as error:  # the pause stands even if GitHub is down
                log(f'{lane}: report failed: {error}')
            log(f"{lane}: paused, looped {verdict['runs']} runs / {verdict['minutes']} min (issue #{entry.get('issue')})")
    state['observed_at'] = datetime.fromtimestamp(now, timezone.utc).isoformat(timespec='seconds')
    write(home / 'meta-supervisor/steward.json', state)
    return state


def write(path, value):
    temporary = path.with_name('.' + path.name + '.tmp')
    temporary.write_text(json.dumps(value, indent=1))
    temporary.replace(path)


def review(home, now, state, github, log=print):
    """Hourly slow-brain look for anything odd the rule can't see. Reports only."""
    if now - state.get('reviewed_at', 0) < REVIEW_EVERY:
        return
    state['reviewed_at'] = now
    summary = {}
    receipts = {}
    for lane, (_, _, pause_name, _, _) in LANES.items():
        if (home / pause_name).exists():
            continue
        completed = production_runs(home, lane, now - REVIEW_EVERY)[-25:]
        if completed:
            summary[lane] = [{k: row[k] for k in ('run', 'status', 'scenario', 'reason')} for row in completed]
            receipts.update({(lane, row['run']): row for row in completed})
    if not summary:
        state['last_review'] = []
        return

    releases = sorted((home / 'releases').glob('watcher-*/source/tools/mushroom-watcher'), key=lambda p: p.stat().st_mtime)
    if not releases:
        return
    sys.path.insert(0, str(releases[-1]))
    import budget  # noqa: E402  (the watcher's daily spend cap)
    import watch  # noqa: E402
    content = [{'type': 'text', 'text': (
        'You oversee automated Minecraft QA test lanes for a mod about a Yorkie companion. Below is each lane\'s '
        'last hour of runs. Flag anything that looks wrong that a simple repeat counter would miss: wrong world '
        'or game mode, a test that passes without testing anything, impossible timings, or evidence that contradicts '
        'its verdict. Cite the exact run behind each finding. Reply JSON only: {"anomalies": [{"lane": '
        '"...", "run": "...", "what": "...", "why_it_matters": "...", "severity": "low|high"}]}\n\n'
        + json.dumps(summary, ensure_ascii=False))}]
    body = {'model': 'gpt-5', 'reasoning_effort': 'medium', 'response_format': {'type': 'json_object'},
            'messages': [{'role': 'user', 'content': content}]}
    try:
        key = watch.api_key(required=not (budget.via_agy('deep') or budget.via_codex('deep')))
        reply = budget.call(body, key, 180, 'deep')
        anomalies = json.loads(reply['choices'][0]['message']['content']).get('anomalies', [])
    except Exception as error:  # an unavailable brain must not stop the rule
        log(f'review skipped: {error}')
        return
    state['last_review'] = anomalies
    for item in anomalies:
        if not isinstance(item, dict) or item.get('severity') != 'high' or not github:
            continue
        lane, run = item.get('lane'), item.get('run')
        if not isinstance(lane, str) or not isinstance(run, str):
            continue
        row = receipts.pop((lane, run), None)
        if row is None:
            continue
        folder = Path(row['folder']).relative_to(home)
        receipt = folder / LANES[lane][1]
        github.call(f'/repos/{REPO}/issues', {
            'title': f"{lane}: {str(item.get('what'))[:90]}",
            'body': (f"Parent: #{LANES[lane][4]} · flagged by the fleet steward's hourly review.\n\n"
                     f"**What:** {item.get('what')}\n\n**Why it matters:** {item.get('why_it_matters')}\n\n"
                     f"QA receipt: `{receipt}`\n\nRecorded outcome: **{row['status']}**.")})
        log(f"review filed: {lane}: {item.get('what')}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--qa-home', type=Path, default=Path.home() / 'Library/Application Support/MushroomQA')
    parser.add_argument('--dry-run', action='store_true', help='report verdicts without pausing or filing')
    parser.add_argument('--notify-thread', default=None)
    args = parser.parse_args()
    home = args.qa_home
    now = time.time()
    if args.dry_run:
        for lane in LANES:
            print(lane, json.dumps(loop_verdict(production_runs(home, lane, now - HISTORY), now)))
        return 0

    config = read_json(home / 'meta-supervisor/steward-config.json')
    notify = args.notify_thread or config.get('notify_thread')
    logfile = (home / 'meta-supervisor/steward.log').open('a')

    def log(line):
        logfile.write(f"{datetime.now(timezone.utc).isoformat(timespec='seconds')} {line}\n")
        logfile.flush()

    try:
        github = GitHub(home)
    except Exception as error:  # still pause without GitHub
        github = None
        log(f'GitHub unavailable: {error}')
    state = step(home, now, github, notify, log)
    if config.get('review', True):
        review(home, now, state, github, log)
        write(home / 'meta-supervisor/steward.json', state)
    return 0


if __name__ == '__main__':
    sys.exit(main())
