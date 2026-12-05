const assert = require('node:assert/strict');
const test = require('node:test');
const terrain = import('./expedition-terrain.mjs');
const block = (x, y, z, kind = 'stone') => ({ x, y, z, b: `minecraft:${kind}` });

test('cutting the top of a two-block face produces one rise the dog can follow', async () => {
  const { terrainStep } = await terrain;
  const wall = [block(0, 63, 0), block(1, 64, 0, 'dirt'), block(1, 65, 0, 'grass_block'), block(2, 65, 0)];
  const plan = terrainStep(wall, [0, 64, 0], [3, 66, 0]);
  assert.deepEqual(plan?.landing, [1, 65, 0]);
  assert.deepEqual(plan.cut, [[1, 65, 0]]);
});

test('rock requires a usable pick and an inaccessible face can get a supported side step', async () => {
  const { terrainStep, terrainSupplies } = await terrain;
  const wall = [block(0, 63, 0), block(1, 64, 0), block(1, 65, 0), block(0, 63, 1), block(1, 64, 1)];
  const tornPick = { id: 'minecraft:wooden_pickaxe', count: 1, maxDamage: 59, damage: 58 };
  assert.equal(terrainSupplies([tornPick]).pick, false);
  assert.deepEqual(terrainStep(wall, [0, 64, 0], [3, 66, 0], { pick: true })?.cut, [[1, 65, 0]]);
  const step = terrainStep(wall, [0, 64, 0], [3, 66, 0], { material: 'minecraft:cobblestone' });
  assert.deepEqual(step?.place, [0, 64, 1]);
  assert.deepEqual(step.landing, [0, 65, 1]);
});

test('carving downhill leaves solid floor and refuses to open water or dropped gravel', async () => {
  const { terrainStep } = await terrain;
  const stairs = [block(0, 69, 0), block(1, 68, 0), block(1, 69, 0, 'dirt'), block(2, 67, 0)];
  const goal = [5, 66, 0];
  const plan = terrainStep(stairs, [0, 70, 0], goal);
  assert.deepEqual(plan?.landing, [1, 69, 0]);
  assert.deepEqual(plan.cut, [[1, 69, 0]]);
  for (const hazard of [block(1, 69, 1, 'water'), block(1, 70, 0, 'gravel')]) {
    const safer = terrainStep([...stairs, hazard], [0, 70, 0], goal);
    assert.ok(!safer || (!safer.cut.some(cell => String(cell) === '1,69,0') && safer.landing[1] === 70));
  }
  assert.ok(!terrainStep(stairs, [0, 70, 0], goal, { dog: [1.5, 69.1, 0.7] })?.cut.length);
  assert.ok(!terrainStep(stairs, [0, 70, 0], goal, { protect: new Set(['1,69,0']) })?.cut.length);
});

test('real movement clears the trigger and a sustained native stuck report can recover', async () => {
  const { blockedTravel } = await terrain;
  const stuck = { arrived: false, reason: 'stuck 4 blocks away', ticks: 52, position: [2, 64, 0] };
  assert.ok(blockedTravel(stuck, [0, 64, 0], [5, 66, 0]));
  assert.equal(blockedTravel({ ...stuck, ticks: 15, reason: 'timed out' }, [0, 64, 0], [5, 66, 0]), false);
  assert.equal(blockedTravel({ ...stuck, reason: 'took damage' }, [2, 64, 0], [5, 66, 0]), false);
});

test('survival recovery equips the shovel, cuts the observed face and settles on the lower stair', async () => {
  const { recoverTerrainStep } = await import('./expedition-home.mjs');
  let cells = [block(0, 63, 0), block(1, 64, 0, 'dirt'), block(1, 65, 0, 'grass_block'), block(2, 65, 0)];
  const shovel = { id: 'minecraft:wooden_shovel', count: 1, slot: 3, maxDamage: 59, damage: 0 };
  let current = { x: 0.5, y: 64, z: 0.5 };
  let crosshair, mainHand;
  const events = [];
  const actions = [];
  const action = async (name, args = {}) => {
    actions.push(name);
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position: current, crosshair };
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'get_inventory') return { slots: [shovel], mainHand, selectedSlot: mainHand?.slot ?? 0 };
    if (name === 'look') {
      crosshair = { pos: args.at, block: 'minecraft:grass_block' };
      return {};
    }
    if (name === 'select_slot') {
      assert.equal(args.slot, shovel.slot);
      mainHand = shovel;
      return { mainHand };
    }
    if (name === 'break_block') {
      assert.deepEqual(args.pos, [1, 65, 0]);
      assert.equal(mainHand.id, shovel.id);
      cells = cells.filter(cell => cell.x !== 1 || cell.y !== 65);
      return { broken: true };
    }
    if (name === 'move') {
      assert.ok(args.forward && args.jump);
      current = { x: 1.5, y: 65, z: 0.5 };
      return {};
    }
    throw new Error(`Unexpected action ${name}`);
  };
  const player = await action('observe');
  assert.ok(await recoverTerrainStep(action, player, [3, 66, 0], { report: event => events.push(event) }));
  assert.deepEqual(events, ['attempt', 'landed']);
  assert.ok(actions.indexOf('select_slot') < actions.indexOf('break_block'));
});
