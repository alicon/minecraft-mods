const assert = require('node:assert/strict');
const test = require('node:test');

test('a quiet night stop crafts torches and verifies one on dry ground beside the player', async () => {
  const { lightOverworldShelter } = await import('./expedition-home.mjs');
  const torch = 'minecraft:torch';
  const spot = [2, 64, 0];
  const player = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: 0.5, y: 64, z: 0.5 } };
  const slots = [{ id: 'minecraft:coal', count: 1 }, { id: 'minecraft:stick', count: 7 }];
  let placed = false;
  let crafted = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots };
      case 'get_blocks': return { cells: [{ x: 2, y: 63, z: 0, b: 'minecraft:stone' },
        ...(placed ? [{ x: 2, y: 64, z: 0, b: torch }] : [])] };
      case 'select_slot': return { mainHand: { id: torch } };
      case 'place_block':
        assert.deepEqual(args.pos, spot);
        placed = true;
        return { placed: true, blockAtPos: torch };
      default: assert.fail(name);
    }
  };
  const craft = async (item, amount) => {
    assert.equal(item, torch);
    assert.equal(amount, 4);
    crafted++;
    slots.push({ id: item, count: amount, slot: 3 });
  };
  player.threats = [{ type: 'minecraft:skeleton', distance: 14 }];
  assert.equal(await lightOverworldShelter(action, craft), undefined);
  assert.equal(crafted, 0);
  player.threats = [];
  assert.deepEqual(await lightOverworldShelter(action, craft), spot);
  assert.equal(await lightOverworldShelter(action, craft), undefined);
  assert.equal(crafted, 1);
});
