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

test('f0AnHA: make a torch for the field bed only if the charcoal batch fits before dusk', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [5, 87, 50];
  for (const start of [4673, 11101]) {
    let time = start;
    const pick = { id: 'minecraft:stone_pickaxe', count: 1, damage: 1, maxDamage: 131, slot: 8 };
    const furnace = { id: 'minecraft:furnace', count: 1, slot: 0 };
    const slots = [furnace, pick, { id: 'minecraft:mutton', count: 2, slot: 1 },
      { id: 'minecraft:acacia_log', count: 5, slot: 2 }, { id: 'minecraft:acacia_planks', count: 2, slot: 3 },
      { id: 'minecraft:stick', count: 3, slot: 7 }];
    const cells = [5, 6].map(x => ({ x, y: 87, z: 50, b: 'minecraft:brown_bed' }));
    cells.push({ x: 5, y: 86, z: 49, b: 'minecraft:grass_block' }, { x: 6, y: 86, z: 51, b: 'minecraft:grass_block' });
    const placed = [];
    let hand = pick;
    let crosshair;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [], crosshair,
          dimension: 'minecraft:overworld', gameTime: time, timeOfDay: time, position: { x: 5.35, y: 87, z: 51.5 } };
        case 'get_entities': return { entities: time ? [] : [{ name: 'Mushroom', uuid: 'pup' }] };
        case 'get_inventory': return { slots, mainHand: hand };
        case 'get_blocks': return { cells };
        case 'select_slot':
          hand = slots.find(stack => stack.slot === args.slot);
          return { mainHand: hand };
        case 'place_block': {
          const [x, y, z] = args.pos;
          placed.push([hand.id, args.pos]);
          cells.push({ x, y, z, b: hand.id });
          hand.count--;
          return { placed: true, blockAtPos: hand.id };
        }
        case 'interact_block':
          if (String(args.pos) !== String(bed)) return { screenOpened: 'FurnaceScreen' };
          time = 0;
          slots.push({ id: 'mushroom_yorkie:field_guide', count: 1 });
          return { screenOpened: 'InBedChatScreen' };
        case 'get_container': return { type: 'minecraft:furnace', containerId: 4, slots: time === start
          ? slots.map(stack => ({ ...stack, section: 'player' })) : [{ section: 'result', id: 'minecraft:charcoal' }] };
        case 'click_slot': return {};
        case 'stop': time = start + 200; return {};
        case 'transfer_items': slots.push({ id: args.item, count: 1 }); return { moved: 1 };
        case 'look': crosshair = { pos: args.at, block: furnace.id }; return {};
        case 'break_block': cells.pop(); return { broken: true };
        case 'go_to': furnace.count++; return { arrived: true };
        case 'craft': slots.push({ id: args.item, count: args.count, slot: 4 }); return { success: true };
        default: assert.fail(name);
      }
    };
    action.idlePulse = async () => {
      assert.deepEqual(placed, start === 4673 ? [[furnace.id, [6, 87, 51]], ['minecraft:torch', [5, 87, 49]]] : []);
      assert.equal(furnace.count, 1);
      time = 12597;
      return { job: 'survey' };
    };
    assert.equal(await adoptAtNight(action, { bed }, undefined, { prepareStoneKit: false }), 'pup');
  }
});
