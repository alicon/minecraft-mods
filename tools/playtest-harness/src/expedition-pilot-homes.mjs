import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { finishExpeditionHome } from './expedition-home-design.mjs';
import { breakVisible, settleOnDryStep } from './expedition-home.mjs';
import { enterShelter, leaveShelter } from './expedition-shelter.mjs';

const count = (inventory, item) => inventory.slots.reduce((n, slot) => n + (slot.id === item ? slot.count : 0), 0);
const offset = ([x, y, z], dx, dy, dz) => [x + dx, y + dy, z + dz];
const id = item => 'minecraft:' + item;

async function harvest(action, pos, kind) {
  const before = count(await action('get_inventory'), kind);
  assert.ok((await breakVisible(action, pos))?.broken, 'Break the reachable source for ' + kind);
  for (let attempts = 0; attempts < 6; attempts++) {
    if (count(await action('get_inventory'), kind) > before) return;
    const survey = await action('get_entities', { type: 'item', radius: 7 });
    const item = survey?.entities?.find(entity => entity.item?.id === kind);
    if (item) await action('go_to', { entityId: item.id, stopDistance: 0.3, maxTicks: 35 });
    await setTimeout(250);
  }
  assert.fail('The native player did not collect ' + kind);
}

async function smeltGlass(action, furnace) {
  assert.equal((await action('interact_block', { pos: furnace }))?.screenOpened, 'FurnaceScreen');
  const menu = await action('get_container');
  assert.equal(menu?.type, 'minecraft:furnace');
  const put = async (name, target) => {
    const current = await action('get_container');
    const stack = current.slots.find(slot => slot.section === 'player' && slot.id === id(name));
    assert.ok(stack, 'Carry the earned ' + name);
    await action('click_slot', { slot: stack.slot, action: 'left' });
    await action('click_slot', { slot: target, action: 'right' });
    await action('click_slot', { slot: stack.slot, action: 'left' });
  };
  try {
    await put('sand', 0);
    await put('coal', 1);
    for (let attempt = 0; attempt < 26; attempt++) {
      const next = await action('get_container');
      assert.equal(next?.containerId, menu.containerId);
      if (next.slots.some(slot => slot.section === 'result' && slot.id === id('glass'))) {
        assert.equal((await action('transfer_items', { to: 'player', item: id('glass') }))?.moved, 1);
        return;
      }
      await setTimeout(550);
    }
    assert.fail('The native furnace did not finish the earned sand');
  } finally {
    await action('stop', { closeScreen: true });
  }
}

async function craft(action, item, amount) {
  const result = await action('craft', { item: id(item), count: amount });
  assert.ok(result?.success && result.crafted >= amount, 'Craft ' + item + ' using earned materials');
}

async function screenshot(report, name) {
  const path = join(report, 'campaign-progress-view');
  await writeFile(path, name);
  for (let attempts = 0; attempts < 25; attempts++) {
    const screenshot = await readFile(join(report, 'progress-screenshots', name + '.png')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (screenshot?.subarray(-8).equals(Buffer.from('49454e44ae426082', 'hex'))) return;
    await setTimeout(200);
  }
  assert.fail('Minecraft did not capture ' + name);
}

/** Replay the model-designed finishing work using only native Survival actions. */
export async function replayPilotHomes(action, report, stage, narrate) {
  const results = [];
  const sites = [
    ['oak', 'cobblestone', 'an open rear garden over grass'],
    ['spruce', 'terracotta', 'an open front outlook over sand and a rear windbreak'],
  ];
  for (const [wood, wall, outlook] of sites) {
    if (process.env.MUSHROOM_PILOT_HOME_SITE && process.env.MUSHROOM_PILOT_HOME_SITE !== wood) continue;
    const door = await stage(wood + '-house');
    const site = { door, inside: offset(door, 0, 0, 1), entrance: offset(door, 0, 0, -1) };
    const stand = offset(door, 0, 0, 2);
    const supplyStance = offset(door, 1, 0, -2);
    await action('go_to', { pos: supplyStance, stopDistance: 0.3, maxTicks: 35 });
    assert.ok(await settleOnDryStep(action, supplyStance), 'Reach the native supply ledge');
    for (const [block, item] of [
      [[1, 0, -3], wood + '_log'], [[2, 0, -2], 'dirt'], [[2, 0, -3], 'sand'],
      [[3, 0, -2], wall], [[3, 0, -3], 'coal'], [[3, 0, -1], 'coal'],
    ]) {
      // The native player can move while collecting each drop.
      await action('go_to', { pos: supplyStance, stopDistance: 0.3, maxTicks: 35 });
      await harvest(action, offset(door, ...block), id(item));
    }
    await craft(action, wood + '_planks', 4);
    await craft(action, 'torch', 4);
    const furnace = offset(door, -2, 0, -1);
    await action('go_to', { pos: offset(door, -1, 0, -2), stopDistance: 0.3, maxTicks: 45 });
    await smeltGlass(action, furnace);
    assert.ok(await enterShelter(action, site), 'Enter the still-usable door');
    await action('go_to', { pos: stand, stopDistance: 0.3, maxTicks: 30 });
    assert.ok(await settleOnDryStep(action, stand), 'Find a supported working stance');
    const design = await finishExpeditionHome(action, site,
      `This ${wood} shelter has ${outlook}. Use the earned ${wood} on both unfinished dirt floor patches, install one interior torch, and cut one glazed view on the open side. Do all four placements in this stage. Preserve the existing bed, workbench and door.`);
    await writeFile(join(report, 'home-design-' + wood + '.json'), JSON.stringify({ site, ...design }, null, 2) + '\n');
    assert.ok(design.finished && design.intact, 'The native home must have a walkable floor, light, glazing and intact furnishings');
    assert.equal(design.placed.filter(block => block.category === 'floor').length, 2);
    assert.ok(design.features.floor.every(block => block.block === id(wood + '_planks')));
    assert.ok(design.protectedFixtures.some(block => block.block.endsWith('_bed')));
    assert.ok(design.protectedFixtures.some(block => block.block === id('crafting_table')));
    const window = design.features.windows[0];
    assert.equal(Math.sign(window[2] - stand[2]), wood === 'oak' ? 1 : -1);
    await narrate('Design', design.plan.name + '. Verified the floor, torch and glazed view.');
    await action('look', { at: window });
    await screenshot(report, '86-' + wood + '-home');
    assert.ok(await leaveShelter(action, site) && await settleOnDryStep(action, site.entrance), 'Walk through the intact exit');
    results.push({ wood, wall, site, window, floor: design.features.floor, light: design.features.lights });
  }
  assert.ok(results.length, 'Pick a known pilot site');
  await writeFile(join(report, 'home-design-native.json'), JSON.stringify(results, null, 2) + '\n');
}
