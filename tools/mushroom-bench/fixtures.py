"""Freeze closed Java saves and prepare independent restores."""

from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
from runpy import run_path
import shutil
import stat
import subprocess
from sys import platform
import tarfile
import tempfile
import zipfile
from datetime import datetime, timezone


K = 10
LARGE_REGION_BYTES = 128 * 1024
ASSISTED_CAMPAIGN_STARTS = {
    'S4-blaze': ('nether-entry', 'nether'),
    'S5-eyes': ('post-blaze', 'gather-eyes'),
}


def now():
    return datetime.now(timezone.utc).isoformat()


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def canonical_json(value):
    """Compare recorded JSON without coercing booleans or other scalar types."""
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as file:
        pending = Path(file.name)
        try:
            json.dump(data, file, indent=2)
            file.write('\n')
            file.flush()
            os.replace(pending, path)
        finally:
            pending.unlink(missing_ok=True)


def set_qa_brightness(game_directory):
    """Seed the disposable client's gamma before either pinned arm starts."""
    options = game_directory / 'options.txt'
    options.parent.mkdir(parents=True, exist_ok=True)
    lines = options.read_text(encoding='utf-8').splitlines() if options.exists() else []
    lines = [line for line in lines if not line.startswith('gamma:')]
    options.write_text('\n'.join([*lines, 'gamma:1.0', '']), encoding='utf-8')


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


class SnapshotUnavailable(ValueError):
    """The cached worker archive is missing or differs from its receipt."""


def unpack(archive, digest, source, revision):
    try:
        actual = sha256(archive)
    except FileNotFoundError as error:
        raise SnapshotUnavailable(f'Missing worker archive: {archive}') from error
    if actual != digest:
        raise SnapshotUnavailable(f'Worker archive SHA-256 mismatch: {archive}')
    with zipfile.ZipFile(archive) as repo:
        for name in repo.namelist():
            path = Path(name)
            if path.is_absolute() or '..' in path.parts:
                raise ValueError(f'Unsafe archive member: {name}')
        repo.extractall(source)
    (source / 'gradlew').chmod(0o755)
    launcher = source / 'scripts/run-mushroom-java-survival.sh'
    if f"expedition_archive_revision='{revision}'" not in launcher.read_text(encoding='utf-8'):
        raise ValueError(f'Worker launcher has no archive receipt for {revision}')


def world_entries(world):
    if not (world / 'level.dat').is_file() or not any((world / 'region').glob('*.mca')):
        raise ValueError(f'Missing level.dat or region files in {world}')
    for entry in sorted(world.rglob('*')):
        mode = entry.lstat().st_mode
        if not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
            raise ValueError(f'Unexpected file type in world: {entry}')
        if entry.name != 'session.lock':
            yield entry


def tar_digest(world):
    class DigestWriter:
        def __init__(self):
            self.digest = hashlib.sha256()

        def write(self, data):
            self.digest.update(data)

    writer = DigestWriter()
    with tarfile.open(fileobj=writer, mode='w|', format=tarfile.PAX_FORMAT) as archive:
        for path in world_entries(world):
            info = tarfile.TarInfo(path.relative_to(world).as_posix())
            if path.is_dir():
                info.type = tarfile.DIRTYPE
                archive.addfile(info)
            else:
                info.size = path.stat().st_size
                with path.open('rb') as file:
                    archive.addfile(info, file)
    return writer.digest.hexdigest()


def copy_generated_file(source, target):
    # Compress large region files during the initial copy, before the archive becomes read-only.
    if Path(source).suffix == '.mca' and os.stat(source).st_size >= LARGE_REGION_BYTES:
        try:
            subprocess.run(['/usr/bin/ditto', '--noclone', '--hfsCompression', source, target],
                           check=True, timeout=15)
            return target
        except (OSError, subprocess.SubprocessError):
            Path(target).unlink(missing_ok=True)
    return shutil.copy2(source, target)


def compact_collected_world(report):
    """Keep native Linux saves directly playable on the Mac without storing their padding."""
    world = report / 'saved-world'
    if platform != 'darwin' or world.is_symlink() or not world.is_dir():
        return
    for region in world.rglob('*.mca'):
        # Collecting the original is mandatory. Saving space on the local copy is optional.
        try:
            original = region.lstat()
            if (not stat.S_ISREG(original.st_mode) or original.st_nlink != 1
                    or original.st_size < LARGE_REGION_BYTES):
                continue
            with tempfile.TemporaryDirectory(dir=report.parent) as staging:
                copy = Path(staging) / region.name
                copy_generated_file(region, copy)
                candidate = copy.stat()
                if (candidate.st_blocks < original.st_blocks and candidate.st_size == original.st_size
                        and sha256(copy) == sha256(region) and region.lstat().st_ctime_ns == original.st_ctime_ns):
                    os.chmod(copy, stat.S_IMODE(original.st_mode))
                    os.utime(copy, ns=(original.st_atime_ns, original.st_mtime_ns))
                    copy.replace(region)
        except OSError:
            continue


def copy_fixture(source, fixture, data, origin, evidence, *, world=None, prepared=False):
    world = world or source.parent / 'world'
    copied = fixture / 'world'
    original_digest = tar_digest(world)
    compress = platform == 'darwin' and (prepared or evidence.get('practice', {}).get('kind') == 'generated')
    shutil.copytree(world, copied, ignore=shutil.ignore_patterns('session.lock'),
                    copy_function=copy_generated_file if compress else shutil.copy2)
    if tar_digest(copied) != original_digest:
        raise ValueError(f'Source changed during freeze: {source}')
    write_json(fixture / 'restore.json', {**data, 'source': 'world'})
    write_json(fixture / 'fixture.json', {
        **evidence,
        'seed': int(data['seed']),
        'origin': origin,
        'source_manifest': str(source.resolve()),
        'sha256_of_tar': original_digest,
        'restore_sha256': sha256(fixture / 'restore.json'),
        'created_at': now(),
    })


def protect_fixture(path):
    for entry in [*path.rglob('*'), path]:
        entry.chmod(0o555 if entry.is_dir() else 0o444)


@lru_cache(maxsize=1)
def multiverse_route():
    quests = Path(__file__).parents[1] / 'mushroom-multiverse' / 'quests.py'
    return run_path(str(quests))


def verify_prepared_manifest(path, segment, seed):
    manifest = read_json(path)
    campaign = manifest.get('campaign') or {}
    if (path.is_symlink() or manifest.get('origin') != 'assisted' or str(manifest.get('seed')) != str(seed)
            or manifest.get('continuation') or campaign.get('stage') != segment['stage']):
        raise ValueError(f'{segment["id"]} requires a closed assisted save for its exact stage and seed')
    if segment.get('benchmark_start') is not None and manifest.get('benchmark_start') != segment['benchmark_start']:
        raise ValueError(f'{segment["id"]} requires its own prepared starting state')
    if segment.get('milestone_pass') is True:
        phase = multiverse_route()['checkpoint_milestone'](campaign)
        if phase != segment['transition'][0]:
            raise ValueError(f'{segment["id"]} requires the campaign checkpoint at its starting milestone')
    if not segment.get('before_bed'):
        slots = (manifest.get('inventory') or {}).get('slots') or []
        if not any(isinstance(slot, dict) and str(slot.get('id', '')).endswith('_bed') for slot in slots):
            raise ValueError(f'{segment["id"]} requires a bed in its prepared inventory')
    return manifest


PRACTICE_START = re.compile(r'seed-(-?[0-9]+)-[a-f0-9]{16}\Z')


def practice_cases(root, segment):
    directory = root / segment['id']
    if directory.is_symlink():
        raise ValueError('Practice pools must use local public fixture directories')
    for archive in sorted(directory.glob('seed-*')):
        match = PRACTICE_START.fullmatch(archive.name)
        if not match or archive.is_symlink() or not archive.is_dir():
            continue
        seed = int(match[1])
        fixture = read_json(archive / 'fixture.json')
        if (fixture['seed'] != seed or fixture['origin'] != 'assisted'
                or sha256(archive / 'restore.json') != fixture['restore_sha256']):
            raise ValueError(f'Practice fixture identity disagrees with its archive: {archive.name}')
        yield archive.name, seed, archive


def practice_start_summary(case, outcomes):
    fixture, _, archive = case
    profile = read_json(archive / 'fixture.json').get('practice', {})
    wins = outcomes.get('pass', 0)
    return {
        'id': fixture,
        'kind': profile.get('kind', 'archived'),
        'biome': profile.get('biome'),
        'weather': profile.get('weather'),
        'time_of_day': profile.get('time_of_day'),
        'spare_food': profile.get('spare_food'),
        'wins': wins,
        'tries': wins + outcomes.get('fail', 0),
        'unscored': outcomes.get('unscored', 0),
    }


def has_harvested_start(root, segment, seed, from_start):
    for _, other_seed, archive in practice_cases(root, segment):
        if other_seed != seed:
            continue
        provenance = read_json(archive / 'fixture.json').get('practice', {})
        if provenance.get('kind') == 'harvested' and provenance.get('from_start') == from_start:
            return True
    return False


def add_practice_fixtures(home, root, segment, sources, *, harvested=False, from_start=None):
    private = home / 'bench/held-out'
    if root.resolve().is_relative_to(private.resolve()):
        raise ValueError('Public practice cannot publish into the sealed fixture store')
    installed = []
    for source in sources:
        if source.resolve().is_relative_to(private.resolve()):
            raise ValueError('A sealed fixture cannot be added to public practice')
        data = read_json(source)
        seed = int(data['seed'])
        verify_prepared_manifest(source, segment, seed)
        world = source.parent / 'world'
        reopened = source.with_name('restored-checkpoint.json')
        native_handoff = harvested and data.get('practice', {}).get('kind') == 'harvested'
        reopened_start = reopened.is_file() and read_json(reopened).get('campaign') == data['campaign']
        if world.is_symlink() or (world / 'session.lock').exists() or not (reopened_start or native_handoff):
            raise ValueError('Public practice requires a closed save with native start evidence')
        reserved = any(isinstance(row, dict) and row.get('seed') == seed
                       for path in private.glob('*/prepared-v*/roster*.json')
                       for rows in read_json(path).get('segments', {}).values() for row in rows)
        if reserved or any(private.glob(f'**/seed-{seed}/restore.json')):
            raise ValueError('The practice start is reserved for the sealed cohort')
        pool = root / segment['id']
        pool.mkdir(parents=True, exist_ok=True)
        if pool.is_symlink() or not pool.resolve().is_relative_to(root.resolve()):
            raise ValueError('Practice pools must use local public fixture directories')
        if harvested and has_harvested_start(root, segment, seed, from_start):
            continue
        practice = dict(data.get('practice', {}))
        if harvested and from_start is not None:
            practice['from_start'] = from_start
        with tempfile.TemporaryDirectory(dir=pool, prefix='.practice-') as temporary:
            pending = Path(temporary) / 'fixture'
            copy_fixture(source, pending, data, 'assisted', {'practice': practice})
            record = read_json(pending / 'fixture.json')
            tag = hashlib.sha256((record['restore_sha256'] + record['sha256_of_tar']).encode()).hexdigest()[:16]
            target = pool / f'seed-{seed}-{tag}'
            if not target.exists():
                try:
                    pending.rename(target)
                except FileExistsError:
                    pass
                protect_fixture(target)
            installed.append(target)
    return installed


def freeze_segment(root, segment, sources, provenance=None, *, cohort_size=K):
    start = segment['start']
    if start['kind'] != 'archive' or len(sources) != cohort_size:
        raise ValueError(f'Freezing requires exactly {cohort_size} archived sources for {segment["id"]}')
    target = root / segment['id']
    if target.exists():
        raise FileExistsError(f'Frozen segment already exists: {target}')
    manifests = [(path, read_json(path)) for path in sources]
    if len({int(data['seed']) for _, data in manifests}) != cohort_size:
        raise ValueError('Sources must have distinct world seeds')
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root, prefix='.freeze-') as temp:
        pending = Path(temp) / segment['id']
        fixture_ids = []
        for source, data in manifests:
            world = source.parent / 'world'
            if world.is_symlink() or not data.get('campaign') or data.get('continuation'):
                raise ValueError(f'Expected a closed campaign archive at {source}')
            if data.get('origin', 'natural') != start['origin']:
                raise ValueError(f'The source origin differs from the suite definition: {source}')
            phase = data['campaign']['phase']
            ids = {slot['id'] for slot in data['inventory']['slots'] if slot}
            if segment['id'] == 'S2-iron':
                valid = phase == 'iron' and {
                    'minecraft:stone_pickaxe', 'minecraft:furnace',
                } <= ids and 'minecraft:iron_pickaxe' not in ids
            elif segment['id'] == 'S3-portal':
                valid = phase == 'iron' and {
                    'minecraft:iron_pickaxe', 'minecraft:water_bucket', 'minecraft:shield',
                } <= ids
            elif segment['id'] in ASSISTED_CAMPAIGN_STARTS:
                valid = (data.get('benchmark_start'), phase) == ASSISTED_CAMPAIGN_STARTS[segment['id']]
                valid = valid and data['campaign']['stage'] == segment['stage']
                reopen = source.parent / 'restored-checkpoint.json'
                if ((world / 'session.lock').exists() or not reopen.is_file()
                        or read_json(reopen).get('campaign') != data['campaign']):
                    raise ValueError(f'Expected matching native reopen evidence from a closed assisted save at {source}')
            elif segment.get('transition'):
                verify_prepared_manifest(source, segment, int(data['seed']))
                reopen = source.parent / 'restored-checkpoint.json'
                valid = not (world / 'session.lock').exists() and reopen.is_file()
                valid = valid and read_json(reopen).get('campaign') == data['campaign']
            else:
                valid = data['campaign']['stage'] == segment['stage']
            if not valid:
                raise ValueError(f'Unexpected inventory or campaign phase in {source}')
            fixture_id = f'seed-{int(data["seed"])}'
            fixture_ids.append(fixture_id)
            # The checkpoint records the original save phase. Retarget only
            # the stage selector, which both the Java and JS restores check.
            data['campaign']['stage'] = segment['stage']
            evidence = (provenance or {}).get(str(source.resolve()), {})
            copy_fixture(source, pending / fixture_id, data, start['origin'], {
                'source_report': evidence.get('source_report', str(source.resolve().parent.parent)),
                'origin_report': evidence.get('origin_report'),
            }, prepared=bool(segment.get('transition')))
        write_json(pending / 'fixtures.json', fixture_ids)
        pending.rename(target)
    protect_fixture(target)
    return target


def cases(root, segment, k, *, cohort_size=K):
    start = segment['start']
    kind = start['kind']
    if kind == 'unavailable':
        return []
    if kind in ('fresh', 'staged'):
        seeds = start['seeds']
        if len(set(seeds)) != K or len(seeds) != K:
            raise ValueError(f'{segment["id"]} needs exactly {K} distinct seeds')
        return [(f'seed-{seed}', seed, None) for seed in seeds[:k]]
    if kind != 'archive':
        raise ValueError(f'Unknown start kind: {kind}')
    index = root / start['fixture']
    names = read_json(index)
    if len(set(names)) != cohort_size or len(names) != cohort_size:
        raise ValueError(f'{index} needs exactly {cohort_size} distinct fixture IDs')
    fixtures = []
    for name in names[:k]:
        if Path(name).name != name or not name.startswith('seed-'):
            raise ValueError(f'Invalid fixture ID {name}')
        fixture = index.parent / name
        data = read_json(fixture / 'fixture.json')
        if data['origin'] != start['origin'] or name != f'seed-{data["seed"]}':
            raise ValueError(f'Frozen fixture identity disagrees with the suite: {fixture}')
        fixtures.append((name, data['seed'], fixture))
    return fixtures


def prepare_restore(fixture, report_root):
    data = read_json(fixture / 'fixture.json')
    world = fixture / 'world'
    manifest = fixture / 'restore.json'
    if tar_digest(world) != data['sha256_of_tar'] or sha256(manifest) != data['restore_sha256']:
        raise ValueError(f'Frozen fixture failed its digest check: {fixture}')
    source = report_root / 'fixture-world'
    shutil.copytree(world, source, copy_function=shutil.copyfile)
    if tar_digest(source) != data['sha256_of_tar']:
        raise ValueError(f'Scratch fixture failed its digest check: {source}')
    restore = read_json(manifest)
    restore['source'] = str(source.resolve())
    path = report_root / 'restore.json'
    write_json(path, restore)
    return path
