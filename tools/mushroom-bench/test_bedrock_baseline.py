from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from bedrock_baseline import baselines
from bedrock_results import bench_receipts
from fixtures import write_json
from incidents import RUNNERS
from kb import main as knowledge, writer
from plateau import utc


AT = utc('2026-12-23T00:00:00Z')
REVISION = 'a' * 40


class BedrockBaselineTest(unittest.TestCase):
    def test_replays_count_independent_native_episodes_under_the_exact_recorded_inputs(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)

            def episode(lane, key, status='passed', **data):
                root, prefix, filename = RUNNERS[lane]
                run = prefix + key
                native = home / root / run / filename
                source = {'run': run, 'revision': REVISION, 'status': status, 'observed_at': AT.isoformat(),
                          'scenario_id': 'companion', 'route': 'disposable local world', 'input': 'keyboard', **data}
                write_json(native, source)
                for row in bench_receipts(lane, native, source, AT.timestamp()):
                    write_json(home / 'bench/results' / REVISION / f'bedrock-{row["platform"]}-{run}.json', row)
                return native

            mac, switch, server = 'Mac · Bedrock', 'Switch · Bedrock', 'Windows · Bedrock server'
            mac_input = {'client': 'Minecraft for Windows 1.26.6501.0 via Blockintosh', 'fixture_sha256': 'a' * 64}
            episode(mac, 'pass', **mac_input)
            episode(mac, 'fail', 'failed', **mac_input)
            episode(mac, 'rig', 'blocked', **mac_input)
            episode(mac, 'different-world', generated_fixture_sha256='b' * 64, **mac_input)
            episode(mac, 'different-version', **dict(mac_input, client='Minecraft for Windows 1.26.6600.0'))
            (episode(mac, 'marked', **mac_input).parent / '.mushroom-text-only').touch()
            switch_input = {'observed_client_version': '26.70', 'input': 'controller', 'addon_sha256': 'c' * 64}
            episode(switch, 'pass-one', variation_seed=12, **switch_input)
            episode(switch, 'pass-two', variation_seed=12, **switch_input)
            episode(switch, 'different-seed', variation_seed=30, **switch_input)
            episode(switch, 'no-addon', variation_seed=12, observed_client_version='26.70')
            linux_input = {'execution_platform': 'linux', 'addon_sha256': 'd' * 64, 'server_sha256': 'e' * 64, 'seed': 12}
            episode(server, 'pass', gameplay_evidence={'rounds': 1}, **linux_input)
            episode(server, 'failed-assertion', 'failed', **linux_input)
            episode(server, 'different-server', **dict(linux_input, server_sha256='f' * 64))

            rows = baselines(home, AT, AT)['lanes']
            scored, = rows['mac-bedrock']['repeats']
            self.assertEqual(scored['input']['identity'], 'fixture-digest')
            self.assertEqual((scored['passed'], scored['scored'], scored['unscored_harness']), (1, 2, 1))
            self.assertEqual(scored['observed_pair_disagreement'], 1)
            self.assertGreater(scored['pass_rate_wilson95'][1], 0.5)
            self.assertEqual(rows['mac-bedrock']['unrepeated_inputs'], 2)
            switched, = rows['switch']['repeats']
            self.assertEqual(switched['input']['identity'], 'reported-seed')
            self.assertEqual((switched['scored'], switched['observed_pair_disagreement']), (2, 0))
            self.assertEqual(rows['switch']['insufficient_input_identity'], 1)
            simulated, = rows['linux-bedrock']['repeats']
            self.assertEqual(simulated['input']['client_or_server'], 'e' * 64)
            self.assertEqual((simulated['passed'], simulated['scored']), (1, 2))
            self.assertEqual(rows['windows-bedrock']['outcomes'], {})

    def test_knowledge_retains_immutable_exact_cohorts_without_importing_scores(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'public'
            database = root / 'scratch/knowledge.sqlite3'
            fixture = 'c' * 64
            other = 'd' * 64

            def episode(name, *, lane='Mac · Bedrock', revision=REVISION, segment='trail', seed=21,
                        world_digest=fixture, status='passed', **extra):
                folder, prefix, filename = RUNNERS[lane]
                run = prefix + name
                native = source / folder / run / filename
                data = {'run': run, 'revision': revision, 'status': status, 'observed_at': AT.isoformat(),
                        'scenario_id': segment, 'client': 'Minecraft for Windows 1.26.6501.0 via Blockintosh',
                        'route': 'disposable local world', 'input': 'keyboard', 'seed': seed,
                        'generated_fixture_sha256': world_digest, **extra}
                write_json(native, data)
                for row in bench_receipts(lane, native, data, AT.timestamp()):
                    write_json(source / 'bench/results' / revision / f'bedrock-{row["platform"]}-{run}.json', row)
                return native

            def cli(*args, code=0):
                with patch('sys.argv', ['kb.py', '--database', str(database), *args]), \
                        redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
                    self.assertEqual(knowledge(), code, err.getvalue())
                return json.loads(out.getvalue()) if code == 0 else err.getvalue()

            def record(*, code=0, until=AT.isoformat()):
                return cli('ingest-bedrock-baselines', '--source-qa-home', str(source),
                           '--since', AT.isoformat(), '--until', until, code=code)

            def find(platform='mac-bedrock', revision=REVISION, segment='trail', *, seed=21, digest=None):
                arguments = [] if seed is None else ['--seed', str(seed)]
                if digest:
                    arguments.extend(['--fixture-sha256', digest])
                return cli('bedrock-baselines', '--platform', platform, '--revision', revision,
                           '--segment', segment, *arguments)

            with writer(database) as db:
                db.execute("INSERT INTO run(id, outcome, source) VALUES ('existing-java', 'pass', 'bench')")

            episode('control-one')
            episode('control-two', status='failed')
            episode('control-rig', status='blocked')
            episode('variant-one', world_digest=other)
            episode('variant-two', world_digest=other)
            episode('different-seed-one', seed=22)
            episode('different-seed-two', seed=22)
            episode('different-segment-one', segment='care')
            episode('different-segment-two', segment='care')
            episode('different-build-one', revision='b' * 40)
            episode('different-build-two', revision='b' * 40)
            for key in ('linux-one', 'linux-two'):
                episode(key, lane='Windows · Bedrock server', execution_platform='linux', server_sha256='e' * 64)
            (episode('private').parent / '.mushroom-text-only').touch()
            linked = episode('linked')
            linked.rename(linked.with_suffix('.saved'))
            linked.symlink_to(linked.with_suffix('.saved'))

            self.assertEqual(record(), {'inserted': 6, 'duplicates': 0})
            self.assertEqual(record(), {'inserted': 0, 'duplicates': 6})
            control, = find(digest=fixture)
            self.assertEqual((control['platform'], control['passed'], control['scored'], control['unscored_harness']),
                             ('mac-bedrock', 1, 2, 1))
            self.assertEqual(control['observed_pair_disagreement'], 1)
            self.assertEqual({row['run'] for row in control['episodes']},
                             {'mac-bedrock-control-one', 'mac-bedrock-control-two', 'mac-bedrock-control-rig'})
            self.assertEqual(len(find()), 2)
            self.assertEqual(len(find(seed=None, digest=fixture)), 2)
            self.assertEqual(find(seed=23, digest=fixture), [])
            self.assertEqual(find(platform='windows-bedrock'), [])
            self.assertEqual(find(platform='linux-bedrock')[0]['input']['client_or_server'], 'e' * 64)
            self.assertEqual(find(revision='b' * 40)[0]['passed'], 2)
            self.assertEqual(find(segment='care')[0]['passed'], 2)
            self.assertEqual(find(revision='f' * 40), [])

            episode('arrived-later', status='failed')
            self.assertIn('already stored with different episodes', record(code=1))
            self.assertEqual(find(digest=fixture), [control])
            self.assertEqual(record(until='2026-12-23T00:01:00Z'), {'inserted': 6, 'duplicates': 0})
            self.assertEqual([row['scored'] for row in find(digest=fixture)], [3, 2])
            with sqlite3.connect(database) as db:
                self.assertEqual(db.execute('SELECT id, outcome FROM run').fetchall(), [('existing-java', 'pass')])
                self.assertEqual(db.execute('SELECT count(*) FROM gate_generation').fetchone()[0], 0)
