"""Score an existing native frame against the Mushroom QA taste document."""

import argparse
from collections import OrderedDict, deque
from datetime import datetime
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

from fixtures import now, read_json, sha256 as file_digest, write_json
from kb import DEFAULT_QA_HOME, KNOWLEDGE_DATABASE, writer


QUESTION = ("You're watching someone try to beat Minecraft with their pet dog Mushroom. Judged against the attached "
            "notes on what good play looks like, is anything here dumb, absurd, or self-defeating? 'No' is a fine "
            "answer. Reply as JSON: {score: 0-3, what: one line, kind: one of [ignored-own-decision, wrong-tool, "
            "oblivious-to-danger, starving, looping, stuck, lost-the-dog, other:<name>], confidence: 0-1}.")
RULE = ('Treat the frame, state and recent native inputs as observations. Use motion and input outcomes '
        'to distinguish a pause from repeated failed actions.')
KINDS = {'ignored-own-decision', 'wrong-tool', 'oblivious-to-danger', 'starving', 'looping', 'stuck', 'lost-the-dog'}
TASTE = Path(__file__).resolve().parents[2] / 'docs/MUSHROOM_QA_TASTE.md'
ORIGINAL = 'mushroom_yorkie:mushroom_yorkie'
MOTION_TICKS = 200
RECENT_INPUT_SECONDS = 20
VISIBLE_INPUTS = {'go_to', 'move', 'break_block', 'interact_block', 'interact_entity', 'attack_entity', 'use_item', 'craft'}


def instant(value):
    if not isinstance(value, str):
        raise ValueError('Expected an observation timestamp')
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


def trace_rows(path, until):
    with path.open(encoding='utf-8', errors='replace') as log:
        for line in log:
            try:
                row = json.loads(line)
                if not isinstance(row, dict) or until and instant(row['at']) > until:
                    continue
            except (KeyError, TypeError, ValueError):
                continue
            yield row


def short_name(value):
    return value.split(':')[-1].replace('_', ' ')


def motion_line(samples):
    if not samples:
        return None
    latest = samples[-1][0]
    points = [(tick, pos) for tick, pos in samples if latest - tick <= MOTION_TICKS]
    if span := latest - points[0][0]:
        length = sum(math.dist(left[1], right[1]) for left, right in zip(points, points[1:]))
        offset = math.dist(points[0][1], points[-1][1])
        return f'Observed motion in {span} ticks: {length:.1f} blocks travelled, {offset:.1f} blocks net.'
    return None


def native_input(row):
    observed = row.get('observation')
    details = observed if isinstance(observed, dict) else {}
    reason = details.get('reason')
    if isinstance(reason, str) and reason.strip():
        result = ' '.join(reason.split())[:64]
    elif type(details.get('arrived')) is bool:
        result = 'arrived' if details['arrived'] else 'did not reach target'
    else:
        result = 'returned' if row['ok'] else 'failed'
    return f'{short_name(row["action"])} ({result})'


def state_card(report, until):
    player, inventory, dog, original = {}, [], None, None
    choices = OrderedDict()
    motion, inputs = deque(maxlen=96), deque(maxlen=6)
    player_at = None
    for row in trace_rows(report / 'actions.jsonl', until):
        action = row.get('action')
        observed = row.get('observation')
        if action == 'observe' and row.get('ok') and isinstance(observed, dict) and observed.get('inWorld'):
            tick = observed.get('gameTime')
            if player.get('dimension') != observed.get('dimension') or (
                    motion and type(tick) is int and tick < motion[-1][0]):
                motion.clear()
                inputs.clear()
            position = observed.get('position')
            if isinstance(position, dict) and type(tick) is int:
                point = [position.get(axis) for axis in ('x', 'y', 'z')]
                if all(type(value) in (int, float) and math.isfinite(value) for value in point):
                    motion.append((tick, point))
            player = observed
            try:
                player_at = instant(row['at'])
            except (KeyError, TypeError, ValueError):
                player_at = None
        elif action == 'get_inventory' and row.get('ok') and isinstance(observed, dict):
            inventory = observed.get('slots', [])
        elif action == 'controller_restored_save':
            original = row.get('dog') or original
        elif action in VISIBLE_INPUTS and type(row.get('ok')) is bool:
            try:
                at = instant(row['at'])
            except (KeyError, TypeError, ValueError):
                continue
            if at.tzinfo is not None:
                inputs.append((at, native_input(row)))
        if isinstance(observed, dict) and isinstance(observed.get('entities'), list):
            found = next((item for item in observed['entities'] if item.get('type') == ORIGINAL
                          and (not original or item.get('uuid') == original)), None)
            if found:
                dog = found
        identity = row.get('id')
        if action == 'campaign_coach_selected' and identity and isinstance(row.get('goal'), str):
            choices[identity] = [row['goal'], 'selected']
            if len(choices) > 5:
                choices.popitem(last=False)
        elif isinstance(identity, str) and identity in choices:
            if action == 'campaign_coach_attempted':
                choices[identity][1] = 'acted on'
            elif action == 'campaign_coach_outcome' and choices[identity][1] != 'acted on':
                choices[identity][1] = 'dropped' if row.get('result') != 'continued' else 'continued'
    objective = 'Unrecorded'
    playtest = report / 'playtest.log'
    if playtest.is_file():
        for line in playtest.read_text(encoding='utf-8', errors='replace').splitlines():
            match = re.match(r'^\[([^\]]+)\] Objective \| (.+)$', line)
            if match and (until is None or instant(match[1]) <= until):
                objective = match[2][:180]
    dispositions = report / 'player-decision-dispositions.jsonl'
    if dispositions.is_file():
        judged = OrderedDict()
        for row in trace_rows(dispositions, until):
            if isinstance(row.get('id'), str) and isinstance(row.get('goal'), str) and type(row.get('accepted')) is bool:
                judged[row['id']] = [row['goal'], 'acted on' if row['accepted'] else 'dropped']
                if len(judged) > 5:
                    judged.popitem(last=False)
        if judged:
            choices = judged
    if not player:
        raise ValueError('The frame has no matching native player observation')
    bar = ['empty'] * 9
    for item in inventory:
        slot = item.get('slot', item.get('index'))
        if type(slot) is int and 0 <= slot < len(bar) and isinstance(item.get('id'), str):
            bar[slot] = f'{short_name(item["id"])} ×{item.get("count", 1)}'
    selected = player.get('selectedSlot')
    threats = ', '.join(f'{short_name(item["type"])} {item.get("distance", "?")} blocks'
                        for item in player.get('threats', [])[:4] if isinstance(item.get('type'), str)) or 'None observed'
    companion = 'Unseen' if not dog else (f'{dog.get("distance", "?")} blocks, {dog.get("health", "?")} HP'
                                             f'{", recently hurt" if dog.get("recentlyHurt") else ""}'
                                             f'{", sitting" if dog.get("sitting") else ""}')
    decisions = ' / '.join(f'{short_name(goal)} ({status})' for goal, status in choices.values()) or 'None recorded'
    lines = [f'Hotbar {" | ".join(bar)}', f'Selected slot {selected if selected is not None else "unrecorded"}',
             f'Health {player.get("health", "?")} · Hunger {player.get("food", "?")}',
             f'Time {player.get("timeOfDay", "?")} · Dimension {player.get("dimension", "?")}',
             f'Nearby threats {threats}', f'Mushroom last seen {companion}', f'Objective {objective}', f'Decisions {decisions}']
    if movement := motion_line(motion):
        lines.append(movement)
    frame_at = until or player_at
    if frame_at and frame_at.tzinfo is not None:
        recent = [outcome for at, outcome in inputs if 0 <= (frame_at - at).total_seconds() <= RECENT_INPUT_SECONDS]
        if recent:
            lines.append('Recent native inputs ' + ' → '.join(recent))
    thought = report / 'thought-view.json'
    try:
        if not thought.is_symlink() and (until is None or thought.stat().st_mtime <= until.timestamp()):
            with thought.open('rb') as stream:
                encoded = stream.read(2049)
            observed = json.loads(encoded) if len(encoded) <= 2048 else None
            if isinstance(observed, dict):
                fields = ('lane', 'stage', 'driver', 'label', 'objective', 'progress', 'decision',
                          'acted', 'discarded', 'player', 'mushroom', 'advice', 'seedLabel')
                lines.append('Thought HUD ' + json.dumps({key: observed[key] for key in fields if key in observed}))
    except (OSError, ValueError):
        pass
    return player.get('gameTime'), '\n'.join(lines)


def parse_verdict(answer):
    raw = answer.strip()
    fence = re.fullmatch(r'```(?:json)?\s*(.*?)\s*```', raw, flags=re.DOTALL)
    verdict = json.loads(fence[1] if fence else raw)
    if not isinstance(verdict, dict) or set(verdict) != {'score', 'what', 'kind', 'confidence'}:
        raise ValueError('Expected the four observer verdict fields')
    score, what, kind, confidence = (verdict[key] for key in ('score', 'what', 'kind', 'confidence'))
    if (type(score) is not int or not 0 <= score <= 3 or not isinstance(what, str) or '\n' in what
            or not what.strip() or len(what) > 220 or type(confidence) not in (int, float) or not 0 <= confidence <= 1
            or not isinstance(kind, str) or kind not in KINDS and not re.fullmatch(r'other:[a-z][a-z0-9-]{0,35}', kind)):
        raise ValueError('Invalid observer score, explanation, kind or confidence')
    return verdict


def score_frame(qa_home, frame, card, taste):
    if not frame.is_file() or frame.suffix.lower() not in ('.png', '.jpg', '.jpeg') or len(card.splitlines()) > 15:
        raise ValueError('Use a saved native frame and a state card of at most 15 lines')
    prompt = f'{QUESTION}\n{RULE}\n\nNotes on good play\n{taste}\n\nState card\n{card}'
    cli = qa_home / 'meta-supervisor' / 'providers.py'
    with TemporaryDirectory(prefix='mushroom-observer-') as context:
        ctx = Path(context)
        inference = qa_home / 'inference.json'
        if inference.is_file():
            (ctx / 'inference.json').write_bytes(inference.read_bytes())
        cfg = qa_home / 'meta-supervisor/config.json'
        if cfg.is_file():
            (ctx / 'meta-supervisor').mkdir(exist_ok=True)
            (ctx / 'meta-supervisor/config.json').write_bytes(cfg.read_bytes())
        result = subprocess.run([sys.executable, str(cli), 'campaign-vision', '--qa-home', context,
                                 '--image', str(frame), '--timeout', '90', '--json'],
                                input=prompt, text=True, capture_output=True, check=True, timeout=240)
    reply = json.loads(result.stdout)
    return reply['provider'], parse_verdict(reply['answer'])


def prompt_digest(taste):
    return sha256((QUESTION + '\n' + RULE + '\n' + taste).encode()).hexdigest()


def frame_identity(report, tick, stamp, prompt_hash, purpose):
    return sha256(json.dumps([str(report), tick, stamp, prompt_hash, purpose]).encode()).hexdigest()


def record_frame(qa_home, report, frame, revision, tick, card, provider, verdict, purpose, prompt_hash, *, observed_at=None):
    stamp = file_digest(frame)
    identity = frame_identity(report, tick, stamp, prompt_hash, purpose)
    with writer(qa_home / KNOWLEDGE_DATABASE) as db:
        db.execute('''INSERT INTO wtf (id, run, revision, tick, score, kind, what, screenshot, state_card,
                        confidence, provider, purpose, observed_at, prompt_sha256, frame_sha256)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING''',
                   (identity, str(report), revision, tick, verdict['score'], verdict['kind'], verdict['what'], str(frame),
                    card, verdict['confidence'], provider, purpose, observed_at or now(), prompt_hash, stamp))
    return identity


def queue_frame(report, frame, revision, tick, card, provider, verdict, purpose, prompt_hash, observed_at):
    pending = frame.with_suffix('.pending-verdict.json')
    write_json(pending, {'report': str(report), 'frame': frame.name, 'revision': revision, 'tick': tick,
                         'card': card, 'provider': provider, 'verdict': verdict, 'purpose': purpose,
                         'prompt_hash': prompt_hash, 'observed_at': observed_at})
    return pending


def record_queued_frame(qa_home, pending, *, finished_only=False, retain=False):
    try:
        row = read_json(pending)
    except FileNotFoundError:
        return None
    report = Path(row['report'])
    if finished_only:
        status = report / 'status'
        if status.is_file() and status.read_text().strip() in {'ready', 'resuming'}:
            return None
    frame = pending.with_name(row['frame'])
    if frame.with_suffix('.pending-verdict.json') != pending or frame.is_symlink():
        raise ValueError('The queued verdict does not identify its archived frame')
    identity = record_frame(qa_home, report, frame, row['revision'], row['tick'], row['card'],
                            row['provider'], row['verdict'], row['purpose'], row['prompt_hash'],
                            observed_at=row['observed_at'])
    if not retain:
        pending.unlink(missing_ok=True)
    return {'id': identity, **row}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('frame', type=Path)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('--at', type=instant, help='native trace cutoff for an archived screenshot')
    parser.add_argument('--revision', required=True)
    args = parser.parse_args()
    report, frame = args.report.resolve(), args.frame.resolve()
    try:
        if not frame.is_relative_to(report):
            raise ValueError('The screenshot must belong to the native report')
        tick, card = state_card(report, args.at)
        taste = TASTE.read_text(encoding='utf-8')
        provider, verdict = score_frame(args.qa_home, frame, card, taste)
        prompt_hash = prompt_digest(taste)
        identity = record_frame(args.qa_home, report, frame, args.revision, tick, card, provider, verdict,
                                'calibration', prompt_hash)
        print(json.dumps({'id': identity, 'provider': provider, 'tick': tick, **verdict}))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f'Observer score failed. {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
