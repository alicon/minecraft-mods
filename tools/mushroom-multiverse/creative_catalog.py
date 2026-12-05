"""Append public descriptions of local creative replays to the scenario catalog."""

import json
from pathlib import Path
import re


REPLAY_CATALOG = Path('knowledge/creative-scenarios')
REPLAY_ADAPTER = 'java:category-replay'
MAC_JAVA = 'Mac · Java'


def generated_case(home, scenario):
    if not re.fullmatch(r'creative-replay-[a-f0-9]{24}', scenario):
        return None
    path = home / REPLAY_CATALOG / scenario / 'scenario.json'
    try:
        case = json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return None
    if case['id'] != scenario:
        raise ValueError('The generated creative case has a different ID')
    return case


def include_generated(home, catalog):
    root = home / REPLAY_CATALOG
    if not root.is_dir():
        return catalog
    generated = [generated_case(home, path.name) for path in sorted(root.iterdir())]
    return {**catalog, 'cases': [*catalog['cases'], *(case for case in generated if case is not None)]}
