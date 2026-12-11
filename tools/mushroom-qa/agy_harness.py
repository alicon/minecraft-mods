"""Shared Antigravity CLI (agy) runner and inference harness configuration."""

import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request

try:
    import live_telemetry
except ImportError:
    live_telemetry = None

EFFORT_SUFFIX = re.compile(r'-(?:low|medium|high|xhigh|max)$')
ORCHESTRATOR_PREFIX = 'gemini-pro-orchestrator'
CAPACITY_MARKERS = ('quota', 'rate limit', 'resource_exhausted', 'overloaded', '429')
URL_RE = re.compile(r'https://[^\s"\'<>()\\]+')
GROUNDING_REDIRECT = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/'

ROLE_DEFAULTS = {
    'fast': ('gemini-4-carbon-low', None),
    'vision': ('gemini-4-carbon-low', None),
    'look': ('gemini-4-carbon-low', None),
    'drive': ('gemini-4-carbon-low', None),
    'campaign-vision': ('gemini-4-carbon-low', None),
    'default': ('gemini-4-carbon-medium', None),
    'hourly': ('gemini-4-carbon-medium', None),
    'research': ('gemini-4-carbon-medium', None),
    'guidance': ('gemini-4-neon-high', None),
    'incident': ('gemini-4-neon-high', None),
    'deep': ('gemini-4-neon-high', None),
    'sleep': ('gemini-4-neon-high', None),
    'review': ('gemini-4-neon-high', None),
    'implementation': ('gemini-4-neon-high', None),
    'worker': ('gemini-4-neon-high', None),
}

AGY_SUPPORTED_EFFORTS = frozenset({'none', 'low', 'medium', 'high', 'xhigh', 'max'})


def default_qa_home():
    if override := os.environ.get('MUSHROOM_QA_HOME'):
        return Path(override).expanduser()
    if sys.platform == 'linux':
        return Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'MushroomQA'
    return Path.home() / 'Library/Application Support/MushroomQA'


def normalize_harness(value):
    if not isinstance(value, str):
        return None
    cleaned = value.strip().lower()
    if cleaned in ('', 'default', 'auto'):
        return None
    if cleaned in ('agy', 'antigravity', 'antigravity cli', 'antigravity (agy)'):
        return 'agy'
    if cleaned in ('codex', 'codex cli'):
        return 'codex'
    if cleaned in ('claude', 'claude code'):
        return 'claude'
    return cleaned


def read_inference_config(qa_home=None):
    root = Path(qa_home) if qa_home is not None else default_qa_home()
    path = root / 'inference.json'
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def agy_binary(config=None, env_var=None):
    if env_var and (env_path := os.environ.get(env_var)):
        return env_path
    if env_path := os.environ.get('MUSHROOM_AGY_PATH'):
        return env_path
    if isinstance(config, dict):
        for key in ('agy_path', 'agy'):
            if isinstance(config.get(key), str) and config[key].strip():
                return config[key].strip()
    return shutil.which('agy') or str(Path.home() / '.local/bin/agy')


def agy_available(config=None, env_var=None):
    binary = agy_binary(config=config, env_var=env_var)
    return bool(binary and os.access(binary, os.X_OK))


def selected_harness(qa_home=None, *, env_var=None, config=None, config_key='harness', default='codex'):
    if env_var:
        chosen = normalize_harness(os.environ.get(env_var))
        if chosen:
            return chosen
    global_env = normalize_harness(os.environ.get('MUSHROOM_INFERENCE_HARNESS'))
    if global_env:
        return global_env
    if isinstance(config, dict):
        chosen = normalize_harness(config.get(config_key))
        if chosen:
            return chosen
    shared = read_inference_config(qa_home)
    chosen = normalize_harness(shared.get('harness') or shared.get('Harness'))
    if chosen:
        return chosen
    return default


def normalize_model_and_effort(model, effort):
    model = model.strip() if isinstance(model, str) else None
    if model in ('', 'Default', 'default'):
        model = None
    effort = effort.strip().lower() if isinstance(effort, str) else None
    if effort in ('', 'default'):
        effort = None
    if effort not in AGY_SUPPORTED_EFFORTS:
        effort = None
    if model and model.startswith(ORCHESTRATOR_PREFIX):
        return model, None
    if model and effort and EFFORT_SUFFIX.search(model):
        model = EFFORT_SUFFIX.sub('', model)
    return model, effort


def agy_model_and_effort(qa_home=None, *, role='default', config=None, model_key=None, effort_key=None,
                         model_env=None, effort_env=None):
    shared = read_inference_config(qa_home)
    default_model, default_effort = ROLE_DEFAULTS.get(role, ROLE_DEFAULTS['default'])

    model = None
    if model_env and os.environ.get(model_env):
        model = os.environ[model_env]
    elif isinstance(config, dict) and model_key and config.get(model_key):
        model = config[model_key]
    elif isinstance(config, dict) and config.get('agy_model'):
        model = config['agy_model']
    elif shared.get('agy_model') or shared.get('Agy Model') or shared.get('Antigravity Model') or shared.get('model'):
        model = (shared.get('agy_model') or shared.get('Agy Model')
                 or shared.get('Antigravity Model') or shared.get('model'))
    if not model or str(model).strip().lower() == 'default':
        model = default_model

    effort = None
    if effort_env and os.environ.get(effort_env):
        effort = os.environ[effort_env]
    elif isinstance(config, dict) and effort_key and config.get(effort_key):
        effort = config[effort_key]
    elif isinstance(config, dict) and config.get('agy_effort'):
        effort = config['agy_effort']
    elif shared.get('agy_effort') or shared.get('Agy Effort') or shared.get('Antigravity Effort') or shared.get('effort'):
        effort = (shared.get('agy_effort') or shared.get('Agy Effort')
                  or shared.get('Antigravity Effort') or shared.get('effort'))
    if not effort or str(effort).strip().lower() == 'default':
        effort = default_effort

    return normalize_model_and_effort(model, effort)


def settings_payload(access='read-only', allow_web=False):
    if access == 'full-access':
        return None
    if access == 'workspace-write':
        deny = ['mcp(*)']
        if not allow_web:
            deny.extend(['read_url(*)', 'execute_url(*)', 'download_url(*)'])
        return json.dumps({
            'toolPermission': 'request-review',
            'permissions': {'deny': deny},
        }, separators=(',', ':'))
    # Default: read-only
    deny = ['command(*)', 'write_file(*)', 'mcp(*)']
    if not allow_web:
        deny.extend(['read_url(*)', 'execute_url(*)', 'download_url(*)'])
    return json.dumps({
        'toolPermission': 'request-review',
        'permissions': {'deny': deny},
    }, separators=(',', ':'))


def augment_prompt_with_images(prompt, images):
    paths = [Path(image).resolve() for image in images if image]
    if not paths:
        return prompt, []
    dirs = list(dict.fromkeys(str(path.parent) for path in paths))
    listing = '\n'.join(f'- {path}' for path in paths)
    note = (
        '\n\nAttached image files (inspect them with read_file/view_file before answering):\n'
        + listing
    )
    return prompt + note, dirs


def build_agy_command(binary, *, model=None, effort=None, access='read-only', output_format='json',
                      json_schema=None, add_dirs=(), allow_web=False):
    model, effort = normalize_model_and_effort(model, effort)
    argv = [str(binary), '--disable-slash-commands', '--input-format', 'text',
            '--output-format', output_format]
    if model:
        argv.extend(['--model', model])
    if effort:
        argv.extend(['--effort', effort])
    if access == 'full-access':
        argv.append('--dangerously-skip-permissions')
    elif access == 'workspace-write':
        argv.extend(['--sandbox', '--mode', 'accept-edits'])
    else:
        argv.append('--sandbox')
    settings = settings_payload(access=access, allow_web=allow_web)
    if settings:
        argv.extend(['--settings', settings])
    if json_schema:
        argv.extend(['--json-schema', str(json_schema)])
    seen = set()
    for folder in add_dirs:
        if not folder:
            continue
        text = str(folder)
        if text not in seen:
            seen.add(text)
            argv.extend(['--add-dir', text])
    return argv


def map_usage(raw_usage):
    if not isinstance(raw_usage, dict):
        return {}
    mapped = {}
    if isinstance(raw_usage.get('input_tokens'), int):
        mapped['input_tokens'] = raw_usage['input_tokens']
    if isinstance(raw_usage.get('cache_read_tokens'), int):
        mapped['cached_input_tokens'] = raw_usage['cache_read_tokens']
    if isinstance(raw_usage.get('output_tokens'), int):
        mapped['output_tokens'] = raw_usage['output_tokens']
    return mapped


def translate_stream_event(event):
    """Map an agy stream-json event into Codex-compatible activity/usage events."""
    if not isinstance(event, dict):
        return []
    kind = event.get('event')
    if kind == 'init':
        return [{'type': 'turn.started'}]
    if kind == 'step_update':
        step = event.get('step_update') or {}
        if step.get('step_type') == 'tool':
            name = step.get('tool_name') or (step.get('tool_info') or {}).get('name') or ''
            state = step.get('state')
            info = step.get('tool_info') or {}
            phase = 'item.started' if state == 'ACTIVE' else 'item.completed' if state == 'DONE' else None
            if not phase:
                return []
            if name in ('run_command', 'command_status', 'send_command_input'):
                exit_code = 1 if info.get('error') else 0
                return [{'type': phase, 'item': {'type': 'command_execution', 'exit_code': exit_code}}]
            if name in ('write_to_file', 'write_file', 'replace_file_content', 'multi_replace_file_content',
                        'edit_file', 'notebook_edit'):
                return [{'type': phase, 'item': {'type': 'file_change'}}]
            if name == 'search_web' and phase == 'item.completed':
                query = (info.get('parameters') or {}).get('query')
                return [{'type': 'item.completed', 'item': {
                    'type': 'web_search',
                    'action': {'queries': [query] if isinstance(query, str) and query else []},
                    'results': [],
                }}]
        return []
    if kind == 'result':
        result = event.get('result') or {}
        return [{'type': 'turn.completed', 'usage': map_usage(result.get('usage'))}]
    return []


def extract_envelope(envelope, *, structured=False):
    if not isinstance(envelope, dict):
        return None, {}, '', 'invalid_response'
    cid = envelope.get('conversation_id') or ''
    usage = map_usage(envelope.get('usage'))
    status = envelope.get('status')
    if status and status != 'SUCCESS':
        err_text = str(envelope.get('error') or '').lower()
        capacity = any(marker in err_text for marker in CAPACITY_MARKERS)
        return None, usage, cid, 'capacity' if capacity else 'unavailable'
    if structured and envelope.get('structured_output') is not None:
        return json.dumps(envelope['structured_output']), usage, cid, None
    response = envelope.get('response')
    if not isinstance(response, str):
        return None, usage, cid, 'invalid_response'
    return response.strip(), usage, cid, None


def parse_agy_output(stdout, *, output_format='json', structured=False, on_event=None):
    text = (stdout or '').strip()
    if output_format == 'text':
        return text, {}, '', (None if text else 'invalid_response')
    if output_format == 'json':
        for line in reversed(text.splitlines()):
            line = line.strip()
            if not line.startswith('{'):
                continue
            try:
                envelope = json.loads(line)
            except ValueError:
                continue
            if isinstance(envelope, dict) and ('status' in envelope or 'response' in envelope):
                if on_event:
                    for mapped in ({'type': 'turn.started'},
                                   {'type': 'turn.completed', 'usage': map_usage(envelope.get('usage'))}):
                        on_event(mapped)
                return extract_envelope(envelope, structured=structured)
        return None, {}, '', 'invalid_response'
    # stream-json
    last_result = None
    cid = ''
    for line in text.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get('conversation_id') and not cid:
            cid = event['conversation_id']
        if event.get('event') == 'result' and isinstance(event.get('result'), dict):
            last_result = event['result']
    if last_result is None:
        return None, {}, cid, 'invalid_response'
    answer, usage, result_cid, error = extract_envelope(last_result, structured=structured)
    return answer, usage, result_cid or cid, error


def _communicate_stream(process, prompt, timeout, on_event):
    deadline = time.monotonic() + timeout
    offset = 0
    while True:
        try:
            stdout, stderr = process.communicate(prompt, timeout=max(0.0, min(0.5, deadline - time.monotonic())))
        except subprocess.TimeoutExpired as error:
            if time.monotonic() >= deadline:
                raise
            prompt = None
            data = error.output or b''
            if isinstance(data, str):
                data = data.encode('utf-8', errors='replace')
            end = data.rfind(b'\n') + 1
            finished = False
        else:
            data = stdout.encode('utf-8', errors='replace')
            end = len(data)
            finished = True
        for line in data[offset:end].splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict) and on_event:
                for mapped in translate_stream_event(event):
                    on_event(mapped)
        offset = max(offset, end)
        if finished:
            return stdout, stderr


def run_agy(prompt, workdir, timeout, *, binary=None, model=None, effort=None, access='read-only',
            output_format='json', json_schema=None, images=(), add_dirs=(), allow_web=False,
            on_event=None, env=None, pass_fds=()):
    prompt, image_dirs = augment_prompt_with_images(prompt, images)
    if on_event and output_format == 'json':
        output_format = 'stream-json'
    argv = build_agy_command(
        binary or agy_binary(),
        model=model,
        effort=effort,
        access=access,
        output_format=output_format,
        json_schema=json_schema,
        add_dirs=[*add_dirs, *image_dirs],
        allow_web=allow_web,
    )
    try:
        with subprocess.Popen(
            argv,
            cwd=str(workdir),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding='utf-8',
            errors='replace',
            start_new_session=True,
            env=env,
            pass_fds=pass_fds,
        ) as process:
            if live_telemetry is not None:
                live_telemetry.note_child_pid(process.pid)
            try:
                if on_event and output_format == 'stream-json':
                    stdout, stderr = _communicate_stream(process, prompt, timeout, on_event)
                else:
                    stdout, stderr = process.communicate(prompt, timeout=timeout)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.communicate()
                return None, {}, '', 'timeout'
            if process.returncode:
                combined = ((stdout or '') + '\n' + (stderr or '')).lower()
                capacity = any(marker in combined for marker in CAPACITY_MARKERS)
                return None, {}, '', ('capacity' if capacity else 'unavailable')
    except OSError:
        return None, {}, '', 'unavailable'
    return parse_agy_output(
        stdout,
        output_format=output_format,
        structured=bool(json_schema),
        on_event=None if output_format == 'stream-json' else on_event,
    )


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def resolve_grounding_url(url, timeout=8):
    if not isinstance(url, str) or not url.startswith(GROUNDING_REDIRECT):
        return url
    opener = urllib.request.build_opener(_NoRedirect())
    req = urllib.request.Request(url, method='HEAD', headers={'User-Agent': 'MushroomQA/1.0'})
    try:
        with opener.open(req, timeout=timeout) as response:
            return response.headers.get('Location') or response.geturl() or url
    except urllib.error.HTTPError as error:
        location = error.headers.get('Location') if error.headers else None
        return location or url
    except OSError:
        return url


def extract_transcript_urls(conversation_id, *, brain_root=None, resolve=True):
    if not conversation_id or not re.fullmatch(r'[A-Za-z0-9_-]{8,128}', str(conversation_id)):
        return set()
    root = Path(brain_root) if brain_root is not None else Path.home() / '.gemini/antigravity-cli/brain'
    transcript = root / str(conversation_id) / '.system_generated/logs/transcript.jsonl'
    if not transcript.is_file():
        return set()
    urls = set()
    try:
        content = transcript.read_text(encoding='utf-8', errors='replace')
    except OSError:
        return set()
    for match in URL_RE.findall(content):
        cleaned = match.rstrip('.,;:)]}')
        urls.add(cleaned)
        if resolve and cleaned.startswith(GROUNDING_REDIRECT):
            resolved = resolve_grounding_url(cleaned)
            if resolved:
                urls.add(resolved)
    return urls
