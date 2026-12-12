"""Pin installed retail Bedrock sources before attributing native reports to Git."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile

MANIFEST = 'bench-source.json'
REVISION = re.compile(r'[0-9a-f]{40}')
HELPER = 'tools/mushroom-qa/bedrock_source.py'
SWITCH_BENCH_HELPERS = {
    'bedrock_rungs.py', 'fixtures.py', 'idle_score.py', 'information_value.py',
    'ladders-switch.json', 'regression_guards.py', 'results.py',
}


def git_bytes(repo, revision, relative):
    return subprocess.check_output(['git', 'show', f'{revision}:{relative}'], cwd=repo, timeout=15)


def write_manifest(root, revision, files):
    with NamedTemporaryFile(dir=root, mode='w', delete=False) as pending:
        json.dump({'revision': revision, 'files': files}, pending, indent=2)
    os.replace(pending.name, root / MANIFEST)


def verified_revision(root, entry):
    try:
        receipt = json.loads((root / MANIFEST).read_text())
        revision, files = receipt['revision'], receipt['files']
        if not REVISION.fullmatch(revision) or entry not in files or 'bedrock_source.py' not in files:
            return None
        for name, expected in files.items():
            if Path(name).name != name or not re.fullmatch(r'[a-f0-9]{64}', expected):
                return None
            installed = root / name
            if installed.is_symlink() or sha256(installed.read_bytes()).hexdigest() != expected:
                return None
        return revision
    except (AttributeError, KeyError, OSError, TypeError, ValueError):
        return None


def stamp_switch(root, repo, revision):
    if not REVISION.fullmatch(revision):
        raise ValueError('Use an exact Git commit for the Switch bench source')
    names = {path.name for path in root.glob('*.py') if not path.name.startswith('test_')}
    if not {'lane_supervisor.py', 'switch_rig.py', 'retail_pair.py'} <= names:
        raise ValueError('The Switch source is missing its scheduled or retail runner')
    compare = {name: f'tools/mushroom-bench/{name}' for name in SWITCH_BENCH_HELPERS}
    files = {}
    for name in sorted((names - {'bedrock_source.py'}) | {'retail_windows.ps1'} | {n for n in SWITCH_BENCH_HELPERS if (root / n).is_file()}):
        exact = git_bytes(repo, revision, compare.get(name, f'tools/playtest-harness/switch/{name}'))
        installed = root / name
        if installed.is_symlink() or installed.read_bytes() != exact:
            raise ValueError(f'Installed Switch source differs for {name}')
        files[name] = sha256(exact).hexdigest()
    helper = git_bytes(repo, revision, HELPER)
    with NamedTemporaryFile(dir=root, delete=False) as pending:
        pending.write(helper)
    os.replace(pending.name, root / 'bedrock_source.py')
    files['bedrock_source.py'] = sha256(helper).hexdigest()
    write_manifest(root, revision, files)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Verify and stamp the installed Switch runner for the shared bench')
    parser.add_argument('--switch-source', type=Path, required=True)
    parser.add_argument('--revision', required=True)
    args = parser.parse_args()
    stamp_switch(args.switch_source, Path(__file__).resolve().parents[2], args.revision)
