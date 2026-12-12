import unittest
import tempfile
from pathlib import Path

import backlog as b
import verdict as v


class Verification(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.out = Path(self.directory.name)
        self.issue = dict(number=19, node_id='I_issue', state='open', updated_at='2026-12-01T00:00:00Z',
                          assignees=[], labels=[], url='https://api.github.com/repos/alicon/minecraft-mods/issues/19')
        self.plan = dict(pr=10, merge='f'*40, targets=['linux', 'mac'], original='trial-A',
                         regression='tests/test_case.py', trigger='missed cue', acceptance='safe return',
                         node='I_issue')
        self.targets = {h: dict(revision=c*40, state='present') for h,c in [('linux','a'),('mac','b')]}
        self.replays = [dict(target=h, revision=t['revision'], run='B-'+h, trigger='missed cue',
                             outcome='pass', evidence='same dog is back', exposed=True, public=True)
                        for h,t in self.targets.items()]
        self.decision = dict(updated_at=self.issue['updated_at'], number=19, action='close', replays=self.replays,
                             reviewed=True, complete=True)
        self.comments, self.writes = [], []
        self.drop = False

    def call(self, *args):
        if args == ('api','user'):
            return {'login':'test-bot'}
        path = args[1]
        if path.endswith('/comments'):
            if '-f' in args:
                self.comments.append(dict(user={'login':'test-bot'}, body=args[-1].split('=',1)[1]))
                if self.drop:
                    self.drop = False
                    raise TimeoutError
                return self.comments[-1]
            return [self.comments]
        self.assertEqual(path, 'repos/alicon/minecraft-mods/issues/19')
        if 'PATCH' in args:
            self.writes.append(args)
            self.issue.update(state='closed' if 'state=closed' in args else 'open',
                              state_reason='completed' if 'state=closed' in args else 'reopened',
                              updated_at=f'2026-12-0{1+len(self.writes)}T00:00:00Z')
        return dict(self.issue)

    def send(self):
        return v.deliver(self.out, self.plan, self.targets, self.decision, self.call, apply=True)

    def test_pending_work_prevents_a_live_verdict_before_any_network_call(self):
        from unittest.mock import patch
        import time
        folder = self.out / 'tight-loop/backlog'
        folder.mkdir(parents=True)
        b.atomic(folder / 'plans.json', {'19': self.plan})
        b.atomic(folder / 'snapshot.json', dict(observed_at=time.time(), items=[dict(number=19, state='queued')]))
        b.atomic(folder / 'settings.json', dict(mode='active', issues=[19]))
        packet = self.out / 'packet.json'
        b.atomic(packet, self.decision)
        args = ['verdict', str(packet), '--home', str(self.out), '--repo', str(self.out), '--apply']
        with patch('sys.argv', args), patch.object(b, 'github', side_effect=AssertionError('premature request')):
            with self.assertRaisesRegex(SystemExit, 'outstanding work'):
                v.main()

    def test_close_lost_reply_controlled_fault_reopen_and_retry(self):
        self.drop = True
        with self.assertRaises(TimeoutError):
            self.send()
        self.send()
        self.send()
        self.assertEqual(('closed',1,1), (self.issue['state'], len(self.comments),len(self.writes)))
        self.decision.update(action='reopen',updated_at=self.issue['updated_at'])
        self.replays[0].update(outcome='mod-defect')
        self.assertEqual('fresh evidence required', self.send())
        self.replays[0].update(run='C-linux', evidence='same dog stranded')
        self.send()
        self.send()
        self.assertEqual(('open',2,2), (self.issue['state'],len(self.comments),len(self.writes)))
        self.assertIn('C-linux',self.comments[-1]['body'])
        self.assertNotIn('C-linux',self.comments[0]['body'])

    def test_setup_bot_or_missing_trigger_cannot_verify(self):
        for patch in [dict(exposed=False),dict(public=False),dict(outcome='bot-failure'),
                      dict(outcome='setup-failure'),dict(trigger='other'),dict(revision='x'*40),
                      dict(outcome='mod-defect'),dict(evidence='')]:
            self.decision.update(replays=[dict(self.replays[0], **patch),self.replays[1]])
            self.send()
        self.decision.update(replays=self.replays[:1])
        self.send()
        self.decision.update(replays=self.replays)
        self.targets['linux']['state']='changed'
        self.send()
        self.assertFalse(self.writes or self.comments)

    def test_human_decisions_override_and_a_stale_packet_cannot_close(self):
        for patch in [dict(assignees=['alice']),dict(labels=[dict(name='Paused')]),dict(node_id='another'),
                      dict(updated_at='2026-12-02T00:00:00Z'),dict(pull_request={})]:
            issue = self.issue
            self.issue = dict(issue, **patch)
            self.send()
            self.issue = issue
        self.issue.update(state='closed', state_reason='not_planned')
        self.decision.update(action='reopen')
        self.replays[0].update(outcome='mod-defect')
        self.send()
        self.assertFalse(self.writes or self.comments)


class SupervisorInstall(unittest.TestCase):
    def test_judgment_follows_the_current_app_only_with_a_fresh_pass_and_matching_files(self):
        import hashlib
        import os
        from datetime import datetime, timezone
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            paths = {'tools/mushroom-tight-loop/tight_loop.py': 'tight-loop/app/tight_loop.py',
                     'tools/mushroom-tight-loop/backlog.py': 'tight-loop/app/backlog.py',
                     'tools/mushroom-qa/application.py': 'meta-supervisor/application.py',
                     'tools/mushroom-qa/chief-of-staff/trial_wake.py': 'chief-of-staff/trial_wake.py'}
            for path in paths.values():
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text('ok')
            (root / 'tight-loop/heartbeat.json').touch()
            receipt = root / 'tight-loop/backlog/installation.json'
            receipt.parent.mkdir()
            b.atomic(receipt, dict(revision='a'*40, phase='trial_judgment', pid=0,
                                   files={k: hashlib.sha256(b'ok').hexdigest() for k in paths}))
            def check(state='running', code=0, at=None):
                result = dict(code=code, at=at or datetime.now(timezone.utc).isoformat())
                b.atomic(root / 'meta-supervisor/application-status.json',
                         dict(pid=os.getpid(), state=state, last_exit=dict(trial_judgment=result)))
                pin = b.local_state(root, [])['pins']['mac-supervisor']
                self.assertEqual(os.getpid() if pin['installed'] else None, pin.get('pid'))
                return pin['installed']
            self.assertEqual(check(), 'a'*40)
            self.assertIsNone(check('paused'))
            self.assertIsNone(check(code=1))
            self.assertIsNone(check(at='2000-01-01T00:00:00+00:00'))
            (root / 'meta-supervisor/application.py').write_text('changed')
            self.assertIsNone(check())


    def test_independent_application_upgrade_requires_exact_merged_files_and_new_process(self):
        import hashlib
        import os
        import subprocess
        from datetime import datetime, timezone
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = root / 'release-autopilot/source'
            repo.mkdir(parents=True)
            def git(*args):
                return subprocess.check_output(['git', '-C', repo, *args], text=True).strip()
            def commit():
                git('add', '.')
                git('-c', 'user.email=qa@example.org', '-c', 'user.name=QA', 'commit', '-qm', 'release')
                return git('rev-parse', 'HEAD')
            git('init', '-q')
            paths = {'tools/mushroom-tight-loop/tight_loop.py': 'tight-loop/app/tight_loop.py',
                     'tools/mushroom-tight-loop/backlog.py': 'tight-loop/app/backlog.py',
                     'tools/mushroom-qa/application.py': 'meta-supervisor/application.py',
                     'tools/mushroom-qa/chief-of-staff/trial_wake.py': 'chief-of-staff/trial_wake.py'}
            for k, path in paths.items():
                for f in (repo / k, root / path):
                    f.parent.mkdir(parents=True, exist_ok=True)
                    f.write_text('ok')
            base = commit()
            git('update-ref', 'refs/remotes/origin/main', base)
            (root / 'tight-loop/heartbeat.json').touch()
            receipt = root / 'tight-loop/backlog/installation.json'
            receipt.parent.mkdir()
            info = dict(revision=base, phase='trial_judgment', pid=1234567,
                        files={k: hashlib.sha256(b'ok').hexdigest() for k in paths})
            b.atomic(receipt, info)
            app = 'tools/mushroom-qa/application.py'
            (repo / app).write_text('updated')
            (root / paths[app]).write_text('updated')
            os.utime(root / paths[app], (100, 100))
            new = commit()
            now = datetime.now(timezone.utc).isoformat()
            def check(start=now):
                b.atomic(root / 'meta-supervisor/application-status.json',
                         dict(pid=os.getpid(), state='running', started_at=start,
                              last_exit=dict(trial_judgment=dict(code=0, at=now))))
                return b.local_state(root, [])['pins']['mac-supervisor']['installed']
            self.assertIsNone(check())  # Only on a local branch
            git('update-ref', 'refs/remotes/origin/main', new)
            self.assertEqual(new, check())
            self.assertEqual(info, b.read(receipt))
            self.assertIsNone(check('1970-01-01T00:00:01+00:00'))
            b.atomic(receipt, dict(info, pid=os.getpid()))
            self.assertIsNone(check())
            b.atomic(receipt, info)
            (root / 'tight-loop/app/backlog.py').write_text('changed')
            self.assertIsNone(check())

    def test_dead_supervisor_changed_file_or_stale_heartbeat_revokes_install(self):
        import hashlib
        import os
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            files = {'tools/mushroom-tight-loop/tight_loop.py': root/'tight-loop/app/tight_loop.py',
                     'tools/mushroom-qa/chief-of-staff/trial_wake.py': root/'chief-of-staff/trial_wake.py'}
            for path in files.values():
                path.parent.mkdir(parents=True)
                path.write_text('ok')
            heartbeat = root/'tight-loop/heartbeat.json'
            heartbeat.touch()
            receipt = root/'tight-loop/backlog/installation.json'
            receipt.parent.mkdir()
            info = dict(revision='a'*40, pid=os.getpid(), files={k: hashlib.sha256(b'ok').hexdigest() for k in files})
            b.atomic(receipt,info)
            def check():
                pin = b.local_state(root, [])['pins']['mac-supervisor']
                self.assertEqual(os.getpid() if pin['installed'] else None, pin.get('pid'))
                return pin['installed']
            self.assertEqual(info['revision'], check())
            os.utime(heartbeat, (1, 1))
            self.assertIsNone(check())
            heartbeat.touch()
            path.write_text('different')
            self.assertIsNone(check())
            path.write_text('ok')
            b.atomic(receipt,dict(info,pid=2**64))
            self.assertIsNone(check())

class Coverage(unittest.TestCase):
    def test_only_a_reviewed_public_miss_can_request_the_missing_detector_once(self):
        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch)
            issue = dict(id='node', number=891, state='awaiting-replay', updated='stamp',
                         review_at=120, owner='Mushroom QA', next_action='Repeat the portal trip')
            plan = dict(owner='Mushroom QA', next_action='Repeat the portal trip', review_at=120)
            b.atomic(path / 'plans.json', {'891':plan})
            b.atomic(path / 'snapshot.json', dict(items=[issue], observed_at=100))
            b.atomic(path / 'settings.json', dict(mode='active'))
            packet = dict(action='coverage', number=891, reviewed=True, updated_at='stamp', public=True,
                          exposed=False, run='OUxy4X', revision='a'*40, trigger='lava beside the landing',
                          evidence='Lava did not reach the bank', experiment='Sample the corridor after cooldown',
                          fault='Add a deliberate flow onto the crossing')
            for patch in [dict(public=False), dict(exposed=True), dict(reviewed=False), dict(fault=''),
                          dict(updated_at='old'), dict(revision='x')]:
                with self.assertRaises(ValueError):
                    v.coverage(path, dict(packet, **patch), now=101)
            self.assertEqual('queued', v.coverage(path, packet, now=101))
            current = b.read(path/'plans.json')['891']
            self.assertIn(packet['fault'], current['next_action'])
            self.assertEqual(101, current['review_at'])
            self.assertEqual('Harness QA', current['owner'])
            self.assertEqual('already queued', v.coverage(path, packet, now=106))
            self.assertEqual(current, b.read(path/'plans.json')['891'])
            for patch in [dict(state='assigned'), dict(state='held'), dict(prs=[33]), dict(checkouts=1)]:
                b.atomic(path/'snapshot.json',dict(items=[dict(issue,**patch)], observed_at=100))
                with self.assertRaises(ValueError):
                    v.coverage(path, dict(packet,run='other'), now=110)
