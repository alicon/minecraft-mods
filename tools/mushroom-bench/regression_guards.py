"""Identify stable segments using evidence bound to their frozen definition."""

from hashlib import sha256
import json
from pathlib import Path
import re

from fixtures import read_json


GUARDS = Path(__file__).with_name('regression-guards.json')
SEGMENTS = 'tools/mushroom-bench/segments.json'
END_ENTRY = 'S6-end-entry'
END_ENTRY_SPOT_CHECK_SECONDS = 7 * 24 * 60 * 60

# Dedicated fixture and controller code, including changes within helpers
# whose bodies do not mention the portal.
END_ENTRY_SOURCES = re.compile(
    r'(?:^|/)(?:expedition-(?:end-entry|eye-route)\.mjs|'
    r'Expedition(?:EndEntry|EyeRoute)ClientScenario\.java)$'
)
END_ENTRY_CHANGE = (
    r'[Ss]tronghold|STRONGHOLD|[Ee]ye[_ -]?[Rr]oute|[Ee]nder[_ -]?[Ee]ye|'
    r'ENDER_EYE|[Ee]nd[_ -]?[Ee]ntry|[Ee]nd[_ -]?[Pp]ortal|END_PORTAL|'
    r'cross[_ -]?[Ee]nd|[Pp]ortal[_ -]?[Ff]rame|[Cc]hange[Dd]imension|'
    r'teleportTo|canUsePortal|minecraft_version[[:space:]]*='
)
PORTAL_CLAIM = re.compile(r'stronghold|ender[_ -]?eye|end[_ -]?(entry|portal)|portal[_ -]?frame', re.I)


def end_entry_gate_trigger(git, base, candidate, changed, claims):
    """Return the reason to pair S6 on these exact commits, if any."""
    if any(claim in ('S5-eyes', END_ENTRY) or
           (claim.startswith('category:') and PORTAL_CLAIM.search(claim[9:]))
           for claim in claims):
        return 'portal-related claim'
    if any(END_ENTRY_SOURCES.search(path) for path in changed):
        return 'portal controller or native fixture changed'
    if SEGMENTS in changed:
        definitions = [json.loads(git('show', f'{revision}:{SEGMENTS}')) for revision in (base, candidate)]
        before, after = (next((row for row in rows if row['id'] == END_ENTRY), None) for rows in definitions)
        if before != after:
            return 'End-entry benchmark definition changed'
    shared = [
        path for path in changed
        if path in ('gradle.properties', 'scripts/run-mushroom-java-survival.sh')
        or path.endswith('/ExpeditionSurvivalClientGameTest.java')
        or (
            path.startswith(('tools/playtest-harness/src/', 'mods/mushroom-the-yorkie/src/',
                             'mods/playtest-bridge/src/'))
            and path.endswith(('.mjs', '.js', '.java'))
            and not path.endswith(('.test.js', '.test.mjs', 'Test.java'))
        )
    ]
    if shared and git('diff', '--no-renames', '--name-only', '-G' + END_ENTRY_CHANGE,
                      base, candidate, '--', *shared):
        return 'portal-related lines changed in shared sources'
    return None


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
