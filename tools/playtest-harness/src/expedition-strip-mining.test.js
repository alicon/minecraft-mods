const assert = require('node:assert/strict');
const test = require('node:test');

test('ZCCpr1: the strip miner steps into reach for Stay and returns to the entrance', async () => {
  const { runStripMining } = await import('./expedition-strip-mining.mjs');
  const camp = [-480, -44, 192];
  const closer = [-480, -44, 193];
  const original = { id: 218, uuid: 'original', health: 12, pos: [-481.32, -44, 195.78],
    sleeping: false, recentlyHurt: false };
  const cells = [
    ...[camp, closer].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:stone' })),
    { x: -480, y: -44, z: 194, b: 'minecraft:crafting_table' },
  ];
  let tile = camp;
  let sitting = false;
  let aimed = false;
  const walks = [];
  const readyToMine = new Error('The mine setup continued after Stay');
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities':
        return { entities: [{ ...original, sitting, distance: tile === camp ? 3.68 : 2.92 }] };
      case 'get_inventory':
        if (sitting && tile === camp) throw readyToMine;
        return { selectedSlot: 0, slots: [] };
      case 'look':
        assert.equal(args.entityId, original.id);
        aimed = tile === closer;
        return {};
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, threats: [],
          position: { x: tile[0] + 0.5, y: tile[1], z: tile === camp ? 192.58781789619135 : tile[2] + 0.5 },
          crosshair: aimed ? { id: original.id } : { type: 'miss' } };
      case 'get_blocks': return { cells };
      case 'go_to':
        walks.push(args.pos);
        tile = String(args.pos) === String(closer) ? closer : camp;
        return { arrived: true };
      case 'interact_entity':
        assert.equal(args.entityId, original.id);
        assert.equal(tile, closer);
        assert.ok(aimed);
        sitting = true;
        return { success: true };
      default: assert.fail(name);
    }
  };
  await assert.rejects(runStripMining(action, { camp, dog: original.uuid, targetY: -48, profile: 'iron-rung' },
    async () => {}, async () => {}), error => error === readyToMine);
  assert.deepEqual(walks, [closer, camp]);
  assert.equal(sitting, true);
});

test('U9LzKq: a retreat onto the pickup return tile counts once the miner stops there', async () => {
  const { walkFlat } = await import('./expedition-mine-route.mjs');
  const tile = [-6, -48, -46];
  const position = { x: -5.36, y: -48, z: -45.48 };
  for (const unsafe of [undefined, { inWater: true }, { onFire: true }, { health: 4 }, { onGround: false },
    { position: { ...position, x: -4.44 } }]) {
    const walks = [];
    let observations = 0;
    const action = async (name, args) => {
      if (name === 'observe') {
        observations++;
        return { inWorld: true, onGround: true, health: 20, position, ...unsafe };
      }
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      return { arrived: false, reason: 'backed away from a creeper' };
    };
    assert.equal(await walkFlat(action, tile), !unsafe);
    assert.deepEqual(walks, [tile]);
    if (!unsafe) assert.ok(observations >= 2, 'Confirm the player is no longer sliding');
  }
});

test('8cykZW: resume from a later dry step when a retreat carries the miner toward home', async () => {
  const { backtrackMine } = await import('./expedition-strip-mining.mjs');
  const branch = [-47, -46, -45].map(z => [-6, -48, z]);
  const junction = [-6, -48, -48];
  const home = [-6, -48, -49];
  for (const unsafe of [undefined, { inWater: true }, { onFire: true }, { health: 4 },
    { onGround: false }, { position: { x: -4.5, y: -48, z: -47.31 } }]) {
    const walks = [];
    let pos = branch.at(-1);
    const action = async (name, args) => {
      if (name === 'observe') {
        const [x, y, z] = pos;
        return { inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y, z: z + 0.69 },
          ...(pos === junction && unsafe) };
      }
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      if (String(args.pos) === String(branch[0])) {
        pos = junction;
        return { arrived: false, reason: 'backed away from a creeper' };
      }
      pos = args.pos;
      return { arrived: true };
    };
    const trip = backtrackMine(action, [junction, ...branch], home);
    if (unsafe) await assert.rejects(trip, /Could not backtrack/);
    else await trip;
    assert.deepEqual(walks, unsafe ? [branch[1], branch[0]] : [branch[1], branch[0], home]);
  }
});

test('fxzuG7: light the turn even when water cuts the branch short', async () => {
  const { runStripMining } = await import('./expedition-strip-mining.mjs');
  const camp = [0, -48, 0];
  const cells = [-2, -1, 0, 1, 2, 3].map(x => ({ x, y: -49, z: 0, b: 'minecraft:stone' }));
  cells.push({ x: 3, y: -49, z: -1, b: 'minecraft:stone' }, { x: 3, y: -48, z: -2, b: 'minecraft:water' });
  const stack = { slot: 0, id: 'minecraft:torch', count: 16 };
  let here = camp;
  const litFrom = [];
  const action = async (name, args) => {
    const [x, y, z] = here;
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
        dimension: 'minecraft:overworld', position: { x: x + 0.5, y, z: z + 0.5 } };
      case 'get_entities': return { entities: [{ uuid: 'original', sitting: true, health: 12 }] };
      case 'get_inventory':
      case 'select_slot': return { selectedSlot: 0, mainHand: stack, slots: [stack,
        { id: 'minecraft:cobblestone', count: 5 }, { id: 'minecraft:raw_iron', count: 3 }] };
      case 'get_blocks': return { cells };
      case 'place_block': {
        const [tx, ty, tz] = args.pos;
        litFrom.push(here);
        cells.push({ x: tx, y: ty, z: tz, b: 'minecraft:torch' });
        return { placed: true, blockAtPos: 'minecraft:torch' };
      }
      case 'go_to': here = args.pos; return { arrived: true };
      default: assert.fail(name);
    }
  };
  await runStripMining(action, { camp, dog: 'original', targetY: -48, profile: 'iron-rung' },
    async () => {}, async () => {});
  assert.deepEqual(litFrom, [camp, [3, -48, 0]]);
  assert.deepEqual(here, camp);
});

test('MfU089: call Mushroom into camp before asking him to stay', () =>
  checkRecall([0, -44, 0], { x: 0.3449164926142532, y: -44, z: 0.5700038488449946 },
    { pos: [-2.63, -44, 3.56], distance: 4.22 }, [{ pos: [-1.5, -44, 2.5], distance: 2.67 }]));

test('GpRGXe: keep showing food at the entrance when a distant mob is behind rock', () =>
  checkRecall([-16, -44, -48], { x: -15.5, y: -44, z: -47.5 },
    { pos: [-18.64, -43.8, -44.43], distance: 4.4 }, [{ pos: [-17.5, -44, -46.5], distance: 2.24 }],
    [{ type: 'minecraft:skeleton', distance: 11.9, lineOfSight: false }]));

test('V1tXpm: stay behind cover and draw Mushroom into reach before asking him to sit', async () => {
  const camp = [-32, -44, 0];
  const position = { x: -31.426, y: -44, z: 0.564 };
  const start = { pos: [-34.1, -44, 3.21], distance: 3.76 };
  const hidden = { type: 'minecraft:creeper', distance: 6.4, lineOfSight: false };
  await checkRecall(camp, position, start, [start, { pos: [-33.1, -44, 1.4], distance: 1.87 }], [hidden]);
  for (const danger of [{ ...hidden, distance: 4 }, { ...hidden, lineOfSight: true }]) {
    await checkRecall(camp, position, start, [start], [danger], { blocked: true });
  }
});

test('D5499F: keep showing food through a brief crossing of the camp boundary', () => {
  const outside = { pos: [0.56, 70, -18.98], distance: 4.01 };
  return checkRecall([0, 72, -16], { x: 0.5, y: 72, z: -15.5 }, outside, [
    { pos: [0.56, 70.07, -18.98], distance: 3.98 }, outside, { pos: [0.5, 72, -17.5], distance: 2 },
  ]);
});

async function checkRecall(camp, position, start, samples, threats = [], { blocked = false } = {}) {
  const { runStripMining } = await import('./expedition-strip-mining.mjs');
  const original = { id: 190, uuid: 'original', health: 12, ...start,
    sleeping: false, recentlyHurt: false, sitting: false };
  const food = { id: 'minecraft:cooked_beef', slot: 1, count: 36 };
  const readyToMine = new Error('The mine setup continued after Stay');
  let dog = original;
  let selectedSlot = 0;
  let aimed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities':
        if (selectedSlot === food.slot) dog = { ...dog, ...samples.shift() };
        return { entities: [dog] };
      case 'get_inventory':
        if (dog.sitting) throw readyToMine;
        return { selectedSlot, slots: [food], mainHand: selectedSlot === food.slot ? food : undefined };
      case 'select_slot':
        selectedSlot = args.slot;
        return { selectedSlot, mainHand: selectedSlot === food.slot ? food : undefined };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position, threats,
          crosshair: aimed ? { id: dog.id } : { type: 'miss' } };
      case 'get_blocks': return { cells: [] };
      case 'look':
        assert.equal(args.entityId, dog.id);
        aimed = dog.distance < 3;
        return {};
      case 'interact_entity':
        assert.equal(args.entityId, original.id);
        assert.ok(aimed);
        assert.equal(selectedSlot, 0);
        dog = { ...dog, sitting: true };
        return { success: true };
      default: assert.fail(name);
    }
  };
  await assert.rejects(runStripMining(action, { camp, dog: original.uuid, targetY: -48, profile: 'iron-rung' },
    async () => {}, async () => {}), blocked ? /Mushroom did not stay/ : error => error === readyToMine);
  assert.equal(dog.sitting, !blocked);
}
