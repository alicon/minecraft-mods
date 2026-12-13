const assert = require('node:assert/strict');
const test = require('node:test');

test('vWELjC swims up over a submerged step while advancing toward the doorway', async () => {
  const { swimPulse } = await import('./expedition-deep-dive.mjs');
  const player = { inWater: true, position: { x: -1.34503, y: 28.0384, z: -0.300000012 } };
  const moves = [];
  const action = (name, args) => { if (name === 'move') moves.push(args); };
  await swimPulse(action, [-2, 29, 0], player);
  await swimPulse(action, [-2, 28, 0], player);
  await swimPulse(action, [-2, 29, 0], player, true);
  assert.deepEqual(moves.map(({ forward, jump }) => [forward, jump]),
    [[true, true], [true, false], [true, false]]);
});

test('3BU0js recalls Mushroom from seven blocks away before finishing on dry planks', async () => {
  const { regroupOnPier } = await import('./expedition-deep-dive.mjs');
  const dry = { inWorld: true, onGround: true, inWater: false, health: 20 };
  const cod = { id: 'minecraft:cooked_cod', slot: 7, count: 16 };
  const gaps = [7, 5, 4];
  const selected = [];
  const action = (name, args) => {
    if (name === 'observe') return dry;
    if (name === 'get_inventory') return { slots: [cod] };
    if (name === 'select_slot') {
      selected.push(args.slot);
      return { mainHand: cod };
    }
    if (name === 'get_entities') return { entities: [
      { uuid: 'dog', health: 12, tameable: { ownedByPlayer: true }, distance: gaps.shift() },
    ] };
    assert.fail(name);
  };
  assert.equal(await regroupOnPier(action, dry, async () => {}), true);
  assert.deepEqual(selected, [7]);
  assert.deepEqual(gaps, []);
});
