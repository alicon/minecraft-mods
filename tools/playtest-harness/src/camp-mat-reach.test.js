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
