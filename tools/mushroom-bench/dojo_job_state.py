"""Keep each admitted Dojo worker's tuning file on its own host."""

import json

from fixtures import write_json


STATE_FILE = 'dojo-state.json'


def stage_dojo_state(environment, report_root):
    if environment.get('MUSHROOM_DOJO_POOLED') != '1':
        return
    state = report_root / STATE_FILE
    seed = environment.pop('MUSHROOM_DOJO_SAVED_STATE', None)
    if seed is not None:
        saved = json.loads(seed)
        if not isinstance(saved, dict) or saved.get('drill') != environment['MUSHROOM_DOJO_DRILL']:
            raise ValueError('Saved Dojo tuning state belongs to another drill')
        write_json(state, saved)
    environment['MUSHROOM_DOJO_STATE'] = str(state)
