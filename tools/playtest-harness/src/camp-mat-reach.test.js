const assert = require('node:assert/strict');
const test = require('node:test');

// uaZq2N (e91d3d02, defeat-ender-dragon): the mat went down at (17,60,0) with the player at (18.5,60,1.5) and the
// bridge answered out_of_range. A player steps up to it and taps again.
test('an out-of-range camp mat is approached and marked on the second tap', async () => {
  const { markExpeditionCamp } = await import('./expedition-gear.mjs');
  const calls = [];
  let taps = 0;
  const action = async name => {
    calls.push(name);
    if (name === 'get_inventory') {
      return { selectedSlot: 0, slots: [{ id: 'mushroom_yorkie:camp_mat', count: 1, slot: 5 }], mainHand: {} };
    }
    if (name === 'place_block') return { blockAtPos: 'mushroom_yorkie:camp_mat' };
    if (name === 'interact_block') {
      taps++;
      return taps === 1 ? { ok: false, success: false, status: 'out_of_range', reason: 'out_of_range' } : { success: true };
    }
    if (name === 'go_to') return { arrived: true };
    return { selectedSlot: 5, mainHand: { id: 'mushroom_yorkie:camp_mat', count: 1 } };
  };
  assert.deepEqual(await markExpeditionCamp(action, [17, 60, 0]), [17, 60, 0]);
  assert.equal(taps, 2);
  assert.ok(calls.lastIndexOf('go_to') > calls.indexOf('interact_block'));
});

test('the End camp mat is marked when the placed block catches up to the click', async () => {
  const { markExpeditionCamp } = await import('./expedition-gear.mjs');
  const pos = [61, 58, 8];
  const mat = 'mushroom_yorkie:camp_mat';
  const cobble = { id: 'minecraft:cobblestone', count: 61, slot: 6 };
  const stack = { id: mat, count: 1, slot: 12 };
  const calls = [];
  let placed = false;
  const action = async (name, args) => {
    calls.push(name);
    if (name === 'get_inventory') {
      return { selectedSlot: 6, slots: placed ? [] : [cobble, stack], mainHand: placed ? {} : cobble };
    }
    if (name === 'get_container') return { slots: [{ ...stack, section: 'player', invSlot: 12 }] };
    if (name === 'click_slot') {
      assert.deepEqual(args, { slot: 12, action: 'swap', hotbar: 6 });
      return { slot: cobble, carried: null };
    }
    if (name === 'select_slot') return { selectedSlot: 6, mainHand: stack };
    if (name === 'place_block') {
      assert.deepEqual(args, { pos });
      placed = true;
      return { success: true, placed: true, clicked: [61, 57, 8], face: 'up', blockAtPos: cobble.id };
    }
    if (name === 'get_blocks') {
      assert.deepEqual(args, { center: pos, size: [1, 1, 1], format: 'json' });
      return { cells: [{ x: 61, y: 58, z: 8, b: mat }] };
    }
    assert.equal(name, 'interact_block');
    assert.deepEqual(args, { pos, face: 'up' });
    return { success: true };
  };
  assert.deepEqual(await markExpeditionCamp(action, pos), pos);
  assert.equal(calls.filter(name => name === 'place_block').length, 1);
  assert.ok(calls.indexOf('get_blocks') < calls.indexOf('interact_block'));
});
