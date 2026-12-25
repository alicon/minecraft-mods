// #876: play with Mushroom the way an 8-year-old does, not the way a speedrunner does.
// Day out links the short profiles in one world. Single games include rapid commands, wandering off, overfeeding.
// The native scenario (ExpeditionNoellePlayClientScenario) checks the original Mushroom is alive, owned and
// close at the end; the invariant monitors (M3 follow, M7 stay, M8 friendly fire, M9 neglect) watch throughout.
import { setTimeout } from 'node:timers/promises';
import { CATCH_UP_PROGRESS } from './expedition-companion-tether.mjs';
import { safeInteractionFooting, showCompanionRecallFood } from './expedition-gear.mjs';
import { ARCHER, companionWaterAtFeet, isDistantDaylightSpider, settleOnDryStep } from './expedition-home.mjs';
import { headingError, headingTo } from './expedition-agility.mjs';
import { clearWalkingLine, dryWaypoint, hasDrySupport, isWaterColumnBlock } from './expedition-navigation.mjs';
import { withScentTargets } from './expedition-scent-follow.mjs';

export const DOG = 'mushroom_yorkie:mushroom_yorkie';
export const NOELLE_PROFILES = ['command-spam', 'stay-wander', 'feed-spam', 'pond-swim', 'zigzag-run', 'circle-run',
  'sheep-chase', 'pet-marathon', 'day-out'];
// Match the pond footprint in ExpeditionNoellePlayClientScenario.
export const POND = [21, 0, 0];
const NEAR_POND_EDGE = 18;
const FAR_POND_EDGE = 25;
const NEARBY_CREEPER_RANGE = 10;
const PLAY_THREAT_RANGE = 16;
const PLAY_SURVEY_RADIUS = [8, 4, 8];
const NEXT_PLAY_DISTANCE = 12;
const PLAY_TRAIL_SEGMENT = 8;
const POINTS_PER_LAP = 8;

export async function findMushroom(action, uuid, radius = 48) {
  return (await action('get_entities', { type: DOG, radius }))?.entities?.find(dog => dog.uuid === uuid);
}

const offset = ([x, y, z], [dx, dy, dz]) => [x + dx, y + dy, z + dz];

// Run around Mushroom in a loop, the way kids do when they want him to chase them.
export function circlePoints([x, y, z], radius = 6, points = POINTS_PER_LAP, laps = 2) {
  return Array.from({ length: points * laps + 1 }, (_, i) => {
    const angle = 2 * Math.PI * i / points;
    return [Math.round(x + radius * Math.cos(angle)) + 0, y, Math.round(z + radius * Math.sin(angle)) + 0];
  });
}

// 1nSRTb and uIpLvJ: let defense finish before resuming the interrupted play action.
async function waitForPlayToResume(action, wait, ready) {
  for (let second = 0; second < 30; second++) {
    await wait(1000);
    const player = await action('observe');
    if (!player?.inWorld || player.dead) break;
    if (await ready(player)) return true;
  }
  return false;
}

const visiblePlayThreats = player => player.threats?.filter(t => t.lineOfSight && t.distance <= PLAY_THREAT_RANGE);

// g3SaAD: stopping in the water gives an archer a second shot. Keep swimming only away from danger.
async function swimmingAway(action, [tx, , tz]) {
  const player = await action('observe');
  if (!player?.inWorld || player.dead || !player.inWater || player.onFire) return false;
  const visible = visiblePlayThreats(player);
  if (!visible?.some(t => ARCHER.test(t.type))) return false;
  const nearby = await action('get_entities', { radius: 24, max: 128 });
  const { x, z } = player.position;
  return visible.every(threat => {
    const pos = nearby?.entities?.find(e => e.id === threat.id)?.pos;
    return pos && (tx + 0.5 - x) * (x - pos[0]) + (tz + 0.5 - z) * (z - pos[2]) > 0;
  });
}

async function moveForPlay(action, waypoint, wait) {
  let result = await action('go_to', waypoint);
  if (!result?.arrived && result?.reason?.startsWith('interrupted: took damage') && await swimmingAway(action, waypoint.pos)) {
    result = await action('go_to', waypoint);
  }
  const interruptedBy = () => !result?.arrived
    && result?.reason?.match(/^interrupted: (?:committed to|defending against) (\S+)$/)?.[1];
  // Me3EDC: defense can resume mid-crossing. Keep the waypoint and share one recovery window.
  if (interruptedBy()) await waitForPlayToResume(action, wait, async player => {
    const type = interruptedBy();
    if (!player.threats?.every(threat => threat.type !== type || threat.lineOfSight === false)) return false;
    result = await action('go_to', waypoint);
    return !interruptedBy();
  });
  return result;
}

async function walk(action, pos, wait) {
  return (await walkResult(action, pos, wait))?.arrived === true;
}

async function walkResult(action, pos, wait, stopDistance = 1) {
  const waypoint = { pos, stopDistance, maxTicks: 400 };
  let result = await moveForPlay(action, waypoint, wait);
  // UEvWpT: after regrouping on another level, survey from the new footing before resuming play.
  if (result?.reason === 'interrupted: regrouped with Mushroom'
      && Math.floor(result.position?.[1]) === pos[1]) {
    result = await moveForPlay(action, waypoint, wait);
  }
  // jLwUdU: a step back from a close creeper is a pause, not a failed walk. Let it pass and resume the route.
  for (let backoff = 0; backoff < 3 && result?.reason === 'backed away from a creeper'; backoff++) {
    await waitForPlayToResume(action, wait, async player => {
      if (player.threats?.some(({ type, distance }) => type === 'minecraft:creeper' && distance <= 6)) return false;
      result = await moveForPlay(action, waypoint, wait);
      return true;
    });
  }
  return result;
}

const onDryPlayGround = player => player?.position && player.inWorld && !player.dead
  && player.onGround && !player.inWater && !player.onFire;

async function walkPlayStep(action, pos, wait) {
  const moved = await moveForPlay(action, { pos, stopDistance: 0.3, maxTicks: 55 }, wait);
  if (moved?.reason === 'backed away from a creeper') return 'retreated';
  // kzX6On: settle into a planned step down when the walker stops over its edge.
  const atLanding = moved?.arrived || moved?.reason?.startsWith('landed at y ');
  return atLanding && await settleOnDryStep(action, pos, wait) ? 'reached' : 'blocked';
}

async function walkPlayTrail(action, route, wait) {
  for (const pos of route) {
    if (await walkPlayStep(action, pos, wait) !== 'reached') return false;
  }
  return true;
}

function trailStops(start, route) {
  return [start, ...route].filter((pos, index, trail) => {
    const previous = trail[index - 1];
    const next = trail[index + 1];
    return !previous || !next || index % PLAY_TRAIL_SEGMENT === 0
      || previous[1] !== pos[1] || next[1] !== pos[1]
      || pos.some((axis, i) => axis - previous[i] !== next[i] - axis);
  });
}

function includeFallingWater(cells, bottom) {
  const occupied = new Set(cells.map(({ x, y, z }) => `${x},${y},${z}`));
  const falling = [];
  // CFKqBz: open space below a waterfall can fill while Noelle walks toward it.
  for (const { x, y, z, b } of cells) {
    if (!isWaterColumnBlock(b)) continue;
    for (let below = y - 1; below >= bottom; below--) {
      const key = `${x},${below},${z}`;
      if (occupied.has(key)) break;
      occupied.add(key);
      falling.push({ x, y: below, z, b: 'minecraft:water' });
    }
  }
  return [...cells, ...falling];
}

// An optional outing should turn back while the way home is clear (VKzIBm).
async function dangerAhead(action, next) {
  const player = await action('observe');
  const visible = visiblePlayThreats(player);
  if (!visible?.length) return false;
  const { entities } = await action('get_entities', { radius: 24, max: 128 });
  const nearby = entities.filter(entity => entity.pos && visible.some(t => t.id === entity.id));
  const closing = nearby.some(entity => {
    const seen = visible.find(t => t.id === entity.id);
    const gap = Math.hypot(...entity.pos.map((v, i) => v - next[i] - (i === 1 ? 0 : 0.5)));
    // lULsPY: use the scout's daylight rule at the next stop, including the height of the trail.
    return gap < seen.distance && gap <= 12 && !isDistantDaylightSpider(player, { ...seen, distance: gap });
  });
  return closing && nearby.map(({ pos }) => ({ pos, radius: 8, halfHeight: 5 }));
}

async function wanderAndReturn(action, wait, avoid) {
  const player = await action('observe');
  if (!onDryPlayGround(player)) throw new Error('Noelle needs dry footing before wandering away');
  const start = [player.position.x, player.position.y, player.position.z].map(Math.floor);
  const range = 40;
  const verticalRadius = avoid ? 9 : 6;
  let route, step;
  const banks = [];
  for (const [dx, dz] of avoid ? [[-1, 0], [0, -1], [0, 1], [1, 0]] : [[1, 0]]) {
    // tpfUBw: try other directions first. Only circle back on this side of camp if the
    // whole trail stays outside threat range, even for archers shooting from below.
    const around = avoid && dx === 1;
    const hazards = around
      ? avoid.map(({ pos }) => ({ pos, radius: PLAY_THREAT_RANGE, halfHeight: PLAY_THREAT_RANGE })) : avoid;
    const ahead = n => offset(start, [dx * n, 0, dz * n]);
    const survey = await action('get_blocks', {
      center: ahead(range / 2), size: avoid ? [55, 19, 55] : [63, 13, 63], format: 'json',
    });
    if (!survey?.cells || survey.stats?.unloadedChunks !== 0) continue;
    const terrain = includeFallingWater(survey.cells, start[1] - verticalRadius);
    const plan = cells => dryWaypoint(cells, start, [], ahead(range), 'grass', undefined, hazards, undefined, {
      survey, minimumRange: range, searchSteps: 96, plannedRoute: steps => { route = steps; },
      acceptEndpoint: ([x, , z]) => !avoid || dx * (x - start[0]) + dz * (z - start[2]) >= range * 0.8,
      stayOutsideHazards: Boolean(avoid), avoidOverheadCover: Boolean(avoid),
    });
    plan(terrain);
    if (!avoid && route) {
      // Check for a low roof before luring mobs from the shade toward the dog.
      const rock = new Set(terrain.filter(c => /:(?:stone|sandstone|deepslate|dirt)$/.test(c.b))
        .map(({ x, y, z }) => String([x, y, z])));
      const covered = route.find(([x, y, z]) => [2, 3, 4, 5, 6].some(h => rock.has(String([x, y + h, z]))));
      if (covered) return wanderAndReturn(action, wait, [{ pos: covered, radius: 12, halfHeight: 6 }]);
    }
    if (route) break;
    if (avoid && !around) banks.push({ terrain, ahead, plan, dx, dz });
  }
  // PVyQiP: one scoop from a two-block sand bank can make a step both ways.
  // Plan the entire crossing first. Never dig a tunnel, drop down or break a supporting block.
  for (const { terrain, ahead, plan, dx, dz } of banks) {
    if (route) break;
    const blocks = new Map(terrain.map(cell => [[cell.x, cell.y, cell.z].join(), cell]));
    for (const side of [0, -1, 1]) {
      const along = n => offset(ahead(n), [side * dz, 0, -side * dx]);
      for (let n = 2; n < range; n++) {
        const [x, y, z] = along(n);
        const cap = blocks.get(String([x, y + 1, z]));
        if (cap?.b !== 'minecraft:sand' || blocks.get(String([x, y, z]))?.b !== 'minecraft:sand'
            || blocks.has(String([x, y + 2, z])) || blocks.has(String(along(n - 1)))) continue;
        plan(terrain.filter(cell => cell !== cap));
        if (route) step = [x, y + 1, z];
        break;
      }
      if (route) break;
    }
  }
  if (!route) throw new Error('Noelle could not find a dry 40-block route back to the stay spot');
  const stops = trailStops(start, route);
  const turnBack = async (i, danger) => {
    // Retrace the known dry trail before taking one more look for a safe route.
    const home = stops.slice(0, Math.max(1, i - 1)).reverse();
    if (!await walkPlayTrail(action, home, wait)) {
      throw new Error('Noelle could not retreat from danger on the play trail');
    }
    if (avoid) throw new Error('Noelle turned back from danger on the alternate trail');
    return wanderAndReturn(action, wait, danger);
  };
  for (let i = 1; i < stops.length; i++) {
    const danger = await dangerAhead(action, stops[i]);
    if (danger) return turnBack(i, danger);
    if (step && String(stops[i]) === String(step)) {
      const view = await action('get_blocks', { center: step, size: [3, 3, 3], format: 'json' });
      if (!view?.cells?.some(({ x, y, z, b }) => String([x, y, z]) === String(step) && b === 'minecraft:sand')
          || view.cells.some(({ b }) => isWaterColumnBlock(b) || b === 'minecraft:lava')
          || !(await action('break_block', { pos: step, maxTicks: 60 }))?.broken) {
        throw new Error('Noelle could not make a safe step up the sand bank');
      }
    }
    const result = await walkPlayStep(action, stops[i], wait);
    // TmBlIL: the escape moved us to safety. Avoid the interrupted step on
    // the new trail without guessing where the creeper is.
    if (result === 'retreated') return turnBack(i, [{ pos: stops[i], radius: 0 }]);
    if (result !== 'reached') throw new Error('Noelle could not reach the next step on the way out');
  }
  await wait(3000);
  if (!await walkPlayTrail(action, stops.slice(0, -1).reverse(), wait)) {
    throw new Error('Noelle could not walk back to the stay spot');
  }
  const next = route.findIndex(([x, , z]) => Math.hypot(x - start[0], z - start[2]) >= NEXT_PLAY_DISTANCE);
  return trailStops(start, route.slice(0, next + 1)).slice(1);
}

async function visiblePlayCreepers(action, player) {
  const type = 'minecraft:creeper';
  const visible = player.threats?.filter(threat => threat.type === type && threat.lineOfSight
    && threat.distance <= NEARBY_CREEPER_RANGE);
  if (!visible?.length) return;
  const view = await action('get_entities', { type, radius: NEARBY_CREEPER_RANGE });
  const positions = (view?.entities ?? []).filter(entity => entity.pos && visible.some(threat => threat.id === entity.id))
    .map(entity => entity.pos);
  return positions.length ? positions : undefined;
}

// zQjiut: sidestep across clear ground to keep watching the animal we are circling.
async function sidestepForPlay(action, player, destination) {
  const { x, y, z } = player.position;
  const goal = { x: destination[0] + 0.5, z: destination[2] + 0.5 };
  const length = Math.hypot(goal.x - x, goal.z - z);
  if (!Number.isFinite(player.yaw) || length <= 1 || length > 4 || player.threats?.length) return;
  const heading = headingTo(player.position, goal);
  const facing = (player.yaw % 360 + 540) % 360 - 180;
  const left = headingError(heading + 90, facing) < 90;
  const yaw = heading + (left ? 90 : -90);
  if (headingError(yaw, facing) > 45) return;
  const center = [x, y, z].map(Math.floor);
  const field = await action('get_blocks', { center, size: [13, 5, 13], format: 'json' });
  if (!field?.cells || field.stats?.unloadedChunks !== 0
      || field.cells.some(({ b }) => /:(?:ice|packed_ice|blue_ice|lava|fire|soul_fire|cactus)$/.test(b))) return;
  const blocks = new Map(field.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  if (!clearWalkingLine((...pos) => blocks.get(String(pos)), center, destination, [x, z], new Set())) return;
  // Leave room to coast. Only the observed landing can complete the leg.
  if (!await action('look', { yaw })) return;
  await action('move', { [left ? 'left' : 'right']: true, ticks: Math.round((length - 0.35) / 0.215) });
  return action('observe');
}

// Survey a change of level before moving. A free play destination can use a reachable alternative.
async function reachPlayDestination(action, uuid, destination, wait, { exact = false, watching = false } = {}) {
  let player = await action('observe');
  // bOHZbS: give a player still landing time to find footing before skipping the target.
  for (let attempt = 0; attempt < 5 && player?.inWorld && !player.dead && !player.onGround
      && !player.inWater && !player.onFire; attempt++) {
    await wait(100);
    player = await action('observe');
  }
  if (!onDryPlayGround(player)) return false;
  // 3mKdyW: for a free play spot, follow the retreat to safety instead of turning back into the patrol.
  const origin = player.position;
  const minimumRange = exact ? 0 : 3;
  const retreating = moved => !exact && moved?.reason === 'interrupted: retreating from a nearby threat';
  const finishRetreat = async () => {
    let clear = 0;
    if (await waitForPlayToResume(action, wait, landed => {
      const safe = onDryPlayGround(landed) && landed.threats?.every(t => t.lineOfSight === false)
        && Math.hypot(landed.position.x - origin.x, landed.position.z - origin.z) >= minimumRange;
      clear = safe ? clear + 1 : 0;
      return clear === 2;
    })) return true;
    throw new Error('Noelle could not get clear of danger on the way to the next spot');
  };
  let creepers = exact ? undefined : await visiblePlayCreepers(action, player);
  if (!creepers && destination[1] === Math.floor(player.position.y)) {
    // jp2E3O: a turn around a moving playmate can land beyond the bank, even at the same height.
    if (exact) {
      const [x, y, z] = destination;
      const ground = await action('get_blocks', { center: destination, size: [1, 3, 1], format: 'json' });
      if (ground?.stats?.unloadedChunks !== 0 || !ground.cells?.some(c =>
        c.x === x && c.y === y - 1 && c.z === z && hasDrySupport(c.b))) return false;
    }
    if (watching) {
      const landing = await sidestepForPlay(action, player, destination);
      if (landing) {
        if (!onDryPlayGround(landing) || Math.floor(landing.position.y) !== destination[1]) return false;
        if (Math.hypot(landing.position.x - destination[0] - 0.5, landing.position.z - destination[2] - 0.5) <= 1) return true;
      }
    }
    const moved = await walkResult(action, destination, wait);
    if (moved?.arrived) return true;
    if (retreating(moved)) return finishRetreat();
    player = await action('observe');
    if (!onDryPlayGround(player)) return false;
    if (exact && destination[1] === Math.floor(player.position.y)) return false;
    creepers = exact ? undefined : await visiblePlayCreepers(action, player);
  }
  const { x, y, z } = player.position;
  const start = [x, y, z].map(Math.floor);
  if (exact && destination.some((axis, i) => Math.abs(axis - start[i]) > PLAY_SURVEY_RADIUS[i])) return false;
  const dog = await findMushroom(action, uuid, 12);
  if (!dog) return false;
  const survey = await action('get_blocks', {
    center: start, size: PLAY_SURVEY_RADIUS.map(radius => 2 * radius + 1), format: 'json',
  });
  if (!survey?.cells || survey.stats?.unloadedChunks !== 0) return false;
  let route = [];
  // FPTQqh: choose dry ground away from a close creeper when the next play spot is flexible.
  dryWaypoint(survey.cells, start, [], creepers ? undefined : destination, 'grass',
    undefined, creepers, exact ? [destination] : undefined, {
      minimumRange, searchSteps: 8, stayNear: { pos: dog.pos, distance: 8 },
      hazardsUseBlockCenters: true, plannedRoute: path => { route = path; },
    });
  for (const step of route) {
    const moved = await walkResult(action, step, wait, 0.4);
    if (retreating(moved)) return finishRetreat();
    if (!moved?.arrived) return false;
  }
  return route.length > 0;
}

async function watchPlaymate(action, animal) {
  if (!Number.isInteger(animal?.id) || !(animal.health > 0) || animal.lineOfSight === false) return false;
  await action('look', { entityId: animal.id });
  return true;
}

// Mushroom should come to the owner within `seconds` once he is free to follow.
export async function cameAlong(action, uuid, {
  seconds = 20, near = 8, confirmations = 1, wait = setTimeout, onStall, atDestination,
} = {}) {
  let closeSamples = 0;
  let closestGap = Infinity;
  let lastProgress = 0;
  for (let second = 0; second < seconds; second++) {
    const dog = await findMushroom(action, uuid);
    // Turn around to watch Mushroom catch up, even when he is still swimming.
    await watchPlaymate(action, dog);
    if (dog && dog.distance <= near && (!atDestination || atDestination(dog.pos))) {
      if (++closeSamples >= confirmations) return true;
      closestGap = dog.distance;
      lastProgress = second;
      await wait(1000);
      continue;
    }
    closeSamples = 0;
    // skZuTs: go back when Mushroom stops closing the gap, then retry the destination once.
    if (onStall && dog?.health > 0 && !dog.sitting && !dog.sleeping) {
      if (dog.distance <= closestGap - CATCH_UP_PROGRESS) {
        closestGap = dog.distance;
        lastProgress = second;
      } else if (second - lastProgress >= 2) {
        if (!await onStall(dog.pos)) return false;
        onStall = undefined;
        continue;
      }
    } else {
      closestGap = Infinity;
    }
    await wait(1000);
  }
  return false;
}

// Seated Mushroom gets one empty-hand press to stand back up (the kid's "come on, boy").
async function release(action, uuid, press) {
  const dog = await findMushroom(action, uuid, 12);
  return dog && (!dog.sitting || press());
}

export function playLikeNoelle(action, uuid, start, profile, helpers) {
  return withScentTargets([], async () => {
    // 3paEV7: a player at play with empty hands never runs at an archer. The charge reflex left the zigzag,
    // dropped eight blocks off the grass into water after a skeleton 11 blocks away, and the player died there.
    await action('set_reflexes', { chargeRanged: false });
    return profile === 'day-out'
      ? dayOut(action, uuid, start, helpers)
      : playProfile(action, uuid, start, profile, helpers);
  });
}

// Always come back to the same patch of grass. Never reset the world or reacquire a dog by name.
async function dayOut(action, uuid, start, helpers) {
  const { rand = Math.random, wait = setTimeout, log = () => {} } = helpers;
  const home = start.map(Math.floor);
  const games = ['zigzag-run', 'circle-run'];
  if (rand() < 0.5) games.reverse();
  const activities = ['sheep-chase', 'pond-swim', 'stay-wander', ...games, 'pet-marathon'];
  helpers.onGames?.([...activities]);
  for (const [index, activity] of activities.entries()) {
    await playProfile(action, uuid, start, activity, helpers);
    if (!await arriveTogether(action, uuid, home, { wait, regroup: helpers.regroup, log, exact: true })) {
      throw new Error(`Noelle and Mushroom did not get home together after ${activity}`);
    }
    action.reportObjectiveProgress?.('day-out', index + 1);
    log(`Home together after ${activity} (${index + 1}/${activities.length})`);
  }
  return true;
}

async function playProfile(action, uuid, start, profile, { pet, stay, feed, regroup, wait = setTimeout, rand = Math.random, onExit,
  log = () => {} }) {
  if (!NOELLE_PROFILES.includes(profile)) throw new Error(`Unknown Noelle profile ${profile}`);
  const home = start.map(Math.floor);
  // zfafzV: finish a run together before Noelle takes off again.
  const waitAtFinish = seconds => cameAlong(action, uuid, {
    wait, seconds, near: 4, confirmations: 2,
    // j79KVE: if he stops closing the gap, call him once. Keep waiting even without a treat.
    onStall: async () => {
      if (await showCompanionRecallFood(action)) log('Calling Mushroom back to the finish with a treat');
      return true;
    },
  });
  // WGZK6d, XHT7bX: face the animal we’re circling at each turn, before starting the next leg.
  const circleLeg = async (animal, pos) => {
    const watching = await watchPlaymate(action, animal);
    if (watching) await wait(400);
    return reachPlayDestination(action, uuid, pos, wait, { exact: true, watching });
  };
  let playTrail;
  let incompleteLaps = false;
  const repeatPats = async (target, minimumPause, randomPause) => {
    const retries = 4;
    let accepted = 0;
    let inReach = false;
    for (let attempt = 0; attempt < target + retries && accepted < target; attempt++) {
      // tT6zp2: get back within reach after a missed cue and count only a confirmed response.
      inReach = await pet({ inPlace: inReach, confirmSitChange: true });
      if (!inReach) {
        const player = await action('observe');
        // sWdzol: when water interrupts a sit cue, regroup on dry ground before asking again.
        const dog = regroup && (player?.inWater || safeInteractionFooting(player))
          && await findMushroom(action, uuid, 12);
        if (dog?.pos && (player.inWater || await companionWaterAtFeet(action, dog.pos) === true)) {
          if (!await regroup(dog.pos, { waitForBank: true })) break;
          inReach = await pet({ inPlace: true, confirmSitChange: true });
        } else if (!safeInteractionFooting(player) && safeInteractionFooting({ ...player, threats: [] })) {
          if (!await waitForPlayToResume(action, wait, safeInteractionFooting)) break;
          inReach = await pet({ inPlace: false, confirmSitChange: true });
        }
      }
      if (inReach) {
        accepted++;
        action.reportObjectiveProgress?.(profile, accepted);
      } else if (attempt - accepted >= retries) {
        break;
      }
      await wait(minimumPause + Math.floor(rand() * randomPause));
    }
    return accepted;
  };
  if (profile === 'command-spam') {
    // Sit! Up! Sit! Up! ... as fast as small hands click.
    const accepted = await repeatPats(10, 150, 450);
    await release(action, uuid, pet);
    if (accepted !== 10) throw new Error(`Mushroom accepted ${accepted} of 10 sit/follow cues`);
    log('Spammed sit and stand ten times');
  } else if (profile === 'stay-wander') {
    if (!await stay()) {
      const dog = await findMushroom(action, uuid);
      // A missed cue needs another real interaction from reach, like a confirmed pat.
      if (!(dog?.health >= 9) || dog.sitting !== false || dog.sleeping || dog.recentlyHurt
          || !await pet({ inPlace: false, confirmSitChange: true })) {
        throw new Error('Mushroom did not take the stay cue');
      }
    }
    const parked = await findMushroom(action, uuid, 12);
    if (!parked?.sitting) throw new Error('Mushroom did not take the stay cue');
    playTrail = await wanderAndReturn(action, wait);
    const back = await findMushroom(action, uuid, 12);
    if (!back) throw new Error('Noelle could not see Mushroom after returning to the stay spot');
    if (Math.hypot(...back.pos.map((v, i) => v - parked.pos[i])) > 2) {
      throw new Error('Mushroom left his stay spot while Noelle was away');
    }
    log('Wandered 40 blocks away and back while Mushroom stayed');
    // l1DCNn: Cupcake stood in the line between Noelle and Mushroom, and one sidestep left her still in the way.
    // A kid waits a beat for the sheep to wander off and calls again, so retry the cue a few times.
    let followed = !back.sitting;
    for (let attempt = 0; !followed && attempt < 4; attempt++) {
      if (attempt) await wait(700);
      followed = await pet({ inPlace: false, confirmSitChange: true });
    }
    if (!followed) {
      throw new Error('Mushroom did not take the follow cue');
    }
  } else if (profile === 'feed-spam') {
    // Walking together cannot prove that the food or the empty-hand cues reached Mushroom.
    for (let round = 1; round <= 3; round++) {
      const here = (await action('observe'))?.position;
      const at = here ? [here.x, here.y, here.z].map(Math.floor) : home;
      // GPbxiS: give Mushroom time to come for the food, then walk into reach if he stays away.
      const fed = await feed(uuid, at, 12).catch(() => false);
      if (!fed) throw new Error(`Mushroom missed his meal in round ${round}`);
      const cue = { inPlace: true, confirmSitChange: true };
      // ycdLRx: a sheep stood between the player and Mushroom, so the crosshair never landed on him
      // and the in-place pat could not fire. Like a person, shuffle to a clear spot and pat again.
      if (!await pet(cue) && !await pet({ ...cue, inPlace: false })) {
        throw new Error(`Mushroom missed his pat in round ${round}`);
      }
      await wait(400);
      if (!await release(action, uuid, () => pet(cue))) throw new Error(`Mushroom did not follow in round ${round}`);
      action.reportObjectiveProgress?.(profile, round);
    }
    log('Fed and petted Mushroom three times in a row');
  } else if (profile === 'pond-swim') {
    const waitOnBank = (waypoint, atBank) => {
      const arrival = { wait, atDestination: ([x]) => atBank(x) };
      return cameAlong(action, uuid, {
        ...arrival, seconds: 30,
        onStall: regroup && (async () => {
          // Try calling Mushroom from the bank before walking away to find him.
          if (await showCompanionRecallFood(action)) {
            log('Showing Mushroom recall food from the bank');
            if (await cameAlong(action, uuid, { ...arrival, seconds: 4 })) return true;
          }
          const dog = await findMushroom(action, uuid);
          if (!dog?.pos || dog.health <= 0 || dog.sitting || dog.sleeping) return false;
          log('Going back for Mushroom before leaving the bank');
          if (!await regroup(dog.pos)) return false;
          await showCompanionRecallFood(action);
          const player = await action('observe');
          if (onDryPlayGround(player) && atBank(player.position.x)) return true;
          return walk(action, waypoint, wait);
        }),
      });
    };
    const farBank = offset(home, [FAR_POND_EDGE + 3, 0, 0]);
    const pondCenter = offset(home, POND);
    // Wait for Mushroom on the destination bank, whether he swims or takes the dry path around.
    for (const waypoint of [offset(home, [16, 0, 0]), pondCenter, farBank]) {
      if (!await walk(action, waypoint, wait)) throw new Error('Noelle could not reach the far bank');
    }
    if (!await waitOnBank(farBank, x => x >= home[0] + FAR_POND_EDGE)) {
      throw new Error('Mushroom did not make it across the pond');
    }
    // RDu2v1: stop on the near bank to let Mushroom catch up before running home.
    const nearBank = offset(home, [NEAR_POND_EDGE - 3, 0, 0]);
    if (!await walk(action, pondCenter, wait) || !await walk(action, nearBank, wait)
        || !await waitOnBank(nearBank, x => x < home[0] + NEAR_POND_EDGE)
        || !await walk(action, home, wait)) {
      throw new Error('Noelle could not return to the home bank');
    }
    if (!await waitOnBank(home, x => x < home[0] + NEAR_POND_EDGE)) {
      throw new Error('Mushroom did not follow Noelle back across the pond');
    }
    log('Swam across the pond and back with Mushroom');
  } else if (profile === 'zigzag-run') {
    // Hide and seek: sprint away in sharp zigzags, then stop and see if he finds her.
    for (let leg = 1; leg <= 6; leg++) {
      const waypoint = offset(home, [leg * 5, 0, leg % 2 ? 7 : -7]);
      if (!await walk(action, waypoint, wait)) throw new Error(`Noelle did not reach zigzag leg ${leg}`);
    }
    if (!await waitAtFinish(30)) throw new Error('Mushroom lost Noelle in hide and seek');
    if (!await walk(action, home, wait)) throw new Error('Noelle did not return to the start after the zigzag');
    log('Played hide and seek in zigzags');
  } else if (profile === 'circle-run') {
    const waypoints = circlePoints(home);
    const turns = [];
    for (const [index, pos] of waypoints.entries()) {
      if (await circleLeg(await findMushroom(action, uuid), pos)) {
        turns.push(index);
        action.reportObjectiveProgress?.(profile, turns.length);
        // pwiM9x: look back for Mushroom at the finish line before running off again.
        if (index > 0 && index % POINTS_PER_LAP === 0) {
          await waitAtFinish(3);
        }
      }
    }
    if (!turns.length) throw new Error('Reached no circle waypoint while running around Mushroom');
    // A missed turn can still trace a circle. Skipping half a lap cuts through the middle.
    incompleteLaps = turns[0] !== 0 || turns.at(-1) !== waypoints.length - 1
      || turns.some((turn, i) => i > 0 && turn - turns[i - 1] >= POINTS_PER_LAP / 2);
    log(incompleteLaps ? `Reached ${turns.length} of ${waypoints.length} circle waypoints`
      : 'Ran two laps around Mushroom');
  } else if (profile === 'sheep-chase') {
    // Cupcake wanders during the chase. Aim each leg around the sheep we can actually see.
    const legs = circlePoints([0, 0, 0], 3, 6, 1);
    let sheepId;
    let reached = 0;
    for (const leg of legs) {
      const view = await action('get_entities', { type: 'minecraft:sheep', radius: 24 });
      const sheep = view?.entities?.find(candidate => sheepId ? candidate.uuid === sheepId : candidate.name === 'Cupcake');
      if (!sheep?.pos) break;
      sheepId = sheep.uuid;
      if (await circleLeg(sheep, offset(sheep.pos.map(Math.floor), leg))) {
        reached++;
        action.reportObjectiveProgress?.(profile, reached);
      }
    }
    if (reached === 0) throw new Error('Reached no waypoint around Cupcake during the sheep chase');
    await reachPlayDestination(action, uuid, home, wait);
    log(`Reached ${reached} of ${legs.length} chase waypoints around Cupcake with Mushroom`);
  } else if (profile === 'pet-marathon') {
    // Twenty pats, slower than command spam; every second one is a sit/stand toggle.
    const accepted = await repeatPats(20, 800, 700);
    await release(action, uuid, pet);
    if (accepted !== 20) throw new Error(`Mushroom accepted ${accepted} of 20 pats`);
    log('Petted Mushroom twenty times');
  }
  // Then run off to the next thing; Mushroom should come along.
  const next = [home[0] + NEXT_PLAY_DISTANCE, home[1], home[2] + (rand() < 0.5 ? -6 : 6)];
  onExit?.(profile, [...next]);
  if (!await arriveTogether(action, uuid, next, { wait, regroup, log, playTrail })) {
    throw new Error('Mushroom did not follow Noelle to the next spot');
  }
  // Still check the walk out together when a regroup takes us off the course.
  if (incompleteLaps) throw new Error('Noelle did not finish two laps around Mushroom');
  return true;
}

// dI3ASU: go back once for a stalled playmate, including on the way home.
async function arriveTogether(action, uuid, destination, { wait, regroup, log, playTrail, exact = false }) {
  const reach = () => reachPlayDestination(action, uuid, destination, wait, { exact });
  if (!(playTrail ? await walkPlayTrail(action, playTrail, wait) : await reach())) return false;
  const onStall = !playTrail && regroup && (async position => {
    log('Going back for Mushroom before trying the next spot again');
    if (!await regroup(position)) return false;
    // Hcad3d: after catching up, show Mushroom food so he follows when play moves on.
    await showCompanionRecallFood(action);
    return reach();
  });
  const close = { wait, confirmations: 2, near: exact ? 6 : 8 };
  if (await cameAlong(action, uuid, { ...close, onStall })) return true;
  // We can finish a game where we found Mushroom, but home is a fixed destination.
  if (exact) return false;
  const dog = regroup && await findMushroom(action, uuid);
  if (dog?.pos && dog.health > 0 && !dog.sitting && !dog.sleeping && await regroup(dog.pos)
      && await cameAlong(action, uuid, close)) {
    log('Finished playing together after going back for Mushroom');
    return true;
  }
  return false;
}
