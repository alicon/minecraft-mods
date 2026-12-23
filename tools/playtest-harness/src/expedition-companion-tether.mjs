import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import { dryWaypoint, hasDrySupport, hasStrongholdSupport as hasFooting, overlapsFootprint } from './expedition-navigation.mjs';
import { knownWalkGoals } from './walk-progress.mjs';

// The tile a creature stands in. On a slab (y 16.5) that is the cell above the slab, not the slab itself.
export function standingTile([x, y, z]) {
  return [Math.floor(x), Math.ceil(y - 0.01), Math.floor(z)];
}

const DOG = 'mushroom_yorkie:mushroom_yorkie';
const MAX_GAP = 12;
const LOCAL_FOLLOW_RANGE = 32;
const SHORT_ROUTE_GAP = 24;
const RESUME_GAP = 8;
const DEPARTURE_GAP = 6;
const REGROUP_SPOT_RADIUS = 3;
const WAIT_MS = 10_000;
const MOVING_FOLLOW_WAIT_MS = 2_000;
export const CATCH_UP_PROGRESS = 0.75;
const SIGHT_WINDOW_TICKS = 60;

function calm(player) {
  return player?.inWorld && !player.dead && !player.inWater && !player.onFire
    && !player.screen && player.health >= 8;
}

function safeToWait(player) {
  return calm(player) && !player.threats?.some(threat => threat.distance <= 8);
}

function following(dog) {
  return dog?.health > 0 && dog.sitting === false && dog.sleeping === false;
}

function distanceTo(point, dog) {
  return Math.hypot(point[0] + 0.5 - dog.pos[0], point[1] - dog.pos[1], point[2] + 0.5 - dog.pos[2]);
}

function nearRegroupSpot(regroup, position) {
  return regroup && Math.hypot(...regroup.position.map((coordinate, axis) => coordinate - position[axis]))
    <= REGROUP_SPOT_RADIUS;
}

function backStep(trail, player, dog) {
  const { x, y, z } = player.position;
  return trail.findLast(([tx, ty, tz]) =>
    Math.abs(ty - y) <= 1 && Math.hypot(tx + 0.5 - x, ty - y, tz + 0.5 - z) <= 6
    && distanceTo([tx, ty, tz], dog) <= dog.distance - 1);
}

export function supportsPaws([x, y, z], cell) {
  return cell.y === y - 1 && hasDrySupport(cell.b) && overlapsFootprint({ x, z }, cell.x, cell.z, 0.42);
}

export async function hasCompanionWalkRoute(action, player, dog) {
  if (!player.onGround || player.inWater) return false;
  const { x, y, z } = player.position;
  const owner = standingTile([x, y, z]);
  const start = standingTile(dog.pos);
  if (String(start) === String(owner)) return true;
  const center = owner.map((coordinate, axis) => Math.floor((coordinate + start[axis]) / 2));
  const size = owner.map((coordinate, axis) => Math.abs(coordinate - start[axis]) + 9);
  const survey = await action('get_blocks', { center, size, format: 'json' });
  if (!survey?.cells || survey.stats?.unloadedChunks !== 0) return false;
  const support = survey.cells.find(({ x, y, z, b }) => x === start[0] && y === start[1] - 1 && z === start[2]
    && hasFooting(b)) ?? survey.cells.find(cell => supportsPaws(dog.pos, cell));
  if (!support) return false;
  const from = [support.x, support.y + 1, support.z];
  if (String(from) === String(owner)) return true;
  // Search from the dog with one-block steps. A drop the owner can take down
  // into a hollow does not prove that Mushroom can climb out the same way.
  return Boolean(dryWaypoint(survey.cells, from, [], undefined, 'surface', undefined, undefined, [owner], { survey }));
}

export function createCompanionTether(action, regroup, report, {
  now = () => performance.now(), wait = setTimeout, knownGoals = knownWalkGoals, movingFollow = false,
} = {}) {
  let context;
  let recovering = false;
  let pausedPath;

  const findDog = async uuid => (await action('get_entities', { type: DOG, radius: 128 }))
    ?.entities.find(entity => entity.uuid === uuid && entity.health > 0);

  async function separation(player, uuid, destination) {
    if (recovering || !player?.inWorld || !Number.isFinite(player.gameTime)) return;
    if (context?.uuid !== uuid || context.dimension !== player.dimension || context.tick > player.gameTime) {
      context = { uuid, dimension: player.dimension, tick: -Infinity, sightings: [], trail: [] };
    }
    const waitingOnShorterDeparture = destination && context.lastRegroup?.count >= 2
      && !context.lastRegroup.rejectedDeparture;
    if (player.gameTime - context.tick < 6 && !waitingOnShorterDeparture) return;
    context.tick = player.gameTime;
    const dog = await findDog(uuid);
    if (!following(dog)) {
      context.sightings.length = 0;
      context.trail.length = 0;
      context.lastRegroup = undefined;
      return;
    }
    if (!nearRegroupSpot(context.lastRegroup, dog.pos)) context.lastRegroup = undefined;

    const sameWindow = context.sightings.filter(({ tick }) => player.gameTime - tick <= SIGHT_WINDOW_TICKS);
    const growing = sameWindow.some(({ gap }) => dog.distance - gap >= 2);
    context.sightings = [...sameWindow, { tick: player.gameTime, gap: dog.distance }];
    // With mobs close a player doesn't stand and wait, but doesn't walk on away from Mushroom either (rPBaFX: night
    // zombies kept the tether yielding while the route walked 75 blocks on and left him behind). Steps that lead
    // farther from a dog already past the gap turn into going back to him.
    // GFHB1M: keep the same sight range as regroup, but never wait for a distant dog to cross unknown terrain.
    if (!safeToWait(player) || dog.distance > LOCAL_FOLLOW_RANGE) {
      return calm(player) && dog.distance > MAX_GAP && destination
        && distanceTo(destination, dog) > dog.distance ? { dog } : undefined;
    }
    const point = [player.position.x, player.position.y, player.position.z].map(Math.floor);
    if (player.onGround && String(point) !== String(context.trail.at(-1))) {
      context.trail = [...context.trail.slice(-31), point];
    }
    // Repeated backtracking to the same safe spot cannot bring the dog through
    // an unfinished passage. Finish a short known route, then regroup.
    const finishingShortRoute = context.lastRegroup?.count >= 2 && dog.health > 8 && knownGoals()?.length;
    if (context.lastRegroup && waitingOnShorterDeparture && !knownGoals()?.length && player.onGround
        && dog.distance <= DEPARTURE_GAP && distanceTo(destination, dog) > DEPARTURE_GAP) {
      // On the snowy slope, each return led straight back into the same long
      // waypoint. Give the terrain planner one chance to take a shorter step.
      return { dog, rejectDeparture: true };
    }
    const limit = finishingShortRoute ? SHORT_ROUTE_GAP : MAX_GAP;
    const nearLimit = dog.distance >= limit - 2;
    const farther = destination && nearLimit ? distanceTo(destination, dog) : dog.distance;
    const wouldSeparate = farther > limit && farther - dog.distance >= 2;
    if (wouldSeparate || (dog.distance > limit && (growing || finishingShortRoute))) return { dog };
  }

  async function pausePath(player, uuid) {
    pausedPath = player?.onGround ? await separation(player, uuid) : undefined;
    return Boolean(pausedPath);
  }

  async function beforeTravel(player, uuid, destination) {
    if (!calm(player)) return;
    const decision = pausedPath?.dog.uuid === uuid && context?.dimension === player.dimension
      ? pausedPath : await separation(player, uuid, destination);
    pausedPath = undefined;
    if (!decision) return;
    // OV9DJ9: finish crossing to solid ground before stopping to regroup.
    const stance = await action('observe');
    if (!stance?.onGround || !calm(stance) || stance.dimension !== player.dimension) return;
    const { dog } = decision;
    if (decision.rejectDeparture) {
      context.lastRegroup.rejectedDeparture = true;
      const { x, y, z } = stance.position;
      report('companion_tether', { state: 'rejected_departure', dog: uuid, gap: dog.distance, destination,
        projectedGap: distanceTo(destination, dog) });
      return { arrived: false, reason: 'interrupted: waypoint would leave Mushroom behind', position: [x, y, z] };
    }

    recovering = true;
    try {
      await catchUp(stance, dog, context.trail);
      const current = await action('observe');
      if (current?.position && current.dimension === stance.dimension) {
        const { x, y, z } = current.position;
        const from = stance.position;
        // A movement command planned before backtracking belongs to the old stance.
        if (String(standingTile([x, y, z])) !== String(standingTile([from.x, from.y, from.z]))) {
          return { arrived: false, reason: 'interrupted: regrouped with Mushroom', position: [x, y, z] };
        }
      }
    } finally {
      context.sightings.length = 0;
      recovering = false;
    }
  }

  function recordRegroup(uuid, dog) {
    if (dog?.pos) {
      const previous = context.lastRegroup;
      // The original spot stays fixed so pacing within it does not erase the
      // returns or let later returns gradually shift the reference position.
      context.lastRegroup = nearRegroupSpot(previous, dog.pos)
        ? { ...previous, count: previous.count + 1 }
        : { position: dog.pos, count: 1 };
    }
    report('companion_tether', { state: 'regrouped', dog: uuid, gap: dog?.distance,
      position: dog?.pos, evidence: 'walkable_route' });
  }

  async function catchUp(player, dog, trail) {
    const uuid = dog.uuid;
    const started = now();
    report('companion_tether', { state: 'hold', dog: uuid, gap: dog.distance, gameTime: player.gameTime });
    await action('stop');
    if (!safeToWait(player) || dog.distance > LOCAL_FOLLOW_RANGE) {
      report('companion_tether', { state: 'return', dog: uuid, threats: !safeToWait(player) });
      const returned = await regroup(uuid, dog.pos, trail);
      recordRegroup(uuid, returned);
      return;
    }
    // ltaf0H: when Mushroom has a walkable route, give him the full catch-up window before turning back.
    const canFollow = await hasCompanionWalkRoute(action, player, dog);
    const step = !canFollow && player.onGround && backStep(trail, player, dog);
    if (step) await action('go_to', { pos: step, stopDistance: 0.4, maxTicks: 30 });

    let lastPosition = dog.pos;
    let closestGap = dog.distance;
    let progressAt = now();
    let reason = 'wait expired';
    do {
      const current = await action('observe');
      if (!safeToWait(current) || current.dimension !== player.dimension) {
        report('companion_tether', { state: 'yield', dog: uuid });
        return;
      }
      const followingDog = await findDog(uuid);
      if (followingDog) {
        if (!following(followingDog)) return;
        lastPosition = followingDog.pos;
        if (followingDog.distance <= RESUME_GAP && Math.abs(current.position.y - followingDog.pos[1]) <= 3
            && await hasCompanionWalkRoute(action, current, followingDog)) {
          recordRegroup(uuid, followingDog);
          return;
        }
        if (followingDog.distance <= closestGap - CATCH_UP_PROGRESS) {
          closestGap = followingDog.distance;
          progressAt = now();
        }
        if (!canFollow && movingFollow && current.onGround && followingDog.distance > RESUME_GAP
            && followingDog.distance <= 24 && followingDog.health >= 9 && !followingDog.recentlyHurt
            && now() - progressAt >= MOVING_FOLLOW_WAIT_MS) {
          reason = 'dog stopped closing the gap';
          break;
        }
      }
      const remaining = WAIT_MS - (now() - started);
      if (remaining <= 0) break;
      await wait(Math.min(500, remaining));
    } while (true);

    report('companion_tether', { state: 'return', dog: uuid, reason });
    const returned = await regroup(uuid, lastPosition, trail);
    recordRegroup(uuid, returned);
  }

  return { beforeTravel, pausePath };
}
