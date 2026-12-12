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
                return b.local_state(root, [])['pins']['mac-supervisor']['installed']
            self.assertEqual(info['revision'], check())
            os.utime(heartbeat, (1, 1))
            self.assertIsNone(check())
            heartbeat.touch()
            path.write_text('different')
            self.assertIsNone(check())
            path.write_text('ok')
            b.atomic(receipt,dict(info,pid=2**64))
            self.assertIsNone(check())
