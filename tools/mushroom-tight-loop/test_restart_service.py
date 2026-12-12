"""Kill the actual service at its durable boundaries, using local worker and GitHub doubles."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest


APP = Path(__file__).with_name('tight_loop.py').resolve()


def wait_for(read):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        result = read()
        if result:
            return result
        time.sleep(.05)
    raise AssertionError(f'Timed out waiting for {read}')


class RestartService(unittest.TestCase):
    def test_interrupt_and_reconcile_one_public_review(self):
        self.exercise_restart(targeted=False)

    def test_targeted_quick_pass_reuses_worker_and_recovers_one_receipt(self):
        self.exercise_restart(targeted=True)

    def test_app_pass_hands_off_one_claim_and_one_receipt_to_later_passes(self):
        self.exercise_restart(targeted=False, phase=True)

    def exercise_restart(self, *, targeted, phase=False):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            qa = root / 'qa'
            state = qa / 'tight-loop'
            state.mkdir(parents=True)
            if not targeted:
                (state / 'REVIEW_ONLY').touch()
            (qa / 'strategy.json').write_text('{"strategy":"off"}')
            revision = 'a' * 40
            trial = qa / 'bench/runs' / revision / 'rung/seed-1-abc/stamp/expedition-survival.realpath'
            trial.mkdir(parents=True)
            (trial / 'status').write_text('passed' if targeted else 'failed')
            (trial / 'contact-sheet.png').touch()
            (trial / 'progress-screenshots').mkdir()
            (trial / 'progress-screenshots/95-deep-0012.png').write_bytes(b'\x89PNG\r\n\x1a\nfixture')
            review = {'class': 'dark-tunnel', 'evidence_frames': ['95-deep-0012.png'],
                      'player_would': 'Place a torch.', 'rule': 'Light the working face.', 'confidence': .9}
            response = {'visual_review': review, 'disposition': 'QA owns replay.'}
            if targeted:
                (state / 'seen.txt').write_text(str(trial) + '\n')
                (trial / 'source-build.txt').write_text(f'Revision {revision}\n')
                (trial / 'campaign-launch').write_text('mode=fresh\nstage=wood\nwalk_driver=baritone\n')
                (trial / 'playtest.log').write_text('Started the Survival controller. Stage wood, policy rules.\n')
                (trial / 'start').touch()
                request = qa / 'meta-supervisor/visual-classes/dark-tunnel.json'
                request.parent.mkdir(parents=True)
                request.write_text(json.dumps({'request': {'slug': 'dark-tunnel', 'id': 'dark-tunnel',
                                                           'rule': review['rule'], 'trials': [str(trial)]}}))
                review = {'class': 'dark-tunnel', 'outcome': 'absent', 'evidence_frames': ['95-deep-0012.png']}
                response = {'measurement': review, 'disposition': 'Compare the cited frames.'}
            (root / 'model.json').write_text(json.dumps(response))
            remote = root / 'remote'
            repo = root / 'repo'
            subprocess.run(['git', 'init', '-q', '-b', 'main', str(remote)], check=True)
            subprocess.run(['git', '-C', str(remote), '-c', 'user.name=test', '-c', 'user.email=test@example.org',
                            'commit', '-q', '--allow-empty', '-m', 'fixture'], check=True)
            subprocess.run(['git', 'clone', '-q', str(remote), str(repo)], check=True)
            gh = root / 'gh'
            gh.write_text("""#!/bin/sh
case "$*" in
'api user --jq .login') echo tester ;;
'api graphql'*)
    echo '{"data":{"repository":{"issues":{"totalCount":0,"nodes":[],"pageInfo":{"hasNextPage":false}},"pullRequests":{"totalCount":0,"nodes":[],"pageInfo":{"hasNextPage":false}}}}}'
    ;;
'api --paginate'*) test ! -f "$STUB/result" || cat "$STUB/result" ;;
'issue comment'*)
    echo https://example.org/553/1 >> "$STUB/result"
    kill -KILL "$PPID"
    ;;
esac
""")
            codex = root / 'codex'
            codex.write_text("""#!/bin/sh
case "$(cat)" in *expedition-survival.realpath*) ;; *) exit 22 ;; esac
case "$*" in *"-i "*"contact-sheet.png -- -") ;; *) exit 23 ;; esac
echo ran >> "$STUB/invocations"
while test ! -e "$STUB/continue"; do sleep .1; done
while test "$1" != "-o"; do shift; done
cat "$STUB/model.json" > "$2"
""")
            for executable in (gh, codex):
                executable.chmod(0o755)
            env = dict(os.environ, STUB=tmp, TIGHT_LOOP_HOME=str(qa), TIGHT_LOOP_REPO=str(repo),
                       TIGHT_LOOP_WORKTREES=str(root / 'trees'), TIGHT_LOOP_GH=str(gh),
                       TIGHT_LOOP_CODEX=str(codex), TIGHT_LOOP_RETRY_SECONDS='0')
            def service(*args):
                return subprocess.Popen([sys.executable, str(APP), *args], env=env)

            def tick():
                self.assertEqual(service('phase' if phase else 'tick').wait(timeout=20), 0)

            def stop(proc):
                proc.send_signal(signal.SIGKILL)
                proc.wait(timeout=10)

            proc = service('phase') if phase else service()
            if phase:
                self.assertEqual(proc.wait(timeout=20), 0)
            try:
                wait_for(lambda: (state / 'heartbeat.json').exists())
                wait_for(lambda: (state / 'backlog/status.json').exists())
                self.assertEqual(json.loads((state / 'backlog/snapshot.json').read_text())['issues'], 0)
            finally:
                if not phase:
                    stop(proc)
            claim_path, = (state / 'claims').glob('*.json')
            def job():
                return json.loads(claim_path.read_text())
            self.assertEqual(job()['state'], 'pending')
            (qa / 'strategy.json').write_text('{"strategy":"tight-loop-one"}')
            (state / 'PAUSE').touch()
            tick()
            self.assertEqual(job()['state'], 'pending')
            (state / 'PAUSE').unlink()
            proc = service('phase') if phase else service()
            if phase:
                self.assertEqual(proc.wait(timeout=20), 0)
            try:
                wait_for(lambda: (root / 'invocations').exists())
                self.assertEqual(job()['state'], 'claimed')
            finally:
                if not phase:
                    stop(proc)
            tick()  # The surviving worker owns the lock.
            (root / 'continue').touch()
            wait_for(lambda: (root / 'result').exists())
            # GitHub accepted the comment and the stub killed the worker before local ack.
            def done():
                tick()
                return job()['state'] == 'done'
            wait_for(done)
            tick()
            self.assertEqual((root / 'invocations').read_text(), 'ran\n')
            self.assertEqual((root / 'result').read_text().splitlines(), [job()['result']])
            self.assertEqual(job()['claim'], claim_path.stem)
            self.assertEqual(job()['evidence'], str(trial))
            folder = state / 'workers' / job()['claim']
            if targeted:
                self.assertTrue(job()['public_only'])
                self.assertEqual(json.loads((folder / 'measurement.json').read_text()), review)
                self.assertIn('"outcome": "absent"', (folder / 'public.md').read_text())
                self.assertFalse((trial / 'visual-review.json').exists())
            else:
                self.assertEqual(json.loads((trial / 'visual-review.json').read_text()), review)
                self.assertIn(review['rule'], (folder / 'public.md').read_text())


class ParallelScans(unittest.TestCase):
    def test_one_public_claim_across_simultaneous_service_starts(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp).resolve()
            state = home / 'tight-loop'
            folder = state / 'backlog'
            folder.mkdir(parents=True)
            (home / 'strategy.json').write_text('{"strategy":"off"}')
            trial = home / 'bench/runs' / ('a'*40) / 'S0-adopt/seed-1/stamp/expedition-survival.hello'
            trial.mkdir(parents=True)
            (state / 'seen.txt').write_text(str(trial) + '\n')
            (folder / 'settings.json').write_text(json.dumps(dict(mode='pilot', issues=[214])))
            issue = dict(number=214, labels=['mushroom-bug'], state='triage', prs=[], checkouts=0,
                         title='Mushroom M7-stay', report=str(trial), body='')
            (folder / 'snapshot.json').write_text(json.dumps(dict(observed_at=time.time(), items=[issue])))
            env = dict(os.environ, TIGHT_LOOP_HOME=str(home), TIGHT_LOOP_REPO=str(home/'empty'),
                       TIGHT_LOOP_GH='/usr/bin/false', TIGHT_LOOP_FILER=str(home/'missing'))
            processes = [subprocess.Popen([sys.executable, '-B', str(APP), 'tick'], env=env, stderr=subprocess.PIPE)
                         for _ in range(4)]
            for process in processes:
                _, err = process.communicate(timeout=30)
                if process.returncode:
                    self.assertIn(b'BlockingIOError', err)
            self.assertTrue(any(p.returncode == 0 for p in processes))
            claim, = (state / 'claims').glob('*.json')
            self.assertEqual('hello', json.loads(claim.read_text())['id'])
            rows = [json.loads(line) for line in (state / 'ledger.jsonl').read_text().splitlines()]
            self.assertEqual([214], [r['issue'] for r in rows if r['event'] == 'bug-queued'])
