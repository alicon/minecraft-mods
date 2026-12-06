const assert = require('node:assert/strict');
const test = require('node:test');

test('natural torch packing consumes only available ingredients and caps the reserve', async () => {
  const { packTorchReserve } = await import('./expedition-torches.mjs');
  let coal = 3;
  let sticks = 2;
  let torches = 60;
  const action = async (name, args) => {
    if (name === 'get_inventory') {
      return { slots: [
        { id: 'minecraft:coal', count: coal }, { id: 'minecraft:stick', count: sticks },
        { id: 'minecraft:torch', count: torches },
      ] };
    }
    assert.equal(name, 'craft');
    assert.deepEqual(args, { item: 'minecraft:torch', count: 4 });
    assert.ok(coal > 0 && sticks > 0);
    coal--;
    sticks--;
    torches += 4;
    return { success: true };
  };
  assert.equal(await packTorchReserve(action), 64);
  assert.equal(await packTorchReserve(action), 64);
  assert.equal(coal, 2);
  torches = 0;
  assert.equal(await packTorchReserve(action), 4);
  assert.equal(coal, 1);
});

test('a torch around a corner does not veto lighting at verified dark footing', async () => {
  const { lightPassage } = await import('./expedition-home.mjs');
  const torch = { id: 'minecraft:torch', count: 16 };
  const stance = { x: 0.5, y: 64, z: 0.5 };
  const spot = [0, 64, 1];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: stance, dimension: 'minecraft:overworld' };
      case 'get_inventory': return { slots: [torch] };
      case 'get_blocks':
        return args.size[0] === 9 ? { cells: [{ x: 1, y: 64, z: 0, b: 'minecraft:wall_torch' }] }
          : { cells: [{ x: 0, y: 64, z: 1, b: 'minecraft:torch' }] };
      default: assert.fail(`Unexpected ${name}`);
    }
  };
  let placed = 0;
  const placeTorch = async () => { placed++; return spot; };
  assert.equal(await lightPassage(action, { placeTorch }), undefined);
  assert.deepEqual(await lightPassage(action, { darkAtFeet: true, placeTorch }), spot);
  assert.equal(placed, 1);
});
