"""Read the supervisor's last complete observation. Expose no raw issue bodies, logs or local paths."""
import json
import time


def backlog(home, now=None):
    folder = home / 'tight-loop/backlog'
    now = time.time() if now is None else now
    try:
        data = json.loads((folder / 'snapshot.json').read_text())
        status = json.loads((folder / 'status.json').read_text())
        if data['issues'] != len(data['items']):
            raise ValueError('partial')
        observed = data['observed_at']
        rows = []
        for item in data['items']:
            row = {k: item.get(k) for k in (
                'number', 'title', 'kind', 'state', 'owner', 'next_action', 'acceptance', 'priority',
                'review_at', 'created', 'updated', 'blocker', 'dependencies', 'reopened_at', 'unmet',
                'open_links', 'prs', 'last_comment', 'sightings', 'evidence', 'fix_pr')}
            row['claims'] = [{k: job.get(k) for k in ('run', 'revision', 'state', 'receipt', 'attempts',
                                                       'lease_until', 'model', 'effort', 'last_tokens')}
                             for job in item.get('claims', [])]
            row['deployments'] = {host: dict(revision=v['revision'], state=v['state'])
                                  for host, v in item.get('deployments', {}).items()}
            row['filters'] = []
            if item['review_at'] <= observed:
                row['filters'].append('overdue')
            if not item.get('owner') or item['owner'] == 'none':
                row['filters'].append('unowned')
            if item['state'] in ('held', 'blocked', 'escalated'):
                row['filters'].append('blocked')
            if item['state'] == 'awaiting-deployment':
                row['filters'].append('deployment')
            if item['state'] in ('needs-replay', 'awaiting-replay'):
                row['filters'].append('replay')
            if item.get('reopened_at'):
                row['filters'].append('reopened')
            rows.append(row)
        return dict(available=True, observed_at=observed, mode=data.get('mode', 'observe'),
                    stale=bool(status.get('failures')) or not 0 <= now - observed <= 1200,
                    effort={route: {k: values.get(k) for k in (
                        'issues', 'attempts', 'retries', 'escalated', 'reported_tokens', 'partial_usage',
                        'worker_s', 'timed', 'jobs', 'verified', 'reopened', 'median_resolution_s')}
                        for route, values in data.get('effort', {}).items()},
                    play=data.get('play'), items=rows)
    except (OSError, ValueError, KeyError, TypeError):
        return dict(available=False, stale=True, items=[])
