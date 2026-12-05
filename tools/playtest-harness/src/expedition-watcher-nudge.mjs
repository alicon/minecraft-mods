import { readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { ExpeditionStall } from './expedition-checkpoint.mjs';

export const nudgeName = 'watcher-stuck.json';
const FRESH_MS = 90_000;

export class WatcherStall extends ExpeditionStall {}

function words(value, limit) {
  return String(value ?? '').replace(/[^\w ,.'-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

/**
 * The live watcher (tools/mushroom-watcher) looks at the screen like a person would. When it sees the player
 * stuck on two looks in a row it drops watcher-stuck.json here. Like a player who notices they're getting
 * nowhere, the controller then gives up the current step and takes the normal stall path: rewind to the last
 * campaign save and try again. Without a save to rewind to it only records that it noticed.
 */
export function watcherNudge(report, { canRewind = () => false, now = Date.now } = {}) {
  const inbox = join(report, nudgeName);
  return async player => {
    if (!player?.inWorld || player.dead || player.screen || player.inLava || player.onFire
        || player.threats?.some(threat => !Number.isFinite(threat.distance) || threat.distance <= 8)) return;
    let text;
    try {
      text = await readFile(inbox, 'utf8');
      await rename(inbox, join(report, `watcher-stuck-taken-${now()}.json`));
    } catch {
      return;
    }
    let nudge;
    try {
      nudge = JSON.parse(text);
    } catch {
      return;
    }
    if (!(now() - Date.parse(nudge?.at) <= FRESH_MS)) return;
    const kind = words(nudge.kind, 60).replaceAll(' ', '_') || 'stuck';
    const evidence = words(nudge.evidence, 200);
    const suggestion = words(nudge.suggestion, 200);
    const acted = Boolean(canRewind());
    console.log(JSON.stringify({ at: new Date(now()).toISOString(), action: 'watcher_nudge', kind, evidence,
      suggestion, acted }));
    if (acted) throw new WatcherStall(`The live watcher saw the player stuck (${kind}): ${evidence}`);
  };
}
