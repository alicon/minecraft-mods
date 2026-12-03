"""Read the shared Mac release queue for the Multiverse dashboard."""

import json


def release_status(home):
    root = home / 'releases'
    visible = ('target', 'revision', 'status', 'issue', 'submitted_at', 'updated_at', 'at', 'reason')
    production = []
    candidates = []
    for path in [*root.glob('production-*.json'), *root.glob('*/release.json')]:
        try:
            record = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        if not isinstance(record, dict):
            continue
        row = {key: record[key] for key in visible if key in record}
        if path.name.startswith('production-'):
            production.append({**row, 'target': path.stem.removeprefix('production-')})
        elif record.get('status') not in {'live', 'canceled'}:
            candidates.append(row)
    return {'production': sorted(production, key=lambda row: row['target']),
            'candidates': sorted(candidates, key=lambda row: row.get('submitted_at', ''))[:20]}
