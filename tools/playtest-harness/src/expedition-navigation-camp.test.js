const assert = require('node:assert/strict');
const test = require('node:test');

function cell(x, y, z, type = 'grass_block') {
  return { x, y, z, b: `minecraft:${type}` };
}

test('a sheltered wool scout waits out a close skeleton and resumes near a distant daylight spider', async () => {
  await assertWoolScoutResumesAtDawn([{ type: 'minecraft:spider', distance: 14.2 }]);
});

test('Q1VXqi: a sheltered wool scout resumes at dawn near hidden creepers beyond immediate range', async () => {
  await assertWoolScoutResumesAtDawn([
    { type: 'minecraft:creeper', distance: 9.3, lineOfSight: false },
    { type: 'minecraft:creeper', distance: 11, lineOfSight: false },
    { type: 'minecraft:spider', distance: 11.9, lineOfSight: false },
  ]);
});

async function assertWoolScoutResumesAtDawn(dawnThreats) {
  const { gatherWool } = await import('./expedition-home.mjs');
  let position = { x: 0.5, y: 64, z: 0.5 };
  let searches = 0;
  let dawnSearches = 0;
  let shelter;
  let cap;
  let shelteredPolls = 0;
  let aim;
  const cleared = new Set();
  const plank = { id: 'minecraft:oak_planks', count: 4, slot: 0 };
  const action = async (name, args) => {
    const dawn = shelter && position.y === 64 && shelteredPolls >= 2;
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_inventory':
        return { slots: dawnSearches >= 8 ? [{ id: 'minecraft:white_wool', count: 3 }] : [plank], mainHand: plank };
      case 'observe': {
        const sealed = cap && !cleared.has(String(cap));
        const timeOfDay = sealed ? (shelteredPolls++ === 0 ? 13_000 : 1_000)
          : dawn ? 1_000 : searches >= 397 ? 12_300 : 9_000;
        if (sealed && String(aim) !== String(cap)) {
          assert.ok(shelteredPolls <= 3, 'Distant dawn threats kept the owner inside the dugout');
        }
        const threats = !sealed ? [] : shelteredPolls === 2
          ? [{ type: 'minecraft:skeleton', distance: 6.4, lineOfSight: false }]
          : dawnThreats;
        return { inWorld: true, onGround: true, health: 20, food: 20, dimension: 'minecraft:overworld',
          position, timeOfDay, threats, gameTime: dawn ? 25_000 : timeOfDay,
          crosshair: aim && { pos: aim, block: 'minecraft:dirt' } };
      }
      case 'get_entities':
        if (args.type === 'sheep') {
          searches++;
          if (dawn) dawnSearches++;
        }
        return { entities: [] };
      case 'get_blocks': {
        const [x, , z] = args.center;
        const dugoutScan = args.size[0] === 9 && args.size[1] === 11;
        if (dugoutScan) shelter = args.center;
        const cells = [];
        const radius = dugoutScan ? 3 : 12;
        for (let px = x - radius; px <= x + radius; px++) {
          for (let pz = z - 3; pz <= z + 3; pz++) {
            for (let y = dugoutScan ? 60 : 63; y <= 63; y++) {
              if (!cleared.has(String([px, y, pz]))) cells.push(cell(px, y, pz, 'dirt'));
            }
          }
        }
        return { cells };
      }
      case 'look': aim = args.at; return {};
      case 'select_slot': return { mainHand: plank };
      case 'break_block': {
        const [x, y, z] = args.pos;
        if (cap && String(args.pos) === String(cap)) {
          assert.ok(shelteredPolls >= 3, 'Do not open the roof while the nearby skeleton is still present');
        }
        cleared.add(String(args.pos));
        if (x === shelter[0] && z === shelter[2] && y === position.y - 1) position = { ...position, y };
        return { broken: true };
      }
      case 'place_block':
        cap = args.pos;
        cleared.delete(String(cap));
        return { blockAtPos: plank.id };
      case 'go_to':
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('This scout remains on dry ground')), 'white');
  assert.ok(shelteredPolls >= 2);
  assert.equal(dawnSearches, 8);
}

test('qgpO1c: dismiss the reopened crafting table before using the bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [8, 69, 214];
  const clicks = [];
  let screen = 'CraftingScreen';
  let slept = false;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'look') return {};
    if (name === 'stop') {
      assert.deepEqual(args, { closeScreen: true });
      assert.equal(screen, 'CraftingScreen');
      clicks.push('close');
      screen = undefined;
      return {};
    }
    if (name === 'observe') {
      const pose = { inWorld: true, onGround: true, health: 20, screen,
        dimension: 'minecraft:overworld', gameTime: 18_497, timeOfDay: 18_497,
        position: { x: 9.5, y: 69, z: 213.45 } };
      if (screen === 'InBedChatScreen') {
        slept = true;
        screen = undefined;
      }
      return pose;
    }
    assert.notEqual(screen, 'CraftingScreen', 'close the stale screen before resuming camp actions');
    if (name === 'get_entities') return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
    if (name === 'interact_block') {
      assert.deepEqual(args, { pos: bed });
      clicks.push('sleep');
      screen = 'InBedChatScreen';
      return { screenOpened: screen };
    }
    assert.fail(`Unexpected action: ${name}`);
  };

  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'older', priorDog: 'mushroom' }), 'mushroom');
  assert.deepEqual(clicks, ['close', 'sleep']);
});

test('s9LukS: an accepted bed gets time to finish sleeping after a long dusk wait', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-12, 70, -82];
  const standing = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: -9.615, y: 70, z: -80.517 } };
  const sleepTicks = [12604, 12610, 12618, 12626, 12631, 12638, 12642, 12646, 12649, 12652, 12657,
    12659, 12663, 12668, 12672, 12675, 12677, 12680, 12681, 12682, 12684];
  let bedUses = 0;
  let standingSamples = 0;
  let sleepSamples = 0;
  let woke = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        if (!bedUses) {
          const tick = ++standingSamples === 159 ? 12590 : 6668;
          return { ...standing, gameTime: tick, timeOfDay: tick };
        }
        const tick = sleepTicks[sleepSamples++];
        if (tick !== undefined) {
          return { ...standing, position: { x: -11.5, y: 70.5625, z: -82.5 },
            gameTime: tick, timeOfDay: tick, screen: 'InBedChatScreen' };
        }
        woke = true;
        return { ...standing, gameTime: 12702, timeOfDay: 0 };
      }
      case 'get_entities':
        assert.ok(!bedUses || woke, 'Wait for the sleep screen to close before looking for Mushroom');
        return { entities: woke ? [{ uuid: 'mushroom', health: 20 }] : [] };
      case 'get_inventory': return { slots: [] };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        assert.equal(++bedUses, 1);
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async () => true;

  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'older', priorDog: 'mushroom' }), 'mushroom');
});

test('a stocked camp stays beside the bed instead of starting another timber trip before adoption', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-268, 66, -148];
  const player = { position: { x: -268.3, y: 66.56, z: -148.5 }, inWorld: true,
    onGround: true, health: 20, timeOfDay: 5550 };
  const packed = { slots: [
    { id: 'minecraft:mutton', count: 7 },
    { id: 'minecraft:cooked_mutton', count: 2 },
    { id: 'minecraft:stone_pickaxe', count: 1 },
    { id: 'minecraft:furnace', count: 1 },
    { id: 'minecraft:spruce_log', count: 1 },
  ] };
  let checkingForMushroom = false;
  const action = async name => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return checkingForMushroom
        ? { slots: [{ id: 'mushroom_yorkie:field_guide', count: 1 }] } : packed;
      case 'look': checkingForMushroom = true; return {};
      case 'get_entities': return { entities: [{ name: 'Mushroom', uuid: 'original' }] };
      default: assert.fail(`Stocked camp started an extra errand: ${name}`);
    }
  };
  assert.equal(await adoptAtNight(action, { bed }, () => assert.fail('No more crafting needed')), 'original');
});

test('iuftYb: a field camp with Mushroom’s meal stays on the adoption objective', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-58, 72, -109];
  const position = { x: -57.4674, y: 73, z: -109.7698 };
  const slots = [
    { id: 'minecraft:mutton', count: 4 },
    { id: 'minecraft:wooden_pickaxe', count: 1 },
    { id: 'minecraft:stick', count: 1 },
    { id: 'minecraft:spruce_planks', count: 2 },
  ];
  let waiting = false;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', position,
        onGround: true, health: 20, food: 19, timeOfDay: waiting ? 12555 : 9345 };
      case 'get_inventory': return { slots: slept ? [...slots, { id: 'mushroom_yorkie:field_guide', count: 1 }] : slots };
      case 'get_entities': return { entities: slept ? [{ name: 'Mushroom', uuid: 'original' }] : [] };
      case 'look': waiting = true; return {};
      case 'interact_block': {
        assert.deepEqual(args.pos, bed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      }
      case 'scan_blocks': return assert.fail('A stocked adoption camp searched for timber');
      default: assert.fail(name);
    }
  };

  assert.equal(await adoptAtNight(action, { bed }, () => assert.fail('No kit needed'), { prepareStoneKit: false }), 'original');
});

test('YajkRT: land at camp before checking for daylight supplies', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-60, 95, 101];
  const stock = [
    { id: 'minecraft:mutton', count: 4 },
    { id: 'minecraft:stone_pickaxe', count: 1 },
    { id: 'minecraft:furnace', count: 1 },
    { id: 'minecraft:stick', count: 3 },
  ];
  const checkedTimber = new Error('Surveyed for timber after landing');
  let observations = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const onGround = ++observations >= 3;
        return { inWorld: true, onGround, health: 20, food: 20, timeOfDay: onGround ? 6301 : 6295,
          position: { x: -60.50, y: onGround ? 95 : 96.18, z: 102.23 } };
      }
      case 'scan_blocks':
        assert.ok(observations >= 3, 'Wait for the player to land before provisioning');
        assert.ok(args.blocks.includes('acacia_log'));
        throw checkedTimber;
      case 'get_inventory': return { slots: stock };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };

  await assert.rejects(adoptAtNight(action, { bed }, () => assert.fail('The timber survey comes first')),
    error => error === checkedTimber);
});

test('ecogcP: let the last camp pickup land before starting dinner', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [120, 80, 152];
  const slots = [
    { id: 'minecraft:spruce_log', count: 3, slot: 2 },
    { id: 'minecraft:mutton', count: 3, slot: 3 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 8 },
    { id: 'minecraft:furnace', count: 1, slot: 35 },
  ];
  const startedCooking = new Error('Started preparing furnace fuel');
  let scans = 0;
  let landingSamples = 0;
  const action = async name => {
    switch (name) {
      case 'observe': {
        const airborne = scans === 2 && ++landingSamples === 1;
        return { inWorld: true, onGround: !airborne, health: 20, food: 17, threats: [],
          timeOfDay: airborne ? 7065 : 7067,
          position: airborne ? { x: 114.418, y: 79.432, z: 147.3 } : { x: 114.367, y: 79, z: 147.3 } };
      }
      case 'get_inventory': return { slots };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': scans++; return { matches: [] };
      default: assert.fail(`Skipped dinner and tried ${name}`);
    }
  };
  const craft = async (item, amount) => {
    assert.equal(landingSamples, 2);
    assert.deepEqual([item, amount], ['minecraft:spruce_planks', 4]);
    throw startedCooking;
  };
  await assert.rejects(adoptAtNight(action, { bed }, craft), error => error === startedCooking);
});

test('XZoSL4: start dinner with carried sticks when there are no logs near the bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [158, 64, 126];
  const position = { x: 157.29922124967737, y: 64, z: 126.0823471157248 };
  const slots = [
    { id: 'minecraft:mutton', count: 6, slot: 3 },
    { id: 'minecraft:stick', count: 3, slot: 7 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 8 },
    { id: 'minecraft:furnace', count: 1, slot: 35 },
  ];
  const startedCooking = new Error('Selected furnace for dinner');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 16, threats: [],
        timeOfDay: 6906, gameTime: 6906, position };
      case 'get_inventory': return { slots, selectedSlot: 6 };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: [] };
      case 'get_container': return { slots: [{ section: 'player', invSlot: 35, slot: 35 }] };
      case 'click_slot':
        assert.deepEqual(args, { slot: 35, action: 'swap', hotbar: 6 });
        throw startedCooking;
      default: assert.fail(`Skipped dinner and tried ${name}`);
    }
  };
  await assert.rejects(adoptAtNight(action, { bed }, () => assert.fail('No planks to craft')),
    error => error === startedCooking);
});

test('ICKf4A: land on the camp furnace before opening it and packing it for the morning', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [449, 64, 6];
  const furnace = [450, 63, 7];
  const item = { id: 'minecraft:furnace', count: 1, slot: 2 };
  const pick = { id: 'minecraft:stone_pickaxe', count: 1, slot: 3, damage: 0, maxDamage: 131 };
  const food = { id: 'minecraft:mutton', count: 5, slot: 1 };
  const fuel = { id: 'minecraft:oak_planks', count: 2, slot: 8 };
  const waiting = new Error('Returned to the bed');
  const jump = [[5805, 64.001], [5807, 64.249], [5809, 64.177], [5815, 64]];
  const loaded = [];
  const collected = [];
  let placed = false;
  let packed = false;
  let tick;
  let opened;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const [gameTime, y] = placed ? jump.shift() ?? [5815, 64] : [5791, 63];
        tick = gameTime;
        return { inWorld: true, onGround: Number.isInteger(y), health: 20, food: 18, threats: [],
          gameTime, timeOfDay: gameTime, position: { x: placed ? 450.75 : 449.31, y, z: 7.48 },
          crosshair: { type: 'block', pos: furnace, block: item.id } };
      }
      case 'get_inventory': return { slots: [food, pick, fuel, ...(!placed || packed ? [item] : [])] };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: [] };
      case 'get_blocks': return { cells: [cell(450, 62, 7)] };
      case 'select_slot': return { mainHand: args.slot === pick.slot ? pick : item };
      case 'place_block':
        assert.deepEqual(args.pos, furnace);
        placed = true;
        return { placed: true, pillared: true, blockAtPos: item.id };
      case 'interact_block':
        assert.deepEqual(args.pos, furnace);
        opened = tick;
        return { screenOpened: 'FurnaceScreen' };
      case 'get_container': return { type: item.id, slots: loaded.length
        ? [{ section: 'result', id: 'minecraft:cooked_mutton', count: 3 }]
        : [food, fuel].map(stack => ({ ...stack, section: 'player' })) };
      case 'click_slot':
        if (args.action === 'right') loaded.push(args.slot);
        return {};
      case 'transfer_items': collected.push(args.item); return {};
      case 'stop': return {};
      case 'break_block': assert.deepEqual(args.pos, furnace); return { broken: true };
      case 'go_to': packed = true; return { arrived: true };
      case 'look': if (args.pitch === 4) throw waiting; return {};
      default: assert.fail(name);
    }
  };
  await assert.rejects(adoptAtNight(action, { bed }), error => error === waiting);
  assert.equal(opened, 5815);
  assert.deepEqual(loaded, [0, 0, 0, 1, 1]);
  assert.ok(collected.includes('minecraft:cooked_mutton'));
  assert.ok(packed);
});

test('3SyJst: let the native furnace menu replace a stale crafting screen before cooking', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-163, 67, 21];
  const furnace = [-162, 67, 21];
  const position = { x: -161.9307107144064, y: 68, z: 20.34017545315873 };
  const mutton = { id: 'minecraft:mutton', count: 6, slot: 0 };
  const sticks = { id: 'minecraft:stick', count: 3, slot: 6 };
  const pickaxe = { id: 'minecraft:stone_pickaxe', count: 1, slot: 7, damage: 0, maxDamage: 131 };
  const furnaceItem = { id: 'minecraft:furnace', count: 1, slot: 35 };
  const staged = new Error('Started waiting beside the bed');
  const loaded = [];
  const collected = [];
  let clicked = false;
  let packed = true;
  let menuReads = 0;
  let gameTime = 5977;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 17, threats: [], position, timeOfDay: gameTime, gameTime,
        crosshair: { type: 'block', pos: furnace, block: furnaceItem.id } };
      case 'get_inventory': return { selectedSlot: 0, slots: [mutton, sticks, pickaxe, ...(packed ? [furnaceItem] : [])] };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: [] };
      case 'get_blocks': return { cells: args.size[0] === 1
        ? [cell(...furnace, 'furnace')] : [cell(-162, 66, 21)] };
      case 'get_container':
        if (!clicked) return { type: 'inventory', slots: [{ section: 'player', invSlot: 35, slot: 35 }] };
        if (++menuReads <= 12) return { type: 'minecraft:crafting', open: true, slots: [] };
        return { type: furnaceItem.id, open: true, containerId: 2, slots: loaded.length === 3
          ? [{ id: 'minecraft:cooked_mutton', count: 1, section: 'result' }]
          : [mutton, sticks].map(stack => ({ ...stack, section: 'player' })) };
      case 'click_slot':
        if (args.action === 'right') loaded.push(args.slot);
        return {};
      case 'select_slot': return { mainHand: args.slot === 7 ? pickaxe : furnaceItem };
      case 'place_block':
        assert.deepEqual(args.pos, furnace);
        packed = false;
        return { placed: true, blockAtPos: furnaceItem.id, screenOpened: 'CraftingScreen' };
      case 'interact_block':
        assert.deepEqual(args.pos, furnace);
        clicked = true;
        return { success: true, blockAtPos: furnaceItem.id, screenOpened: 'CraftingScreen' };
      case 'stop':
        if (loaded.length === 3) gameTime += 200;
        return {};
      case 'transfer_items': collected.push(args.item); return { moved: 1 };
      case 'break_block': return { broken: true };
      case 'go_to': packed = true; return { arrived: true };
      case 'look':
        if (args.pitch !== 4) return {};
        throw staged;
      default: assert.fail(name);
    }
  };
  await assert.rejects(adoptAtNight(action, { bed }, () => assert.fail('The sticks are enough fuel')),
    error => error === staged);
  assert.deepEqual(loaded, [0, 1, 1], 'Cook one of six mutton with two of the three sticks');
  assert.ok(collected.includes('minecraft:cooked_mutton'));
  assert.ok(packed);
});

test('QocMey: start dinner only when the batch fits before the camp work deadline', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-275, 119, 566];
  const position = { x: -275.7721149258788, y: 120, z: 566.4338524651484 };
  const slots = [
    { id: 'minecraft:birch_log', count: 2, slot: 0 },
    { id: 'minecraft:mutton', count: 8, slot: 1 },
    { id: 'minecraft:stick', count: 3, slot: 7 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 8 },
    { id: 'minecraft:furnace', count: 1, slot: 35 },
  ];
  for (const [timeOfDay, shouldCook] of [[10_440, true], [11_000, false]]) {
    const startedCooking = new Error('Prepared fuel for dinner');
    const waited = new Error('Started waiting by the bed');
    const action = async name => {
      switch (name) {
        case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
          health: 20, food: 18, threats: [], timeOfDay, gameTime: timeOfDay, position };
        case 'get_inventory': return { slots };
        case 'look': throw waited;
        default: assert.fail(name);
      }
    };
    const craft = async (item, amount) => {
      assert.deepEqual([item, amount], ['minecraft:birch_planks', 4]);
      throw startedCooking;
    };
    await assert.rejects(adoptAtNight(action, { bed }, craft),
      error => error === (shouldCook ? startedCooking : waited));
  }
});

test('GLjByp: keep the furnace and wait for night when dinner cannot be set up', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [3, 63, 105];
  const blocked = [3, 63, 108];
  const slots = [
    { id: 'minecraft:mutton', count: 7, slot: 1 },
    { id: 'minecraft:jungle_planks', count: 4, slot: 2 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 3 },
    { id: 'minecraft:furnace', count: 1, slot: 4 },
  ];
  const waiting = new Error('Started waiting by the bed');
  let attempted = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 15, threats: [], timeOfDay: 8250, gameTime: 8250, position: { x: 3.5, y: 63, z: 106.5 } };
      case 'get_inventory': return { slots };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: [] };
      case 'select_slot': return { mainHand: slots.find(stack => stack.slot === args.slot) };
      case 'get_blocks': return { cells: [cell(3, 62, 108, 'grass_block')] };
      case 'place_block':
        assert.deepEqual(args.pos, blocked);
        attempted = true;
        return { placed: false, reason: 'blocked' };
      case 'look':
        assert.ok(attempted, 'Try the surveyed support before deferring cooking');
        throw waiting;
      default: assert.fail(name);
    }
  };
  await assert.rejects(adoptAtNight(action, { bed }, () => assert.fail('Fuel is available')),
    error => error === waiting);
});

test('ZbX4Jp: put the recovered bed down before waiting for night', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [125, 80, 120] };
  const oldBed = camp.bed;
  const replacement = [125, 80, 119];
  const bedItem = { id: 'minecraft:white_bed', count: 1, slot: 3 };
  const position = { x: 124.90214752342052, y: 80, z: 121.43013712523489 };
  let timeOfDay = 9155;
  let placed = false;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, position, timeOfDay, gameTime: timeOfDay };
      case 'get_inventory': return { slots: [
        { id: 'minecraft:dark_oak_log', count: 21 }, { id: 'minecraft:mutton', count: 2 },
        ...(!placed ? [bedItem] : []),
        ...(slept ? [{ id: 'mushroom_yorkie:field_guide', count: 1 }] : []),
      ] };
      case 'get_entities': return { entities: slept ? [{ name: 'Mushroom', uuid: 'adopted' }] : [] };
      case 'get_blocks':
        if (String(args.center) === String(oldBed)) return { cells: [] };
        if (placed) return { cells: [cell(...replacement, 'white_bed'), cell(125, 80, 118, 'white_bed')] };
        return { cells: [cell(125, 79, 119), cell(125, 79, 118)] };
      case 'select_slot':
        assert.equal(args.slot, bedItem.slot);
        return { mainHand: bedItem };
      case 'look': return {};
      case 'interact_block':
        if (args.face === 'up') {
          assert.deepEqual(args.pos, [125, 79, 119]);
          placed = true;
          return { success: true };
        }
        assert.deepEqual(args.pos, replacement);
        assert.ok(placed);
        slept = true;
        timeOfDay = 20;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async (_scope, _player, { anchor }) => {
    assert.ok(placed, 'Place the carried bed before waiting for night');
    assert.deepEqual(anchor, [125.5, 80, 119.5]);
    timeOfDay = 12_596;
    return { job: 'survey' };
  };
  assert.equal(await adoptAtNight(action, camp, () => assert.fail('The bed is already in the hotbar')), 'adopted');
  assert.deepEqual(camp.bed, replacement);
});

for (const delayed of [false, true]) test(delayed
  ? '026zEc: finish stepping down to the bed before checking the pickup'
  : '2oVF9Y: pick up the missing camp bed and put it down again before sleeping', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const oldBed = delayed ? [-657, 82, -1321] : [-124, 71, -162];
  const camp = { bed: oldBed };
  const bedItem = { id: 'minecraft:white_bed', count: 1, slot: 4 };
  const drop = delayed
    ? { id: 987, item: bedItem, pos: [-657.32, 81, -1320.65] }
    : { id: 3042, item: bedItem, pos: [-121.55, 71, -161.44] };
  let position = delayed ? { x: -654.62, y: 82, z: -1319.48 } : { x: -123.85, y: 71, z: -161.58 };
  const ground = Array.from({ length: 7 }, (_, index) => delayed
    ? cell(-658, 80, -1324 + index) : cell(-122, 70, -164 + index));
  let pickedUp = false;
  let landingChecks = 0;
  let placed;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        if (landingChecks && --landingChecks === 0) {
          position = { x: -657.55, y: 81, z: -1320.70 };
          pickedUp = true;
        }
        return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, position, timeOfDay: slept ? 20 : 13_000, threats: [] };
      case 'get_inventory': return { slots: slept ? [{ id: 'mushroom_yorkie:field_guide', count: 1 }]
        : pickedUp && !placed ? [bedItem] : [] };
      case 'get_entities': return { entities: args.type === 'item' ? [drop]
        : slept ? [{ name: 'Mushroom', uuid: 'adopted' }] : [] };
      case 'get_blocks': return { cells: placed
        ? [...ground, cell(...placed, 'white_bed'), cell(placed[0], placed[1], placed[2] - 1, 'white_bed')]
        : ground };
      case 'look':
        position = delayed ? { x: -657.55, y: 81, z: -1319.50 } : { x: -121.54, y: 71, z: -160.50 };
        return {};
      case 'select_slot': return { mainHand: bedItem };
      case 'go_to':
        if (args.entityId === undefined) return { arrived: false };
        assert.equal(args.entityId, drop.id);
        if (delayed) {
          landingChecks = 2;
          position = { x: -657.2, y: 82, z: -1320.49 };
          return { arrived: true, position: Object.values(position) };
        }
        pickedUp = true;
        return { arrived: true };
      case 'interact_block':
        if (args.face === 'up') {
          assert.ok(pickedUp);
          const [x, y, z] = args.pos;
          placed = [x, y + 1, z];
          return { success: true };
        }
        if (String(args.pos) === String(oldBed)) return { error: `there is no block at ${oldBed.join(', ')}` };
        assert.deepEqual(args.pos, placed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = () => assert.fail('A bed within pickup range should be back down before waiting again');
  assert.equal(await adoptAtNight(action, camp, () => assert.fail('The bed already exists'), {
    prepareStoneKit: false,
  }), 'adopted');
  assert.deepEqual(camp.bed, placed);
});

test('a destroyed field bed is replaced while daylight remains (l3GDLq)', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const oldBed = [84, 72, 8];
  const newBed = [84, 72, 6];
  const camp = { bed: oldBed };
  let timeOfDay = 7_000;
  let missing = false;
  let replaced = false;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return {
        inWorld: true, onGround: true, health: 17, gameTime: timeOfDay, timeOfDay,
        dimension: 'minecraft:overworld', position: { x: 84.43, y: 72, z: 6.34 },
      };
      case 'look': return {};
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: slept ? [{ uuid: 'original', health: 12 }] : [] };
      case 'get_blocks': {
        if (missing && !replaced) return { cells: [] };
        return { cells: [cell(...camp.bed, 'white_bed')] };
      }
      case 'interact_block':
        assert.deepEqual(args.pos, newBed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async () => {
    if (!missing) {
      missing = true;
      timeOfDay += 200;
    } else {
      assert.ok(replaced, 'Check the bed again after it disappears during the wait');
      timeOfDay = 13_000;
    }
    return true;
  };
  assert.equal(await adoptAtNight(action, camp, undefined, {
    fallen: 'previous', priorDog: 'original',
    replaceFieldCamp: async current => {
      assert.ok(timeOfDay < 12_000, 'Find a replacement before it is too late to sleep');
      assert.equal(current, camp);
      assert.ok(missing);
      current.bed = newBed;
      replaced = true;
    },
  }), 'original');
});

test('after adoption the player can sleep in a nearby vanilla bed at night', async () => {
  const { sleepNearby } = await import('./expedition-home.mjs');
  const player = { inWorld: true, dimension: 'minecraft:overworld', timeOfDay: 15_000,
    position: { x: 0.5, y: 1, z: 0.5 } };
  const interactions = [];
  let wakeObservations = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: [
        { x: 1, y: 1, z: 0, b: 'mushroom_yorkie:dog_bed' }, cell(2, 1, 0, 'white_bed'),
      ] };
      case 'observe':
        if (!interactions.length) return player;
        return { ...player, timeOfDay: ++wakeObservations === 1 ? 21_549 : 12 };
      case 'interact_block':
        interactions.push(args.pos);
        return { screenOpened: 'InBedChatScreen' };
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await sleepNearby(action, player), true);
  assert.equal(wakeObservations, 2);
  assert.deepEqual(interactions, [[2, 1, 0]]);
  assert.equal(await sleepNearby(async () => assert.fail('Daylight started a sleep action'),
    { ...player, timeOfDay: 2_000 }), false);
});

test('route sleep tries the other reachable half when the first Use leaves the player standing', async () => {
  const { sleepNearby } = await import('./expedition-home.mjs');
  const bed = [2, 1, 0];
  const foot = [2, 1, 1];
  const player = { inWorld: true, dimension: 'minecraft:overworld', timeOfDay: 15_000,
    position: { x: 0.5, y: 1, z: 0.5 } };
  const clicks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: [cell(...bed, 'white_bed'), cell(...foot, 'white_bed')] };
      case 'observe': return { ...player, timeOfDay: clicks.length === 2 ? 20 : 15_000 };
      case 'interact_block':
        clicks.push(args.pos);
        return { success: true, screenOpened: clicks.length === 2 ? 'InBedChatScreen' : undefined };
      default: assert.fail(`Unexpected route sleep action: ${name}`);
    }
  };
  assert.equal(await sleepNearby(action, player), true);
  assert.deepEqual(clicks, [bed, foot]);
});

async function sleepBehindSnow(bed, foot, roof, position, expected, roofBlock = 'snow_block') {
  const { sleepNearby } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    timeOfDay: 12568, position };
  let cleared = false, slept = false;
  const clicks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return slept ? { ...player, timeOfDay: 20 } : player;
      case 'get_blocks': return { cells: args.size[0] === 1 ? [cell(...roof, roofBlock)]
        : [cell(...bed, 'red_bed'), cell(...foot, 'red_bed')] };
      case 'interact_block':
        clicks.push(args.pos);
        if (!cleared) return { status: 'blocked', blockedAt: roof };
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      case 'can_reach':
        assert.deepEqual(args.pos, expected.at(-1));
        return cleared ? { status: 'reachable' } : { status: 'blocked', blockedAt: roof };
      case 'break_block':
        assert.deepEqual(args.pos, roof);
        cleared = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await sleepNearby(action, player), true);
  assert.deepEqual(clicks, expected);
}

test('NWGb8i: clear the snow blocking both bed clicks before retrying sleep', async () => {
  const bed = [-141, 68, 547], foot = [-142, 68, 547];
  await sleepBehindSnow(bed, foot, [-141, 70, 547],
    { x: -140.481572, y: 70, z: 546.559937 }, [bed, foot, foot]);
});

test('p0xE54: clear the snow in front of the only bed half within reach', async () => {
  const bed = [149, 63, 68];
  await sleepBehindSnow(bed, [149, 63, 69], [150, 64, 67],
    { x: 150.5002, y: 64, z: 66.6366 }, [bed, bed]);
});

test('2H1zdN: chop the dark oak log standing in the line to the bed', async () => {
  const bed = [-79, 90, 48];
  await sleepBehindSnow(bed, [-78, 90, 48], [-79, 91, 47],
    { x: -78.3, y: 90, z: 46.47 }, [bed, [-78, 90, 48], [-78, 90, 48]], 'dark_oak_log');
});

test('18BaSe: use the exposed side of the camp bed from the lower ground', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [8, 82, -40];
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 12_542, dimension: 'minecraft:overworld',
    position: { x: 9.589495, y: 81, z: -37.505004 } };
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return player;
      case 'get_entities': return { entities: slept ? [{ uuid: 'mushroom', health: 20 }] : [] };
      case 'get_inventory': return { slots: [] };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        assert.equal(args.face, undefined, 'The top-only ray missed this half-height bed from the bank');
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'old', priorDog: 'mushroom' }), 'mushroom');
});

test('field camp can sleep from dry footing already in native reach after provisioning', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-29, 72, 56];
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return {
        inWorld: true, onGround: true, health: 20, food: 19, dimension: 'minecraft:overworld',
        position: { x: -29.46, y: 70, z: 55.5 },
        timeOfDay: slept ? 20 : 12_542,
      };
      case 'get_entities': return { entities: slept ? [{ name: 'Mushroom', uuid: 'original' }] : [] };
      case 'get_inventory': return { slots: [
        { id: 'minecraft:mutton', count: 2 },
        ...(slept ? [{ id: 'mushroom_yorkie:field_guide', count: 1 }] : []),
      ] };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(`The bed is already in native reach, so no extra approach is needed: ${name}`);
    }
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { prepareStoneKit: false }), 'original');
});

test('pTfRiv: adoption walks back to the field bed before trying to sleep', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [123, 74, 172];
  const ground = [cell(132, 72, 167), cell(...bed, 'yellow_bed'), cell(124, 74, 172, 'yellow_bed')];
  for (let z = 168; z <= 172; z++) {
    for (let x = 123; x <= (z === 172 ? 129 : 132); x++) {
      const highGround = z === 172 || x <= (z === 171 ? 125 : 124);
      ground.push(cell(x, highGround ? 73 : 72, z));
    }
  }
  let position = { x: 132.081959, y: 73, z: 167.067847 };
  let walked = false;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: slept ? 20 : 12_625,
        dimension: 'minecraft:overworld', position };
      case 'get_entities': return { entities: slept ? [{ uuid: 'mushroom', health: 20 }] : [] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': return { cells: ground };
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        walked = true;
        return { arrived: true, position: [position.x, y, position.z] };
      }
      case 'interact_block':
        assert.ok(walked, 'Walk back before the first sleep click');
        assert.deepEqual(args.pos, bed);
        assert.ok(Math.hypot(position.x - 123.5, position.y - 74, position.z - 172.5) <= 3);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'old', priorDog: 'mushroom' }), 'mushroom');
});

test('SrUc0z: swim ashore before resuming the field-bed approach', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [106, 71, 21];
  const shore = [60, 63, 31];
  const player = {
    inWorld: true, dimension: 'minecraft:overworld', health: 20, food: 18,
    timeOfDay: 9719, gameTime: 9719, onGround: false, inWater: true, air: 247,
    position: { x: 49.14728087822218, y: 59.91747473040981, z: 31.972854398088867 },
  };
  const cells = [cell(49, 59, 31, 'water'), cell(49, 60, 31, 'water'), cell(49, 61, 31, 'water')];
  for (let x = 49; x < shore[0]; x++) cells.push(cell(x, 62, 31, 'water'));
  for (let z = 31; z <= 34; z++) cells.push(cell(60, 62, z, 'gravel'));
  const dryApproach = new Error('Started the dry bed approach from the bank');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return structuredClone(player);
      case 'look': return {};
      case 'get_inventory': return { slots: [{ id: 'minecraft:mutton', count: 3 }] };
      case 'get_entities': return { entities: [] };
      case 'get_blocks':
        if (args.size[0] === 23) {
          assert.deepEqual(args.center, shore);
          assert.equal(player.inWater, false);
          throw dryApproach;
        }
        return { cells };
      case 'move':
        assert.equal(args.jump, true);
        if (player.air < 270) {
          assert.equal(args.forward, undefined, 'Surface for air before steering');
          player.position.y = 62;
          player.air = 300;
          return {};
        }
        assert.equal(args.forward, true, 'Swim horizontally after surfacing');
        assert.ok(args.yaw < -80 && args.yaw > -105, 'Steer toward the bank east of the player');
        player.position.x = Math.min(60.5, player.position.x + 3);
        if (player.position.x === 60.5) {
          player.position.y = 63;
          player.onGround = true;
          player.inWater = false;
        }
        return {};
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  action.idlePulse = async () => assert.fail('The controller must recover footing before waiting for bedtime');

  await assert.rejects(adoptAtNight(action, { bed }, undefined, { prepareStoneKit: false }),
    error => error === dryApproach);
});

test('adoption tries the other observed bed half when Use leaves the player standing', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-20, 65, 56];
  const foot = [-20, 65, 57];
  const inside = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: -21.514, y: 65, z: 57.464 } };
  const door = [-22, 65, 55];
  const entrance = [-22, 64, 53];
  const clicks = [];
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { ...inside, timeOfDay: slept ? 20 : 16_400 };
      case 'get_entities': return { entities: slept ? [{ name: 'Mushroom', uuid: 'adopted' }] : [] };
      case 'get_inventory': return { slots: [{ id: 'mushroom_yorkie:field_guide', count: 1 }] };
      case 'get_blocks': return { cells: [cell(...bed, 'yellow_bed'), cell(...foot, 'yellow_bed')] };
      case 'interact_block':
        clicks.push(args.pos);
        assert.deepEqual(args.pos, clicks.length === 1 ? bed : foot);
        slept = String(args.pos) === String(foot);
        return { success: true, screenOpened: slept ? 'InBedChatScreen' : undefined };
      case 'go_to':
        assert.ok(slept);
        assert.deepEqual(args.pos, entrance);
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await adoptAtNight(action, { bed, door, entrance }, () => assert.fail('The camp is ready')), 'adopted');
  assert.deepEqual(clicks, [bed, foot]);
});

test('o3W8U9, AI7b9A: let a villager pass before feeding the newly adopted dog indoors', async () => {
  const { adoptAtNight, feedAdoptedDog } = await import('./expedition-home.mjs');
  const bed = [117, 78, 58];
  const door = [118, 78, 56];
  const entrance = [118, 77, 54];
  const dog = { id: 1916, uuid: 'original', name: 'Mushroom', pos: [117.44, 78.64, 59.03],
    health: 12, distance: 1.45 };
  const food = 'minecraft:mutton';
  let meals = 4;
  let aims = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'look':
        if (args.entityId === dog.id) aims++;
        return {};
      case 'observe':
        return { inWorld: true, onGround: true, health: 20,
          position: { x: 118.7, y: 78, z: 59.38 },
          crosshair: !aims ? { type: 'miss' } : aims === 1
            ? { type: 'entity', id: 13, entity: 'minecraft:villager' } : { type: 'entity', id: dog.id } };
      case 'get_entities': return { entities: [dog] };
      case 'get_inventory': return { mainHand: { id: food },
        slots: [{ id: food, count: meals }, { id: 'mushroom_yorkie:field_guide', count: 1 }] };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        meals--;
        return { success: true };
      case 'go_to':
        assert.deepEqual(args.pos, entrance);
        assert.equal(meals, 3, 'Mushroom should eat before the player walks away');
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const original = await adoptAtNight(action, { bed, door, entrance }, undefined, {
    offerShelterMeal: async (...args) => assert.equal(await feedAdoptedDog(action, ...args), true),
  });
  assert.equal(original, dog.uuid);
  assert.equal(aims, 2);
});

test('xnuGEQ: a daytime interruption returns to the field bed and declares the safe wait', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-396, 63, -236];
  const ground = Array.from({ length: 77 }, (_, i) => cell(-399 + i % 11, 62, -239 + Math.floor(i / 11)));
  let position = { x: -390.5, y: 63, z: -235.5 };
  let timeOfDay = 2009;
  let waiting = false;
  let slept = false;
  const nearBed = () => Math.hypot(position.x + 395.5, position.y - 63, position.z + 235.5) <= 3;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay, gameTime: timeOfDay,
        dimension: 'minecraft:overworld', position };
      case 'get_entities': return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': return { cells: ground };
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: [position.x, y, position.z] };
      }
      case 'interact_block':
        assert.ok(nearBed());
        assert.deepEqual(args.pos, bed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.reportStationary = (activity, tick) => {
    assert.equal(activity, 'before-bed');
    assert.equal(tick, 2009);
    assert.ok(nearBed());
    waiting = true;
  };
  action.idlePulse = async () => {
    assert.ok(nearBed(), 'Return to the field bed before waiting');
    assert.ok(waiting, 'Let the watcher know the player is waiting for night');
    timeOfDay = 12_625;
    return true;
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'old', priorDog: 'mushroom' }), 'mushroom');
});

test('safe waiting at a bed follows native daylight even at a slow server tick rate', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-3, 71, 9];
  let day = 4200;
  let slept = false;
  const action = async (name, args) => {
    if (name === 'look') return {};
    if (name === 'observe') {
      return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: day, gameTime: day,
        dimension: 'minecraft:overworld', position: { x: -2.5, y: 71, z: 7.5 } };
    }
    if (name === 'get_entities') return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
    if (name === 'get_inventory') return { slots: [] };
    assert.equal(name, 'interact_block');
    assert.ok(day >= 12_542);
    assert.deepEqual(args.pos, bed);
    slept = true;
    return { screenOpened: 'InBedChatScreen' };
  };
  action.idlePulse = async () => { day += 30; return true; };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'older', priorDog: 'mushroom' }), 'mushroom');
});

for (const { name, initialTime, health, distance } of [
  { name: 't4Khsp: retreat from a skeleton before waiting at the field bed', initialTime: 7264, health: 20, distance: 14.9 },
  { name: 'aZoMBB: retreat from a skeleton before retrying sleep while wounded', initialTime: 16_400, health: 12.4, distance: 8.7 },
]) test(name, async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-48, 84, -9];
  const initial = { x: -46.50112180777972, y: 84, z: -8.419098959732766 };
  const skeleton = { id: 1620, type: 'minecraft:skeleton', distance, lineOfSight: true };
  const terrain = [
    cell(-47, 83, -9, 'grass_block'), cell(-47, 82, -10, 'grass_block'),
    cell(...bed, 'white_bed'), cell(-48, 84, -8, 'white_bed'),
  ];
  let position = initial;
  let timeOfDay = initialTime;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': case 'set_reflexes': return {};
      case 'observe': return { inWorld: true, onGround: true, health, food: 19,
        timeOfDay, gameTime: timeOfDay, dimension: 'minecraft:overworld', position,
        threats: [{ ...skeleton, lineOfSight: position === initial }] };
      case 'get_entities':
        if (args.type === 'mushroom_yorkie:mushroom_yorkie') {
          return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
        }
        return { entities: [{ ...skeleton, hostile: true, pos: [-46.5, 84, initial.z + distance] }] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': return { cells: terrain };
      case 'go_to':
        assert.deepEqual(args.pos, [-47, 83, -10]);
        position = { x: -46.5, y: 83, z: -9.5 };
        return { arrived: true, position: Object.values(position) };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        assert.notStrictEqual(position, initial, 'Move out of the firing lane before attempting sleep');
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.reportStationary = () => assert.notStrictEqual(position, initial,
    'Move out of the firing lane before declaring a safe wait');
  action.idlePulse = async () => { timeOfDay = 12_579; return true; };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'older', priorDog: 'mushroom' }), 'mushroom');
});

test('night cover requires headroom, a solid roof, and a way out', async () => {
  const { nearestCover } = await import('./expedition-navigation.mjs');
  const alcove = [
    cell(3, 0, 0, 'stone'), cell(3, 3, 0, 'stone'),
    cell(4, 1, 0, 'stone'), cell(4, 2, 0, 'stone'),
    cell(3, 1, 1, 'dirt'), cell(3, 2, 1, 'dirt'),
  ];
  const nearLeaves = [cell(1, 0, 0), cell(1, 3, 0, 'oak_leaves')];
  assert.deepEqual(nearestCover([...alcove, ...nearLeaves], [0, 1, 0]), [3, 1, 0]);
  assert.equal(nearestCover([...alcove, cell(3, 1, 0, 'lava')], [0, 1, 0]), null);
  assert.equal(nearestCover([...alcove, cell(2, 1, 0), cell(2, 2, 0), cell(3, 1, -1), cell(3, 2, -1)],
    [0, 1, 0]), null);
});

test('a sheltered stair does not send the player farther from Mushroom for a lower ceiling', async () => {
  const { nearestCover } = await import('./expedition-navigation.mjs');
  const stair = [337, 41, 119];
  const walls = [-1, 1].flatMap(dx => [0, 1, 2].map(dy => cell(337 + dx, 41 + dy, 119, 'andesite')));
  const passage = [cell(337, 40, 119, 'stone'), cell(337, 44, 119, 'andesite'), ...walls];
  const distantRoof = [cell(331, 42, 121), cell(331, 45, 121), cell(330, 43, 121), cell(330, 44, 121),
    cell(331, 43, 122), cell(331, 44, 122)];
  assert.deepEqual(nearestCover([...passage, ...distantRoof], stair), stair);
  assert.deepEqual(nearestCover([...passage.filter(block => !(block.x === 338 && block.y === 43)), ...distantRoof], stair),
    [331, 43, 121]);
});
