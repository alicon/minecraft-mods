"""Track native observations that warrant a fresh sanity-observer frame."""

from collections import deque
from datetime import timedelta


OBSERVATION_PERIOD = timedelta(minutes=20)
HURT_WINDOW = 200
HURT_THRESHOLD = 8
PLAYER_INVARIANTS = frozenset({
    'P1-starving', 'P2-unarmed', 'P3-night-exposed', 'P4-advice-dropped', 'P5-loop',
})


class ObserverTriggers:
    """One instance per client report, scoped to that native run."""

    def __init__(self, started_at):
        self.next_periodic = started_at + OBSERVATION_PERIOD
        self.health_peaks = deque()
        self.last_tick = -1
        self.hurt = False
        self.seen_violations = set()

    def sample(self, at, tick, health):
        if type(tick) is not int or type(health) not in (float, int) or not 0 <= health <= 1024:
            return ()
        if tick <= self.last_tick:
            return ()
        self.last_tick = tick
        while self.health_peaks and tick - self.health_peaks[0][0] > HURT_WINDOW:
            self.health_peaks.popleft()
        hurt = bool(self.health_peaks and self.health_peaks[0][1] - health >= HURT_THRESHOLD)
        reasons = []
        if hurt and not self.hurt:
            reasons.append('health-drop')
        self.hurt = hurt
        while self.health_peaks and self.health_peaks[-1][1] <= health:
            self.health_peaks.pop()
        self.health_peaks.append((tick, health))
        return (*reasons, *self.periodic(at))

    def periodic(self, at):
        if self.last_tick < 0 or at < self.next_periodic:
            return ()
        self.next_periodic = at + OBSERVATION_PERIOD
        return ('periodic',)

    def violation(self, event):
        kind, tick = event.get('id'), event.get('tick')
        if event.get('subject') != 'player' or kind not in PLAYER_INVARIANTS or type(tick) is not int:
            return ()
        key = kind, tick
        if key in self.seen_violations:
            return ()
        self.seen_violations.add(key)
        return (kind,)
