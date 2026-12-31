import { withScentTargets } from './expedition-scent-follow.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { ExpeditionStall } from './expedition-checkpoint.mjs';
import { companionPrerequisiteError } from './expedition-invariants.mjs';
import {
  careReturnNeedsCover, carriedWoodInPlanks, companionWaterAtFeet, cutScoutingFoothold, dogMealCount, eatExpeditionMeal, ensurePlanks, feedAdoptedDog, forageExpeditionMeal, hold, regroupExpeditionCompanion,
  joinCompanionOnForagingFooting, isBedtime, retreatFromNearbyMob, spareExpeditionMeal, stepOut, tunnelTowardCompanion, waitForDaylightRecovery, waitForForagingCompanion,
  ARCHER, WOOD_LOGS,
  shelterUnderRangedFire,
  swimToDryGround,
} from './expedition-home.mjs';
import { dryStepKey } from './expedition-navigation.mjs';
import { recallNearbySeatedCompanion } from './expedition-gear.mjs';
import { OVERWORLD, withCompanion } from './expedition-nether.mjs';

const EYE = 'minecraft:ender_eye';
const FLYING_EYE = 'minecraft:eye_of_ender';
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);
const horizontalDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export function eyeBearing(first, last) {
  const dx = last[0] - first[0];
  const dz = last[2] - first[2];
  const distance = Math.hypot(dx, dz);
  return distance >= 1 ? { x: dx / distance, z: dz / distance, distance } : null;
}

export function intersectEyeBearings(first, second) {
  const a = first.bearing;
  const b = second.bearing;
  const dx = second.origin.x - first.origin.x;
  const dz = second.origin.z - first.origin.z;
  const cross = a.x * b.z - a.z * b.x;
  if (Math.abs(cross) < 0.025) return null;
  const alongFirst = (dx * b.z - dz * b.x) / cross;
  const alongSecond = (dx * a.z - dz * a.x) / cross;
  if (alongFirst < 0 || alongSecond < 0) return null;
  return { x: first.origin.x + a.x * alongFirst, z: first.origin.z + a.z * alongFirst };
}

export function bestBearingFix(bearings, origin) {
  let best = null;
  let bestScore = -1;
  for (let i = 0; i < bearings.length; i++) {
    for (let j = i + 1; j < bearings.length; j++) {
      const first = bearings[i];
      const second = bearings[j];
      const cross = Math.abs(first.bearing.x * second.bearing.z - first.bearing.z * second.bearing.x);
      if (cross < 0.025) continue;
      const estimate = intersectEyeBearings(first, second);
      if (!estimate) continue;
      const distance = horizontalDistance(origin ?? second.origin, estimate);
      if (distance >= 3_000) continue;
      const baseline = horizontalDistance(first.origin, second.origin);
      const score = cross * Math.min(baseline, 120);
      if (score > bestScore) {
        bestScore = score;
        best = estimate;
      }
    }
  }
  return best;
}

const eyeCount = stock => (stock?.slots ?? [])
  .filter(stack => stack.id === EYE)
  .reduce((sum, stack) => sum + (stack.count ?? 0), 0);

// Lost sight of the Eye (a stalled frame, a canopy)? A player just throws another one.
export async function watchThrownEye(action, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await watchOneThrownEye(action);
    } catch (error) {
      if (attempt >= tries || !/usable horizontal bearing/.test(error?.message)) throw error;
      const stock = await action('get_inventory');
      if (eyeCount(stock) <= 2) throw error;
    }
  }
}

async function recoverDroppedEye(action, thrownPos) {
  const player = await action('observe').catch(() => null);
  if (!player?.inWorld || player.dead || player.inWater || player.health < 12) return false;
  if (player.threats?.some(threat => (threat.distance ?? 0) <= 12)) return false;
  const items = await action('get_entities', { type: 'minecraft:item', radius: 20, max: 16 }).catch(() => null);
  const drop = items?.entities?.find(item => item.item?.id === EYE
    && Array.isArray(item.pos)
    && Math.abs(item.pos[1] - player.position.y) <= 2.5
    && Math.hypot(item.pos[0] - (thrownPos?.[0] ?? player.position.x),
      item.pos[2] - (thrownPos?.[2] ?? player.position.z)) <= 18);
  if (!drop?.id) return false;
  await action('go_to', { entityId: drop.id, stopDistance: 0.9, maxTicks: 60 }).catch(() => null);
  return true;
}

async function watchOneThrownEye(action) {
  const args = { type: FLYING_EYE, radius: 28, max: 16 };
  const present = new Set((await action('get_entities', args))?.entities.map(eye => eye.uuid));
  const beforeEyes = eyeCount(await action('get_inventory').catch(() => null));
  let thrown;
  let first;
  let last;
  let bearing;
  // Protecting Mushroom can cancel the throw (the action comes back null and no Eye flies). GQHI7U watched an empty
  // sky three times after a spider jumped him, and gave up. A player deals with the spider, then throws again.
  for (let tries = 0; ; tries++) {
    await hold(action, EYE);
    await action('look', { pitch: -14 });
    const used = await action('use_item');
    if (used != null || tries >= 4) break;
    // Before retrying an interrupted throw, verify whether the previous throw already executed (#481).
    const check = await action('get_entities', args).catch(() => null);
    const launched = check?.entities?.find(eye => !present.has(eye.uuid));
    if (launched) {
      thrown = launched.uuid;
      first = launched.pos;
      last = launched.pos;
      break;
    }
    const afterEyes = eyeCount(await action('get_inventory').catch(() => null));
    if (beforeEyes > 0 && afterEyes < beforeEyes) break;
  }
  for (let sample = 0; sample < 66; sample++) {
    const seen = await action('get_entities', args);
    if (!seen) continue;
    const eye = seen.entities.find(eye => thrown ? eye.uuid === thrown : !present.has(eye.uuid));
    if (eye) {
      if (!thrown) {
        thrown = eye.uuid;
        first = eye.pos;
      }
      last = eye.pos;
      bearing = eyeBearing(first, eye.pos) ?? bearing;
      if (bearing?.distance >= 4) {
        await recoverDroppedEye(action, last);
        return { ...bearing, eye: thrown };
      }
    } else if (thrown || sample >= 20) break;
    await setTimeout(70);
  }
  // An Eye that rises and sinks straight back down is the game saying "it's right here" (JZDAi8: three Eyes in a row
  // dropped back within 0.2 blocks of where they were thrown, and the route gave up standing on the stronghold).
  if (first && last && Math.hypot(last[0] - first[0], last[2] - first[2]) < 1 && first[1] - last[1] >= 2) {
    await recoverDroppedEye(action, last);
    throw new StrongholdBelow(first);
  }
  assert.ok(bearing, 'The thrown Eye of Ender did not provide a usable horizontal bearing');
  await recoverDroppedEye(action, last);
  return { ...bearing, eye: thrown };
}

// Arrows keep coming while a hurt player walks on, so a player under fire stops at half health, not at eight
// (q8HZVL: a daytime thunderstorm, two skeletons, and the route walked on from 8 HP, back to 2, and then dead).
const underFire = player => player.threats?.some(threat => threat.distance <= 18 && ARCHER.test(threat.type));
const closePursuer = player => player.threats?.some(threat => threat.distance < 7 && !ARCHER.test(threat.type));

async function catchBreath(action, player, visited = [], rejected = new Set(), patience = 90) {
  for (let second = 0; second < patience && player?.inWorld && !player.dead
      && player.dimension === OVERWORLD && (player.health < 8 || player.health < 12 && underFire(player)); second++) {
    while (player.health < 14 && second++ < patience) {
      // In the open with an archer shooting and nothing at arm's length, a player digs in rather than trading arrows.
      if (underFire(player) && !closePursuer(player) && player.onGround && !player.inWater
          && await shelterUnderRangedFire(action, player).catch(() => false)) {
        player = await action('observe');
        if (!player?.inWorld || player.dead) return player;
        continue;
      }
      if (await retreatFromNearbyMob(action, player, visited, rejected).catch(() => false)) {
        player = await action('observe');
        continue;
      }
      // Never stop to eat with a mob in reach: the meal takes almost two seconds of standing still (gLBRMw ate twice with
      // a spider at 4-6 blocks and went from 13 to dead). Let the defend reflex swing and try to back off again.
      const close = player.threats?.some(threat => threat.type !== 'minecraft:creeper' && threat.distance <= 8);
      if (player.food < 20 && !close) {
        const meal = spareExpeditionMeal(await action('get_inventory'));
        if (meal) await eatExpeditionMeal(action, player, meal).catch(() => false);
      }
      await setTimeout(close ? 250 : 1000);
      player = await action('observe');
      if (!player?.inWorld || player.dead) return player;
    }
  }
  return player;
}

export async function scoutByEye(action, uuid, report = async () => {}) {
  const origin = await withCompanion(action, OVERWORLD, uuid);
  const bearing = await watchThrownEye(action);
  const advance = ({ x, z }) => (x - origin.position.x) * bearing.x + (z - origin.position.z) * bearing.z;
  const destination = [origin.position.x + 24 * bearing.x, origin.position.y,
    origin.position.z + 24 * bearing.z].map(Math.floor);
  await report(bearing);

  const visited = [];
  const rejected = new Set();
  for (let step = 0; step < 16; step++) {
    // Hurt but alive, a player backs off, eats and lets health come back before walking on (jzgelc).
    const player = await catchBreath(action, await action('observe'), visited, rejected);
    assert.ok(player?.inWorld && !player.dead && player.health >= 8 && player.dimension === OVERWORLD,
      'Stronghold scouting became unsafe');
    if (advance(player.position) >= 8) {
      await withCompanion(action, OVERWORLD, uuid);
      return;
    }
    if (await retreatFromNearbyMob(action, player, visited, rejected)) continue;
    visited.push(feet(player));
    await stepOut(action, player, visited, destination, undefined, rejected);
  }
  throw new Error('No reachable dry route advanced toward the thrown Eye of Ender');
}

const LAVA = /:(?:lava|magma_block|fire|soul_fire)$/;
const WATER = /:(?:water|bubble_column|kelp(?:_plant)?|(?:tall_)?seagrass)$/;

/** When the straight line toward the target runs into water (and no lava), wade in and swim across on that heading. */
export async function swimAcrossWaterAhead(action, player, target) {
  if (player.inWater || !player.onGround || player.health < 12 || player.air < 270) return false;
  const { x, y, z } = player.position;
  const length = Math.hypot(target.x - x, target.z - z);
  if (length < 4) return false;
  const [dx, dz] = [(target.x - x) / length, (target.z - z) / length];
  const center = [x, y, z].map(Math.floor);
  const volume = await action('get_blocks', { center, size: [11, 5, 11], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const blocks = new Map(volume.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const line = [1, 2, 3, 4, 5].map(step => [Math.floor(x + dx * step), Math.floor(z + dz * step)]);
  const column = ([bx, bz]) => [-1, 0, 1].map(dy => blocks.get(String([bx, center[1] + dy, bz])));
  if (line.some(tile => column(tile).some(id => LAVA.test(id ?? '')))) return false;
  if (!line.slice(0, 4).some(tile => column(tile).slice(0, 2).some(id => WATER.test(id ?? '')))) return false;
  const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
  await action('move', { yaw, forward: true, jump: true, ticks: 20 });
  const wet = await action('observe');
  if (!wet?.inWater) return false;
  return Boolean(await swimToDryGround(action, wet, false,
    [Math.floor(target.x), Math.floor(wet.position.y), Math.floor(target.z)], { openWaterYaw: yaw }));
}

async function travelToward(action, target, arrived, maxSteps, travel) {
  let closest = Infinity;
  let stalled = 0;
  let crossings = 0;
  let sinceCloser = 0;
  let cutThrough = false;
  let blockedSteps = 0;
  let clearedRejected = false;
  let detour;
  let side = 1;
  let surveyedFrom;
  let campApproach;
  let previousFooting;
  const repeatedEdges = new Map();
  for (let step = 0; step <= maxSteps; step++) {
    // Hurt but alive, a player backs off, eats and lets health come back before walking on (jzgelc).
    const player = await catchBreath(action, await action('observe'), travel.visited, travel.rejected);
    assert.ok(player?.inWorld && !player.dead && player.health >= 8 && player.dimension === OVERWORLD,
      'Stronghold scouting became unsafe');
    // Mushroom announced he found the stronghold below him (HJI5dw: he led us there, then the player walked 80 blocks on
    // along the bearing and lost him): trust his nose over the next Eye throw.
    const found = travel.strongholdFound && await travel.strongholdFound();
    if (found) throw new MushroomFoundStronghold(found);
    // A creeper closing in comes before the dog, the camp and the next leg (hCzizQ: a 90-tick leg and a tether walked
    // the player from 9 blocks to 1.7 of a creeper in the rain). Back off first, then carry on.
    if (player.threats?.some(threat => threat.type === 'minecraft:creeper' && threat.distance <= 10)
        && await retreatFromNearbyMob(action, player, travel.visited, travel.rejected)) continue;
    if (player.onGround && arrived(player.position)) {
      if (travel.atCamp?.(player.position) && await travel.protectCompanion?.(player, { distance: 6, regroupOnly: true })) continue;
      return player.position;
    }
    if (step === maxSteps) break;
    if (!player.onGround || player.inWater) {
      // Standing (or wading) in a river is not falling: a player swims to the bank toward the goal, then walks on.
      if (player.inWater) {
        // No bank toward the goal: any bank beats treading water until the step budget is gone.
        if (!await swimToDryGround(action, player, false, [target.x, player.position.y, target.z])) {
          const still = await action('observe');
          if (still?.inWater) await swimToDryGround(action, still, false);
        }
      } else await setTimeout(150);
      continue;
    }
    if (await travel.protectCompanion?.(player)) continue;
    // Night on the way out: a player shelters (or sleeps) with the dog instead of scouting past skeletons in the dark.
    if (!isBedtime(player)) travel.shelteredTonight = false;
    else if (!travel.returning && !travel.shelteredTonight) {
      travel.shelteredTonight = true;
      await travel.report?.('Night is falling. Shelter with Mushroom until morning, then follow the Eye again.');
      await waitForDaylightRecovery(action, feet(player), travel.report, { protectCompanion: travel.protectCompanion });
      continue;
    }
    if (await retreatFromNearbyMob(action, player, travel.visited, travel.rejected)) continue;
    if (travel.uuid && !travel.protectCompanion && player.gameTime >= travel.nextCareCheck) {
      travel.nextCareCheck = player.gameTime + (travel.returning || travel.hurtDog ? 45 : 200);
      const dogs = await action('get_entities', { type: DOG, radius: 24 });
      const dog = dogs?.entities.find(entity => entity.uuid === travel.uuid && entity.health > 0);
      if (dog) travel.lastDog = dog.pos;
      // A hurt dog gets the short leash of the walk home (qiRGFu: Mushroom stopped at 6.1 HP after zombie bites and the
      // next leg walked the player from 8 to 43 blocks away in 11 s between 10 s checks; the run ended 9 blocks short).
      if (dog) travel.hurtDog = dog.health < 10;
      // Outbound too, a player doesn't walk on with the dog 24+ blocks behind in the dark (ihg5gM: Mushroom fell 36-50
      // blocks back in a night jungle and a spider killed him alone). Go back for him first.
      if (((travel.returning || travel.hurtDog) && (!dog || dog.distance > 10)) || (dog && dog.distance > 24)) {
        const together = await regroupExpeditionCompanion(action, travel.uuid, travel.lastDog);
        travel.lastDog = together.pos;
        continue;
      }
      if (!dog) {
        await withCompanion(action, OVERWORLD, travel.uuid);
        continue;
      }
      if (dog.health <= 8) {
        const portions = dogMealCount(await action('get_inventory'));
        assert.ok(portions > 0, 'Mushroom needs food before continuing the expedition route');
        // A feed can fail mid-fight (aMYSoW: zombies in a snowstorm): deal with the mobs, then try again at the
        // next care check, as a player would. Only a dog that keeps refusing food stops the route.
        if (await feedAdoptedDog(action, travel.uuid, feet(player), 24).catch(() => false)) travel.feedFailures = 0;
        else {
          travel.feedFailures = (travel.feedFailures ?? 0) + 1;
          travel.nextCareCheck = player.gameTime + 40;
          await retreatFromNearbyMob(action, await action('observe'), travel.visited, travel.rejected).catch(() => false);
          // A hurt dog that keeps dodging the food (cAAFtZ: 2.7 HP, zigzagging away from zombies in a night jungle)
          // is not a reason to give up the expedition. Go to him, then try again; only the run clock stops us.
          if (travel.feedFailures >= 3) {
            travel.feedFailures = 0;
            const together = await regroupExpeditionCompanion(action, travel.uuid, travel.lastDog).catch(() => undefined);
            if (together?.pos) travel.lastDog = together.pos;
          }
        }
        continue;
      }
    }
    if (travel.returning && player.food <= 12 && player.gameTime >= travel.nextOwnerMeal
        && !player.threats?.some(threat => threat.distance <= 8)) {
      travel.nextOwnerMeal = player.gameTime + 80;
      const meal = spareExpeditionMeal(await action('get_inventory'));
      if (meal && await eatExpeditionMeal(action, player, meal)) {
        await travel.report?.('Ate a carried meal and saved one for Mushroom.');
        continue;
      }
    }
    const walkTicks = travel.walkTicks?.() ?? 90;
    const stayNear = travel.stayNear?.();
    const remaining = horizontalDistance(player.position, target);
    const progress = travel.returning && Number.isFinite(target.y)
      ? Math.hypot(remaining, player.position.y - target.y) : remaining;
    if (progress < closest - 1) {
      closest = progress;
      stalled = 0;
      sinceCloser = 0;
      clearedRejected = false;
      repeatedEdges.clear();
    } else if (!travel.returning && ++sinceCloser >= 40) {
      // Outbound, 40 steps without getting a block closer is circling a lake shore (zE3MYm paced a 20-block patch for
      // 3 minutes). Walking is not working, so first cut straight through toward the target once, as a player with a
      // pickaxe would (zcqEl0 circled one jungle patch for 11 minutes, re-throwing from the same spot); still no closer,
      // stop and let the callers throw another Eye from here.
      if (!cutThrough) {
        cutThrough = true;
        const y = player.position.y;
        const toward = async () => {
          const at = (await action('observe'))?.position;
          return at && { pos: [target.x, y, target.z], distance: Math.hypot(target.x - at.x, target.z - at.z) };
        };
        await tunnelTowardCompanion(action, toward, 32).catch(() => null);
        sinceCloser = 20;
        continue;
      }
      break;
    }
    // Outbound or home: walking the same footholds twice is a loop, not progress.
    {
      const here = feet(player);
      if (previousFooting && String(previousFooting) !== String(here)) {
        const edge = dryStepKey(previousFooting, here);
        const count = (repeatedEdges.get(edge) ?? 0) + 1;
        repeatedEdges.set(edge, count);
        if (count === 2) {
          // Successful input does not make this a useful route if it repeatedly returns to the same shelf.
          travel.rejected.add(edge);
          campApproach = undefined;
          await travel.report?.('The same footholds are repeating. Look for another route with Mushroom.');
        }
      }
      previousFooting = here;
    }
    const camp = travel.camp;
    const campElevation = camp && Math.abs(player.position.y - camp.y);
    const longCampApproach = remaining >= 30 && remaining <= 44 && campElevation <= 12;
    const steepCampDescent = remaining <= 30 && camp?.y < player.position.y - 8 && campElevation <= 18;
    if (target === camp && travel.careReturn && (longCampApproach || steepCampDescent) && player.health >= 14
        && !player.threats?.some(threat => threat.distance <= 12)
        && (!surveyedFrom || horizontalDistance(player.position, surveyedFrom) >= 8)) {
      // A longer route can start by walking away from camp. Look for connected
      // footing all the way to camp before following a nearby dead end.
      const [x, y, z] = feet(player);
      const center = [Math.floor((camp.x + x) / 2), Math.floor((camp.y + y) / 2), Math.floor((camp.z + z) / 2)];
      const size = [Math.min(63, Math.ceil(Math.abs(camp.x - x)) + 37), 35,
        Math.min(63, Math.ceil(Math.abs(camp.z - z)) + 37)];
      surveyedFrom = player.position;
      const view = await action('get_blocks', { center, size, format: 'json' });
      campApproach = view?.cells?.length && !view.stats?.unloadedChunks ? view : undefined;
    }
    if (campApproach && !player.threats?.some(threat => threat.distance <= 12)) {
      if (await stepOut(action, player, travel.visited, undefined, 'elevation', travel.rejected,
        undefined, undefined, walkTicks, { volume: campApproach, exactTargets: travel.campTiles, stayNear, longDryRoute: true })) {
        blockedSteps = 0;
        continue;
      }
      campApproach = undefined;
    }
    if (camp && horizontalDistance(player.position, camp) <= 24 && campElevation <= 8) {
      // A narrow view can point at a disconnected clearing. Use the loaded
      // terrain between the player and the bed to check the whole approach.
      const [x, y, z] = feet(player);
      const center = [Math.floor((camp.x + x) / 2), Math.floor((camp.y + y) / 2), Math.floor((camp.z + z) / 2)];
      const volume = await action('get_blocks', { center, size: [35, 15, 35], format: 'json' });
      if (volume && await stepOut(action, player, travel.visited, undefined, 'elevation', travel.rejected,
        undefined, undefined, walkTicks, { volume, exactTargets: travel.campTiles, stayNear, longDryRoute: true })) {
        blockedSteps = 0;
        continue;
      }
    }
    if (detour && (horizontalDistance(player.position, detour) <= 4 || step >= detour.until)) {
      detour = undefined;
      stalled = 0;
    } else if (!detour && stalled + 1 >= 4 && remaining > 1 && crossings < 3
        && await swimAcrossWaterAhead(action, player, target)) {
      // A river in the way is not a wall: a player swims across with the dog instead of pacing the bank.
      crossings++;
      stalled = 0;
      continue;
    } else if (!detour && ++stalled >= 4 && remaining > 1) {
      // Follow the obstacle sideways long enough to get past the local ledge.
      const { x, z } = player.position;
      const dx = (target.x - x) / remaining;
      const dz = (target.z - z) / remaining;
      detour = { x: x - side * dz * 24, z: z + side * dx * 24, until: step + 14 };
      side = -side;
      stalled = 0;
    }
    // A downhill step can look successful while cycling between the same landings.
    const recent = travel.visited.slice(-8);
    const preferUphill = travel.returning && target.y - player.position.y >= 2
      && recent.length === 8 && recent.every(([x, y, z]) =>
        Math.hypot(x - player.position.x, z - player.position.z) <= 8 && player.position.y - y < 2);
    travel.visited.push(feet(player));
    const destination = preferUphill ? target : detour ?? target;
    const approachKnownHeight = travel.returning && Number.isFinite(target.y)
      && (preferUphill || (!detour && (travel.careReturn || remaining <= 12)));
    const ground = preferUphill ? 'uphill' : approachKnownHeight ? 'elevation' : 'surface';
    const walked = await stepOut(action, player, travel.visited, [
      Math.floor(destination.x), Math.floor(approachKnownHeight ? target.y : player.position.y), Math.floor(destination.z),
    ], ground, travel.rejected, undefined, undefined, walkTicks, { stayNear });
    if (walked) {
      blockedSteps = 0;
    } else if (++blockedSteps && blockedSteps === 2 && !clearedRejected && travel.rejected.size > 0
        && (!travel.returning || (!stayNear && new Set(travel.visited.slice(-8).map(String)).size >= 3))) {
      // Stale rejected edges from earlier circling can block every adjacent step without issuing go_to (#693, NCJOZJ, yW7EYG).
      travel.rejected.clear();
      repeatedEdges.clear();
      clearedRejected = true;
      blockedSteps = 0;
      if (travel.returning && remaining > 1) {
        const { x, z } = player.position;
        const dx = (target.x - x) / remaining;
        const dz = (target.z - z) / remaining;
        detour = { x: x - side * dz * 24, z: z + side * dx * 24, until: step + 14 };
        side = -side;
        stalled = 0;
        campApproach = undefined;
      }
      continue;
    } else if (!travel.returning) {
      if (blockedSteps >= 4) break;
    } else if (travel.returning && blockedSteps >= 2 && target.y > player.position.y + 0.5) {
      const stopped = await action('observe');
      const dogs = travel.uuid && await action('get_entities', { type: DOG, radius: 12 });
      const dog = dogs?.entities.find(entity => entity.uuid === travel.uuid && entity.health > 0);
      if (stopped?.inWorld && !stopped.dead && (!travel.uuid || dog?.distance <= 8) && await cutScoutingFoothold(action, stopped, {
        anchor: [target.x, target.y, target.z], rejectedClimbs: travel.rejectedClimbs, allowCeiling: true,
        protectedDog: dog?.pos,
      })) {
        await travel.report?.('Cut a dry foothold to climb out with Mushroom.');
        blockedSteps = 0;
        stalled = 0;
        detour = undefined;
      }
    }
    if (travel.returning && blockedSteps >= 8) break;
  }
  return null;
}

function* completeActionRows(trace) {
  // The final line can still be in flight while the launcher appends to the trace.
  for (const line of trace.split('\n').slice(0, -1)) {
    if (!line.startsWith('{')) continue;
    try {
      yield JSON.parse(line);
    } catch {
      // A controller interrupted during logging can leave a partial row.
    }
  }
}

function groundedOverworldPoint(observation) {
  return observation?.onGround && !observation.inWater && !observation.dead
    && observation.dimension === OVERWORLD ? feet(observation) : undefined;
}

export function groundedScoutingTrail(trace) {
  const trail = [];
  for (const { action, observation } of completeActionRows(trace)) {
    if (action !== 'observe') continue;
    const point = groundedOverworldPoint(observation);
    if (point && String(point) !== String(trail.at(-1))) trail.push(point);
  }
  return trail;
}

function rememberTimber(columns, matches) {
  for (const { name, positions } of matches) {
    if (!name.endsWith('_log')) continue;
    for (const [x, y, z] of positions) {
      const key = `${x},${z}`;
      if (!columns.has(key)) columns.set(key, new Set());
      columns.get(key).add(y);
    }
  }
}

function nearestTimberAnchor(columns, origin, { logs = 3, range = 96, elevation = Infinity } = {}) {
  let nearest;
  let shortest = Infinity;
  for (const [key, heights] of columns) {
    const [x, z] = key.split(',').map(Number);
    const horizontal = Math.hypot(x - origin[0], z - origin[2]);
    if (horizontal <= 12 || horizontal > range) continue;
    for (const y of heights) {
      if (Math.abs(y - origin[1]) > elevation) continue;
      let available = 1;
      while (available < logs && heights.has(y + available)) available++;
      if (available < logs) continue;
      const distance = Math.hypot(horizontal, y - origin[1]);
      if (distance >= shortest) continue;
      nearest = [x, y, z];
      shortest = distance;
    }
  }
  return nearest;
}

export function observedTimberAnchor(trace, origin) {
  const columns = new Map();
  for (const { action, args, observation } of completeActionRows(trace)) {
    if (action === 'scan_blocks') {
      rememberTimber(columns, observation?.matches ?? []);
    } else if (action === 'break_block' && observation?.broken && args?.pos) {
      const [x, y, z] = args.pos;
      columns.get(`${x},${z}`)?.delete(y);
    }
  }
  return nearestTimberAnchor(columns, origin);
}

export function campOutboundTrail(trace, bed, { beforeIron = false, through, continuePast = false } = {}) {
  const trail = [];
  let approach;
  for (const { action, observation } of completeActionRows(trace)) {
    if (beforeIron && action === 'get_inventory' && observation?.slots?.some(stack => stack.id === 'minecraft:raw_iron')) break;
    if (action !== 'observe') continue;
    const point = groundedOverworldPoint(observation);
    if (!point) continue;
    if (through && String(point) === String(through) && trail.length) {
      if (!continuePast) return [...trail, point];
      approach ??= [...trail, point];
    }
    if (Math.hypot(...point.map((value, index) => value - bed[index])) <= 4) {
      trail.splice(0, trail.length, point);
      continue;
    }
    if (!trail.length) continue;
    // Native walking may return to the same stretch of ground one or two tiles
    // off the outbound track. Drop that excursion before retracing toward camp.
    const previous = trail.findIndex(pos => Math.abs(pos[1] - point[1]) <= 1
      && Math.hypot(pos[0] - point[0], pos[2] - point[2]) <= 3);
    if (previous >= 0) trail.splice(previous + 1);
    else if (Math.hypot(...point.map((value, index) => value - trail.at(-1)[index])) >= 5) trail.push(point);
  }
  if (!through) return trail;
  if (!approach) return [];
  // Surface travel to the next meal can extend the outbound route. Only keep
  // it when loop removal still leaves the original approach to the quarry.
  return approach.every((point, index) => String(point) === String(trail[index])) ? trail : approach;
}

export function companionRegroupTrail(trace, uuid) {
  const trail = [];
  let grounded;
  for (const { action, observation } of completeActionRows(trace)) {
    if (action === 'get_entities') {
      const dog = observation?.entities?.find(entity => entity.uuid === uuid && entity.health > 0);
      if (grounded && dog?.distance <= 4 && Math.abs(dog.pos[1] - grounded[1]) <= 2) {
        trail.splice(0, trail.length, grounded);
      }
      continue;
    }
    if (action !== 'observe') continue;
    grounded = groundedOverworldPoint(observation);
    if (!grounded || !trail.length) continue;
    const repeat = trail.findIndex(pos => pos[1] === grounded[1]
      && Math.hypot(pos[0] - grounded[0], pos[2] - grounded[2]) <= 1);
    if (repeat >= 0) trail.splice(repeat + 1);
    else if (Math.hypot(...grounded.map((value, axis) => value - trail.at(-1)[axis])) >= 2) trail.push(grounded);
  }
  return trail;
}

export function lastCompanionSighting(trace, uuid) {
  if (!uuid) return undefined;
  let last;
  for (const { action, observation } of completeActionRows(trace)) {
    if (action === 'get_entities') {
      const dog = observation?.entities?.find(entity => entity.uuid === uuid && entity.health > 0);
      if (dog?.pos?.length === 3 && dog.pos.every(Number.isFinite)) last = dog.pos;
    }
  }
  return last;
}

export async function returnToCampWithCompanion(action, uuid, bed, trail = [], {
  report, regroupTrail = [], quarryTrail, optionalDestination,
} = {}) {
  return withScentTargets([], () =>
    walkBackToCamp(action, bed, trail, { uuid, report, regroupTrail, quarryTrail, optionalDestination }));
}

export async function returnToCampAfterLoss(action, bed, trail) {
  return withScentTargets([], () => walkBackToCamp(action, bed, trail, {}));
}

async function walkBackToCamp(action, bed, trail, { uuid, report, regroupTrail, quarryTrail, optionalDestination }) {
  const camp = { x: bed[0] + 0.5, y: bed[1], z: bed[2] + 0.5 };
  let lastSeen;
  let lastDog;
  let shortWalks = false;
  let pairedApproach = false;
  let nextNearbyFoodSearch = 0;
  let lastTogether;
  let stationaryCompanion;
  const triedCareLedges = new Set();
  const dogTile = dog => dog?.pos.map(Math.floor).join(',');
  const protectCompanion = report && (async (player, { distance = pairedApproach ? 6 : 10, regroupOnly = false } = {}) => {
    const dogs = await action('get_entities', { type: DOG, radius: 128 });
    const dog = dogs?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
    lastDog = dog;
    if (dog) lastSeen = dog.pos;
    const injured = dog?.health <= 8;
    const followDistance = injured ? Math.min(distance, 6) : distance;
    const dogFooting = dogTile(dog);
    const ownerFooting = feet(player).join(',');
    const previous = lastTogether;
    lastTogether = undefined;
    if (stationaryCompanion?.tile !== dogFooting) stationaryCompanion = undefined;
    const inReach = dog && dog.distance <= followDistance && Math.abs(dog.pos[1] - player.position.y) <= 4;
    const swimming = inReach && await companionWaterAtFeet(action, dog.pos) === true;
    if (!inReach || swimming) {
      shortWalks = true;
      if (!pairedApproach && horizontalDistance(player.position, camp) <= 16) {
        pairedApproach = true;
        await report('Mushroom lost contact near the camp. Take short steps together for the final approach.');
      }
      if (!swimming && await waitForForagingCompanion(action, player, dog, followDistance, { waitForBank: true })) {
        await report('Mushroom caught up while the player waited on safe footing.');
        return true;
      }
      if (dog && previous?.dog === dogFooting && previous.owner !== ownerFooting) {
        // A successful player climb can leave a stationary Mushroom below it.
        // Keep the next route within reach until he moves from this footing.
        stationaryCompanion = { tile: dogFooting, distance: followDistance };
        await report('The route left Mushroom behind. Look for a way that stays within reach.');
      }
      await report('Lost contact with the original Mushroom. Regroup before continuing the return.');
      const together = await regroupExpeditionCompanion(action, uuid, lastSeen ?? regroupTrail[0], regroupTrail,
        { quarryTrail, waitForBank: true });
      lastSeen = together.pos;
      await report('The original Mushroom is back within reach.');
      return true;
    }
    // EuvGls: a dog waiting below the lip is close enough to call, but will not follow until asked.
    if (dog.sitting && !dog.sleeping && dog.distance <= 4
        && await recallNearbySeatedCompanion(action, uuid, { approach: true })) {
      await report('Called Mushroom to follow before walking back to camp.');
      return true;
    }
    lastTogether = { dog: dogFooting, owner: ownerFooting };
    if (injured || dog.distance <= 4) shortWalks = injured;
    if (injured && !regroupOnly) {
      const drop = Math.floor(player.position.y) - Math.floor(dog.pos[1]);
      const ledge = `${ownerFooting}:${dogFooting}`;
      if (drop >= 2 && drop <= 3 && !triedCareLedges.has(ledge)) {
        triedCareLedges.add(ledge);
        if (await joinCompanionOnForagingFooting(action, player, dog, { maxDrop: 3 })) {
          await report('Joined the injured Mushroom on a lower dry shelf before looking for food.');
        }
        return true;
      }
      if (dogMealCount(await action('get_inventory')) > 0) {
        if (await feedAdoptedDog(action, uuid, feet(player), 24)) {
          await report('Fed the original Mushroom during the return.');
          return true;
        }
      } else if (player.gameTime >= nextNearbyFoodSearch && player.timeOfDay < 10_500
          && player.onGround && !player.inWater && Math.abs(dog.pos[1] - player.position.y) <= 3) {
        nextNearbyFoodSearch = player.gameTime + 200;
        if (await forageExpeditionMeal(action, { nearbyCompanion: uuid, minimumCompanionHealth: dog.health })) {
          const current = await action('observe');
          if (await feedAdoptedDog(action, uuid, feet(current), 6, { inPlace: true })) {
            await report('Found a nearby portion and fed the injured Mushroom during the return.');
          }
        }
        return true; // The search may have moved the player.
      }
    }
    return false;
  });
  if (protectCompanion) await protectCompanion(await action('observe'));
  let start = uuid ? await withCompanion(action, OVERWORLD, uuid) : await action('observe');
  if (report && careReturnNeedsCover(start, bed)) {
    await report('It is getting dark before a long walk. Wait for daylight before travelling with Mushroom.');
    const resumeEarly = async player => {
      if (!lastDog || lastDog.health > 6 || lastDog.distance > 6 || Math.abs(lastDog.pos[1] - player.position.y) > 3
          || !player.onGround || player.inWater || player.health < 16
          || player.threats?.some(threat => threat.distance < 18)
          || dogMealCount(await action('get_inventory'))) return false;
      await report('Mushroom is losing health without a meal. Continue before dawn to find food.');
      return true;
    };
    await waitForDaylightRecovery(action, bed, report, { protectCompanion, resumeEarly });
    start = await withCompanion(action, OVERWORLD, uuid);
  }
  const atCamp = pos => horizontalDistance(pos, camp) <= 4 && Math.abs(pos.y - bed[1]) <= 2;
  const campTiles = [];
  for (let x = bed[0] - 4; x <= bed[0] + 4; x++) {
    for (let z = bed[2] - 4; z <= bed[2] + 4; z++) {
      for (let y = bed[1] - 2; y <= bed[1] + 2; y++) {
        if (atCamp({ x: x + 0.5, y, z: z + 0.5 })) campTiles.push([x, y, z]);
      }
    }
  }
  const travel = { visited: [], rejected: new Set(), uuid, nextCareCheck: 0, returning: true, nextOwnerMeal: 0,
    camp, campTiles, atCamp, careReturn: Boolean(report), protectCompanion, report, rejectedClimbs: new Set(),
    stayNear: () => stationaryCompanion && { pos: lastDog.pos, distance: stationaryCompanion.distance },
    walkTicks: report ? () => pairedApproach ? 12 : shortWalks ? 22 : 40 : undefined };
  const nearby = trail.map(([x, y, z], index) => ({ index,
    range: Math.hypot(start.position.x - x - 0.5, start.position.y - y, start.position.z - z - 0.5) }))
    .filter(point => point.range <= 14).sort((a, b) => a.range - b.range)[0];
  if (nearby && !atCamp(start.position)) {
    let closestHome = horizontalDistance(start.position, camp);
    for (const [x, y, z] of trail.slice(0, nearby.index + 1).reverse()) {
      const point = { x: x + 0.5, y, z: z + 0.5 };
      if (horizontalDistance(point, camp) > closestHome + 8) continue;
      const reached = await travelToward(action, point, pos => atCamp(pos)
        || (horizontalDistance(pos, point) <= 2.5 && Math.abs(pos.y - y) <= 1), 18, travel);
      if (reached && atCamp(reached)) break;
      if (reached) closestHome = Math.min(closestHome, horizontalDistance(reached, camp));
    }
  }
  const steps = Math.min(180, Math.ceil(horizontalDistance(start.position, camp)) + 35);
  const reached = await travelToward(action, camp, atCamp, steps, travel);
  if (!reached) {
    if (optionalDestination) return null;
    throw new ExpeditionStall('The player could not find a dry route back to the expedition bed');
  }
  if (!uuid) return action('observe');
  // CRl2Jq: Mushroom stalled 11 blocks away at an unsafe crossing while the player stood at camp for
  // four seconds and gave up. A person walks back for a dog that has not come, then returns with him.
  let fetched = false;
  let besideOwner = false;
  for (let check = 0; check < 32; check++) {
    if (check === 16 && report && !optionalDestination && !fetched) {
      fetched = true;
      await report('Mushroom has not reached camp. Go back and bring him in.');
      try {
        const together = await regroupExpeditionCompanion(action, uuid, lastDog?.pos ?? lastSeen ?? regroupTrail?.[0],
          regroupTrail ?? [], { quarryTrail, waitForBank: true });
        lastSeen = together?.pos ?? lastSeen;
        await travelToward(action, camp, atCamp, 60, travel);
      } catch (error) {
        if (!(error instanceof ExpeditionStall)) throw error;
      }
      check = 0;
      continue;
    }
    if (check >= 16 && !fetched) break;
    const owner = await action('observe');
    if (optionalDestination && owner?.inWorld && owner.dimension === OVERWORLD
        && !owner.dead && !atCamp(owner.position)) return null;
    assert.ok(owner?.inWorld && owner.dimension === OVERWORLD && !owner.dead && atCamp(owner.position),
      'The player moved away from the camp during reunification');
    const dogs = await action('get_entities', { type: DOG, radius: 24 });
    const dog = dogs?.entities.find(entity => entity.uuid === uuid && entity.health > 0 && entity.distance <= 6);
    // 4Y1q9a: Mushroom orbited 5-6.7 blocks away and the stage ended on one close sample just before he
    // wandered out of reach. A person waits until the dog is beside them on two looks in a row; after
    // two seconds of waiting, within reach is enough.
    const beside = dog && (dog.distance <= 5 || check >= 8);
    if (dog && Math.hypot(dog.pos[0] - camp.x, dog.pos[1] - bed[1], dog.pos[2] - camp.z) <= 8
        && (!report || await companionWaterAtFeet(action, dog.pos) !== true)) {
      if (!report || (beside && besideOwner)) return { owner, dog };
      besideOwner = Boolean(beside);
    } else besideOwner = false;
    await setTimeout(250);
  }
  if (optionalDestination) return null;
  throw await companionPrerequisiteError(uuid, 'The original Mushroom did not arrive beside the expedition bed',
    ['M1-exists', 'M3-follow', 'M4-dimension', 'M5-stuck']);
}

function safeTimberScout(player) {
  return player?.onGround && !player.inWater && !player.dead && player.dimension === OVERWORLD
    && player.health >= 14 && player.food >= 12 && player.timeOfDay < 10_500
    && !player.threats?.some(threat => threat.distance < 16);
}

async function surveyQuarryTimber(action, bed, planks) {
  const player = await action('observe');
  if (!safeTimberScout(player)) return;
  const stock = await action('get_inventory');
  const logs = Math.max(1, Math.ceil((planks - carriedWoodInPlanks(stock)) / 4));
  const [x, y, z] = bed;
  const columns = new Map();
  const radius = 32;
  // The bridge scans loaded blocks in cubes of at most 32 blocks per side of the center.
  for (const dx of [-radius, radius]) {
    for (const dz of [-radius, radius]) {
      const view = await action('scan_blocks', {
        blocks: WOOD_LOGS, center: [x + dx, y, z + dz], radius, max: 128,
      });
      rememberTimber(columns, view?.matches ?? []);
    }
  }
  return nearestTimberAnchor(columns, bed, { logs, range: 2 * radius, elevation: 8 });
}

async function scoutReplacementWood(action, craft, planks, uuid, bed, report) {
  const visited = [];
  const rejected = new Set();
  await report('The known area has no usable timber. Scout new dry ground with Mushroom during daylight.');
  for (let step = 0; step <= 12; step++) {
    const player = await action('observe');
    if (!safeTimberScout(player)) break;
    const here = feet(player);
    const { entities } = await action('get_entities', { type: DOG, radius: 24 });
    const dog = entities.find(entity => entity.uuid === uuid && entity.health >= 9);
    if (!dog || Math.abs(dog.pos[1] - here[1]) > 3) break;
    if (dog.distance > 6) {
      if (!await waitForForagingCompanion(action, player, dog, 6)) break;
      continue;
    }
    if (await ensurePlanks(action, craft, planks, undefined, { camp: here })) return true;
    if (step === 12) break;
    const current = await action('observe');
    // Harvesting may have moved us, or dusk may have arrived while we chopped.
    if (!safeTimberScout(current) || String(feet(current)) !== String(here)) continue;
    const { matches } = await action('scan_blocks', { blocks: WOOD_LOGS, radius: 32, max: 40 });
    const trees = matches.flatMap(({ positions }) => positions)
      .filter(([x, y, z]) => Math.abs(y - here[1]) <= 4 && Math.hypot(x - here[0], z - here[2]) > 9);
    const distance = ([x, , z]) => Math.hypot(x - here[0], z - here[2]);
    const tree = trees.sort((a, b) => distance(a) - distance(b))[0];
    const [dx, dz] = [here[0] - bed[0], here[2] - bed[2]];
    const away = Math.hypot(dx, dz) > 10 ? [here[0] + dx, here[1], here[2] + dz] : undefined;
    visited.push(here);
    if (!await stepOut(action, current, visited, tree ?? away, 'surface', rejected,
      undefined, undefined, 75, { stayNear: { pos: dog.pos, distance: 10, avoidWaterShortcut: true } })) break;
  }
  return false;
}

export async function restockQuarryWood(action, craft, { bed, dog, timberSite, timberTrail, planks, readTrace, report }) {
  if (await ensurePlanks(action, craft, planks, undefined, { camp: bed })) return true;
  const trace = await readTrace();
  const surveyedTree = await surveyQuarryTimber(action, bed, planks);
  const site = surveyedTree ?? timberSite;
  const trailToCamp = site ? (!surveyedTree && timberTrail) || campOutboundTrail(trace, site) : [];
  let gathered = false;
  if (site) {
    await report(surveyedTree ? 'There is enough wood in a surveyed trunk. Check the route with Mushroom.'
      : 'There is no reachable wood around camp. Go back to the timber site with Mushroom.');
    const reached = await returnToCampWithCompanion(action, dog, site, trailToCamp, {
      report, regroupTrail: companionRegroupTrail(trace, dog), optionalDestination: true,
    });
    gathered = Boolean(reached && await ensurePlanks(action, craft, planks, undefined, { camp: site }));
  }
  if (!gathered) gathered = await scoutReplacementWood(action, craft, planks, dog, bed, report);
  const homeTrail = await readTrace();
  const travelled = campOutboundTrail(homeTrail, bed);
  const trailToTimber = travelled.length > 1 ? travelled : [...trailToCamp].reverse();
  await returnToCampWithCompanion(action, dog, bed, trailToTimber, {
    report, regroupTrail: companionRegroupTrail(homeTrail, dog),
  });
  if (gathered) await report('Brought the replacement tool wood back to camp with Mushroom.');
  return gathered;
}

// Every bearing and fix goes to the controller log so a failed route can be judged from the trace (9YZ4lX circled a
// dark forest for 13 minutes and nothing said where it thought the stronghold was).
const logRoute = async (kind, value) => console.log(JSON.stringify({ at: new Date().toISOString(), action: 'eye_route', kind,
  value: value?.bearing ? { origin: value.origin, bearing: value.bearing } : value }));

class MushroomFoundStronghold extends Error {
  constructor(pos) {
    super('Mushroom found the stronghold');
    this.pos = pos;
  }
}
class StrongholdBelow extends MushroomFoundStronghold {}

// On the way to the stronghold a player follows the dog's nose only to the stronghold (SSN1BQ: he caught the scent of
// trial chambers, the player followed him from y 80 down to y -30, threw the second Eye underground and could never
// get closer). Other finds are for another day.
export function navigateToStronghold(...args) {
  return withScentTargets(['structure.mushroom_yorkie.stronghold', 'structure.mushroom_yorkie.stronghold_portal_room'],
    () => navigateToStrongholdNow(...args));
}

async function navigateToStrongholdNow(action, uuid, report = logRoute, { strongholdFound } = {}) {
  const travel = { visited: [], rejected: new Set(), uuid, nextCareCheck: 0, strongholdFound };
  try {
    return await followEyeBearings(action, uuid, report, travel);
  } catch (error) {
    if (!(error instanceof MushroomFoundStronghold)) throw error;
    const nose = { x: error.pos[0], y: error.pos[1], z: error.pos[2] };
    await report('dog_find', nose);
    // His nose says "near here"; two crossed Eyes say exactly where. With a close fix in hand, a player goes to the
    // fix (Linux canary seed 14725 on f871f01a and 340dc89a: fix at (-1520,-880), he stopped 14 blocks off at
    // (-1534,-879), the player ended there and missed the 12-block goal every pass before had met at the fix).
    const fix = !(error instanceof StrongholdBelow) && travel.fix;
    const spot = fix && horizontalDistance(nose, fix) <= 32 ? { x: fix.x, y: nose.y, z: fix.z } : nose;
    const walk = { ...travel, strongholdFound: undefined };
    // His spot can be in a river (Linux canary seed 14725: he stood in water at y 62.5, the player waded around it for
    // 60 steps, then regrouped with him 13 blocks off and ended outside the stronghold). Standing on the bank beside
    // the spot is enough, and after regrouping a player walks back to it.
    const near = pos => horizontalDistance(pos, spot) <= 6;
    await travelToward(action, spot, near, 60, walk);
    await withCompanion(action, OVERWORLD, uuid);
    const here = (await action('observe'))?.position;
    if (here && !near(here)) await travelToward(action, spot, near, 30, walk);
    // A diving Eye confirms the spot. If the Eye still leads sideways, cross it with the earlier throw unless a dive
    // already confirmed it below or Eyes are down to the last pair (#481).
    const remainingEyes = eyeCount(await action('get_inventory').catch(() => null));
    if (!(error instanceof StrongholdBelow) && (remainingEyes === 0 || remainingEyes > 2)) {
      const origin = (await action('observe'))?.position;
      const bearing = await watchOneThrownEye(action).catch(() => null);
      const refined = spot === nose && origin && bearing && travel.lastEye
        && intersectEyeBearings(travel.lastEye, { origin, bearing });
      if (refined && horizontalDistance(nose, refined) <= 32) {
        await report('fix', refined);
        const reached = await travelToward(action, refined, pos => horizontalDistance(pos, refined) <= 6, 30, walk);
        if (reached) {
          await withCompanion(action, OVERWORLD, uuid);
          return refined;
        }
      }
    }
    return spot;
  }
}

async function followEyeBearings(action, uuid, report, travel) {
  const player = await withCompanion(action, OVERWORLD, uuid);
  let first = { origin: player.position, bearing: await watchThrownEye(action) };
  const bearings = [first];
  for (let sight = 0; sight < 4; sight++) {
    travel.lastEye = first;
    await report('bearing', first);
    const sideways = { x: -first.bearing.z, z: first.bearing.x };
    const baseline = [16, 32, 56, 96][sight];
    let origin;
    for (const side of [1, -1]) {
      const target = { x: first.origin.x + side * sideways.x * baseline,
        z: first.origin.z + side * sideways.z * baseline };
      origin = await travelToward(action, target, pos =>
        side * ((pos.x - first.origin.x) * sideways.x + (pos.z - first.origin.z) * sideways.z) >= baseline - 3,
      16 + baseline, travel);
      if (origin) break;
    }
    if (!origin) {
      travel.rejected.clear();
      // No dry ground to the side: do what a player does and follow the eye, then throw again further on.
      const advance = 48 + sight * 32;
      const ahead = { x: first.origin.x + first.bearing.x * advance, z: first.origin.z + first.bearing.z * advance };
      // Wherever the walk ends up, a fresh throw from a spot 8+ blocks away still gives a new bearing: a player
      // throws again from where they stand instead of giving up because they missed an exact waypoint.
      let along = await travelToward(action, ahead, pos => horizontalDistance(pos, ahead) <= 12, 24 + sight * 20, travel)
        ?? (await action('observe'))?.position;
      // Lava or water ahead too: any spot 8+ blocks off works, so walk back the way we came and throw from there.
      if (!along || horizontalDistance(along, first.origin) < 8) {
        travel.rejected.clear();
        const behind = { x: first.origin.x - first.bearing.x * 24, z: first.origin.z - first.bearing.z * 24 };
        along = await travelToward(action, behind, pos => horizontalDistance(pos, first.origin) >= 10, 40, travel)
          ?? (await action('observe'))?.position;
      }
      // Boxed in by stone (z5bLML): can't walk there, so dig there, as a player would.
      if (!along || horizontalDistance(along, first.origin) < 8) {
        const here = (await action('observe'))?.position;
        if (here) {
          const goal = [first.origin.x + first.bearing.x * 16, here.y, first.origin.z + first.bearing.z * 16];
          const toward = async () => {
            const at = (await action('observe'))?.position;
            return at && { pos: goal, distance: Math.hypot(goal[0] - at.x, goal[1] - at.y, goal[2] - at.z) };
          };
          await tunnelTowardCompanion(action, toward, 40).catch(() => null);
          along = (await action('observe'))?.position ?? along;
          if (along && horizontalDistance(along, first.origin) >= 3 && horizontalDistance(along, first.origin) < 8) {
            travel.rejected.clear();
            along = await travelToward(action, ahead, pos => horizontalDistance(pos, first.origin) >= 8, 16, travel)
              ?? (await action('observe'))?.position ?? along;
          }
        }
      }
      // Stuck this time (PEi1mD: a riverbank cliff, every way a drop): keep the bearing and try the next,
      // wider baseline instead of quitting on the first sight.
      if (!along || horizontalDistance(along, first.origin) < 8) {
        travel.rejected.clear();
        assert.ok(sight < 3, 'Could not form a dry baseline for a second Eye of Ender bearing');
        continue;
      }
      // A throw from further along the bearing is still a second sight line: cross it with the first, as a player
      // would (q8WLGx: throws from z 217 and z 258 crossed near the stronghold at z ~275, but each new throw replaced
      // the last, the player walked 60 blocks past it, turned back, and ran out the clock 14 minutes later).
      origin = along;
    }
    await withCompanion(action, OVERWORLD, uuid);
    const second = { origin, bearing: await watchThrownEye(action) };
    bearings.push(second);
    await report('bearing', second);
    const estimate = bestBearingFix(bearings, origin) ?? intersectEyeBearings(first, second);
    const distance = estimate ? horizontalDistance(origin, estimate) : Infinity;
    if (distance < 3_000) {
      await report('fix', estimate);
      const coarse = distance >= 180;
      if (!coarse) travel.fix = estimate;
      const arrived = pos => horizontalDistance(pos, estimate) <= (coarse ? 40 : 6);
      const budget = Math.min(700, 80 + Math.ceil(distance * 0.7));
      let reached = await travelToward(action, estimate, arrived, budget, travel);
      // Close to a good fix but not on it yet, a player keeps walking to it instead of striding 64+ blocks past
      // (IaONJQ: the first two Eyes fixed the stronghold in 6 s; hills stopped the walk 15 blocks short, the route
      // advanced along the bearing to 100 blocks east, and it took 12 minutes to come back).
      const short = !reached && !coarse ? (await action('observe'))?.position : undefined;
      if (short && horizontalDistance(short, estimate) <= 40) reached = await travelToward(action, estimate, arrived, budget, travel);
      if (reached) {
        await withCompanion(action, OVERWORLD, uuid);
        if (!coarse) return estimate;
        first = { origin: reached, bearing: await watchThrownEye(action) };
        bearings.push(first);
        continue;
      }
    }
    const advance = 64 + sight * 48;
    const ahead = { x: origin.x + second.bearing.x * advance, z: origin.z + second.bearing.z * advance };
    // Same rule as the side baseline: a throw from anywhere 8+ blocks on still refines the bearing.
    const reached = await travelToward(action, ahead, pos => horizontalDistance(pos, ahead) <= 12, 30 + sight * 28, travel)
      ?? (await action('observe'))?.position;
    assert.ok(reached && horizontalDistance(reached, origin) >= 8, 'Could not get closer to refine the stronghold bearing');
    first = { origin: reached, bearing: await watchThrownEye(action) };
    bearings.push(first);
  }
  throw new Error('The Eye of Ender bearings did not yield a reachable stronghold approach');
}
