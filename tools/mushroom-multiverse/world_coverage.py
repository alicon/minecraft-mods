"""Public practice plans and observed combinations. Never infer settings from an assignment."""
from contextlib import closing
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3


@lru_cache(maxsize=1)
def axes():
    return json.loads(Path(__file__).with_name('scenarios.json').read_text())['world_axes']


def draw(options, platform, seed):
    bedrock = 'Bedrock' in platform
    result = {}
    for axis, choices in options.items():
        if axis == 'client':
            choices = [c for c in choices if c.startswith('Bedrock' if bedrock else 'Java')]
            if platform == 'Switch · Bedrock':
                choices = [c for c in choices if c.startswith('Bedrock 26.')]
            elif platform == 'Mac · Bedrock':
                choices = [c for c in choices if c.startswith('Bedrock 1.')]
        if bedrock and axis == 'terrain':
            choices = [c for c in choices if c != 'Amplified']
        digest = sha256(f'world-v1/{seed}/{axis}'.encode()).digest()
        result[axis] = choices[int.from_bytes(digest[:8], 'big') % len(choices)]
    if result['route'] == 'LAN':
        result['players'] = 'Two'
    elif result['route'] == 'Local':
        result['players'] = 'Solo'
    return result


def allowed(data, options):
    if not isinstance(data, dict):
        return {}
    return {k: data[k] for k, values in options.items() if data.get(k) in values}


def observe(folder, platform, report):
    folder = folder.resolve()
    if report.get('status') not in ('finished','passed','failed') or any(
            (d / flag).exists() for d in (folder, *folder.parents)
            for flag in ('.mushroom-private-benchmark', '.mushroom-text-only')):
        return {}
    info = {}
    sidecar = folder/'world-observed.json'
    if sidecar.is_file() and not sidecar.is_symlink() and sidecar.stat().st_size < 8192:
        try:
            info = allowed(json.loads(sidecar.read_text()), axes())
        except (OSError, ValueError):
            pass
    if platform.endswith('Java'):
        log = folder/'game.log'
        if log.is_file() and not log.is_symlink():
            with log.open(errors='replace') as source:
                match = re.search(r'Loading Minecraft ([0-9.]+) with Fabric Loader', source.read(8192))
            if match:
                info['client'] = 'Java ' + match[1]
    elif 'Bedrock' in platform:
        version = report.get('observed_client_version')
        if match := re.fullmatch(r'Minecraft for Windows ([0-9.]+) via Blockintosh', str(report.get('client'))):
            version = match[1]
        if version:
            info['client'] = 'Bedrock ' + str(version)
        if report.get('status') == 'passed':
            route = {'local Worlds':'Local', 'local single-player Worlds':'Local',
                     'disposable Bedrock Dedicated Server over LAN':'LAN'}.get(str(report.get('route')))
            if route:
                info['route'] = route
    return allowed(info, axes())


def coverage(database, options):
    groups = []
    if options and database.is_file():
        with closing(sqlite3.connect(database.resolve().as_uri()+'?mode=ro', uri=True)) as db:
            for platform, raw, count in db.execute("""
                    SELECT platform,json_extract(meta,'$.world_observed'),count(*) FROM records
                    WHERE kind='run' AND meta LIKE '%"world_observed"%'
                    GROUP BY 1,2 ORDER BY 3 DESC"""):
                observed = allowed(json.loads(raw or '{}'), options)
                if observed:
                    groups.append(dict(platform=platform, observed=observed, count=count))
    return dict(axes=options, groups=groups)
