import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { canHopToward } from './expedition-unstuck.mjs';

/** Connect to the disposable world's local path bridge. */
export function baritoneClient(save, port = process.env.MUSHROOM_EXPEDITION_BARITONE_PORT, record = () => {}) {
  const number = Number(port);
  assert.ok(Number.isInteger(number) && number >= 1024 && number <= 65535,
    'Set MUSHROOM_EXPEDITION_BARITONE_PORT to the path bridge port');
  return async (path, body) => {
    // 7xP36i: a stalled integrated server may lose a reply after movement
    // succeeded. Only status is read-only. Never resubmit a movement command.
    for (let attempt = 1; ; attempt++) {
      const started = performance.now();
      try {
        const response = await fetch(`http://127.0.0.1:${number}${path}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedSave: save, ...body }), redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
        const result = await response.json();
        assert.ok(response.ok && result.ok, `Baritone ${path} failed: ${result.error ?? response.status}`);
        return result;
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        record('path-timeout', { path, attempt, elapsedMs: Math.round(performance.now() - started) });
        if (path !== '/path_status' || attempt > 1) {
          throw new Error(`Native bridge path unavailable: ${path} timed out`, { cause: error });
        }
      }
    }
  };
}

const ROCK_OR_SOIL = /\bblocked by minecraft:(?:dirt|grass_block|coarse_dirt|rooted_dirt|sand|red_sand|gravel|clay|stone|cobblestone|andesite|diorite|granite|deepslate) at /;

function safe(player, dimension = 'minecraft:overworld') {
  return player?.inWorld && player.dimension === dimension && !player.dead
    && !player.inWater && !player.onFire && player.health >= 8
    && !player.threats?.some(threat => threat.distance <= 16);
}

/** Let Baritone try one blocked route, then return control to the ordinary mover. */
export function blockedWalkRecovery(action, bridge, record = () => {}, { pause, afterPause, dig, needsLight, lightAndCheck, together, preparedRidge = false } = {}) {
  let lastObstruction;
  return async (args, walked, blockedAt) => {
    if ((!preparedRidge && (!canHopToward(walked) || !ROCK_OR_SOIL.test(walked.reason)))
        || !Array.isArray(args.pos) || args.pos.length !== 3 || !args.pos.every(Number.isFinite)
        || !Number.isInteger(args.maxTicks) || args.maxTicks < 1) return walked;
    const player = await action('observe');
    if (!safe(player) || !player.onGround) return walked;
    const [x, y, z] = args.pos.map(Math.floor);
    const from = [player.position.x, player.position.y, player.position.z].map(Math.floor);
    const obstruction = `${from}:${x},${y},${z}:${walked.reason}`;
    if (obstruction === lastObstruction) return walked;
    lastObstruction = obstruction;
    record(preparedRidge ? 'ridge-start' : 'path-blocked', { from, target: [x, y, z], reason: walked.reason });
    await action('stop');
    const stopped = await action('observe');
    if (!safe(stopped) || stopped.agent?.moveTicksLeft !== 0) return walked;
    const maxTicks = preparedRidge ? Math.min(920, args.maxTicks) : Math.min(360, 2 * args.maxTicks);
    const deadline = performance.now() + 4000 + 125 * maxTicks;
    let status;
    let paused = false;
    const started = performance.now();
    for (let attempt = 0; attempt < 2; attempt++) {
      let dark = false;
      const remaining = maxTicks - Math.ceil((performance.now() - started) / 50) * attempt;
      if (remaining <= 0) return walked;
      status = undefined;
      try {
        status = await bridge('/path_to', { pos: { x, y, z }, maxTicks: remaining, allowBreak: true, allowPlace: true });
        record('path-started', { status, target: [x, y, z], reason: walked.reason });
        while (status.state === 'pathing' && performance.now() < deadline) {
          const observed = await action('observe');
          if (!safe(observed) || observed.agent?.moveTicksLeft > 0) break;
          paused = Boolean(await pause?.(observed));
          if (paused) break;
          if (!attempt && observed.onGround && await needsLight?.(observed)) {
            dark = true;
            break;
          }
          status = await bridge('/path_status', {});
          if (status.state === 'pathing') await sleep(125);
        }
      } finally {
        if (!status || status.inputsHeld || status.state === 'pathing') status = await bridge('/path_cancel', {});
        assert.equal(status.inputsHeld, false, 'Baritone still owns movement after recovery');
        record('path-terminal', { status, target: [x, y, z] });
      }
      if (paused && preparedRidge && !attempt) {
        const interrupted = await afterPause?.(await action('observe'));
        if (interrupted) return interrupted;
        const stance = await action('observe');
        if (!safe(stance) || !stance.onGround || stance.screen || stance.agent?.moveTicksLeft !== 0
            || !await together?.()) return walked;
        paused = false;
        continue;
      }
      if (!dark) break;
      // The torch and inventory grid belong to Rules. Never touch them while path inputs are held.
      const landed = await action('observe');
      if (!safe(landed) || !landed.onGround || !await lightAndCheck?.(landed)) return walked;
      const resume = await action('observe');
      if (!safe(resume) || !resume.onGround || resume.screen || resume.agent?.moveTicksLeft !== 0) return walked;
    }
    if (paused) {
      return (await afterPause?.(await action('observe'))) ?? walked;
    }
    if (status.state !== 'arrived' && status.state !== 'failed') return walked;
    const current = await action('observe');
    if (!safe(current)) return walked;
    // dmrGvt: after moving to another block, retry from there before digging a stale obstruction.
    const feet = [current.position.x, current.position.y, current.position.z].map(Math.floor);
    if (status.state === 'failed' && feet.every((value, i) => value === from[i])) {
      // The mover already named the block in the way ("blocked by minecraft:stone at x,y,z; break it or go around").
      // When Baritone can't clear it in time, break that block and step again, as a player would (kQMCZc: 25
      // 4-second Baritone timeouts in a row, each followed by a sidestep, left the player tunnelling along a hillside
      // for ten minutes 20 blocks from the stronghold).
      if (blockedAt && [blockedAt.x, blockedAt.y, blockedAt.z].some((v, i) => Math.floor(v) !== from[i])) return walked;
      const named = walked.reason.match(/ at (-?\d+),(-?\d+),(-?\d+) /)?.slice(1).map(Number);
      if (!dig || !named || !(await dig(named))?.broken) return walked;
      record('path-dug', { from, target: [x, y, z], block: named });
    }
    // The native mover owns the exact stop distance and final arrival check.
    return await action('go_to', { ...args, maxTicks: Math.min(args.maxTicks, 20) });
  };
}

// A larger drop needs a surveyed landing before pursuit can continue.
const MAX_UNSURVEYED_DESCENT = 3;
const belowStandingGround = (target, standingY) => standingY - target[1] > MAX_UNSURVEYED_DESCENT;

/** Hold the path lease while Baritone updates its target from the live entity. */
export async function followMovingEntity(action, bridge, record, uuid, player, sampleTarget,
  { radius = 3, linger = 0, maxTicks = 300, pollMs = 200, leaseMs = Math.max(18_000, maxTicks * 60),
    now = () => performance.now(), wait = sleep } = {}) {
  const dimension = player?.dimension;
  if (!safe(player, dimension) || !player.onGround || player.screen || !player.position) return { player, fallback: false };
  let standingY = player.position.y;
  const initialTarget = await sampleTarget();
  if (!initialTarget) return { player, fallback: false, reason: 'target stopped' };
  if (belowStandingGround(initialTarget, standingY)) {
    return { player, fallback: true, reason: 'target below standing ground' };
  }
  await action('stop');
  let status;
  let reason = 'follow deadline';
  let progressBlocks = 0;
  let closestGap;
  let widestGap = 0;
  let lastGap;
  try {
    try {
      status = await bridge('/follow_entity', { uuid, radius, maxTicks });
    } catch (error) {
      reason = String(error);
      return { player, fallback: true };
    }
    record('path-started', { mode: 'follow_entity', dog: uuid, radius, status });
    const deadline = now() + leaseMs;
    let progressAt = now();
    let closeAt;
    let last = [player.position.x, player.position.y, player.position.z];
    while (status.state === 'pathing' && now() < deadline) {
      await wait(pollMs);
      player = await action('observe');
      if (!safe(player, dimension) || player.screen || !player.position) {
        reason = 'unsafe';
        return { player, fallback: false, progressBlocks };
      }
      const target = await sampleTarget();
      if (!target) {
        reason = 'target stopped';
        return { player, fallback: false, progressBlocks };
      }
      if (belowStandingGround(target, standingY)) {
        reason = 'target below standing ground';
        return { player, fallback: true, progressBlocks, reason };
      }
      if (player.onGround) standingY = player.position.y;
      const current = [player.position.x, player.position.y, player.position.z];
      const gap = Math.hypot(...current.map((value, axis) => value - target[axis]));
      lastGap = gap;
      closestGap = Math.min(closestGap ?? gap, gap);
      widestGap = Math.max(widestGap, gap);
      if (gap <= radius) {
        closeAt ??= now();
        progressAt = now();
        if (now() - closeAt >= linger) {
          reason = 'caught up';
          return { player, fallback: false, progressBlocks, reason };
        }
      } else {
        closeAt = undefined;
      }
      const previousGap = Math.hypot(...last.map((value, axis) => value - target[axis]));
      if (previousGap - gap >= 0.75) {
        progressAt = now();
        progressBlocks += previousGap - gap;
        last = current;
      }
      if (now() - progressAt >= 5_000) {
        reason = 'no gain toward moving target';
        break;
      }
      status = await bridge('/path_status', {});
    }
    if (status.state !== 'pathing') reason = status.reason ?? 'path ended';
    // When a lease ends while still keeping pace close to a moving target, re-acquire live follow
    // rather than falling back to stale fixed waypoints that lose ground on ice (#541).
    const keepingPace = (reason === 'follow deadline' || reason === 'tick_timeout')
      && progressBlocks >= 1 && lastGap !== undefined && lastGap <= 6;
    return { player, fallback: !keepingPace, progressBlocks, reason };
  } finally {
    if (!status || status.inputsHeld || status.state === 'pathing') {
      // Cancellation is also required if the start request reached the bridge but its response was lost.
      const stopped = await bridge('/follow_stop', {}).catch(() => null);
      status = stopped ?? status;
      // Baritone drops the goal on its next client tick: give the cancel a moment to land before judging it.
      for (let wait = 0; wait < 10 && status && (status.inputsHeld || status.state === 'pathing'); wait++) {
        await sleep(100);
        status = await bridge('/path_status', {}).catch(() => null) ?? status;
        if (status.state === 'pathing' && wait === 4) status = await bridge('/follow_stop', {}).catch(() => null) ?? status;
      }
    }
    if (status) assert.ok(!status.inputsHeld && status.state !== 'pathing', 'Baritone still owns follow movement');
    record('path-terminal', { mode: 'follow_entity', dog: uuid, status, reason, progressBlocks, closestGap, widestGap });
  }
}

/** A dry ore seam can justify a short intermediate goal. Leave cheap climbs and detours to Baritone. */
export function ridgeWaypoint(start, goal, area) {
  const [x,y,z] = start;
  const dx = Math.sign(goal[0]-x), dz = Math.sign(goal[2]-z);
  const length = Math.abs(goal[0]-x)+Math.abs(goal[2]-z);
  if (goal[1] !== y || Math.abs(dx)+Math.abs(dz) !== 1 || length > 30 || length < 8
      || !area?.cells || area.stats?.unloadedChunks) return null;
  const blocks = new Map();
  for (const cell of area.cells) {
    const along = (cell.x-x)*dx+(cell.z-z)*dz;
    const side = (cell.z-z)*dx-(cell.x-x)*dz;
    if (Math.abs(side) <= 2 && along >= 0 && along <= length
        && /:(?:water|lava|gravel|sand|fire|magma_block)$/.test(cell.b)) return null;
    blocks.set([along,cell.y-y,side].join(), cell.b);
  }
  const at = (i,h,s=0) => blocks.get([i,h,s].join());
  const solid = b => /^minecraft:(?:stone|cobblestone|andesite|granite|diorite|obsidian|coal_ore|iron_ore)$/.test(b);
  const seam = [];
  let ore = false;
  for (let i=1;i<length;i++) {
    if (!at(i,0) || at(i,0)==='minecraft:air') continue;
    if (![ -1,0,1,2,3,4 ].every(h=>solid(at(i,h)))) return null;
    for (const h of [0,1]) {
      if (at(i,h)==='minecraft:obsidian') return null;
      ore ||= at(i,h).endsWith('_ore');
    }
    seam.push(i);
  }
  if (!ore || seam.length < 3 || seam.length > 16 || seam.at(-1)-seam[0]+1 !== seam.length) return null;
  // Require at least as much solid wall on both sides as the entire cut is long.
  for (let side=-seam.length;side<=seam.length;side++) {
    if (![0,1,2,3,4].every(h=>solid(at(seam[0],h,side)))) return null;
  }
  const mid = seam[Math.floor(seam.length/2)];
  return [x+mid*dx,y,z+mid*dz];
}

/** A regroup invalidates the old movement command. Survey from the actual landing before trying once more. */
export async function ridgeRoute(start, args, walk, observe, together) {
  const began = performance.now();
  const first = await walk(start, args);
  if (first?.reason !== 'interrupted: regrouped with Mushroom') return first;
  const player = await observe();
  if (!safe(player) || !player.onGround || player.screen || player.agent?.moveTicksLeft !== 0
      || !await together()) return first;
  const maxTicks = args.maxTicks - Math.ceil((performance.now() - began) / 50);
  return maxTicks > 0 ? walk(player, { ...args, maxTicks }) : first;
}
