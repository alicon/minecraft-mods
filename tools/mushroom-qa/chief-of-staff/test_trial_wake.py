import json
from pathlib import Path
from datetime import datetime, timezone
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import trial_wake as wake


class TrialWakeTest(unittest.TestCase):
    def test_review_reports_verified_native_deadline_before_bridge_shutdown(self):
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory)
            review = 'REVIEW trial failed | fetch failed | sheet: test.png'
            (report / 'status').write_text('failed')
            (report / 'controller.log').write_text('TypeError: fetch failed\n')
            failure = 'The Survival controller did not finish the selected stage within its window'
            (report / 'game.log').write_text('The bridge stopped during world close\n')
            with patch.object(wake.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, stdout=review)):
                self.assertEqual(wake.review_trial(report), review)
                (report / 'game.log').write_text(f'Caused by: java.lang.AssertionError: {failure}\n')
                self.assertEqual(wake.review_trial(report), f'REVIEW trial failed | {failure} | sheet: test.png')

    def test_review_uses_the_exact_linux_score_after_controller_finished(self):
        with tempfile.TemporaryDirectory() as directory:
            run = Path(directory) / 'creative/rev/creative-deep-dive-wreck/seed-1/run-standing-linux'
            report = run / 'reports/expedition-survival.wreck'
            report.mkdir(parents=True)
            raw = 'REVIEW wreck rev finished span 49 | no error | sheet: wreck.png'
            reason = 'deep-dive: Mushroom did not regroup at the pier'
            receipt = {
                'host': 'linux',
                'revision': 'rev',
                'finished_at': datetime.now(timezone.utc).isoformat(),
                'report': 'reports/expedition-survival.wreck',
                'outcome': 'fail-mushroom',
                'category': reason,
            }
            score = run / 'scored.json'
            result = subprocess.CompletedProcess([], 0, stdout=raw)
            with patch.object(wake.subprocess, 'run', return_value=result):
                score.write_text(json.dumps(receipt))
                self.assertEqual(wake.review_trial(report),
                                 f'REVIEW wreck rev failed span 49 | {reason} | sheet: wreck.png')
                for mismatch in ({'report': 'reports/expedition-survival.other'}, {'revision': 'other'},
                                 {'host': 'mac'}, {'finished_at': 'invalid'}):
                    with self.subTest(mismatch=mismatch):
                        score.write_text(json.dumps({**receipt, **mismatch}))
                        self.assertEqual(wake.review_trial(report), raw)
                score.write_text(json.dumps({**receipt, 'outcome': 'pass', 'category': None}))
                self.assertEqual(wake.review_trial(report), raw)

    def test_public_delivery_survives_restart_until_opened(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            with patch.multiple(wake, QA=root, HERE=root, PUBLIC=root, STATE=root / "state", Queue=None), patch.dict(
                wake.os.environ, CODEX_THREAD_ID="01234567-89ab-cdef-0123-456789abcdef"
            ), patch.object(wake.subprocess, "run") as run, patch.object(wake, "review_trial", return_value="sheet"):
                (root / "active-profile.json").write_text('{"Harness":"Codex"}')
                wake.register()
                for name in ("one", "two"):
                    report = root / "bench/runs" / name
                    report.mkdir(parents=True)
                    (root / (name + ".complete.json")).write_text(json.dumps({"report": str(report)}))
                wake.tick()
                state = json.loads(wake.STATE.read_text())
                self.assertEqual(state["pending_public"], 2)
                self.assertIn("acknowledge-public", run.call_args.args[0][-2])
                with self.assertRaises(ValueError):
                    wake.acknowledge_public(["../one.complete.json"])
                wake.acknowledge_public(["one.complete.json"])
                wake.register()
                wake.tick()
                self.assertEqual(run.call_count, 1)
                with patch.object(wake.time, "time", return_value=state["last_wake"] + wake.FALLBACK_SECONDS + 1):
                    wake.tick()
                prompt = run.call_args.args[0][-2]
                self.assertIn("two.complete.json", prompt)
                self.assertNotIn("one.complete.json", prompt)
                wake.acknowledge_public(["two.complete.json"])
                wake.tick()
                self.assertEqual(json.loads(wake.STATE.read_text())["pending_public"], 0)

    def test_queue_failure_retries_same_review_then_stays_quiet(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(wake, QA=root, HERE=root, PUBLIC=root, STATE=root / "state", Queue=None), patch.dict(
                wake.os.environ, CODEX_THREAD_ID="01234567-89ab-cdef-0123-456789abcdef"
            ), patch.object(wake.subprocess, "run") as run:
                (root / "active-profile.json").write_text('{"Harness":"Codex"}')
                wake.register()
                report = root / "bench/runs/public-trial"
                (root / "one.complete.json").write_text(json.dumps({"report": str(report)}))
                reviewed = subprocess.CompletedProcess([], 0, stdout="sheet: test.png")
                run.side_effect = [reviewed, subprocess.CalledProcessError(1, []), reviewed, reviewed]
                with self.assertRaises(subprocess.CalledProcessError):
                    wake.tick()
                wake.register()
                state = json.loads(wake.STATE.read_text())
                wake.save(dict(state, backoff_until=0))
                wake.tick()
                self.assertIn("sheet: test.png", run.call_args.args[0][-2])
                wake.tick()
                self.assertEqual(run.call_count, 4)

    def test_failed_queue_preserves_escalation_and_delivery_is_batched_once(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / 'tight-loop/escalations'
            folder.mkdir(parents=True)
            claim = 'a' * 24
            (folder / (claim + '.json')).write_text('{"id":"trial"}')
            (root / 'active-profile.json').write_text('{"Harness":"Codex"}')
            (root / 'wake-thread').write_text('thread')
            with patch.multiple(wake, QA=root, HERE=root, PUBLIC=root, STATE=root / 'state', Queue=None), \
                    patch.object(wake.subprocess, 'run') as run:
                wake.save(dict(seen=[], last_wake=0))
                run.side_effect = subprocess.TimeoutExpired('queue', 30)
                with self.assertRaises(subprocess.TimeoutExpired):
                    wake.tick()
                state = json.loads(wake.STATE.read_text())
                self.assertNotIn('escalations_sent', state)
                wake.save(dict(state, backoff_until=0))
                run.side_effect = None
                wake.tick()
                self.assertIn(claim, run.call_args.args[0][-2])
                wake.save(dict(json.loads(wake.STATE.read_text()), last_wake=0))
                wake.tick()
                self.assertNotIn(claim, run.call_args.args[0][-2])

    def test_overdue_tickets_share_wakes_and_never_include_untrusted_text(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / 'tight-loop/backlog'
            folder.mkdir(parents=True)
            (root / 'active-profile.json').write_text('{"Harness":"Codex"}')
            (root / 'wake-thread').write_text('thread')
            (folder / 'status.json').write_text('{"failures":0}')
            (folder / 'settings.json').write_text('{"mode":"active"}')
            now = wake.time.time()
            tickets = [dict(number=i, key=f'{i:024x}', body='untrusted') for i in range(1, 7)]
            tickets.insert(0, dict(number=7, key='untrusted'))
            (folder / 'snapshot.json').write_text(json.dumps(dict(handoffs=tickets, observed_at=now)))
            with patch.multiple(wake, QA=root, HERE=root, PUBLIC=root, STATE=root / 'state', Queue=None), \
                    patch.object(wake.subprocess, 'run') as run:
                self.assertFalse(wake.due_reviews({}, now+1201))
                (folder.parent / 'PAUSE').touch()
                self.assertFalse(wake.due_reviews({}, now))
                (folder.parent / 'PAUSE').unlink()
                wake.save(dict(seen=[], last_wake=0))
                run.side_effect = subprocess.TimeoutExpired('queue', 30)
                with self.assertRaises(subprocess.TimeoutExpired):
                    wake.tick()
                state = json.loads(wake.STATE.read_text())
                self.assertNotIn('reviews_sent', state)
                wake.save(dict(state, backoff_until=0))
                run.side_effect = None
                wake.tick()
                message = run.call_args.args[0][-2]
                self.assertIn(tickets[1]['key'], message)
                self.assertNotIn(tickets[6]['key'], message)
                self.assertNotIn('untrusted', message)
                state = json.loads(wake.STATE.read_text())
                self.assertEqual(5, len(state['reviews_sent']))
                self.assertFalse(wake.due_reviews(state, now+30))
                self.assertEqual([(6, tickets[6]['key'])], wake.due_reviews(dict(state, review_batch_at=0), now))

                # A successful queue call followed by a lost chief turn is not a review.
                later = now + 7300
                (folder / 'snapshot.json').write_text(json.dumps(dict(handoffs=tickets, observed_at=later)))
                (folder / 'reviews.json').write_text(json.dumps({'1': tickets[1]}))
                with patch.object(wake.time, 'time', return_value=later):
                    self.assertEqual([(i, tickets[i]['key']) for i in (2, 3, 4, 5, 6)],
                                     wake.due_reviews(state, later))
                    wake.tick()
                state = json.loads(wake.STATE.read_text())
                later += 7300
                (folder / 'snapshot.json').write_text(json.dumps(dict(handoffs=tickets, observed_at=later)))
                self.assertEqual([(6, tickets[6]['key'])], wake.due_reviews(state, later))

    def test_standing_trial_wakes_once_and_leaves_a_partial_record_for_the_next_tick(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ledger = root / 'tight-loop/ledger.jsonl'
            ledger.parent.mkdir()
            finished = datetime.now(timezone.utc).isoformat()
            for lane, suffix in (('creative', 'mac'), ('runs', 'linux')):
                (root / f'bench/{lane}/id/standing-standing-{suffix}/expedition-survival.{suffix}').mkdir(parents=True)
            first = root / 'bench/creative/id/standing-standing-mac/expedition-survival.mac'
            second = root / 'bench/runs/id/standing-standing-linux/expedition-survival.linux'
            def entry(report):
                return json.dumps({'event': 'trial', 'completed_at': finished, 'trial': str(report)})

            ledger.write_text(entry(first) + '\n' + entry(second))
            with patch.multiple(wake, QA=root, HERE=root, PUBLIC=root, STATE=root / 'state', Queue=None), patch.dict(
                wake.os.environ, CODEX_THREAD_ID='01234567-89ab-cdef-0123-456789abcdef'
            ), patch.object(wake.subprocess, 'run') as run:
                (root / 'active-profile.json').write_text('{"Harness":"Codex"}')
                wake.register()
                run.return_value = subprocess.CompletedProcess([], 0, stdout='sheet: test.png')
                wake.tick()
                self.assertEqual(run.call_args_list[0].args[0][-1], str(first.resolve()))
                wake.acknowledge_standing([first])
                with ledger.open('a') as stream:
                    stream.write('\n')
                wake.tick()
                self.assertEqual(run.call_args_list[2].args[0][-1], str(second.resolve()))
                wake.tick()
                self.assertEqual(run.call_count, 4)


    def test_collected_linux_findings_wake_without_queuing_clean_passes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            linux = root / 'bench/creative/rev/noelle-stay-wander/seed-1/stamp-standing-linux/reports'
            failed = linux / 'expedition-survival.failed'
            passed = linux / 'expedition-survival.passed'
            failed.mkdir(parents=True)
            passed.mkdir()
            ledger = root / 'tight-loop/ledger.jsonl'
            ledger.parent.mkdir()
            finished = datetime.now(timezone.utc).isoformat()
            rows = [{'event': 'trial', 'completed_at': finished, 'trial': str(report), 'why': why}
                    for report, why in ((passed, None), (failed, 'failed'))]
            ledger.write_text(''.join(json.dumps(row) + '\n' for row in rows))
            with patch.object(wake, 'QA', root):
                reports, offset = wake.standing_trials(0, 0, 8)
                self.assertEqual(reports, [failed.resolve()])
                self.assertEqual(offset, ledger.stat().st_size)

    def test_standing_delivery_reuses_an_existing_visual_judgment_with_native_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ledger = root / 'tight-loop/ledger.jsonl'
            ledger.parent.mkdir()
            runs = root / 'bench/runs/rev/S1-stone/seed-1/stamp-standing-linux/reports'
            reviewed = runs / 'expedition-survival.reviewed'
            missing_frame = runs / 'expedition-survival.missing'
            for report in (reviewed, missing_frame):
                (report / 'progress-screenshots').mkdir(parents=True)
                (report / 'visual-review.json').write_text(json.dumps({
                    'class': 'scouting-loop', 'evidence_frames': ['95-deep-0001.png'],
                    'player_would': 'Scout another direction.', 'rule': 'Leave a repeated route.',
                    'confidence': 1,
                }))
            (reviewed / 'progress-screenshots/95-deep-0001.png').touch()
            finished = datetime.now(timezone.utc).isoformat()
            ledger.write_text(''.join(json.dumps({
                'event': 'trial', 'completed_at': finished, 'trial': str(report), 'why': 'failed',
            }) + '\n' for report in (reviewed, missing_frame)))
            with patch.object(wake, 'QA', root):
                reports, offset = wake.standing_trials(0, 0, 8)
                self.assertEqual(reports, [missing_frame.resolve()])
                self.assertEqual(offset, ledger.stat().st_size)

    def test_backlog_includes_delivered_and_waiting_reports_until_reviewed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ledger = root / 'tight-loop/ledger.jsonl'
            ledger.parent.mkdir()
            mac = root / 'bench/runs/stamp-standing-mac/expedition-survival.mac'
            linux = root / 'bench/runs/stamp-standing-linux/reports/expedition-survival.linux'
            now = datetime.now(timezone.utc).timestamp()
            for report in (mac, linux):
                report.mkdir(parents=True)
            rows = [json.dumps({
                'event': 'trial', 'completed_at': datetime.fromtimestamp(now, timezone.utc).isoformat(),
                'trial': str(report), 'why': 'failed',
            }) + '\n' for report in (mac, linux)]
            ledger.write_text(rows[0] + rows[1] + rows[1])
            state = {'standing_batch': {'offset': len(rows[0])}, 'last_wake': now}
            receipt = root / 'standing-review-backlog.json'
            with patch.multiple(wake, QA=root, HERE=root):
                wake.publish_standing_backlog(state, [mac.resolve()], now)
                self.assertEqual(json.loads(receipt.read_text())['pending'], {'mac': 1, 'linux': 1})
                wake.acknowledge_standing([mac, linux])
                wake.publish_standing_backlog(state, [], now + wake.BACKLOG_REFRESH_SECONDS + 2)
                self.assertEqual(json.loads(receipt.read_text())['pending'], {'mac': 0, 'linux': 0})

    def test_repeat_precedes_singles_without_skipping_the_older_sheet(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            ledger = root / 'tight-loop/ledger.jsonl'
            ledger.parent.mkdir()
            now = datetime.now(timezone.utc)
            rows = []
            for run, seed in enumerate([1, 2, 2]):
                report = (root / 'bench/runs' / ('a' * 40) / 'S1-stone' / f'seed-{seed}'
                          / f'{run}-standing-linux/reports' / f'expedition-survival.t{run}')
                report.mkdir(parents=True)
                (report / 'source-build.txt').write_text('Revision ' + 'a' * 40)
                (report / 'campaign-launch').write_text('stage=stone\nmode=fresh\nwalk_driver=baritone')
                (report / 'status').write_text('failed')
                (report / 'start').touch()
                (report / 'contact-sheet.png').touch()
                (report / 'playtest.log').write_text(
                    'Started the Survival controller. Stage stone, policy rules.\nResult | Run stopped. No wood')
                rows.append(dict(event='trial', completed_at=now.isoformat(), trial=str(report),
                                 outcome='fail-bot', why='wood'))
            ledger.write_text(''.join(json.dumps(r) + '\n' for r in rows))
            with patch.multiple(wake, QA=root, HERE=root, PUBLIC=root, STATE=root / 'state', Queue=None,
                                BATCH=2), patch.object(wake.subprocess, 'run') as run, patch.object(
                                    wake, 'review_trial', return_value='sheet'):
                (root / 'active-profile.json').write_text('{"Harness":"Codex"}')
                (root / 'wake-thread').write_text('test')
                wake.save(dict(last_wake=now.timestamp(), standing_offset=0, seen=[]))
                wake.tick()
                message = run.call_args.args[0][-2]
                self.assertIn('2 matching failures', message)
                self.assertNotIn('seed-1', message)
                batch = json.loads(wake.STATE.read_text())['standing_batch']
                self.assertEqual(batch['reports'], [r['trial'] for r in rows[1:]])
                wake.acknowledge_standing(batch['reports'])
                wake.tick()
                self.assertIn('seed-1', run.call_args.args[0][-2])

    def test_a_restart_retries_only_standing_reports_still_awaiting_review(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ledger = root / 'tight-loop/ledger.jsonl'
            ledger.parent.mkdir()
            first = root / 'bench/runs/stamp-standing-mac/expedition-survival.first'
            second = first.with_name('expedition-survival.second')
            first.mkdir(parents=True)
            second.mkdir()
            now = datetime.now(timezone.utc)
            ledger.write_text(''.join(json.dumps({
                'event': 'trial', 'completed_at': now.isoformat(), 'trial': str(report),
            }) + '\n' for report in (first, second)))
            with patch.multiple(wake, QA=root, HERE=root, PUBLIC=root, STATE=root / 'state', Queue=None), patch.dict(
                wake.os.environ, CODEX_THREAD_ID='01234567-89ab-cdef-0123-456789abcdef'
            ), patch.object(wake.subprocess, 'run') as run, patch.object(wake.time, 'time') as clock:
                (root / 'active-profile.json').write_text('{"Harness":"Codex"}')
                run.return_value = subprocess.CompletedProcess([], 0, stdout='sheet: test.png')
                clock.return_value = now.timestamp()
                wake.register()
                wake.tick()
                self.assertEqual(run.call_count, 3)
                delivered = json.loads(wake.STATE.read_text())
                self.assertIsNone(delivered.get('standing_offset'))
                self.assertEqual(delivered['standing_batch']['offset'], ledger.stat().st_size)
                self.assertIn('acknowledge', run.call_args.args[0][-2])
                wake.acknowledge_standing([first])
                wake.register()
                wake.tick()
                self.assertEqual(run.call_count, 3)
                clock.return_value += wake.FALLBACK_SECONDS + 1
                wake.tick()
                self.assertEqual(run.call_count, 5)
                self.assertEqual(run.call_args_list[-2].args[0][-1], str(second.resolve()))
                self.assertNotIn(str(first.resolve()), run.call_args.args[0][-2])
                wake.acknowledge_standing([second])
                wake.tick()
                settled = json.loads(wake.STATE.read_text())
                self.assertNotIn('standing_batch', settled)
                self.assertEqual(settled['standing_offset'], ledger.stat().st_size)
                self.assertEqual(run.call_count, 5)
