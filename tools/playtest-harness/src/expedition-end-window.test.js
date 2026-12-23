const assert = require('node:assert/strict');
const test = require('node:test');

async function returnBesideOtherFace(state) {
  const { openCrystalCage } = await import('./expedition-end-cage.mjs');
  const player = { position: { x: 5.5, y: 60, z: 0.5 }, health: 20, onGround: true };
  const crystal = { pos: [0.5, 80, 0.5] };
  const cells = [];
  for (const i of [4, 5, 30]) {
    cells.push({ x: i, y: 59, z: i === 30 ? 0 : 1, b: 'minecraft:end_stone' }, { x: 0, y: 59, z: i, b: 'minecraft:end_stone' });
  }
  for (let y = 79; y <= 81; y++) {
    for (let offset = -1; offset <= 1; offset++) {
      cells.push({ x: 2, y, z: offset, b: 'minecraft:iron_bars' });
      if (state === 'intact' || offset !== 0) cells.push({ x: offset, y, z: 2, b: 'minecraft:iron_bars' });
    }
  }
  const surveys = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') {
      surveys.push('climb kit');
      return { slots: [] };
    }
    assert.equal(name, 'get_blocks');
    if (args.size[2] === 49) {
      surveys.push('earlier face');
      if (state === 'unloaded') return { cells: [], stats: { unloadedChunks: 1 } };
      if (state === 'blocked') return { cells: [...cells, ...[79, 80, 81].map(y =>
        ({ x: 0, y, z: 2, b: 'minecraft:obsidian' }))] };
    }
    if (args.size[0] === 49) surveys.push('nearest face');
    return { cells };
  };
  const route = await openCrystalCage(action, player, crystal, () => state === 'danger');
  return { surveys, route };
}

test('a retreat around the spike keeps a clear firing line through the earlier opening', async () => {
  const { route, surveys } = await returnBesideOtherFace('open');
  assert.deepEqual(surveys, ['earlier face']);
  assert.deepEqual(route.line, [0, 60, 30]);
  assert.ok(route.heights.length);
});

test('a missing bar alone never authorizes a shot or a climb on the other face', async () => {
  for (const state of ['blocked', 'unloaded']) {
    const { route, surveys } = await returnBesideOtherFace(state);
    assert.equal(route, null);
    assert.deepEqual(surveys, ['earlier face', 'nearest face', 'climb kit']);
  }
});

test('an intact cage needs only the closest survey and fresh danger interrupts the retry', async () => {
  assert.deepEqual((await returnBesideOtherFace('intact')).surveys, ['nearest face', 'climb kit']);
  assert.deepEqual(await returnBesideOtherFace('danger'), { surveys: ['earlier face'], route: null });
});

test('yAQ3AU: recheck landing water at the spike and recover a safe source spent on the walk', async () => {
  const { openCrystalCage } = await import('./expedition-end-cage.mjs');
  const crystal = { pos: [0.5, 80, 0.5] };
  const cells = [4, 5, 6, 7, 8, 9, 10, 30].map(x => ({ x, y: 59, z: x === 30 ? 0 : 1, b: 'minecraft:end_stone' }));
  for (let y = 79; y <= 81; y++) {
    for (let z = -1; z <= 1; z++) cells.push({ x: 2, y, z, b: 'minecraft:iron_bars' });
  }
  for (const state of ['spent', 'recover', 'threat', 'unconfirmed', 'ready']) {
    const position = x => ({ x: x + 0.5, y: 60, z: 1.5 });
    const player = { position: position(state === 'spent' ? 6 : 10), health: 20, inWorld: true, onGround: true };
    let owner = player;
    let selectedSlot = 2;
    let full = true;
    let scoops = 0;
    let walks = 0;
    const stock = () => ({ selectedSlot, slots: [
      { slot: 0, id: full ? 'minecraft:water_bucket' : 'minecraft:bucket', count: 1 },
      { slot: 1, id: 'minecraft:diamond_pickaxe', count: 1 },
      { slot: 2, id: 'minecraft:cobblestone', count: 64 },
    ] });
    const climb = new Error('first block');
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
      if (name === 'get_inventory') return stock();
      if (name === 'select_slot') {
        selectedSlot = args.slot;
        return { selectedSlot, mainHand: stock().slots[selectedSlot] };
      }
      if (name === 'observe') return owner;
      if (name === 'look') return {};
      if (name === 'go_to') {
        walks++;
        const splash = walks === 1 && state !== 'spent' && state !== 'ready';
        if (walks === 1 && state !== 'ready') full = false;
        owner = { ...player, position: position(splash ? 8 : args.pos[0]), inWater: splash,
          events: splash ? ['placed water beneath a dangerous fall'] : [],
          threats: state === 'threat' ? [{ distance: 4, lineOfSight: true }] : [] };
        return { arrived: true, position: Object.values(owner.position), player: { onGround: true } };
      }
      if (name === 'use_item') {
        assert.equal(selectedSlot, 0);
        assert.ok(!full && owner.inWater);
        scoops++;
        full = state !== 'unconfirmed';
        owner = { ...owner, inWater: false, events: [] };
        return { success: true };
      }
      if (name === 'place_block') {
        assert.ok(full, 'climb attempted with only empty buckets');
        throw climb;
      }
      assert.fail(name);
    };
    const attempt = openCrystalCage(action, player, crystal, () => false);
    if (state === 'recover' || state === 'ready') await assert.rejects(attempt, error => error === climb);
    else assert.equal(await attempt, null);
    assert.ok(walks > 0);
    assert.equal(scoops, Number(state === 'recover' || state === 'unconfirmed'));
  }
});
