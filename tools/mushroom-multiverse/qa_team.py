"""Scenario proposals and bounded operator guidance for the existing QA team."""

import json
import time
from datetime import datetime
from urllib.parse import urlsplit

from control import ControlError, REQUEST_ID, read_state
from mission import SCENARIOS, integer, ledger


ROLES = {
    'coordinator': ('QA coordinator', 'Selects and reconciles disposable assignments across the runners.',
                    'Uses reviewed adapters, resource limits, and existing device leases.', False),
    'scenario-scout': ('Scenario scout', 'Finds public Minecraft play ideas and proposes a mod-specific check.',
                       'Can submit ideas. A reviewed fixture and native proof are needed before execution.', True),
    'strategy-researcher': ('Strategy researcher', 'Looks up Survival tactics when a campaign keeps getting stuck.',
                            'Checks prior QA results first. The campaign adviser chooses a tactic and the runner measures it.', False),
    'incident-worker': ('QA incident worker', 'Owns the work queue, evidence follow-ups, and retry scheduling.',
                        'Hands native verification to the owning runner and unresolved decisions to the operator.', False),
    'incident-reviewer': ('Incident reviewer', 'Diagnoses failures and reviews candidate repairs against evidence.',
                          'Can suggest a recovery or another check. It cannot change an approval or verdict.', True),
    'harness-repair': ('Harness repair agent', 'Builds focused regression candidates for confirmed failures.',
                       'Writes only in a disposable worktree. Native gates control promotion and rollback.', False),
    'mac-java': ('Mac Java runner', 'Works through the Java Survival rotation and native follow-ups on the Mac.',
                 'Uses pinned game builds, disposable saves, and memory-based worker capacity.', False),
    'windows-java': ('Windows Java runner', 'Works through Java Survival and native follow-ups on the Windows QA host.',
                     'Uses the registered QA profile and isolated campaign saves.', False),
    'java-pair': ('Java multiplayer runner', 'Drives separate owner and guest clients and verifies both rejoins.',
                  'Uses pinned builds and a disposable dedicated server.', False),
    'switch-runner': ('Switch Bedrock runner', 'Plays local and LAN cases with a controller and HDMI capture.',
                      'Uses approved fixtures and the shared hardware lease.', False),
    'bedrock-canary': ('Bedrock comparison runner', 'Replays pinned server failures and evaluates guard variations.',
                       'Can promote and roll back a reversible harness fix through the native comparison gate.', False),
    'native-replay': ('Native replay runner', 'Replays Java failures and qualifies candidate changes.',
                      'Requires the original native assertion and durable evidence for promotion.', False),
    'switch-comparison': ('Switch comparison runner', 'Compares baseline and candidate on the physical Switch.',
                           'Preserves receipts and uses the normal device lease and rollback rule.', False),
    'windows-feeding': ('Windows feeding runner', 'Qualifies feeding checks on the Windows QA host.',
                        'Uses the registered test profile and approved disposable saves.', False),
    'mac-bedrock': ('Mac Bedrock runner', 'Checks movement, inventory, and save/reopen in the retail client.',
                    'Uses the registered disposable profile and preserves operator holds.', False),
    'bedrock-server': ('Bedrock server runner', 'Exercises scripted Survival and pack interactions on an official server.',
                       'Runs isolated saves and records server evidence.', False),
}

PROFILES = {
    'campaign-vision': ['codex-terra', 'codex-luna'],
    'incident': ['codex-guidance'],
    'research': ['codex', 'carbon'],
    'hourly': ['carbon', 'codex'],
    'guidance': ['codex-guidance', 'carbon', 'codex'],
    'implementation': ['codex-implementation', 'codex', 'carbon'],
}
AGY_PROFILES = {
    'campaign-vision': ['agy-vision', 'codex-terra', 'codex-luna'],
    'incident': ['agy-guidance', 'codex-guidance'],
    'research': ['agy', 'carbon', 'codex'],
    'hourly': ['carbon', 'agy', 'codex'],
    'guidance': ['agy-guidance', 'carbon', 'codex-guidance', 'codex'],
    'implementation': ['agy-implementation', 'agy', 'codex-implementation', 'codex'],
}
GUIDANCE_MODEL, GUIDANCE_EFFORT = 'gpt-6.2-astra', 'high'
IMPLEMENTATION_MODEL, IMPLEMENTATION_EFFORT = 'gpt-6.2-sol', 'low'
CARBON_MODEL = 'gemini-4-carbon-medium'
AGY_VISION_MODEL = 'gemini-4-carbon-low'
AGY_GUIDANCE_MODEL = 'gemini-4-neon-high'
AGY_IMPLEMENTATION_MODEL = 'gemini-4-neon-high'

SCRIPT_HARNESSES = {
    'coordinator': 'Python supervisor', 'incident-worker': 'Python queue worker',
    'mac-java': 'Java client QA harness', 'windows-java': 'Java client QA harness',
    'java-pair': 'Java client and server QA harness', 'switch-runner': 'SwitchNet controller QA harness',
    'bedrock-canary': 'Bedrock server comparison harness', 'native-replay': 'Java native replay harness',
    'switch-comparison': 'SwitchNet comparison harness', 'windows-feeding': 'PowerShell and Java client QA harness',
    'mac-bedrock': 'Blockintosh retail client QA harness', 'bedrock-server': 'Official Bedrock server QA harness',
}

IDEA_FIELDS = ('id', 'title', 'goal', 'capability', 'assertion', 'reference')
GUIDANCE_FIELDS = ('id', 'agent', 'prompt', 'duration_seconds')


def validate(data, fields):
    if not isinstance(data, dict) or set(data) != set(fields):
        raise ControlError('Supply all fields for this request.')
    if not isinstance(data['id'], str) or not REQUEST_ID.fullmatch(data['id']):
        raise ControlError('Use a stable request ID.')


def line(value, limit, label, *, optional=False):
    if not isinstance(value, str) or len(value.strip()) > limit or (not optional and not value.strip()):
        raise ControlError(f'{label} must be text up to {limit} characters.')
    return value.strip()


def submit_idea(home, data, source, now=None):
    validate(data, IDEA_FIELDS)
    proposal = {name: line(data[name], limit, label, optional=name == 'reference')
                for name, limit, label in (
                    ('title', 100, 'Title'), ('goal', 500, 'Player goal'), ('capability', 200, 'Mod capability'),
                    ('assertion', 500, 'Expected result'), ('reference', 350, 'Source link'),
                )}
    try:
        if proposal['reference']:
            url = urlsplit(proposal['reference'])
            if url.scheme != 'https' or not url.hostname or url.username is not None or url.password is not None:
                raise ValueError
    except ValueError:
        raise ControlError('Use an HTTPS reference link.') from None
    key = data['id']
    now = time.time() if now is None else now
    encoded = json.dumps(proposal, sort_keys=True)
    with ledger(home, write=True) as db:
        db.execute('INSERT OR IGNORE INTO qa_ideas VALUES (?,?,?,?)', (key, source, now, encoded))
        row = db.execute('SELECT * FROM qa_ideas WHERE id=?', (key,)).fetchone()
        if (row['source'], row['proposal']) != (source, encoded):
            raise ControlError('This request ID belongs to another scenario proposal.', 409)
        return idea_record(row)


def idea_record(row):
    return {'id': row['id'], 'source': row['source'], 'created': row['created'],
            'state': 'proposed', **json.loads(row['proposal'])}


def steer(home, data, source, now=None):
    validate(data, GUIDANCE_FIELDS)
    agent = line(data['agent'], 64, 'Agent')
    if agent not in ROLES or not ROLES[agent][3]:
        raise ControlError('Choose an agent that accepts tactical guidance.')
    prompt = line(data['prompt'], 700, 'Guidance')
    duration = integer(data['duration_seconds'], 60, 86400, 'Guidance duration in seconds')
    now = time.time() if now is None else now
    with ledger(home, write=True) as db:
        db.execute('INSERT OR IGNORE INTO qa_guidance VALUES (?,?,?,?,?,?,?)',
                   (data['id'], agent, source, now, now + duration, duration, prompt))
        row = db.execute('SELECT * FROM qa_guidance WHERE id=?', (data['id'],)).fetchone()
        if (row['agent'], row['source'], row['duration'], row['prompt']) != (agent, source, duration, prompt):
            raise ControlError('This request ID belongs to different guidance.', 409)
        return dict(row, active=row['expires'] > now)


def operator_context(home, role, now=None):
    now = time.time() if now is None else now
    with ledger(home) as db:
        active = db.execute('SELECT id,prompt FROM qa_guidance WHERE agent=? AND expires>? ORDER BY created DESC,id LIMIT 3',
                            (role, now)).fetchall()
    return [{'id': row['id'], 'guidance': row['prompt']} for row in active]


def scenario_browser(home, catalog):
    with ledger(home) as db:
        proposals = [idea_record(row) for row in db.execute('SELECT * FROM qa_ideas ORDER BY created DESC,id LIMIT 100')]
    from audit import DB
    from world_coverage import coverage
    return {'world_coverage': coverage(DB, catalog.get('world_axes', {})),
            'catalog': catalog['cases'], 'job_scenarios': SCENARIOS, 'proposals': proposals}


def _is_agy_harness(value):
    return isinstance(value, str) and value.strip().lower() in ('agy', 'antigravity', 'antigravity cli', 'antigravity (agy)')


def _agy_override(config, inference=None):
    for source in (config, inference):
        if isinstance(source, dict):
            raw = source.get('harness') or source.get('Harness')
            if isinstance(raw, str) and raw.strip() and raw.strip().lower() != 'default':
                return _is_agy_harness(raw)
    return False


def provider_profile(config, kind, inference=None):
    profiles = config.get('profiles')
    choices = profiles.get(kind) if isinstance(profiles, dict) else None
    if isinstance(choices, list):
        return choices
    if _agy_override(config, inference):
        return AGY_PROFILES[kind]
    return PROFILES[kind]


def provider_settings(config, provider, inference=None):
    inf = inference if isinstance(inference, dict) else {}
    agy_model = config.get('agy_model') or inf.get('agy_model')
    agy_effort = config.get('agy_effort') or inf.get('agy_effort')
    repair_agy = (_is_agy_harness(config.get('implementation_harness'))
                  or (not config.get('implementation_harness') and _agy_override(config, inf)))
    defaults = {
        'codex': ('Codex CLI', None, None),
        'codex-guidance': ('Codex CLI', config.get('guidance_model', GUIDANCE_MODEL), GUIDANCE_EFFORT),
        'codex-implementation': ('Codex CLI', config.get('implementation_model', IMPLEMENTATION_MODEL), IMPLEMENTATION_EFFORT),
        'carbon': ('Antigravity CLI', config.get('carbon_model', CARBON_MODEL), None),
        'agy': ('Antigravity CLI', agy_model or config.get('carbon_model', CARBON_MODEL), agy_effort),
        'agy-vision': ('Antigravity CLI', config.get('agy_vision_model') or agy_model or AGY_VISION_MODEL, agy_effort),
        'agy-guidance': ('Antigravity CLI', config.get('agy_guidance_model') or agy_model or AGY_GUIDANCE_MODEL, agy_effort),
        'agy-implementation': ('Antigravity CLI', config.get('agy_implementation_model') or agy_model or AGY_IMPLEMENTATION_MODEL, agy_effort),
        'repair': (('Antigravity CLI', config.get('agy_implementation_model') or agy_model or AGY_IMPLEMENTATION_MODEL, agy_effort)
                   if repair_agy else ('Codex CLI', config.get('implementation_model', IMPLEMENTATION_MODEL), None)),
    }
    extra = config.get('providers')
    harness, model, effort = ('External provider', None, None)
    if provider == 'repair' or not (isinstance(extra, dict) and provider in extra):
        harness, model, effort = defaults.get(provider, (harness, model, effort))
    return {'harness': harness, 'model': model, 'effort': effort, 'scripted': False}


def agent_runtime(key, config, providers, scout, inference=None):
    if key in SCRIPT_HARNESSES:
        return {'harness': SCRIPT_HARNESSES[key], 'model': None, 'effort': None, 'scripted': True}
    if key == 'harness-repair':
        return provider_settings(config, 'repair', inference)
    kind = 'research' if key == 'scenario-scout' else 'incident'
    preferred = [provider for provider in provider_profile(config, kind, inference) if isinstance(provider, str)]
    observed = scout.get('provider') if key == 'scenario-scout' else max(
        (provider for provider in preferred if providers.get(provider, {}).get('last_profile') == kind),
        key=lambda provider: providers[provider].get('checked_at', 0), default=None)
    selected = observed or next(iter(preferred), None)
    settings = provider_settings(config, selected, inference)
    if selected == 'codex' and settings['harness'] == 'Codex CLI':
        reported = providers.get(selected, {}).get('runtime', {})
        if isinstance(reported, dict):
            for field in ('model', 'effort'):
                if isinstance(reported.get(field), str) and reported[field]:
                    settings[field] = reported[field]
    return settings


def agent_browser(home, include_guidance=False, now=None, incidents=()):
    now = time.time() if now is None else now
    meta = home / 'meta-supervisor'
    app = read_state(meta / 'application-status.json')
    config = read_state(meta / 'config.json')
    inference = read_state(home / 'inference.json')
    providers = read_state(meta / 'providers.json')
    scout = read_state(meta / 'scenario-scout.json')
    strategy = read_state(home / 'strategy-research/status.json')
    try:
        fresh = 0 <= now - datetime.fromisoformat(app.get('observed_at', '').replace('Z', '+00:00')).timestamp() < 15
    except (ValueError, AttributeError):
        fresh = False
    phase_for = {'scenario-scout': 'scenario_scout', 'incident-worker': 'agent',
                 'java-pair': 'java_daycare', 'bedrock-canary': 'bedrock_canary', 'native-replay': 'native_replay',
                 'switch-comparison': 'switch_comparison', 'windows-feeding': 'windows_feeding'}
    agents = []
    for key, (name, job, boundary, steerable) in ROLES.items():
        phase = phase_for.get(key, key)
        agents.append(dict(id=key, name=name, responsibility=job, boundary=boundary, steerable=steerable,
                           runtime=agent_runtime(key, config, providers, scout, inference),
                           active=fresh and phase in (app.get('workers') or {}), last_exit=(app.get('last_exit') or {}).get(phase)))
        if key == 'strategy-researcher':
            strategy_agy = (strategy.get('provider') == 'Antigravity CLI'
                            or (not strategy.get('provider') and _agy_override(config, inference)))
            strategy_harness = 'Antigravity CLI web search' if strategy_agy else 'Codex CLI web search'
            agents[-1]['runtime'] = {'harness': strategy_harness, 'model': strategy.get('model'),
                                     'effort': None, 'scripted': False}
            agents[-1]['research'] = strategy
            agents[-1]['active'] = strategy.get('status') == 'researching' and now - (strategy.get('checked_at') or 0) < 120
    role_for = {'QA worker': 'incident-worker', 'QA incident worker': 'incident-worker', 'Astra': 'incident-reviewer',
                'Sol': 'harness-repair', 'Switch · Bedrock runner': 'switch-runner', 'Mac · Bedrock runner': 'mac-bedrock',
                'Mac · Java runner': 'mac-java', 'Windows · Java runner': 'windows-java',
                'Windows · Bedrock server runner': 'bedrock-server'}
    by_id = {agent['id']: agent for agent in agents}
    outstanding = (item for item in incidents if item.get('group') in ('queued', 'active'))
    for item in sorted(outstanding, key=lambda row: (row['group'] != 'active', row.get('next_check_at') or 0)):
        for actor in (item.get('next_actor') or '').split(' and '):
            if who := role_for.get(actor):
                agent = by_id[who]
                counts = agent.setdefault('queue', {'active': 0, 'queued': 0})
                counts[item['group']] += 1
                agent.setdefault('next_case', {key: item.get(key) for key in ('scenario', 'label', 'next_check_at')})
    result = {'agents': agents, 'scout': scout}
    if include_guidance:
        with ledger(home) as db:
            result['guidance'] = [dict(row, active=row['expires'] > now) for row in db.execute(
                'SELECT * FROM qa_guidance ORDER BY created DESC,id LIMIT 30')]
    return result
