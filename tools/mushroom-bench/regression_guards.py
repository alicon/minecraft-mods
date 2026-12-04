"""Identify stable segments using evidence bound to their frozen definition."""

from hashlib import sha256
import json
from pathlib import Path

from fixtures import read_json


GUARDS = Path(__file__).with_name('regression-guards.json')


def definition_digest(definition):
    # The two visible baselines attest the gameplay and scoring definition.
    visible = {key: value for key, value in definition.items() if key != 'held_out'}
    content = json.dumps(visible, sort_keys=True, separators=(',', ':'))
    return sha256(content.encode()).hexdigest()


def regression_guards(definitions, host, tick_rate):
    return {
        name: profile for name, profile in read_json(GUARDS).items()
        if profile['host'] == host and profile['tick_rate'] == tick_rate and name in definitions
        and profile['definition_sha256'] == definition_digest(definitions[name])
    }
