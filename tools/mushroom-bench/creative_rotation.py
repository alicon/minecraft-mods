"""Native Mac Java adapters for the existing scout rotation."""

import re

from creative_recurrence import ADAPTER as CHECKPOINT_ADAPTER, replay_case
from fixtures import read_json
from kb import SCENARIO_CATALOG


PLATFORM = 'Mac · Java'
KIT_IDS = frozenset(('explorer', 'deep-miner', 'adventurer', 'random-loot', 'pyro', 'diver-shell', 'diver-respiration'))
NATIVE_PROOF = {
    'feeding': 'Expedition native feeding passed:',
    'noelle-play': 'Expedition native Noelle play passed:',
    'portal': 'Expedition Nether round trip passed:',
    'quarry-care': 'Expedition native quarry care passed:',
    'defense': 'Expedition companion defense passed:',
    'field-sleep': 'Expedition native field sleep passed:',
    'camp-return': 'Expedition native camp return and reserve passed:',
    'deep-dive': 'Expedition native deep dive passed:',
    'forest-fire': 'Expedition native forest fire escape passed:',
    'cave-expedition': 'Expedition native cave round trip passed:',
    'strip-mining': 'Expedition native strip mining passed:',
    'stone': 'Expedition Survival stone passed:',
}


class CreativeRotation:
    def __init__(self, qa, plan):
        self.qa = qa
        self.selection_path = qa / 'meta-supervisor/creative-scout.json'
        self.revision = plan['revision']
        self.seed = plan['seed']
        self.play_style = {}
        if 'noelle_persona' in plan or 'noelle_noise_seed' in plan:
            persona, seed = plan.get('noelle_persona'), plan.get('noelle_noise_seed')
            if persona not in ('cautious', 'explorer', 'builder', 'chaotic-kid', 'speedrunner') or (
                    type(seed) is not int or not 0 <= seed < 2**32):
                raise ValueError('Choose a Noelle practice persona and an unsigned 32-bit noise seed')
            self.play_style = {'MUSHROOM_NOELLE_PERSONA': persona, 'MUSHROOM_NOELLE_NOISE_SEED': str(seed)}
        if not isinstance(self.revision, str) or not re.fullmatch(r'[a-f0-9]{40}', self.revision):
            raise ValueError('The creative scout needs an exact commit')
        if type(self.seed) is not int or not -(2**63) <= self.seed < 2**63:
            raise ValueError('The creative scout needs a signed 64-bit seed')
        catalog = read_json(SCENARIO_CATALOG)
        self.version = catalog['version']
        self.variants = {row['id']: row['lanes'][PLATFORM]['variants'][0]
                         for row in catalog['cases'] if 'creative' in row and PLATFORM in row['lanes']}
        self.kits = {row['id']: tuple(row['creative']['kits']) for row in catalog['cases']
                     if row.get('creative', {}).get('kits') and PLATFORM in row['lanes']}
        if any(options and (set(options) - KIT_IDS or len(options) != len(set(options)))
               for options in self.kits.values()):
            raise ValueError('The creative catalog contains an invalid starter kit rotation')
        self.rungs = {row['id']: row['creative']['rung']
                      for row in catalog['cases'] if row.get('creative', {}).get('rung')}
        self.natural_groups = {row['id']: row['creative']['world_group']
                               for row in catalog['cases'] if row.get('creative', {}).get('world_group')}
        self.adapters = {
            row['id']: row['lanes'][PLATFORM]['adapter']
            for row in catalog['cases'] if 'creative' in row and PLATFORM in row['lanes']
        }

    def next_selection(self, previous):
        if not self.selection_path.is_file():
            return None
        selected = read_json(self.selection_path)
        scenario = selected.get('scenario')
        cycle = selected.get('cycle')
        if (selected.get('platform') != PLATFORM or selected.get('catalog_version') != self.version
                or not isinstance(scenario, str) or type(cycle) is not int or cycle <= previous):
            return None
        adapter = self.adapters.get(scenario)
        if selected.get('adapter') == CHECKPOINT_ADAPTER:
            try:
                if replay_case(self.qa, scenario):
                    return scenario, cycle
            except (OSError, KeyError, ValueError):
                return None
        elif adapter and adapter == selected.get('adapter') and self.stage(scenario) in NATIVE_PROOF:
            return scenario, cycle
        return None

    def stage(self, scenario):
        return self.adapters[scenario].removeprefix('java:')

    def preset(self, scenario):
        return self.variants.get(scenario) if self.stage(scenario) == 'stone' and scenario not in self.natural_groups else None

    def kit_conditions(self, scenario, cycle):
        choices = self.kits.get(scenario, ())
        if not choices or cycle is None:
            return {}
        if type(cycle) is not int or cycle < 0:
            raise ValueError('A creative kit cycle must be a nonnegative integer')
        kit = choices[cycle % len(choices)]
        # Fixed kits stay settled when revisited. Random loot is a genuinely
        # new input, and the deep pick rotates among three enchantment states.
        roll = 0
        if kit == 'random-loot':
            roll = cycle
        elif kit == 'deep-miner':
            roll = cycle // len(choices) % 3
        return {'MUSHROOM_EXPEDITION_KIT_ID': kit, 'MUSHROOM_EXPEDITION_KIT_SCENARIO': scenario,
                'MUSHROOM_EXPEDITION_KIT_ROLL': str(roll)}

    def definition(self, stage, scenario=None, *, kit_cycle=None):
        if checkpoint := replay_case(self.qa, scenario):
            if checkpoint.metadata['stage'] != stage:
                raise ValueError('The archived Creative replay has a different stage')
            return {'id': scenario, 'stage': stage, 'start': {'kind': 'archive', 'origin': checkpoint.metadata['origin']},
                    'max_ticks': 12000, 'environment': {'MUSHROOM_EXPEDITION_LIVE_VIEW': '1'},
                    'pass': {'status': 'finished', 'native_markers': [], 'log_markers': []}}
        proof = NATIVE_PROOF[stage]
        preset = self.preset(scenario) if scenario else None
        kit = self.kit_conditions(scenario, kit_cycle)
        environment = {'MUSHROOM_EXPEDITION_LIVE_VIEW': '1', **kit}
        origin = 'natural' if scenario in self.natural_groups and not kit else 'assisted'
        if stage == 'deep-dive':
            environment['MUSHROOM_EXPEDITION_DIVE_PROFILE'] = self.variants[scenario]
        if stage == 'forest-fire':
            environment['MUSHROOM_EXPEDITION_FIRE_PATTERN'] = self.variants[scenario]
        if stage == 'cave-expedition':
            environment['MUSHROOM_EXPEDITION_CAVE_PROFILE'] = self.variants[scenario]
        if stage == 'noelle-play':
            environment.update(self.play_style)
            environment['MUSHROOM_EXPEDITION_NOELLE_PROFILE'] = self.variants[scenario]
        if stage == 'strip-mining':
            environment['MUSHROOM_EXPEDITION_STRIP_PROFILE'] = self.variants[scenario]
        if preset:
            environment['MUSHROOM_EXPEDITION_CREATIVE_START'] = preset
        return {
            'id': scenario or stage, 'stage': stage, 'start': {'origin': origin}, 'max_ticks': {'stone': 38000, 'cave-expedition': 24000, 'forest-fire': 2800, 'deep-dive': 4800}.get(stage, 12000),
            'environment': environment,
            **({'rung': self.rungs[scenario]} if scenario in self.rungs else {}),
            'pass': {'status': 'finished', 'native_markers': [proof],
                     'log_markers': ['Benchmark native | ' + proof]},
        }
