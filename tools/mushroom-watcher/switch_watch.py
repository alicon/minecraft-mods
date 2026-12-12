#!/usr/bin/env python3
"""Live Switch HDMI watcher & AI brains (#444): commentary + SwitchNet controller skills.

Reuses the shared Java watcher modules (budget, cortisol, sleep, wheel, watch) with
platform='switch' and lane='Switch · Bedrock', operating purely from HDMI frames
(switch-evidence/<run>/latest.jpg) and SwitchNet controller macros without a Java bridge.

  switch_watch.py [--report DIR] [--every 12] [--frames 4] [--once] [--allow-control]
"""

from __future__ import annotations

import argparse
import base64
from collections import deque
import contextlib
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sys
import threading
import time
import urllib.error

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

import budget
import cortisol
import sleep
import switch_skills
import watch
import wheel


QA_HOME = watch.QA_HOME
PLATFORM = 'switch'
LANE = 'Switch · Bedrock'
SWITCH_HARNESS = _HERE.parents[0] / 'playtest-harness' / 'switch'

SWITCH_FAST_PROMPT = """You are watching a live Nintendo Switch Minecraft Bedrock session on the living-room TV, like a friend on the couch.
Mushroom is the player's Yorkie companion. There is NO Java bridge here — you only see HDMI frames (oldest first) and high-level Switch harness context.

Notice what is ACTUALLY visible on screen: Mushroom's behavior, terrain, HUD/hearts/hotbar, stuck movement, menus/loading, or good plays.
Think out loud as the player for the TV / Multiverse viewer. Keep commentary lively, grounded in what is actually visible, and never repeat a recent thought.

Reply with JSON only:
{"noticed": [{"kind": "short_snake_case", "evidence": "what in the HDMI frames shows it", "stuck": true|false}],
 "line": "one first-person thought about what's happening, aim for 8 words or fewer",
 "suggestion": "one concrete move or observation, or empty",
 "take_wheel": true|false,
 "intent": "if take_wheel: what you will do with the Switch controller skills, in one sentence"}"""

SWITCH_DEEP_PROMPT = """You are the slow, deliberate brain watching a Nintendo Switch Minecraft Bedrock session via HDMI frames only.
Mushroom is the player's Yorkie companion. The run appears stalled or repetitive, and you have been asked to diagnose what's happening and plan the next few Switch controller skills.

Reply with JSON only:
{"diagnosis": "what is actually going wrong on screen, one sentence",
 "plan": ["3 to 5 short concrete steps"],
 "intent": "one sentence: what Switch skill sequence to run next",
 "line": "a first-person thought for the TV/HUD, 8 words or fewer"}"""

SWITCH_CONTROL_PROMPT = (
    'You have Switch controller skills available (walk, jump_forward, turn, use_item, mine_block, '
    'select_hotbar, retreat_safe, scan_surroundings, observe_wait, say, hand_back). '
    'Only call a gameplay skill if the HDMI frame clearly shows active in-game play (HUD/world visible, not a menu). '
    'Never expect instant teleportation — move in short bounded steps and verify on the next HDMI frame.'
)


def read_report_json(report: Path) -> dict:
    try:
        data = json.loads((report / 'report.json').read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def is_switch_run_active(report: Path) -> bool:
    if (report / 'lane-result.json').is_file():
        return False
    meta = read_report_json(report)
    return meta.get('status') == 'running'


def latest_switch_report(qa_home: Path = QA_HOME) -> Path | None:
    root = Path(qa_home) / 'switch-evidence'
    if not root.is_dir():
        return None
    candidates = []
    for rep_file in root.glob('supervised-*/report.json'):
        folder = rep_file.parent
        if is_switch_run_active(folder) and (folder / 'latest.jpg').is_file():
            candidates.append(folder)
    if not candidates:
        return None
    return max(candidates, key=lambda p: (p / 'report.json').stat().st_mtime)


def read_hdmi_frame(report: Path) -> tuple[bytes, str] | None:
    """Read the latest HDMI JPEG from a Switch evidence directory."""
    frame_path = report / 'latest.jpg'
    if not frame_path.is_file():
        return None
    try:
        raw = frame_path.read_bytes()
    except OSError:
        return None
    if len(raw) < 1024:
        return None
    return raw, hashlib.sha256(raw).hexdigest()


def encode_hdmi_frame(raw: bytes) -> tuple[str, bytes]:
    """Reuse watch.model_frame (JPEG/768px on macOS) or pass through JPEG directly."""
    if raw[:2] == b'\xff\xd8' and len(raw) <= 180_000:
        return 'image/jpeg', raw
    return watch.model_frame(raw)


def switch_goal(meta: dict) -> str:
    scenario = meta.get('scenario') or meta.get('scenario_id') or 'Switch Bedrock QA'
    world = meta.get('world') or ''
    return f'{scenario} ({world})' if world else str(scenario)


def switch_rung_id(meta: dict) -> str:
    return str(meta.get('rung_id') or meta.get('scenario_id') or meta.get('companion_case') or 'switch-unknown')


def is_in_gameplay_meta(meta: dict) -> bool:
    """Conservative gameplay check from Switch harness state before allowing controller skills."""
    if meta.get('status') != 'running':
        return False
    steps = meta.get('steps') or []
    if not steps:
        return False
    last_state = str((steps[-1] or {}).get('state') or '').lower()
    if any(bad in last_state for bad in ('home', 'worlds', 'disconnect', 'quit', 'save', 'failed', 'blocked', 'death', 'dead', 'eshop')):
        return False
    last_screen = str((steps[-1] or {}).get('screen') or '').lower()
    if any(bad in last_screen for bad in ('save & quit', 'back to menu', 'you died', 'play', 'disconnected')):
        return False
    return True


def switch_stress(
    action_rows: list[dict],
    meta: dict,
    *,
    now: float,
    last_step_at: float,
    frozen_frames: int,
) -> tuple[float, list[str], str]:
    """Combine shared cortisol.level() with HDMI/step stagnation for bridge-less Switch runs."""
    base_stress, why, mode = cortisol.level(action_rows, now) if action_rows else (0.0, [], 'settled')
    reasons = list(why)
    stress = float(base_stress)

    stall_seconds = max(0.0, now - last_step_at)
    if stall_seconds >= 35:
        stress = max(stress, min(1.0, 0.35 + (stall_seconds - 35) / 90.0))
        if 'no_step_progress' not in reasons:
            reasons.append('no_step_progress')

    if frozen_frames >= 4:
        stress = max(stress, min(1.0, 0.30 + 0.12 * (frozen_frames - 3)))
        if 'hdmi_frozen' not in reasons:
            reasons.append('hdmi_frozen')

    steps = meta.get('steps') or []
    last_screen = str((steps[-1] or {}).get('screen') or '').lower() if steps else ''
    if any(word in last_screen for word in ('you died', 'respawn', 'lava', 'drowning')):
        mode = 'danger'
        stress = max(stress, 0.85)
        if 'hazard_visible' not in reasons:
            reasons.append('hazard_visible')

    return round(min(1.0, stress), 3), reasons, mode


def ask_switch_fast(
    model: str,
    key: str,
    frames: list[tuple[str, bytes]],
    meta: dict,
    recent_actions: list[dict],
    recent_thoughts: deque,
    stress_info: tuple[float, list[str]],
    lessons: str = '',
    allow_control: bool = False,
) -> tuple[dict, float]:
    recent_steps = [
        {'state': s.get('state'), 'at': s.get('at')}
        for s in (meta.get('steps') or [])[-8:]
        if isinstance(s, dict)
    ]
    context_lines = [
        f'Platform: {PLATFORM} ({LANE}) · client v{meta.get("observed_client_version") or "unknown"}',
        f'Scenario goal: {switch_goal(meta)}',
        f'Recent thoughts: {json.dumps(list(recent_thoughts))}',
        f'Stress: {stress_info[0]:.2f} of 1 ({", ".join(stress_info[1]) or "calm"})',
        f'Recent harness steps: {json.dumps(recent_steps)}',
    ]
    if recent_actions:
        context_lines.append('Recent Switch actions: ' + json.dumps(recent_actions[-12:])[:3000])
    if lessons:
        context_lines.append('Lessons from earlier runs:\n' + lessons)
    if allow_control:
        context_lines.append(SWITCH_CONTROL_PROMPT)

    content: list[dict] = [{'type': 'text', 'text': SWITCH_FAST_PROMPT + '\n\n' + '\n'.join(context_lines)}]
    for mime, pixels in frames:
        content.append({
            'type': 'image_url',
            'image_url': {'url': f'data:{mime};base64,' + base64.b64encode(pixels).decode(), 'detail': 'low'},
        })
    body: dict = {
        'model': model,
        'messages': [{'role': 'user', 'content': content}],
        'response_format': {'type': 'json_object'},
    }
    if model.startswith('gpt-5'):
        body['reasoning_effort'] = 'minimal'
    if allow_control:
        body['tools'] = switch_skills.SWITCH_SKILL_TOOLS
        body['parallel_tool_calls'] = False
    started = time.monotonic()
    reply = budget.call(body, key, 60, 'look')
    return watch.skill_reply(reply['choices'][0]['message']), round(time.monotonic() - started, 1)


def think_switch_deep(
    model: str,
    key: str,
    frames: list[tuple[str, bytes]],
    report: Path,
    meta: dict,
    why: list[str],
    allow_control: bool = False,
) -> dict:
    tried = wheel.tail(report / 'avatar-plan.jsonl', 3)
    goal = switch_goal(meta)
    rung = switch_rung_id(meta)
    context = {
        'platform': PLATFORM,
        'lane': LANE,
        'goal': goal,
        'rung_id': rung,
        'why_stuck': why,
        'plans_that_did_not_work': tried,
        'lessons_from_earlier_games': sleep.recall(rung, f'{goal} {" ".join(why)}', 8),
        'recent_steps': (meta.get('steps') or [])[-12:],
        'recent_actions': watch.recent_actions(report, 40),
    }
    prompt_text = SWITCH_DEEP_PROMPT
    if allow_control:
        prompt_text += '\n\n' + SWITCH_CONTROL_PROMPT
    content: list[dict] = [{'type': 'text', 'text': prompt_text + '\n\n' + json.dumps(context)[:12000]}]
    for mime, pixels in frames:
        content.append({
            'type': 'image_url',
            'image_url': {'url': f'data:{mime};base64,' + base64.b64encode(pixels).decode(), 'detail': 'low'},
        })
    body: dict = {
        'model': model,
        'messages': [{'role': 'user', 'content': content}],
        'response_format': {'type': 'json_object'},
    }
    if model.startswith('gpt-5'):
        body['reasoning_effort'] = 'medium'
    if allow_control:
        body['tools'] = switch_skills.SWITCH_SKILL_TOOLS
        body['parallel_tool_calls'] = False
    reply = budget.call(body, key, 180, 'deep')
    return watch.skill_reply(reply['choices'][0]['message'])


def _apply_skill_calls(executor: switch_skills.SwitchSkillExecutor, reply: dict) -> list[dict]:
    calls = reply.get('_skill_calls') or []
    outcomes = []
    for call in calls[:2]:
        fn = call.get('function') if isinstance(call, dict) else None
        if not isinstance(fn, dict):
            continue
        name = fn.get('name', '')
        raw_args = fn.get('arguments', '{}')
        try:
            parsed = json.loads(raw_args) if isinstance(raw_args, str) else (raw_args or {})
        except ValueError:
            parsed = {}
        outcomes.append(executor.execute(name, parsed))
    return outcomes


@contextlib.contextmanager
def _controller_context(allow_control: bool, host: str | None, slot: int, owns_rig_lock: bool):
    if not allow_control or not host:
        yield None
        return
    if str(SWITCH_HARNESS) not in sys.path:
        sys.path.insert(0, str(SWITCH_HARNESS))
    import switch_rig

    lock_cm = contextlib.nullcontext() if owns_rig_lock else switch_rig.rig_lock()
    with lock_cm:
        with switch_rig.Controller(host, slot) as controller:
            yield controller


def run_switch_watcher(
    report: Path,
    *,
    every: float = 12.0,
    frame_limit: int = 4,
    model: str = budget.FAST_MODEL,
    deep_model: str = budget.SLOW_MODEL,
    deep_cooldown: float = 90.0,
    once: bool = False,
    min_gap: float = 12.0,
    reminder: float = 26.0,
    allow_control: bool = False,
    controller=None,
    key: str | None = None,
) -> int:
    api_token = key if key is not None else watch.api_key(required=not budget.via_agy('look'))
    report = Path(report)
    os.environ['MUSHROOM_WATCH_TARGET'] = report.name
    print(f'watching switch {report} (control={"on" if (allow_control and controller is not None) else "commentary"})', flush=True)

    frames: deque[tuple[str, bytes]] = deque(maxlen=max(1, frame_limit))
    last_raw: bytes | None = None
    last_digest: str | None = None
    frozen_frames = 0
    last_step_count = -1
    last_step_at = time.time()
    last_look = 0.0
    spoke_at = -1e9
    spoke_kinds: frozenset[str] = frozenset()
    recent_thoughts: deque[str] = deque(maxlen=4)
    deep: dict = {'thread': None, 'plan': None, 'at': -1e9}

    def speak(line: str | None, kinds: frozenset[str] = frozenset()) -> None:
        nonlocal spoke_at, spoke_kinds
        cleaned = ' '.join(line.split())[:160] if isinstance(line, str) else ''
        now_mono = time.monotonic()
        gap = reminder if (kinds & spoke_kinds) else min_gap
        if cleaned and now_mono - spoke_at >= gap and cleaned.casefold() not in {s.casefold() for s in recent_thoughts}:
            spoke_at, spoke_kinds = now_mono, kinds
            recent_thoughts.append(cleaned)
            wheel.append(
                report / 'watcher-narration.jsonl',
                {'at': wheel.now(), 'source': 'Avatar', 'platform': PLATFORM, 'lane': LANE, 'line': cleaned},
            )

    executor = switch_skills.SwitchSkillExecutor(
        controller if allow_control else None,
        report,
        is_gameplay_safe=lambda: is_in_gameplay_meta(read_report_json(report)),
        capture_frame=lambda: (read_hdmi_frame(report) or (None, None))[0],
        speak=lambda line: speak(line, frozenset({'skill'})),
    )

    while once or is_switch_run_active(report):
        meta = read_report_json(report)
        step_count = len(meta.get('steps') or [])
        now_wall = time.time()
        if step_count != last_step_count:
            last_step_count = step_count
            last_step_at = now_wall

        captured = read_hdmi_frame(report)
        if captured is not None:
            raw_bytes, digest = captured
            if digest == last_digest:
                frozen_frames += 1
            else:
                delta = switch_skills.frame_change_ratio(last_raw, raw_bytes)
                frozen_frames = frozen_frames + 1 if (delta is not None and delta < 0.008) else 0
                last_raw, last_digest = raw_bytes, digest
                frames.append(encode_hdmi_frame(raw_bytes))
        elif once:
            print(f'no HDMI frame found in {report / "latest.jpg"}', file=sys.stderr, flush=True)
            return 1

        action_rows = cortisol.tail_rows(report / 'actions.jsonl')
        stress, why, mode = switch_stress(
            action_rows, meta, now=now_wall, last_step_at=last_step_at, frozen_frames=frozen_frames,
        )
        wheel.write_json(
            report / 'cortisol.json',
            {'at': wheel.now(), 'platform': PLATFORM, 'lane': LANE, 'level': stress, 'why': why, 'mode': mode},
        )

        # Slow brain: runs in background when stressed & settled.
        if (
            not once
            and stress >= cortisol.DEEP_AT
            and mode == 'settled'
            and frames
            and deep['thread'] is None
            and time.monotonic() - deep['at'] >= deep_cooldown
            and budget.allows('deep')
        ):
            deep['at'] = time.monotonic()
            speak('Hold on, let me think this through.', frozenset({'deep'}))
            snapshot = list(frames)
            meta_snap = dict(meta)
            why_snap = list(why)
            can_drive = bool(allow_control and controller is not None and watch.avatar_may_drive())

            def ponder(snapshot=snapshot, meta_snap=meta_snap, why_snap=why_snap, can_drive=can_drive):
                try:
                    deep['plan'] = think_switch_deep(
                        deep_model, api_token, snapshot, report, meta_snap, why_snap, allow_control=can_drive,
                    )
                except Exception as error:
                    print(f'switch deep think error: {error}', file=sys.stderr, flush=True)
                deep['thread'] = None

            deep['thread'] = threading.Thread(target=ponder, daemon=True)
            deep['thread'].start()

        plan, deep['plan'] = deep['plan'], None
        if plan and mode != 'danger':
            skill_outcomes = _apply_skill_calls(executor, plan) if (allow_control and controller is not None) else []
            plan['at'] = wheel.now()
            plan['platform'] = PLATFORM
            plan['lane'] = LANE
            if skill_outcomes:
                plan['skill_outcomes'] = skill_outcomes
            wheel.append(report / 'avatar-plan.jsonl', plan)
            wheel.append(
                report / 'watcher.jsonl',
                {'at': plan['at'], 'brain': 'deep', 'platform': PLATFORM, 'lane': LANE,
                 'model': deep_model, 'stress': stress, 'why': why, **plan},
            )
            speak(plan.get('line'), frozenset({'deep'}))

        due = once or (time.monotonic() - last_look >= every * (1.0 - 0.6 * stress))
        if frames and due:
            last_look = time.monotonic()
            can_drive = bool(
                allow_control
                and controller is not None
                and mode != 'danger'
                and watch.avatar_may_drive()
                and is_in_gameplay_meta(meta)
            )
            lessons = sleep.recall(switch_rung_id(meta), f'{switch_goal(meta)} {" ".join(why)}', 6)
            try:
                verdict, seconds = ask_switch_fast(
                    model,
                    api_token,
                    list(frames),
                    meta,
                    watch.recent_actions(report, 12),
                    recent_thoughts,
                    (stress, why),
                    lessons=lessons,
                    allow_control=can_drive,
                )
            except urllib.error.HTTPError as error:
                if error.code in (401, 403):
                    print(f'OpenAI rejected key ({error.code})', file=sys.stderr, flush=True)
                    return 2
                print(f'switch watcher HTTP error: {error}', file=sys.stderr, flush=True)
                if once:
                    return 1
                time.sleep(5)
                continue
            except budget.OverBudget as error:
                print(f'switch watcher paused: {error}', file=sys.stderr, flush=True)
                if once:
                    return 1
                time.sleep(60)
                continue
            except Exception as error:
                print(f'switch watcher error: {error}', file=sys.stderr, flush=True)
                if once:
                    return 1
                time.sleep(2)
                continue

            skill_outcomes = _apply_skill_calls(executor, verdict) if can_drive else []
            row = {
                'at': datetime.now(timezone.utc).isoformat(),
                'brain': 'fast',
                'platform': PLATFORM,
                'lane': LANE,
                'model': model,
                'seconds': seconds,
                'stress': stress,
                'mode': mode,
                'frames': len(frames),
                'control_enabled': can_drive,
                **({'skill_outcomes': skill_outcomes} if skill_outcomes else {}),
                **verdict,
            }
            wheel.append(report / 'watcher.jsonl', row)
            kinds = frozenset(str(n.get('kind', '')) for n in verdict.get('noticed', []) if isinstance(n, dict) and n.get('stuck'))
            speak(verdict.get('line'), kinds)
            stuck = ' [STUCK]' if kinds else ''
            print(f"{row['at'][11:19]} [switch] ({seconds}s){stuck} {verdict.get('line', '')}", flush=True)
            if once:
                return 0
        if once:
            return 1
        time.sleep(1.5)

    print('switch report finished', flush=True)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--report', type=Path, help='Switch evidence directory (defaults to latest running run)')
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('--every', type=float, default=12.0)
    parser.add_argument('--frames', type=int, default=4)
    parser.add_argument('--model', default=os.environ.get('MUSHROOM_WATCHER_MODEL', budget.FAST_MODEL))
    parser.add_argument('--deep-model', default=os.environ.get('MUSHROOM_DEEP_MODEL', budget.SLOW_MODEL))
    parser.add_argument('--deep-cooldown', type=float, default=90.0)
    parser.add_argument('--once', action='store_true', help='One HDMI commentary pass, then exit')
    parser.add_argument('--min-gap', type=float, default=12.0)
    parser.add_argument('--reminder', type=float, default=26.0)
    parser.add_argument('--allow-control', action='store_true', help='Enable bounded SwitchNet skill macros (requires rig_lock)')
    parser.add_argument('--controller-host', help='Local SwitchNet ESP32 IP when --allow-control is set')
    parser.add_argument('--controller-slot', type=int, default=1)
    parser.add_argument('--owns-rig-lock', action='store_true', help='Caller already holds switch-input.lock')
    args = parser.parse_args(argv)

    report = args.report or latest_switch_report(args.qa_home)
    if not report:
        print('No running Switch report found', file=sys.stderr)
        return 1

    with _controller_context(args.allow_control, args.controller_host, args.controller_slot, args.owns_rig_lock) as ctrl:
        return run_switch_watcher(
            report,
            every=args.every,
            frame_limit=args.frames,
            model=args.model,
            deep_model=args.deep_model,
            deep_cooldown=args.deep_cooldown,
            once=args.once,
            min_gap=args.min_gap,
            reminder=args.reminder,
            allow_control=args.allow_control,
            controller=ctrl,
        )


if __name__ == '__main__':
    raise SystemExit(main())
