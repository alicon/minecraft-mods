"""Drive the native lead controls using the disposable fixture's read-only HUD."""

from dataclasses import dataclass
import re
import time

from lane_companion import LOOK_PITCH_DEGREES_PER_SECOND, turn_horizontally
from realm_smoke import Blocked, ScreenTimeout
from retail_host import HostScreenTimeout


LEAD_HUD = re.compile(
    r'\b(?:[QOD]A|ON|OF)\s+((?:LEA[DO]|[PF][O0]ST|KN[O0]T) 1[1-5]|[PF]ATH 14|DONE 16|RETURN 17)'
    r'\s+(\d{2,3})\s+(\d{2,3})\s+(\d{1,3})\s+([01])\b',
    re.I,
)
WITNESS_PHASES = {
    'MUSHROOM_LEAD_PAIR_READY': 11,
    'MUSHROOM_LEAD_HANDOFF_VERIFIED': 16,
    'MUSHROOM_LEAD_GUEST_REJOIN_VERIFIED': 17,
}


@dataclass(frozen=True)
class LeadView:
    phase: int
    yaw: int
    pitch: int
    range_cm: int
    on_target: bool
    target: str = 'dog'


def lead_view(screen):
    result = LEAD_HUD.search(screen)
    if result is None:
        return None
    state, *details = result.groups()
    yaw, pitch, distance, on_target = map(int, details)
    if not (20 <= yaw <= 380 and 20 <= pitch <= 380):
        return None
    label = state.split()[0].upper().replace('0', 'O')
    if label.startswith('F'):
        label = 'P' + label[1:]
    target = {'POST': 'post', 'KNOT': 'knot', 'PATH': 'path'}.get(label, 'dog')
    return LeadView(int(state[-2:]), yaw - 200, pitch - 200, distance, bool(on_target), target)


def read_view(wait, phase, description, seconds=12):
    def matches(screen):
        view = lead_view(screen)
        return view is not None and (phase is None or view.phase == phase)

    return lead_view(wait(matches, seconds, description))


def center_on_target(read, look, move, phase):
    for _ in range(28):
        view = read(None, 'the lead fixture HUD while aiming')
        if view.phase != phase:
            raise Blocked('The lead phase changed before the native input could be verified.')
        # At less than a block, a grazing ray can still leave the crosshair on the ground.
        if view.on_target and 115 <= view.range_cm <= 260 and abs(view.yaw) <= 7 and abs(view.pitch) <= 8:
            return view
        if view.range_cm < 115 and abs(view.yaw) < 15 and abs(view.pitch) < 24:
            move('back')
        elif view.range_cm > 260 and abs(view.yaw) < 12 and abs(view.pitch) < 12:
            move('forward')
        else:
            look(view.yaw, view.pitch)
        time.sleep(.23)
    raise Blocked('The native player could not aim at the verified lead target.')


def mouse_correction(yaw, pitch, invert_y):
    # Keep fine corrections small, but turn faster when the dog moves behind the camera.
    vertical = abs(pitch) > abs(yaw)
    degrees = (-pitch if invert_y else pitch) if vertical else yaw
    limit = 96 if not vertical and abs(yaw) > 48 else 48
    delta = round(max(-limit, min(limit, degrees * 1.25)))
    return (0, delta) if vertical else (delta, 0)


def use_lead(read, look, move, use, phase, expected):
    for attempt in range(3):
        view = center_on_target(read, look, move, phase)
        use(view)
        try:
            read(expected, 'the next native lead phase', seconds=5)
            return
        except (HostScreenTimeout, ScreenTimeout) as error:
            view = lead_view(error.screen)
            if attempt == 2 or view is None or view.phase != phase:
                raise


def walk_guest(guest, read, check_pause):
    for attempt in range(20):
        check_pause()
        view = read(None, 'the original Mushroom walking with the guest')
        if view.phase == 15:
            return
        if view.phase != 14:
            break
        if view.target == 'path':
            if abs(view.yaw) > 9:
                turn_horizontally(guest, view.yaw)
            elif view.range_cm > 140:
                guest.control.press('forward', duration=.72 if view.range_cm > 400 else .33)
            else:
                time.sleep(.6)
        elif attempt < 4:
            guest.control.press('strafe-right', duration=.64)
        else:
            break
    raise Blocked('The guest did not walk the original Mushroom far enough to release the lead.')


def execute_handoff(guest, host, check_pause):
    def host_wait(predicate, seconds, label):
        return host.wait(predicate, label, seconds=seconds)[0]

    def host_view(phase, label, seconds=12):
        return read_view(host_wait, phase, label, seconds)

    recorded_guest_phases = set()

    def switch_view(phase, label, seconds=12):
        def wait(predicate, timeout, description):
            screen = guest.wait(predicate, timeout, description)
            receipt = {14: 'guest-lead-attached', 15: 'guest-walked-mushroom'}.get(phase)
            if receipt and phase not in recorded_guest_phases:
                guest.record(receipt, screen)
                recorded_guest_phases.add(phase)
            return screen

        return read_view(wait, phase, label, seconds)

    def host_look(yaw, pitch):
        x, y = mouse_correction(yaw, pitch, host.config.get('invert_host_look_y', False))
        host.command('look', x=x, y=y)

    def switch_look(yaw, pitch):
        check_pause()
        if abs(yaw) > abs(pitch):
            turn_horizontally(guest, yaw)
        else:
            guest.control.press('look-down' if pitch > 0 else 'look-up',
                                duration=max(.06, min(.32, abs(pitch) / LOOK_PITCH_DEGREES_PER_SECOND)))

    def switch_move(direction):
        check_pause()
        guest.control.press(direction, duration=.18)

    def switch_use(_view):
        check_pause()
        guest.control.press('use', duration=.16)

    def switch_release(view):
        check_pause()
        guest.control.press('mine' if view.target == 'knot' else 'use', duration=.16)

    def host_use(_view):
        host.command('use')

    host.key('one')
    for phase, next_phase in ((11, 12), (12, 13)):
        # The Windows starter inventory puts the Field Guide in slot two.
        if phase == 12 and host_view(12, 'the owner release target').target == 'dog':
            host.key('three')
        use_lead(host_view, host_look, host.key, host_use, phase, next_phase)
        guest.report.setdefault('lead_phases', []).append({'phase': next_phase, 'client': 'Windows', 'frame': host.frame})
        guest.save()

    use_lead(switch_view, switch_look, switch_move, switch_use, 13, 14)
    walk_guest(guest, switch_view, check_pause)
    if switch_view(15, 'the guest release target').target == 'dog':
        check_pause()
        guest.control.press('r', duration=.12)
    use_lead(switch_view, switch_look, switch_move, switch_release, 15, 16)
