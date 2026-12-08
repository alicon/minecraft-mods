#!/usr/bin/env python3
"""The tight loop: watch every finished trial, and send each one worth a look to its own headless Claude worker.

A worker reads the trial the way the chief of staff does (contact sheet first, then the logs), fixes what a player
would plainly do differently with one general rule, runs the harness tests, opens a PR and merges it when CI is
green. Merged main goes live through the existing release promotion. Workers run in parallel, one per rung at a
time, each in its own git worktree, so two never chase the same failure.

Runs under launchd (com.alicon.mushroom-tight-loop, KeepAlive), so it survives reboots and needs no open session.
State lives in ~/Library/Application Support/MushroomQA/tight-loop:
  seen.txt        trial dirs already handled (one per line)
  ledger.jsonl    one line per trial decision and per worker result
  workers/        one log per worker run
  PAUSE           create this file to stop dispatching new workers
The strategy (../strategy.json, set from the Mushroom QA menu) picks one worker at a time or the whole fleet.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

HOME = Path.home()
QA = HOME / 'Library/Application Support/MushroomQA'
RUNS = QA / 'bench/runs'
STATE = QA / 'tight-loop'
HERE = Path(__file__).resolve().parent
REPO = Path(os.environ.get('TIGHT_LOOP_REPO', HOME / 'Documents/Codex/tight-loop/repo'))
WORKTREES = Path(os.environ.get('TIGHT_LOOP_WORKTREES', HOME / 'Documents/Codex/tight-loop/workers'))
CLAUDE = Path(os.environ.get('TIGHT_LOOP_CLAUDE', HOME / '.local/bin/claude'))
GH_DIR = HOME / 'Documents/Codex/2026-11-24/yo/work/github-cli/gh_2.105.0_macOS_arm64/bin'
NODE_DIR = QA / 'mac-runtime/bin'
STRATEGY_FILE = QA / 'strategy.json'
# Strategies the menu bar app offers (Settings > Strategy). Each maps to how many fix workers run at once.
STRATEGIES = {'off': 0, 'tight-loop-one': 1, 'tight-loop-fleet': int(os.environ.get('TIGHT_LOOP_FLEET_WORKERS', '4'))}
DEFAULT_STRATEGY = 'tight-loop-one'
MAX_WORKERS = max(STRATEGIES.values())
WORKER_TIMEOUT_S = 100 * 60
SLOW_SPAN_S = 300
DONE = {'finished', 'failed', 'passed', 'interrupted', 'blocked'}
FAILED = {'failed', 'blocked', 'interrupted'}
SLOW_FINDINGS = {'hollow-arrival'}


def trial_parts(trial: Path):
    """(revision, rung, id) from .../runs/<revision>/<rung>/<seed>/<stamp>/expedition-survival.<id>."""
    parts = trial.parts
    try:
        at = parts.index('runs')
        return parts[at + 1], parts[at + 2], trial.name.rsplit('.', 1)[-1]
    except (ValueError, IndexError):
        return None, None, trial.name


def parse_review(line: str):
    """Numbers out of review_trial.sh's line: span, trap and circ seconds, the findings and the error."""
    out = {}
    for key in ('span', 'trap', 'circ'):
        found = re.search(rf'\b{key}\s+(\d+)', line)
        out[key] = int(found.group(1)) if found else 0
    findings = re.search(r'fr\s+\d+\s+([^|]*)\|', line)
    out['findings'] = [f for f in re.split(r'[;\s]+', findings.group(1).strip()) if f] if findings else []
    error = line.split('|')[1].strip() if line.count('|') >= 2 else ''
    out['error'] = '' if error == 'no error' else error
    sheet = re.search(r'sheet: (.+)$', line)
    out['sheet'] = sheet.group(1).strip() if sheet and sheet.group(1).strip() != 'none' else ''
    return out


def worth_a_look(status: str, review: dict):
    """Why a trial deserves a worker, or None. Failures always; passes only when plainly slow or stuck."""
    if status in FAILED:
        return 'failed'
    if review.get('span', 0) >= SLOW_SPAN_S:
        return 'slow'
    if review.get('trap', 0) >= 90 or review.get('circ', 0) >= 90:
        return 'stuck'
    if SLOW_FINDINGS & set(review.get('findings', [])):
        return 'hollow'
    return None


def pick_next(queue, busy_rungs, now, max_age_s=6 * 3600):
    """The oldest queued trial whose rung has no worker on it; drops entries too old to matter."""
    fresh = [item for item in queue if now - item['queued'] <= max_age_s]
    for item in fresh:
        if item['rung'] not in busy_rungs:
            return item, [other for other in fresh if other is not item]
    return None, fresh


def read_strategy(path=STRATEGY_FILE):
    """The strategy name and its worker count; unknown or missing falls back to one at a time."""
    try:
        name = json.loads(Path(path).read_text()).get('strategy', DEFAULT_STRATEGY)
    except (OSError, ValueError, AttributeError):
        name = DEFAULT_STRATEGY
    if name not in STRATEGIES:
        name = DEFAULT_STRATEGY
    return name, STRATEGIES[name]


def worker_prompt(item, worktree: Path):
    trial = item['trial']
    return f"""You are a tight-loop worker for the Mushroom QA project (epic #191, repo alicon/minecraft-mods).
Operating stance: ~/.claude/CLAUDE.md and AGENTS.md "Operating mode for #191". Full authority in scope; fix, don't ask.

One trial needs a look ({item['why']}): {trial}
Rung: {item['rung']}. Build: {item['revision']}. Review line: {item['review_line']}
Contact sheet: {item.get('sheet') or 'none'}

Do this:
1. Read the contact sheet image first (Read tool) and say in one line what the player and Mushroom were doing.
   Then read playtest.log, controller.log and actions.jsonl in the trial dir. Surveys are gzip members in
   surveys.jsonl.gz at the {{offset,length}} a get_blocks result names. Find the exact moment it went wrong.
2. Check for duplicates before writing code: `gh pr list -R alicon/minecraft-mods --state open` and
   `gh issue list -R alicon/minecraft-mods --state open --search "<key words>"`. Another worker may own it.
3. If a player would plainly do something different: fix it with ONE simple general rule (no special cases), in
   your worktree {worktree}: `git fetch -q && git checkout -q -B tl/{item['id']} origin/main`. Code lives in
   tools/playtest-harness/src. Add a small test from the trial's real numbers. Run the full harness suite from
   tools/playtest-harness: `node --test src/*.test.js` and keep it at 0 failures. Comment the rule with the trial id.
   Commit (end the message with: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>), push, open a PR whose
   body starts "Part of #191." and ends with "🤖 Generated with [Claude Code](https://claude.com/claude-code)".
   Wait for checks (`gh pr checks <n> --watch`). A failed 1.21.x build job is a known flake: rerun it once with
   `gh run rerun <run> --failed`. Never rerun a harness failure; fix it. Merge with `gh pr merge <n> --merge` when green.
4. If the cause is unclear or the fix is big: add the evidence to a matching open issue, or file a new one with
   "Part of #191." and the trial id. Don't guess at a fix.
5. A slow pass with nothing a player would do differently needs nothing. Say so.

Never touch release pins, launchd agents or other workers' branches. Don't restart #301 rounds.
End with exactly one line: RESULT: <merged #N | pr #N | issue #N | nothing> - <one plain sentence>"""


class Loop:
    def __init__(self):
        STATE.mkdir(parents=True, exist_ok=True)
        (STATE / 'workers').mkdir(exist_ok=True)
        self.seen_file = STATE / 'seen.txt'
        self.seen = set(self.seen_file.read_text().split('\n')) if self.seen_file.exists() else set()
        self.queue = []
        self.workers = {}  # slot -> dict(proc, item, log, started)
        self.strategy = read_strategy()[0]

    def log(self, **entry):
        entry['at'] = time.strftime('%Y-%m-%dT%H:%M:%S')
        with open(STATE / 'ledger.jsonl', 'a') as ledger:
            ledger.write(json.dumps(entry) + '\n')

    def mark(self, trial):
        self.seen.add(str(trial))
        with open(self.seen_file, 'a') as seen:
            seen.write(f'{trial}\n')

    def scan(self):
        now = time.time()
        for trial in RUNS.glob('*/*/*/*/expedition-survival.*'):
            key = str(trial)
            if key in self.seen:
                continue
            try:
                if now - trial.stat().st_mtime > 24 * 3600:
                    self.mark(trial)
                    continue
                status = (trial / 'status').read_text().strip()
            except OSError:
                continue
            if status not in DONE:
                continue
            self.mark(trial)
            review_line = self.review(trial)
            review = parse_review(review_line)
            revision, rung, ident = trial_parts(trial)
            why = worth_a_look(status, review)
            self.log(event='trial', trial=key, id=ident, rung=rung, revision=revision, status=status,
                     why=why, review=review_line)
            if why:
                self.queue.append(dict(trial=key, id=ident, rung=rung, revision=revision, why=why,
                                       review_line=review_line, sheet=review['sheet'], queued=now))

    def review(self, trial):
        try:
            result = subprocess.run(['/bin/zsh', str(HERE / 'review_trial.sh'), str(trial)],
                                    capture_output=True, text=True, timeout=180)
            return (result.stdout.strip().splitlines() or [''])[-1]
        except (subprocess.SubprocessError, OSError) as error:
            return f'REVIEW failed {error}'

    def reap(self):
        for slot, worker in list(self.workers.items()):
            code = worker['proc'].poll()
            overdue = time.time() - worker['started'] > WORKER_TIMEOUT_S
            if code is None and not overdue:
                continue
            if code is None:
                worker['proc'].kill()
                code = 'timeout'
            worker['handle'].close()
            tail = Path(worker['log']).read_text(errors='replace').strip().splitlines()[-40:]
            result = next((line for line in reversed(tail) if line.startswith('RESULT:')), 'RESULT: none reported')
            self.log(event='worker', slot=slot, id=worker['item']['id'], rung=worker['item']['rung'],
                     exit=code, result=result, log=worker['log'], minutes=round((time.time() - worker['started']) / 60))
            del self.workers[slot]

    def ensure_repo(self):
        if not (REPO / '.git').exists():
            REPO.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run([str(GH_DIR / 'gh'), 'repo', 'clone', 'alicon/minecraft-mods', str(REPO)], check=True)

    def worktree(self, slot):
        path = WORKTREES / f'w{slot}'
        if not (path / '.git').exists():
            WORKTREES.mkdir(parents=True, exist_ok=True)
            subprocess.run(['git', '-C', str(REPO), 'fetch', '-q'], check=True)
            subprocess.run(['git', '-C', str(REPO), 'worktree', 'add', '-f', '--detach', str(path), 'origin/main'],
                           check=True)
        return path

    def dispatch(self):
        if (STATE / 'PAUSE').exists():
            return
        self.strategy, limit = read_strategy()
        while len(self.workers) < limit:
            busy = {worker['item']['rung'] for worker in self.workers.values()}
            item, self.queue = pick_next(self.queue, busy, time.time())
            if not item:
                return
            slot = next(n for n in range(MAX_WORKERS) if n not in self.workers)
            self.ensure_repo()
            tree = self.worktree(slot)
            log = STATE / 'workers' / f"{time.strftime('%Y%m%dT%H%M%S')}-{item['id']}.log"
            handle = open(log, 'w')
            env = dict(os.environ, PATH=f"{GH_DIR}:{NODE_DIR}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
            proc = subprocess.Popen([str(CLAUDE), '-p', worker_prompt(item, tree), '--dangerously-skip-permissions',
                                     '--add-dir', str(Path(item['trial'])), '--add-dir', str(QA)],
                                    cwd=tree, stdout=handle, stderr=subprocess.STDOUT, env=env)
            self.workers[slot] = dict(proc=proc, item=item, log=str(log), handle=handle, started=time.time())
            self.log(event='dispatch', slot=slot, id=item['id'], rung=item['rung'], why=item['why'], log=str(log))

    def heartbeat(self):
        (STATE / 'heartbeat.json').write_text(json.dumps(dict(
            at=time.strftime('%Y-%m-%dT%H:%M:%S'), strategy=self.strategy, queued=len(self.queue),
            workers={slot: w['item']['id'] for slot, w in self.workers.items()})))

    def run(self):
        while True:
            try:
                self.reap()
                self.scan()
                self.dispatch()
                self.heartbeat()
            except Exception as error:  # keep the loop alive; launchd restarts us if we die anyway
                self.log(event='error', error=repr(error))
            time.sleep(15)


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == 'once':
        loop = Loop()
        loop.scan()
        print(json.dumps(loop.queue, indent=1))
    else:
        Loop().run()
