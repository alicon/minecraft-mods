// Count native gameplay inputs and the short decisions between them.
const INPUT = new Set(['move', 'go_to', 'jump', 'break_block', 'place_block', 'interact_block',
  'interact_entity', 'attack', 'attack_entity', 'use_item', 'click_slot', 'craft', 'drop_item']);
const DECISION_MS = 4_000;
const TRAVEL = new Set(['go_to', 'move']);
const RECENT_FOOTING = 12;

export class SideQuestTiming {
  start;
  lastInputEnd;
  activeMs = 0;
  recentFooting = [];
  position;
  elapsedBeforeStart = 0;
  lastSnapshotAt;

  constructor(previous) {
    if (!previous) return;
    const { elapsed_seconds: elapsed, active_seconds: active, recorded_at_millis: recorded } = previous;
    if (!Number.isFinite(active) || !Number.isFinite(elapsed) || active < 0 || elapsed < active) {
      throw new Error('Cannot resume an invalid side quest clock');
    }
    this.activeMs = active * 1_000;
    this.elapsedBeforeStart = elapsed * 1_000;
    this.lastSnapshotAt = recorded;
  }

  enterWorld(now, position, wallNow = Date.now()) {
    if (this.start === undefined) {
      this.start = now;
      if (Number.isFinite(this.lastSnapshotAt)) {
        this.elapsedBeforeStart += Math.max(0, wallNow - this.lastSnapshotAt);
      }
    }
    if (position && [position.x, position.y, position.z].every(Number.isFinite)) {
      this.position = [position.x, position.y, position.z];
    }
  }

  record(name, began, ended, successful, position) {
    if (this.start === undefined || !successful || !INPUT.has(name)) return;
    const previous = this.lastInputEnd ?? this.start;
    this.lastInputEnd = Math.max(ended, previous);
    if (!TRAVEL.has(name)) this.recentFooting.length = 0;
    if (TRAVEL.has(name) && Array.isArray(position) && position.length === 3 && position.every(Number.isFinite)) {
      const origin = this.position;
      this.position = position;
      if (origin && Math.hypot(...position.map((axis, index) => axis - origin[index])) < 0.25) return;
      const tile = position.map(Math.floor).join(',');
      const [before, middle, last] = this.recentFooting.slice(-3);
      const alternating = before === last && middle === tile;
      const circling = this.recentFooting.filter(visited => visited === tile).length >= 2;
      this.recentFooting = [...this.recentFooting.slice(1 - RECENT_FOOTING), tile];
      if (alternating || circling) return;
    }
    this.activeMs += Math.max(0, Math.min(DECISION_MS, began - previous))
      + Math.max(0, ended - Math.max(began, previous));
  }

  snapshot(now) {
    if (this.start === undefined) return null;
    const elapsedMs = this.elapsedBeforeStart + Math.max(0, now - this.start);
    return {
      elapsed_seconds: Math.round(elapsedMs / 1000),
      active_seconds: Math.round(Math.min(this.activeMs, elapsedMs) / 1000),
    };
  }
}
