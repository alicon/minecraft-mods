from pathlib import Path
import fcntl
import plistlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from application import Application, set_enabled
from control import APPLICATION_PAUSE, APPLICATION_PAUSE_OWNER, apply_command
from install import application_plist, bootstrap_job, install_job
from supervisor import read_json, write_json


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

    def test_application_owns_the_existing_java_ship_runner(self):
        release = self.home / 'release-autopilot'
        script = release / 'source/tools/mushroom-release/java_autopilot.py'
        script.parent.mkdir(parents=True)
        script.touch()
        runs = []

        def spawn(command, **options):
            if command[2] == str(script) and command[-1] == 'promote':
                self.assertEqual(command[3:], ['--qa-home', str(self.home), '--mode', 'promote'])
                self.assertEqual(Path(options['stdout'].name), release / 'promote.log')
                self.assertIs(options['stderr'], subprocess.STDOUT)
                runs.append(command)
            return Child(len(runs) + 1)

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        self.assertEqual(runs, [])
        app.children['coordinator'].code = 0
        app.tick(102)
        self.assertEqual(len(runs), 1)
        app.tick(148)
        self.assertEqual(len(runs), 1)
        app.children['ship'].code = 0
        app.tick(150)
        self.assertEqual(len(runs), 2)
        set_enabled(self.home, False)
        app.children['ship'].code = 0
        app.tick(198)
        self.assertEqual(len(runs), 2)

    def test_application_owns_the_bedrock_ship_runner(self):
        release = self.home / 'release-autopilot'
        script = release / 'source/tools/mushroom-release/bedrock_autopilot.py'
        script.parent.mkdir(parents=True)
        script.touch()
        runs = []

        def spawn(command, **options):
            if command[2] == str(script):
                self.assertEqual(command[3:], ['--qa-home', str(self.home), '--mode', 'promote'])
                self.assertEqual(Path(options['stdout'].name), release / 'bedrock-promote.log')
                self.assertIs(options['stderr'], subprocess.STDOUT)
                runs.append(command)
            return Child(len(runs) + 1)

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        self.assertEqual(runs, [])
        app.children['coordinator'].code = 0
        app.tick(102)
        self.assertEqual(len(runs), 1)
        app.children['bedrock_ship'].code = 0
        app.tick(161)
        self.assertEqual(len(runs), 1)
        app.tick(162)
        self.assertEqual(len(runs), 2)

    def test_application_measures_releases_while_the_promoter_is_busy(self):
        release = self.home / 'release-autopilot'
        script = release / 'source/tools/mushroom-release/java_autopilot.py'
        script.parent.mkdir(parents=True)
        script.touch()
        modes = []

        def spawn(command, **options):
            if command[2] == str(script):
                mode = command[-1]
                self.assertEqual(command[3:], ['--qa-home', str(self.home), '--mode', mode])
                self.assertEqual(Path(options['stdout'].name), release / f'{mode}.log')
                modes.append(mode)
            return Child(len(modes) + 1)

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        app.children['coordinator'].code = 0
        app.tick(102)
        self.assertCountEqual(modes, ['promote', 'compare'])
        app.tick(155)
        self.assertCountEqual(modes, ['promote', 'compare'])
        app.children['release_compare'].code = 0
        app.tick(161)
        self.assertCountEqual(modes, ['promote', 'compare'])
        app.tick(162)
        self.assertCountEqual(modes, ['promote', 'compare', 'compare'])
        set_enabled(self.home, False)
        app.children['release_compare'].code = 0
        app.tick(224)
        self.assertCountEqual(modes, ['promote', 'compare', 'compare'])

    def test_strategy_research_runs_under_the_coordinator_without_overlap(self):
        meta = self.home / 'meta-supervisor'
        meta.mkdir()
        (meta / 'strategy_research.py').touch()
        self.app.tick(100)
        self.assertNotIn('strategy_research', self.started)
        self.app.children['coordinator'].code = 0
        self.app.tick(102)
        self.assertEqual(self.started.count('strategy_research'), 1)
        self.app.tick(146)
        self.app.children['coordinator'].code = 0
        self.app.tick(148)
        self.assertEqual(self.started.count('strategy_research'), 1)
        self.app.children['strategy_research'].code = 0
        self.app.tick(149)
        # Finishing a research job alone cannot trigger more research.
        self.assertEqual(self.started.count('strategy_research'), 1)
        self.app.tick(177)
        self.app.children['coordinator'].code = 0
        self.app.tick(179)
        self.assertEqual(self.started.count('strategy_research'), 2)

    def test_steward_needs_a_completed_review_even_when_five_minutes_have_passed(self):
        meta = self.home / 'meta-supervisor'
        meta.mkdir(exist_ok=True)
        (meta / 'steward.py').touch()
        self.app.tick(100)
        self.app.children['coordinator'].code = 0
        self.app.tick(102)
        self.assertEqual(self.started.count('steward'), 1)
        self.app.children['steward'].code = 0
        self.app.tick(401)
        self.app.tick(402)
        self.assertEqual(self.started.count('steward'), 1)
        self.app.children['coordinator'].code = 0
        self.app.tick(404)
        self.assertEqual(self.started.count('steward'), 2)
        record = read_json(meta / 'application-status.json')['judgment']['steward']
        self.assertEqual(record, {'source': 'coordinator', 'at': 404})

    def test_restart_preserves_the_steward_review_interval(self):
        meta = self.home / 'meta-supervisor'
        meta.mkdir(exist_ok=True)
        (meta / 'steward.py').touch()
        write_json(meta / 'application-status.json', {'judgment': {'steward': {'source': 'trial_judgment', 'at': 100}}})
        app = Application(self.home, spawn=self.spawn)
        app.tick(200)
        app.children['coordinator'].code = 0
        app.tick(202)
        self.assertNotIn('steward', self.started)
        app.tick(401)
        app.children['coordinator'].code = 0
        app.tick(403)
        self.assertEqual(self.started.count('steward'), 1)

    def test_judgment_starts_research_only_after_a_successful_review(self):
        meta = self.home / 'meta-supervisor'
        meta.mkdir()
        (meta / 'strategy_research.py').touch()
        script = self.home / 'tight-loop/app/tight_loop.py'
        script.parent.mkdir(parents=True)
        script.touch()
        (script.parent / 'phase-ready').touch()
        started = []

        def spawn(command, **_):
            started.append(Path(command[2]).stem)
            return Child(len(started))

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        app.children['coordinator'].code = 0
        app.tick(102)
        app.children['strategy_research'].code = 0
        app.tick(135)
        app.tick(148)
        self.assertEqual(started.count('strategy_research'), 1)
        app.children['trial_judgment'].code = 1
        app.tick(149)
        self.assertEqual(started.count('strategy_research'), 1)
        app.children['trial_judgment'].code = 0
        app.tick(151)
        self.assertEqual(started.count('strategy_research'), 2)
        record = read_json(meta / 'application-status.json')['judgment']['strategy_research']
        self.assertEqual(record, {'source': 'trial_judgment', 'at': 151})

    def test_restart_keeps_the_hourly_convergence_limit_but_accepts_new_work(self):
        checkout = self.home / 'checkout'
        script = checkout / 'tools/mushroom-bench/converge.py'
        script.parent.mkdir(parents=True)
        script.touch()
        config = self.home / 'knowledge/convergence-config.json'
        config.parent.mkdir()
        write_json(config, {'checkout': str(checkout)})
        started = []

        def spawn(command, **_):
            started.append(Path(command[2]).stem)
            child = Child(len(started))
            child.code = 0
            return child

        for now in (100, 130, 3700):
            app = Application(self.home, spawn=spawn)
            app.tick(now)
            app.tick(now + 2)
            self.assertEqual(started.count('converge'), 1 if now < 3700 else 2)
        self.assertEqual(started.count('incident_worker'), 3)

    def test_bootstrap_retries_after_launchd_reports_a_transient_reload_error(self):
        plist = self.home / 'qa.plist'
        error = subprocess.CalledProcessError(5, 'launchctl', stderr='Bootstrap failed: 5: Input/output error')
        with (patch('install.subprocess.run', side_effect=[error, None]) as launch,
              patch('install.time.sleep') as pause):
            bootstrap_job('gui/501', plist)
        self.assertEqual(launch.call_count, 2)
        pause.assert_called_once_with(1)

    def test_application_runs_one_watcher_lesson_pass_each_half_hour(self):
        script = self.home / 'release-autopilot/source/tools/mushroom-watcher/sleep.py'
        script.parent.mkdir(parents=True)
        script.touch()
        (self.home / 'meta-supervisor').mkdir()
        write_json(self.home / 'meta-supervisor/config.json', {'watcher_lessons_daily_usd': 7})
        passes = []

        def spawn(command, **options):
            child = Child(len(passes) + 1)
            if command[2] == str(script):
                self.assertEqual(command[2:], [str(script)])
                self.assertEqual(options['env']['MUSHROOM_QA_HOME'], str(self.home))
                self.assertEqual(options['env']['MUSHROOM_WATCH_DAILY_USD'], '7')
                passes.append(child)
            else:
                self.assertNotIn('env', options)
                child.code = 0
            return child

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        self.assertFalse(passes)
        app.tick(102)
        self.assertEqual(len(passes), 1)
        app.tick(1902)
        self.assertEqual(len(passes), 1)
        passes[0].code = 0
        set_enabled(self.home, False)
        app.tick(1904)
        self.assertEqual(len(passes), 1)
        set_enabled(self.home, True)
        app.tick(1906)
        self.assertEqual(len(passes), 2)

    def test_trial_judgment_is_a_single_pass_only_after_staging_and_while_enabled(self):
        script = self.home / 'tight-loop/app/tight_loop.py'
        script.parent.mkdir(parents=True)
        script.touch()
        reviews = []

        def spawn(command, **options):
            child = Child(54)
            if str(script) in command:
                self.assertEqual(command[1:], ['-I', str(script), 'phase'])
                self.assertEqual(options['env']['TIGHT_LOOP_HOME'], str(self.home))
                reviews.append(child)
            else:
                child.code = 0
            return child

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        app.tick(102)
        self.assertFalse(reviews)
        (script.parent / 'phase-ready').touch()
        app.tick(104)
        app.tick(120)
        self.assertEqual(len(reviews), 1)
        reviews[0].code = 1
        app.tick(121)
        self.assertEqual(len(reviews), 2)
        self.assertEqual(app.exits['trial_judgment']['code'], 1)
        reviews[-1].code = 0
        app.tick(129)
        self.assertEqual(len(reviews), 2)
        set_enabled(self.home, False)
        app.tick(137)
        self.assertEqual(len(reviews), 2)
        set_enabled(self.home, True)
        app.tick(139)
        self.assertEqual(len(reviews), 3)

    def test_installer_retires_judgment_only_when_staged_and_drained(self):
        from install import JUDGMENT_JOB
        agents = self.home / 'LaunchAgents'
        agents.mkdir()
        meta = self.home / 'meta-supervisor'
        meta.mkdir()
        old = agents / (JUDGMENT_JOB + '.plist')
        old.write_text('old review service')
        script = self.home / 'tight-loop/app/tight_loop.py'
        script.parent.mkdir(parents=True)
        script.touch()
        running = True
        with (patch('install.inspect_job', side_effect=lambda name: running if name == JUDGMENT_JOB else None),
              patch('install.subprocess.run') as ctl):
            with self.assertRaisesRegex(RuntimeError, 'Stage'):
                install_job(agents, meta)
            (script.parent / 'phase-ready').touch()
            with self.assertRaisesRegex(RuntimeError, 'finishing'):
                install_job(agents, meta)
            ctl.assert_not_called()
            running = False
            install_job(agents, meta)
        self.assertFalse(old.exists())
        self.assertEqual((meta / 'standalone-tight-loop.plist').read_text(), 'old review service')

    def test_installer_preserves_the_retired_strategy_launch_agent(self):
        agents = self.home / 'LaunchAgents'
        agents.mkdir()
        meta = self.home / 'meta-supervisor'
        meta.mkdir()
        label = 'com.alicon.mushroom-strategy-research'
        legacy = agents / (label + '.plist')
        legacy.write_text('previous strategy configuration')
        with (patch('install.inspect_job', side_effect=lambda name: False if name == label else None),
              patch('install.subprocess.run') as ctl):
            install_job(agents, meta)
        self.assertEqual([call.args[0][1] for call in ctl.call_args_list], ['bootout', 'bootstrap'])
        self.assertTrue(ctl.call_args_list[0].args[0][-1].endswith('/' + label))
        self.assertFalse(legacy.exists())
        self.assertEqual((meta / 'standalone-strategy-research.plist').read_text(), 'previous strategy configuration')

    def test_watcher_migration_preserves_budget_and_app_checks_while_enabled(self):
        from install import fold_watcher_timer
        from supervisor import WATCHER_JOB, job_target
        agents = self.home / 'LaunchAgents'
        meta = self.home / 'meta-supervisor'
        old = self.home / 'releases/watcher-old/source/tools/mushroom-watcher'
        live = self.home / 'release-autopilot/source/tools/mushroom-watcher'
        for folder in (agents, meta, old, live, self.home / 'brain'):
            folder.mkdir(parents=True)
        script = live / 'watch_all.py'
        script.write_text("parser.add_argument('--until-idle')")
        plist = agents / (WATCHER_JOB + '.plist')
        original = dict(Label=WATCHER_JOB, WorkingDirectory=str(old), KeepAlive=True, RunAtLoad=True,
                        EnvironmentVariables={'MUSHROOM_WATCH_DAILY_USD': '7.50'},
                        ProgramArguments=['/usr/bin/python3', '-u', str(old / 'watch_all.py')])
        plist.write_bytes(plistlib.dumps(original))
        starts = []
        def spawn(command, **options):
            if command[0] == '/bin/launchctl':
                starts.append(command)
            return Child(20 + len(starts))
        app = Application(self.home, spawn=spawn)
        app.tick(100)
        app.children['coordinator'].code = 0
        app.tick(101)
        self.assertFalse(starts)
        with patch('install.inspect_job', return_value=True) as active, patch('install.subprocess.run') as ctl:
            with self.assertRaisesRegex(RuntimeError, 'still running'):
                fold_watcher_timer(agents, meta)
            ctl.assert_not_called()
            active.return_value = False
            fold_watcher_timer(agents, meta)
            self.assertEqual(ctl.call_count, 2)
            fold_watcher_timer(agents, meta)
            self.assertEqual(ctl.call_count, 2)
        self.assertEqual((meta / 'standalone-watch-all.plist').read_bytes(), plistlib.dumps(original))
        config = plistlib.loads(plist.read_bytes())
        self.assertFalse(set(config).intersection(('KeepAlive', 'StartInterval', 'RunAtLoad')))
        self.assertEqual(config['EnvironmentVariables'], original['EnvironmentVariables'])
        self.assertEqual(config['WorkingDirectory'], str(live))
        self.assertEqual(config['ProgramArguments'], ['/usr/bin/python3', '-u', str(script), '--until-idle'])
        app.tick(102)
        app.tick(103)
        self.assertEqual(starts, [['/bin/launchctl', 'kickstart', job_target(WATCHER_JOB)]])
        app.children['watcher_experiment'].code = 0
        app.tick(117)
        self.assertEqual(len(starts), 2)
        set_enabled(self.home, False)
        app.children['watcher_experiment'].code = 0
        app.tick(132)
        self.assertEqual(len(starts), 2)

    def test_noelle_needs_the_native_reservation_and_a_pin_and_respects_pause(self):
        from supervisor import job_target
        script = self.home / 'noelle-lane/source/tools/mushroom-bench/noelle_lane.py'
        script.parent.mkdir(parents=True)
        script.touch()
        starts = []

        def spawn(command, **options):
            if command[0] == '/bin/launchctl':
                starts.append(command)
            return Child(20 + len(starts))

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        app.children['coordinator'].code = 0
        app.tick(101)
        self.assertFalse(starts)
        (self.home / 'releases').mkdir(exist_ok=True)
        write_json(self.home / 'releases/production-mac-java.json', {'revision': 'e' * 40})
        app.tick(102)
        self.assertFalse(starts)
        reservation = self.home / 'dads-beast/paused'
        reservation.parent.mkdir(exist_ok=True)
        reservation.write_text('reserved by the owner')
        app.tick(103)
        app.tick(104)
        self.assertEqual(starts, [['/bin/launchctl', 'kickstart', job_target('com.alicon.mushroom-noelle-lane')]])
        app.children['noelle_experiment'].code = 0
        app.tick(162)
        self.assertEqual(len(starts), 1)
        app.tick(163)
        self.assertEqual(len(starts), 2)
        set_enabled(self.home, False)
        app.children['noelle_experiment'].code = 0
        app.tick(225)
        self.assertEqual(len(starts), 2)
        self.assertEqual(reservation.read_text(), 'reserved by the owner')

    def test_server_experiments_need_configuration_and_follow_one_clock(self):
        from supervisor import job_target
        label = 'com.alicon.mushroom-background-bedrock'
        lane = self.home / 'background-bedrock'
        lane.mkdir()
        (lane / 'runner.py').touch()
        starts = []

        def spawn(command, **options):
            if command[0] == '/bin/launchctl':
                starts.append(command)
            return Child(20 + len(starts))

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        app.children['coordinator'].code = 0
        app.tick(102)
        self.assertEqual(starts, [])
        (lane / 'config.json').write_text('{}')
        app.tick(104)
        app.tick(120)
        self.assertEqual(starts, [['/bin/launchctl', 'kickstart', job_target(label)]])
        app.children['server_experiment'].code = 0
        app.tick(121)
        app.children['server_experiment'].code = 0
        app.tick(135)
        self.assertEqual(len(starts), 2)
        app.tick(136)
        self.assertEqual(len(starts), 3)
        set_enabled(self.home, False)
        app.children['server_experiment'].code = 0
        app.tick(155)
        self.assertEqual(len(starts), 3)

    def test_retail_experiments_require_configuration_and_respect_the_thirty_second_clock(self):
        from supervisor import RETAIL_JOB, job_target
        lane = self.home / 'mac-bedrock'
        lane.mkdir()
        (lane / 'runner.py').touch()
        launches = []

        def spawn(command, **options):
            if command[0] == '/bin/launchctl':
                launches.append(command)
            return Child(20 + len(launches))

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        app.children['coordinator'].code = 0
        app.tick(102)
        self.assertEqual(launches, [])
        (lane / 'config.json').write_text('{}')
        app.tick(104)
        app.children['retail_experiment'].code = 0
        app.tick(133)
        self.assertEqual(launches, [['/bin/launchctl', 'kickstart', job_target(RETAIL_JOB)]])
        app.tick(134)
        self.assertEqual(len(launches), 2)
        set_enabled(self.home, False)
        app.children['retail_experiment'].code = 0
        app.tick(164)
        self.assertEqual(len(launches), 2)

    def test_noelle_migration_keeps_the_worker_on_demand_after_idle(self):
        from install import fold_noelle_timer
        from supervisor import NOELLE_JOB
        lane = self.home / 'noelle-lane/source/tools/mushroom-bench'
        meta = self.home / 'meta-supervisor'
        agents = self.home / 'LaunchAgents'
        for folder in (lane, meta, agents):
            folder.mkdir(parents=True, exist_ok=True)
        plist = agents / (NOELLE_JOB + '.plist')
        demand = dict(Label=NOELLE_JOB, ThrottleInterval=120, WorkingDirectory=str(lane),
                      ProgramArguments=['/usr/bin/python3', '-uB', str(lane / 'noelle_lane.py')])
        original = dict(demand, KeepAlive=True, RunAtLoad=True)
        plist.write_bytes(plistlib.dumps(original))
        with patch('install.inspect_job', return_value=True) as active, patch('install.subprocess.run') as ctl:
            with self.assertRaisesRegex(RuntimeError, 'still running'):
                fold_noelle_timer(agents, meta)
            active.return_value = False
            with (self.home / 'noelle-lane/runner.lock').open('a') as lease:
                fcntl.flock(lease, fcntl.LOCK_EX)
                with self.assertRaisesRegex(RuntimeError, 'still running'):
                    fold_noelle_timer(agents, meta)
            ctl.assert_not_called()
            fold_noelle_timer(agents, meta)
            fold_noelle_timer(agents, meta)
            self.assertEqual([call.args[0][1] for call in ctl.call_args_list], ['bootout', 'bootstrap'])
        self.assertEqual(plistlib.loads(plist.read_bytes()), demand)
        self.assertEqual(plistlib.loads((meta / 'standalone-noelle.plist').read_bytes()), original)

    def test_server_timer_migration_waits_for_the_world_and_preserves_runner_control(self):
        from install import fold_server_timer
        self.check_runner_migration('background-bedrock', 'com.alicon.mushroom-background-bedrock',
                                    'standalone-server.plist', 15, fold_server_timer)

    def test_retail_timer_migration_waits_for_the_world_and_keeps_its_environment(self):
        from install import fold_retail_timer
        self.check_runner_migration('mac-bedrock', 'com.alicon.mushroom-mac-bedrock',
                                    'standalone-retail.plist', 30, fold_retail_timer)

    def check_runner_migration(self, directory, label, backup, interval, fold):
        agents, meta, lane = self.home / 'LaunchAgents', self.home / 'meta-supervisor', self.home / directory
        for folder in (agents, meta, lane):
            folder.mkdir()
        on_demand = dict(Label=label, WorkingDirectory=str(lane),
                         EnvironmentVariables={'DEVELOPER_DIR': '/Library/Developer/CommandLineTools'},
                         ProgramArguments=['/usr/bin/python3', str(lane / 'runner.py')],
                         StandardOutPath=str(lane / 'runner.log'), StandardErrorPath=str(lane / 'runner.err'))
        original = dict(on_demand, RunAtLoad=True, StartInterval=interval)
        plist = agents / (label + '.plist')
        plist.write_bytes(plistlib.dumps(original))
        with patch('install.inspect_job', return_value=False), patch('install.subprocess.run') as ctl:
            with (lane / 'runner.lock').open('a') as lease:
                fcntl.flock(lease, fcntl.LOCK_EX)
                with self.assertRaises(RuntimeError):
                    fold(agents, meta)
            ctl.assert_not_called()
            fold(agents, meta)
            fold(agents, meta)
            self.assertEqual([call.args[0][1] for call in ctl.call_args_list], ['bootout', 'bootstrap'])
        self.assertEqual(plistlib.loads(plist.read_bytes()), on_demand)
        self.assertEqual(plistlib.loads((meta / backup).read_bytes()), original)

    def test_pool_health_checks_respect_app_pause_and_keep_the_operator_hold(self):
        from supervisor import JAVA_JOB, job_target
        pool = self.home / 'dads-beast'
        pool.mkdir()
        held = pool / 'paused'
        held.write_text('operator-pause')
        script = pool / 'pool_supervisor.py'
        script.touch()
        requests = []

        def spawn(command, **options):
            if command[0] == '/bin/launchctl':
                requests.append(command)
            return Child(20 + len(requests))

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        app.children['coordinator'].code = 0
        app.tick(102)
        self.assertEqual(requests, [])
        (pool / 'pool-config.json').write_text('{}')
        app.tick(104)
        app.tick(196)
        self.assertEqual(requests, [['/bin/launchctl', 'kickstart', job_target(JAVA_JOB)]])
        app.children['java_experiment'].code = 0
        set_enabled(self.home, False)
        app.tick(198)
        self.assertEqual(len(requests), 1)
        set_enabled(self.home, True)
        app.tick(200)
        app.children['java_experiment'].code = 0
        app.tick(289)
        self.assertEqual(len(requests), 2)
        app.tick(290)
        self.assertEqual(len(requests), 3)
        self.assertEqual(held.read_text(), 'operator-pause')

    def test_pool_install_waits_for_an_idle_dispatcher_and_preserves_independent_games(self):
        from install import fold_java_timer
        from supervisor import JAVA_JOB
        agents, meta, pool = self.home / 'LaunchAgents', self.home / 'meta-supervisor', self.home / 'dads-beast'
        for folder in (agents, meta, pool):
            folder.mkdir()
        original = dict(Label=JAVA_JOB, StartInterval=90, RunAtLoad=True, AbandonProcessGroup=True,
                        ProgramArguments=['/usr/bin/python3', str(pool / 'pool_supervisor.py')],
                        WorkingDirectory=str(pool), EnvironmentVariables={'DEVELOPER_DIR': 'Xcode'})
        plist = agents / (JAVA_JOB + '.plist')
        plist.write_bytes(plistlib.dumps(original))
        with (patch('install.inspect_job', return_value=True) as loaded, patch('install.subprocess.run') as ctl):
            with self.assertRaises(RuntimeError):
                fold_java_timer(agents, meta)
            loaded.return_value = False
            with (pool / 'pool-supervisor.lock').open('a') as lease:
                fcntl.flock(lease, fcntl.LOCK_EX)
                with self.assertRaises(RuntimeError):
                    fold_java_timer(agents, meta)
            ctl.assert_not_called()
            self.assertEqual(plistlib.loads(plist.read_bytes()), original)
            fold_java_timer(agents, meta)
            fold_java_timer(agents, meta)
            self.assertEqual([call.args[0][1] for call in ctl.call_args_list], ['bootout', 'bootstrap'])
        self.assertEqual(plistlib.loads((meta / 'standalone-java.plist').read_bytes()), original)
        expected = {key: value for key, value in original.items() if key not in {'RunAtLoad', 'StartInterval'}}
        self.assertEqual(plistlib.loads(plist.read_bytes()), expected)
        plist.write_bytes(plistlib.dumps({**original, 'AbandonProcessGroup': False}))
        with self.assertRaises(RuntimeError):
            fold_java_timer(agents, meta)

    def test_switch_experiment_requests_one_interactive_invocation_on_app_cadence(self):
        from supervisor import SWITCH_JOB, job_target
        lane = self.home / 'switch-supervisor'
        (lane / 'source').mkdir(parents=True)
        (lane / 'source/lane_supervisor.py').touch()
        (lane / 'config.json').write_text('{}')
        requests = []

        def spawn(command, **options):
            if command[0] == '/bin/launchctl':
                requests.append(command)
            return Child(20 + len(requests))

        app = Application(self.home, spawn=spawn)
        app.tick(100)
        self.assertEqual(requests, [])
        app.children['coordinator'].code = 0
        app.tick(102)
        app.tick(115)
        self.assertEqual(requests, [['/bin/launchctl', 'kickstart', job_target(SWITCH_JOB)]])
        app.children['switch_experiment'].code = 0
        set_enabled(self.home, False)
        app.tick(116)
        self.assertEqual(len(requests), 1)
        set_enabled(self.home, True)
        app.tick(118)
        app.children['switch_experiment'].code = 0
        app.tick(128)
        self.assertEqual(len(requests), 2)
        app.tick(130)
        self.assertEqual(len(requests), 3)

    def test_switch_timer_retires_only_between_games_and_preserves_interactive_controller(self):
        from install import fold_switch_timer
        from supervisor import SWITCH_JOB
        agents, meta, lane = self.home / 'LaunchAgents', self.home / 'meta-supervisor', self.home / 'switch-supervisor'
        for directory in (agents, meta, lane):
            directory.mkdir()
        plist = agents / (SWITCH_JOB + '.plist')
        original = dict(Label=SWITCH_JOB, RunAtLoad=True, StartInterval=12, ProcessType='Interactive',
                        ProgramArguments=['/usr/bin/python3', str(lane / 'source/lane_supervisor.py')],
                        EnvironmentVariables={'PYTHONPATH': str(lane / 'vendor')})
        plist.write_bytes(plistlib.dumps(original))
        (lane / 'paused').write_text('operator-pause')
        with (patch('install.inspect_job', return_value=False), patch('install.subprocess.run') as ctl):
            with (lane / 'supervisor.lock').open('a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                with self.assertRaises(RuntimeError):
                    fold_switch_timer(agents, meta)
                ctl.assert_not_called()
                self.assertEqual(plistlib.loads(plist.read_bytes()), original)
            fold_switch_timer(agents, meta)
            fold_switch_timer(agents, meta)
            self.assertEqual([call.args[0][1] for call in ctl.call_args_list], ['bootout', 'bootstrap'])
        self.assertEqual(plistlib.loads((meta / 'standalone-switch.plist').read_bytes()), original)
        self.assertEqual(plistlib.loads(plist.read_bytes()), {
            key: value for key, value in original.items() if key not in ('StartInterval', 'RunAtLoad')})
        self.assertEqual((lane / 'paused').read_text(), 'operator-pause')

    def test_failed_switch_reload_restores_the_timer(self):
        from install import fold_switch_timer
        from supervisor import SWITCH_JOB
        agents, meta = self.home / 'LaunchAgents', self.home / 'meta-supervisor'
        for directory in (agents, meta, self.home / 'switch-supervisor'):
            directory.mkdir()
        plist = agents / (SWITCH_JOB + '.plist')
        prior = plistlib.dumps(dict(Label=SWITCH_JOB, StartInterval=12, RunAtLoad=True, ProcessType='Interactive'))
        plist.write_bytes(prior)
        with (patch('install.inspect_job', return_value=False), patch('install.subprocess.run'),
              patch('install.bootstrap_job', side_effect=[RuntimeError('bootstrap failed'), None]) as boot):
            with self.assertRaisesRegex(RuntimeError, 'bootstrap failed'):
                fold_switch_timer(agents, meta)
        self.assertEqual(plist.read_bytes(), prior)
        self.assertEqual(boot.call_count, 2)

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

    def test_bedrock_coverage_uses_triage_on_the_five_minute_cadence(self):
        meta = self.home / 'meta-supervisor'
        meta.mkdir()
        (meta / 'triage.py').touch()
        write_json(meta / 'steward-config.json', {'notify_thread': 'existing-triage-destination'})
        dispatched = []

        def spawn(command, **_):
            dispatched.append(command[2:])
            child = Child(len(dispatched))
            child.code = 0
            return child

        application = Application(self.home, spawn=spawn)
        expected = [str(meta / 'triage.py'), '--qa-home', str(self.home), '--coverage-only',
                    '--notify-thread', 'existing-triage-destination']
        application.tick(100)
        self.assertNotIn(expected, dispatched)
        application.tick(102)
        application.tick(401)
        self.assertEqual(dispatched.count(expected), 1)
        application.tick(402)
        self.assertEqual(dispatched.count(expected), 2)


if __name__ == '__main__':
    unittest.main()
