from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest

from campaign_stalls import observe_campaigns, observe_fleet_outcomes, read_packet, stall_events
from incidents import update_incidents


class CampaignStallTests(unittest.TestCase):
    now = 1_796_279_888

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.root = self.home / 'campaigns'
        self.report = self.root / 'expedition-survival.sample'
        self.report.mkdir(parents=True)
        (self.report / 'status').write_text('ready')
        (self.report / 'expedition-objective.json').write_text(json.dumps({'revision': 2, 'objective': 'forage'}))

    def utc(self, offset):
        return datetime.fromtimestamp(self.now + offset, timezone.utc).isoformat()

    def setup_trace(self, positions, earlier=None):
        events = ['Objective: shelter (policy 2). Previous objective shelter: stalled.',
                  'Local navigation: no verified exit after 4 verified steps.',
                  'Objective: forage (policy 2). Previous objective shelter: stalled.',
                  'Local navigation: no verified exit after 3 verified steps.']
        (self.report / 'playtest.log').write_text(''.join(
            f'[{self.utc(-80 + index * 8)}] Fortress | {event}\n' for index, event in enumerate(events)))
        earlier = positions[0] if earlier is None else earlier
        samples = [(-80, earlier), (-64, earlier), *enumerate(positions, -6)]
        (self.report / 'actions.jsonl').write_text(''.join(json.dumps({
            'at': self.utc(offset), 'action': 'observe',
            'observation': {'position': {'x': x, 'y': 75, 'z': 204}, 'inWorld': True,
                            'gameTime': 800_000 + offset, 'dimension': 'minecraft:overworld'},
        }, separators=(',', ':')) + '\n' for offset, x in samples))
        (self.report / 'expedition-review-decisions.jsonl').write_text(''.join(
            json.dumps({'at': self.utc(offset), 'event': event, 'result': result}) + '\n'
            for offset, event, result in [(-25, 'outcome', 'no-acceptance-record'), (-4, 'unavailable', None)]))

    def test_repeated_local_failure_opens_one_incident_that_movement_cannot_close(self):
        self.setup_trace([-8, -7.2, -7.5, -7, -8, -7.4])
        observe_campaigns(self.home, [self.root], self.now)
        event, = stall_events(self.home, self.now)
        packet = read_packet(self.home / event['report'])
        self.assertEqual(packet['stall_count'], 2)
        self.assertEqual(packet['exit_failure_count'], 2)
        self.assertEqual([row['result'] for row in packet['adviser_failures']], ['no-acceptance-record', 'unavailable'])
        self.assertEqual(read_packet(self.report / 'campaign-stall-handoff.json')['status'], 'escalated')
        incidents = update_incidents(self.home, {}, {}, self.now, reports=[event], java={})
        observe_campaigns(self.home, [self.root], self.now + 1)
        self.assertEqual(list(stall_events(self.home, self.now + 1)), [event])
        movement = dict(event, key='a movement receipt', at=self.now + 1, proof=True,
                        scenario=self.report.name)
        after = update_incidents(self.home, incidents, {}, self.now + 1, reports=[event, movement], java={})
        opened, = after['incidents'].values()
        self.assertEqual(opened['attempts'], 1)
        self.assertEqual(opened['state'], 'open')

    def test_traveling_on_new_ground_does_not_trigger_the_local_handoff(self):
        self.setup_trace([0, 4, 8, 12, 16, 20])
        observe_campaigns(self.home, [self.root], self.now)
        self.assertEqual(list(stall_events(self.home, self.now)), [])

    def test_old_objective_failures_do_not_attach_to_a_new_stationary_location(self):
        self.setup_trace([20, 20, 20, 20, 20, 20], earlier=0)
        observe_campaigns(self.home, [self.root], self.now)
        self.assertEqual(list(stall_events(self.home, self.now)), [])

    def test_same_campaign_keeps_distinct_stall_receipts(self):
        self.setup_trace([-8] * 6)
        observe_campaigns(self.home, [self.root], self.now)
        self.now += 100
        self.setup_trace([22] * 6)
        observe_campaigns(self.home, [self.root], self.now)
        events = list(stall_events(self.home, self.now))
        self.assertEqual(len(events), 2)
        self.assertEqual(len({event['scenario'] for event in events}), 2)
        agenda = update_incidents(self.home, {}, {}, self.now, reports=events, java={})
        self.assertEqual(len(agenda['incidents']), 2)

    def test_fleet_escalates_distinct_failed_attempts_and_requires_matching_proof(self):
        pool = self.home / 'pool'
        report = pool / 'mushroom-pool-abcd123-client-29600/build/playtest-reports/expedition-survival.poolrun'
        report.mkdir(parents=True)
        (report / 'campaign-launch').write_text('mode=fresh\nstage=expedition\n')
        trace = report / 'expedition-review-decisions.jsonl'

        def write_trace(*outcomes):
            trace.write_text(''.join(json.dumps({'at': self.utc(offset), 'event': 'outcome',
                'id': attempt, 'goal': goal, 'result': result}) + '\n'
                for offset, attempt, goal, result in outcomes))

        first = (-80, 'first', 'gather-food', 'no-safe-task-boundary')
        second = (-63, 'second', 'gather-food', 'no-progress')
        unrelated = (-60, 'third', 'prepare-bed', 'bed-packed')
        write_trace(first, first, unrelated)
        observe_fleet_outcomes(self.home, pool, self.now)
        self.assertEqual(list(stall_events(self.home, self.now)), [])
        write_trace(first, second, unrelated)
        observe_fleet_outcomes(self.home, pool, self.now)
        observe_fleet_outcomes(self.home, pool, self.now + 1)
        event, = stall_events(self.home, self.now)
        self.assertEqual(event['objective_recovery'], 'gather-food')
        self.assertFalse((report / 'campaign-stall-handoff.json').exists())
        initial = update_incidents(self.home, {}, {}, self.now, reports=[event], java={})
        write_trace(first, second, unrelated, (-10, 'fourth', 'gather-food', 'made-progress'))
        observe_fleet_outcomes(self.home, pool, self.now + 1)
        rows = list(stall_events(self.home, self.now + 1))
        self.assertEqual(len(rows), 2)
        state = update_incidents(self.home, initial, {}, self.now + 1, reports=rows, java={})
        confirmed, = state['incidents'].values()
        self.assertEqual(confirmed['state'], 'resolved')
