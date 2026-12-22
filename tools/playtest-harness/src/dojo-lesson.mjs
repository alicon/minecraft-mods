import { tendPen } from './dojo-zoo.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { AGILITY, headingTo, steerToward } from './expedition-agility.mjs';
import {
  breakVisible, descendQuarry, eatExpeditionMeal,
  hold, raiseQuarryStance, retreatFromNearbyMob, swimToDryGround,
} from './expedition-home.mjs';
import { smeltExpeditionIron } from './expedition-furnace.mjs';
import { hasDrySupport } from './expedition-navigation.mjs';
import { reachLog, REACH_LOG_DEFAULTS, REACH_LOG_SPACE } from './dojo-reach-log.mjs';
import { carveStep } from './dojo-walk.mjs';

const center = ([x, y, z]) => ({ x: x + 0.5, y, z: z + 0.5 });
const offset = ([x, y, z], dx, dy, dz) => [x + dx, y + dy, z + dz];
const move = (action, pos, maxTicks = 28, stopDistance = 0.8) =>
  action('go_to', { pos, maxTicks, stopDistance });
const craft = (action, item, count = 1) => action('craft', { item: `minecraft:${item}`, count });
const closeMenu = action => action('stop', { closeScreen: true });
const dx = arena => Math.sign(arena.target[0] - arena.start[0]);

export const PRODUCTION_LESSON = {
  backWallFirst: false, roofJumpTicks: 4,
  mineTicks: 76, travelTicks: AGILITY.cruiseTicks, gatherRange: 2.5, warningDistance: 7, eatAt: 16,
  ...REACH_LOG_DEFAULTS, climbStyle: 'auto', treeOrder: 'top',
  treePillar: false, attackTicks: 12, strafeTicks: 0, useShield: false,
  creeperWarning: 12, retreatDistance: 10, holeStyle: 'stairs', waitDistance: 5,
  descentRoute: 'stairs',
};
const combatKnobs = {
  attackTicks: { type: 'int', min: 8, max: 24 },
  strafeTicks: { type: 'int', min: 0, max: 8 },
  useShield: { type: 'bool' },
};
const climbKnob = { climbStyle: { type: 'enum', values: ['auto', 'dig', 'pillar', 'reroute'] } };
export const LESSON_SPACE = {
  'first-night': {
    backWallFirst: { type: 'bool' },
    roofJumpTicks: { type: 'int', min: 3, max: 6 },
  },
  'one-block': { mineTicks: { type: 'int', min: 60, max: 100 } },
  'reach-log': REACH_LOG_SPACE,
  tree: { treeOrder: { type: 'enum', values: ['top', 'bottom'] }, treePillar: { type: 'bool' } },
  eat: { eatAt: { type: 'int', min: 6, max: 19 } },
  climb: climbKnob,
  ledge: climbKnob,
  hole: { holeStyle: { type: 'enum', values: ['stairs', 'pillar'] } },
  'safe-descent': { descentRoute: { type: 'enum', values: ['stairs', 'alternating'] } },
  'raid-defense': combatKnobs,
  zombie: combatKnobs,
  skeleton: combatKnobs,
  creeper: {
    creeperWarning: { type: 'int', min: 4, max: 16 },
    retreatDistance: { type: 'int', min: 5, max: 14 },
  },
  'pet-terrain': {
    travelTicks: { type: 'int', min: 2, max: 12 },
    waitDistance: { type: 'float', min: 2.5, max: 8 },
  },
  movement: { travelTicks: { type: 'int', min: 2, max: 12 } },
  gathering: { gatherRange: { type: 'float', min: 1.2, max: 3.1 } },
  combat: { warningDistance: { type: 'int', min: 4, max: 15 } },
  survival: { warningDistance: { type: 'int', min: 4, max: 15 } },
  pet: { travelTicks: { type: 'int', min: 2, max: 12 } },
};

export function lessonScore(state, maxTicks) {
  const progress = Math.min(1, state.progress / state.required);
  const bonus = state.completed ? 20 * (1 - Math.min(1, state.ticks / maxTicks)) : 0;
  return state.dead ? 0 : Math.round((75 * progress + bonus + 5 * Math.min(1, state.health / 20)) * 10) / 10;
}

async function harvest(action, arena, params, memory) {
  if (!memory.tool) {
    const item = arena.drill === 'tree' ? 'minecraft:stone_axe' : 'minecraft:stone_pickaxe';
    await hold(action, item);
    memory.tool = true;
  }
  if (arena.drill === 'tree') {
    const logs = params.treeOrder === 'top' ? [...arena.work].reverse() : arena.work;
    if (memory.index >= logs.length) return move(action, arena.target, 24, 0.4);
    await move(action, arena.target, 24, params.gatherRange);
    const log = logs[memory.index];
    const player = await action('observe');
    if (params.treePillar && log[1] - player.position.y > 3 && player.onGround) {
      await raisePillar(action, player);
      await hold(action, 'minecraft:stone_axe');
    }
    const cut = await action('break_block', { pos: log, maxTicks: 26 });
    if (cut?.broken) memory.index++;
    return;
  }
  if (memory.index >= arena.work.length) {
    await move(action, arena.target);
    return;
  }
  const work = arena.work[memory.index];
  const here = offset(work, -dx(arena), -Number(work[1] !== arena.start[1]), 0);
  await move(action, here, params.travelTicks * 6, params.gatherRange > 2 ? 0.9 : 0.5);
  const result = await action('break_block', { pos: work, maxTicks: 42 });
  if (result?.broken || /nothing|no block|air/i.test(result?.reason ?? '')) memory.index++;
}

async function raisePillar(action, player) {
  const here = [player.position.x, player.position.y, player.position.z].map(Math.floor);
  if (!player.onGround || player.inWater || !await hold(action, 'minecraft:dirt', { allowConsumed: true })) return false;
  const result = await action('place_block', { pos: here });
  return result?.blockAtPos === 'minecraft:dirt';
}

async function ledge(action, arena, player, params, memory) {
  const target = center(arena.target);
  if (params.climbStyle === 'reroute' && !memory.bypass) {
    const ramp = center(arena.bypass);
    await steerToward(action, player, ramp, { jump: true, ticks: 4 });
    memory.bypass = Math.hypot(player.position.x - ramp.x, player.position.z - ramp.z) <= 1.2
      && player.position.y >= ramp.y - 0.1;
    return;
  }
  const result = await move(action, arena.target, 14, 0.6);
  const after = await action('observe');
  if (result?.arrived || !after?.position) return;
  const yaw = headingTo(after.position, target);
  if (params.climbStyle !== 'pillar' && params.climbStyle !== 'reroute'
      && await carveStep(action, result, Math.floor(after.position.y), yaw)) return;
  if (params.climbStyle === 'pillar' && after.position.y < target.y - 1 && await raisePillar(action, after)) return;
  await steerToward(action, after, target, { jump: true, ticks: 4 });
}

async function escapeHole(action, arena, player, params, memory) {
  const target = center(arena.target);
  if (params.holeStyle === 'pillar' && player.position.y < target.y - 1) {
    if (!await raisePillar(action, player)) await sleep(130);
    return;
  }
  const second = center(offset(arena.bypass, dx(arena), 1, 0));
  const step = params.holeStyle === 'pillar' || memory.rim ? target : memory.bypass ? second : center(arena.bypass);
  await steerToward(action, player, step, { jump: true, ticks: 4 });
  if (player.position.y >= step.y - 0.1
      && Math.hypot(player.position.x - step.x, player.position.z - step.z) < 1.2) {
    if (memory.bypass) memory.rim = true;
    else memory.bypass = true;
  }
}

const DESCENT_MATERIAL = /^minecraft:(?:dirt|stone|gravel)$/;

async function safeDescent(action, arena, player, params, memory) {
  const here = [player.position.x, player.position.y, player.position.z].map(Math.floor);
  const [x, y, z] = here;
  const [startX, , startZ] = arena.start;
  if (player.inWater) {
    await swimToDryGround(action, player, false);
    return;
  }
  if (!player.onGround) return sleep(125);
  const [safeX, safeZ] = [x - startX, z - startZ];
  // Stay inside the cored terrain. Alternating tries its previous column first; the
  // staircase takes the next side of a small square, rechecking the rock each time.
  const toward = params.descentRoute === 'alternating' && memory.lastColumn
    ? [memory.lastColumn[0], y - 1, memory.lastColumn[2]]
    : safeX < 1 && safeZ <= 0 ? [x + 1, y - 1, z]
      : safeZ < 1 && safeX >= 1 ? [x, y - 1, z + 1]
        : safeX > 0 ? [x - 1, y - 1, z] : [x, y - 1, z - 1];
  const protectedGround = new Set();
  // These face columns leave at least one full block between the stair and the outer drop.
  for (let i = -6; i <= 6; i++) for (const radius of [4, 5, 6]) {
    for (let dy = -1; dy <= 1; dy++) for (const edge of [radius, -radius]) {
      protectedGround.add(String([startX + edge, y + dy, startZ + i]));
      protectedGround.add(String([startX + i, y + dy, startZ + edge]));
    }
  }
  const checked = async (name, args) => {
    if (name !== 'break_block') return action(name, args);
    const [bx, by, bz] = args.pos;
    if (Math.abs(bx - x) + Math.abs(bz - z) !== 1 || by < y - 1) return { broken: false };
    const view = await action('get_blocks', { center: [bx, y - 1, bz], size: [3, 7, 3], format: 'json' });
    if (!view?.cells || view.stats?.unloadedChunks) return { broken: false };
    const blockAt = (cx, cy, cz) => view.cells.find(cell => cell.x === cx && cell.y === cy && cell.z === cz)?.b;
    const block = blockAt(bx, by, bz);
    if (args.gravelOnly && block !== 'minecraft:gravel') return { broken: false };
    const { gravelOnly, ...nativeArgs } = args;
    const floor = blockAt(bx, y - 2, bz);
    if (!DESCENT_MATERIAL.test(block ?? '') || !hasDrySupport(floor)
        || view.cells.some(cell => /:(?:lava|water)$/.test(cell.b ?? '')
          && Math.abs(cell.x - bx) + Math.abs(cell.z - bz) <= 1 && Math.abs(cell.y - by) <= 1)) {
      return { broken: false };
    }
    await hold(action, /:(?:dirt|gravel)$/.test(block) ? 'minecraft:iron_shovel' : 'minecraft:iron_pickaxe');
    return action(name, nativeArgs);
  };
  const landing = await descendQuarry(checked, player, null, [], protectedGround,
    { toward, rejected: memory.rejected });
  if (Array.isArray(landing)) memory.lastColumn = here;
  else {
    // Falling gravel may refill the entry after its upper block was checked.
    for (const yy of [y + 1, y, y - 1]) await checked('break_block', { pos: [toward[0], yy, toward[2]], maxTicks: 16, gravelOnly: true });
    await sleep(130);
  }
}

async function findNearestTree(action, player) {
  const column = [player.position.x, player.position.y, player.position.z].map(Math.floor);
  const survey = await action('get_blocks', { center: column, size: [31, 3, 19], format: 'json' });
  const log = survey?.cells?.filter(cell => cell.y === column[1] && /_log$/.test(cell.b ?? ''))
    .sort((a, b) => Math.hypot(a.x - column[0], a.z - column[2]) - Math.hypot(b.x - column[0], b.z - column[2]))[0];
  if (log) await move(action, [log.x, log.y, log.z], 32, 1.8);
}

async function climb(action, arena, player, params) {
  const target = center(arena.target);
  const toward = arena.target[0] > arena.start[0] ? 1 : -1;
  const next = [Math.floor(player.position.x) + toward, Math.floor(player.position.y) + 1, arena.start[2]];
  const moved = await move(action, next, 16);
  if (!moved?.arrived) {
    if (arena.drill === 'climb' && params.climbStyle !== 'dig'
        && await raiseQuarryStance(action, player, offset(next, 0, 1, 0))) return;
    if (arena.drill === 'climb' && params.climbStyle !== 'pillar' && /blocked by/.test(moved?.reason ?? '')
        && await carveStep(action, moved, Math.floor(player.position.y), headingTo(player.position, target))) return;
    await steerToward(action, player, target, { jump: true, ticks: params.travelTicks });
  }
}

async function shearSheep(action, arena, state) {
  if (!state.crafted) return craft(action, 'shears');
  if (state.sheared) {
    const drops = await action('get_entities', { type: 'item', radius: 12 });
    const wool = drops?.entities?.find(drop => drop.item?.id === 'minecraft:pink_wool');
    if (!wool) return sleep(150);
    return action('go_to', { entityId: wool.id, stopDistance: 0.3, maxTicks: 30 });
  }
  const flock = await action('get_entities', { type: 'minecraft:sheep', radius: 32 });
  const sheep = flock?.entities?.find(entity => entity.id === arena.sheep);
  if (!sheep) return sleep(150);
  if (sheep.distance > 3) return action('go_to', { entityId: sheep.id, stopDistance: 2, maxTicks: 36 });
  await hold(action, state.dyed ? 'minecraft:shears' : 'minecraft:pink_dye');
  await action('interact_entity', { entityId: sheep.id });
  await sleep(200);
}

async function rideHorse(action, arena, state, player, params) {
  if (state.driving) {
    const target = center(arena.target);
    if (Math.hypot(target.x - player.position.x, target.z - player.position.z) < 1.5) return sleep(150);
    return steerToward(action, player, target, { ticks: Math.min(4, params.travelTicks) });
  }
  if (state.mounted) {
    // Let the untamed horse buck us off or show hearts before trying again.
    if (!state.tamed) return sleep(200);
    return action('move', { sneak: true, ticks: 3 });
  }
  const herd = await action('get_entities', { type: 'minecraft:horse', radius: 32 });
  const horse = herd?.entities?.find(entity => entity.id === arena.horse);
  if (!horse) return sleep(150);
  if (horse.distance > 3) return action('go_to', { entityId: horse.id, stopDistance: 2, maxTicks: 36 });
  if (state.tamed && !state.saddled) {
    // gJ7VzB: the saddle can leave the hotbar before the server receipt reflects the equipment change.
    if (!await hold(action, 'minecraft:saddle', { allowConsumed: true })) return sleep(200);
  } else {
    // The found saddle is the only item in this arena. Keep a free hand to mount.
    await action('select_slot', { slot: 1 });
  }
  await action('interact_entity', { entityId: horse.id });
  await sleep(200);
}

async function water(action, arena, state, player, params) {
  const target = center(arena.target);
  if (arena.drill === 'row') {
    if (!state.boarded) {
      await action('interact_entity', { entityId: arena.boat });
      return;
    }
    await steerToward(action, player, target, { ticks: params.travelTicks + 4 });
    return;
  }
  if (arena.drill === 'swim' && player.inWater && !state.submerged) {
    await action('look', { yaw: headingTo(player.position, target), pitch: 64 });
    await steerToward(action, player, target, { look: false, forward: true, ticks: 9 });
  } else if (player.inWater || state.submerged) {
    const result = await swimToDryGround(action, player, false, arena.target);
    if (!result) {
      await action('look', { pitch: -12 });
      await steerToward(action, player, target, { jump: true, sprint: true, ticks: 9 });
    }
  } else {
    await steerToward(action, player, target, { ticks: params.travelTicks + 2 });
  }
  if (arena.drill === 'pet-water' && Math.abs(player.position.x - target.x) <= 1.5 && !player.inWater) {
    await sleep(250);
  }
}

async function craftTools(action, arena, memory) {
  if (memory.finishedWork) return;
  const table = offset(arena.start, -1, 0, 1);
  await craft(action, 'oak_planks', 12);
  await craft(action, 'stick', 4);
  await craft(action, 'crafting_table');
  await hold(action, 'minecraft:crafting_table');
  await action('place_block', { pos: table });
  await action('interact_block', { pos: table });
  await craft(action, 'wooden_pickaxe');
  await closeMenu(action);
  await hold(action, 'minecraft:wooden_pickaxe');
  for (const block of arena.work.slice(0, 3)) {
    await move(action, offset(block, 0, 0, -1), 22, 0.4);
    await breakVisible(action, block).catch(() => false);
    await move(action, block, 15, 0.3);
  }
  await move(action, offset(arena.start, -1, 0, 0), 35, 0.5);
  await action('interact_block', { pos: table });
  const result = await craft(action, 'stone_pickaxe');
  await closeMenu(action);
  memory.finishedWork = result?.success === true;
}

async function shelter(action, arena, memory, params) {
  const night = arena.drill === 'first-night';
  // A failed build still earns its native score. Do not void its opponent.
  if (!await hold(action, 'minecraft:oak_planks', { allowConsumed: night })) return sleep(300);
  const side = night && arena.start?.[0] > arena.target[0] ? -1 : 1;
  const sides = [[0, 0, 1], [0, 0, -1]];
  const back = [side, 0, 0];
  const walls = night && params.backWallFirst ? [back, ...sides] : [...sides, back];
  if (!memory.finishedWork) {
    await move(action, offset(arena.target, -side, 0, 0), 28, night ? 0.3 : 0.5);
    for (const [x, , z] of walls) {
      for (const y of night ? [0, 1] : [0, 1, 2]) await action('place_block', { pos: offset(arena.target, x, y, z) });
    }
    if (night) {
      await action('move', { jump: true, ticks: params.roofJumpTicks ?? 4 });
      await action('place_block', { pos: offset(arena.target, side, 2, 0) });
    }
    const roof = await action('place_block', { pos: offset(arena.target, 0, 2, 0) });
    memory.finishedWork = roof?.blockAtPos === 'minecraft:oak_planks';
  }
  if (night && !memory.finishedWork) return;
  const entry = await move(action, arena.target, 20, night ? 0.3 : 0.35);
  if (night && entry?.arrived && memory.finishedWork) {
    for (const y of [0, 1]) await action('place_block', { pos: offset(arena.target, -side, y, 0) });
  }
}

async function combat(action, arena, player, params, memory) {
  if (!memory.tool && !['creeper', 'retreat', 'shield'].includes(arena.drill)) {
    await hold(action, arena.drill === 'skeleton' ? 'minecraft:bow' : 'minecraft:stone_sword');
    memory.tool = true;
  }
  if (arena.drill === 'creeper') {
    const threat = player.threats?.find(entry => entry.type === 'minecraft:creeper');
    if (!threat?.pos || threat.distance > params.creeperWarning) return sleep(100);
    if (await retreatFromNearbyMob(action, player, memory.visited, memory.rejected,
      params.warningDistance, params.creeperWarning, 8)) return;
    const away = player.position.x >= threat.pos[0] ? 1 : -1;
    return move(action, [Math.floor(threat.pos[0] + away * params.retreatDistance),
      arena.start[1], Math.floor(player.position.z)], 22);
  }
  if (arena.drill === 'retreat') {
    if (!await retreatFromNearbyMob(action, player, memory.visited, memory.rejected,
      params.warningDistance + arena.level, 16, 8)) {
      await move(action, offset(arena.start, -dx(arena) * 7, 0, 4), 24);
    }
    return;
  }
  const raid = arena.drill === 'raid-defense';
  const threat = raid
    ? (await action('get_entities', {type:'minecraft:pillager', radius:32})).entities
      ?.filter(entity => entity.type === 'minecraft:pillager' && entity.health !== 0)
      .sort((a, b) => a.distance - b.distance)[0]
    : player.threats?.[0];
  if (!threat) return sleep(150);
  if (raid && threat.distance > 2.6) {
    return action('go_to', { entityId:threat.id, stopDistance:1.6, maxTicks:24 });
  }
  if (params.strafeTicks > 0 && threat.distance < 10 && Array.isArray(threat.pos)) {
    const [x, y, z] = threat.pos;
    await action('move', { yaw: headingTo(player.position, { x, y, z }),
      [memory.index++ % 2 ? 'left' : 'right']: true, ticks: params.strafeTicks });
  }
  if (params.useShield && threat.distance <= 9) {
    await action('look', { entityId: threat.id });
    if (arena.drill === 'skeleton') {
      await hold(action, 'minecraft:stone_sword');
      await action('use_item', { ticks: 8 });
      await hold(action, 'minecraft:bow');
    } else await action('use_item', { ticks: 5 });
  }
  if (arena.drill === 'shield') {
    await action('look', { entityId: threat.id });
    await action('use_item', { ticks: 25 });
  } else if (arena.drill === 'skeleton') {
    await action('look', { entityId: threat.id });
    await action('use_item', { ticks: Math.max(20, params.attackTicks + 8) });
  } else if (threat.distance <= 3.1) {
    await action('attack_entity', { entityId: threat.id });
    await sleep(params.attackTicks * 50);
  } else if (Array.isArray(threat.pos)) await move(action, threat.pos.map(Math.floor), 18, 2.1);
  else await move(action, arena.target, 18, 2.1);
}

async function act(action, arena, state, player, params, memory) {
  switch (arena.drill) {
    case 'tree': case 'tunnel': case 'vein': case 'strip-branch': case 'lava-dig':
      return harvest(action, arena, params, memory);
    case 'nearest-tree': return findNearestTree(action, player);
    case 'reach-log': return reachLog(action, arena, player, params, memory);
    case 'ledge': return ledge(action, arena, player, params, memory);
    case 'hole': return escapeHole(action, arena, player, params, memory);
    case 'safe-descent': return safeDescent(action, arena, player, params, memory);
    case 'climb': return climb(action, arena, player, params);
    case 'pet-terrain':
      return state.dog_distance > params.waitDistance ? sleep(150) : climb(action, arena, player, params);
    case 'pet-zoo': return tendPen(action, arena, state, memory);
    case 'shears': return shearSheep(action, arena, state);
    case 'horse': return rideHorse(action, arena, state, player, params);
    case 'swim': case 'row': case 'pet-water': return water(action, arena, state, player, params);
    case 'one-block': return action('break_block', { pos: arena.target, maxTicks: params.mineTicks });
    case 'clutch':
      if (!memory.tool) {
        await hold(action, 'minecraft:water_bucket');
        await action('set_reflexes', { waterLanding: true });
        memory.tool = true;
      }
      return steerToward(action, player, center(arena.target), { ticks: params.travelTicks });
    case 'eat': return player.food <= params.eatAt
      ? eatExpeditionMeal(action, player, 'minecraft:cooked_beef') : sleep(180);
    case 'light': {
      if (memory.index >= arena.work.length) return sleep(125);
      const pos = arena.work[memory.index];
      await hold(action, 'minecraft:torch');
      await move(action, offset(pos, 0, 0, 1), 18, 0.8);
      if ((await action('place_block', { pos }))?.blockAtPos?.includes('torch')) memory.index++;
      return;
    }
    case 'torches':
      await craft(action, 'oak_planks', 4);
      await craft(action, 'stick', 8);
      return craft(action, 'torch', arena.required);
    case 'stone-tools': return craftTools(action, arena, memory);
    case 'smelt':
      await move(action, offset(arena.work[0], -1, 0, 0));
      await action('interact_block', { pos: arena.work[0] });
      await smeltExpeditionIron(action, arena.required);
      return closeMenu(action);
    case 'first-night': {
      if (state.sheltered) return sleep(500);
      if (memory.index < arena.work.length) {
        const pos = arena.work[memory.index];
        const cut = await action('break_block', {pos, maxTicks:90});
        if (cut?.broken) {
          if (memory.index === 1) await move(action, arena.work[0], 20, 0.4);
          memory.index++;
        }
        return;
      }
      if (!memory.planks) {
        const stock = await action('get_inventory');
        const planks = stock.slots.filter(slot => slot.id === 'minecraft:oak_planks')
          .reduce((total, slot) => total + slot.count, 0);
        if (planks >= 12) memory.planks = true;
        else {
          await craft(action, 'oak_planks', 4);
          await closeMenu(action);
        }
        return;
      }
      return shelter(action, arena, memory, params);
    }
    case 'shelter': return shelter(action, arena, memory, params);
    case 'raid-defense': case 'zombie': case 'skeleton': case 'creeper': case 'night-group': case 'shield': case 'retreat':
      return combat(action, arena, player, params, memory);
    case 'pet-fire': case 'regroup': return move(action, arena.target, 26, 0.6);
    default: throw new Error(`Unknown lesson ${arena.drill}`);
  }
}

export async function lessonTry(action, arena, params, { readState, say }) {
  const memory = { index: 0, visited: [], rejected: new Set() };
  await action('set_reflexes', { autoEat: false, autoDefend: false, chargeRanged: false, waterLanding: false });
  let state = await readState();
  let displayed = '';
  try {
    while (!state.completed && !state.dead && !state.fell &&
        !(arena.drill === 'raid-defense' && state.enemies === 0) && !(arena.drill === 'clutch' && state.landed) && state.ticks < arena.max_ticks) {
      const display = `${arena.drill.replaceAll('-', ' ')} · level ${arena.level} · ${state.progress}/${state.required} · ${Math.floor(state.ticks / 20)}s`;
      if (display !== displayed) {
        await say(display);
        displayed = display;
      }
      let player = await action('observe');
      // A refused or transient observation is not the end of a native exercise.
      for (let retry = 0; retry < 3 && !player?.position && !player?.dead; retry++) {
        state = await readState();
        if (state.dead || state.completed) break;
        await sleep(150);
        player = await action('observe');
      }
      if (state.dead || state.completed) break;
      if (player?.dead) {
        state = { ...await readState(), dead: true, completed: false, health: 0 };
        break;
      }
      if (!player?.position) throw new Error('The lesson lost the live player pose');
      await act(action, arena, state, player, params, memory);
      state = await readState();
    }
    if (arena.drill === 'raid-defense') {
      const score = state.dead || state.enemies ? 0 : 25 * state.villagers + 1.25 * state.health;
      return { ...state, origin: arena.origin, score };
    }
    if (arena.drill === 'one-block') {
      const score = state.dead || state.fell ? 0 : Math.round(1000 * state.progress / state.required) / 10;
      return { ...state, origin: arena.origin, score };
    }
    if (arena.drill === 'clutch') {
      const score = state.landed && !state.dead ? 50 + 2.5 * Math.min(20, state.health) : 0;
      return { ...state, origin: arena.origin, drop: arena.drop, score };
    }
    const score = arena.drill === 'reach-log'
      ? (state.completed ? Math.round((100 - 40 * Math.min(1, state.ticks / arena.max_ticks)) * 10) / 10 : 0)
      : lessonScore(state, arena.max_ticks);
    return { ...state, variant: arena.variant, origin: arena.origin,
      ...(arena.drill === 'safe-descent' ? { depth: state.progress } : {}),
      ...(arena.drill === 'reach-log' ? { reached: state.completed } : {}), score };
  } finally {
    await action('set_reflexes', { autoEat: true, autoDefend: false, chargeRanged: false, waterLanding: false }).catch(() => {});
  }
}
