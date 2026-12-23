const assert = require('node:assert/strict');
const test = require('node:test');

const ladder = 'minecraft:ladder';
const stone = 'minecraft:stone';

function quarry({ failedPlacement, hazard, dogs = [] } = {}) {
  const blocks = new Map();
  for (let x = -2; x <= 4; x++) for (let y = 54; y < 64; y++) for (let z = -2; z <= 2; z++) {
    blocks.set(String([x, y, z]), stone);
  }
  blocks.delete('1,63,0');
  if (hazard) blocks.set('2,62,1', hazard);
  const stairs = [[0, 64, 0]];
  const protectedGround = new Set(['0,63,0', '1,62,0']);
  let here = [1, 63, 0];
  let aim;
  const slots = [{ id: ladder, count: 3, slot: 0 }, { id: 'minecraft:stone_pickaxe', count: 1, slot: 1, maxDamage: 131 }];
  const cuts = [];
  const action = async (name, args) => {
    const [x, y, z] = here;
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, onGround: true,
        position: { x: x + 0.5, y, z: z + 0.5 }, crosshair: { pos: aim, block: blocks.get(String(aim)) } };
      case 'get_blocks': return { cells: [...blocks].map(([key, b]) => {
        const [x, y, z] = key.split(',').map(Number);
        return { x, y, z, b };
      }) };
      case 'get_entities': return { entities: dogs };
      case 'get_inventory': return { slots };
      case 'select_slot': return { mainHand: slots[args.slot] };
      case 'look': aim = args.at; return true;
      case 'break_block':
        assert.notEqual(String(args.pos), String([x, y - 1, z]));
        cuts.push(String(args.pos));
        return { broken: blocks.delete(String(args.pos)) };
      case 'go_to':
        assert.equal(blocks.get(String([args.pos[0], args.pos[1] - 1, args.pos[2]])), stone);
        here = args.pos;
        return { arrived: true };
      case 'place_block':
        if (args.pos[1] !== failedPlacement) {
          blocks.set(String(args.pos), ladder);
          slots[0].count--;
        }
        return {}; // Lost placement receipt. Read back the world.
      case 'move':
        assert.ok(args.forward);
        if (!args.jump) {
          assert.equal(args.yaw, -90);
          assert.equal(y, 64);
          here = [1, 61, 0];
          return;
        }
        assert.equal(args.yaw, 90);
        for (let h = y; h < 64; h++) assert.equal(blocks.get('1,' + h + ',0'), ladder);
        here = y < 63 ? [1, y + 1, 0] : stairs[0];
        return;
      default: assert.fail(name);
    }
  };
  return { action, stairs, blocks, cuts, dig: async () => (await import('./expedition-home.mjs'))
    .descendQuarry(action, await action('observe'),
    undefined, stairs, protectedGround, { ladders: slots[0].count }) };
}

test('alternate supported columns and climb the saved ladder back to the companion', async () => {
  const { leaveQuarry, reenterQuarry } = await import('./expedition-home.mjs');
  const { dig, action, stairs, cuts, blocks } = quarry();
  for (const y of [63, 62, 61]) assert.deepEqual(await dig(), [2, y, 0]);
  assert.deepEqual(cuts.slice(-4), ['1,62,0', '2,62,0', '1,61,0', '2,61,0']);
  let released = false;
  await leaveQuarry(action, structuredClone(stairs), { releaseQuarryCompanion: () => { released = true; } });
  assert.equal(released, true);
  assert.equal((await action('observe')).position.y, 64);
  const landing = [2, 61, 0];
  blocks.delete('1,62,0');
  assert.deepEqual(await reenterQuarry(action, stairs, landing), []);
  assert.equal((await action('observe')).position.y, 64);
  blocks.set('1,62,0', ladder);
  assert.deepEqual(await reenterQuarry(action, stairs, landing), stairs);
  assert.equal((await action('observe')).position.y, 61);
});

test('a missing rung stops the descent without recording a fictitious return step', async () => {
  const { dig, stairs, blocks } = quarry({ failedPlacement: 61 });
  await dig();
  await dig();
  assert.equal(await dig(), 'blocked');
  assert.deepEqual(stairs.at(-1), [1, 62, 0]);
  assert.ok(!blocks.has('1,61,0'));
  assert.equal(blocks.get('2,60,0'), stone);
});

test('a hazardous shaft wall leaves the supported floor intact', async () => {
  const { dig, blocks } = quarry({ hazard: 'minecraft:lava' });
  await dig();
  assert.equal(blocks.get('1,62,0'), stone);
  assert.equal(blocks.get('2,62,0'), stone);
  assert.ok(![...blocks.values()].includes(ladder));
});

test('camp crafts whole ladder batches while keeping shield, workbench, fuel and handles', async () => {
  const { prepareQuarryLadders } = await import('./expedition-home.mjs');
  const camp = { bed: [0, 64, 0], table: [1, 64, 0] };
  const planks = { id: 'minecraft:oak_planks', count: 25 };
  const sticks = { id: 'minecraft:stick', count: 0 };
  const rungs = { id: ladder, count: 0 };
  let open = false;
  const action = async name => {
    if (name === 'get_inventory') return { slots: [planks, sticks, rungs] };
    if (name === 'get_blocks') return { cells: [{ b: 'minecraft:crafting_table' }] };
    if (name === 'observe') return { health: 20, onGround: true, position: { x: 0, y: 64, z: 0 } };
    if (name === 'interact_block') {
      open = true;
      return { screenOpened: 'CraftingScreen' };
    }
    if (name === 'stop') { open = false; return; }
    assert.fail(name);
  };
  const craft = async (item, count) => {
    if (item === sticks.id) {
      planks.count -= count / 2;
      sticks.count += count;
    } else {
      assert.equal(item, ladder);
      assert.ok(open);
      sticks.count -= 7 * count / 3;
      rungs.count += count;
    }
  };
  await prepareQuarryLadders(action, craft, camp);
  await prepareQuarryLadders(action, craft, camp);
  assert.deepEqual([planks.count, sticks.count, rungs.count, open], [15, 6, 6, false]);
});

test('the iron loop returns up a saved shaft to finish the kit with carried ingots', async () => {
  const { earnIronKit, ironOreAlreadyEarned } = await import('./expedition-home.mjs');
  const { action, stairs, dig, blocks } = quarry();
  await dig();
  await dig();
  const landing = await dig();
  const stock = await action('get_inventory');
  stock.slots.push({ id: 'minecraft:iron_ingot', count: 3 }, { id: 'minecraft:stick', count: 2 },
    { id: 'minecraft:bucket', count: 1 }, { id: 'minecraft:shield', count: 1 });
  blocks.set('-1,64,0', 'minecraft:crafting_table');
  let released = false;
  const play = async (name, args) => {
    if (name === 'stop') return;
    if (name === 'interact_block') {
      assert.ok(released);
      assert.deepEqual(args.pos, [-1, 64, 0]);
      assert.equal((await action('observe')).position.y, 64);
      return { screenOpened: 'CraftingScreen' };
    }
    return action(name, args);
  };
  const craft = async (id, count) => {
    assert.equal(id, 'minecraft:iron_pickaxe');
    stock.slots.find(s => s.id === 'minecraft:iron_ingot').count -= 3;
    stock.slots.find(s => s.id === 'minecraft:stick').count -= 2;
    stock.slots.push({ id, count, maxDamage: 250 });
  };
  await earnIronKit(play, craft, { bed: [-2, 64, 0] }, {
    resumeQuarry: stairs, resumeQuarryLanding: landing,
    releaseQuarryCompanion: () => { released = true; },
    restockIronWood: () => assert.fail('The existing workbench is reachable'),
  });
  assert.ok(released);
  assert.ok(stock.slots.some(s => s.id === 'minecraft:iron_pickaxe' && s.count === 1));
  assert.ok(ironOreAlreadyEarned(stock));
});

test('a companion entering the ladder column keeps its floor', async () => {
  const dogs = [];
  const { dig, blocks } = quarry({ dogs });
  await dig();
  dogs.push({ pos: [1.5, 63, 0.5] });
  assert.equal(await dig(), 'blocked');
  assert.equal(blocks.get('1,62,0'), stone);
  assert.equal(blocks.get('2,62,0'), stone);
});

test('when the last ladder is installed a supported stair continues outside both shaft columns', async () => {
  const { dig, blocks } = quarry();
  for (let i = 0; i < 3; i++) await dig();
  const landing = await dig();
  assert.equal(landing[1], 60);
  assert.ok(landing[2] !== 0 || landing[0] > 2);
  assert.equal(blocks.get('1,60,0'), stone);
  assert.equal(blocks.get('2,60,0'), stone);
});
