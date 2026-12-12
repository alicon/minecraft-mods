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
      case 'craft':
        assert.deepEqual(args, { item: torch, count: 4 });
        crafted++;
        slots.push({ id: torch, count: 4, slot: 3 });
        return { success: true };
      case 'select_slot': return { mainHand: { id: torch } };
      case 'place_block':
        assert.deepEqual(args.pos, spot);
        placed = true;
        return { placed: true, blockAtPos: torch };
      default: assert.fail(name);
    }
  };
  player.threats = [{ type: 'minecraft:skeleton', distance: 14 }];
  assert.equal(await lightOverworldShelter(action), undefined);
  assert.equal(crafted, 0);
  player.threats = [];
  assert.deepEqual(await lightOverworldShelter(action), spot);
  assert.equal(await lightOverworldShelter(action), undefined);
  assert.equal(crafted, 1);
});

test('3hE218: use one spare torch at an unlit field bed and still sleep at dusk', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-40, 68, 31];
  const spot = [-41, 68, 31];
  for (const [count, lit, expected] of [[32, false, 1], [32, true, 0], [1, false, 0]]) {
    const torch = { id: 'minecraft:torch', count, slot: 2 };
    const slots = [torch, { id: 'minecraft:mutton', count: 3 }];
    const cells = [{ x: -40, y: 68, z: 31, b: 'minecraft:white_bed' },
      { x: -39, y: 68, z: 31, b: 'minecraft:white_bed' },
      { x: -41, y: 67, z: 31, b: 'minecraft:grass_block' }];
    if (lit) cells.push({ x: -40, y: 68, z: 30, b: torch.id });
    const clicks = [];
    let time = 3975;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
          dimension: 'minecraft:overworld', gameTime: time, timeOfDay: time,
          position: { x: -40.343, y: 68, z: 32.913 } };
        case 'get_entities': return { entities: time === 0 ? [{ name: 'Mushroom', uuid: 'pup' }] : [] };
        case 'get_inventory': return { slots };
        case 'get_blocks': return { cells };
        case 'look': return {};
        case 'select_slot': return { mainHand: torch };
        case 'place_block':
          clicks.push(args.pos);
          cells.push({ x: -41, y: 68, z: 31, b: torch.id });
          return { placed: true, blockAtPos: torch.id };
        case 'interact_block':
          assert.deepEqual(args.pos, bed);
          assert.equal(time, 12572);
          time = 0;
          slots.push({ id: 'mushroom_yorkie:field_guide', count: 1 });
          return { screenOpened: 'InBedChatScreen' };
        default: assert.fail(name);
      }
    };
    action.idlePulse = async () => {
      assert.deepEqual(clicks, expected ? [spot] : []);
      time = 12572;
      return { job: 'survey' };
    };
    assert.equal(await adoptAtNight(action, { bed }, undefined, { prepareStoneKit: false }), 'pup');
  }
});
