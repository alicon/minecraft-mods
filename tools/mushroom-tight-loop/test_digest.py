from datetime import datetime, timedelta, timezone
import unittest

import digest


class DigestTest(unittest.TestCase):
    def test_compose_counts_noelle_share_bugs_and_plateaus(self):
        rows = [dict(event='trial', rung='creative-cave', status='failed', trial='/q/bench/creative/x', at='2026-12-10T01:00:00'),
                dict(event='trial', rung='craft-bed', status='finished', trial='/q/bench/runs/x', at='2026-12-10T01:00:00'),
                dict(event='trial', rung='craft-bed', status='failed', trial='/q/bench/runs/y', at='2026-12-10T02:00:00')]
        text = digest.compose(rows, [{'number': 913, 'title': 'x'}], [{'number': 886, 'title': 'Mushroom M0-death · was slain by Ender Dragon'}],
                              [], ['defeat-ender-dragon'], datetime(2026, 12, 10, 8))
        self.assertIn('**3 trials**, 2 failed', text)
        self.assertIn('Noelle scenarios **0%**', text)
        self.assertIn('#886 M0-death · was slain by Ender Dragon', text)
        self.assertIn('defeat-ender-dragon', text)
        self.assertIn('craft-bed 1/2', text)

    def test_due_once_a_day_after_the_hour(self):
        self.assertFalse(digest.due(None, datetime(2026, 12, 10, 7)))
        self.assertTrue(digest.due(None, datetime(2026, 12, 10, 8)))
        self.assertFalse(digest.due('2026-12-10', datetime(2026, 12, 10, 20)))

    def test_github_counts_events_from_the_past_24_hours_and_completed_bugs(self):
        denver = timezone(timedelta(hours=-7))
        now = datetime(2026, 12, 10, 8, tzinfo=denver)
        cutoff = '2026-12-09T15:00:00Z'
        late = '2026-12-09T14:59:59Z'
        future = '2026-12-10T15:00:01Z'
        events = {
            'merged': [dict(number=1, mergedAt=cutoff), dict(number=2, mergedAt=late)],
            'created': [dict(number=3, createdAt=cutoff), dict(number=4, createdAt=future)],
            'closed': [dict(number=5, closedAt=cutoff, stateReason='COMPLETED'),
                       dict(number=6, closedAt=cutoff, stateReason='NOT_PLANNED'),
                       dict(number=7, closedAt=late, stateReason='COMPLETED')],
        }

        def listing(*args):
            search = args[args.index('--search') + 1]
            event, day = search.split(':>=')
            self.assertEqual(day, '2026-12-09')
            self.assertIn(event + 'At', args[args.index('--json') + 1])
            return events[event]

        merged, opened, fixed = digest.github_activity(listing, now)
        self.assertEqual([group[0]['number'] for group in (merged, opened, fixed)], [1, 3, 5])
        self.assertTrue(all(len(group) == 1 for group in (merged, opened, fixed)))


if __name__ == '__main__':
    unittest.main()


class PlayReceiptTest(unittest.TestCase):
    def test_count_named_play_measure_trace_seconds_and_distinguish_missing_time(self):
        row = dict(event='trial', trial='/q/bench/creative/a', rung='noelle-pet-marathon',
                   review='REVIEW gFlbse noelle-pet-maratho finished span 41 trap 0 | no error')
        data = digest.play_totals([row, row, dict(row, trial='/q/bench/creative/b', rung='companion-feed'),
                                   dict(row, trial='/q/bench/creative/c', review='missing | span 64')])
        self.assertEqual(data['noelle'], dict(count=2, measured=1, seconds=41))
        self.assertEqual(data['creative'], dict(count=1, measured=1, seconds=41))
        self.assertEqual(data['other']['count'], 0)

    def test_digest_shares_inventory_cutoff_and_marks_old_data(self):
        now = datetime.now()
        report = dict(items=[dict(number=2, state='blocked', review_at=0, owner='QA', next_action='Confirm readiness')],
                      observed_at=now.timestamp())
        report['history'] = [dict(number=1, check_pr=8, owner='Chief of staff'),
                             dict(number=3, check_pr=9, owner='Chief of staff', decision='intentional')]
        body = digest.compose([], [], [], [], [], now, report)
        self.assertIn('1 overdue', body)
        self.assertIn('1 open', body)
        self.assertIn('PR closures awaiting review · 1 · #1 (PR #8)', body)
        self.assertNotIn('PR #9', body)
        self.assertIn('stale', digest.compose([], [], [], [], [], now + timedelta(hours=1), report))

class WorkerEffort(unittest.TestCase):
    def test_digest_distinguishes_paid_attempts_from_verified_resolutions(self):
        now = datetime(2026,12,11,8)
        data = dict(issues=2, attempts=3, retries=1, escalated=1, reported_tokens=12100, partial_usage=1,
                    worker_s=300, timed=2, jobs=2, verified=0, reopened=0, median_resolution_s=None)
        snapshot = dict(observed_at=now.timestamp(), items=[], effort={'mixed routes': data})
        text = digest.compose([], [], [], [], [], now, snapshot)
        self.assertIn('12,100 reported tokens (1 with incomplete usage)', text)
        self.assertIn('median to verification pending', text)
        data.update(verified=1, reopened=1, median_resolution_s=600)
        text = digest.compose([], [], [], [], [], now, snapshot)
        self.assertIn('1 verified · 1 reopened · median to verification 10.0 min', text)


class ReviewCoverageTest(unittest.TestCase):
    def test_offline_digest_matches_distinct_reports_and_counts_unopened_sheets(self):
        import json
        from pathlib import Path
        import tempfile
        from unittest.mock import patch
        import sys
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mushroom-qa"))
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            chief = home / 'chief-of-staff'
            chief.mkdir()
            (chief / 'standing-review-backlog.json').write_text(json.dumps(
                dict(observed_at=now.isoformat(), pending=dict(mac=3, linux=4))))
            (chief / 'trial-wake.json').write_text(json.dumps(
                dict(observed_at=now.strftime('%Y-%m-%dT%H:%M:%SZ'), pending_public=2)))
            for i, hours in enumerate([1, 3, 26]):
                start = (now - timedelta(hours=hours)).strftime('bedrock-server-%Y%m%dT%H%M%S%fZ')
                run = home / 'background-bedrock/evidence' / start
                run.mkdir(parents=True)
                (run / 'result.json').write_text(json.dumps(dict(
                    run=start, observed_at=(now - timedelta(hours=hours)).isoformat(),
                    status='passed' if i != 1 else 'blocked', paired_rejoin_passed=i == 0)))
            rev = 'b' * 40
            rows = []
            for ident, seed, reason in [('one', 10, 'stuck'), ('two', 10, 'stuck'), ('three', 10, 'hungry'),
                                        ('four', 11, 'stuck'), ('private', 10, 'stuck')]:
                p = home / 'bench/runs' / rev / 'S1-stone' / f'seed-{seed}' / (ident+'-standing-mac') / ('expedition-survival.'+ident)
                p.mkdir(parents=True)
                (p/'contact-sheet.png').write_bytes(b'image')
                (p/'playtest.log').write_text('Result | Run stopped. '+reason)
                if ident == 'private':
                    (p/'.mushroom-private-benchmark').touch()
                rows.append(dict(event='trial', trial=str(p), outcome='fail-bot', rung='S1-stone',
                                 revision=rev, id=ident, status='failed'))
            rows.append(rows[0])
            with patch('visual_review.opportunity', side_effect=lambda runs, p: None if
                       (p/'.mushroom-private-benchmark').exists() else dict(context={'policy':'rules'})):
                summary = digest.owner_coverage(home, rows, now)
            self.assertEqual(summary['pending'], dict(mac=3, linux=4))
            self.assertEqual(sorted(len(group['reports']) for group in summary['groups']), [1, 1, 2])
            text = digest.compose(rows, [], [], [], [], now, coverage=summary)
            self.assertIn('2 additional public', text)
            self.assertIn('Bedrock server · 1/2 passed · 1 paired rejoin', text)
            self.assertIn('7 standing sheets', text)
            self.assertIn('1 repeated failure', text)
            self.assertNotIn(temp, text)
            self.assertNotIn('private', text)
            self.assertIsNone(digest.review_coverage(home, [], now + timedelta(hours=1))['pending'])
