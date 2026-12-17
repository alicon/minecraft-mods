import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { withControllerWheel } from './expedition-wheel.mjs';
import { safeIdleWork } from './expedition-idle-work.mjs';
import { scheduledIdleWait } from './expedition-idle-controller.mjs';

const INGOT = 'minecraft:iron_ingot';
const RAW_IRON = 'minecraft:raw_iron';
const COAL = 'minecraft:coal';
const CHARCOAL = 'minecraft:charcoal';
export const FURNACE_COOK_TICKS = 200;

export function planksForIron(ore) {
  return Math.ceil(ore * 2 / 3);
}

async function putInSlot(action, stack, slot, amount) {
  await action('click_slot', { slot: stack.slot, action: 'left' });
  for (let placed = 0; placed < amount; placed++) await action('click_slot', { slot, action: 'right' });
  await action('click_slot', { slot: stack.slot, action: 'left' });
}

/** Menus get a new ID on reopen. Validate the same block and our outstanding batch. */
async function scheduleFurnace(action, menu, pos, { input, output, amount, canContinue, activity }) {
  if (!pos || process.env.MUSHROOM_EXPEDITION_IDLE_WORK === '0') return menu;
  let pose = await action('observe');
  if (!safeIdleWork(pose && { ...pose, screen: undefined }) || canContinue && !await canContinue()) return menu;
  const anchor = [pose.position.x, pose.position.y, pose.position.z];
  const due = pose.gameTime + FURNACE_COOK_TICKS * amount;
  await action('stop', { closeScreen: true });
  // XMaody: keep the player within reach of a running furnace even when a scout asks to walk away.
  pose = await withControllerWheel('waiting for the furnace', () => scheduledIdleWait(action, { ...pose, screen: undefined }, {
    // PZQ5js: keep chores within three blocks of the furnace, wherever we opened it from.
    anchor: [pos[0] + 0.5, pos[1], pos[2] + 0.5],
    activity, due, canContinue, wallDeadline: performance.now() + amount * 16_000,
  }));
  if (!pose?.inWorld || pose.dead || pose.onFire || pose.inWater
      || pose.threats?.some(threat => threat.distance <= 6) || canContinue && !await canContinue()) return null;
  const distance = Math.hypot(pose.position.x - pos[0] - 0.5,
    pose.position.y + 1.62 - pos[1] - 0.5, pose.position.z - pos[2] - 0.5);
  if (distance > 4) {
    const step = await action('go_to', { pos: anchor.map(Math.floor), stopDistance: 0.6, maxTicks: 25 });
    if (!step?.arrived) return null;
  }
  const observed = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
  if (!observed?.cells?.some(block => block.b === 'minecraft:furnace') || observed.stats?.unloadedChunks) return null;
  await action('interact_block', { pos });
  const reopened = await action('get_container');
  return reopened?.type === 'minecraft:furnace' && reopened.slots.some(stack =>
    stack.section !== 'player' && (stack.id === input || stack.id === output)) ? reopened : null;
}

// XZoSL4: cook as many complete portions as the fuel on hand can finish.
export function campCookingFuel(slots, spareMeals = 2) {
  const fuels = [
    // f9WaGq: burn leaf litter before spending crafting supplies on the same batch.
    { accepts: id => id === 'minecraft:leaf_litter', ticks: 100 },
    { accepts: id => id.endsWith('_planks') && !/^minecraft:(crimson|warped)_planks$/.test(id), ticks: 300 },
    { accepts: id => id === 'minecraft:stick', ticks: 100 },
    { accepts: id => id === COAL || id === CHARCOAL, ticks: 1600 },
    // AJZ4K5: as a last resort, burn a wooden tool only after upgrading its kind.
    { accepts: id => {
      const kind = /^minecraft:wooden_(sword|pickaxe|axe|shovel|hoe)$/.exec(id)?.[1];
      return kind && slots.some(stack =>
        /^minecraft:(stone|iron|diamond|netherite)_/.test(stack.id) && stack.id.endsWith('_' + kind));
    }, ticks: FURNACE_COOK_TICKS },
  ];
  for (const meals of [2, 1]) {
    if (meals > spareMeals) continue;
    for (const { accepts, ticks } of fuels) {
      const items = Math.ceil(meals * FURNACE_COOK_TICKS / ticks);
      const stack = slots.find(item => item.count >= items && accepts(item.id));
      if (stack) return { stack, items, meals, capacity: Math.floor(items * ticks / FURNACE_COOK_TICKS) };
    }
  }
}

export function safeCampCooking(player) {
  return player?.inWorld && player.onGround && !player.dead && !player.inWater && !player.onFire
    && player.health >= 14 && !player.threats?.some(threat => threat.distance <= 10);
}

export async function openFurnace(action, pos, canContinue) {
  const clicked = await action('interact_block', { pos });
  if (clicked?.screenOpened === 'FurnaceScreen') return true;
  if (!clicked?.success || clicked.blockAtPos !== 'minecraft:furnace') return false;

  // 3SyJst: after a successful click, wait for the furnace menu to replace any stale screen.
  for (let poll = 0; poll < 16; poll++) {
    await setTimeout(250);
    if (!await canContinue()) return false;
    if ((await action('get_container'))?.type === 'minecraft:furnace') return true;
  }
  return false;
}

export async function cookExpeditionMutton(action, pos, daylightMeals = 2) {
  if (pos && !safeCampCooking(await action('observe'))) return;
  const menu = await action('get_container');
  assert.equal(menu?.type, 'minecraft:furnace');
  if (menu.slots.some(stack => stack.section !== 'player')) return;
  const meat = menu.slots.find(stack => stack.id === 'minecraft:mutton' && stack.count > 1);
  if (!meat) return;
  const fuel = campCookingFuel(menu.slots, meat.count - 1);
  if (!fuel || !(daylightMeals >= fuel.meals)) return;
  // Z3h2gu: use the remaining heat before dusk, saving a raw meal for Mushroom.
  const meals = Math.min(fuel.capacity, daylightMeals, meat.count - 1);
  await putInSlot(action, meat, 0, meals);
  await putInSlot(action, fuel.stack, 1, fuel.items);
  const batch = await scheduleFurnace(action, menu, pos, {
    input: meat.id, output: 'minecraft:cooked_mutton', amount: meals, activity: 'cooking',
  });
  if (!batch) return;
  // With idle work disabled the menu stays open for the full cook, about 16 polls per serving.
  for (let poll = 0; poll < Math.max(36, 18 * meals); poll++) {
    if (pos && !safeCampCooking(await action('observe'))) return;
    const current = await action('get_container');
    if (current?.containerId !== batch.containerId) return;
    if (current.slots.some(stack => stack.section === 'result' && stack.id === 'minecraft:cooked_mutton'
        && stack.count >= meals)) break;
    action.reportStationary?.('cooking');
    await setTimeout(650);
  }
  await action('transfer_items', { to: 'player', item: 'minecraft:cooked_mutton' });
  await action('transfer_items', { to: 'player', item: meat.id });
  await action('transfer_items', { to: 'player', item: fuel.stack.id });
}

export async function cookExpeditionFood(action, meat, count, pos) {
  const menu = await action('get_container');
  assert.equal(menu?.type, 'minecraft:furnace');
  const raw = menu.slots.find(stack => stack.section === 'player' && stack.id === meat);
  assert.ok(raw && raw.count >= count, 'The ration batch needs enough raw food in one slot');
  const fuel = menu.slots.find(stack => stack.section === 'player' && stack.id.endsWith('_planks')
    && stack.count >= Math.ceil(count / 1.5));
  assert.ok(fuel, 'The ration batch needs enough matching planks for fuel');
  const cooked = meat.replace('minecraft:', 'minecraft:cooked_');
  await putInSlot(action, raw, 0, count);
  await putInSlot(action, fuel, 1, Math.ceil(count / 1.5));
  const batch = await scheduleFurnace(action, menu, pos, { input: meat, output: cooked, amount: count, activity: 'cooking' });
  assert.ok(batch, 'Could not recover the ration furnace after waiting');
  for (let poll = 0; poll < count * 36; poll++) {
    const current = await action('get_container');
    assert.equal(current?.containerId, batch.containerId, 'The ration furnace closed while cooking');
    if (current.slots.some(item => item.section === 'result' && item.id === cooked && item.count >= count)) {
      assert.ok((await action('transfer_items', { to: 'player', item: cooked }))?.moved >= count);
      await action('transfer_items', { to: 'player', item: fuel.id });
      return;
    }
    action.reportStationary?.('cooking');
    await setTimeout(800);
  }
  throw new Error('The native furnace did not finish the ration batch');
}

export function charcoalFuel(slots) {
  const plank = slots.find(stack => stack.id.endsWith('_planks'));
  if (plank) return { stack: plank, items: 1 };
  // AjZ2cf: two sticks finish one charcoal batch. Keep one for the torch recipe.
  const sticks = slots.find(stack => stack.id === 'minecraft:stick' && stack.count >= 3);
  if (sticks) return { stack: sticks, items: 2 };
}

export async function makeExpeditionCharcoal(action, { canContinue, pos } = {}) {
  const furnace = await action('get_container');
  if (canContinue && (furnace?.type !== 'minecraft:furnace'
      || furnace.slots.some(slot => slot.section !== 'player'))) return false;
  assert.equal(furnace?.type, 'minecraft:furnace');
  assert.ok(furnace.slots.every(slot => slot.section === 'player'), 'Expected the expedition furnace to be empty');
  const log = furnace.slots.find(stack => stack.id.endsWith('_log'));
  const fuel = charcoalFuel(furnace.slots);
  assert.ok(log && fuel, 'Need a log and enough fuel to make charcoal');
  await putInSlot(action, log, 0, 1);
  await putInSlot(action, fuel.stack, 1, fuel.items);
  const batch = await scheduleFurnace(action, furnace, pos, {
    input: log.id, output: CHARCOAL, amount: 1, canContinue, activity: 'charcoal',
  });
  if (!batch && canContinue) return false;
  assert.ok(batch, 'Could not recover the charcoal furnace after waiting');
  for (let poll = 0; poll < 36; poll++) {
    const current = await action('get_container');
    if (canContinue && (current?.containerId !== batch.containerId || !await canContinue())) return false;
    assert.equal(current?.containerId, batch.containerId, 'Furnace closed before making charcoal');
    if (current.slots.some(stack => stack.section === 'result' && stack.id === CHARCOAL)) {
      const moved = await action('transfer_items', { to: 'player', item: CHARCOAL, count: 1 });
      assert.ok(moved?.moved >= 1, 'The player did not collect the earned charcoal');
      return true;
    }
    action.reportStationary?.('charcoal');
    await setTimeout(650);
  }
  if (canContinue) return false;
  throw new Error('The native furnace did not finish making charcoal');
}

export async function smeltExpeditionIron(action, needed, fuel = COAL, pos) {
  const furnace = await action('get_container');
  assert.equal(furnace?.type, 'minecraft:furnace', 'The native furnace menu must be open');
  assert.ok(furnace.slots.every(slot => slot.section === 'player'), 'Expected the expedition furnace to be empty');
  const initial = await action('get_inventory');
  const before = initial.slots.filter(stack => stack.id === INGOT).reduce((sum, stack) => sum + stack.count, 0);
  const burnsPlanks = fuel.endsWith('_planks');
  const plank = burnsPlanks
    ? furnace.slots.find(stack => stack.section === 'player' && stack.id === fuel && stack.count >= planksForIron(needed))
    : null;
  if (burnsPlanks) assert.ok(plank, 'The iron batch needs enough matching planks for fuel');
  const ore = await action('transfer_items', { to: 'container', item: RAW_IRON, count: needed });
  assert.ok(ore?.moved >= needed, 'Raw iron did not move into the native furnace');
  if (plank) {
    await putInSlot(action, plank, 1, planksForIron(needed));
  } else {
    const fuelCount = Math.ceil(needed / 8);
    const addedFuel = await action('transfer_items', { to: 'container', item: fuel, count: fuelCount });
    assert.ok(addedFuel?.moved >= fuelCount, 'Fuel did not move into the furnace slot');
  }

  const batch = await scheduleFurnace(action, furnace, pos, {
    input: RAW_IRON, output: INGOT, amount: needed, activity: 'smelting',
  });
  assert.ok(batch, 'Could not recover the iron furnace after waiting');
  // The bridge follows the actual game clock. Allow slower ticks without
  // skipping time or simulating a result in the controller.
  for (let poll = 0; poll < needed * 35; poll++) {
    const current = await action('get_container');
    assert.equal(current?.containerId, batch.containerId, 'The furnace closed before smelting completed');
    if (current.slots.some(stack => stack.section === 'result' && stack.id === INGOT && stack.count >= needed)) {
      await action('transfer_items', { to: 'player', item: INGOT, count: needed });
      const inventory = await action('get_inventory');
      const after = inventory.slots.filter(stack => stack.id === INGOT).reduce((sum, stack) => sum + stack.count, 0);
      assert.ok(after >= before + needed, 'The player did not take the smelted ingots');
      return;
    }
    action.reportStationary?.('smelting');
    await setTimeout(800);
  }
  throw new Error('The native furnace did not finish smelting the expedition iron');
}
