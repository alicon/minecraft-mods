#!/usr/bin/env python3
"""Bounded provider fallback for advisory work, independent of test dispatch."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

from supervisor import QA_HOME, read_json, write_json
from qa_team import (AGY_GUIDANCE_MODEL, AGY_IMPLEMENTATION_MODEL, AGY_VISION_MODEL,
                     CARBON_MODEL, GUIDANCE_EFFORT, GUIDANCE_MODEL, IMPLEMENTATION_EFFORT,
                     IMPLEMENTATION_MODEL, PROFILES, provider_profile)
import agy_harness
import live_telemetry
COOLDOWN = 900
CAMPAIGN_TIMEOUT_RETRY = 45
CODEX_APP = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
AGY_PROVIDERS = frozenset({'carbon', 'agy', 'agy-vision', 'agy-guidance', 'agy-implementation'})


def commands(config, sandbox, *, qa_home=None):
    agy = agy_harness.agy_binary(config=config)
    codex = config.get('codex_path') or shutil.which('codex') or CODEX_APP

    def codex_command(name, model=None, effort=None):
        output = sandbox / f'{name}-answer.txt'
        argv = [codex, 'exec', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check',
                '-s', 'read-only', '-C', str(sandbox), '-o', str(output)]
        if model:
            argv.extend(['-m', model])
        if effort:
            argv.extend(['-c', f'model_reasoning_effort={effort!r}'])
        return ([*argv, '-'], output, False)

    def agy_command(role, model_key=None, default_model=None):
        model, effort = agy_harness.agy_model_and_effort(
            qa_home,
            role=role,
            config=config,
            model_key=model_key,
        )
        if default_model and not (isinstance(config, dict) and ((model_key and config.get(model_key)) or config.get('agy_model'))):
            shared = agy_harness.read_inference_config(qa_home)
            if not (shared.get('agy_model') or shared.get('Agy Model') or shared.get('Antigravity Model') or shared.get('model')):
                model, effort = agy_harness.normalize_model_and_effort(default_model, effort)
        argv = agy_harness.build_agy_command(agy, model=model, effort=effort, access='read-only', output_format='json')
        return (argv, None, False)

    available = {
        'carbon': agy_command('hourly', model_key='carbon_model', default_model=config.get('carbon_model', CARBON_MODEL)),
        'agy': agy_command('research', default_model=config.get('carbon_model', CARBON_MODEL)),
        'agy-vision': agy_command('vision', model_key='agy_vision_model', default_model=AGY_VISION_MODEL),
        'agy-guidance': agy_command('guidance', model_key='agy_guidance_model', default_model=AGY_GUIDANCE_MODEL),
        'agy-implementation': agy_command('implementation', model_key='agy_implementation_model', default_model=AGY_IMPLEMENTATION_MODEL),
        'codex': codex_command('codex'),
        'codex-terra': codex_command('codex-terra', 'gpt-6.1-terra', 'low'),
        'codex-luna': codex_command('codex-luna', 'gpt-6-luna', 'low'),
        'codex-guidance': codex_command('codex-guidance', config.get('guidance_model', GUIDANCE_MODEL), GUIDANCE_EFFORT),
        'codex-implementation': codex_command('codex-implementation', config.get('implementation_model', IMPLEMENTATION_MODEL), IMPLEMENTATION_EFFORT),
    }
    extra = config.get('providers')
    if isinstance(extra, dict):
        for name, provider in extra.items():
            if not isinstance(provider, dict) or not name.replace('-', '').isalnum():
                continue
            argv = provider.get('argv')
            if isinstance(argv, list) and argv and all(isinstance(arg, str) for arg in argv):
                available[name] = (argv, None, provider.get('prompt_argument') is True)
    return available


def communicate_events(process, prompt, timeout, on_event):
    deadline = time.monotonic() + timeout
    offset = 0
    while True:
        try:
            stdout, stderr = process.communicate(prompt, timeout=max(0, min(.5, deadline - time.monotonic())))
        except subprocess.TimeoutExpired as error:
            if time.monotonic() >= deadline:
                raise
            prompt = None
            data = error.output or b''
            end = data.rfind(b'\n') + 1
            finished = False
        else:
            data = stdout.encode()
            end = len(data)
            finished = True
        for line in data[offset:end].splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict):
                on_event(event)
        offset = max(offset, end)
        if finished:
            return stdout, stderr


def codex_runtime(stderr):
    parts = stderr.split('\n--------\n', 2)
    if len(parts) != 3 or not re.search(r'^OpenAI Codex v[\w.\-+]+$', parts[0], re.MULTILINE):
        return {}
    settings = {}
    for label, key in (('model', 'model'), ('reasoning effort', 'effort')):
        pattern = rf'^{label}: ([A-Za-z0-9][A-Za-z0-9_.:/-]{{0,79}})$'
        if match := re.search(pattern, parts[1], re.MULTILINE):
            settings[key] = match[1]
    return settings


def _agy_output_format(argv):
    try:
        idx = argv.index('--output-format')
    except ValueError:
        return None
    if idx + 1 < len(argv) and argv[idx + 1] in ('json', 'stream-json'):
        return argv[idx + 1]
    return None


def _argv_model_effort(argv, name, is_agy):
    model = None
    effort = None
    for flag in ('--model', '-m'):
        if flag in argv:
            idx = argv.index(flag)
            if idx + 1 < len(argv):
                model = argv[idx + 1]
                break
    if '--effort' in argv:
        idx = argv.index('--effort')
        if idx + 1 < len(argv):
            effort = argv[idx + 1]
    elif '-c' in argv:
        for i, arg in enumerate(argv):
            if arg == '-c' and i + 1 < len(argv) and argv[i + 1].startswith('model_reasoning_effort='):
                effort = argv[i + 1].split('=', 1)[1].strip("'\"")
                break
    harness = 'agy' if is_agy else ('codex' if name.startswith('codex') else name)
    return harness, model, effort


def run_provider(argv, output, takes_argument, prompt, workdir, timeout, *, on_event=None, on_runtime=None):
    # Legacy print-argument providers pass the prompt on argv; Codex and agy (--input-format text) read stdin.
    if takes_argument:
        argv = [*argv, prompt]
        prompt = None
    agy_format = _agy_output_format(argv) if output is None else None
    event_sink = on_event
    if on_event and agy_format == 'stream-json':
        def event_sink(raw_event):
            for mapped in agy_harness.translate_stream_event(raw_event):
                on_event(mapped)
    try:
        with subprocess.Popen(argv, cwd=workdir, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True, encoding='utf-8', errors='replace',
                              start_new_session=True) as process:
            live_telemetry.note_child_pid(process.pid)
            try:
                if event_sink and agy_format != 'json':
                    stdout, stderr = communicate_events(process, prompt, timeout, event_sink)
                else:
                    stdout, stderr = process.communicate(prompt, timeout=timeout)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.communicate()
                return None, 'timeout'
            if process.returncode:
                capacity = any(message in (stdout + stderr).lower()
                               for message in ('quota', 'rate limit', 'resource_exhausted', 'overloaded'))
                return None, 'capacity' if capacity else 'unavailable'
            if on_runtime:
                on_runtime(codex_runtime(stderr))
        if agy_format:
            answer, _, _, error = agy_harness.parse_agy_output(
                stdout,
                output_format=agy_format,
                structured='--json-schema' in argv,
                on_event=on_event if agy_format == 'json' else None,
            )
            return answer, error
        return (output.read_text() if output else stdout).strip(), None
    except OSError:
        return None, 'unavailable'


def retry_delay(profile, failure):
    # A timed-out game advisory request can be retried at the next native job.
    return CAMPAIGN_TIMEOUT_RETRY if profile == 'campaign-vision' and failure == 'timeout' else COOLDOWN


def advise(home, kind, prompt, headings=(), *, timeout=125, images=(), on_event=None):
    home.mkdir(parents=True, exist_ok=True)
    qa_home = home.parent
    inference = agy_harness.read_inference_config(qa_home)
    if env_harness := agy_harness.normalize_harness(os.environ.get('MUSHROOM_INFERENCE_HARNESS')):
        inference = {**inference, 'harness': env_harness}
    with tempfile.TemporaryDirectory(dir=home) as temporary:
        state_path = home / 'providers.json'
        config = read_json(home / 'config.json')
        available = commands(config, Path(temporary), qa_home=qa_home)
        for name in provider_profile(config, kind, inference=inference):
            if not isinstance(name, str) or name not in available:
                continue
            with (home / f'{name}.lock').open('a') as lease:
                try:
                    fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    continue
                previous = read_json(state_path).get(name, {})
                retry_at = previous.get('retry_at', 0)
                if 'checked_at' in previous:
                    retry_at = min(retry_at, previous['checked_at'] + retry_delay(kind, previous.get('status')))
                if time.time() < retry_at:
                    continue
                argv, output, takes_argument = available[name]
                argv = list(argv)
                effective_prompt = prompt
                runtime = {}
                is_agy = name in AGY_PROVIDERS and output is None
                if images and name in {'codex-guidance', 'codex-terra', 'codex-luna'} and argv[-1] == '-':
                    argv = [*argv[:-1], *(part for path in images for part in ('--image', str(path))), '-']
                elif images and is_agy:
                    effective_prompt, image_dirs = agy_harness.augment_prompt_with_images(prompt, images)
                    for folder in image_dirs:
                        argv.extend(['--add-dir', folder])
                call_harness, call_model, call_effort = _argv_model_effort(argv, name, is_agy)
                with live_telemetry.active_call(
                    qa_home,
                    subsystem='providers',
                    role=kind,
                    harness=call_harness,
                    model=call_model or name,
                    effort=call_effort,
                    stage='advising',
                    timeout_s=timeout,
                ):
                    if on_event and name in {'codex-guidance', 'codex-terra', 'codex-luna'} and argv[1:2] == ['exec']:
                        argv = [*argv[:2], '--json', *argv[2:]]
                        answer, error = run_provider(argv, output, takes_argument, effective_prompt, temporary, timeout,
                                                     on_event=on_event)
                    elif on_event and is_agy:
                        if '--output-format' in argv:
                            idx = argv.index('--output-format')
                            if idx + 1 < len(argv):
                                argv[idx + 1] = 'stream-json'
                        answer, error = run_provider(argv, output, takes_argument, effective_prompt, temporary, timeout,
                                                     on_event=on_event)
                    elif name == 'codex' and output is not None:
                        answer, error = run_provider(argv, output, takes_argument, effective_prompt, temporary, timeout,
                                                     on_runtime=runtime.update)
                    else:
                        answer, error = run_provider(argv, output, takes_argument, effective_prompt, temporary, timeout)
                if not error and (not answer or not all(heading in answer.splitlines() for heading in headings)):
                    error = 'invalid_response'
                now = int(time.time())
                with (home / 'providers.lock').open('a') as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX)
                    state = read_json(state_path)
                    state[name] = ({'status': error, 'checked_at': now, 'retry_at': now + retry_delay(kind, error)} if error else
                                   {'status': 'available', 'checked_at': now, 'last_profile': kind})
                    if not error and runtime:
                        state[name]['runtime'] = runtime
                    write_json(state_path, state)
                if not error:
                    return name, answer
    raise RuntimeError('No configured model is ready. The deterministic QA lanes continue independently.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kind', choices=PROFILES)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('--heading', action='append', default=[])
    parser.add_argument('--image', type=Path, action='append', default=[])
    parser.add_argument('--timeout', type=int, default=125)
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args()
    usage = {}

    def record_usage(event):
        if event.get('type') == 'turn.completed':
            for key, value in (event.get('usage') or {}).items():
                if key in {'input_tokens', 'cached_input_tokens', 'output_tokens'} and type(value) is int:
                    usage[key] = usage.get(key, 0) + value

    try:
        provider, answer = advise(args.qa_home / 'meta-supervisor', args.kind, sys.stdin.read(), args.heading,
                                  timeout=args.timeout, images=args.image, on_event=record_usage if args.json else None)
    except RuntimeError as error:
        parser.exit(1, str(error) + '\n')
    if args.json:
        print(json.dumps({'provider': provider, 'answer': answer, 'usage': usage}))
    else:
        print(f'Provider: {provider}', file=sys.stderr)
        print(answer)


if __name__ == '__main__':
    main()
