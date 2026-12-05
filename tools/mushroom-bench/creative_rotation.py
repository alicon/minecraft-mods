"""Native Mac Java adapters for the existing scout rotation."""

import re

from creative_recurrence import MAC_JAVA, REPLAY_ADAPTER, fixture_for, generated_case
from fixtures import read_json
from kb import SCENARIO_CATALOG


NATIVE_PROOF = {
    'feeding': 'Expedition native feeding passed:',
    'portal': 'Expedition Nether round trip passed:',
    'quarry-care': 'Expedition native quarry care passed:',
    'defense': 'Expedition companion defense passed:',
    'field-sleep': 'Expedition native field sleep passed:',
    'camp-return': 'Expedition native camp return and reserve passed:',
}


class CreativeRotation:
    def __init__(self, qa, plan):
        self.qa = qa
        self.selection_path = qa / 'meta-supervisor/creative-scout.json'
        self.revision = plan['revision']
        self.seed = plan['seed']
        if not isinstance(self.revision, str) or not re.fullmatch(r'[a-f0-9]{40}', self.revision):
            raise ValueError('The creative scout needs an exact commit')
        if type(self.seed) is not int or not -(2**63) <= self.seed < 2**63:
            raise ValueError('The creative scout needs a signed 64-bit seed')
        catalog = read_json(SCENARIO_CATALOG)
        self.version = catalog['version']
        self.adapters = {
            row['id']: row['lanes'][MAC_JAVA]['adapter']
            for row in catalog['cases'] if 'creative' in row and MAC_JAVA in row['lanes']
        }

    def next_selection(self, previous):
        if not self.selection_path.is_file():
            return None
        selected = read_json(self.selection_path)
        scenario = selected.get('scenario')
        cycle = selected.get('cycle')
        if (selected.get('platform') != MAC_JAVA or selected.get('catalog_version') != self.version
                or type(cycle) is not int or cycle <= previous or not isinstance(scenario, str)):
            return None
        adapter = self.adapters.get(scenario)
        if adapter == selected.get('adapter') and adapter and adapter.removeprefix('java:') in NATIVE_PROOF:
            return scenario, cycle
        if selected.get('adapter') == REPLAY_ADAPTER and generated_case(self.qa, scenario) is not None:
            return scenario, cycle
        return None

    def start(self, scenario):
        if scenario in self.adapters:
            return self.adapters[scenario].removeprefix('java:'), (f'seed-{self.seed}', self.seed, None)
        fixture, metadata = fixture_for(self.qa, scenario)
        return metadata['stage'], ('saved-checkpoint', metadata['seed'], fixture)

    def definition(self, stage, scenario):
        if scenario in self.adapters:
            origin = 'assisted'
            markers = [NATIVE_PROOF[stage]]
        else:
            _, metadata = fixture_for(self.qa, scenario)
            origin = metadata['origin']
            markers = []
        return {
            'stage': stage, 'start': {'origin': origin}, 'max_ticks': 12000,
            'environment': {'MUSHROOM_EXPEDITION_LIVE_VIEW': '0'},
            'pass': {'status': 'finished', 'native_markers': markers,
                     'log_markers': ['Benchmark native | ' + proof for proof in markers]},
        }
