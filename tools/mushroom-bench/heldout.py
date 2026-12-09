"""Read the private half of a versioned native benchmark cohort."""

from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import re

from fixtures import K, cases, read_json, sha256 as file_sha256, verify_prepared_manifest


@dataclass(frozen=True)
class HeldOut:
    root: Path
    version: int
    sha256: str
    roster: dict

    @property
    def identity(self):
        return {'version': self.version, 'sha256': self.sha256}

    @property
    def evidence(self):
        return self.root / f'v{self.version}'


def configured_holdout(qa_home, host, definitions, *, ladder=None, manifest=None):
    root = qa_home / 'bench' / 'held-out' / host
    if ladder is not None:
        if ladder.host != host or ladder.definitions.keys() != definitions.keys():
            raise ValueError('The prepared private roster must cover the same native rung suite')
        root = root / f'prepared-v{ladder.version}'
    manifest = manifest or root / (ladder.manifest if ladder is not None else 'roster.json')
    if not root.exists() and not root.is_symlink():
        return None
    if (root.is_symlink() or root.parent.is_symlink() or manifest.is_symlink() or not manifest.is_file()
            or not manifest.resolve().is_relative_to(root.resolve())
            or root.stat().st_mode & 0o077 or manifest.stat().st_mode & 0o077):
        raise ValueError('Held-out roster and host directory must be private regular paths')
    body = manifest.read_bytes()
    data = json.loads(body)
    version = data.get('version')
    if type(version) is not int or version <= 0 or data.get('host') != host:
        raise ValueError('Held-out roster has an invalid version or host')
    if ladder is not None and (version != ladder.version or data.get('public_roster') != ladder.identity):
        raise ValueError('The sealed roster must attest the exact public prepared rung definitions')
    entries = data.get('segments')
    if not isinstance(entries, dict) or entries.keys() != definitions.keys():
        raise ValueError('Held-out roster must cover every benchmark segment')

    visible = ([case for starts in ladder.starts.values() for case in starts] if ladder is not None
               else [case for segment in definitions.values() for case in cases(qa_home / 'bench/fixtures', segment, K)])
    visible_seeds = {seed for _, seed, _ in visible}
    visible_archives = {read_json(fixture / 'fixture.json')['sha256_of_tar']
                        for _, _, fixture in visible if fixture is not None}
    roster = {}
    for name, definition in definitions.items():
        start = definition['start']
        if ladder is not None:
            if start['origin'] != 'assisted' or start['kind'] not in ('staged', 'archive'):
                raise ValueError(f'{name} is not an assisted prepared rung')
        elif definition.get('held_out') != {'source': 'private-roster', 'count': K}:
            raise ValueError(f'{name} is missing its private cohort declaration')
        if not re.fullmatch(r'[a-z0-9][a-z0-9-]*' if ladder is not None else r'S[0-9][a-z0-9-]*', name):
            raise ValueError('Invalid segment in the held-out roster')
        rows = entries[name]
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise ValueError(f'Held-out starts are invalid for {name}')
        seeds = [row.get('seed') for row in rows]
        size = len(ladder.starts[name]) if ladder is not None else K
        if (len(seeds) != size or any(type(seed) is not int or not -(2**63) <= seed < 2**63 for seed in seeds)
                or len(set(seeds)) != size or visible_seeds.intersection(seeds)):
            raise ValueError(f'{name} needs {size} distinct held-out seeds outside the visible roster')
        if start['kind'] in ('fresh', 'staged'):
            if any(row.keys() != {'seed'} for row in rows):
                raise ValueError(f'Expected seed-only held-out starts for {name}')
            roster[name] = cases(root, {**definition, 'start': {**start, 'seeds': seeds}}, K)
            continue
        if start['kind'] != 'archive':
            raise ValueError(f'Unsupported held-out start kind for {name}')
        fixtures = root / f'v{version}' / 'fixtures'
        index = fixtures / name / 'fixtures.json'
        if not index.resolve().is_relative_to(root.resolve()) or index.is_symlink():
            raise ValueError(f'Held-out fixture index must stay in its private lane for {name}')
        archive = {**definition, 'start': {**start, 'fixture': f'{name}/fixtures.json'}}
        observed = cases(fixtures, archive, size, cohort_size=size)
        if [seed for _, seed, _ in observed] != seeds:
            raise ValueError(f'Held-out archive seeds differ from the frozen roster for {name}')
        for row, (_, seed, fixture) in zip(rows, observed):
            digest = row.get('sha256_of_tar')
            if (not isinstance(digest, str) or not re.fullmatch(r'[0-9a-f]{64}', digest)
                    or digest in visible_archives or fixture.is_symlink()
                    or (fixture / 'fixture.json').is_symlink()
                    or read_json(fixture / 'fixture.json')['sha256_of_tar'] != digest):
                raise ValueError(f'Held-out archive identity differs or reuses a visible save for {name}')
            if ladder is not None and ladder.version >= 3:
                restore = fixture / 'restore.json'
                restore_digest = row.get('restore_sha256')
                if (not isinstance(restore_digest, str) or not re.fullmatch(r'[0-9a-f]{64}', restore_digest)
                        or restore_digest != read_json(fixture / 'fixture.json')['restore_sha256']
                        or file_sha256(restore) != restore_digest):
                    raise ValueError(f'The sealed restore identity differs for {name}')
                verify_prepared_manifest(restore, definition, seed)
        roster[name] = observed
    return HeldOut(root=root, version=version, sha256=sha256(body).hexdigest(), roster=roster)
