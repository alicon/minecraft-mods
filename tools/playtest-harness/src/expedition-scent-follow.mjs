import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { isBedtime } from './expedition-home.mjs';

const DOG = 'mushroom_yorkie:mushroom_yorkie';
const NOTICE_MS = 12_000;
const FOLLOW_STEPS = 8;
const followPhase = new AsyncLocalStorage();

export const isFollowingScent = () => followPhase.getStore() === true;

function safe(player) {
  return player?.inWorld && player.onGround && player.position && !player.dead && !player.inWater
    && !player.onFire && !player.screen && player.health >= 10 && !isBedtime(player)
    && !player.threats?.some(threat => threat.distance <= 8);
}

function gap(player, target) {
  const { x, y, z } = player.position;
  return Math.hypot(x - target[0], y - target[1], z - target[2]);
}

export function createScentFollower({ action, advance, readNotice, report, now = Date.now }) {
  let nextSample = -Infinity;
  const fresh = notice => notice > 0 && now() - notice >= 0 && now() - notice <= NOTICE_MS;
  const findDog = async uuid => (await action('get_entities', { type: DOG, radius: 24 }))
    ?.entities?.find(dog => dog.uuid === uuid && dog.health > 8 && dog.sitting === false
      && dog.sleeping === false && !dog.recentlyHurt && dog.pos?.length === 3 && dog.pos.every(Number.isFinite));

  return async (player, uuid) => {
    if (!uuid || !safe(player) || now() < nextSample) return player;
    nextSample = now() + 1_000;
    if (!fresh(await readNotice())) return player;
    const lead = await findDog(uuid);
    if (!lead || gap(player, lead.pos) <= 2.5) return player;

    return followPhase.run(true, async () => {
      const start = performance.now();
      const visited = [];
      const rejected = new Set();
      let current = player;
      let dog = lead;
      let steps = 0;
      let reason = 'reassess';
      report('following_scent', { state: 'started', dog: uuid, toward: dog.pos });
      try {
        while (steps < FOLLOW_STEPS) {
          const { x, y, z } = current.position;
          const separation = gap(current, dog.pos);
          if (separation <= 2.5) {
            reason = 'caught up';
            break;
          }
          visited.push([x, y, z].map(Math.floor));
          await advance(current, dog.pos.map(Math.floor), visited, rejected, {
            pos: dog.pos, distance: Math.max(4, separation), avoidWaterShortcut: true,
          });
          const after = await action('observe');
          if (after?.position) current = after;
          if (!safe(after)) {
            reason = 'unsafe';
            break;
          }
          if (gap(after, dog.pos) >= separation - 0.25) {
            reason = 'no gain toward Mushroom';
            break;
          }
          steps++;
          if (!fresh(await readNotice())) {
            reason = 'scent ended';
            break;
          }
          dog = await findDog(uuid);
          if (!dog) {
            reason = 'Mushroom stopped leading';
            break;
          }
        }
        return current;
      } finally {
        nextSample = now() + 1_000;
        report('following_scent', { state: 'finished', dog: uuid, reason, steps,
          elapsedMs: Math.round(performance.now() - start) });
      }
    });
  };
}
