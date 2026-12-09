from pathlib import Path
import plistlib
import tempfile
import unittest

from application import Application, set_enabled
from control import APPLICATION_PAUSE, APPLICATION_PAUSE_OWNER, apply_command
from install import application_plist
from measure import reconcile
from supervisor import write_json


class Child:
    def __init__(self, pid):
        self.pid = pid
        self.code = None

    def poll(self):
        return self.code


class ApplicationTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.started = []
        self.app = Application(self.home, spawn=self.spawn)

    def spawn(self, command, **options):
        phase = Path(command[2]).stem
        self.started.append(phase)
        self.assertEqual(command[-2:], ['--qa-home', str(self.home)])
        self.assertEqual(options['cwd'], self.home / 'meta-supervisor')
        return Child(len(self.started))

    def test_measure_reads_the_current_runtime_declaration_on_each_tick(self):
        meta = self.home / 'meta-supervisor'
        meta.mkdir()
        self.assertIsNone(reconcile(self.home)['declared_gate'])
        declaration = dict(host='linux', base='1' * 40, candidate='2' * 40,
                           stage='reach-portal-room', pairs=30, issue=301,
                           public_roster='3' * 64, held_out_commitment='4' * 64,
                           gate_home='feature-evidence/round/gate-home',
                           declaration='https://github.com/alicon/minecraft-mods/issues/301#issuecomment-1')
        path = meta / 'declared-round.json'
        write_json(path, declaration)
        self.assertEqual(reconcile(self.home)['declared_gate']['candidate'], '2' * 40)
        write_json(path, dict(declaration, candidate='5' * 40))
        self.assertEqual(reconcile(self.home)['declared_gate']['candidate'], '5' * 40)

    def test_application_starts_the_agent_after_the_coordinator_and_never_overlaps_it(self):
        self.app.tick(100)
        self.assertEqual(self.started, ['supervisor'])
        self.app.children['coordinator'].code = 0
        self.app.tick(102)
        self.assertEqual(self.started, ['supervisor', 'incident_worker'])
        self.app.tick(131)
        self.app.children['coordinator'].code = 0
        self.app.tick(134)
        self.assertEqual(self.started, ['supervisor', 'incident_worker', 'supervisor'])
        self.app.children['agent'].code = 0
        self.app.tick(136)
        self.assertEqual(self.started[-1], 'incident_worker')

    def test_pause_survives_application_restart_and_keeps_existing_device_holds(self):
        mac = self.home / 'mac-bedrock/paused'
        mac.parent.mkdir()
        mac.write_text('operator-pause')
        config = self.home / 'meta-supervisor/config.json'
        config.parent.mkdir()
        config.write_text('{"adapters":{"Mac · Bedrock":{"control_id":"mac-bedrock",'
                          '"job":"com.alicon.mushroom-mac-bedrock","pause_file":"mac-bedrock/paused"}}}')
        set_enabled(self.home, False)
        self.assertTrue((self.home / APPLICATION_PAUSE).exists())
        java = self.home / 'dads-beast/paused'
        self.assertEqual(java.read_text(), APPLICATION_PAUSE_OWNER)
        self.app.tick(100)
        self.app.children['coordinator'].code = 0
        self.app.tick(102)
        self.assertEqual(self.started, ['supervisor'])
        self.app = Application(self.home, spawn=self.spawn)
        self.app.tick(104)
        self.app.children['coordinator'].code = 0
        self.app.tick(106)
        self.assertEqual(self.started, ['supervisor', 'supervisor'])
        self.assertTrue((self.home / APPLICATION_PAUSE).exists())
        command = {'id': 'user-resume', 'target': 'java', 'action': 'resume', 'created': 100}
        state, _ = apply_command(self.home, command, 106, None, None)
        self.assertEqual(state, 'failed')
        command.update(target='switch', action='pause')
        self.assertEqual(apply_command(self.home, command, 106, None, None)[0], 'applied')
        set_enabled(self.home, True)
        self.assertFalse(java.exists())
        self.assertEqual((self.home / 'switch-supervisor/paused').read_text(), 'operator-pause')
        self.assertEqual(mac.read_text(), 'operator-pause')
        self.app.tick(108)
        self.assertEqual(self.started[-1], 'incident_worker')

    def test_convergence_uses_the_configured_checkout_and_runs_hourly(self):
        checkout = self.home / 'checkout'
        converge = checkout / 'tools/mushroom-bench/converge.py'
        converge.parent.mkdir(parents=True)
        converge.touch()
        config = self.home / 'knowledge/convergence-config.json'
        config.parent.mkdir()
        write_json(config, {'checkout': str(checkout)})
        dispatched = []

        def spawn(command, **_):
            dispatched.append(command[2:])
            child = Child(len(dispatched))
            child.code = 0
            return child

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        app.tick(102)
        expected = [str(converge), '--qa-home', str(self.home), '--check', '--publish']
        self.assertEqual(dispatched.count(expected), 1)
        app.tick(3701)
        self.assertEqual(dispatched.count(expected), 1)
        app.tick(3702)
        self.assertEqual(dispatched.count(expected), 2)

    def test_measure_runs_on_healthy_application_cadence_and_respects_pause(self):
        meta = self.home / 'meta-supervisor'
        meta.mkdir()
        (meta / 'measure.py').touch()
        self.app.tick(100)
        self.app.children['coordinator'].code = 0
        self.app.tick(102)
        self.assertEqual(self.started.count('measure'), 1)
        self.app.children['measure'].code = 0
        self.app.tick(104)
        set_enabled(self.home, False)
        self.app.tick(402)
        self.assertEqual(self.started.count('measure'), 1)
        set_enabled(self.home, True)
        self.app.tick(404)
        self.assertEqual(self.started.count('measure'), 2)

    def test_launchd_keeps_one_application_running_after_sign_in(self):
        settings = plistlib.loads(application_plist(self.home / 'meta-supervisor'))
        self.assertTrue(settings['RunAtLoad'])
        self.assertTrue(settings['KeepAlive'])
        self.assertEqual(Path(settings['ProgramArguments'][-1]).name, 'application.py')
        self.assertNotIn('StartInterval', settings)


if __name__ == '__main__':
    unittest.main()
