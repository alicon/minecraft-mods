// Count native gameplay inputs and the short decisions between them.
const INPUT = new Set(['move', 'go_to', 'jump', 'break_block', 'place_block', 'interact_block',
  'interact_entity', 'attack', 'attack_entity', 'use_item', 'click_slot', 'craft', 'drop_item']);
const DECISION_MS = 4_000;

export class SideQuestTiming {
  start;
  lastInputEnd;
  activeMs = 0;

  enterWorld(now) {
    this.start ??= now;
  }

  record(name, began, ended, successful) {
    if (this.start === undefined || !successful || !INPUT.has(name)) return;
    const previous = this.lastInputEnd ?? this.start;
    this.activeMs += Math.max(0, Math.min(DECISION_MS, began - previous))
      + Math.max(0, ended - Math.max(began, previous));
    this.lastInputEnd = Math.max(ended, previous);
  }

  snapshot(now) {
    if (this.start === undefined) return null;
    const elapsedMs = Math.max(0, now - this.start);
    return {
      elapsed_seconds: Math.round(elapsedMs / 1000),
      active_seconds: Math.round(Math.min(this.activeMs, elapsedMs) / 1000),
    };
  }
}
