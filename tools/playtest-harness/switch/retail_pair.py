"""Run the standing Windows and Switch retail lead fixture on both native clients."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
import fcntl
from hashlib import sha256
import re
import sys
import time

from lane_lan import await_log, proxy_command, service, ssh
from lane_recovery import close_and_launch, native_relaunch, open_software_home, playing_badge, wait_for_screen
from lane_scenarios import assert_idle
from local_smoke import WORLD_ROW_SEARCH, WorldActivationStalled, focused_world_crop, play_tabs
from realm_smoke import Blocked, contains, has_hud, is_title, nethernet_disconnect, wait_for_controller
from retail_host import RetailHost, matches_retail_world
from retail_lead import WITNESS_PHASES, execute_handoff, lead_view


SCENARIO = 'retail-lead-rejoin'
REQUIRED_WITNESSES = {'MUSHROOM_LEAD_HANDOFF_VERIFIED', 'MUSHROOM_LEAD_GUEST_REJOIN_VERIFIED'}
# Retail LAN worlds appear above local saves on the verified Worlds layout.
DIRECT_DISCOVERY_SEARCH = ('up',) * 3 + ('down',) * 7


def verified_receipts(directory, result):
    if result.get('host_save_and_quit_verified') is not True or result.get('host_exit_verified') is not True:
        return False
    witnessed = set()
    for witness in result.get('shared_assertions', []):
        expected = witness.get('marker')
        if expected not in REQUIRED_WITNESSES:
            continue
        windows = witness.get('windows_frame', '')
        switch = witness.get('switch_frame', '')
        if not re.fullmatch(r'windows/\d{4}\.jpg', windows) or not re.fullmatch(r'\d+-[a-z-]+\.jpg', switch):
            return False
        try:
            for platform, frame in (('windows', windows), ('switch', switch)):
                if sha256((directory / frame).read_bytes()).hexdigest() != witness.get(f'{platform}_sha256'):
                    return False
        except OSError:
            return False
        witnessed.add(expected)
    return witnessed == REQUIRED_WITNESSES


class ListingMissing(Blocked):
    pass


class RetailConnectionFailed(Blocked):
    def __init__(self, screen):
        super().__init__('Minecraft reported a NetherNet connection failure on the physical Switch.')
        self.screen = screen


@contextmanager
def host_lease(home):
    with (home / 'dads-beast' / 'retail-bedrock.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise Blocked('The Windows retail QA host is already reserved.') from error
        yield


def matching_row(row, title, account):
    return (any(matches_retail_world(line, title) for line in row.splitlines())
            and contains(row, account) and contains(row, 'LAN world'))


def verify_guest_title(guest, account, check_pause):
    screen = assert_idle(guest)
    if not is_title(screen):
        guest.record('switch-title-relaunch-needed', screen)
        relaunch_idle(guest, check_pause)
    version = guest.report['observed_client_version']
    displayed_version = re.sub(r'^1\.', '', version)
    screen = guest.wait(lambda s: is_title(s) and contains(s, account)
                        and not contains(s, 'Signing into Microsoft')
                        and re.search(rf'\bv?{re.escape(displayed_version)}\b', s, re.I),
                        45, 'the registered Switch account and retail version')
    guest.record('switch-account-and-version', screen)


def open_guest_listing(guest, title, account, check_pause, stage, *, directions=WORLD_ROW_SEARCH):
    screen = assert_idle(guest)
    if is_title(screen):
        check_pause()
        guest.control.press('a')
        screen = guest.wait(lambda s: guest.worlds_screen(s) or play_tabs(s), 25, 'Play tabs')
    guest.select_worlds_tab(screen, check_pause)
    crop = guest.directory / f'{stage}-focused.jpg'

    def focused():
        if not focused_world_crop(guest.current, crop, full_width=True):
            return False
        return matching_row('\n'.join(guest.read_detail(crop)['lines']), title, account)

    def refresh_focus():
        check_pause()
        guest.control.press('down', duration=.12)
        time.sleep(.55)
        guest.wait(guest.worlds_screen, 8, 'the Worlds list after moving off the retail listing')
        if focused():
            return
        check_pause()
        guest.control.press('up', duration=.12)
        time.sleep(.55)
        screen = guest.wait(guest.worlds_screen, 8, 'the Worlds list after returning to the retail listing')
        if not focused():
            raise WorldActivationStalled('The Switch could not refocus the exact Windows LAN listing.')
        guest.record(f'{stage}-retail-listing-refocused', screen)

    for direction in (None, *directions):
        check_pause()
        if direction:
            guest.control.press(direction, duration=.12)
            time.sleep(.55)
        screen = guest.wait(guest.worlds_screen, 8, 'the Worlds list during retail discovery')
        if focused():
            guest.record(f'{stage}-exact-lan-listing', screen)
            guest.activate_world(focused, check_pause, refresh_focus=refresh_focus)
            return
    guest.record(f'{stage}-listing-unverified', screen)
    raise ListingMissing('The physical Switch did not verify the exact Windows LAN listing.')


def relaunch_idle(guest, check_pause):
    for duration in (.25, .35):
        check_pause()
        wait_for_controller(guest.args.controller_host, stable_samples=3)
        screen = assert_idle(guest)
        if not (guest.worlds_screen(screen) or play_tabs(screen) or is_title(screen)):
            raise Blocked('The Switch must be at a verified idle menu before the retail recovery.')
        guest.control.press('home', duration=duration)
        screen = wait_for_screen(guest, open_software_home, 7)
        if open_software_home(screen):
            break
    else:
        raise Blocked('The Switch could not open HOME from its idle Minecraft menu.')
    profile = playing_badge(guest.current, screen)
    if profile is None:
        raise Blocked('Minecraft HOME did not identify the playing profile.')
    guest.record('retail-discovery-relaunch', screen)
    close_and_launch(guest, profile)


def start_relay(stack, guest, config, host, check_pause, *, evidence_prefix=''):
    relay_log = guest.directory / f'{evidence_prefix}relay.log'
    command = ssh(config['relay'])
    forward = stack.enter_context(service(
        [*command[:-1], '-tt', command[-1], 'timeout --kill-after=5s 600s python3 -u '
         '~/.local/share/mushroom-switch-supervisor/lan-relay.py'], relay_log,
    ))
    await_log(forward, relay_log, 'Switch discovery relay ready', 'Switch-only discovery relay', 12, check_pause)
    proxy = proxy_command(config, guest.args.controller_host)
    proxy[proxy.index('-lan-upstream') + 1] = host['target']
    proxy[proxy.index('-media-upstream-address') + 1] = proxy[proxy.index('-media-client-address') + 1]
    proxy_log = guest.directory / f'{evidence_prefix}lan-proxy.log'
    bridge = stack.enter_context(service(proxy, proxy_log))
    await_log(bridge, proxy_log, f"({host['host_account']}, protocol {host['protocol']}",
              'the Windows advertisement through the QA relay', 30, check_pause)


def join_hud(guest, host, check_pause, stage):
    def pack_prompt(screen):
        return contains(screen, 'Download Resource Packs') and contains(screen, 'Join')

    host.capture()
    screen = guest.wait(lambda s: has_hud(s) or pack_prompt(s) or nethernet_disconnect(s),
                        75, f'{stage} gameplay or resource pack')
    if not nethernet_disconnect(screen) and pack_prompt(screen):
        guest.record(f'{stage}-resource-pack', screen)
        host.capture()
        check_pause()
        guest.control.press('a', duration=.27)
        screen = guest.wait(lambda s: has_hud(s) or nethernet_disconnect(s),
                            75, f'{stage} gameplay following the pack prompt')
    if nethernet_disconnect(screen):
        guest.record(f'{stage}-nethernet-disconnect', screen)
        raise RetailConnectionFailed(screen)
    guest.record(f'{stage}-hud', screen)


def join_with_recovery(guest, host, stack, relay, check_pause, stage, *, select=None):
    try:
        if select:
            select()
        join_hud(guest, host, check_pause, stage)
    except (RetailConnectionFailed, WorldActivationStalled) as first:
        stack.close()
        host.capture()
        if isinstance(first, RetailConnectionFailed):
            native_relaunch(guest, first.screen)
        else:
            relaunch_idle(guest, check_pause)
        host.capture()
        upstream = host.advertise()
        retry = f'{stage}-retry'
        start_relay(stack, guest, relay, upstream, check_pause, evidence_prefix=f'{retry}-')
        guest.report['route'] = 'Retail Windows-to-Switch LAN via QA relay'
        open_guest_listing(guest, host.title, upstream['host_account'], check_pause, retry)
        join_hud(guest, host, check_pause, retry)


def marker(screen, expected):
    view = lead_view(screen)
    if view is not None and view.phase == WITNESS_PHASES.get(expected):
        return True
    compact = re.sub(r'[^a-z0-9]', '', screen.casefold())
    return expected.replace('_', '').casefold() in compact


def verify_shared(guest, host, expected, label, *, seconds=35):
    # Read both native views together while the chat witness is still visible.
    with ThreadPoolExecutor(max_workers=1) as readers:
        windows = readers.submit(host.witness, lambda s: marker(s, expected),
                                 f'the Windows witness for {label}', seconds=seconds)
        switch = guest.wait(lambda s: marker(s, expected), seconds, f'the Switch witness for {label}')
        guest.record(label, switch)
        windows.result()
    windows_frame = f'windows/{host.frame:04}.jpg'
    switch_frame = guest.report['steps'][-1]['image']
    guest.report.setdefault('shared_assertions', []).append({
        'marker': expected, 'windows_frame': windows_frame, 'switch_frame': switch_frame,
        'windows_sha256': sha256((guest.directory / windows_frame).read_bytes()).hexdigest(),
        'switch_sha256': sha256((guest.directory / switch_frame).read_bytes()).hexdigest(),
    })


def handoff(guest, host, check_pause):
    verify_shared(guest, host, 'MUSHROOM_LEAD_PAIR_READY', 'same-dog-pair-ready', seconds=40)
    if guest.args.retail_pair.get('aim_feedback'):
        with host.low_latency_control():
            execute_handoff(guest, host, check_pause)
    else:
        host.key('one')
        for _ in range(2):
            host.command('use')
            time.sleep(.45)
        check_pause()
        guest.control.press('forward', duration=.25)
        guest.control.press('use', duration=.16)
        guest.control.press('strafe-right', duration=1.85)
        guest.control.press('look-left', duration=.32)
        guest.control.press('use', duration=.16)
    verify_shared(guest, host, 'MUSHROOM_LEAD_HANDOFF_VERIFIED', 'shared-lead-handoff')
    guest.prove_native_action()


def verify_retail_pair(guest, check_pause):
    config = guest.args.retail_pair
    home = guest.args.recovery_profile.parent.parent
    if (config['guest_account'] != guest.args.qa_account
            or config['host_account'].casefold() == config['guest_account'].casefold()):
        raise Blocked('The registered retail pair requires two independently signed-in QA accounts.')
    host = RetailHost(home, guest.directory, config, check_pause)
    guest_joined = False
    guest.report.update(
        host_platform='Minecraft for Windows', host_input='Native Windows keyboard and mouse',
        guest_platform='Physical Nintendo Switch', route='Direct retail Windows-to-Switch LAN',
    )
    with host_lease(home), ExitStack() as stack:
        try:
            verify_guest_title(guest, config['guest_account'], check_pause)
            stack.enter_context(host.transport())
            host.start()
            guest.report.update(world=host.title, fixture_sha256=host.digest, host_package=host.status['package'])
            host.open_world()
            upstream = host.advertise()
            guest.report.update(host_client_version=upstream['version'], host_protocol=upstream['protocol'])
            guest.save()
            select = None
            try:
                open_guest_listing(guest, host.title, upstream['host_account'], check_pause, 'direct-join',
                                   directions=DIRECT_DISCOVERY_SEARCH)
            except (ListingMissing, WorldActivationStalled):
                host.capture()
                relaunch_idle(guest, check_pause)
                host.capture()
                start_relay(stack, guest, config['relay'], upstream, check_pause)
                guest.report['route'] = 'Retail Windows-to-Switch LAN via QA relay'

                def select_relayed():
                    open_guest_listing(guest, host.title, upstream['host_account'], check_pause, 'relayed-join')

                select = select_relayed
            join_with_recovery(guest, host, stack, config['relay'], check_pause, 'guest-join', select=select)
            guest_joined = True
            handoff(guest, host, check_pause)
            guest.leave_local()
            guest_joined = False
            host.capture()

            def select_rejoin():
                open_guest_listing(guest, host.title, upstream['host_account'], check_pause, 'guest-rejoin')

            join_with_recovery(guest, host, stack, config['relay'], check_pause, 'guest-rejoin', select=select_rejoin)
            guest_joined = True
            verify_shared(guest, host, 'MUSHROOM_LEAD_GUEST_REJOIN_VERIFIED', 'same-living-dog-after-rejoin')
            guest.leave_local()
            guest_joined = False
            guest.report['save_and_quit_verified'] = True
        finally:
            original_error = sys.exc_info()[0] is not None
            cleanup_errors = []
            if guest_joined:
                try:
                    guest.leave_local()
                    guest.report['save_and_quit_verified'] = True
                except Exception as error:
                    cleanup_errors.append(f'Switch: {error}')
            if host.status.get('status') == 'ready':
                try:
                    saved_at = host.finish()
                    guest.report['host_exit_verified'] = True
                    if saved_at is not None:
                        guest.report.update(host_save_utc=saved_at, host_save_and_quit_verified=True)
                except Exception as error:
                    cleanup_errors.append(f'Windows: {error}')
            if cleanup_errors:
                cleanup_error = ' | '.join(cleanup_errors)
                if not original_error:
                    raise Blocked(f'Could not verify cleanup on both retail clients. {cleanup_error}')
                guest.report['save_and_quit_error'] = cleanup_error
    return 'Both retail clients witnessed Mushroom’s lead handoff and the same dog after guest rejoin.'
