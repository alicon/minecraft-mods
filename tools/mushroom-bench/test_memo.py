from datetime import timedelta
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fixtures import read_json, write_json
from kb import KNOWLEDGE_DATABASE, writer
from memo import knowledge_facts, owner_memo, publish_due_memos, render
from plateau import SEGMENTS, check, finish_review, utc
from thermostat import cycle
from bedrock_results import bench_receipts
from incidents import RUNNERS


PIN = 'a' * 40
NAMES = [row['id'] for row in read_json(SEGMENTS)]
AT = utc('2026-12-04T22:00:00Z')


class MemoryGithub:
    def __init__(self):
        self.comments = []

    def request(self, method, path, data=None):
        if method == 'GET' and path.startswith('/issues/191/comments?'):
            return self.comments
        if method == 'GET':
            identifier = int(path.rsplit('/', 1)[-1])
            return self.comments[identifier - 1]
        if method == 'POST' and path == '/issues/191/comments':
            identifier = len(self.comments) + 1
            result = {'id': identifier, 'html_url': f'https://github.com/alicon/minecraft-mods/issues/191#issuecomment-{identifier}',
                      'issue_url': 'https://api.github.com/repos/alicon/minecraft-mods/issues/191',
                      'user': {'login': 'operator'}, 'body': data['body']}
            self.comments.append(result)
            return result
        raise AssertionError((method, path))


class MemoTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.qa = Path(temp.name)
        self.database = self.qa / KNOWLEDGE_DATABASE
        self.github = MemoryGithub()
        for option, value in [('production_pin', PIN), ('github_client', self.github)]:
            patcher = patch(f'memo.{option}', return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)
        with writer(self.database) as db:
            db.execute("INSERT INTO category (key, status) VALUES ('No route','architecture-suspect')")
            db.executemany("""INSERT INTO run (id,revision,source,outcome,category,report,finished_at)
                VALUES (?, ?, 'bench', 'fail-bot', 'No route', '/example', ?)""",
                           [('first', PIN, AT.isoformat()), ('copied', PIN, AT.isoformat())])
        self.score(AT, 4)

    def score(self, at, wins):
        write_json(self.qa / 'bench/results' / f'{PIN}.json',
                   {'revision': PIN, 'finished_at': at.isoformat(), 'hosts': ['mac'], 'tick_rate': 20,
                    'suite_sha256': 'suite', 'bridge_sha256': 'bridge', 'segments': {
                        name: {'k': 10, 'pass': wins, 'fail-harness': 1} for name in NAMES
                    }})

    def test_public_world_runs_have_separate_weekly_counts_even_without_a_frozen_score(self):
        with writer(self.database) as db:
            db.execute("DELETE FROM run")
        (self.qa / 'bench/results' / f'{PIN}.json').unlink()

        def settled(index, outcome, host='linux', name='S0-adopt', days=0, **edits):
            run = f'20261204T220000.{index:06d}Z-standing-{host}'
            revision = 'b' * 40 if index % 2 else PIN
            fixture = f'seed-{index}'
            root = self.qa / 'bench/runs' / revision / name / fixture / run
            report = (root / 'reports' if host == 'linux' else root) / 'expedition-survival.test'
            report.mkdir(parents=True)
            trial = dict(host=host, fixture=fixture, report=str(report), outcome=outcome)
            if host == 'linux':
                trial.update(revision=revision, segment=name)
            receipt = dict(revision=revision, run_id=run, hosts=[host], tick_rate=20,
                           launcher_policy='rules', standing_backlog='world-exploration',
                           finished_at=(AT + timedelta(days=days)).isoformat(),
                           segments={name: {'k': 1, outcome: 1, 'runs': [trial]}})
            write_json(self.qa / 'bench/results' / revision / f'{run}.json', dict(receipt, **edits))
            return report

        settled(1, 'pass')
        settled(2, 'fail-bot')
        settled(3, 'timeout', name='S1-stone')
        settled(4, 'fail-harness')
        settled(5, 'pass', 'mac')
        settled(6, 'fail-mushroom', 'mac')
        settled(7, 'pass', days=-7)
        settled(8, 'pass', days=1)
        settled(9, 'pass', observer_handoff=True)
        settled(10, 'pass', standing_backlog='creative-scout')
        settled(11, 'pass', name='held-out')
        settled(12, 'pass', run_id='copied')
        (settled(13, 'pass') / '.mushroom-private-benchmark').touch()
        settled(14, 'pass').parent.joinpath('.mushroom-text-only').touch()
        settled(15, 'pass', hosts=['mac'])
        settled(16, 'pass', segments={})
        settled(17, 'pass', launcher_policy='observer')
        settled(18, 'pass', tick_rate=60)
        settled(19, 'pass', name='S2-iron')
        memo, _ = owner_memo(self.qa, at=AT)
        first = memo.read_text()
        self.assertIn('S0 unavailable', first)
        self.assertIn('Mac exploration this week** S0 1/2 · 1 Mushroom failure', first)
        self.assertIn('Linux exploration this week** S0 1/2 · S1 0/1 · 1 bot failure · 1 timeout · 1 harness failure excluded', first)
        self.assertNotIn('No scored production failures', first)
        self.assertIn('all builds', first)
        self.assertLessEqual(len(first.splitlines()), 40)
        settled(20, 'pass')
        self.assertEqual(owner_memo(self.qa, at=AT)[0].read_text(), first)

    def test_group_unmeasured_rungs_in_new_memos_without_rewriting_a_frozen_memo(self):
        rows = [dict(parent='S3-portal', level=i, label=f'Cast through the lava bank {i}', score=None)
                for i in range(1, 38)]
        rows[0].update(score={'pass': 8, 'scored': 10}, earlier='c' * 40)
        rows[1].update(score={'pass': 0, 'scored': 10}, calibration='d' * 40)
        rows[2].update(score={'pass': 3, 'scored': 10})
        with patch('memo.ladder_facts', return_value=rows):
            output, _ = owner_memo(self.qa, at=AT)
        path = output.parent / '.receipts' / output.stem / 'facts.json'
        facts = read_json(path)
        self.assertEqual(facts['ladders']['Mac'], rows)
        line = next(line for line in output.read_text().splitlines() if line.startswith('**Mac ladders**'))
        self.assertLess(len(line), 270)
        self.assertIn('S3.1 Cast through the lava bank 1 8/10 (earlier build `cccccccc`)', line)
        self.assertIn('S3.2 Cast through the lava bank 2 0/10 (calibration `dddddddd`)', line)
        self.assertIn('S3.3 Cast through the lava bank 3 3/10', line)
        self.assertIn('34 unmeasured', line)
        self.assertEqual(line.count('unmeasured'), 1)
        facts.pop('group_unmeasured_rungs')
        legacy = render(self.qa, facts)
        self.assertIn('S3.37 Cast through the lava bank 37 unmeasured', legacy)
        write_json(path, facts)
        output.write_text(legacy)
        self.assertEqual(owner_memo(self.qa, at=AT)[0].read_text(), legacy)

    def test_reopening_pre_curriculum_receipts_keeps_the_published_text(self):
        with writer(self.database) as db:
            cycle(db, AT, qa_home=self.qa)
        output, _ = owner_memo(self.qa, at=AT)
        path = output.parent / '.receipts' / output.stem / 'facts.json'
        facts = read_json(path)
        for field in ('forward_promotions', 'main_deployments', 'latest_pairs', 'ladders', 'group_unmeasured_rungs'):
            facts.pop(field)
        facts['improvement'].pop('dojo_belts', None)
        facts['improvement'].pop('dojo_recommendations', None)
        self.assertTrue(facts['improvement']['dojo_focus'])
        body = render(self.qa, facts)
        self.assertIn('**What shipped** No gated Mac promotion recorded this week.', body)
        self.assertNotIn('**Dojo focus**', body)
        write_json(path, facts)
        output.write_text(body)
        self.assertEqual(owner_memo(self.qa, at=AT)[0].read_text(), body)
        facts['promotion'] = {'revision': PIN, 'effect': 'One more arrival'}
        self.assertIn(f'**What shipped** `{PIN[:12]}` · One more arrival', render(self.qa, facts))

    def test_all_unmeasured_rungs_need_only_one_count(self):
        rows = [dict(parent='S3-portal', level=i, label='Build a portal', score=None) for i in range(1, 38)]
        with patch('memo.ladder_facts', return_value=rows):
            output, _ = owner_memo(self.qa, at=AT)
        self.assertIn('**Mac ladders** 37 unmeasured\n', output.read_text())

    def test_one_screen_uses_scored_denominators_and_single_publication(self):
        first, receipt = owner_memo(self.qa, at=AT, publish=True)
        text = first.read_text()
        self.assertLessEqual(len(text.splitlines()), 40)
        self.assertIn('S0 4/9', text)
        self.assertIn('No route · 1 · triage', text)
        self.assertIn('Week-over-week change is unmeasured', text)
        self.score(AT + timedelta(minutes=1), 6)
        self.assertEqual(owner_memo(self.qa, at=AT + timedelta(minutes=2), publish=True)[1], receipt)
        self.assertEqual(len(self.github.comments), 1)
        self.assertEqual(first.read_text(), text)
        next_week, _ = owner_memo(self.qa, at=AT + timedelta(days=7))
        self.assertIn('S0 ▲ 6/9 (4/9)', next_week.read_text())

    def test_all_bedrock_lanes_use_only_matching_public_native_receipts(self):
        def settled(lane, suffix, status='passed', when=AT, **evidence):
            directory, prefix, filename = RUNNERS[lane]
            run = prefix + suffix
            native = self.qa / directory / run / filename
            sample = {'run': run, 'revision': PIN, 'status': status, 'observed_at': when.isoformat(),
                      'scenario_id': 'adopt', **evidence}
            write_json(native, sample)
            packets = list(bench_receipts(lane, native, sample, when.timestamp()))
            for packet in packets:
                shared = self.qa / 'bench/results' / PIN / f'bedrock-{packet["platform"]}-{run}.json'
                write_json(shared, packet)
            return native

        linux = 'Windows · Bedrock server'
        settled(linux, 'pass', execution_platform='linux')
        settled(linux, 'gameplay-fail', status='failed', execution_platform='linux')
        settled(linux, 'blocked', status='blocked', execution_platform='linux')
        settled(linux, 'unverified-windows-server')
        settled(linux, 'future', when=AT + timedelta(minutes=1), execution_platform='linux')
        settled(linux, 'prior-week', when=AT - timedelta(days=7), execution_platform='linux')
        settled('Mac · Bedrock', 'pass')
        settled('Mac · Bedrock', 'unmarked-private', private=True)
        settled('Mac · Bedrock', 'unmarked-sealed', sealed=True)
        for scope in ('held-out', 'text-only', 'private'):
            settled('Mac · Bedrock', 'scope-' + scope, scope=scope)
        protected = settled('Mac · Bedrock', 'private-packet')
        blocked_packet = self.qa / 'bench/results' / PIN / f'bedrock-mac-bedrock-{protected.parent.name}.json'
        write_json(blocked_packet, dict(read_json(blocked_packet), private=True))
        marked = settled('Mac · Bedrock', 'marked')
        (marked.parent / '.mushroom-private-benchmark').touch()
        linked = settled('Mac · Bedrock', 'linked')
        linked.rename(linked.with_suffix('.saved'))
        linked.symlink_to(linked.with_suffix('.saved'))
        hard_link = settled('Mac · Bedrock', 'hard-link')
        os.link(hard_link, hard_link.with_suffix('.saved'))
        marked_shared = settled('Mac · Bedrock', 'marked-shared')
        marked_shared_path = self.qa / 'bench/results' / PIN / f'bedrock-mac-bedrock-{marked_shared.parent.name}.json'
        marked_shared_path.rename(marked_shared_path.with_suffix('.saved'))
        marked_shared_path.symlink_to(marked_shared_path.with_suffix('.saved'))
        stale = settled('Mac · Bedrock', 'mismatch')
        packet = read_json(stale)
        write_json(stale, dict(packet, status='failed'))
        watched = settled('Mac · Bedrock', 'watcher')
        shared = self.qa / 'bench/results' / PIN / f'bedrock-mac-bedrock-{watched.parent.name}.json'
        write_json(shared, dict(read_json(shared), observer_handoff=True))
        settled('Switch · Bedrock', 'pass')
        paired = settled('Switch · Bedrock', 'with-retail-host', retail_host_verified=True,
                         host_platform='Minecraft for Windows', host_input='Native Windows keyboard and mouse')
        windows = self.qa / 'bench/results' / PIN / f'bedrock-windows-bedrock-{paired.parent.name}.json'
        windows_packet = read_json(windows)
        windows.unlink()

        with patch('memo.read_json', side_effect=read_json) as reads:
            memo, _ = owner_memo(self.qa, at=AT)
        opened = {entry.args[0] for entry in reads.call_args_list}
        self.assertEqual(opened.intersection({marked, linked, hard_link, marked_shared_path, watched, protected}), set())
        text = memo.read_text()
        self.assertIn('Switch Bedrock** 2/2 passed', text)
        self.assertIn('Mac Bedrock** 1/1 passed', text)
        self.assertIn('Windows Bedrock** No verified results', text)
        self.assertIn('Linux BDS** 1/2 passed · 1 harness failure excluded', text)
        self.assertLessEqual(len(text.splitlines()), 40)

        write_json(windows, windows_packet)
        self.assertEqual(owner_memo(self.qa, at=AT)[0].read_text(), text)
        next_week = AT + timedelta(days=7)
        settled('Switch · Bedrock', 'next-week', when=next_week, retail_host_verified=True,
                host_platform='Minecraft for Windows', host_input='Native Windows keyboard and mouse')
        text = owner_memo(self.qa, at=next_week)[0].read_text()
        self.assertIn('Windows Bedrock** 1/1 passed', text)

    def test_linux_attempt_with_same_pin_does_not_replace_mac_memo_scores(self):
        root = self.qa / 'bench/results'
        old = read_json(root / f'{PIN}.json')
        newer = AT + timedelta(minutes=1)
        write_json(root / PIN / 'linux-measurement.json', {
            **old, 'platform': 'linux', 'hosts': ['linux'], 'finished_at': newer.isoformat(),
            'segments': {name: {'k': 10, 'pass': 10, 'fail-harness': 0} for name in NAMES},
        })
        memo, _ = owner_memo(self.qa, at=newer)
        self.assertIn('S0 4/9', memo.read_text())

    def test_busy_memo_compacts_the_bedrock_rows_without_losing_lanes(self):
        memo, _ = owner_memo(self.qa, at=AT)
        facts = read_json(memo.parent / '.receipts' / memo.stem / 'facts.json')
        facts['bets'] = [dict(issue=issue, claim='Test', status='open', experiment='Observe', success='Repeat')
                         for issue in range(5)]
        facts['highlights'] = [dict(kind='test', score=2, what='Observation', screenshot=str(self.qa / 'frame.png'))] * 3
        facts['linux_score'] = {'pin': PIN, 'score': facts['score']}
        facts['exploration'] = {host: {'S0-adopt': {'pass': 1}} for host in ('mac', 'linux')}
        text = render(self.qa, facts)
        self.assertLessEqual(len(text.splitlines()), 40)
        row, = [line for line in text.splitlines() if '**Bedrock checks this week**' in line]
        for lane in ('Switch Bedrock', 'Mac Bedrock', 'Windows Bedrock', 'Linux BDS'):
            self.assertIn(f'**{lane}** No verified results', row)

    def test_post_promotion_baseline_marks_the_guard_without_losing_other_scores(self):
        root = self.qa / 'bench/results'
        path = root / f'{PIN}.json'
        row = read_json(path)
        row['segments'].pop('S6-end-entry')
        row['omitted_regression_guards'] = ['S6-end-entry']
        write_json(path, row)
        memo, _ = owner_memo(self.qa, at=AT)
        report = memo.read_text()
        self.assertIn('S0 4/9', report)
        self.assertIn('S6 regression guard', report)
        self.assertIn('Active-stage product', report)

    def test_main_deployments_and_matched_trials_are_separate_from_gated_promotions(self):
        def deploy(host, revision, status='live', at=AT, smoke_code=0):
            target = host + '-java'
            work = self.qa / 'releases' / f'{target}-{revision}'
            smoke = dict(sha256='7' * 64, exit_code=smoke_code)
            write_json(work / 'qualification.json', dict(revision=revision, target=target, source='main', smoke=smoke))
            write_json(work / 'release.json', dict(id=work.name, target=target, revision=revision, based_on='9' * 40,
                                                    status=status, updated_at=at.isoformat()))
            return work

        with writer(self.database) as db:
            cycle(db, AT, qa_home=self.qa)
        deploy('linux', 'b' * 40, at=AT - timedelta(hours=1))
        deploy('linux', PIN)
        deploy('mac', PIN)
        deploy('mac', 'c' * 40, status='awaiting-native-canary')
        deploy('mac', 'd' * 40, at=AT - timedelta(days=7))
        deploy('linux', 'e' * 40, at=AT + timedelta(minutes=1))
        deploy('linux', 'f' * 40, smoke_code=1)
        linked = deploy('mac', '0' * 40)
        linked.rename(self.qa / 'outside')
        linked.symlink_to(self.qa / 'outside', target_is_directory=True)
        digest = self.qa / 'meta-supervisor/owner-digest.json'
        result = dict(host='linux', base='8' * 40, candidate='7' * 40, at=AT.isoformat(),
                      stages={'reach-portal-room': dict(pairs=8, base_passes=6, candidate_passes=7)})
        write_json(digest, dict(latest_completed_ship_comparison=result))
        report, _ = owner_memo(self.qa, at=AT)
        text = report.read_text()
        self.assertIn('**Gated promotions this week** 0', text)
        self.assertIn('Main deployments this week · Mac 1 · Linux 2', text)
        self.assertIn('Latest Linux pairs', text)
        self.assertIn('88888888', text)
        self.assertIn('77777777', text)
        self.assertIn('reach-portal-room 6/8 → 7/8', text)
        self.assertNotIn('No matching gated', text)
        self.assertLessEqual(len(text.splitlines()), 40)
        digest.unlink()
        linked.unlink()
        deploy('mac', '1' * 40)
        self.assertEqual(owner_memo(self.qa, at=AT)[0].read_text(), text)

    def test_unfinished_or_future_pairs_never_appear_in_memo(self):
        digest = self.qa / 'meta-supervisor/owner-digest.json'
        for i, (when, pairs, wins) in enumerate([(AT + timedelta(days=1), 8, 8), (AT, 7, 6), (AT, 8, 9)]):
            result = dict(host='linux', base='8' * 40, candidate='7' * 40, at=(when - timedelta(days=7 * i)).isoformat(),
                          stages={'reach-portal-room': dict(pairs=pairs, base_passes=6, candidate_passes=wins)})
            write_json(digest, dict(latest_completed_ship_comparison=result))
            report, _ = owner_memo(self.qa, at=AT - timedelta(days=7 * i))
            self.assertNotIn('Latest Linux pairs', report.read_text())

    def test_week_counts_live_forward_promotions_once_across_pin_changes(self):
        candidate, deployed, base = 'b' * 40, 'c' * 40, 'd' * 40
        target = 'linux-java'

        def record(revision, **changes):
            work = self.qa / 'releases' / f'{target}-{revision}'
            gate = dict(candidate=candidate, base='e' * 40, live_base=base, receipt_sha256='1' * 64)
            write_json(work / 'qualification.json', dict(revision=revision, target=target, forwarded_gate=gate))
            release = dict(id=work.name, revision=revision, target=target, based_on=base,
                           status='live', updated_at=AT.isoformat())
            write_json(work / 'release.json', {**release, **changes})

        with writer(self.database) as db:
            cycle(db, AT, qa_home=self.qa)
        record(deployed)
        record('1' * 40, status='awaiting-native-canary')
        record('2' * 40, updated_at=(AT - timedelta(days=7)).isoformat())
        record('3' * 40, based_on='f' * 40)
        record('4' * 40, target='mac-java')
        record('5' * 40, updated_at=(AT + timedelta(days=1)).isoformat())
        record('6' * 40)
        linked = self.qa / 'releases' / (target + '-' + '6' * 40)
        linked.rename(self.qa / 'outside')
        linked.symlink_to(self.qa / 'outside', target_is_directory=True)
        report, _ = owner_memo(self.qa, at=AT)
        text = report.read_text()
        self.assertIn('**Gated promotions this week** 1', text)
        self.assertIn(f'Linux `{candidate[:12]}` → `{deployed[:12]}`', text)
        self.assertNotIn('No gated Mac promotion', text)
        self.assertEqual(text.count('→'), 1)

    def test_promotion_is_counted_once_per_host_and_measured_candidate(self):
        with writer(self.database) as db:
            cycle(db, AT, qa_home=self.qa)
            db.execute("""INSERT INTO candidate_bet
                (issue, identity, target, mechanism, lens, novelty, success, refuted, state, candidate, lane, updated_at)
                VALUES (301, 'gate', 'stone', 'route', 'test', 'tweak', 'win', 'loss', 'promoted', ?, 'linux', ?)""",
                       (PIN, AT.isoformat()))
        facts = knowledge_facts(self.database, PIN, AT - timedelta(days=1), AT,
                                confirmed={('linux', PIN), ('mac', PIN)})
        self.assertEqual(facts['improvement']['weekly_promotions'], 2)

    def test_memo_displays_thermostat_focus_with_the_single_drill_id(self):
        with writer(self.database) as db:
            snapshot = cycle(db, AT, qa_home=self.qa)
        self.assertEqual(snapshot['dojo_focus'], 'walk')
        memo, _ = owner_memo(self.qa, at=AT)
        self.assertIn('**Dojo focus** walk unmeasured', memo.read_text())

    def test_replayed_plateau_review_creates_one_stall_memo_with_its_bets(self):
        with writer(self.database) as db:
            request = check(self.qa, db, as_of=AT)['pending']
            self.assertIsNotNone(request)
            db.execute("INSERT INTO hypothesis (id, claim, status, experiment) VALUES (9, 'Interrupt unsafe travel', 'open', 'Run native S7')")
            db.execute("INSERT INTO structural_bet VALUES (9,266,'Two more passes','No net gain')")
        request_id = request['id']
        write_json(self.qa / 'knowledge/convergence' / request_id / 'evidence.json', {'request': request})
        finish_review(self.qa, request_id, 'verified review memo', AT)
        publish_due_memos(self.qa, AT)
        publish_due_memos(self.qa, AT + timedelta(hours=1))
        self.assertEqual(len(self.github.comments), 2)
        stall = self.github.comments[-1]['body']
        self.assertIn('Mushroom QA stall memo', stall)
        self.assertIn('architecture-suspect', stall)
        self.assertIn('#266', stall)
        self.assertIn('Run native S7', stall)
