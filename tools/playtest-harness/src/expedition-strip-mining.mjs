import { openWorkbench } from './expedition-crafting.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import {
  breakVisible, climbQuarry, descendQuarry, leaveQuarry, lightPassage,
  mineVisible, settleOnDryStep,
} from './expedition-home.mjs';
import { askCompanionToStay, retryCompanionStay } from './expedition-gear.mjs';
import { caveSurvey } from './expedition-cave-route.mjs';
import { hasDrySupport } from './expedition-navigation.mjs';

import {
  feet, GRAVITY_BLOCK, offset, OPEN_PASSAGE, ORE_BLOCKS, ORE_DROPS, sameTile,
  stockAmount, UNSAFE_PASSAGE, walkFlat,
} from './expedition-mine-route.mjs';

const DOG = 'mushroom_yorkie:mushroom_yorkie';
const ROCK = /^minecraft:(?:deepslate|stone|granite|andesite|diorite|tuff|dirt|gravel|sand|red_sand)$/;

async function hollowStep(action, from, next, protectedGround, events) {
  const floor = offset(next, 0, -1, 0);
  const head = offset(next, 0, 1, 0);
  const roof = offset(next, 0, 2, 0);
  if (!await settleOnDryStep(action, from, setTimeout, true) && !await walkFlat(action, from)) return false;
  const before = await action('observe');
  if (!before?.onGround || before.inWater || before.onFire || before.health < 12 || !sameTile(feet(before), from)) return false;
  const area = await action('get_blocks', { center: next, size: [5, 7, 5], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks) return false;
  const blocks = new Map(area.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = pos => blocks.get(String(pos));
  const exposed = [floor, next, head, roof, ...[next, head].flatMap(pos =>
    [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => offset(pos, dx, 0, dz)))];
  if (exposed.some(pos => UNSAFE_PASSAGE.test(at(pos) ?? ''))) {
    await events('Decision', 'Fluid behind this face. Leave the wall intact and turn back along the dry tunnel.');
    return false;
  }
  if (!hasDrySupport(at(floor)) || GRAVITY_BLOCK.test(at(floor)) || GRAVITY_BLOCK.test(at(roof))) {
    await events('Decision', 'Unstable support or gravel overhead. Keep this face closed.');
    return false;
  }
  for (const tile of [head, next]) {
    const block = at(tile);
    if (!block || OPEN_PASSAGE.test(block)) continue;
    if (protectedGround.has(String(tile)) || (!ROCK.test(block) && !ORE_BLOCKS.has(block))) return false;
    if (GRAVITY_BLOCK.test(block)) await events('Decision', 'Clear the gravel face with a shovel from the supported side.');
    if (!(await breakVisible(action, tile))?.broken) return false;
    if (GRAVITY_BLOCK.test(block)) {
      await setTimeout(300);
      const face = await action('get_blocks', { center: tile, size: [1, 1, 1], format: 'json' });
      if (face?.cells?.some(cell => !OPEN_PASSAGE.test(cell.b))) return false;
    }
  }
  if (!await walkFlat(action, next)) return false;
  protectedGround.add(String(floor));
  return true;
}

export async function backtrackMine(action, path, home) {
  const route = [...path.slice(0, -1).reverse(), home];
  for (let step = 0; step < route.length; step++) {
    const pos = route[step];
    if (sameTile(feet(await action('observe')), pos) || await walkFlat(action, pos)) continue;
    // 8cykZW: a retreat can carry us past the next step and back to the junction.
    const player = await action('observe');
    const landing = player?.inWorld && player.onGround && !player.dead && !player.onFire && !player.inWater
      && player.health >= 12 && feet(player);
    const reached = landing && route.findIndex((tile, index) => index >= step && sameTile(tile, landing));
    assert.ok(landing && reached >= step && await settleOnDryStep(action, landing, setTimeout, true, 12, feet,
      { allowNudge: false }), `Could not backtrack through the mine at ${pos}`);
    step = reached;
  }
}

export async function runStripMining(action, fixture, announce, capture) {
  const { camp, dog, targetY, profile, workbench, obsidian } = fixture;
  const stairs = [];
  const main = [];
  const protectedGround = new Set([String(offset(camp, 0, -1, 0))]);
  const mined = new Set();
  let lastLit;
  let lastGoal;
  let diamondsSpent = 0;
  async function goal(pos, label = 'Strip mining') {
    const stock = await action('get_inventory');
    const yieldSummary = profile === 'iron-rung' ? `${stockAmount(stock, 'raw_iron')} raw iron`
      : `${stockAmount(stock, 'diamond') + diamondsSpent} diamonds, ${stockAmount(stock, 'redstone')} redstone`;
    const line = `${label} Y=${pos[1]}, ${yieldSummary}`;
    if (line === lastGoal) return;
    lastGoal = line;
    await announce('Objective', line);
  }
  async function light(pos, force = false) {
    if (!force && lastLit && Math.hypot(...pos.map((n, axis) => n - lastLit[axis])) < 8) return;
    const placed = await lightPassage(action, { reserve: 8 });
    if (placed) {
      lastLit = placed;
      await announce('Action', `Lit the mining route at Y=${placed[1]}.`);
    }
  }
  async function ores(pos, limit = 8) {
    for (let attempt = 0; attempt < limit; attempt++) {
      if (!await mineVisible(action, camp, mined, ORE_BLOCKS, ORE_DROPS, protectedGround, { guardExposures: true })) break;
      if (!await settleOnDryStep(action, pos, setTimeout, true) && !await walkFlat(action, pos)) {
        throw new Error(`Could not rejoin the mining route at ${pos}`);
      }
      await goal(pos);
    }
  }

  await goal(camp, 'Preparing strip mine');
  const entities = await action('get_entities', { type: DOG, radius: 8 });
  const seen = entities?.entities.find(entity => entity.uuid === dog);
  if (!seen?.sitting && !await askCompanionToStay(action, dog, { seen })) {
    const volume = await action('get_blocks', { center: camp, size: [5, 7, 5], format: 'json' });
    assert.ok(volume?.cells && !volume.stats?.unloadedChunks && await retryCompanionStay(action, camp, caveSurvey(volume.cells), dog),
      'Mushroom did not stay at the mine entrance');
  }
  const kit = await action('get_inventory');
  assert.ok(stockAmount(kit, 'water_bucket') || stockAmount(kit, 'cobblestone'), 'Carry water or solid blocks before opening the mine');
  await light(camp, true);
  if (!sameTile(feet(await action('observe')), camp)) {
    assert.ok(await walkFlat(action, camp), 'Could not return to the start of the staircase after making torches');
  }
  let cursor = camp;
  let dugToTarget = false;
  try {
    const toward = offset(camp, camp[1] - targetY + 10, targetY - camp[1], 0);
    while (cursor[1] > targetY && stairs.length < 16) {
      const next = await descendQuarry(action, await action('observe'), undefined, stairs, protectedGround, { toward });
      if (!Array.isArray(next)) break;
      cursor = next;
      await goal(cursor);
      await light(cursor);
    }
    dugToTarget = cursor[1] === targetY;
    if (!dugToTarget) {
      await announce('Decision', 'No supported next stair. Return by the steps we already checked.');
    } else {
      const bottom = cursor;
      for (let step = 1; step <= 9; step++) {
        const next = offset(cursor, 1, 0, 0);
        if (!await hollowStep(action, cursor, next, protectedGround, announce)) break;
        cursor = next;
        main.push(cursor);
        await goal(cursor);
        // A branch can end early at water. Light the turn while the way back is clear.
        const junction = step % 3 === 0;
        await light(cursor, junction);
        await ores(cursor, 3);
        if (!junction) continue;
        const branch = [];
        const side = step % 2 === 0 ? 1 : -1;
        try {
          for (let length = 1; length <= 3; length++) {
            const spur = offset(cursor, 0, 0, side * length);
            if (!await hollowStep(action, branch.at(-1) ?? cursor, spur, protectedGround, announce)) break;
            branch.push(spur);
            await light(spur, length === 3);
            await ores(spur);
          }
          if (branch.length) await capture('strip-mining-branch');
        } finally {
          if (branch.length) await backtrackMine(action, branch, cursor);
        }
      }
      if (main.length) {
        await backtrackMine(action, main, bottom);
        main.length = 0;
      }
    }
  } finally {
    if (main.length) await backtrackMine(action, main, offset(main[0], -1, 0, 0));
    if (stairs.length) await leaveQuarry(action, stairs);
  }
  assert.ok(await climbQuarry(action, camp), 'Could not regroup at the entrance camp');
  const returned = await action('get_entities', { type: DOG, radius: 8 });
  assert.ok(returned?.entities.some(entity => entity.uuid === dog && entity.health > 0 && entity.sitting),
    'The original Mushroom was not waiting safely at camp');
  assert.ok(dugToTarget, `The staircase did not reach Y=${targetY}`);
  await goal(camp, 'Back at mining camp');

  const loot = await action('get_inventory');
  if (profile === 'iron-rung') {
    assert.ok(stockAmount(loot, 'raw_iron') >= 3, 'Bring back at least three raw iron');
    return;
  }
  const starterPick = stockAmount(kit, 'diamond_pickaxe') > 0;
  assert.ok(stockAmount(loot, 'diamond') >= (starterPick ? 2 : 3) && stockAmount(loot, 'redstone') > 0,
    'Bring back diamonds and redstone from the branches');
  if (!starterPick) {
    await announce('Objective', 'Use the mined diamonds to make a pickaxe for obsidian');
    assert.ok(await openWorkbench(action, workbench), 'Could not reach the camp workbench');
    try {
      assert.ok((await action('craft', { item: 'minecraft:diamond_pickaxe', count: 1 }))?.success,
        'Could not craft a diamond pickaxe from the mined diamonds');
      diamondsSpent = 3;
    } finally {
      await action('stop', { closeScreen: true });
    }
  } else {
    await announce('Objective', 'Use the starter diamond pickaxe to collect obsidian');
  }
  assert.ok((await breakVisible(action, obsidian))?.broken, 'Could not mine the camp obsidian with the new diamond pick');
  assert.ok(await walkFlat(action, obsidian) && await walkFlat(action, camp), 'Could not collect the obsidian and return to camp');
  await goal(camp, 'Finished strip mine');
}
