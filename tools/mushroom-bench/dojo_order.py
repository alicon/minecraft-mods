"""Select a bounded curriculum wave before starting another family of skills."""

from java_priority import learning_weight


FOUNDATIONS = ('walk', 'log', 'survive')
FIRST_DRILLS = ('tree', 'ledge', 'gap', 'zombie', 'skeleton', 'creeper', 'hole', 'pet-terrain', 'safe-descent')
PRIMARY_MOVEMENT = ('walk', 'parkour', 'climb', 'tunnel', 'swim')


def stages(drills):
    ordered = (*FOUNDATIONS, *FIRST_DRILLS)
    movement = tuple(name for name in PRIMARY_MOVEMENT if name not in ordered)
    remaining = set(ordered) | set(movement)
    groups = tuple(
        tuple(name for name, item in drills.items() if item['group'] in groups and name not in remaining)
        for groups in (('gathering', 'crafting'), ('combat',), ('survival',), ('pet',), ('movement',))
    )
    return (FOUNDATIONS, FIRST_DRILLS, movement, *groups)


def wave(drills, known, focus, seats, minimum, tries, hour, *, gains=None):
    """Start every drill in a phase before repeating one. Keep later phases out until baseline coverage."""
    phases = stages(drills)
    for phase in phases:
        lacking = [name for name in phase if known.get(name, {}).get('baseline_count', 0) < minimum]
        if lacking:
            owed = {name: (minimum - known.get(name, {}).get('baseline_count', 0) + tries - 1) // tries
                    for name in lacking}
            return [(name, 1) for index in range(max(owed.values()))
                    for name, count in owed.items() if index < count][:seats * 3]

    candidates = [name for name in dict.fromkeys([*focus, *(name for group in phases for name in group)])
                  if known[name]['mastered'] < drills[name]['max_level']
                  and not (known[name]['n'] >= minimum and known[name]['rate'] in (0, 1))]
    candidates.sort(key=lambda name: learning_weight(known[name]['rate']) * (gains or {}).get(name, 1), reverse=True)
    if not candidates and hour % 4 == 0:
        # One heartbeat for an otherwise settled lane.
        candidates = focus[:1]
    return [(name, known[name]['level']) for name in candidates[:seats * 3]]
