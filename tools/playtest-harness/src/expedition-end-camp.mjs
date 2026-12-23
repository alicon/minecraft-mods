import { companionPrerequisiteError } from './expedition-invariants.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { dismantleCrystalPillar } from './expedition-end-cage.mjs';
import { endermanThatHit, enterEndermanRefuge } from './expedition-end-crystals.mjs';
import { refillEndBucket } from './expedition-end-water.mjs';
import { MAT, markExpeditionCamp, useEmptyHandOnCompanion } from './expedition-gear.mjs';
import { hold, observeAfterLanding, pillarUp, settleOnDryStep } from './expedition-home.mjs';
import { dryStepKey, dryWaypoint, hasDrySupport } from './expedition-navigation.mjs';
import { withCompanion } from './expedition-nether.mjs';
import { askReach, needsClearance } from './expedition-target-reach.mjs';

const END = 'minecraft:the_end';
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const COBBLE = 'minecraft:cobblestone';
const AIR = /^minecraft:(?:air|cave_air|void_air)$/;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const NEIGHBORHOOD = [-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dz => [dx, dz]));
const tile = pos => pos.map(Math.floor);
const offset = ([x, y, z], dx, dy, dz) => [x + dx, y + dy, z + dz];
const close = (a, b) => Math.hypot(...a.map((n, i) => n - b[i]));

export function planEndCamp(cells, dogPosition, player) {
  const dog = tile(dogPosition);
  const blocks = new Map(cells.filter(({ b }) => !AIR.test(b))
    .map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = pos => blocks.get(String(pos));
  const above = (pos, y) => offset(pos, 0, y, 0);
  const supported = pos => hasDrySupport(at(above(pos, -1)));
  const open = pos => !at(pos) && !at(above(pos, 1)) && supported(pos);
  const spaceFromDog = ([x, , z]) => Math.max(x - dogPosition[0], dogPosition[0] - x - 1,
    z - dogPosition[2], dogPosition[2] - z - 1) >= 0.38;
  const neighbors = pos => SIDES.map(([dx, dz]) => offset(pos, dx, 0, dz));
  const canSupportRoof = pos => supported(pos) && spaceFromDog(pos) && [0, 1, 2].every(y => {
    const block = at(above(pos, y));
    return !block || hasDrySupport(block);
  });
  const dogFootprint = [-0.4, 0.4].flatMap(dx => [-0.4, 0.4].map(dz =>
    tile(offset(dogPosition, dx, 0, dz))));
  if (!open(dog)) return null;

  const plans = [];
  for (const mat of neighbors(dog).filter(pos => open(pos) && spaceFromDog(pos))) {
    const roof = [above(dog, 2), above(mat, 2)];
    if (roof.some(pos => at(pos) && !hasDrySupport(at(pos)))) continue;
    const footprint = new Set([...dogFootprint, mat].map(String));
    const edge = [...new Map([...dogFootprint, mat].flatMap(neighbors)
      .map(pos => [String(pos), pos])).values()].filter(pos => !footprint.has(String(pos)));
    // Water from a landing can run under the roof (MDL7Os). Raise the dry
    // boundary one block, keeping a low crossing for Mushroom to step over.
    const dryEdge = edge.filter(supported);
    if (dryEdge.some(pos => at(pos) && !hasDrySupport(at(pos)))) continue;
    const sill = dryEdge.filter(pos => !at(pos));
    const perimeter = new Set(edge.map(String));
    const isOutside = pos => !footprint.has(String(pos)) && !perimeter.has(String(pos)) && open(pos);
    const outside = [player, ...edge.flatMap(neighbors)].filter(isOutside);
    for (const wall of neighbors(dog).filter(pos => close(pos, mat) && canSupportRoof(pos))) {
      for (const side of neighbors(mat).filter(canSupportRoof)) {
        const cover = [wall, side].flatMap(pos => [pos, above(pos, 1), above(pos, 2)]);
        const blocked = new Set(cover.map(String));
        const hasExit = dryEdge.some(pos => !at(above(pos, 1))
          && !blocked.has(String(above(pos, 1))) && neighbors(pos).some(isOutside));
        if (!hasExit) continue;
        const placements = [...new Map([...cover, ...roof]
          .filter(pos => !at(pos)).map(pos => [String(pos), pos])).values()]
          // XR2ldk: finish both walls one layer at a time before the near corner blocks the far one.
          .sort((a, b) => a[1] - b[1]);
        const threshold = sill.filter(pos => !blocked.has(String(pos)));
        // 6JMX5K: put low crossings under cover. Landing water can spill off a roof straight onto a bare sill.
        const exposed = dryEdge.filter(pos => !blocked.has(String(above(pos, 1)))
          && !at(above(pos, 1)) && !hasDrySupport(at(above(pos, 2)))).length;
        for (const entrance of outside) {
          if (close(mat, entrance) > 3.5) continue;
          if ([...placements, ...threshold].some(pos => close(pos, entrance) > 4.1)) continue;
          // Keep the walk-in side open until the far edge is built (WnHsXv).
          const sillOrder = [...threshold].sort((a, b) => close(b, entrance) - close(a, entrance));
          const sideSteps = neighbors(entrance).filter(pos => open(pos)
            && !footprint.has(String(pos)) && !blocked.has(String(pos)));
          plans.push({ mat, entrance, placements, threshold: sillOrder, sideSteps, exposed });
        }
      }
    }
  }
  // wEZG0b, sbCQlm: build through the gap left open for the last low block.
  const besideOpening = plan => plan.threshold.length && close(plan.entrance, plan.threshold.at(-1)) === 1;
  return plans.sort((a, b) => a.exposed - b.exposed
    || Number(besideOpening(b)) - Number(besideOpening(a))
    || a.placements.length + a.threshold.length - b.placements.length - b.threshold.length
    || close(a.entrance, player) - close(b.entrance, player))[0] ?? null;
}

export function planLowerEndCamp(area, owner, dogPosition) {
  if (!area?.cells || !area.origin || !area.size || area.stats?.unloadedChunks) return [];
  const blocks = new Map(area.cells.filter(({ b }) => !AIR.test(b)).map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const open = pos => !blocks.has(String(pos)) && !blocks.has(String(offset(pos, 0, 1, 0)))
    && hasDrySupport(blocks.get(String(offset(pos, 0, -1, 0))));
  const narrowDrops = new Set();
  for (const { x, y, z, b } of area.cells) {
    if (!hasDrySupport(b)) continue;
    for (const [dx, dz] of SIDES) {
      const landing = [x + dx, y, z + dz];
      // Native forward input can carry the player past a one-tile landing.
      // Descend only where the next block ahead still supports the same floor.
      if (open(landing) && !open([x + 2 * dx, y, z + 2 * dz])) {
        narrowDrops.add(dryStepKey([x, y + 1, z], landing));
      }
    }
  }
  // An obsidian roof protects against incidental threats, but the dragon flew
  // through the landing shelf at Mushroom's height. Look for a lower terrace
  // away from the shelf that is reachable on ordinary supported steps.
  const initialHeight = Math.floor(dogPosition[1]);
  for (const drop of [4, 3, 2]) {
    const y = initialHeight - drop;
    const sites = new Map();
    for (const { x, y: ground, z, b } of area.cells) {
      if (ground !== y - 1 || b !== 'minecraft:end_stone'
          || Math.hypot(x + 0.5 - dogPosition[0], z + 0.5 - dogPosition[2]) < 8) continue;
      // The dog may stop across a block boundary while following around the
      // owner. Leave enough room to shelter the position where he stops.
      if (!NEIGHBORHOOD.every(([dx, dz]) => open([x + dx, y, z + dz]))) continue;
      const site = [x, y, z];
      const camp = planEndCamp(area.cells, [x + 0.5, y, z + 0.5], site);
      if (camp) sites.set(String(site), { site, step: camp.mat });
    }
    if (!sites.size) continue;
    let route = [];
    dryWaypoint(area.cells, owner, [], undefined, 'surface', narrowDrops, undefined, [...sites.values()].map(({ site }) => site), {
      survey: area, plannedRoute: steps => { route = steps; },
    });
    if (route.length && route.length <= 24) return [...route, sites.get(String(route.at(-1))).step];
  }
  return [];
}

// A restored player can already be on the surface while Mushroom is still
// safe in the room below. The checkpoint tells us where to look, not whether
// the original shelter survived.
async function occupiedCamp(action, dog, { shelter, mat }) {
  if (!dog?.sitting || ![shelter, mat].every(pos => Array.isArray(pos) && pos.length === 3 && pos.every(Number.isInteger))
    || String(tile(dog.pos)) !== String(shelter) || shelter[1] !== mat[1] || close(shelter, mat) !== 1) return false;
  const area = await action('get_blocks', { center: shelter, size: [3, 9, 3], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks) return false;
  const blocks = new Map(area.cells.filter(({ b }) => !AIR.test(b)).map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = (pos, height) => blocks.get(String(offset(pos, 0, height, 0)));
  return !at(shelter, 0) && at(mat, 0) === MAT && [shelter, mat].every(pos =>
    hasDrySupport(at(pos, -1)) && !at(pos, 1) && hasDrySupport(at(pos, 2) ?? at(pos, 3)));
}

// GEjkHI, QOC7AT: runoff can carry us down the stairs. Our boots
// can dry out a few ticks before the next landing clears.
async function waitForDryApproach(action, route) {
  const steps = new Set(route.map(String));
  for (let check = 0; check < 24; check++) {
    const player = await action('observe');
    if (!player?.inWorld || player.dimension !== END || player.dead || player.onFire || player.health < 12) return;
    if (!player.inWater && player.onGround) {
      const { x, y, z } = player.position;
      const area = await action('get_blocks', { center: tile([x, y, z]), size: [15, 9, 15], format: 'json' });
      if (!area?.cells || area.stats?.unloadedChunks) return;
      if (!area.cells.some(({ x, y, z, b }) => b === 'minecraft:water' && steps.has(String([x, y, z])))) return player;
    }
    await setTimeout(125);
  }
}

export async function walkEndCampStep(action, from, waypoint, ahead = []) {
  const walk = () => action('go_to', { pos: waypoint, stopDistance: 0.3, maxTicks: 40 });
  let moved = await walk();
  const first = await action('observe');
  const attacker = endermanThatHit({ events: [moved?.reason, ...(first?.events ?? [])] });
  // xIIO9O, BsaOHK: a hit can cancel a step just as it starts. Check where
  // we landed. Only finish that step if the surveyed footing still applies.
  if (attacker !== undefined || moved?.reason?.startsWith('interrupted: took damage')) {
    const remaining = [waypoint, ...ahead];
    // 8vH8aS: the hit can arrive one tick before knockback lifts our feet.
    // Start the landing check with the next observation.
    let player = await observeAfterLanding(action);
    // rVFtDM, tvWl3A: an Enderman can keep hitting us down the whole flight.
    // Shake the attacker off and recover the water before moving on.
    if (attacker !== undefined && player?.inWorld && player.dimension === END && !player.dead
        && player.onGround && !player.inWater
        && player.threats?.some(mob => mob.id === attacker && mob.distance < 4 && mob.lineOfSight !== false)
        && await enterEndermanRefuge(action, player, { pourOnly: true })) {
      await setTimeout(500);
      await refillEndBucket(action, await action('get_inventory'), undefined, { fillAdditional: true });
      player = await waitForDryApproach(action, remaining);
    }
    assert.ok(player?.inWorld && player.dimension === END && !player.dead && player.onGround
      && !player.inWater && !player.onFire && player.health >= 12, 'The lower End camp approach became unsafe');
    const landed = tile([player.position.x, player.position.y, player.position.z]);
    const reached = remaining.find(step => close(step, landed) === 0);
    if (reached) {
      waypoint = reached;
      moved = { ...moved, arrived: false, position: landed };
    } else {
      // m6fIWN: runoff can also leave us beside a later step. Rejoin
      // with one level step onto known footing, never across a gap.
      if (close(landed, from) !== 0) {
        waypoint = remaining.find(step => step[1] === landed[1] && close(step, landed) === 1);
        assert.ok(waypoint, 'Knockback left the surveyed lower End camp route');
      }
      moved = await walk();
    }
  }
  const stoppedOnTile = Array.isArray(moved?.position) && String(tile(moved.position)) === String(waypoint);
  let settled = (moved?.arrived || stoppedOnTile)
    && await settleOnDryStep(action, waypoint, setTimeout, !moved?.arrived, 12);
  // YOrP5S: a normal walk can finish above the drop and coast onto a later step.
  // Only resume from a dry, settled tile on the surveyed route.
  if (!settled && moved?.arrived && ahead.length) {
    const player = await action('observe');
    if (player?.inWorld && player.dimension === END && player.onGround && !player.inWater && !player.onFire
        && !player.dead && player.health >= 12) {
      const landed = tile([player.position.x, player.position.y, player.position.z]);
      const reached = ahead.find(step => close(step, landed) === 0);
      if (reached && await settleOnDryStep(action, reached, setTimeout, true, 12)) {
        waypoint = reached;
        settled = true;
      }
    }
  }
  assert.ok(settled,
    `Could not reach the lower End camp step at ${waypoint}: ${moved?.reason ?? 'landing unverified'}`);
  const view = await action('observe');
  assert.ok(view.dimension === END && !view.onFire, 'The player became unsafe on the lower End camp approach');
  return waypoint;
}

async function walkCampRoute(action, from, route) {
  for (let step = 0; step < route.length; step++) {
    from = await walkEndCampStep(action, from, route[step], route.slice(step + 1));
    step = route.indexOf(from, step);
  }
}

export async function reachEndCampEntrance(action, entrance, dogPosition) {
  const { x, y, z } = (await action('observe')).position;
  if (String(tile([x, y, z])) === String(entrance)) return false;
  const reached = await action('go_to', { pos: entrance, stopDistance: 0.3, maxTicks: 36 });
  if (reached?.arrived) return true;

  // b5Z5nt: a wall we just built can cut off the direct walk back.
  const failure = 'Could not reach the supported End camp entrance';
  assert.ok(/^(?:blocked by |timed out )/.test(reached?.reason), failure);
  // qRKpeG and Tz5gDZ: a direct return can hit a wall or time out mid-descent.
  const player = await observeAfterLanding(action);
  assert.ok(player?.inWorld && player.dimension === END
    && player.onGround && !player.dead && !player.inWater && !player.onFire && player.health >= 12, failure);
  const here = tile([player.position.x, player.position.y, player.position.z]);
  if (String(here) === String(entrance)) return true;
  const area = await action('get_blocks', { center: here, size: [15, 9, 15], format: 'json' });
  assert.ok(area?.cells && !area.stats?.unloadedChunks, failure);
  let route;
  dryWaypoint(area.cells, here, [], entrance, 'surface', undefined, dogPosition, [entrance], {
    survey: area, stayOutsideHazards: true, hazardsUseBlockCenters: true, minimumHazardClearance: 1,
    plannedRoute: steps => { route = steps; },
  });
  assert.ok(route?.length && String(route.at(-1)) === String(entrance), failure);
  await walkCampRoute(action, here, route);
  return true;
}

// Walk around a finished wall to face a support from the open side of the gap.
// The entrance and the tiles beside it can all be behind the same corner.
export function endRoofRoute(area, here, target, dog) {
  if (!area?.cells || !area.origin || !area.size || area.stats?.unloadedChunks) return [];
  const blocks = new Map(area.cells.filter(c => !AIR.test(c.b)).map(c => [String([c.x, c.y, c.z]), c.b]));
  if (blocks.has(String(target))) return [];
  const approaches = [];
  for (const [dx, dz] of SIDES) {
    if (!hasDrySupport(blocks.get(String(offset(target, -dx, 0, -dz))))) continue;
    // Aiming at the opposite face from two blocks back needs clearance over the intervening sill.
    if ([0, -1].some(dy => blocks.has(String(offset(target, dx, dy, dz))))) continue;
    approaches.push(offset(target, 2 * dx, -2, 2 * dz));
  }
  if (!approaches.length) return [];
  let route;
  dryWaypoint(area.cells, here, [], target, 'surface', undefined, dog, approaches, {
    survey: area, stayOutsideHazards: true, hazardsUseBlockCenters: true, minimumHazardClearance: 1,
    searchSteps: 8, plannedRoute: steps => { route = steps; },
  });
  return route ?? [];
}

export async function shelterAtEndArrival(action, uuid, report, saved) {
  await withCompanion(action, END, uuid);
  await action('set_reflexes', { autoDefend: false, waterLanding: true });
  const observeDog = async () => (await action('get_entities', { type: DOG, radius: 24 }))?.entities
    .find(entity => entity.uuid === uuid && entity.health > 0);
  if (saved) {
    const dog = await observeDog();
    if (await occupiedCamp(action, dog, saved)) {
      const { mat, shelter } = saved;
      await report('resumed', { mat, shelter, health: dog.health });
      return { mat, shelter };
    }
  }
  const buildCover = async (positions, reachEntrance, plan) => {
    if (!positions.length) return;
    const entrance = plan?.entrance;
    await hold(action, COBBLE);
    let scaffold;
    const restoreFloor = async () => {
      // NealIp: reaching a far roof face can walk us onto another wall. Return to the step before digging.
      await reachEndCampEntrance(action, offset(scaffold.base, 0, 1, 0), (await observeDog())?.pos);
      const restored = await dismantleCrystalPillar(action, await action('observe'), scaffold.base, COBBLE, scaffold.pickaxe);
      assert.ok(restored, 'Could not clear the temporary End camp step');
      scaffold = undefined;
    };
    for (const pos of positions) {
      let placed;
      let result;
      for (let retry = 0; retry < 3 && placed !== COBBLE; retry++) {
        result = await action('place_block', { pos });
        placed = result?.blockAtPos;
        // A finished roof edge can hide the next face from above. Back on
        // the floor the placement check can find a clear side approach (w987o1).
        if (retry === 0 && scaffold && needsClearance(result)) {
          await restoreFloor();
          await hold(action, COBBLE);
          continue;
        }
        // GQPl28: reaching a roof edge can move us too far from the opposite wall.
        // Return to the surveyed work spot before trying that block again.
        if (retry === 0 && result?.status === 'out_of_range' && await reachEntrance()) continue;
        // DUObbb, SWIXf8: work one step higher on the surveyed tile we
        // actually reached. Remove the step from that same spot afterward.
        if (retry === 0 && plan && !scaffold && needsClearance(result)) {
          const reach = await askReach(action, { pos, operation: 'place', suggest: true });
          const base = reach?.pillar && [entrance, ...plan.sideSteps]
            .find(foot => String(reach.reposition) === String(offset(foot, 0, 1, 0)));
          if (base) {
            const player = await action('observe');
            const pickaxe = (await action('get_inventory')).slots.find(item => item.id.endsWith('_pickaxe'))?.id;
            if (pickaxe && player.onGround && !player.inWater && !player.onFire && player.health >= 12
                && String(tile([player.position.x, player.position.y, player.position.z])) === String(base)) {
              const raised = await pillarUp(action, player, base[1] + 1, view => view.health < 12);
              assert.ok(raised.onGround && Math.floor(raised.position.y) === base[1] + 1, 'Could not step up to build the End roof');
              scaffold = { base, pickaxe };
              continue;
            }
          }
        }
        if (placed !== COBBLE) await setTimeout(150);
      }
      // A wall can hide the roof face from the bridge's last work position.
      // Try the surveyed dry tiles beside the entrance before giving up.
      if (placed !== COBBLE && needsClearance(result) && plan && pos[1] === entrance[1] + 2) {
        if (scaffold) {
          await restoreFloor();
          await hold(action, COBBLE);
        }
        for (const side of plan.sideSteps) {
          await reachEntrance();
          const moved = await action('go_to', { pos: side, stopDistance: 0.3, maxTicks: 28 });
          if (!moved?.arrived) continue;
          const top = offset(side, 0, 1, 0);
          const onSill = Array.isArray(moved.position) && close(tile(moved.position), top) === 0
            && plan.threshold.slice(0, -1).some(sill => close(side, sill) === 0);
          if (!await settleOnDryStep(action, onSill ? top : side, setTimeout, false, 12)) continue;
          placed = (await action('place_block', { pos }))?.blockAtPos;
          if (placed === COBBLE) break;
        }
        if (placed !== COBBLE) {
          await reachEntrance();
          const owner = await action('observe');
          const dog = await observeDog();
          if (dog?.sitting && owner.onGround && !owner.inWater && !owner.onFire && owner.health >= 12) {
            const here = tile([owner.position.x, owner.position.y, owner.position.z]);
            const area = await action('get_blocks', { center: here, size: [15, 9, 15], format: 'json' });
            const route = endRoofRoute(area, here, pos, dog.pos);
            if (route.length) {
              await walkCampRoute(action, here, route);
              const reach = await askReach(action, { pos, operation: 'place', suggest: false });
              if (reach?.ok) placed = (await action('place_block', { pos }))?.blockAtPos;
            }
          }
        }
      }
      assert.equal(placed, COBBLE, `Could not build End cover at ${pos}`);
    }
    if (scaffold) await restoreFloor();
  };
  let searchedForLowerCamp = false;
  for (let attempt = 0; attempt < 18; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && player.dimension === END && player.health >= 12, 'End camp construction needs a healthy player');
    if (!player.onGround) {
      await setTimeout(150);
      continue;
    }
    const owner = [player.position.x, player.position.y, player.position.z].map(Math.floor);
    const dog = await observeDog();
    if (!searchedForLowerCamp && dog?.distance < 4) {
      searchedForLowerCamp = true;
      const terrain = await action('get_blocks', { center: owner, size: [23, 15, 23], format: 'json' });
      const route = planLowerEndCamp(terrain, owner, dog.pos);
      if (route.length && (!dog.sitting || await useEmptyHandOnCompanion(action, uuid, {
        inPlace: true, confirmSitChange: true,
      }))) {
        await walkCampRoute(action, owner, route);
        const destination = route.at(-1);
        let followed;
        for (let check = 0; check < 12; check++) {
          followed = await observeDog();
          if (followed?.distance < 4 && Math.floor(followed.pos[1]) <= destination[1] + 1) break;
          await setTimeout(250);
        }
        if (!(followed?.distance < 4 && Math.floor(followed.pos[1]) <= destination[1] + 1)) {
          throw await companionPrerequisiteError(uuid, 'Mushroom did not follow down to the lower End camp', ['M3-follow']);
        }
        await report('lower-shelf', { start: owner, destination, companion: followed.pos });
        continue;
      }
    }
    const area = await action('get_blocks', { center: owner, size: [11, 9, 11], format: 'json' });
    const plan = dog && dog.distance < 4 && area && !area.stats?.unloadedChunks
      ? planEndCamp(area.cells, dog.pos, owner) : null;
    if (!plan) {
      await setTimeout(250);
      continue;
    }
    if (!dog.sitting) {
      await useEmptyHandOnCompanion(action, uuid);
      // The use can succeed before the server reports the sit. Plan again from
      // the position where Mushroom actually stopped.
      for (let check = 0; check < 6; check++) {
        await setTimeout(150);
        if ((await observeDog())?.sitting) break;
      }
      continue;
    }
    const reachEntrance = () => reachEndCampEntrance(action, plan.entrance, dog.pos);
    // jtYYH5: the nearest wall can hide the floor from the entrance.
    await reachEntrance();
    const mat = await markExpeditionCamp(action, plan.mat);
    await reachEntrance();
    // oj4L4G, ZLqLl2: finish the low perimeter before walls hide it. Keep the way in open.
    await buildCover(plan.threshold.slice(0, -1), reachEntrance);
    await reachEntrance();
    await buildCover(plan.placements, reachEntrance, plan);
    if (plan.threshold.length) {
      await reachEntrance();
      await buildCover(plan.threshold.slice(-1), reachEntrance);
    }
    const parked = await observeDog();
    if (!parked || !(close(parked.pos, dog.pos) < 0.75)) {
      throw await companionPrerequisiteError(uuid, 'Mushroom left the covered End camp', ['M1-exists', 'M5-stuck', 'M7-stay']);
    }
    const shelter = tile(parked.pos);
    if (String(shelter) !== String(tile(dog.pos))) {
      // An entity can slide across a tile boundary while remaining next to
      // the same post. Check the actual cover before playing away from camp.
      const roof = offset(shelter, 0, 2, 0);
      const view = await action('get_blocks', { center: roof, size: [1, 1, 1], format: 'json' });
      if (!view?.cells.some(cell => hasDrySupport(cell.b))) {
        await hold(action, COBBLE);
        assert.equal((await action('place_block', { pos: roof }))?.blockAtPos, COBBLE,
          'Could not extend the roof over Mushroom’s actual resting spot');
      }
    }
    const camp = { mat, shelter };
    await report('sheltered', { ...camp, health: parked.health });
    return camp;
  }
  throw new Error('Could not find enough supported space around Mushroom to build an End camp');
}
