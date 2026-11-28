const assert = require('node:assert/strict');
const test = require('node:test');

const mat = 'mushroom_yorkie:camp_mat';
const stock = (...items) => ({ slots: items.map(([id, count]) => ({ id, count })) });

test('companion gear counts wool across colors and uses ink as a source of black dye', async () => {
  const { COMPANION_WEARABLES: [harness, vest], gearNeeds } = await import('./expedition-gear.mjs');
  const materials = stock(['minecraft:leather', 3], ['minecraft:string', 5],
    ['minecraft:white_wool', 1], ['minecraft:black_wool', 2], ['minecraft:red_wool', 1], ['minecraft:ink_sac', 1]);
  assert.deepEqual(gearNeeds(materials), {
    missing: [harness, vest, mat], leather: 0, string: 0, wool: 0, dye: true, ink: false,
  });
});

test('reattaching with an equipped harness and a packed vest only needs supplies for the mat', async () => {
  const { COMPANION_WEARABLES: [harness, vest], gearNeeds } = await import('./expedition-gear.mjs');
  const inventory = stock([vest, 1], ['minecraft:string', 2], ['minecraft:white_wool', 1], ['minecraft:white_carpet', 5]);
  assert.deepEqual(gearNeeds(inventory, [harness]), {
    missing: [mat], leather: 0, string: 0, wool: 1, dye: false, ink: false,
  });
});

test('camp recall chooses the departure from where the original dog actually sits', async t => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const layouts = [
    { name: 'dog moves before sitting', size: [6, 1], dogX: 0.7, seatedX: 1.9, walk: [[4, 64, 0]] },
    { name: 'recall stance requires a turn', size: [3, 3], dogX: 0.5, seatedX: 0.5,
      walk: [[2, 64, 0], [2, 64, 2]] },
  ];
  for (const layout of layouts) await t.test(layout.name, async () => {
    const [width, depth] = layout.size;
    const floor = Array.from({ length: width * depth }, (_, i) =>
      ({ x: Math.floor(i / depth), y: 63, z: i % depth, b: 'minecraft:grass_block' }));
    const dog = { id: 17, uuid: 'original', health: 12, pos: [layout.dogX, 64, 0.5] };
    let x = 0;
    let z = 0;
    let sitting = false;
    const events = [];
    const steps = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { onGround: true, health: 20, position: { x: x + 0.5, y: 64, z: z + 0.5 },
          crosshair: { id: dog.id } };
        case 'get_entities': return { entities: [{ ...dog, distance: Math.hypot(x + 0.5 - dog.pos[0], z) }] };
        case 'get_blocks': return { cells: floor };
        case 'get_inventory': return stock();
        case 'select_slot':
        case 'look': return {};
        case 'interact_entity':
          assert.equal(args.entityId, dog.id);
          sitting = !sitting;
          if (sitting) dog.pos[0] = layout.seatedX;
          events.push(sitting ? 'stay input' : 'recall input');
          return { success: true };
        case 'go_to':
          assert.ok(sitting);
          [x, , z] = args.pos;
          steps.push(args.pos);
          events.push('walk');
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await practiceCampRecall(action, dog.uuid, [0, 64, 0], async state => events.push(state)), true);
    assert.deepEqual(steps, layout.walk);
    assert.deepEqual(events, ['ready', 'stay input', 'seated', ...layout.walk.map(() => 'walk'),
      'waiting-at-distance', 'recall input', 'followed']);
  });
});
