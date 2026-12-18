"""Opt-in public Avatar sampling. Each role has its own reproducible draw sequence."""
import copy
import hashlib
import json
import os
import threading

import budget

VARIANTS = (
    'Check the next safe foothold before committing.',
    'Consider a different safe route with the same goal.',
    'Prefer a reversible move that tells you something new.',
)
OPTIONS = """
For this decision return a JSON object with a candidates array of three distinct plans.
Each candidate has the original diagnosis, plan, intent and line fields plus viable (boolean).
Only mark viable if the route is safe for player and companion with current supplies.
If a skill tool is needed use the normal tool interface instead."""


def select(message, row, draw):
    if message.get('tool_calls'):
        return
    content = json.loads(message['content'])
    options = content.get('candidates') if isinstance(content, dict) else None
    if not isinstance(options, list) or len(options) != 3:
        raise ValueError('Expected three practice plans')
    viable = []
    for i, item in enumerate(options):
        if not isinstance(item, dict) or item.get('viable') is not True:
            continue
        steps = item.get('plan')
        if (isinstance(steps, list) and 3 <= len(steps) <= 6
                and all(isinstance(s, str) and s.strip() for s in [item.get('intent'), *steps])):
            viable.append(i)
    row.update(candidates=options, viable=viable)
    if not viable:
        raise ValueError('No viable practice plan')
    index = viable[draw % len(viable)]
    row['selected'] = index
    message['content'] = json.dumps({k: v for k, v in options[index].items()
                                     if k in ('diagnosis','line','intent','plan','take_wheel')})


def draw_for(seed, role, index):
    return hashlib.sha256(f'v1/{seed}/{role}/{index}'.encode()).digest()


def replay(row):
    """Recompute the draw and recover the selected plan without another model call."""
    draw = draw_for(row['seed'], row['role'], row['index'])
    if row['version'] != 1 or row['draw'] != draw.hex() or row['variant'] != VARIANTS[draw[0] % len(VARIANTS)]:
        raise ValueError('Inconsistent practice draw')
    if 'candidates' not in row or 'error' in row:
        return None
    message = {'content': json.dumps({'candidates': row['candidates']})}
    expected = {}
    select(message, expected, int.from_bytes(draw[2:10], 'big'))
    if any(expected[k] != row[k] for k in ('viable','selected')):
        raise ValueError('Inconsistent practice selection')
    return json.loads(message['content'])


class Practice:
    def __init__(self, report, seed):
        report = report.resolve()
        if (type(seed) is not int or not 0 <= seed < 2**32 or os.getenv('MUSHROOM_EXPEDITION_PRIVATE_RUN') == '1'
                or any((p / flag).exists() for p in (report, *report.parents)
                       for flag in ('.mushroom-private-benchmark', '.mushroom-text-only'))):
            raise ValueError('Sampling requires public practice and a uint32 seed')
        self.path = report / 'avatar-draws.jsonl'
        self.seed = seed
        self.lock = threading.Lock()
        self.next = {}
        if self.path.is_symlink():
            raise ValueError('Invalid practice receipt')
        if self.path.exists():
            for line in self.path.read_text().splitlines():
                row = json.loads(line)
                if row['seed'] != seed:
                    raise ValueError('Cannot change a practice seed mid-run')
                role = row['role']
                self.next[role] = max(self.next.get(role, 0), row['index'] + 1)

    def call(self, request, key, timeout, kind, *, plans=False):
        role = 'plan' if plans else ('review' if kind == 'deep' else kind)
        with self.lock:
            i = self.next.get(role, 0)
            self.next[role] = i + 1
        draw = draw_for(self.seed, role, i)
        body = copy.deepcopy(request)
        variant = VARIANTS[draw[0] % len(VARIANTS)]
        suffix = '\n' + variant + (OPTIONS if plans else '')
        first = body['messages'][0]
        if isinstance(first['content'], str):
            first['content'] += suffix
        else:
            first['content'][0]['text'] += suffix
        cli = budget.via_agy(kind) or budget.via_codex(kind)
        if not cli and body['model'] in (budget.SLOW_MODEL, budget.FAST_MODEL):
            if plans and draw[1] < 64:
                body['model'] = budget.FAST_MODEL
            if body.get('reasoning_effort') in ('minimal', 'none'):
                body.update(reasoning_effort='none', temperature=(0.3, 0.6, 0.9)[self.seed % 3])
        row = dict(version=1, seed=self.seed, role=role, index=i, variant=variant, model=body['model'],
                   temperature=body.get('temperature'), effort=body.get('reasoning_effort') if not cli else None,
                   draw=draw.hex(), backend='cli' if cli else 'api')
        try:
            reply = copy.deepcopy(budget.call(body, key, timeout, kind))
            if 'backend_model' in reply:
                row.update(model=reply['backend_model'], effort=reply.get('backend_effort'),
                           backend=reply['model'], temperature=None)
            else:
                row['model'] = reply.get('model', row['model'])
            if plans:
                select(reply['choices'][0]['message'], row, int.from_bytes(draw[2:10], 'big'))
            return reply
        except Exception as exc:
            row['error'] = type(exc).__name__
            raise
        finally:
            with self.lock, self.path.open('a') as output:
                output.write(json.dumps(row) + '\n')


if __name__ == '__main__':
    import sys
    for line in sys.stdin:
        receipt = json.loads(line)
        print(json.dumps(dict(role=receipt['role'], index=receipt['index'], plan=replay(receipt))))
