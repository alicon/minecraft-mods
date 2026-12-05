"""Submit the merged Dojo through the existing Mac and Linux benchmark leases."""

from argparse import Namespace
from contextlib import nullcontext
import json
from pathlib import Path
import re
import secrets
import subprocess

from dojo_job_state import STATE_FILE
from file_violations import filing_lock
from fixtures import read_json, write_json
from gate_runtime import prepare_linux_revisions
from world_variety import seed_case


def add_arguments(parser):
    parser.add_argument('--revision', required=True)
    parser.add_argument('--host', choices=('mac', 'linux'), required=True)
    parser.add_argument('--drill', choices=('walk', 'log', 'survive'), required=True)
    parser.add_argument('--mode', choices=('fixed', 'anneal', 'confirm'), default='fixed')
    parser.add_argument('--tries', type=int, default=24)
    parser.add_argument('--batch', type=int, default=4)
    parser.add_argument('--seed', type=int)
    parser.add_argument('--state', type=Path, help='local tuning JSON for anneal and confirm')
    parser.add_argument('--slot-wait', type=int, default=1800, metavar='SECONDS')
    parser.add_argument('--watch', action='store_true', help='share the Linux run in Multiverse')


def run_dojo(args, qa_home, run, production_pin, repo):
    if not re.fullmatch(r'[a-fA-F0-9]{7,40}', args.revision):
        raise ValueError('A Dojo run requires an exact source SHA')
    revision = subprocess.check_output(['git', 'rev-parse', '--verify', f'{args.revision}^{{commit}}'],
                                       cwd=repo, text=True).strip()
    subprocess.run(['git', 'cat-file', '-e', f'{revision}:tools/playtest-harness/src/dojo.mjs'],
                   cwd=repo, check=True, capture_output=True)
    if not (1 <= args.tries <= 500 and 2 <= args.batch <= 50):
        raise ValueError('Choose 1–500 Dojo tries and 2–50 pairs per annealing round')
    if args.mode != 'fixed' and args.state is None:
        raise ValueError('Anneal and confirm need a local --state file')
    if (args.mode == 'anneal' and args.tries < 2 * args.batch) or (args.mode == 'confirm' and args.tries < 2):
        raise ValueError('The Dojo needs enough tries to complete one paired round')
    if args.seed is not None and not -(2**63) <= args.seed < 2**63:
        raise ValueError('A Dojo world seed must fit in a signed 64-bit integer')
    if args.watch and args.host != 'linux':
        raise ValueError('--watch selects public remote screenshots on Linux')

    state = args.state.resolve() if args.state is not None else None
    lock = filing_lock(state.with_name(state.name + '.lock')) if state else nullcontext()
    with lock:
        saved = read_json(state) if state and state.is_file() else None
        if saved is not None and (not isinstance(saved, dict) or saved.get('drill') != args.drill):
            raise ValueError('Saved Dojo tuning state belongs to another drill')
        if args.mode == 'confirm' and saved is None:
            raise ValueError('Confirm requires a saved Dojo state')
        if args.host == 'linux':
            prepare_linux_revisions(qa_home, production_pin(qa_home, 'linux'), [revision])
        seed = args.seed if args.seed is not None else secrets.randbelow(2**31)
        env = {'MUSHROOM_DOJO_POOLED': '1', 'MUSHROOM_DOJO_DRILL': args.drill, 'MUSHROOM_DOJO_SEED': str(seed),
               'MUSHROOM_DOJO_MODE': args.mode, 'MUSHROOM_DOJO_TRIES': str(args.tries),
               'MUSHROOM_DOJO_BATCH': str(args.batch)}
        if saved is not None:
            env['MUSHROOM_DOJO_SAVED_STATE'] = json.dumps(saved, separators=(',', ':'))
        name = f'dojo-{args.drill}'
        marker = f'Dojo {args.drill} finished '
        definition = {'id': name, 'stage': 'dojo', 'start': {'kind': 'fresh', 'origin': 'assisted'},
                      'max_ticks': args.tries * 1500 + 400, 'environment': env,
                      'pass': {'status': 'finished', 'native_markers': [marker],
                               'log_markers': ['Benchmark native | ' + marker]}}
        options = Namespace(revision=revision, segments=[name], k=1, tick_rate=20, host=args.host,
                            baseline=False, gate_preview=True, baritone_jar=None, slot_wait=args.slot_wait,
                            chat_debug=True, hud_debug=True, watch=args.watch, resume=[], reattach=[], reattach_mac=[],
                            world_roster={name: [seed_case(seed)]})
        result = run(options, qa_home, {name: definition})
        trial, = result['segments'][name]['runs']
        if trial['outcome'] != 'pass':
            raise RuntimeError(f"The native Dojo session did not pass. Evidence is in {trial['report']}")
        if state and args.mode != 'fixed':
            updated = read_json(Path(trial['report']).parent / STATE_FILE)
            if not isinstance(updated, dict) or updated.get('drill') != args.drill:
                raise ValueError('The native Dojo receipt returned a different drill state')
            write_json(state, updated)
        return result
