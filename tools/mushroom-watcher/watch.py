#!/usr/bin/env python3
"""Live watcher (#311): looks at a running Java client like a person would and says what it notices.

  watch.py [--report DIR] [--every 12] [--frames 4] [--model MODEL]

Brain map (Kahneman's Thinking, Fast and Slow, with parts named after the human brain):
  basal ganglia      the Rules controller: habits, the autopilot that plays most of the game
  cerebellum         Baritone and go_to: walking and pathfinding, never thought about
  brainstem          wheel.brainstem: breathing (swim up when air runs low)
  amygdala           wheel.amygdala: fight or flight when health falls fast
  cortisol           cortisol.py: stress from cheap signals (no progress, staring, pacing, spinning, failing,
                     repeating, hunger) that sets how alert the mind is and when to think slowly
  anterior cingulate the fast brain, System 1 (GPT-5.4 mini): notices something is off, comments, may grab the wheel
  prefrontal cortex  the slow brain, System 2 (GPT-5.4): plans when stressed AND settled, then drives with the plan
  hippocampus        hippocampus.py: short-term spatial and visual memory (trail, felt bumps, older frames)
  efference copy     wheel.efference: expected vs felt movement, so pushing against something unseen is noticed
  sleep              sleep.py: between games, consolidates finished games into general lessons both brains read

Two brains share the player, like a person's. The fast brain (GPT-5.4 mini, reasoning disabled) glances at the
game and may grab the wheel. Cortisol, a cheap stress score from the action log (see cortisol.py), decides how
often it glances and when the slow brain (MUSHROOM_DEEP_MODEL, default GPT-5.4) is called in: only when he has been
doing nothing useful for a while AND is settled, away from danger. The slow brain thinks in a background thread
while the fast one keeps watching, then drives with its plan. Fight or flight stays with the reflexes.

Every couple of seconds it grabs a frame through the in-game frame inbox. Every --every seconds, or
right away when the action log shows the bot bumping the same block again, it sends the latest frames
and recent actions to a fast vision model. Observations go to REPORT/watcher.jsonl. Spoken thoughts
go to REPORT/watcher-narration.jsonl for the HUD and live views.

The OpenAI key comes from OPENAI_API_KEY, or else the macOS keychain item "mushroom-watcher".
"""
import argparse
import base64
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from collections import Counter, deque
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-multiverse'))
import budget
import cortisol  # noqa: E402
import hippocampus  # noqa: E402
import sleep  # noqa: E402
import live_views  # noqa: E402
import wheel  # noqa: E402

QA_HOME = Path.home() / 'Library' / 'Application Support' / 'MushroomQA'
BLOCK_AT = re.compile(r'blocked by (minecraft:[a-z0-9_]+) at (-?\d+,-?\d+,-?\d+)')

PROMPT = """You are watching a Minecraft bot play, live, like a friend on the couch. The bot is the player;
Mushroom is its Yorkie companion. You get the last few frames (oldest first) and its recent actions.

Notice what it is ACTUALLY doing, especially anything dumb or stuck (players rarely stand still; standing
around doing nothing is itself worth calling out, sarcastically): walking into the same block or log,
staring at a wall, pacing, walking sideways, ignoring a mob, standing in the dark, losing Mushroom,
digging itself into a hole. Also notice genuinely good moves.

Think out loud as the player. Say what you're trying now, what you're considering next, or how
the last move went. A quick aside or a joke to Mushroom is welcome. Use the visible situation and
actions for context. Vary the wording, and never repeat one of the recent thoughts.

Reply with JSON only:
{"noticed": [{"kind": "short_snake_case", "evidence": "what in the frames or actions shows it", "stuck": true|false}],
 "line": "one first-person thought about what's happening, aim for 8 words or fewer",
 "suggestion": "one concrete thing it should do instead, or empty",
 "take_wheel": true|false,
 "intent": "if take_wheel: what you will do with the controls, in one sentence"}

The scripted autopilot is muscle memory; you are the prefrontal cortex. Set take_wheel when you see something
you'd do differently: a smarter move, a chance to help Mushroom, something fun, or a way out of a loop.
You get the player's controls until you give them back. Leave it false while play is going well."""


def api_key(required=True):
    if os.environ.get('OPENAI_API_KEY'):
        return os.environ['OPENAI_API_KEY']
    if sys.platform != 'darwin':
        if not required:
            return ''
        sys.exit('Set OPENAI_API_KEY to run the Linux watcher')
    found = subprocess.run(['security', 'find-generic-password', '-s', 'mushroom-watcher', '-w'],
                           capture_output=True, text=True)
    if found.returncode == 0 and found.stdout.strip():
        return found.stdout.strip()
    if not required:
        return ''
    sys.exit('No OpenAI key: set OPENAI_API_KEY or add a keychain item named mushroom-watcher')


def latest_report():
    candidates = []
    for status in QA_HOME.glob('**/reports/*/status'):
        try:
            if status.read_text().strip() == 'ready':
                candidates.append(status.parent)
        except OSError:
            pass
    return max(candidates, key=lambda p: (p / 'status').stat().st_mtime) if candidates else None


def model_frame(png):
    """Use native PNG when the platform has no bundled image converter."""
    if sys.platform != 'darwin':
        return 'image/png', png
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder) / 'f.png'
        target = Path(folder) / 'f.jpg'
        source.write_bytes(png)
        subprocess.run(['sips', '-Z', '768', '-s', 'format', 'jpeg', '-s', 'formatOptions', '60',
                        str(source), '--out', str(target)], capture_output=True)
        return ('image/jpeg', target.read_bytes()) if target.exists() else ('image/png', png)


def recent_actions(report, limit=25):
    lines = deque(maxlen=limit)
    try:
        with open(report / 'actions.jsonl') as handle:
            for line in handle:
                lines.append(line)
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        obs = row.get('observation') if isinstance(row.get('observation'), dict) else {}
        brief = {'action': row.get('action'), 'reason': obs.get('reason'), 'arrived': obs.get('arrived'),
                 'text': row.get('text')}
        pos = obs.get('position')
        if isinstance(pos, dict):
            brief['pos'] = [round(pos.get(k, 0), 1) for k in ('x', 'y', 'z')]
        out.append({k: v for k, v in brief.items() if v is not None})
    return out


def bumping(actions):
    """The same block named as an obstacle three or more times in the recent actions."""
    hits = Counter(m.group(2) for a in actions for m in [BLOCK_AT.search(str(a.get('reason', '')))] if m)
    return [spot for spot, count in hits.items() if count >= 3]


DEEP_PROMPT = """You are the slow, deliberate part of a Minecraft player's mind. The fast autopilot has been getting
nowhere, and you've been called in to think it through. Mushroom is the player's Yorkie companion. You get the
current goal, why the player feels stuck, what it remembers of the last few minutes (where it went, water, air,
health, and bumps it felt against things it couldn't see), the last couple of minutes of actions (oldest first),
frames from a minute ago up to now, and any plans you made before that didn't work. Use the memory: how it got
here usually explains what is wrong.

Work out what's really going wrong and a different approach that gets the goal done. Prefer plans the player can do
with the items it has. Don't repeat a plan that already failed. Walking is muscle memory: plan destinations, not steps.

Reply with JSON only:
{"diagnosis": "what is actually going wrong, one sentence",
 "plan": ["3 to 6 short concrete steps"],
 "intent": "one sentence: what you'll do with the controls now",
 "line": "a first-person thought for the HUD, 8 words or fewer"}"""


def play_style(report):
    """Use only an allowlisted practice preference, never arbitrary text from a receipt."""
    path = report / 'play-style.json'
    if not path.is_file() or path.is_symlink() or any(
            (folder / flag).exists() for folder in (report, *report.parents)
            for flag in ('.mushroom-private-benchmark', '.mushroom-text-only')):
        return ''
    try:
        name = json.loads(path.read_text()).get('name')
    except (OSError, ValueError, AttributeError):
        return ''
    styles = {
        'cautious': 'Pause at edges and check that Mushroom has caught up.',
        'builder': 'Look for building sites and check materials on the way.',
        'explorer': 'Look around and take a safe detour to investigate interesting terrain.',
        'chaotic-kid': 'Wander, check the inventory, repeat playful gestures and splash in shallow water.',
        'speedrunner': 'Take the shortest safe route to the next goal.',
    }
    if not isinstance(name, str) or name not in styles:
        return ''
    return f'Play as {name}. {styles[name]} Name the style in commentary. Keep the objective and protect Mushroom.'


def objective(report):
    try:
        lines = (report / 'playtest.log').read_text(errors='ignore').splitlines()[-400:]
    except OSError:
        return ''
    return next((line.split('Objective |', 1)[1].strip() for line in reversed(lines) if 'Objective |' in line), '')


def avatar_may_drive(knobs=None):
    """The menu's Avatar control setting ('rules' keeps hands off) and this trial's watcherDrive knob."""
    if knobs is not None and knobs.get('watcherDrive') is False:
        return False
    try:
        return json.loads((QA_HOME / 'avatar-policy.json').read_text()).get('policy') != 'rules'
    except (OSError, ValueError, AttributeError):
        return True


def brain_knobs(report):
    """The trial's brain knobs (tools/playtest-harness/src/brain-knobs.mjs writes them); {} keeps the defaults."""
    try:
        knobs = json.loads((report / 'brain-knobs.json').read_text())
        return knobs if isinstance(knobs, dict) else {}
    except (OSError, ValueError):
        return {}


def skill_reply(message):
    result = json.loads(message['content']) if message.get('content') else {}
    if message.get('tool_calls'):
        result['_skill_calls'] = message['tool_calls']
    return result


def respect_calm_wait(verdict, patient):
    """A current, safe controller wait overrides advice based on sampled frames."""
    if not patient:
        return verdict
    provenance = {key: verdict[key] for key in ('model', 'review_only') if key in verdict}
    return {**provenance, 'noticed': [], 'line': "I'm waiting here on purpose.", 'suggestion': '',
            'take_wheel': False, 'intent': ''}


def offer_skills(body, mailbox):
    if mailbox is not None:
        body['tools'] = wheel.SKILL_TOOLS
        body['parallel_tool_calls'] = False


# After the watcher hands the wheel back, the autopilot gets this long to play before the watcher may take it again
# (tWziRx: the watcher retook it about 5 s after every hand-back, 616 s of 807, and the autopilot never got a turn).
HANDBACK_GRACE_SECONDS = 30

SKILL_PROMPT = ('Use the skill tools in preference to taking the wheel. Rules keeps playing while you think. '
                'Start a skill only if it helps the current goal. A running skill needs time to finish. '
                'Cancel it if circumstances change. Set take_wheel to true only for an action the skill list cannot do.\n'
                'Recent skill status: ')


def think_deep(model, key, frames, report, why, memory='', older=(), skill_context=None, sampler=None):
    """One slow, careful look at the whole situation. Returns the plan dict."""
    tried = wheel.tail(report / 'avatar-plan.jsonl', 3)
    goal = objective(report)
    context = {'goal': goal, 'why_stuck': why, 'plans_that_did_not_work': tried,
               'lessons_from_earlier_games': sleep.recall(sleep.rung_of(report), f'{goal} {" ".join(why)}', 10),
               'what_you_remember': memory, 'recent_actions': recent_actions(report, 80)}
    if style := play_style(report):
        context['play_style'] = style
    skill_instructions = SKILL_PROMPT + json.dumps(skill_context) if skill_context is not None else ''
    content = [{'type': 'text', 'text': DEEP_PROMPT + '\n\n' + skill_instructions + '\n'
                + json.dumps(context)[:14000]}]
    for seconds, (mime, pixels) in older:
        content.append({'type': 'text', 'text': f'What you saw {seconds} s ago:'})
        content.append({'type': 'image_url', 'image_url': {
            'url': f'data:{mime};base64,' + base64.b64encode(pixels).decode(), 'detail': 'low'}})
    if older:
        content.append({'type': 'text', 'text': 'The last few seconds, ending now:'})
    for mime, pixels in frames:
        content.append({'type': 'image_url', 'image_url': {
            'url': f'data:{mime};base64,' + base64.b64encode(pixels).decode(), 'detail': 'low'}})
    body = {'model': model, 'messages': [{'role': 'user', 'content': content}], 'response_format': {'type': 'json_object'}}
    offer_skills(body, skill_context)
    if model.startswith('gpt-5'):
        body['reasoning_effort'] = 'medium'
    reply = (sampler.call(body, key, 180, 'deep', plans=True) if sampler
             else budget.call(body, key, 180, 'deep'))
    return skill_reply(reply['choices'][0]['message'])


def ask(model, key, frames, actions, recent_thoughts, stress=None, memory='', lessons='', waits='',
        skill_context=None, *, kind='look', style='', sampler=None):
    context = '\n\nRecent thoughts: ' + json.dumps(list(recent_thoughts))
    if style:
        context += "\n" + style
    if waits:
        context += (f'\nThe autopilot is deliberately waiting right now ({waits}). Waiting is not being stuck: '
                    "don't take the wheel to fix a wait unless it has clearly gone on far too long.")
    if lessons:
        context += '\nLessons you learned from earlier games (heuristics, not rules):\n' + lessons
    if memory:
        context += '\nWhat you remember (oldest first; "felt" means you bumped into something you could not see):\n' + memory
    if stress:
        context += ('\nStress: %.1f of 1 (%s). The higher it is, the readier you should be to take the wheel '
                    'and try something different.' % (stress[0], ', '.join(stress[1]) or 'calm'))
    context += '\nRecent actions (oldest first; dojo_try is routine bookkeeping):\n' + json.dumps(actions)[:6000]
    if skill_context is not None:
        context += '\n' + SKILL_PROMPT + json.dumps(skill_context)
    content = [{'type': 'text', 'text': PROMPT + context}]
    for mime, pixels in frames:
        content.append({'type': 'image_url', 'image_url': {
            'url': f'data:{mime};base64,' + base64.b64encode(pixels).decode(), 'detail': 'low'}})
    body = {'model': model, 'messages': [{'role': 'user', 'content': content}],
            'response_format': {'type': 'json_object'},
            **({'reasoning_effort': 'minimal'} if model.startswith('gpt-5') else {})}
    offer_skills(body, skill_context)
    started = time.monotonic()
    reply = (sampler or budget).call(body, key, 60, kind)
    return skill_reply(reply['choices'][0]['message']), round(time.monotonic() - started, 1)


class LiveLooks:
    """Keep reviewing a Java game on the configured Codex plan while its API key is rate limited."""

    def __init__(self):
        self.retry_at = 0

    def limited(self):
        return time.monotonic() < self.retry_at

    def due(self, elapsed, bumped, interval):
        return elapsed >= 60 if self.limited() else bumped or elapsed >= interval

    def review(self, model, key, *args, **kwargs):
        if not self.limited():
            try:
                return ask(model, key, *args, **kwargs)
            except urllib.error.HTTPError as error:
                if error.code != 429 or not budget.via_codex('deep') or not budget.allows('look'):
                    raise
                self.retry_at = time.monotonic() + 900
                print('Watcher API limited (429). Reviewing frames with Codex once a minute.', flush=True)
        if not budget.allows('look') or not budget.via_codex('deep'):
            raise budget.OverBudget('frame reviews are paused')
        # A slower look can describe what happened but must never steer from old frames.
        kwargs['skill_context'] = None
        model = budget.CODEX_MODELS['deep'][0]
        verdict, seconds = ask(model, '', *args, **kwargs, kind='deep')
        verdict.pop('_skill_calls', None)
        verdict.update(model=model, review_only=True, take_wheel=False, intent='')
        return verdict, seconds


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--every', type=float, default=12)
    parser.add_argument('--frames', type=int, default=4)
    parser.add_argument('--model', default=os.environ.get('MUSHROOM_WATCHER_MODEL', budget.FAST_MODEL))
    parser.add_argument('--deep-model', default=os.environ.get('MUSHROOM_DEEP_MODEL', budget.SLOW_MODEL))
    parser.add_argument('--deep-cooldown', type=float, default=90, help='seconds between slow-brain calls')
    parser.add_argument('--once', action='store_true', help='one look, then exit')
    parser.add_argument('--min-gap', type=float, default=12, help='seconds between spoken lines')
    parser.add_argument('--reminder', type=float, default=26, help='speak again about the same trouble after this long')
    parser.add_argument('--practice-seed', type=int, help='opt into public Avatar sampling on an explicit report')
    args = parser.parse_args()
    sampler = None
    if args.practice_seed is not None:
        from practice_sampling import Practice
        if not args.report:
            parser.error('--practice-seed requires --report')
        sampler = Practice(args.report, args.practice_seed)
    key = api_key(required=not budget.via_agy('look'))
    report = args.report or latest_report()
    if not report:
        sys.exit('No running report found')
    os.environ['MUSHROOM_WATCH_TARGET'] = report.name
    print(f'watching {report}', flush=True)
    frames = deque(maxlen=args.frames)
    capture = live_views.LiveCapture(timeout=2.5)
    last_look = 0.0
    looks = LiveLooks()
    seen_bumps = set()
    spoke_at = -1e9
    spoke_kinds = frozenset()
    recent_thoughts = deque(maxlen=3)
    deep = {'thread': None, 'plan': None, 'at': -1e9}
    memory = hippocampus.Hippocampus(report)
    from skill_history import track_record
    skills = wheel.SkillMailbox(report, track_record(sleep.qa_home(), sleep.rung_of(report)))
    knobs = brain_knobs(report)
    grace = knobs.get('handbackGrace', HANDBACK_GRACE_SECONDS)
    every = float(knobs.get('watcherEvery', args.every))
    returned_at = -grace

    def rested():
        return mode == 'danger' or time.monotonic() - returned_at >= grace


    def speak(line, kinds=frozenset()):
        nonlocal spoke_at, spoke_kinds
        line = ' '.join(line.split())[:160] if isinstance(line, str) else ''
        now = time.monotonic()
        gap = args.reminder if kinds & spoke_kinds else args.min_gap
        if line and now - spoke_at >= gap and line.casefold() not in {s.casefold() for s in recent_thoughts}:
            spoke_at, spoke_kinds = now, kinds
            recent_thoughts.append(line)
            wheel.append(report / 'watcher-narration.jsonl', {'at': wheel.now(), 'source': 'Avatar', 'line': line})

    def frame():
        pixels = live_views.capture_native_frame(report, capture.timeout)
        return model_frame(pixels) if pixels else None

    while (report / 'status').exists() and (report / 'status').read_text().strip() in ('ready', 'starting'):
        capture_started = int(time.time() * 1000)
        picture = frame()
        if picture:
            observed_at = capture_started
            frames.append(picture)
        actions = recent_actions(report)
        rows = cortisol.tail_rows(report / 'actions.jsonl')
        memory.remember(rows, picture, time.time())
        stress, why, mode = cortisol.level(rows, time.time())
        waits = cortisol.waiting(rows, time.time())
        wheel.write_json(report / 'cortisol.json', {'at': wheel.now(), 'level': stress, 'why': why, 'mode': mode})

        # Slow brain: only when he's been getting nowhere and is safe enough to stop and think.
        if (knobs.get('slowBrain', True) and stress >= cortisol.DEEP_AT and mode == 'settled' and frames
                and deep['thread'] is None
                and time.monotonic() - deep['at'] >= args.deep_cooldown and budget.allows('deep')):
            deep['at'] = time.monotonic()
            speak('Okay, stop. Let me actually think.', frozenset({'deep'}))
            snapshot = list(frames)
            recalled, older = memory.recall(time.time()), memory.filmstrip(time.time())

            def ponder(snapshot=snapshot, seen=observed_at, why=list(why), recalled=recalled, older=older,
                       skill_context=skills.context() if skills.available else None):
                try:
                    result = think_deep(args.deep_model, key, snapshot, report, why, recalled, older, skill_context, sampler)
                    deep['plan'] = dict(result, observedAt=seen)
                except Exception as error:  # a failed think just means the fast brain carries on
                    print(f'deep think error: {error}', file=sys.stderr, flush=True)
                deep['thread'] = None

            deep['thread'] = threading.Thread(target=ponder, daemon=True)
            deep['thread'].start()
        plan, deep['plan'] = deep['plan'], None
        if plan and mode != 'danger':
            patient = cortisol.calm_wait_in_trace(report / 'actions.jsonl', time.time())
            plan = respect_calm_wait(plan, patient)
            skill_requested = not patient and skills.apply(plan, plan['observedAt'], source='slow')
            plan['at'] = wheel.now()
            wheel.append(report / 'avatar-plan.jsonl', plan)
            wheel.append(report / 'watcher.jsonl', {'at': plan['at'], 'brain': 'deep', 'model': args.deep_model,
                                                    'stress': stress, 'why': why, **plan})
            speak(plan.get('line'), frozenset({'deep'}))
            intent = plan.get('intent')
            raw_fallback = plan.get('take_wheel') is True or not skills.available
            if (raw_fallback and not looks.limited() and not patient and not skill_requested and not skills.active() and rested() and avatar_may_drive(knobs)
                    and isinstance(intent, str) and intent.strip()):
                intent = 'Prefrontal · ' + ' '.join(intent.split())[:280]
                print(f'    → prefrontal cortex takes the wheel: {intent}', flush=True)
                try:
                    # The plan came from the slow brain; steering it step by step is fast work for the fast model.
                    outcome = wheel.drive(report, key, args.model, intent, frame, speak, sampler=sampler,
                                          plan=plan.get('plan'), memory=memory.recall(time.time()))
                except (OSError, RuntimeError, ValueError) as error:
                    outcome = f'watcher drive stopped: {error}'
                print(f'    ← handed back: {outcome}', flush=True)
                returned_at = time.monotonic()
                frames.clear()
                continue
        elif plan:
            print('    (deep plan dropped: in danger)', flush=True)

        new_bumps = [spot for spot in bumping(actions) if spot not in seen_bumps]
        if frames and (picture or not looks.limited()) and looks.due(
                time.monotonic() - last_look, new_bumps, every * (1 - 0.6 * stress)):
            seen_bumps.update(new_bumps)
            last_look = time.monotonic()
            try:
                verdict, seconds = looks.review(
                    args.model, key, list(frames), actions, recent_thoughts, (stress, why),
                    memory.recall(time.time(), lines=10),
                    sleep.recall(sleep.rung_of(report), f'{objective(report)} {" ".join(why)}'),
                    waits=waits, style=play_style(report), sampler=sampler, skill_context=skills.context() if skills.available else None)
            except urllib.error.HTTPError as error:
                if error.code in (401, 403):
                    sys.exit(f'OpenAI rejected the key ({error.code}); fix the mushroom-watcher keychain item')
                print(f'watcher error: {error}', file=sys.stderr, flush=True)
                time.sleep(5)
                continue
            except budget.OverBudget as error:  # today's money is spent: check back in a minute
                print(f'watcher paused: {error}', file=sys.stderr, flush=True)
                time.sleep(60)
                continue
            except Exception as error:  # keep watching through a bad reply or a network blip
                print(f'watcher error: {error}', file=sys.stderr, flush=True)
                time.sleep(2)
                continue
            patient = cortisol.calm_wait_in_trace(report / 'actions.jsonl', time.time())
            verdict = respect_calm_wait(verdict, patient)
            skill_requested = (not verdict.get('review_only') and mode != 'danger' and not patient
                               and skills.apply(verdict, observed_at))
            row = {'at': datetime.now(timezone.utc).isoformat(), 'model': args.model, 'seconds': seconds,
                   'stress': stress, 'mode': mode,
                   'frames': len(frames), 'trigger': 'bumping' if new_bumps else 'periodic', **verdict}
            with open(report / 'watcher.jsonl', 'a') as out:
                out.write(json.dumps(row) + '\n')
            kinds = frozenset(str(n.get('kind', '')) for n in verdict.get('noticed', []) if n.get('stuck'))
            speak(verdict.get('line'), kinds)
            intent = verdict.get('intent')
            thinking = deep['thread'] is not None  # the slow brain is about to drive; don't grab the wheel first
            if (verdict.get('take_wheel') is True and isinstance(intent, str) and intent.strip()
                    and not thinking and not skill_requested and not skills.active() and mode != 'danger'
                    and not patient and rested() and budget.allows('drive') and avatar_may_drive(knobs)):
                intent = ' '.join(intent.split())[:300]
                print(f'    → taking the wheel: {intent}', flush=True)
                try:
                    outcome = wheel.drive(report, key, args.model, intent, frame, speak, sampler=sampler,
                                          memory=memory.recall(time.time(), lines=10))
                except (OSError, RuntimeError, ValueError) as error:
                    outcome = f'watcher drive stopped: {error}'
                print(f'    ← handed back: {outcome}', flush=True)
                returned_at = time.monotonic()
                frames.clear()
            stuck = ' [STUCK]' if any(n.get('stuck') for n in verdict.get('noticed', [])) else ''
            print(f"{row['at'][11:19]} ({seconds}s){stuck} {verdict.get('line', '')}", flush=True)
            for noticing in verdict.get('noticed', []):
                print(f"    · {noticing.get('kind')}: {noticing.get('evidence')}", flush=True)
            if args.once:
                return 0
        time.sleep(1.5)
    print('report finished', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
