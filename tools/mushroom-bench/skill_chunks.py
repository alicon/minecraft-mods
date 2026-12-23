"""Extract observed sequences for practice. Never replay recorded coordinates or model text."""
from math import isfinite

MOVES = {'break_block': ('mine_block', 'broken'), 'go_to': ('go_to', 'arrived'),
         'attack_entity': ('strike', 'success')}
MUTATIONS = {'move', 'break_block', 'place_block', 'go_to', 'craft', 'attack_entity', 'interact_block',
             'interact_entity', 'use_item', 'click_slot', 'transfer_items'}
SKILLS = {'go_to', 'mine_block', 'mine_vein', 'strike', 'eat', 'pillar_up', 'escape_water', 'bridge_across',
          'flee_to_cover', 'place_water', 'waterfall', 'shoot_at'}


def candidates(rows, *, require_confirmed=False):
    learned, sequence = [], []
    lease = active = last = None
    timber_cut = False
    progress = {}
    unconfirmed = set()
    confirmed = set()
    for row in rows:
        action = row['action']
        at = row['t']
        if last is not None and not 0 <= at - last <= 10:
            sequence.clear()
        if action == 'watcher_wheel':
            if row.get('state') == 'resumed' and lease and row.get('id') == lease and 2 <= len(sequence) <= 6:
                before, after, gained = (row.get(key) for key in ('goal_best_before', 'goal_best_after', 'watcher_progress'))
                if (all(type(v) in (int, float) and isfinite(v) for v in (before, after, gained))
                        and gained > 0 and before - after >= 1):
                    learned.append(dict(sequence=sequence.copy(), situation='watcher', objective='approach',
                                        gain=round(before - after, 2), handle=lease))
            lease = row.get('id') if row.get('state') == 'yielded' else None
            active = None
            sequence.clear()
        elif lease and action in MUTATIONS:
            result = row.get('observation')
            move = MOVES.get(action)
            if (move and row.get('by') == 'watcher' and row.get('ok') is True
                    and isinstance(result, dict) and result.get(move[1]) is True):
                sequence.append(move[0])
                last = at
            else:
                sequence.clear()
                lease = None
        elif action == 'prediction_error':
            if isinstance(row.get('handle'), str):
                if row.get('mismatch') is False:
                    if row.get('name') in SKILLS:
                        confirmed.add((row['handle'], row['name']))
                else:
                    unconfirmed.add(row['handle'])
        elif not lease and action == 'avatar_skill':
            if row.get('state') == 'running':
                active = row.get('handle')
                continue
            if (row.get('state') == 'succeeded' and row.get('name') in SKILLS
                    and isinstance(row.get('handle'), str) and row['handle'] not in unconfirmed
                    and (not require_confirmed or (row['handle'], row['name']) in confirmed)
                    and (not active or active == row.get('handle'))):
                sequence.append(row['name'])
                last = at
                result = row.get('result')
                timber_cut = (row['name'] == 'mine_block' and isinstance(result, dict) and result.get('broken') is True
                              and isinstance(result.get('block'), str) and result['block'].endswith(('_log', '_planks')))
            else:
                sequence.clear()
            active = None
        elif action == 'objective_progress':
            key, value = row.get('objective'), row.get('completed')
            if not isinstance(key, str) or type(value) is not int or value <= progress.get(key, 0):
                continue
            qualified = key != 'starter-wood' or sequence == ['go_to', 'mine_block'] and timber_cut
            if not lease and not active and 2 <= len(sequence) <= 6 and qualified:
                learned.append(dict(sequence=sequence.copy(), situation='skills', objective=key[:64],
                                    gain=value - progress.get(key, 0)))
            progress[key] = value
            sequence.clear()
        elif not active and action in MUTATIONS:
            sequence.clear()
        if len(sequence) > 6:
            sequence.clear()
            lease = None
    return learned[:16]
