"""Pace new standing trials against the durable trial review queue."""

import time
from pathlib import Path

from fixtures import read_json, write_json


REFRESH_SECONDS = 20
PAUSE_AT = 24
RESUME_AT = 12


def pending_reviews(claims, host):
    reports = set()
    for path in claims.glob('*.json'):
        try:
            claim = read_json(path)
        except (FileNotFoundError, ValueError):
            continue
        if (not isinstance(claim, dict) or claim.get('state') != 'pending'
                or claim.get('measurement') or claim.get('bug')):
            continue
        report = claim.get('trial')
        if isinstance(report, str) and any(
                part.endswith(f'-standing-{host}') for part in Path(report).parts[:-1]):
            reports.add(report)
    return len(reports)


class ReviewBackpressure:
    def __init__(self, home, host):
        self.host = host
        self.claims = home / 'tight-loop/claims'
        self.config = home / 'dads-beast/pool-config.json'
        self.status = home / 'bench' / f'review-backpressure-{host}.json'
        self.next_refresh = 0
        try:
            self.held = read_json(self.status).get('held') is True
        except (OSError, ValueError, AttributeError):
            self.held = False

    def allows_admission(self):
        stamp = time.monotonic()
        if stamp < self.next_refresh:
            return not self.held
        self.next_refresh = stamp + REFRESH_SECONDS
        try:
            policy = read_json(self.config).get('review_backpressure', {}) if self.config.is_file() else {}
            if policy is False:
                pause_at, resume_at = None, None
            else:
                pause_at = policy.get('pause_at', PAUSE_AT)
                resume_at = policy.get('resume_at', RESUME_AT)
                if type(resume_at) is not int or type(pause_at) is not int or not 0 <= resume_at < pause_at:
                    raise ValueError('review_backpressure requires 0 <= resume_at < pause_at')
            pending = pending_reviews(self.claims, self.host)
            self.held = pause_at is not None and (pending > resume_at if self.held else pending >= pause_at)
            write_json(self.status, dict(host=self.host, pending=pending, held=self.held,
                                         pause_at=pause_at, resume_at=resume_at, observed_at=time.time()))
        except (OSError, ValueError, AttributeError) as error:
            print(f'{self.host} could not refresh review backpressure: {error}', flush=True)
        return not self.held
