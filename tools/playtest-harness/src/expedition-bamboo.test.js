const test = require('node:test');
const assert = require('node:assert/strict');

// ocnE34: dirt in hand, wooden sword in slot 6, bamboo at [109, 71, 67].
function bot(slots) {
  const calls = [];
  const action = async (name, args = {}) => {
    calls.push([name, args]);
    if (name === 'get_inventory') return { selectedSlot: 3, slots };
    if (name === 'select_slot') return { mainHand: slots.find(entry => entry.slot === args.slot) };
    throw new Error(`unexpected ${name}`);
  };
  return { action, calls };
}
const carried = [{ id: 'minecraft:dirt', count: 11, slot: 3 },
  { id: 'minecraft:wooden_sword', count: 1, slot: 6, damage: 3, maxDamage: 59 }];

test('bamboo is cut with a carried sword and the previous slot comes back', async () => {
  const { breakWithTemporaryTool } = await import('./expedition-home.mjs');
  const { action, calls } = bot(carried);
  const result = await breakWithTemporaryTool(action, 'minecraft:bamboo', async () => {
    calls.push(['break_block']);
    return { broken: true };
  });
  assert.deepEqual(result, { broken: true });
  assert.deepEqual(calls.filter(([name]) => name !== 'get_inventory').map(([name, args]) => [name, args?.slot]),
    [['select_slot', 6], ['break_block', undefined], ['select_slot', 3]]);
});

test('other blocks and a player without a sword keep the current hand', async () => {
  const { breakWithTemporaryTool } = await import('./expedition-home.mjs');
  for (const [block, slots] of [['minecraft:stone', carried], ['minecraft:bamboo', carried.slice(0, 1)]]) {
    const { action, calls } = bot(slots);
    await breakWithTemporaryTool(action, block, async () => ({ broken: true }));
    assert.equal(calls.some(([name]) => name === 'select_slot'), false);
  }
});

test('XHSSSy saves the pick on leaves and soil, then resumes mining', async () => {
  const { breakWithTemporaryTool } = await import('./expedition-home.mjs');
  for (const [block, damage, expected] of [['oak_leaves', 1, 2], ['grass_block', 15, 0]]) {
    const mainHand = { id: 'minecraft:wooden_pickaxe', slot: 6, damage, maxDamage: 59 };
    const slots = [0, 1, 5, 6, 7, 8, ...(damage === 15 ? [2, 3, 4] : [])]
      .map(slot => slot === 6 ? mainHand : { slot, id: 'minecraft:cobblestone' });
    const sequence = [];
    const action = async (name, args) => {
      if (name === 'get_inventory') return { mainHand, selectedSlot: 6, slots };
      assert.equal(name, 'select_slot');
      sequence.push(args.slot);
      return { selectedSlot: args.slot };
    };
    await breakWithTemporaryTool(action, 'minecraft:' + block, () => sequence.push('break'));
    assert.deepEqual(sequence, [expected, 'break', 6]);
  }
});
