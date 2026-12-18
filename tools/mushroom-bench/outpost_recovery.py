"""Audit a finished public S1 report for pre-timber crossfire (#1869).

Run python3 outpost_recovery.py REPORT. This diagnostic never changes the
native verdict. A quiet seed or a later sheep encounter cannot prove escape.
"""
import argparse
import json
from pathlib import Path
import re


def assess(rows, log):
    contact = clear = pickup = minimum = None
    dead = False
    for line, row in enumerate(rows, 1):
        obs = row.get('observation') or {}
        if row.get('action') == 'get_inventory' and pickup is None:
            if any(item['id'].endswith('_log') and item['count'] > 0 for item in obs.get('slots', [])):
                if contact is None:
                    return {'result': 'inconclusive'}
                pickup = line
        if row.get('action') != 'observe' or 'health' not in obs:
            continue
        health = obs['health']
        minimum = health if minimum is None else min(health, minimum)
        dead |= bool(obs.get('dead')) or health <= 0
        if pickup:
            continue
        pillagers = [m for m in obs.get('threats', []) if m['type'] == 'minecraft:pillager']
        visible = [m for m in pillagers if m.get('lineOfSight') and m['distance'] <= 16]
        if len(visible) >= 2 and contact is None:
            contact = line
        if contact:
            if 'threats' not in obs or any(m.get('lineOfSight') is not False for m in pillagers):
                clear = None
            elif clear is None:
                clear = line
    if contact is None:
        return {'result': 'inconclusive'}
    pair = r' dog=(\S+) owner=(\S+)'
    passed = re.search('Expedition Survival stone passed:' + pair, log)
    reopened = re.search('Expedition Survival stone reopened:' + pair, log)
    verified = passed and reopened and passed.start() < reopened.start() and passed.groups() == reopened.groups()
    result = 'death' if dead else 'pass' if clear and pickup and verified else 'incomplete'
    return dict(result=result, contact_line=contact, clear_line=clear, pickup_line=pickup, min_health=minimum)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    report = parser.parse_args().report
    with (report / 'actions.jsonl').open() as actions:
        print(json.dumps(assess(map(json.loads, actions), (report / 'playtest.log').read_text())))
