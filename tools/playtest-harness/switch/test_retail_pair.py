import hashlib
import io
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, call, patch
from zipfile import ZipFile

from local_smoke import WorldActivationStalled
from realm_smoke import Blocked
from retail_fixture import LAST_PLAYED, LEVEL_NAME, copy_fixture
from retail_host import (HostScreenTimeout, HostTransportUnavailable, RetailHost, check_storage,
                         matches_retail_world, windows_desktop_blocker, WINDOWS_BOOT_ON_DEMAND)
from retail_lead import LeadView, center_on_target, execute_handoff, lead_view, mouse_correction, use_lead, walk_guest
from retail_pair import REQUIRED_WITNESSES, RetailConnectionFailed, join_with_recovery, marker, matching_row, open_guest_listing, verified_receipts


class RetailPairTests(unittest.TestCase):
    def test_windows_waits_for_the_signed_in_title_to_settle_before_activating_play(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        directory = Path(temporary.name)
        host = RetailHost(directory, directory, {'host_account': 'QAAccount'}, Mock())
        title = 'Play\nSettings\nMarketplace\nQAAccount'
        focus = [{'text': 'Play'}]

        def wait(predicate, label):
            if label == 'the registered Xbox profile at the title':
                self.assertFalse(predicate(title + '\nGeForce Experience in-game overlay'))
                self.assertFalse(predicate(title))
                self.assertFalse(predicate(title + '\nPress Alt+Z'))
                self.assertFalse(predicate(title))
                self.assertTrue(predicate(title))
            return title, focus

        host.wait = wait
        host.focused = Mock(return_value=True)
        host.focused_world = Mock(return_value=True)
        host.key = Mock()
        with patch('retail_host.time.monotonic', side_effect=[1, 2, 4]):
            host.open_world()
        self.assertEqual(host.key.call_args_list, [call('enter'), call('enter')])

    def test_windows_helper_accepts_the_fixture_staging_option(self):
        helper = Path(__file__).resolve().parents[2] / 'mushroom-pool/windows-qa-ssh.py'
        result = subprocess.run([sys.executable, str(helper), '--retail-staging', '--jev'],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 2)
        self.assertIn('--retail-staging must run on its own.', result.stderr)

    def test_windows_stages_the_fixture_over_sftp_before_checking_readiness(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            archive = directory / 'fixture.zip'
            archive.write_bytes(b'fixture')
            host = RetailHost(directory, directory, {
                'archive': str(archive), 'archive_sha256': 'pinned-fixture', 'reference_world': 'reference',
            }, Mock())
            host.wait_for_idle = Mock()
            host.remote = Mock(side_effect=['', '{"status":"ready"}'])
            with patch('retail_host.copy_fixture', return_value=('Mushroom QA 1234567890', b'fixture')):
                host.start()
            host.wait_for_idle.assert_called_once_with()
            staging, readiness = host.remote.call_args_list
            self.assertTrue(staging.kwargs['via_sftp'])
            self.assertNotIn('via_sftp', readiness.kwargs)
            self.assertTrue(host.owned)

    def test_windows_preflight_retries_confirmed_disconnect_before_authentication(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, Mock())
            reset = subprocess.CalledProcessError(
                255, 'ssh', stderr='kex_exchange_identification: read: Connection reset by peer\n')
            idle = subprocess.CompletedProcess('ssh', 0, 'idle\n', '')
            with patch('retail_host.subprocess.run', side_effect=[reset, idle]) as run, \
                    patch('retail_host.time.sleep') as sleep:
                host.wait_for_idle()
            self.assertEqual(run.call_count, 2)
            sleep.assert_called_once_with(12)
            self.assertIn(reset.stderr.strip(), (directory / 'windows-transport.log').read_text())

    def test_scheduler_retries_desktop_ssh_probe_but_respects_the_remote_status(self):
        reset = subprocess.CalledProcessError(255, 'ssh')
        busy = subprocess.CompletedProcess('ssh', 0, 'occupied\n', '')
        with patch('retail_host.subprocess.run', side_effect=[reset, busy]) as run, \
                patch('retail_host.time.sleep') as sleep:
            self.assertEqual(windows_desktop_blocker(Path('/unused')),
                             'Minecraft is already open outside the Windows retail QA worker.')
        self.assertEqual(run.call_count, 2)
        sleep.assert_called_once_with(2)

    def test_linux_boot_avoids_opening_a_windows_qa_connection(self):
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary)
            (home / 'dads-beast').mkdir()
            (home / 'dads-beast/pool-config.json').write_text('{"dads_beast_os":"linux"}')
            host = RetailHost(home, home, {}, Mock())
            with patch('retail_host.subprocess.run') as run:
                self.assertEqual(windows_desktop_blocker(home), WINDOWS_BOOT_ON_DEMAND)
                with self.assertRaisesRegex(HostTransportUnavailable, 'booted on demand'):
                    host.ssh_helper()
                run.assert_not_called()

    def test_windows_timeout_retries_idle_probe_but_never_repeats_a_mutation(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, Mock())
            timeout = subprocess.TimeoutExpired('ssh', 12)
            idle = subprocess.CompletedProcess('ssh', 0, 'idle\n', '')
            with patch('retail_host.subprocess.run', side_effect=[timeout, idle, timeout]) as run, \
                    patch('retail_host.time.sleep') as sleep:
                host.wait_for_idle()
                with self.assertRaises(HostTransportUnavailable):
                    host.remote('Invoke-DisposableHostAction')
            self.assertEqual(run.call_count, 3)
            sleep.assert_called_once_with(12)

    def test_windows_preflight_stops_after_a_command_error(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, Mock())
            failed = subprocess.CalledProcessError(255, 'ssh', stderr='Connection to QA device closed.\n')
            with patch('retail_host.subprocess.run', side_effect=failed) as run:
                with self.assertRaisesRegex(Blocked, 'did not complete the native request'):
                    host.wait_for_idle()
            run.assert_called_once()

    def test_windows_native_command_retries_before_authentication_at_the_same_sequence(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, Mock())
            reset = subprocess.CalledProcessError(
                255, 'ssh', stderr='kex_exchange_identification: read: Connection reset by peer\n')
            acknowledged = subprocess.CompletedProcess('ssh', 0, '{"id":1,"status":"ok"}', '')
            with patch('retail_host.subprocess.run', side_effect=[reset, acknowledged]) as run, \
                    patch('retail_host.time.sleep'):
                self.assertEqual(host.command('capture')['id'], 1)
            self.assertEqual(run.call_count, 2)
            self.assertEqual(run.call_args_list[0].kwargs['input'], run.call_args_list[1].kwargs['input'])
            self.assertEqual(host.sequence, 1)

    def test_windows_cleanup_can_capture_after_the_first_command_never_reached_the_worker(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, Mock())
            reset = subprocess.CalledProcessError(
                255, 'ssh', stderr='kex_exchange_identification: read: Connection reset by peer\n')
            with patch('retail_host.subprocess.run', side_effect=reset), patch('retail_host.time.sleep'):
                with self.assertRaises(HostTransportUnavailable):
                    host.command('key', key='enter')
            self.assertEqual(host.sequence, 0)
            host.one_shot_command = Mock(return_value={'id': 1, 'status': 'ok'})
            self.assertEqual(host.command('capture', cleanup=True)['id'], 1)
            host.one_shot_command.assert_called_once()

    def test_windows_waits_for_an_existing_qa_worker_to_release_the_client(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, Mock())
            host.remote = Mock(side_effect=['qa-worker-active', 'idle'])
            with patch('retail_host.time.sleep') as sleep:
                host.wait_for_idle()
            sleep.assert_called_once_with(4)
            self.assertEqual(host.remote.call_count, 2)
            host.remote = Mock(return_value='occupied')
            with self.assertRaisesRegex(Blocked, 'outside the QA worker lease'):
                host.wait_for_idle()

    def test_world_match_requires_the_exact_numeric_identity(self):
        title = 'Mushroom QA 2200359743'
        self.assertTrue(matches_retail_world('Mushroon QA 2200359743', title))
        self.assertTrue(matches_retail_world('Mushroom OR 2200359743', title))
        self.assertTrue(matches_retail_world('Mushroom ON 2200359743', title))
        self.assertFalse(matches_retail_world('Mushroom ON 2200359748', title))
        self.assertFalse(matches_retail_world('Mushroom QA 2200359748', title))
        self.assertFalse(matches_retail_world('Mushroom Lead 2200359743', title))

    def test_scrolling_windows_worlds_can_hide_create_world_without_losing_identity(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, lambda: None)
            host.title = 'Mushroom QA 2200359743'
            screen = 'Norlds (36)\nPlay\nRealms\nServers\nSurvival\nMushroom QA 2200359743'
            self.assertTrue(host.worlds_listing(screen))
            self.assertFalse(host.worlds_listing(screen.replace('2200359743', '2200359744')))
            self.assertFalse(host.worlds_listing(screen.replace('Servers', 'Settings')))

    def test_windows_storage_errors_block_before_lan_discovery(self):
        worlds = 'Worlds (34)\nSurvival\nMushroom QA 2200359743\nCreate new world'
        check_storage(worlds)
        for error in ('Out of storage space', 'Local storage is full. Manage your worlds to make space.',
                      'Your device is almost out of the space that Minecraft can use to save worlds and settings.'):
            with self.subTest(error=error), self.assertRaisesRegex(Blocked, 'reported full storage'):
                check_storage(worlds + '\n' + error)

    def test_windows_recognizes_a_title_partly_covered_by_a_notification(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {
                'host_account': 'QAAccount2018', 'host_account_ocr': ['QAAccoumt2018'],
            }, Mock())
            title = 'Social (1)\nPlay\nQAAccoumt2018\nSettings\nRealm\nMarketpl'
            self.assertTrue(host.title_menu(title))
            self.assertFalse(host.title_menu(title.replace('QAAccoumt2018', 'OtherAccount')))
            self.assertFalse(host.title_menu(title.replace('Realm', 'Worlds')))

    def test_windows_exit_after_storage_alert_does_not_certify_save_and_quit(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, lambda: None)
            host.title = 'Mushroom QA 2200359743'
            host.owned = host.opened = True
            listing = ('Mushroom QA 2200359743\nCreate new world', [])
            host.capture = Mock(return_value=(
                'Your device is almost out of the space that Minecraft can use to save worlds.\nBack to menu\nReconnect', []))
            host.wait = Mock(side_effect=[listing, ('Do you want to exit Minecraft?', [])])
            host.key = Mock()
            host.command = Mock(return_value={'saved_at': 'fixture timestamp'})
            host.remote = Mock(return_value='closed')
            self.assertIsNone(host.finish())
            host.key.assert_has_calls([call('escape', cleanup=True), call('escape', cleanup=True),
                                       call('up', cleanup=True), call('enter', cleanup=True)])

    def test_windows_cleanup_reuses_an_undelivered_sequence_without_repeating_input(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, lambda: None)
            host.owned = True
            host.title = 'Mushroom QA 2200359743'
            host.sequence = 17
            host.unconfirmed_stream_command = True
            host.capture = Mock(return_value=('World list', []))
            host.wait = Mock(return_value=('Do you want to exit Minecraft?', []))
            host.key = Mock()
            host.command = Mock(return_value={'saved_at': 'fixture timestamp'})
            host.remote = Mock(side_effect=['undelivered', 'closed'])
            self.assertIsNone(host.finish())
            self.assertEqual(host.sequence, 16)
            host.capture.assert_called_once_with(cleanup=True)
            host.key.assert_has_calls([call('escape', cleanup=True), call('up', cleanup=True),
                                       call('enter', cleanup=True)])
            self.assertFalse(host.unconfirmed_stream_command)

    def test_focus_must_be_the_world_advertised_by_the_expected_host(self):
        title = 'Mushroom QA 2200359743'
        self.assertTrue(matching_row(f'{title}\nQAAccount2018\nLAN world', title, 'QAAccount2018'))
        self.assertTrue(matching_row('Mushroom DA 2200359743\nQAAccount2018\nLAN world', title, 'QAAccount2018'))
        self.assertFalse(matching_row(f'{title}\nQAAccount2018', title, 'QAAccount2018'))
        self.assertFalse(matching_row(f'{title}\nQAAccount2019\nLAN world', title, 'QAAccount2018'))

    def test_retail_row_is_refocused_and_reverified_before_the_next_press(self):
        title = 'Mushroom QA 2200359743'
        screen = 'Worlds'
        guest = Mock(directory=Path('/tmp'))
        guest.wait.return_value = screen
        guest.read_detail.return_value = {'lines': [title, 'QAAccount2018', 'LAN world']}
        guest.activate_world.side_effect = lambda *args, refresh_focus: refresh_focus()
        with patch('retail_pair.assert_idle', return_value=screen), patch('retail_pair.is_title', return_value=False), \
                patch('retail_pair.focused_world_crop', side_effect=[True, False, True]), patch('retail_pair.time.sleep'):
            open_guest_listing(guest, title, 'QAAccount2018', Mock(), 'guest-join', directions=())
        self.assertEqual(guest.control.press.call_args_list, [call('down', duration=.12), call('up', duration=.12)])
        guest.record.assert_called_with('guest-join-retail-listing-refocused', screen)

    def test_copy_changes_listing_metadata_and_preserves_payload(self):
        archive = io.BytesIO()
        world_name = b'Reviewed fixture'
        data = LEVEL_NAME + struct.pack('<H', len(world_name)) + world_name + LAST_PLAYED + struct.pack('<q', 1)
        with ZipFile(archive, 'w') as copy:
            copy.writestr('levelname.txt', world_name)
            copy.writestr('level.dat', struct.pack('<II', 10, len(data)) + data)
            copy.writestr('behavior_packs/mushroom/scripts/main.js', b'pinned assertion')
        content = archive.getvalue()
        digest = hashlib.sha256(content).hexdigest()
        title, prepared = copy_fixture(content, digest, 'supervised-retail-lead-rejoin-20261203T061259639824Z')
        with ZipFile(io.BytesIO(prepared)) as copy:
            updated = copy.read('level.dat')
            self.assertEqual(copy.read('levelname.txt'), title.encode())
            self.assertIn(title.encode(), updated)
            self.assertEqual(struct.unpack_from('<I', updated, 4)[0], len(updated) - 8)
            position = updated.index(LAST_PLAYED) + len(LAST_PLAYED)
            self.assertEqual(struct.unpack_from('<q', updated, position)[0], 1796278379)
            self.assertEqual(copy.read('behavior_packs/mushroom/scripts/main.js'), b'pinned assertion')
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            copy_fixture(content, 'unexpected', 'supervised-retail-lead-rejoin-20261203T061259639824Z')

    def test_ledger_requires_both_native_witnesses_and_windows_exit(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            (directory / 'windows').mkdir()
            witnesses = []
            for index, marker in enumerate(sorted(REQUIRED_WITNESSES), 1):
                windows = f'windows/{index:04}.jpg'
                switch = f'{index:02}-witness.jpg'
                (directory / windows).write_bytes(b'Windows evidence')
                (directory / switch).write_bytes(b'Switch evidence')
                witnesses.append({'marker': marker, 'windows_frame': windows, 'switch_frame': switch,
                                  'windows_sha256': hashlib.sha256(b'Windows evidence').hexdigest(),
                                  'switch_sha256': hashlib.sha256(b'Switch evidence').hexdigest()})
            receipt = {'host_save_and_quit_verified': True, 'host_exit_verified': True,
                       'shared_assertions': witnesses}
            self.assertTrue(verified_receipts(directory, receipt))
            self.assertFalse(verified_receipts(directory, dict(receipt, host_exit_verified=False)))
            self.assertFalse(verified_receipts(directory, dict(receipt, shared_assertions=witnesses[:1])))
            (directory / '02-witness.jpg').write_bytes(b'tampered screenshot')
            self.assertFalse(verified_receipts(directory, receipt))

    def test_windows_chat_closes_after_an_unverified_witness(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            host = RetailHost(directory, directory, {}, lambda: None)
            host.capture = Mock(return_value=('Native HUD', []))
            host.wait = Mock(side_effect=Blocked('The witness is missing.'))
            host.key = Mock()
            with self.assertRaisesRegex(Blocked, 'witness is missing'):
                host.witness(lambda screen: 'MUSHROOM_LEAD' in screen, 'the handoff', seconds=10)
            self.assertEqual(host.key.call_args_list, [call('chat'), call('escape', cleanup=True)])

    def test_handoff_and_rejoin_have_distinct_native_hud_witnesses(self):
        handoff = 'MUSHROOM_LEAD_HANDOFF_VERIFIED'
        rejoin = 'MUSHROOM_LEAD_GUEST_REJOIN_VERIFIED'
        self.assertTrue(marker('DA DONE 16 200 203 180 1', handoff))
        self.assertFalse(marker('QA DONE 16 200 203 180 1', rejoin))
        self.assertFalse(marker('QA DONE 17 200 203 180 1', rejoin))
        self.assertTrue(marker('QA RETURN 17 200 203 180 1', rejoin))
        self.assertEqual(lead_view('QA LEAD 11 180 234 420 0'), LeadView(11, -20, 34, 420, False))
        self.assertEqual(lead_view('OA LEAO 11 116 313 302 0'), LeadView(11, -84, 113, 302, False))
        self.assertEqual(lead_view('ON LEAD 11 254 224 90 0'), LeadView(11, 54, 24, 90, False))
        self.assertEqual(lead_view('QA KNOT 13 201 203 180 1'), LeadView(13, 1, 3, 180, True, 'knot'))
        self.assertEqual(lead_view('On FOST 12 200 167 660 0'), LeadView(12, 0, -33, 660, False, 'post'))
        self.assertEqual(lead_view('OA F0ST 15 186 192 280 0'), LeadView(15, -14, -8, 280, False, 'post'))
        self.assertEqual(lead_view('OF KNOT 13 203 211 211 1'), LeadView(13, 3, 11, 211, True, 'knot'))
        self.assertEqual(lead_view('QA FATH 14 205 191 850 0'), LeadView(14, 5, -9, 850, False, 'path'))

    def test_windows_mouse_uses_bounded_single_axis_pulses(self):
        self.assertEqual(mouse_correction(-57, 23, False), (-71, 0))
        self.assertEqual(mouse_correction(-140, 12, False), (-96, 0))
        self.assertEqual(mouse_correction(-57, 110, True), (0, -48))
        self.assertEqual(mouse_correction(3, 12, False), (0, 15))

    def test_camera_waits_for_the_living_dog_in_the_current_native_view(self):
        read = Mock(side_effect=[LeadView(11, -20, 35, 300, False),
                                 LeadView(11, 5, 8, 300, False), LeadView(11, 0, 5, 230, True)])
        look, approach = Mock(), Mock()
        center_on_target(read, look, approach, 11)
        look.assert_called_once_with(-20, 35)
        approach.assert_called_once_with('forward')
        with self.assertRaisesRegex(Blocked, 'phase changed'):
            center_on_target(Mock(return_value=LeadView(12, 0, 0, 110, True)), look, approach, 11)

    def test_retail_camera_corrects_a_ray_that_only_grazes_the_dog(self):
        read = Mock(side_effect=[LeadView(11, 11, 16, 185, True), LeadView(11, -1, 5, 181, True)])
        look, move = Mock(), Mock()
        with patch('retail_lead.time.sleep'):
            center_on_target(read, look, move, 11)
        look.assert_called_once_with(11, 16)
        move.assert_not_called()

    def test_retail_camera_steps_back_from_the_near_ground_selection(self):
        read = Mock(side_effect=[LeadView(11, -8, 15, 86, True), LeadView(11, -1, 5, 181, True)])
        look, move = Mock(), Mock()
        with patch('retail_lead.time.sleep'):
            center_on_target(read, look, move, 11)
        move.assert_called_once_with('back')
        look.assert_not_called()

    def test_lead_use_repeats_only_after_confirming_the_phase_did_not_advance(self):
        prior = HostScreenTimeout('the owner lead phase', 'QA LEAD 11 200 200 92 0')
        read = Mock(side_effect=[prior, LeadView(12, 0, 0, 92, True)])
        use = Mock()
        with patch('retail_lead.center_on_target') as center:
            use_lead(read, Mock(), Mock(), use, 11, 12)
        self.assertEqual(center.call_count, 2)
        self.assertEqual(use.call_count, 2)
        use.reset_mock()
        ambiguous = HostScreenTimeout('the owner lead phase', 'Generating world')
        target = LeadView(11, 0, 0, 170, True)
        with patch('retail_lead.center_on_target', return_value=target), self.assertRaises(HostScreenTimeout):
            use_lead(Mock(side_effect=ambiguous), Mock(), Mock(), use, 11, 12)
        use.assert_called_once_with(target)

    def test_retail_clients_switch_to_empty_hotbar_slots_before_release(self):
        guest, host = Mock(report={}), Mock(frame=21)
        host.wait.return_value = ('QA LEAD 12 200 200 160 1', [])
        guest.wait.side_effect = ['QA LEAD 14 200 200 90 1', 'QA LEAD 15 200 200 90 1',
                                  'QA LEAD 15 200 200 90 1']
        with patch('retail_lead.use_lead') as use:
            execute_handoff(guest, host, Mock())
        self.assertEqual(host.key.call_args_list, [call('one'), call('three')])
        self.assertEqual(guest.control.press.call_args_list,
                         [call('strafe-right', duration=.64), call('r', duration=.12)])
        self.assertEqual([record.args[-2:] for record in use.call_args_list],
                         [(11, 12), (12, 13), (13, 14), (15, 16)])

    def test_retail_clients_use_the_post_and_break_the_guest_knot(self):
        guest, host = Mock(report={}), Mock(frame=21)
        host.wait.return_value = ('QA POST 12 200 200 160 1', [])
        guest.wait.side_effect = ['QA LEAD 14 200 200 160 1', 'QA POST 15 200 200 160 1',
                                  'QA POST 15 200 200 160 1']

        def perform(read, look, move, use, phase, expected):
            if phase == 15:
                use(LeadView(15, 0, 0, 160, True, 'post'))
                use(LeadView(15, 0, 0, 160, True, 'knot'))

        with patch('retail_lead.use_lead', side_effect=perform):
            execute_handoff(guest, host, Mock())
        host.key.assert_called_once_with('one')
        self.assertEqual(guest.control.press.call_args_list, [
            call('strafe-right', duration=.64), call('use', duration=.16), call('mine', duration=.16),
        ])

    def test_switch_guest_walks_toward_the_fixture_marker_until_the_dog_advances(self):
        guest = Mock()
        read = Mock(side_effect=[
            LeadView(14, 25, 2, 660, False, 'path'),
            LeadView(14, 2, 2, 660, False, 'path'),
            LeadView(15, 0, 0, 180, True),
        ])
        with patch('retail_lead.turn_horizontally') as turn:
            walk_guest(guest, read, Mock())
        turn.assert_called_once_with(guest, 25)
        guest.control.press.assert_called_once_with('forward', duration=.72)

    def test_native_nethernet_failure_retries_the_exact_world_once(self):
        guest, host, stack = Mock(report={}), Mock(title='Mushroom QA 2200359743'), Mock()
        host.advertise.return_value = {'target': 'registered Windows host', 'host_account': 'QAAccount2018'}
        check_pause = Mock()
        error = RetailConnectionFailed('verified native disconnect')
        with patch('retail_pair.join_hud', side_effect=[error, error]) as join, \
                patch('retail_pair.native_relaunch') as relaunch, patch('retail_pair.start_relay') as start, \
                patch('retail_pair.open_guest_listing') as listing:
            with self.assertRaises(RetailConnectionFailed):
                join_with_recovery(guest, host, stack, {}, check_pause, 'guest-join')
        stack.close.assert_called_once_with()
        relaunch.assert_called_once_with(guest, error.screen)
        host.advertise.assert_called_once_with()
        start.assert_called_once_with(stack, guest, {}, host.advertise.return_value, check_pause,
                                      evidence_prefix='guest-join-retry-')
        listing.assert_called_once_with(guest, host.title, 'QAAccount2018', check_pause, 'guest-join-retry')
        self.assertEqual(join.call_args_list, [call(guest, host, check_pause, 'guest-join'),
                                              call(guest, host, check_pause, 'guest-join-retry')])

    def test_stalled_focused_world_relaunches_the_same_profile_before_retry(self):
        guest, host, stack = Mock(report={}), Mock(title='Mushroom QA 2200359743'), Mock()
        select = Mock(side_effect=WorldActivationStalled('The exact row stayed focused.'))
        check_pause = Mock()
        host.advertise.return_value = {'host_account': 'QAAccount2018'}
        with patch('retail_pair.join_hud') as join, patch('retail_pair.relaunch_idle') as relaunch, \
                patch('retail_pair.start_relay'), patch('retail_pair.open_guest_listing') as listing:
            join_with_recovery(guest, host, stack, {}, check_pause, 'guest-rejoin', select=select)
        relaunch.assert_called_once_with(guest, check_pause)
        listing.assert_called_once_with(guest, host.title, 'QAAccount2018', check_pause, 'guest-rejoin-retry')
        join.assert_called_once_with(guest, host, check_pause, 'guest-rejoin-retry')
