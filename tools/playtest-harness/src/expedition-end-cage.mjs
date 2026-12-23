import { setTimeout } from 'node:timers/promises';
import { hold, pillarUp, stepOut } from './expedition-home.mjs';
import { dryWaypoint, hasDrySupport } from './expedition-navigation.mjs';
import { clearBowArc } from './expedition-ballistics.mjs';
import { keepLandingBucketOnHotbar, refillEndBucket } from './expedition-end-water.mjs';

const BARS = 'minecraft:iron_bars';
const MATERIAL = ['minecraft:cobblestone', 'minecraft:end_stone', 'minecraft:dirt'];
const PICKAXE = ['netherite', 'diamond', 'iron', 'stone'].map(tier => `minecraft:${tier}_pickaxe`);
const WATER = 'minecraft:water';
const WATER_BUCKET = 'minecraft:water_bucket';
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const feet = ({ position }) => [position.x, position.y, position.z].map(Math.floor);
const horizontal = ([ax, , az], [bx, , bz]) => Math.hypot(ax - bx, az - bz);
const closeDragon = player => player.threats?.some(threat =>
  threat.type === 'minecraft:ender_dragon' && threat.distance <= 16);

export function cageApproach(cells, crystal, player) {
  const [x, y, z] = crystal.pos.map(Math.floor);
  const here = feet(player);
  const blocks = new Map(cells.map(cell => [`${cell.x},${cell.y},${cell.z}`, cell.b]));
  const block = (x, y, z) => blocks.get(`${x},${y},${z}`);
  const approaches = [];
  for (const [dx, dz] of SIDES) {
    const bars = [-1, 0, 1].flatMap(height => [0, -1, 1]
      .map(offset => [x + dx * 2 + dz * offset, y + height, z + dz * 2 + dx * offset]));
    if (!bars.some(pos => block(...pos) === BARS)) continue;
    const partial = bars.some(pos => !block(...pos));
    // ZFlySz: step to either side of a blocked climb while the whole window is in reach.
    for (const [offset, side] of [[4, 0], [4, -1], [4, 1], [5, 0], [5, -1], [5, 1], [6, 0]]) {
      const baseX = x + dx * offset + dz * side;
      const baseZ = z + dz * offset + dx * side;
      for (let baseY = here[1] + 4; baseY >= here[1] - 5; baseY--) {
        const top = y - 1;
        if (top <= baseY || top - baseY > 46 || !hasDrySupport(block(baseX, baseY - 1, baseZ))
            || !hasDrySupport(block(baseX + dx, baseY - 1, baseZ + dz))) continue;
        let clear = true;
        for (let height = baseY; height <= top + 2; height++) {
          if (block(baseX, height, baseZ) || block(baseX + dx, height, baseZ + dz)) {
            clear = false;
            break;
          }
        }
        if (clear) {
          approaches.push({ base: [baseX, baseY, baseZ], top, dx, dz, bars, partial });
          break;
        }
      }
    }
  }
  approaches.sort((a, b) => horizontal(a.base, here) - horizontal(b.base, here)
    || Math.abs(a.base[1] - here[1]) - Math.abs(b.base[1] - here[1]));
  const nearest = approaches[0];
  if (nearest && !nearest.partial) nearest.otherWindow = approaches.find(candidate => candidate.partial);
  return nearest;
}

async function leaveShallowWater(action, line, dangerous) {
  for (let step = 0; step < 10; step++) {
    const player = await action('observe');
    if (!player?.inWorld || player.dead) return false;
    if (player.onGround && !player.inWater) return true;
    // jqHmeP: once down, let the fighter dodge incoming breath before walking to the bow line.
    if (await dangerous?.()) return true;
    const here = feet(player);
    const view = await action('get_blocks', { center: here, size: [13, 7, 13], format: 'json' });
    if (!view || view.stats?.unloadedChunks) return false;
    // eN8M2h: the waterfall can flood the firing line itself. Wade through
    // shallow water over solid ground, but finish the route on a dry tile.
    const flooded = new Set(view.cells.filter(cell => cell.b === WATER).map(({ x, y, z }) => String([x, y, z])));
    const footing = view.cells.filter(cell => cell.b !== WATER || cell.y < here[1]);
    const next = dryWaypoint(footing, here, [], line, 'surface', undefined, undefined, undefined,
      { acceptEndpoint: step => !flooded.has(String(step)) });
    if (next) {
      await action('go_to', { pos: next, stopDistance: 0.3, maxTicks: 55 });
    } else if (player.inWater) {
      // A wave can leave the swimmer above the height of the dry path.
      await action('move', { sneak: true, ticks: 5 });
    } else {
      await setTimeout(125);
    }
  }
  return false;
}

export async function descendCrystalPillar(action, player, plan, line, dangerous) {
  const [x, y, z] = feet(player);
  if (y <= plan.base[1] + 1) return true;
  const bottom = plan.base[1];
  const waterX = x + plan.dx;
  const waterZ = z + plan.dz;
  await hold(action, WATER_BUCKET);
  // A bucket places water through ordinary item use. Block interaction
  // alone passes without placing the fluid.
  await action('look', { pitch: 90 });
  if (!(await action('use_item'))?.success) return false;
  const column = {
    center: [waterX, Math.floor((bottom + y + 1) / 2), waterZ],
    size: [1, y - bottom + 1, 1],
    format: 'json',
  };
  let riding = false;
  let depth = 0;
  const waterDepth = view => {
    // The planned shaft was clear down to a dry landing. Only count water
    // connected to the top, with no new obstacles farther down.
    if (!view || view.stats?.unloadedChunks || view.cells.some(cell => cell.b !== WATER)) return 0;
    const levels = new Set(view.cells.map(cell => cell.y));
    let count = 0;
    while (levels.has(y - count)) count++;
    return count === view.cells.length ? count : 0;
  };
  for (let check = 0; check < 100; check++) {
    const before = depth;
    depth = waterDepth(await action('get_blocks', column));
    if (depth === column.size[1]) break;
    const waiting = await action('observe');
    if (!waiting?.inWorld || waiting.dead) return false;
    const [currentX, , currentZ] = feet(waiting);
    if (!waiting.onGround && !waiting.inWater && (currentX !== x || currentZ !== z)) return false;
    // KrH4gx: a second pass hit the exposed climber before the water reached
    // the island. Step into the stream once it is four blocks deep.
    if (closeDragon(player) && waiting.onGround && waiting.inWater && currentX === x && currentZ === z
        && Math.floor(waiting.position.y) === y
        && before > 0 && depth > before && depth >= 4) {
      riding = true;
      break;
    }
    if (check === 99) return false;
    await setTimeout(200);
  }
  const yaw = Math.atan2(-plan.dx, plan.dz) * 180 / Math.PI;
  await action('move', { forward: true, yaw, ticks: 6 });
  for (let wait = 0; wait < 60; wait++) {
    const landing = await action('observe');
    if (!landing?.inWorld || landing.dead) return false;
    if (landing.position.y <= bottom + 1) return leaveShallowWater(action, line, dangerous);
    const dx = waterX + 0.5 - landing.position.x;
    const dz = waterZ + 0.5 - landing.position.z;
    const drift = Math.hypot(dx, dz);
    if (riding && landing.inWater && landing.position.y < y - depth + 4) {
      depth = waterDepth(await action('get_blocks', column));
      riding = depth < column.size[1];
      // Float instead of swimming below the last confirmed water block.
      if (riding && landing.position.y < y - depth + 4) {
        await action('move', { jump: true, ticks: 3 });
        continue;
      }
    }
    if (drift > 0.2 || landing.onGround) {
      // Water first flows off the pillar horizontally. Correct toward the
      // surveyed column before that current carries us into a dry fall.
      await action('move', { forward: true, sneak: landing.inWater && !landing.onGround,
        yaw: Math.atan2(-dx, dz) * 180 / Math.PI, ticks: drift > 0.55 ? 4 : 2 });
    } else {
      await action('move', { sneak: true, ticks: 5 });
    }
  }
  return false;
}

export async function catchEndFall(action, player) {
  if (!player?.inWorld || player.dead) return false;
  if (player.onGround || player.inWater) return true;
  const nativeLanding = (await action('set_reflexes'))?.waterLanding === true;
  const fullBuckets = (await action('get_inventory')).slots.filter(stack => stack.id === WATER_BUCKET);
  const [bucket] = fullBuckets;
  if (nativeLanding) {
    // The native reflex pours as soon as it can reach the ground.
    if (bucket?.slot >= 9) await hold(action, WATER_BUCKET, { allowConsumed: true });
  } else {
    if (!bucket) return false;
    await action('look', { pitch: 90 });
    if (bucket.slot < 9) {
      if ((await action('select_slot', { slot: bucket.slot }))?.mainHand?.id !== WATER_BUCKET) return false;
    } else {
      await hold(action, WATER_BUCKET);
    }
  }
  let placedWater = false;
  // A dragon launch can last several seconds; at the very end the ground is
  // within item reach for only a few ticks. Sample across the whole fall.
  const deadline = performance.now() + 8_000;
  while (performance.now() < deadline) {
    let landing = await action('observe');
    if (!landing?.inWorld || landing.dead) return false;
    if (nativeLanding && landing.events?.includes('placed water beneath a dangerous fall')) placedWater = true;
    // iBEjdX: native water contact can precede solid footing by one tick.
    if (nativeLanding && placedWater && landing.inWater && !landing.onGround && fullBuckets.length) {
      await setTimeout(50);
      landing = await action('observe');
      if (!landing?.inWorld || landing.dead) return false;
    }
    if (landing.inWater) {
      // MDL7Os: once grounded, recover the spent landing source before it can flood Mushroom's shelter.
      if (landing.onGround && fullBuckets.length && !landing.threats?.some(t => t.distance <= 8)) {
        const stock = await action('get_inventory');
        if (stock.slots.filter(stack => stack.id === WATER_BUCKET).length < fullBuckets.length) {
          await refillEndBucket(action, stock, undefined, { fillAdditional: true });
        }
      }
      return true;
    }
    if (landing.onGround) {
      // The local collision can appear one tick before the server's fall damage.
      await setTimeout(100);
      const confirmed = await action('observe');
      return Boolean(confirmed?.inWorld && !confirmed.dead && confirmed.health >= 4);
    }
    const hit = landing.crosshair;
    if (!nativeLanding && !placedWater && landing.mainHand?.id === WATER_BUCKET
        && hit?.type === 'block' && hit.face === 'up' && hasDrySupport(hit.block)) {
      placedWater = (await action('use_item'))?.success === true;
    }
    await setTimeout(20);
  }
  return false;
}

export async function dismantleCrystalPillar(action, player, base, material, pickaxe) {
  const [x, floor, z] = base;
  const safeStance = (view, height) => view?.inWorld && view.onGround && !view.dead && view.health >= 10
    && String(feet(view)) === String([x, height, z]);
  const top = Math.floor(player.position.y);
  if (top <= floor || !safeStance(player, top)) return safeStance(player, floor);
  // OCIGbl, SwzT4O: the dragon can cross our view between two landings.
  // Finish the current drop, then take the water route instead of digging again.
  let dragonNearby = closeDragon(player);
  if (player.mainHand?.id !== pickaxe) {
    await hold(action, pickaxe);
    player = await action('observe');
  }
  await action('look', { pitch: 90 });
  for (let height = top; height > floor; height--) {
    if (!safeStance(player, height)) return false;
    if (height > floor + 1 && (dragonNearby || closeDragon(player))) return false;
    const pos = [x, height - 1, z];
    const view = await action('get_blocks', { center: pos, size: [1, 3, 1], format: 'json' });
    if (!view?.cells.some(cell => cell.y === height - 1 && cell.b === material)
        || !view.cells.some(cell => cell.y === height - 2 && hasDrySupport(cell.b))) return false;
    const removed = await action('break_block', { pos, maxTicks: 75 });
    if (!removed?.broken || removed.block !== material) return false;
    for (let settle = 0; settle < 8; settle++) {
      player = await action('observe');
      if (!player?.inWorld || player.dead || player.health < 10) return false;
      dragonNearby ||= closeDragon(player);
      if (safeStance(player, height - 1)) break;
      const [currentX, , currentZ] = feet(player);
      if (currentX !== x || currentZ !== z) return false;
      await setTimeout(100);
    }
    if (!safeStance(player, height - 1)) return false;
  }
  return safeStance(player, floor);
}

async function firingGround(action, crystal, plan, { reuseOnly = false } = {}) {
  const [x, y, z] = crystal.pos.map(Math.floor);
  const bottom = plan.base[1] - 6;
  const top = y + 5;
  const center = [x + plan.dx * 19, Math.floor((bottom + top + 1) / 2), z + plan.dz * 19];
  const size = plan.dx ? [49, top - bottom + 1, 25] : [25, top - bottom + 1, 49];
  const view = await action('get_blocks', { center, size, format: 'json' });
  if (!view || view.stats?.unloadedChunks) return null;
  const solid = new Set(view.cells.filter(cell => !/:(?:fire|soul_fire)$/.test(cell.b))
    .map(cell => `${cell.x},${cell.y},${cell.z}`));
  const dry = view.cells.filter(cell => (cell.x - x) * plan.dx + (cell.z - z) * plan.dz >= 14
    && Math.abs(cell.y + 1 - plan.base[1]) <= 5 && hasDrySupport(cell.b)
    && !solid.has(`${cell.x},${cell.y + 1},${cell.z}`)
    && !solid.has(`${cell.x},${cell.y + 2},${cell.z}`));
  const vantage = [x + plan.dx * 30, plan.base[1], z + plan.dz * 30];
  const candidates = dry.map(cell => [cell.x, cell.y + 1, cell.z])
    .sort((a, b) => horizontal(a, vantage) - horizontal(b, vantage));
  function findFiringLine(opening) {
    let first;
    for (const [x, y, z] of candidates) {
      const needed = new Set();
      const heights = [1, 1.5, 0.65, 1.75].filter(height => {
        const blockers = new Set();
        const target = [crystal.pos[0], crystal.pos[1] + height, crystal.pos[2]];
        const clear = [0, -0.35, 0.35].every(offset => clearBowArc({
          position: { x: x + 0.5 + plan.dz * offset, y, z: z + 0.5 + plan.dx * offset },
        }, target, pos => {
          const key = String(pos);
          if (!solid.has(key)) return false;
          if (!opening.has(key)) return true;
          blockers.add(key);
          return false;
        }));
        if (clear) for (const key of blockers) needed.add(key);
        return clear;
      });
      if (!heights.length) continue;
      const firing = { line: [x, y, z], heights, bars: plan.bars.filter(pos => needed.has(String(pos))) };
      if (heights.length >= 2) return firing;
      first ??= firing;
    }
    return first ?? null;
  }

  // A previous climb may have opened a clear line before an interrupted descent.
  const alreadyOpen = findFiringLine(new Set());
  if (alreadyOpen || reuseOnly) return alreadyOpen;

  const [pillarX, pillarY, pillarZ] = plan.base;
  for (let height = pillarY; height < plan.top; height++) {
    solid.add(String([pillarX, height, pillarZ]));
    solid.add(String([pillarX + plan.dx, height, pillarZ + plan.dz]));
  }
  return findFiringLine(new Set(plan.bars.map(String)));
}

export async function openCrystalCage(action, player, crystal, dangerous) {
  const [x, y, z] = crystal.pos.map(Math.floor);
  const floor = Math.floor(player.position.y);
  const low = floor - 6;
  const high = y + 2;
  if (high - low >= 58 || high <= low) return null;
  const terrain = await action('get_blocks', { center: [x, Math.floor((high + low + 1) / 2), z],
    size: [15, high - low + 1, 15], format: 'json' });
  if (!terrain || terrain.stats?.unloadedChunks) return null;
  const plan = cageApproach(terrain.cells, crystal, player);
  if (!plan) return null;
  // A retreat can leave the nearest climb on the wrong side of an existing window.
  if (plan.otherWindow) {
    const reuse = await firingGround(action, crystal, plan.otherWindow, { reuseOnly: true });
    if (await dangerous()) return null;
    if (reuse) return { line: reuse.line, heights: reuse.heights };
  }
  const firing = await firingGround(action, crystal, plan);
  if (!firing) return null;
  const { line, heights, bars } = firing;
  if (bars.length === 0) return { line, heights };
  const stock = await action('get_inventory');
  const blocks = MATERIAL.find(item => stock.slots.reduce((sum, stack) =>
    sum + (stack.id === item ? stack.count : 0), 0) >= plan.top - plan.base[1]);
  const pickaxe = PICKAXE.find(item => stock.slots.some(stack => stack.id === item));
  if (!blocks || !pickaxe || !stock.slots.some(stack => stack.id === WATER_BUCKET)) return null;
  const visited = [];
  const rejected = new Set();
  for (let approach = 0; horizontal(feet(player), plan.base) > 1 && approach < 12; approach++) {
    if (player.health < 16 || await dangerous()) return null;
    // yAQ3AU: the walk itself can spend the last bucket saving us from a fall.
    if (player.onGround && player.inWater && player.events?.includes('placed water beneath a dangerous fall')
        && !player.threats?.some(threat => threat.distance <= 8)) {
      await refillEndBucket(action, await action('get_inventory'));
      player = await action('observe');
      if (!player?.inWorld || player.dead || player.health < 16 || !player.onGround || await dangerous()) return null;
    }
    visited.push(feet(player));
    if (!await stepOut(action, player, visited, plan.base, 'surface', rejected)) return null;
    player = await action('observe');
  }
  if (!(await action('go_to', { pos: plan.base, stopDistance: 0.3, maxTicks: 45 }))?.arrived) return null;
  player = await action('observe');
  if (!player.onGround || feet(player).join(',') !== plan.base.join(',')) return null;
  for (let adjust = 0; adjust < 4; adjust++) {
    const dx = plan.base[0] + 0.5 - player.position.x;
    const dz = plan.base[2] + 0.5 - player.position.z;
    if (Math.hypot(dx, dz) <= 0.2) break;
    await action('move', { forward: true, sneak: true, ticks: 2, yaw: Math.atan2(-dx, dz) * 180 / Math.PI });
    player = await action('observe');
    if (!player.onGround || feet(player).join(',') !== plan.base.join(',')) return null;
  }
  const kit = await action('get_inventory');
  if (!kit?.slots?.some(stack => stack.id === WATER_BUCKET)) return null;
  await keepLandingBucketOnHotbar(action, kit);
  await hold(action, blocks);
  let opened = false;
  let cutBars = false;
  player = await pillarUp(action, player, plan.top,
    pose => pose.health < 16 || closeDragon(pose) || dangerous());
  if (player.onGround && Math.floor(player.position.y) === plan.top && player.health >= 16
      && !closeDragon(player) && !await dangerous()) {
    await hold(action, pickaxe);
    opened = true;
    for (const pos of bars) {
      const existing = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
      if (!existing?.cells.some(cell => cell.b === BARS)) continue;
      const current = await action('observe');
      if (!current?.onGround || current.health < 16 || closeDragon(current)
          || await dangerous() || !(await action('break_block', { pos, maxTicks: 75 }))?.broken) {
        opened = false;
        break;
      }
      cutBars = true;
    }
  }
  player = await action('observe');
  // Dismantling keeps the bow corridor dry. Water remains the way down
  // if damage or a displaced stance makes it unsafe to keep mining.
  let returned = await dismantleCrystalPillar(action, player, plan.base, blocks, pickaxe);
  if (!returned) {
    player = await action('observe');
    if (player.onGround && horizontal(feet(player), plan.base) === 0) {
      returned = await descendCrystalPillar(action, player, plan, line, dangerous);
      if (!returned) player = await action('observe');
    }
    if (!returned && await catchEndFall(action, player)) {
      const landing = await action('observe');
      if (landing?.position.y <= plan.base[1] + 3) {
        returned = (landing.onGround && !landing.inWater) || await leaveShallowWater(action, line, dangerous);
      }
    }
  }
  if (returned && opened) return { line, heights };
  return cutBars ? { cutBars } : null;
}
