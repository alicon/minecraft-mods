const assert = require('node:assert/strict');
const test = require('node:test');

function platform() {
  return Array.from({ length: 25 }, (_, i) =>
    ({ x: 98 + i % 5, y: 48, z: -2 + Math.floor(i / 5), b: 'minecraft:obsidian' }));
}

test('End camp leaves clearance for a dog standing across block boundaries', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = platform();
  cells.push({ x: 102, y: 49, z: 1, b: 'minecraft:cave_air' });
  const camp = planEndCamp(cells, [101.1, 49, 1.1], [100, 49, 0]);
  assert.ok(camp);
  assert.ok([[102, 49, 1], [101, 49, 2]].some(pos => String(pos) === String(camp.mat)));
  assert.ok(camp.placements.some(pos => String(pos) === '101,51,1'));
  assert.ok(camp.placements.some(pos => String(pos) === String([camp.mat[0], 51, camp.mat[2]])));
  assert.ok(!camp.placements.some(pos => pos[1] < 51 && pos[0] <= 101 && pos[2] <= 1));
});

test('End camp rejects a mat over the void and construction on an isolated foothold', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = [{ x: 101, y: 48, z: 1, b: 'minecraft:obsidian' }];
  assert.equal(planEndCamp(cells, [101.5, 49, 1.5], [101, 49, 1]), null);
});

async function buildCamp(startsSeated) {
  const { shelterAtEndArrival } = await import('./expedition-end-camp.mjs');
  const cells = platform();
  const dog = { uuid: 'original', id: 12, health: 12, sitting: startsSeated, pos: [100.5, 49, 0.5], distance: 2 };
  for (let x = 99; x <= 102; x++) {
    for (let z = -1; z <= 2; z++) cells.push({ x, y: 51, z, b: 'minecraft:obsidian' });
  }
  const slots = [{ id: 'minecraft:cobblestone', slot: 0, count: 64 },
    { id: 'mushroom_yorkie:camp_mat', slot: 1, count: 1 }];
  let selected;
  let position = { x: 99.5, y: 49, z: 0.5 };
  let readsSinceUse = 0;
  let uses = 0;
  const placements = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:the_end', health: 20, position,
        crosshair: { id: dog.id } };
      case 'get_entities':
        if (uses && ++readsSinceUse === 2) {
          dog.sitting = true;
          dog.pos = [101.1, 49, 0.5];
        }
        return { entities: [{ ...dog }] };
      case 'look': return {};
      case 'interact_entity': uses++; return { success: true };
      case 'get_blocks': return { cells };
      case 'set_reflexes': return {};
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      case 'select_slot':
        selected = slots.find(item => item.slot === args.slot);
        return { mainHand: selected };
      case 'get_inventory': return { slots, mainHand: selected };
      case 'place_block':
        placements.push({ pos: args.pos, block: selected.id });
        return { blockAtPos: selected.id };
      case 'interact_block': return { success: true };
      default: assert.fail(name);
    }
  };
  const result = await shelterAtEndArrival(action, dog.uuid, () => {});
  assert.deepEqual(result.shelter, [startsSeated ? 100 : 101, 49, 0]);
  assert.equal(uses, startsSeated ? 0 : 1);
  assert.ok(placements.some(({ pos, block }) => pos[1] === 49 && block === 'minecraft:cobblestone'));
  assert.ok(placements.some(({ pos, block }) => String(pos) === String(result.mat)
    && block === 'mushroom_yorkie:camp_mat'));
}

test('a prepared camp adds side cover without releasing the original seated dog', () => buildCamp(true));
test('End camp waits for a delayed sit and builds around the new footing', () => buildCamp(false));

test('the generated dragon arena puts the mat beside Mushroom under the existing roof', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = [];
  for (let x = 16; x <= 23; x++) {
    for (let z = -2; z <= 6; z++) {
      cells.push({ x, y: 62, z, b: 'minecraft:end_stone' });
      if (x >= 19 && x <= 22 && z >= 2 && z <= 5) cells.push({ x, y: 65, z, b: 'minecraft:obsidian' });
    }
  }
  const camp = planEndCamp(cells, [20.5, 63, 3.5], [18, 63, 1]);
  assert.ok(camp);
  const [x, y, z] = camp.mat;
  assert.equal(Math.abs(x - 20) + Math.abs(z - 3), 1);
  assert.ok(cells.some(block => block.x === x && block.z === z && block.y === y + 2));
  assert.ok(camp.placements.some(pos => pos[1] === 63));
});
