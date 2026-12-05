import { setTimeout as sleep } from 'node:timers/promises';
import { AGILITY, headingTo, steerToward } from './expedition-agility.mjs';
import {
  breakVisible, chopStarterTrunk, eatExpeditionMeal,
  hold, raiseQuarryStance, retreatFromNearbyMob, swimToDryGround,
} from './expedition-home.mjs';
import { smeltExpeditionIron } from './expedition-furnace.mjs';
import { carveStep } from './dojo-walk.mjs';

const center = ([x, y, z]) => ({ x: x + 0.5, y, z: z + 0.5 });
const offset = ([x, y, z], dx, dy, dz) => [x + dx, y + dy, z + dz];
const move = (action, pos, maxTicks = 28, stopDistance = 0.8) =>
  action('go_to', { pos, maxTicks, stopDistance });
const craft = (action, item, count = 1) => action('craft', { item: `minecraft:${item}`, count });
const closeMenu = action => action('stop', { closeScreen: true });
const dx = arena => Math.sign(arena.target[0] - arena.start[0]);

export const PRODUCTION_LESSON = { travelTicks: AGILITY.cruiseTicks, gatherRange: 2.5, warningDistance: 7, eatAt: 16, climbStyle: 'auto' };
export const LESSON_SPACE = {
  eat: { eatAt: { type: 'int', min: 6, max: 19 } },
  climb: { climbStyle: { type: 'enum', values: ['auto', 'dig', 'pillar'] } },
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
    await move(action, arena.target, 25, params.gatherRange);
    if (!memory.chopped) {
      memory.chopped = true;
      await chopStarterTrunk(action, [...arena.work].reverse(), [], new Set());
    }
    await move(action, arena.target, 24, 0.4);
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

async function shelter(action, arena, memory) {
  await hold(action, 'minecraft:oak_planks');
  const walls = [[0, 0, 1], [0, 0, -1], [1, 0, 0]];
  if (!memory.finishedWork) {
    await move(action, offset(arena.target, -1, 0, 0), 28, 0.5);
    for (const [x, , z] of walls) {
      for (const y of [0, 1, 2]) await action('place_block', { pos: offset(arena.target, x, y, z) });
    }
    const roof = await action('place_block', { pos: offset(arena.target, 0, 2, 0) });
    memory.finishedWork = roof?.blockAtPos === 'minecraft:oak_planks';
  }
  await move(action, arena.target, 20, 0.35);
}

async function combat(action, arena, player, params, memory) {
  if (!memory.tool && !['creeper', 'retreat', 'shield'].includes(arena.drill)) {
    await hold(action, arena.drill === 'skeleton' ? 'minecraft:bow' : 'minecraft:stone_sword');
    memory.tool = true;
  }
  if (['creeper', 'retreat'].includes(arena.drill)) {
    if (!await retreatFromNearbyMob(action, player, memory.visited, memory.rejected,
      params.warningDistance + arena.level, 16, 8)) {
      await move(action, offset(arena.start, -dx(arena) * 7, 0, 4), 24);
    }
    return;
  }
  const threat = player.threats?.[0];
  if (!threat) return sleep(150);
  if (arena.drill === 'shield') {
    await action('look', { atEntity: threat.id });
    await action('use_item', { ticks: 25 });
  } else if (arena.drill === 'skeleton') {
    await action('look', { atEntity: threat.id });
    await action('use_item', { ticks: 24 });
  } else if (threat.distance <= 3.1) {
    await action('attack_entity', { entityId: threat.id });
    await sleep(400);
  } else if (Array.isArray(threat.pos)) await move(action, threat.pos.map(Math.floor), 18, 2.1);
  else await move(action, arena.target, 18, 2.1);
}

async function act(action, arena, state, player, params, memory) {
  switch (arena.drill) {
    case 'tree': case 'tunnel': case 'vein': case 'strip-branch': case 'lava-dig':
      return harvest(action, arena, params, memory);
    case 'nearest-tree': return findNearestTree(action, player);
    case 'climb': case 'pet-terrain': return climb(action, arena, player, params);
    case 'swim': case 'row': case 'pet-water': return water(action, arena, state, player, params);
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
    case 'shelter': return shelter(action, arena, memory);
    case 'zombie': case 'skeleton': case 'creeper': case 'night-group': case 'shield': case 'retreat':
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
    while (!state.completed && !state.dead && state.ticks < arena.max_ticks) {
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
        state = await readState();
        break;
      }
      if (!player?.position) throw new Error('The lesson lost the live player pose');
      await act(action, arena, state, player, params, memory);
      state = await readState();
    }
    return { ...state, origin: arena.origin, score: lessonScore(state, arena.max_ticks) };
  } finally {
    await action('set_reflexes', { autoEat: true, autoDefend: false, chargeRanged: false, waterLanding: false }).catch(() => {});
  }
}
