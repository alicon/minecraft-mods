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
from qa_team import (CARBON_MODEL, GUIDANCE_EFFORT, GUIDANCE_MODEL, IMPLEMENTATION_EFFORT,
                     IMPLEMENTATION_MODEL, PROFILES, provider_profile)
COOLDOWN = 900
CAMPAIGN_TIMEOUT_RETRY = 45
CODEX_APP = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'


def commands(config, sandbox):
    agy = config.get('agy_path') or shutil.which('agy') or str(Path.home() / '.local/bin/agy')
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

    available = {
        'carbon': ([agy, '--model', config.get('carbon_model', CARBON_MODEL), '--sandbox',
                   '--mode', 'plan', '--output-format', 'text', '--print'], None, True),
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


def run_provider(argv, output, takes_argument, prompt, workdir, timeout, *, on_event=None, on_runtime=None):
    # agy print mode expects a prompt argument. Codex reads its prompt on stdin.
    if takes_argument:
        argv = [*argv, prompt]
        prompt = None
    try:
        with subprocess.Popen(argv, cwd=workdir, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True, encoding='utf-8', errors='replace',
                              start_new_session=True) as process:
            try:
                if on_event:
                    stdout, stderr = communicate_events(process, prompt, timeout, on_event)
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
        return (output.read_text() if output else stdout).strip(), None
    except OSError:
        return None, 'unavailable'


def retry_delay(profile, failure):
    # A timed-out game advisory request can be retried at the next native job.
    return CAMPAIGN_TIMEOUT_RETRY if profile == 'campaign-vision' and failure == 'timeout' else COOLDOWN


def advise(home, kind, prompt, headings=(), *, timeout=125, total_timeout=None, images=(), on_event=None):
    deadline = None if total_timeout is None else time.monotonic() + total_timeout
    home.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=home) as temporary:
        state_path = home / 'providers.json'
        config = read_json(home / 'config.json')
        available = commands(config, Path(temporary))
        for name in provider_profile(config, kind):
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
                attempt_timeout = timeout if deadline is None else min(timeout, deadline - time.monotonic())
                if attempt_timeout <= 0:
                    break
                argv, output, takes_argument = available[name]
                runtime = {}
                if images and name in {'codex-guidance', 'codex-terra', 'codex-luna'} and argv[-1] == '-':
                    argv = [*argv[:-1], *(part for path in images for part in ('--image', str(path))), '-']
                if on_event and name in {'codex-guidance', 'codex-terra', 'codex-luna'} and argv[1:2] == ['exec']:
                    argv = [*argv[:2], '--json', *argv[2:]]
                    answer, error = run_provider(argv, output, takes_argument, prompt, temporary, attempt_timeout,
                                                 on_event=on_event)
                elif name == 'codex' and output is not None:
                    answer, error = run_provider(argv, output, takes_argument, prompt, temporary, attempt_timeout,
                                                 on_runtime=runtime.update)
                else:
                    answer, error = run_provider(argv, output, takes_argument, prompt, temporary, attempt_timeout)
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
    parser.add_argument('--total-timeout', type=float)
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
                                  timeout=args.timeout, total_timeout=args.total_timeout,
                                  images=args.image, on_event=record_usage if args.json else None)
    except RuntimeError as error:
        parser.exit(1, str(error) + '\n')
    if args.json:
        print(json.dumps({'provider': provider, 'answer': answer, 'usage': usage}))
    else:
        print(f'Provider: {provider}', file=sys.stderr)
        print(answer)


if __name__ == '__main__':
    main()
