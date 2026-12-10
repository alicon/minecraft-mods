import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { isBedtime } from './expedition-home.mjs';
import { mineScentDigCue, scentDigCueTarget } from './expedition-scent-wall.mjs';
import { knownWalkGoals } from './walk-progress.mjs';

const DOG = 'mushroom_yorkie:mushroom_yorkie';
const NOTICE_MS = 12_000;
const FOLLOW_STEPS = 8;
const STALLED_FOLLOW_BACKOFF_MS = 20_000;
const followPhase = new AsyncLocalStorage();
const scentTargets = new AsyncLocalStorage();

export const withScentTargets = (targets, run) => scentTargets.run(targets, run);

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

export function createScentFollower({ action, advance, followMoving, readNotice, report, now = Date.now }) {
  let nextSample = -Infinity;
  let reachedLead;
  const fresh = notice => {
    const at = notice?.at ?? notice;
    return at > 0 && now() - at >= 0 && now() - at <= NOTICE_MS;
  };
  const findDog = async uuid => (await action('get_entities', { type: DOG, radius: 24 }))
    ?.entities?.find(dog => dog.uuid === uuid && dog.health > 8 && dog.sitting === false
      && dog.sleeping === false && !dog.recentlyHurt && dog.pos?.length === 3 && dog.pos.every(Number.isFinite));

  return async (player, uuid) => {
    if (!uuid || !safe(player) || now() < nextSample) return player;
    nextSample = now() + 1_000;
    const leadNotice = await readNotice();
    if (!fresh(leadNotice)) {
      reachedLead = undefined;
      return player;
    }
    const target = leadNotice?.target;
    const allowed = scentTargets.getStore();
    if (allowed && !allowed.includes(target)) return player;
    const lead = await findDog(uuid);
    if (!lead) return player;
    const goals = knownWalkGoals();
    const toGoal = pos => Math.min(...goals.map(([gx, gy, gz]) => Math.hypot(pos[0] - gx, pos[1] - gy, pos[2] - gz)));
    const ownerPos = [player.position.x, player.position.y, player.position.z];
    const openCuedWall = async (current, dog, notice) => {
      if (!safe(current) || !fresh(notice) || !notice.digWall || notice.target !== target) return false;
      const noticedSpot = notice.dog === uuid ? notice.digSpot : undefined;
      const digSpot = scentDigCueTarget(dog, undefined, noticedSpot);
      if (!digSpot || gap(current, [digSpot[0] + 0.5, digSpot[1], digSpot[2] + 0.5]) > 4.5
          || (goals && toGoal(digSpot) >= toGoal([current.position.x, current.position.y, current.position.z]))) return false;
      if (!await followPhase.run(true, () => mineScentDigCue(action, dog, { noticedSpot }))) return false;
      reachedLead = undefined;
      report('scent_wall_opened', { dog: uuid, target, digSpot });
      return true;
    };
    if (await openCuedWall(player, lead, leadNotice)) return (await action('observe')) ?? player;
    if (gap(player, lead.pos) <= 2.5) return player;
    // Once the player can see where it is going, the nose only helps while Mushroom is ahead (02oTYo: the player
    // tunnelled to 8 blocks from the portal room and was pulled back to him 14 blocks out, over and over, for 12 minutes).
    if (goals && toGoal(lead.pos) >= toGoal(ownerPos) - 1) return player;
    // A fresh notice for the same stationary lead must not pull the player back after catching up.
    if (reachedLead?.uuid === uuid && reachedLead.target === target
        && Math.hypot(...lead.pos.map((value, axis) => value - reachedLead.pos[axis])) < 1.5) return player;

    return followPhase.run(true, async () => {
      const start = performance.now();
      const visited = [];
      const rejected = new Set();
      let current = player;
      let dog = lead;
      let steps = 0;
      let progressBlocks = 0;
      let reason = 'reassess';
      report('following_scent', { state: 'started', dog: uuid, target, toward: dog.pos });
      try {
        if (followMoving) {
          let tracked = lead.pos;
          const followed = await followMoving(uuid, current, async () => {
            const notice = await readNotice();
            if (!fresh(notice) || notice?.target !== target) return undefined;
            const sample = await findDog(uuid);
            if (!sample) return undefined;
            tracked = sample.pos;
            return tracked;
          }, { radius: 2, linger: 1_500, maxTicks: 500, pollMs: 200 });
          current = followed.player ?? current;
          progressBlocks += followed.progressBlocks ?? 0;
          if (followed.reason === 'caught up') {
            const notice = await readNotice();
            if (notice?.digWall && await openCuedWall(current, await findDog(uuid), notice)) {
              reason = 'opened wall';
              return (await action('observe')) ?? current;
            }
            reachedLead = { uuid, target, pos: tracked };
          }
          if (!followed.fallback || !safe(current)) {
            reason = followed.reason ?? 'live follow ended';
            return current;
          }
          dog = await findDog(uuid);
          if (!dog) {
            reason = 'Mushroom stopped leading';
            return current;
          }
        }
        while (steps < FOLLOW_STEPS) {
          const { x, y, z } = current.position;
          const separation = gap(current, dog.pos);
          if (separation <= 2.5) {
            if (await openCuedWall(current, dog, await readNotice())) {
              reason = 'opened wall';
              return (await action('observe')) ?? current;
            }
            reason = 'caught up';
            reachedLead = { uuid, target, pos: dog.pos };
            break;
          }
          visited.push([x, y, z].map(Math.floor));
          await advance(current, dog.pos.map(Math.floor), visited, rejected, {
            pos: dog.pos, distance: Math.max(4, separation), avoidWaterShortcut: true,
          }, target);
          const after = await action('observe');
          if (after?.position) current = after;
          if (!safe(after)) {
            reason = 'unsafe';
            break;
          }
          const gained = separation - gap(after, dog.pos);
          if (gained <= 0.25) {
            reason = 'no gain toward Mushroom';
            break;
          }
          steps++;
          progressBlocks += gained;
          const currentNotice = await readNotice();
          if (!fresh(currentNotice) || currentNotice?.target !== target) {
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
        // A follow that gained nothing yields to our own route for a while: he waits across water we won't wade, or he
        // potters just outside reach so every follow 'catches up' without a step (IcfbId lost two minutes that way).
        nextSample = now() + (progressBlocks < 1 && reason !== 'opened wall' ? STALLED_FOLLOW_BACKOFF_MS : 350);
        report('following_scent', { state: 'finished', dog: uuid, reason, steps, target, progressBlocks,
          elapsedMs: Math.round(performance.now() - start) });
      }
    });
  };
}
