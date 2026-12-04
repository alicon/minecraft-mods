from argparse import Namespace
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from bench import run
from fixtures import write_json
from resource_starts import FAMILIES, read_roster, score_report


PROFILE = {'id': 'desert', 'family': 'desert', 'seed': 21, 'min_travel_blocks': 128,
           'native_profile_sha256': 'b' * 64}
DEFINITIONS = {'S0-adopt': {'id': 'S0-adopt', 'start': {'kind': 'fresh', 'seeds': list(range(1, 11))},
                           'max_ticks': 120, 'pass': {}}}


def action(second, kind, observation):
    return {'at': f'2026-12-04T12:00:{second:02d}Z', 'action': kind, 'observation': observation, 'ok': True}


def position(second, x, wet=False):
    return action(second, 'observe', {'dimension': 'minecraft:overworld', 'inWorld': True,
                                      'inWater': wet, 'position': {'x': x, 'z': 0}})


def inventory(second, item=None):
    return action(second, 'get_inventory', {'slots': [{'id': item, 'count': 1}] if item else []})


class ResourceStartTests(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.roster = self.root / 'roster.json'

    def test_nearby_wood_carried_out_is_not_scored_as_an_escape(self):
        self.trace(position(0, 0), inventory(1), position(2, 5), inventory(3, 'minecraft:oak_log'), position(10, 130),
                   inventory(11, 'minecraft:oak_log'))
        proof = score_report(self.root, PROFILE, 'fail-bot')
        self.assertEqual(proof['outcome'], 'wood-found-within-start')
        self.assertEqual(proof['furthest_blocks'], 130)

    def test_records_first_wood_after_travel_and_water_observation(self):
        self.trace(position(0, 0), inventory(1), position(2, 58, wet=True), position(8, 129),
                   inventory(9, 'minecraft:oak_planks'))
        score = score_report(self.root, PROFILE, 'pass')
        self.assertEqual(score['outcome'], 'wood-reached')
        self.assertEqual(score['first_wood'], {'seconds': 9.0, 'distance_blocks': 129.0, 'item': 'minecraft:oak_planks'})
        self.assertTrue(score['observed_in_water'])
        self.assertEqual(score_report(self.root, PROFILE, 'fail-harness')['outcome'], 'incomplete-evidence')

    def test_rosters_reject_visible_seeds_and_public_holdouts(self):
        write_json(self.roster, {'version': 1, 'cohort': 'creative', 'profiles': [PROFILE | {'seed': 1}]})
        with self.assertRaisesRegex(ValueError, 'frozen seed'):
            read_roster(self.roster, DEFINITIONS, None)
        write_json(self.roster, {'version': 1, 'cohort': 'held-out', 'profiles': [PROFILE]})
        self.roster.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'readable only'):
            read_roster(self.roster, DEFINITIONS, None)
        self.roster.chmod(0o600)
        with self.assertRaisesRegex(ValueError, 'all six'):
            read_roster(self.roster, DEFINITIONS, None)

    def test_private_run_uses_separate_receipts_disables_live_view_and_hides_seed(self):
        profiles = [PROFILE | {'id': family, 'family': family, 'seed': 992876124043 + offset}
                    for offset, family in enumerate(sorted(FAMILIES))]
        write_json(self.roster, {'version': 2, 'cohort': 'held-out', 'profiles': profiles})
        bridge = self.root / 'mac-runtime/mc-agent-mcp-test.jar'
        bridge.parent.mkdir()
        bridge.write_bytes(b'bridge')
        args = Namespace(revision='a' * 40, segments=['S0-adopt'], k=1, tick_rate=20, baseline=False, host='mac',
                         slot_wait=2, resume=[], reattach=[], reattach_mac=[], resource_roster=self.roster)

        def play(_runtime, _jar, revision, _source, report, segment, case, _slot, _lease, _rate, _stop):
            self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_LIVE_VIEW'], '0')
            self.assertEqual(case[1], profiles[0]['seed'])
            return {'fixture': case[0], 'seed': case[1], 'report': str(report), 'outcome': 'fail-bot', 'category': 'test'}

        stdout = StringIO()
        with redirect_stdout(stdout), patch('bench.git', return_value=args.revision), \
                patch('bench.snapshot', return_value=(self.root / 'archive.zip', 'digest')), \
                patch('bench.unpack'), patch('bench.mac_trial_disk_has_room', return_value=True), \
                patch('bench.admit_workers', return_value=[(0, StringIO())]), \
                patch('bench.launch_trial', side_effect=play), patch('bench.discard_mac_fixture_copy'):
            result = run(args, self.root, DEFINITIONS)
        self.assertNotIn(str(profiles[0]['seed']), stdout.getvalue())
        self.assertEqual(result['scope'], 'resource-start')
        private = self.root / 'bench/resource-starts/v2/held-out'
        self.assertEqual(private.stat().st_mode & 0o777, 0o700)
        self.assertTrue((private / 'results' / args.revision / f'{result["run_id"]}.json').is_file())
        self.assertFalse((self.root / 'bench/results').exists())

    def trace(self, *actions):
        (self.root / 'actions.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in actions))


if __name__ == '__main__':
    unittest.main()
