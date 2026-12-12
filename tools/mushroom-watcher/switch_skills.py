#!/usr/bin/env python3
"""Bounded SwitchNet controller skill macros for the HDMI Bedrock watcher (#444)."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import time
from typing import Callable

import wheel


FORBIDDEN_ACTIONS = frozenset({'home', 'plus', 'minus', 'capture'})
MIN_DURATION = 0.05
MAX_DURATION = 2.20
MAX_STEPS_PER_CALL = 4

WALK_DIRECTIONS = {
    'forward': 'forward',
    'back': 'back',
    'strafe-left': 'strafe-left',
    'strafe-right': 'strafe-right',
}

TURN_DIRECTIONS = {
    'left': 'look-left',
    'right': 'look-right',
    'up': 'look-up',
    'down': 'look-down',
}

SWITCH_SKILL_TOOLS = [
    wheel.skill_tool(
        'walk',
        'Move the Switch player in one direction for a bounded duration.',
        {
            'direction': {'type': 'string', 'enum': ['forward', 'back', 'strafe-left', 'strafe-right']},
            'seconds': {'type': 'number', 'description': 'Duration between 0.1 and 1.5 seconds.'},
        },
        ['direction', 'seconds'],
    ),
    wheel.skill_tool(
        'jump_forward',
        'Hop forward over a one-block ledge or obstacle.',
        {
            'seconds': {'type': 'number', 'description': 'Duration between 0.2 and 1.0 seconds.'},
        },
        ['seconds'],
    ),
    wheel.skill_tool(
        'turn',
        'Rotate the Switch camera by a bounded angle.',
        {
            'direction': {'type': 'string', 'enum': ['left', 'right', 'up', 'down']},
            'degrees': {'type': 'number', 'description': 'Angle between 5 and 90 degrees.'},
        },
        ['direction', 'degrees'],
    ),
    wheel.skill_tool(
        'use_item',
        'Tap Use (0.16s to feed/sit/interact with Mushroom) or hold Use (2.1s to eat).',
        {
            'hold_seconds': {'type': 'number', 'description': 'Duration between 0.12 and 2.2 seconds.'},
        },
        ['hold_seconds'],
    ),
    wheel.skill_tool(
        'mine_block',
        'Swing or mine straight ahead for a bounded duration.',
        {
            'seconds': {'type': 'number', 'description': 'Duration between 0.2 and 1.5 seconds.'},
        },
        ['seconds'],
    ),
    wheel.skill_tool(
        'select_hotbar',
        'Step left or right along the Switch hotbar using L/R bumpers.',
        {
            'steps': {'type': 'integer', 'description': 'Signed steps between -4 and 4.'},
        },
        ['steps'],
    ),
    wheel.skill_tool(
        'retreat_safe',
        'Backpedal away from a hazard while slightly lifting the camera.',
        {
            'seconds': {'type': 'number', 'description': 'Duration between 0.3 and 1.2 seconds.'},
        },
        ['seconds'],
    ),
    wheel.skill_tool(
        'scan_surroundings',
        'Look around in short steps to spot Mushroom, mobs, or terrain.',
        {
            'direction': {'type': 'string', 'enum': ['left', 'right']},
            'steps': {'type': 'integer', 'description': 'Number of look steps (1 to 4).'},
        },
        ['direction', 'steps'],
    ),
    wheel.skill_tool(
        'observe_wait',
        'Hold still briefly so Mushroom or terrain settles.',
        {
            'seconds': {'type': 'number', 'description': 'Wait duration between 0.2 and 2.0 seconds.'},
        },
        ['seconds'],
    ),
    wheel.skill_tool(
        'say',
        'Say a short first-person thought for the TV/Multiverse commentary feed (max 12 words).',
        {'line': {'type': 'string'}},
        ['line'],
    ),
    wheel.skill_tool(
        'hand_back',
        'Stop driving and hand Switch controls back.',
        {'reason': {'type': 'string'}},
        ['reason'],
    ),
]

SWITCH_SKILL_NAMES = frozenset(tool['function']['name'] for tool in SWITCH_SKILL_TOOLS)


def _clamp(value, low: float, high: float, default: float) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, num))


def _clamp_int(value, low: int, high: int, default: int) -> int:
    try:
        num = int(round(float(value)))
    except (TypeError, ValueError):
        return default
    return max(low, min(high, num))


def plan_pulses(skill: str, args: dict | None) -> list[tuple[tuple[str, ...], float]]:
    """Translate one high-level Switch skill into bounded SwitchNet (actions, duration) pulses."""
    params = args if isinstance(args, dict) else {}
    if skill == 'walk':
        direction = WALK_DIRECTIONS.get(str(params.get('direction', '')).strip().lower())
        if not direction:
            raise ValueError(f'Unknown walk direction: {params.get("direction")!r}')
        seconds = _clamp(params.get('seconds'), 0.10, 1.50, 0.45)
        return [((direction,), round(seconds, 3))]

    if skill == 'jump_forward':
        seconds = _clamp(params.get('seconds'), 0.20, 1.00, 0.45)
        return [(('forward', 'b'), round(seconds, 3))]

    if skill == 'turn':
        direction = TURN_DIRECTIONS.get(str(params.get('direction', '')).strip().lower())
        if not direction:
            raise ValueError(f'Unknown turn direction: {params.get("direction")!r}')
        degrees = _clamp(params.get('degrees'), 5.0, 90.0, 30.0)
        # SwitchNet right-stick calibration: ~100 deg/sec at stick amplitude 22000.
        seconds = _clamp(degrees / 100.0, 0.06, 0.90, 0.30)
        return [((direction,), round(seconds, 3))]

    if skill == 'use_item':
        seconds = _clamp(params.get('hold_seconds'), 0.12, 2.20, 0.16)
        return [(('use',), round(seconds, 3))]

    if skill == 'mine_block':
        seconds = _clamp(params.get('seconds'), 0.20, 1.50, 0.60)
        return [(('mine',), round(seconds, 3))]

    if skill == 'select_hotbar':
        steps = _clamp_int(params.get('steps'), -MAX_STEPS_PER_CALL, MAX_STEPS_PER_CALL, 1)
        if steps == 0:
            return []
        button = 'r' if steps > 0 else 'l'
        return [((button,), 0.12) for _ in range(abs(steps))]

    if skill == 'retreat_safe':
        seconds = _clamp(params.get('seconds'), 0.30, 1.20, 0.55)
        return [(('back',), round(seconds, 3)), (('look-up',), 0.14)]

    if skill == 'scan_surroundings':
        direction = TURN_DIRECTIONS.get(str(params.get('direction', '')).strip().lower())
        if direction not in ('look-left', 'look-right'):
            raise ValueError(f'Unknown scan direction: {params.get("direction")!r}')
        steps = _clamp_int(params.get('steps'), 1, MAX_STEPS_PER_CALL, 2)
        return [((direction,), 0.24) for _ in range(steps)]

    if skill == 'observe_wait':
        seconds = _clamp(params.get('seconds'), 0.20, 2.00, 0.60)
        return [((), round(seconds, 3))]

    if skill in ('say', 'hand_back'):
        return []

    raise ValueError(f'Unknown Switch skill: {skill!r}')


def frame_change_ratio(before: bytes | None, after: bytes | None) -> float | None:
    """Cheap HDMI efference-copy signal: normalized visual difference between two frames."""
    if not before or not after:
        return None
    if before == after:
        return 0.0
    try:
        from PIL import Image
        import io
        with Image.open(io.BytesIO(before)) as a_img, Image.open(io.BytesIO(after)) as b_img:
            a_small = a_img.convert('L').resize((64, 36))
            b_small = b_img.convert('L').resize((64, 36))
            a_bytes = a_small.tobytes()
            b_bytes = b_small.tobytes()
            total = sum(abs(x - y) for x, y in zip(a_bytes, b_bytes))
            return round(total / (len(a_bytes) * 255.0), 4)
    except Exception:
        # Fallback if Pillow is unavailable: compare SHA-256 hashes (0.0 identical, 1.0 different).
        return 0.0 if hashlib.sha256(before).digest() == hashlib.sha256(after).digest() else 1.0


class SwitchSkillExecutor:
    """Execute bounded Switch skills with gameplay safety checks and HDMI efference copy."""

    def __init__(
        self,
        controller,
        report: Path,
        *,
        is_gameplay_safe: Callable[[], bool],
        capture_frame: Callable[[], bytes | None] | None = None,
        speak: Callable[[str], None] | None = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        lane: str = 'Switch · Bedrock',
    ):
        self.controller = controller
        self.report = Path(report)
        self.is_gameplay_safe = is_gameplay_safe
        self.capture_frame = capture_frame
        self.speak = speak
        self.sleep_fn = sleep_fn
        self.lane = lane

    def execute(self, skill: str, args: dict | None = None) -> dict:
        params = args if isinstance(args, dict) else {}
        if skill not in SWITCH_SKILL_NAMES:
            return {'ok': False, 'skill': skill, 'error': f'Unknown Switch skill: {skill}'}

        if skill == 'say':
            line = ' '.join(str(params.get('line', '')).split())[:140]
            if line and self.speak is not None:
                self.speak(line)
            return {'ok': True, 'skill': 'say', 'line': line}

        if skill == 'hand_back':
            reason = ' '.join(str(params.get('reason', 'done')).split())[:160] or 'done'
            self._log_action('hand_back', {'reason': reason}, [], {'hand_back': True})
            return {'ok': True, 'skill': 'hand_back', 'hand_back': True, 'reason': reason}

        if self.controller is None:
            return {'ok': False, 'skill': skill, 'error': 'Switch controller is in commentary-only mode'}

        if not self.is_gameplay_safe():
            return {'ok': False, 'skill': skill, 'error': 'not_in_gameplay'}

        pulses = plan_pulses(skill, params)
        if len(pulses) > MAX_STEPS_PER_CALL:
            return {'ok': False, 'skill': skill, 'error': 'too_many_pulses'}

        for actions, duration in pulses:
            if any(action in FORBIDDEN_ACTIONS for action in actions):
                return {'ok': False, 'skill': skill, 'error': 'forbidden_button'}
            if actions and not (MIN_DURATION <= duration <= MAX_DURATION):
                return {'ok': False, 'skill': skill, 'error': 'duration_out_of_bounds'}

        before_frame = self.capture_frame() if self.capture_frame else None
        executed = []
        for actions, duration in pulses:
            if not self.is_gameplay_safe():
                result = {
                    'ok': False,
                    'skill': skill,
                    'error': 'aborted_left_gameplay',
                    'pulses': executed,
                }
                self._log_action(skill, params, executed, result)
                return result
            if actions:
                self.controller.press(*actions, duration=duration)
            else:
                self.sleep_fn(duration)
            executed.append({'actions': list(actions), 'duration': duration})

        after_frame = self.capture_frame() if self.capture_frame else None
        delta = frame_change_ratio(before_frame, after_frame)
        moved = skill in ('walk', 'jump_forward', 'retreat_safe')
        felt_bump = bool(moved and delta is not None and delta < 0.012)
        result = {
            'ok': True,
            'skill': skill,
            'pulses': executed,
            'frame_delta': delta,
            'felt_bump': felt_bump,
        }
        self._log_action(skill, params, executed, result)
        return result

    def _log_action(self, skill: str, args: dict, pulses: list[dict], outcome: dict) -> None:
        row = {
            'at': wheel.now(),
            'by': 'watcher-switch',
            'platform': 'switch',
            'lane': self.lane,
            'action': skill,
            'args': args,
            'pulses': pulses,
            'observation': {
                'arrived': outcome.get('ok', False) and not outcome.get('felt_bump', False),
                'reason': (
                    'felt: HDMI frame barely changed during movement'
                    if outcome.get('felt_bump')
                    else outcome.get('error') or 'completed'
                ),
                'frame_delta': outcome.get('frame_delta'),
            },
        }
        try:
            wheel.append(self.report / 'actions.jsonl', row)
        except OSError:
            pass
