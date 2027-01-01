const assert = require('node:assert/strict');
const test = require('node:test');

function cell(x, y, z, type = 'grass_block') {
  return { x, y, z, b: `minecraft:${type}` };
}

test('an emergency dugout requires solid ground and leaves a three-step exit after its cap is removed', async () => {
  const { planEmergencyDugout } = await import('./expedition-navigation.mjs');
  const terrain = [];
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      for (let y = 60; y < 64; y++) terrain.push(cell(x, y, z, 'stone'));
    }
  }
  const plan = planEmergencyDugout(terrain, [0, 64, 0]);
  assert.deepEqual(plan.dig, [[0, 63, 0], [0, 62, 0], [0, 61, 0]]);
  assert.deepEqual(plan.floor, [0, 61, 0]);
  assert.deepEqual(plan.cap, [0, 63, 0]);
  assert.deepEqual(plan.exit.map(step => step.landing), [[1, 62, 0], [2, 63, 0], [3, 64, 0]]);
  assert.ok(plan.exit.every(step => step.clear.every(block => String(block) !== String(plan.cap))));
  const raised = [...terrain, cell(1, 64, 0, 'grass_block'), cell(2, 64, 0, 'dirt')];
  assert.deepEqual(planEmergencyDugout(raised, [0, 64, 0]).exit[1].clear, [
    [1, 64, 0], [2, 63, 0], [2, 64, 0],
  ], "Open the ceiling over the player's head before aiming at the upper face of the next stair");
  const hillside = [...raised, cell(3, 66, 0, 'stone')];
  assert.deepEqual(planEmergencyDugout(hillside, [0, 64, 0]).exit.at(-1).landing, [0, 64, 3],
    'Prefer a stair that reaches open ground when the first direction ends under a hillside');
  const flooded = terrain.map(block => block.x === 0 && block.z === 0 && block.y === 60
    ? cell(0, 60, 0, 'lava') : block);
  assert.equal(planEmergencyDugout(flooded, [0, 64, 0]), null);
});

test('the last dugout stair leaves room to jump onto the bank (k7v0Rh)', async () => {
  const { planEmergencyDugout, dryWaypoint } = await import('./expedition-navigation.mjs');
  const shaft = [542, 68, 124];
  const bank = [539, 69, 125];
  const terrain = [cell(...bank, 'snow')];
  for (const [i, y] of [68, 67, 66, 66, 66, 66].entries()) terrain.push(cell(539, y, 125 + i, 'snow_block'));
  for (const [x, z, top] of [[542, 124, 67], [543, 124, 67], [542, 125, 67], [542, 123, 69],
    [541, 124, 68], [540, 124, 69], [539, 124, 70]]) {
    for (let y = 64; y <= top; y++) terrain.push(cell(x, y, z, 'snow_block'));
  }
  const plan = planEmergencyDugout(terrain, shaft);
  const rim = plan.exit.at(-1).landing;
  assert.deepEqual(rim, [539, 68, 124]);
  const cuts = new Set([...plan.dig, ...plan.exit.flatMap(step => step.clear)].map(String));
  const after = terrain.filter(({ x, y, z }) => !cuts.has(String([x, y, z])));
  let route;
  dryWaypoint(after, rim, [], undefined, 'grass', new Set(), undefined, undefined,
    { plannedRoute: path => { route = path; } });
  assert.deepEqual(route[0], bank);
  assert.equal(planEmergencyDugout([...terrain, cell(539, 71, 124, 'gravel')], shaft), null);
});

test('an emergency dugout can use solid snow but rejects a powder snow wall', async () => {
  const { planEmergencyDugout } = await import('./expedition-navigation.mjs');
  const terrain = [];
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      for (let y = 60; y < 64; y++) terrain.push(cell(x, y, z, y > 61 ? 'snow_block' : 'stone'));
    }
  }
  const plan = planEmergencyDugout(terrain, [0, 64, 0]);
  assert.deepEqual(plan?.dig, [[0, 63, 0], [0, 62, 0], [0, 61, 0]]);
  assert.deepEqual(plan.exit.at(-1).landing, [3, 64, 0]);
  const powder = terrain.map(block => block.x === -1 && block.z === 0 && block.y === 62
    ? cell(-1, 62, 0, 'powder_snow') : block);
  assert.equal(planEmergencyDugout(powder, [0, 64, 0]), null);
});

test('ahncgQ: dig through supported desert sand and open each stair from the top', async () => {
  const { planEmergencyDugout } = await import('./expedition-navigation.mjs');
  const sand = [];
  for (let x = -1; x <= 3; x++) {
    for (let z = -1; z <= 1; z++) {
      sand.push(cell(x, 60, z, 'sandstone'));
      for (let y = 61; y <= 63; y++) sand.push(cell(x, y, z, 'sand'));
    }
  }
  const scout = cells => planEmergencyDugout(cells, [0, 64, 0], undefined, { allowSand: true });
  const plan = scout(sand);
  assert.deepEqual(plan?.dig, [[0, 63, 0], [0, 62, 0], [0, 61, 0]]);
  assert.deepEqual(plan.exit.map(s => s.clear), [[[1, 63, 0], [1, 62, 0]], [[2, 63, 0]], []]);
  assert.equal(scout(sand.filter(c => c.x !== 1 || c.z !== 0 || c.y !== 60)), null, 'unsupported wall');
  assert.equal(scout([...sand, cell(1, 64, 0, 'sand')]), null, 'sand above the cut');
  assert.equal(scout([...sand, cell(1, 63, 1, 'water')]), null, 'flooded exit');
  assert.equal(scout([...sand, cell(0, 60, 0, 'lava')]), null, 'lava beneath shaft');
});

test('SDGcuZ: a sandstone step can support the shaft, loose sand and water cannot', async () => {
  const { planEmergencyDugout } = await import('./expedition-navigation.mjs');
  const site = [545, 64, -21];
  const block = (x, y, z) => cell(x, y, z, 'sandstone');
  const floor = [60, 61, 62, 63].flatMap(y => [-22, -21, -20].flatMap(z =>
    [544, 545, 546, 547, 548].map(x => block(x, y, z))));
  assert.deepEqual(planEmergencyDugout(floor, site)?.floor, [545, 61, -21]);
  for (const hazard of ['sand', 'red_sand', 'gravel', 'water']) {
    const loose = floor.map(c => c.x === 545 && c.y === 63 && c.z === -21 ? { ...c, b: 'minecraft:' + hazard } : c);
    assert.equal(planEmergencyDugout(loose, site), null);
  }
});

for (const [trial, layers] of [
  ['MVDePC', ['orange_terracotta', 'terracotta', 'red_terracotta', 'terracotta']],
  ['SDGcuZ', ['sandstone', 'sandstone', 'sandstone', 'sandstone']],
  ['red sandstone', Array(4).fill('red_sandstone')],
  ['jcV6UD', Array(4).fill('stone')],
]) test(`a dusk scout mines a reachable ${layers.at(-1)} dugout with the starter pickaxe (${trial})`, async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const cells = layers.flatMap((type, layer) =>
    [64, 65, 66].flatMap(z => [493, 494, 495, 496, 497].map(x => cell(x, 92 + layer, z, type))));
  const player = { inWorld: true, onGround: true, health: 20, food: 6, timeOfDay: 10_507, threats: [],
    position: { x: 494.64, y: 96, z: 64.5 } };
  const options = { waitThroughNight: true, allowNearbySite: true };
  const checkedCut = new Error('Started mining the second layer');
  for (const damage of [58, 0]) {
    const slots = [{ id: 'minecraft:crafting_table', slot: 0, count: 1 },
      { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage, maxDamage: 59 },
      { id: 'minecraft:oak_planks', slot: 8, count: 5 }];
    let mainHand = slots[0];
    let position = player.position;
    let aim;
    const action = async (name, args) => {
      switch (name) {
        case 'get_blocks': return { cells };
        case 'go_to':
          assert.deepEqual(args.pos, [494, 96, 65]);
          position = { x: 494.5, y: 96, z: 65.5 };
          return { arrived: true };
        case 'get_inventory': return { slots, mainHand };
        case 'select_slot': mainHand = slots.find(stack => stack.slot === args.slot); return { mainHand };
        case 'look': aim = args.at; return {};
        case 'observe': return { ...player, position, crosshair: aim && {
          pos: aim, block: cells.find(({ x, y, z }) => String([x, y, z]) === String(aim))?.b,
        } };
        case 'break_block':
          assert.equal(damage, 0, 'Keep the shaft closed if the pickaxe cannot finish the route');
          assert.equal(mainHand.id, 'minecraft:wooden_pickaxe');
          assert.deepEqual(args.pos, [494, position.y - 1, 65]);
          if (position.y === 95) throw checkedCut;
          position = { ...position, y: 95 };
          return { broken: true };
        default: assert.fail(name);
      }
    };
    if (damage) assert.equal(await shelterUnderRangedFire(action, player, options), false);
    else await assert.rejects(shelterUnderRangedFire(action, player, options), error => error === checkedCut);
  }
});

test('a scout can take one supported step away from arrows to a usable dugout site', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const terrain = [];
  for (let x = -4; x <= 4; x++) {
    for (let z = -4; z <= 4; z++) {
      for (let y = 60; y <= 63; y++) terrain.push(cell(x, y, z, x === 1 && y === 61 && z === 0 ? 'water' : 'stone'));
    }
  }
  const owner = { inWorld: true, onGround: true, health: 9, position: { x: 0.5, y: 64, z: 0.5 },
    threats: [{ id: 22, type: 'minecraft:skeleton', distance: 8 }] };
  const checkedMove = new Error('Reached the sheltered step');
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'get_entities') return { entities: [{ id: 22, pos: [8.5, 64, 0.5] }] };
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [-1, 64, 0]);
    throw checkedMove;
  };
  await assert.rejects(shelterUnderRangedFire(action, owner, { allowNearbySite: true }), error => error === checkedMove);
});

for (const obstacle of [null, 'water', 'no floor', 'unloaded', 'diagonal', 'missed step']) {
  test(`M8QFe1: after a shove, step back into the first dugout cut (${obstacle ?? 'dry landing'})`, async () => {
    const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
    let cells = [59, 60, 61, 62].flatMap(y => Array.from({ length: 49 }, (_, i) =>
      cell(-219 + i % 7, y, -360 + Math.floor(i / 7), y === 62 ? 'grass_block' : 'dirt')));
    const player = { inWorld: true, onGround: true, health: 14, position: { x: -215.5, y: 63, z: -356.5 } };
    let current = player, aim, steps = 0, opened = false;
    const nextCut = new Error('Verified the landing and resumed shelter');
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [{ id: 'minecraft:dirt', slot: 0, count: 6 }] };
        case 'get_blocks': return { cells, stats: { unloadedChunks: Number(opened && obstacle === 'unloaded') } };
        case 'look': aim = args.at; return {};
        case 'observe': return { ...current, crosshair: { pos: aim, block: opened ? 'minecraft:dirt' : 'minecraft:grass_block' } };
        case 'break_block':
          if (opened) {
            assert.deepEqual(args.pos, [-216, 61, -357]);
            assert.equal(current.position.y, 62);
            throw nextCut;
          }
          assert.deepEqual(args.pos, [-216, 62, -357]);
          opened = true;
          cells = cells.filter(b => b.x !== -216 || b.z !== -357 || b.y < (obstacle === 'no floor' ? 61 : 62));
          if (obstacle === 'water') cells.push(cell(-216, 62, -357, 'water'));
          current = { ...player, health: 10, position: { x: obstacle === 'diagonal' ? -216.2 : -215.85, y: 63, z: -357.25 } };
          return { broken: true };
        case 'go_to':
          assert.deepEqual(args.pos, [-216, 62, -357]);
          steps++;
          if (obstacle !== 'missed step') current = { ...current, position: { x: -215.5, y: 62, z: -356.5 } };
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    await assert.rejects(shelterUnderRangedFire(action, player, { wait: async () => {} }),
      obstacle ? /Could not reach verified footing/ : error => error === nextCut);
    assert.equal(steps, !obstacle || obstacle === 'missed step' ? 1 : 0);
  });
}

test('6vu8Lb: recheck shelter on the final centering step after an arrow hits', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const cells = [89, 90, 91, 92].flatMap(y => Array.from({ length: 49 }, (_, i) =>
    cell(-16 + i % 7, y, 7 + Math.floor(i / 7), y === 92 ? 'grass_block' : 'dirt')));
  const threats = [8, 8.8, 11.2, 12.6, 14, 15.9].map((distance, id) =>
    ({ id, type: 'minecraft:pillager', lineOfSight: true, distance }));
  const start = { inWorld: true, onGround: true, timeOfDay: 308, health: 11, food: 19, threats,
    position: { x: -12.27, y: 93, z: 10.50 } };
  const centered = { ...start, health: 8, position: { x: -12.59, y: 93, z: 10.50 } };
  for (const danger of [null, { health: 7 }, { inWater: true }, { onGround: false }, { onFire: true },
    { position: { x: -13.01, y: 93, z: 10.5 } }, { position: { x: -12.94, y: 93, z: 10.5 } },
    { threats: [{ ...threats[0], distance: 6.9 }, ...threats.slice(1)] }]) {
    let moves = 0, aim;
    const dig = new Error('Reached the original first cut at 8 HP');
    const action = async (name, args) => {
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_blocks') return { cells };
      if (name === 'move') { assert.ok(++moves <= 2); return {}; }
      if (name === 'observe') return moves === 1
        ? { ...start, health: 12, position: { x: -12.94, y: 93, z: 10.51 } }
        : { ...centered, ...danger, crosshair: { pos: aim, block: 'minecraft:grass_block' } };
      if (name === 'look') { aim = args.at; return {}; }
      if (name === 'break_block') {
        assert.deepEqual(args.pos, [-13, 92, 10]);
        throw dig;
      }
      assert.fail(name);
    };
    const result = shelterUnderRangedFire(action, start);
    if (danger) assert.equal(await result, false);
    else await assert.rejects(result, error => error === dig);
    assert.equal(moves, 2);
  }
});

test('a zombie can interrupt the first dugout cut before shelter is retried from safe footing', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const terrain = new Map();
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      for (let y = 60; y < 64; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'stone'));
    }
  }
  terrain.set('0,64,0', cell(0, 64, 0, 'leaf_litter'));
  let position = { x: 0.82, y: 64, z: 0.25 };
  const player = { inWorld: true, health: 9.7, onGround: true, position };
  let health = player.health;
  let aim;
  let centered = false;
  let covered = false;
  let coveredPolls = 0;
  let combatInterrupt = true;
  let finalCutInterrupts = 0;
  let defenseWaits = 0;
  let selectedSlot = 0;
  const slots = [{ slot: 0, id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131 },
    { slot: 1, id: 'minecraft:cobblestone', count: 3 }];
  const ascents = [];
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'get_inventory': return { slots, mainHand: slots[selectedSlot] };
      case 'select_slot': selectedSlot = args.slot; return { mainHand: slots[selectedSlot] };
      case 'move':
        assert.deepEqual({ ticks: args.ticks, forward: args.forward }, { ticks: 2, forward: true });
        position = { x: 0.5, y: 64, z: 0.5 };
        centered = true;
        return {};
      case 'look': aim = args.at; return {};
      case 'observe': {
        const hit = String(aim) === '0,63,0' && terrain.has('0,64,0') ? [0, 64, 0] : aim;
        const timeOfDay = covered ? [11_050, 13_000, 1_000][Math.min(coveredPolls++, 2)] : 11_000;
        const gameTime = timeOfDay === 1_000 ? 25_000 : timeOfDay;
        // WoY9IX: the spider is still closing after the first grounded sample.
        const threats = finalCutInterrupts && defenseWaits < 2
          ? [{ type: 'minecraft:spider', distance: 3.6 - defenseWaits * 0.2, lineOfSight: true }] : [];
        return { ...player, health, position, timeOfDay, gameTime, threats,
          crosshair: hit && { pos: hit, block: terrain.get(String(hit))?.b } };
      }
      case 'break_block':
        if (combatInterrupt && String(args.pos) === '0,63,0') {
          combatInterrupt = false;
          return { broken: false, reason: 'interrupted: defending against minecraft:zombie' };
        }
        if (String(args.pos) === '0,61,0' && finalCutInterrupts++ === 0) {
          assert.equal(position.y, 62);
          return { broken: false, reason: 'interrupted: defending against minecraft:spider' };
        }
        if (String(args.pos) === '0,61,0') assert.equal(defenseWaits, 4, 'Wait for three clear samples after the spider leaves');
        if (covered && String(args.pos) === '0,63,0') {
          assert.ok(coveredPolls >= 3, 'Keep the roof closed until the first daylight sample after sunset');
        }
        assert.ok(centered && terrain.delete(String(args.pos)));
        if (args.pos[0] === 0 && args.pos[2] === 0 && args.pos[1] === position.y - 1) {
          position = { ...position, y: args.pos[1] };
          // An arrow hit after the floor broke. The landing itself remains dry.
          if (position.y === 63) health = 6.7;
        }
        return { broken: true };
      case 'place_block':
        assert.equal(position.y, 61);
        assert.equal(health, 6.7);
        assert.deepEqual(args.pos, [0, 63, 0]);
        assert.equal(slots[selectedSlot].id, 'minecraft:cobblestone');
        terrain.set(String(args.pos), cell(...args.pos, 'cobblestone'));
        covered = true;
        return { blockAtPos: 'minecraft:cobblestone' };
      case 'go_to':
        assert.ok(covered && args.stopDistance >= 0.3);
        assert.ok(coveredPolls >= 3, 'Stay covered through sunset and resume at the next daylight');
        assert.equal(terrain.has('0,63,0'), false);
        ascents.push(args.pos[1]);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), false);
  assert.ok(!covered && terrain.has('0,63,0') && !terrain.has('0,64,0'));
  assert.equal(await shelterUnderRangedFire(action, player, {
    waitThroughNight: true,
    wait: async () => { if (finalCutInterrupts === 1) defenseWaits++; },
  }), true);
  assert.equal(finalCutInterrupts, 2, 'Retry the interrupted cut once after verifying footing');
  assert.deepEqual(ascents, [62, 63, 64]);
});

test('pD5AeF: a husk that follows the scout into the shaft hands control to combat instead of ending the run', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const terrain = new Map();
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      for (let y = 56; y < 64; y++) terrain.set(String([x, y, z]), cell(x, y, z, y < 61 ? 'stone' : 'sand'));
    }
  }
  let position = { x: 0.5, y: 64, z: 0.5 };
  const player = { inWorld: true, health: 9, onGround: true, position };
  const slots = [{ slot: 0, id: 'minecraft:iron_shovel', count: 1, maxDamage: 250 },
    { slot: 1, id: 'minecraft:cobblestone', count: 3 }];
  let aim;
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'get_inventory': return { slots, mainHand: slots[0] };
      case 'select_slot': return { mainHand: slots[0] };
      case 'look': aim = args.at; return {};
      case 'observe': return { ...player, position, threats: [{ type: 'minecraft:husk', distance: 1.5, lineOfSight: true }],
        crosshair: { pos: aim, block: terrain.get(String(aim))?.b } };
      case 'break_block':
        cuts.push(args.pos);
        if (cuts.length > 2) return { broken: false, reason: 'interrupted: defending against minecraft:husk' };
        terrain.delete(String(args.pos));
        position = { ...position, y: args.pos[1] };
        return { broken: true };
      case 'go_to': position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 }; return { arrived: true };
      case 'get_entities': return { entities: [] };
      default: return {};
    }
  };
  const result = await shelterUnderRangedFire(action, player, { waitThroughNight: true, wait: async () => {} })
    .catch(error => error);
  assert.ok(!(result instanceof Error), String(result));
  assert.equal(result, false);
  assert.equal(cuts.length, 3);
});

for (const [cover, position, timeOfDay] of [
  ['short_grass', { x: -373.494, y: 64, z: 243.5 }, 10_532],
  ['wildflowers', { x: 12.511, y: 97, z: 7.431 }, 14_954], // ErbVZ7
]) test(`the emergency dugout clears ${cover} before mining the ground beneath it`, async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay, position };
  const surface = [Math.floor(position.x), position.y, Math.floor(position.z)];
  const [sx, sy, sz] = surface;
  const floor = [sx, sy - 1, sz];
  const terrain = [cell(...surface, cover)];
  for (let x = sx - 3; x <= sx + 3; x++) {
    for (let z = sz - 3; z <= sz + 3; z++) {
      for (let y = sy - 4; y < sy; y++) terrain.push(cell(x, y, z, y === sy - 1 ? 'grass_block' : 'dirt'));
    }
  }
  const attempted = [];
  let aim;
  let covered = true;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: terrain };
      case 'get_inventory': return { slots: [{ id: 'minecraft:oak_planks', count: 4 }] };
      case 'look': aim = args.at; return {};
      case 'observe': return { ...player, crosshair: {
        type: 'block', pos: covered ? surface : aim, block: covered ? `minecraft:${cover}` : 'minecraft:grass_block',
      } };
      case 'break_block':
        attempted.push(args.pos);
        if (covered) {
          assert.deepEqual(args.pos, surface);
          covered = false;
          return { broken: true };
        }
        assert.deepEqual(args.pos, floor);
        return { broken: false, reason: 'interrupted: defending against minecraft:zombie' };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), false);
  assert.deepEqual(attempted, [surface, floor]);
});

test('kQXM7d: stop before opening a shaft after knockback while aiming at the floor', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const cells = [84, 85, 86, 87].flatMap(y => Array.from({ length: 49 }, (_, i) =>
    cell(-23 + i % 7, y, 47 + Math.floor(i / 7), y === 87 ? 'grass_block' : 'dirt')));
  cells.push(cell(-20, 88, 50, 'short_grass'));
  const player = { inWorld: true, onGround: true, health: 18, position: { x: -19.50, y: 88, z: 50.41 } };
  for (const knockback of [{ onGround: false, position: { x: -19.32, y: 88.46, z: 51.18 } },
    { position: { x: -18.98, y: 88, z: 52.02 } }]) {
    const cuts = [];
    let aim;
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells };
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:oak_planks', count: 5 }] };
      if (name === 'look') { aim = args.at; return {}; }
      if (name === 'observe') return { ...player, ...(cuts.length ? knockback : {}),
        crosshair: { pos: aim, block: cuts.length ? 'minecraft:grass_block' : 'minecraft:short_grass' } };
      if (name === 'break_block') {
        cuts.push(args.pos);
        assert.deepEqual(args.pos, [-20, 88, 50], 'only clear the grass while standing over the shaft');
        return { broken: true };
      }
      assert.fail(name);
    };
    assert.equal(await shelterUnderRangedFire(action, player), false);
    assert.deepEqual(cuts, [[-20, 88, 50]]);
  }
});

test('sRHafN: yield to a native retreat before the first dugout block opens', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 11, position: { x: 0.5, y: 78, z: 0.5 } };
  const cells = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
    for (let y = 74; y <= 77; y++) cells.push(cell(x, y, z, y === 77 ? 'grass_block' : 'dirt'));
  }
  let cuts = 0;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:oak_planks', count: 5 }] };
    if (name === 'look') return {};
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: [0, 77, 0], block: 'minecraft:grass_block' } };
    if (name === 'break_block') {
      cuts++;
      assert.deepEqual(args.pos, [0, 77, 0]);
      return { broken: false, ticks: 3, reason: 'interrupted: retreating from a nearby threat' };
    }
    assert.fail(name);
  };
  assert.equal(await shelterUnderRangedFire(action, player), false);
  assert.equal(cuts, 1);
});

test('a watcher request after the first dugout landing cannot interrupt the shelter (vTQ2gz)', async t => {
  const { mkdtemp, rm, writeFile } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const { requestName, watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await mkdtemp(join(tmpdir(), 'dugout-wheel-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const request = join(report, requestName);
  const clock = Date.parse('2026-12-10T10:50:54.830Z');
  const ask = id => writeFile(request, JSON.stringify({ id, at: new Date(clock).toISOString() }));
  let position = { x: -92.46736583217441, y: 68, z: -103.50016948035379 };
  const player = { inWorld: true, onGround: true, health: 20, food: 10, timeOfDay: 10_741, position };
  const yieldWheel = watcherWheel(report, {
    now: () => clock, log: () => {}, wait: async () => {
      position = { x: -83.30000001192093, y: 68, z: -92.30000001192093 };
      await rm(request);
    },
  });
  const terrain = new Map();
  const put = (x, y, z, type) => terrain.set(String([x, y, z]), cell(x, y, z, type));
  for (let x = -97; x <= -89; x++) {
    for (let z = -108; z <= -100; z++) {
      for (let y = 63; y <= 67; y++) put(x, y, z, y === 67 ? 'grass_block' : 'dirt');
    }
  }
  put(-93, 68, -104, 'leaf_litter');
  const dirt = { id: 'minecraft:dirt', count: 3, slot: 2 };
  let aim;
  let requested = false;
  let capped = false;
  const action = async (name, args) => {
    await yieldWheel();
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'get_inventory': return { slots: [dirt], mainHand: dirt };
      case 'select_slot': return { mainHand: dirt };
      case 'look': aim = args.at; return {};
      case 'observe': {
        if (position.y === 67 && !requested) {
          requested = true;
          await ask('scout-southeast');
        }
        const block = terrain.get(String(aim));
        const visible = block && Math.hypot(position.x - block.x - 0.5, position.z - block.z - 0.5) < 4;
        return { ...player, position,
          crosshair: visible ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block': {
        assert.ok(terrain.delete(String(args.pos)));
        const [x, y, z] = args.pos;
        if (!capped && x === -93 && z === -104 && y === position.y - 1) {
          position = y === 67
            ? { x: -92.28798607825378, y: 68, z: -103.50126992916736 }
            : { ...position, y };
        }
        return { broken: true };
      }
      case 'move':
        position = { x: -92.69999998807907, y: 67, z: -103.49839480520838 };
        return {};
      case 'place_block':
        assert.equal(position.y, 65);
        assert.deepEqual(args.pos, [-93, 67, -104]);
        put(...args.pos, 'dirt');
        capped = true;
        return { blockAtPos: dirt.id };
      case 'go_to':
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.ok(requested && capped);
  assert.equal(position.y, 68);
  assert.equal(await yieldWheel(), false, 'Discard the scouting request based on the old position');
  await ask('new-plan');
  assert.equal(await yieldWheel(), true, 'A fresh plan can take over after the shelter exit');
});

test('aoBWoq: a slow night still leaves time for the dugout exit to clear at dawn', async () => {
  const beforeDawn = Array.from({ length: 596 }, (_, i) => 10_627 + Math.floor(i * (23_997 - 10_627) / 595));
  await waitForSafeDugoutExit([...beforeDawn, 24_018, 24_043, 24_075, 24_096, 24_121], () => 5.4);
});

test('Qv3zAM: count the guarded dawn toward the wait for a distant husk', async () => {
  const distances = new Map([[23_964, 3.3], [24_014, 3.3], [24_366, 5.3], [24_617, 5], [24_668, 9.1]]);
  const husk = tick => ({ id: 4625, type: 'minecraft:husk', hostile: true,
    distance: distances.get(tick), lineOfSight: false, pos: [45.78, 71, 4.27] });
  await verifyDugoutOpening([...distances.keys()], tick => [husk(tick)], tick => [husk(tick)]);
});

test('55IkYb waits safely when the last hidden mob is already moving away at the dawn deadline', async () => {
  await waitForSafeDugoutExit([23_956, 24_005, 24_347, 24_396, 24_443, 24_510],
    tick => tick >= 24_396 ? 4.7 : 3);
});

test('a mob pacing back and forth at dawn cannot keep extending the shelter wait', async () => {
  await assert.rejects(waitForSafeDugoutExit([23_956, 24_005, 24_396, 24_450, 24_750, 24_800, 24_950],
    tick => [24_396, 24_750].includes(tick) ? 4.7 : 3), /exit stayed unsafe/);
});

test('D2TYzn: a healthy player with a sword leaves once waiting out one shaded skeleton has failed', async () => {
  const ticks = [23_956, 24_005, 24_327, 24_428];
  const skeleton = () => [{ id: 4763, type: 'minecraft:skeleton', distance: 5.2, lineOfSight: false }];
  await verifyDugoutOpening(ticks, skeleton, undefined, { sword: true });
  await assert.rejects(verifyDugoutOpening(ticks, skeleton), /exit stayed unsafe/);
  await assert.rejects(verifyDugoutOpening(ticks,
    () => [{ ...skeleton()[0], type: 'minecraft:creeper' }], undefined, { sword: true }), /exit stayed unsafe/);
  // 6NtYlr: two skeletons are still a fight a healthy armed player takes; a crowd of three is not.
  await verifyDugoutOpening(ticks, () => [...skeleton(), { ...skeleton()[0], id: 4764 }], undefined, { sword: true });
  await assert.rejects(verifyDugoutOpening(ticks,
    () => [...skeleton(), { ...skeleton()[0], id: 4764 }, { ...skeleton()[0], id: 4765 }], undefined, { sword: true }),
  /exit stayed unsafe/);
});

test('a visible hazard moving away does not buy another dawn wait', async () => {
  await assert.rejects(waitForSafeDugoutExit([23_956, 24_005, 24_396, 24_443, 24_510],
    tick => tick >= 24_396 ? 4.7 : 3, true), /exit stayed unsafe/);
});

test('6QkVTN: eat in the sealed dugout and recover lost health before testing the exit', async () => {
  const { leaveEmergencyDugout } = await import('./expedition-home.mjs');
  const meal = { id: 'minecraft:mutton', count: 5, slot: 2 };
  const exitCheck = new Error('checking the surface');
  for (const exposed of [false, true]) {
    let poll = 0;
    let ate = false;
    const action = async (name, args) => {
      if (name === 'set_reflexes' || name === 'look') return {};
      if (name === 'observe') return {
        inWorld: true, onGround: true, position: { x: 183.49, y: 61, z: -35.58 },
        gameTime: 3277 + poll * 50, timeOfDay: poll ? 12 : 23_962, food: ate ? 19 : 17,
        health: [9.5, 7.5, 8.5, 9.5][poll], maxHealth: 20,
        threats: poll && !exposed ? [] : [{ type: 'minecraft:witch', distance: 2.8, lineOfSight: exposed }],
      };
      if (name === 'get_inventory') return { slots: [meal] };
      if (name === 'select_slot') return { mainHand: meal };
      if (name === 'use_item') {
        assert.equal(poll, 0);
        assert.equal(ate, false);
        ate = true;
        return { completed: true, food: 19 };
      }
      if (name === 'get_entities') throw exitCheck;
      assert.fail(name);
    };
    const wait = async () => { assert.ok(++poll <= 3); };
    const leave = leaveEmergencyDugout(action, { floor: [183, 61, -36] }, { wait, waitThroughNight: true });
    if (exposed) await assert.rejects(leave, /dugout did not keep the player safe/);
    else await assert.rejects(leave, error => error === exitCheck);
    assert.equal(ate, !exposed);
    assert.equal(poll, exposed ? 1 : 3);
  }
});

test('a meal cannot excuse lasting health loss or open a damaged dugout', async () => {
  const { leaveEmergencyDugout } = await import('./expedition-home.mjs');
  let checks = 0;
  const action = async name => {
    if (name === 'set_reflexes') return {};
    if (name === 'observe') return { inWorld: true, onGround: true, threats: [], gameTime: 12_000 + 50 * checks,
      position: { x: 0, y: 64, z: 0 }, health: checks ? 7 : 9, food: 19, timeOfDay: checks ? 30 : 23_990 };
    assert.fail(name);
  };
  const wait = async () => { assert.ok(++checks < 100); };
  await assert.rejects(leaveEmergencyDugout(action, { floor: [0, 64, 0] }, { wait, waitThroughNight: true }),
    /dugout did not keep the player safe/);
  assert.ok(checks > 1);
});

test('o8oEDS reports a closed world separately from a player hurt in a sealed dugout', async () => {
  await assert.rejects(verifyDugoutOpening([40_154, 40_155], () => [], undefined, { inWorld: false }),
    { message: 'The world closed while waiting in the dugout' });
  await assert.rejects(verifyDugoutOpening([40_154, 40_155], () => [], undefined, { health: 18 }),
    /dugout did not keep the player safe/);
  await assert.rejects(verifyDugoutOpening([40_154, 40_155], () => [], undefined, { inWorld: false, dead: true }),
    /dugout did not keep the player safe/);
});

test('FymM0x: keep the lid on while a hidden mob is closing on the dugout at dawn', async () => {
  const distances = new Map([[23_912, 15.1], [23_962, 13], [24_012, 9.6], [24_062, 4.9], [24_112, 8.3]]);
  await verifyDugoutOpening([...distances.keys()], tick => [
    { id: 4478, type: 'minecraft:creeper', distance: distances.get(tick), lineOfSight: false },
  ]);
});

test('a distant mob appearing at dawn does not inherit another mob’s approach', async () => {
  await verifyDugoutOpening([23_962, 24_012], tick => [
    { id: tick, type: 'minecraft:zombie', distance: tick < 24_000 ? 13 : 9.6, lineOfSight: false },
  ]);
});

test('eKICcJ: cover the shaft with dirt picked up on the way down instead of spending bed planks', async () => {
  await verifyDugoutOpening([23_962, 24_012], () => [], undefined, { collectDirt: true, planks: 3 });
});

test('2oTkK3: wait for a hidden creeper to clear the exit stairs even when the shaft is safe', async () => {
  const creeper = { id: 984, type: 'minecraft:creeper', distance: 7.9, lineOfSight: false };
  const offset = Math.sqrt(creeper.distance ** 2 - 3 ** 2);
  // The fixture climbs east. Keep the same range from the floor on both sides.
  await verifyDugoutOpening([23_977, 24_027, 24_327], () => [creeper],
    tick => [{ ...creeper, pos: [53.5 + (tick === 24_027 ? offset : -offset), 70, 1.5] }]);
});

function waitForSafeDugoutExit(ticks, distance, lineOfSight = false) {
  return verifyDugoutOpening(ticks, tick => tick < ticks.at(-1)
    ? [{ type: 'minecraft:skeleton', distance: distance(tick), lineOfSight }] : []);
}

test('7SeUS0: light the sealed dugout once when the zombie clears, then exit at dawn', async () => {
  const zombie = { type: 'minecraft:zombie', distance: 12.8, lineOfSight: false };
  const lights = await verifyDugoutOpening([17_486, 17_536, 17_586, 24_008],
    tick => tick === 17_486 ? [zombie] : [], undefined, { torches: 32 });
  assert.deepEqual(lights, [{ tick: 17_536, pos: [53, 66, 1], face: 'up' }]);
});

test('Wi7ss9: use a safe night to get stone from the walls without cutting the exit stair', async () => {
  const quarry = { mined: [], cobble: 8 };
  await verifyDugoutOpening([17_486, 17_536, 17_586, 24_008], tick =>
    tick === 17_486 ? [{ type: 'minecraft:zombie', distance: 9 }] : [], undefined, { quarry, collectDirt: true });
  assert.deepEqual(quarry.mined.map(pos => pos.join(',')).sort(), ['52,67,1', '53,67,0', '53,67,2']);
});

test('lcm5E0: short of stone, step down under the lid and still climb out at dawn', async () => {
  const quarry = { mined: [], steps: [], deep: true };
  await verifyDugoutOpening([17_486, 17_536, 17_586, 24_008], tick =>
    tick === 17_486 ? [{ type: 'minecraft:zombie', distance: 9 }] : [], undefined, { quarry, collectDirt: true });
  assert.equal(quarry.steps[0][1], 66, 'Walk down one step from the y67 floor');
  assert.ok(quarry.mined.length > 3, 'Keep cutting stone below the first floor');
});

test('leave the wall sealed against gaps, liquids and falling blocks, and save the last pick for the stairs', async () => {
  for (const option of [{ unsafe: true }, { damage: 51 }, { cobble: 11 }, { late: true }]) {
    const quarry = { ...option, mined: [] };
    await verifyDugoutOpening([option.late ? 23_995 : 17_486, 24_008], () => [], undefined, { quarry, collectDirt: true });
    assert.deepEqual(quarry.mined, []);
  }
});

test('a sealed scout makes a torch from pocket supplies without spending the bed planks', async () => {
  const night = [17_486, 17_536, 17_586, 24_008];
  const safe = () => [];
  for (const fuel of ['coal', 'charcoal']) {
    const lights = await verifyDugoutOpening(night, safe, undefined, { fuel, sticks: 1 });
    assert.deepEqual(lights, [{ tick: 17_486, pos: [53, 66, 1], face: 'up' }]);
  }
  assert.deepEqual(await verifyDugoutOpening(night, safe, undefined, { fuel: 'coal', planks: 3 }), []);
  assert.deepEqual(await verifyDugoutOpening(night, safe, undefined, { sticks: 1 }), []);
});

test('z3Du5E: stop sprinting inside a sealed shaft and restore evasion on exit or timeout', async () => {
  const reflexes = { evadeCreepers: true };
  const distances = new Map([[23_569, 4], [24_021, 3.6], [24_423, 3.4]]);
  const hidden = tick => {
    assert.equal(reflexes.evadeCreepers, false, 'A sealed shaft has no room to flee');
    return [{ id: 4578, type: 'minecraft:creeper', distance: distances.get(tick), lineOfSight: false }];
  };
  await assert.rejects(verifyDugoutOpening([...distances.keys()], hidden, undefined, { reflexes }),
    /exit stayed unsafe/);
  assert.equal(reflexes.evadeCreepers, true);
  await verifyDugoutOpening([23_569, 24_021, 24_172], tick => tick === 24_172 ? [] : hidden(tick), undefined, { reflexes });
});

test('z3Du5E: leave a guarded roof intact and check the new opening from inside', async () => {
  const ticks = [23_569, 24_021, 24_423];
  const creeper = { id: 4578, type: 'minecraft:creeper', lineOfSight: false };
  const position = [52.53, 70, 2.78];
  const tunnel = { opened: [], walks: [] };
  const threats = () => [{ ...creeper, distance: tunnel.walks.length ? 8.6 : 3.4 }];
  const entities = () => [{ ...creeper, pos: position }];
  await verifyDugoutOpening(ticks, threats, entities, { tunnel, reflexes: { evadeCreepers: true } });
  assert.ok(tunnel.walks.length);
  assert.equal(tunnel.opened.length, 1);
  assert.notEqual(String(tunnel.opened[0]), '53,69,1');

  // The mob follows the scout to the new opening while the passage is being dug.
  tunnel.opened.length = tunnel.walks.length = 0;
  tunnel.start = ticks.at(-1);
  await assert.rejects(verifyDugoutOpening([...ticks, 24_824], () => [{ ...creeper, distance: 3.4 }], () => [
    { ...creeper, pos: tunnel.walks.length ? tunnel.walks.at(-1).map((v, i) => v + (i === 1 ? 3 : 0.5)) : position },
  ], { tunnel }), /exit stayed unsafe/);
  assert.ok(tunnel.walks.length);
  assert.deepEqual(tunnel.opened, []);

  tunnel.walks.length = 0;
  await assert.rejects(verifyDugoutOpening(ticks, threats, () => tunnel.walks.length ? [] : entities(), { tunnel }),
    /Could not confirm the new stairs/);
  assert.deepEqual(tunnel.opened, []);
});

test('MCBDRk: tunnel through a solid mud bank when a skeleton guards the roof', async () => {
  const tunnel = { mud: true, opened: [], walks: [] };
  const mob = { id: 321, type: 'minecraft:skeleton', lineOfSight: false };
  await verifyDugoutOpening([23_569, 24_021, 24_423],
    () => [{ ...mob, distance: tunnel.walks.length ? 8.6 : 3.4 }],
    () => [{ ...mob, pos: [52.53, 70, 2.78] }], { tunnel });
  assert.ok(tunnel.walks.some(([x]) => x >= 58));
  assert.equal(tunnel.opened.length, 1);
  assert.ok(tunnel.opened[0][0] >= 58);
});

test('MgbwrA: take one step down to keep the roof as the hillside drops away', async () => {
  const tunnel = { lower: true, opened: [], walks: [] };
  const creeper = { id: 5248, type: 'minecraft:creeper', lineOfSight: false };
  await verifyDugoutOpening([23_569, 24_021, 24_423],
    () => [{ ...creeper, distance: tunnel.walks.length ? 8.6 : 3.4 }],
    () => [{ ...creeper, pos: [52.53, 70, 2.78] }], { tunnel, reflexes: { evadeCreepers: true } });
  assert.deepEqual(tunnel.walks[0], [54, 66, 1]);
  assert.deepEqual(tunnel.opened, [[59, 68, 1]]);
});

test('a descending tunnel still needs a solid roof, floor and walls at the first drop', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  const terrain = [];
  for (let x = 0; x <= 12; x++) for (let z = -1; z <= 1; z++) {
    for (let y = 66; y <= (x < 3 ? 70 : 69); y++) terrain.push(cell(x, y, z, 'dirt'));
  }
  const plan = cells => planCoveredExit(cells, [0, 68, 0], [[0.5, 71, 0.5]]);
  assert.deepEqual(plan(terrain)?.floor, [8, 67, 0]);
  for (const [x, y, z] of [[1, 70, 0], [1, 69, 1], [1, 66, 0], [1, 67, -1], [2, 69, 0]]) {
    const gap = terrain.filter(c => c.x !== x || c.y !== y || c.z !== z);
    assert.equal(plan(gap), null);
    assert.equal(plan([...gap, cell(x, y, z, 'water')]), null);
  }
});

test('the covered exit checks other stairs at the same opening before digging farther', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  const cells = [];
  for (let x = -5; x <= -1; x++) for (let z = -126; z <= -114; z++) {
    for (let y = 62; y <= 65; y++) cells.push(cell(x, y, z, 'dirt'));
  }
  const plan = planCoveredExit(cells, [-3, 63, -115], [[-3.47, 66, -113.22]]);
  assert.deepEqual(plan.floor, [-3, 63, -121]);
  assert.deepEqual(plan.exit.map(step => step.landing), [[-3, 64, -122], [-3, 65, -123], [-3, 66, -124]]);
});

test('kuGRiP: give a newly guarded exit time to clear after reaching it under cover', async () => {
  const tunnel = { start: 24_423, lower: true, opened: [], walks: [] };
  const creeper = { id: 4578, type: 'minecraft:creeper', lineOfSight: false };
  const threats = tick => tick === 24_473 ? [] : [{ ...creeper, distance: tunnel.walks.length ? 5.9 : 6.2 }];
  await verifyDugoutOpening([23_569, 24_021, 24_423, 24_473], threats,
    () => [{ ...creeper, pos: [52.53, 70, 2.78] }], { tunnel, reflexes: { evadeCreepers: true } });
  assert.ok(tunnel.walks.length);
  assert.equal(tunnel.opened.length, 1);
});

test('1109xJ: a mob following the tunnel can leave a safe exit a few steps farther on', async () => {
  const tunnel = { start: 24_423, opened: [], walks: [] };
  const creeper = { id: 76, type: 'minecraft:creeper', lineOfSight: false };
  const hazard = () => tunnel.walks.length ? 53.4 : 50.4;
  const threats = () => [{ ...creeper, distance: Math.hypot(53.5 + tunnel.walks.length - hazard(), 3) }];
  await verifyDugoutOpening([23_569, 24_021, 24_423, 24_824], threats,
    () => [{ ...creeper, pos: [hazard(), 70, 1.5] }], { tunnel, reflexes: { evadeCreepers: true } });
  assert.equal(tunnel.walks.length, 7);
  assert.deepEqual(tunnel.opened, [[60, 69, 1]]);
});

test('B1p6LD: take another covered passage when a creeper guards the first six steps', async () => {
  const tunnel = { start: 24_423, opened: [], walks: [], end: 72 };
  const creeper = { id: 3323, type: 'minecraft:creeper', lineOfSight: false };
  // The creeper follows six blocks across the roof, then stays over the new shaft.
  const hazard = () => tunnel.walks.length ? 59.4 : 51.6;
  const threats = () => [{ ...creeper, distance: Math.hypot(53.5 + tunnel.walks.length - hazard(), 3) }];
  await verifyDugoutOpening([23_569, 24_021, 24_423, 24_824], threats,
    () => [{ ...creeper, pos: [hazard(), 70, 1.5] }], { tunnel, reflexes: { evadeCreepers: true } });
  assert.equal(tunnel.walks.length, 13);
  assert.deepEqual(tunnel.opened, [[66, 69, 1]]);
});

test('joB9Ti: a mob far beneath solid flooring does not guard the dugout stairs', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  const terrain = [];
  for (let x = 61; x <= 63; x++) for (let z = -10; z <= 3; z++) {
    for (let y = 75; y < 80; y++) {
      if (x === 62 && z === -9 && (y === 77 || y === 78)) continue;
      terrain.push(cell(x, y, z, 'dirt'));
    }
  }
  const lidGuard = [62.65, 80, -9.22];
  const exit = (y, cells = terrain) => planCoveredExit(cells, [62, 77, -9], [lidGuard, [59.77, y, -1.74]]);
  const route = exit(56);
  assert.deepEqual(route?.floor, [62, 77, -2]);
  assert.ok(route.exit.every(({ landing }) => landing[2] > -2));
  assert.equal(exit(77), null, 'A mob at the tunnel level still guards the exit');
  assert.equal(exit(80), null, 'A mob on the roof still guards the exit');
  assert.equal(exit(61), null, 'Keep the full sixteen-block warning range');
  assert.equal(exit(56, terrain.filter(c => c.y !== 75)), null, 'Do not assume the unobserved lower layer is solid');
});

test('5tnyGn: turn under a solid roof when the only clear steps are off the straight line', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  // A pillager is on the lid. The west edge loses a wall at roof height.
  const terrain = [];
  for (let x = -10; x <= 0; x++) for (let z = -1; z <= 4; z++) {
    for (let y = 79; y <= 82; y++) {
      if (x === 0 && z === 0 && (y === 80 || y === 81)) continue;
      if (z === -1 && x <= -7 && y === 82) continue;
      terrain.push(cell(x, y, z, 'dirt'));
    }
  }
  const plan = (cells, dug = 0) => planCoveredExit(cells, [0, 80, 0], [[0.54, 83, 0.81]], dug);
  const route = plan(terrain);
  assert.deepEqual(route?.floor, [-7, 80, 1]);
  assert.equal(route.passage.length, 8);
  assert.ok(route.exit.every(({ landing: [x, , z] }) => !route.passage.some(([px, , pz]) => x === px && z === pz)));
  assert.equal(route.passagesDug, 1);
  const second = plan(terrain, route.passagesDug);
  assert.equal(second.passagesDug, 2);
  assert.equal(plan(terrain, second.passagesDug), null, 'a bend does not renew the digging budget');
  for (const gap of ['-4,82,0', '-4,81,0', '-4,79,0']) {
    const missing = terrain.filter(c => String([c.x, c.y, c.z]) !== gap && String([c.x, c.y, c.z]) !== gap.replace(/0$/, '1'));
    assert.equal(plan(missing), null, 'the corner still needs a dry, enclosed passage');
  }
});

test('a covered stair cannot stand on the passage the scout just dug', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  const bank = [];
  for (let x = -9; x <= 0; x++) for (let z = -1; z <= 1; z++) {
    for (let y = -1; y <= 2; y++) {
      // The roof has a thin edge. The first enclosed shaft is six steps west.
      if (y === 2 && z === 1 && x >= -5) continue;
      if (x === 0 && z === 0 && y >= 0) continue;
      bank.push(cell(x, y, z, 'dirt'));
    }
  }
  const plan = cells => planCoveredExit(cells, [0, 0, 0], [[4.8, 3, 0.5]]);
  assert.deepEqual(plan(bank).exit[0].landing, [-7, 1, 0]);
  assert.equal(plan(bank.filter(c => c.x !== -8 || c.y !== 1 || c.z !== 0)), null);
});

test('the covered exit needs a continuous roof, floor and dry walls, and clear stairs', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  const terrain = [];
  for (let x = -1; x <= 12; x++) for (let z = -1; z <= 1; z++) {
    for (let y = 62; y <= 65; y++) terrain.push(cell(x, y, z, 'dirt'));
  }
  const plan = (cells, ...others) => planCoveredExit(cells, [0, 63, 0], [[0.5, 66, 0.5], ...others]);
  assert.deepEqual(plan(terrain).floor, [8, 63, 0]);
  // 2OPDPl: the same badlands rock that seals the first shaft also holds a covered way out.
  for (const ground of ['mud', 'terracotta', 'yellow_terracotta', 'sandstone', 'red_sandstone']) {
    const bank = terrain.map(({ x, y, z }) => cell(x, y, z, ground));
    assert.deepEqual(plan(bank)?.floor, [8, 63, 0], ground);
    for (const block of ['water', 'mangrove_roots', 'muddy_mangrove_roots']) {
      const wall = bank.map(c => c.x === 3 && c.y === 64 && c.z === 1 ? cell(3, 64, 1, block) : c);
      assert.equal(plan(wall), null, block);
    }
    // syBHZc: a gravel side wall resting on solid rock stays put. Leave its support and the roof intact.
    for (const block of ['gravel', 'sand', 'red_sand']) {
      const wall = bank.map(c => c.x === 3 && c.y === 64 && c.z === 1 ? cell(3, 64, 1, block) : c);
      assert.deepEqual(plan(wall)?.floor, [8, 63, 0], block);
      assert.equal(plan(wall.filter(c => c.x !== 3 || c.y !== 63 || c.z !== 1)), null);
      for (const [y, z] of [[64, 0], [65, 0], [62, 0]]) {
        const unsafe = bank.map(c => c.x === 3 && c.y === y && c.z === z ? cell(3, y, z, block) : c);
        assert.equal(plan(unsafe), null, 'keep falling blocks out of the cut, roof and floor');
      }
    }
  }
  assert.equal(planCoveredExit(terrain, [0, 63, 0], [[0.5, 66, 0.5]], 2), null,
    'A mob following the player does not get a third passage');
  for (const [x, y, z] of [[2, 65, 0], [4, 62, 0], [6, 64, 1], [5, 63, -1]]) {
    const gap = terrain.filter(c => c.x !== x || c.y !== y || c.z !== z);
    assert.equal(plan(gap), null);
    assert.equal(plan([...gap, cell(x, y, z, 'water')]), null);
  }
  assert.equal(plan(terrain, [16.5, 66, 0.5]), null, 'Stairs climb back within seven blocks');
});

async function verifyDugoutOpening(ticks, threatsAt, entitiesAt = () => [], {
    collectDirt = false, torches = 0, fuel, sticks = 0, planks = 5, sword = false, reflexes = {}, tunnel, quarry,
    ...finalObservation
  } = {}) {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const terrain = new Map();
  for (let x = 49; x <= 57; x++) {
    for (let z = -3; z <= 5; z++) {
      const surface = x <= 50 ? 69 : 70;
      for (let y = 65; y < surface; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'dirt'));
    }
  }
  if (tunnel) {
    for (let x = 58; x <= (tunnel.end ?? 65); x++) for (let z = 0; z <= 2; z++) {
      for (let y = 65; y < 70; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'dirt'));
    }
  }
  if (tunnel?.mud) {
    for (const c of terrain.values()) if (c.x >= 56 && c.y < 69) c.b = 'minecraft:mud';
  }
  if (tunnel?.lower) {
    for (const [key, c] of terrain) if (c.x >= 56 && c.y === 69) terrain.delete(key);
  }
  const cap = '53,69,1';
  const plank = { id: 'minecraft:oak_planks', count: planks, slot: 8 };
  const slots = [plank];
  if (quarry) {
    slots.push({ id: 'minecraft:wooden_pickaxe', count: 1, slot: 5, maxDamage: 59, damage: quarry.damage ?? 0 });
    slots.push({ id: 'minecraft:cobblestone', count: quarry.cobble ?? 0, slot: 6 });
    for (const [x, z] of [[53, 0], [53, 2], [52, 1], [54, 1]]) terrain.set(String([x, 67, z]), cell(x, 67, z, 'stone'));
    if (quarry.unsafe) {
      terrain.delete('53,67,-1');
      terrain.set('53,67,3', cell(53, 67, 3, 'water'));
      terrain.set('52,68,1', cell(52, 68, 1, 'gravel'));
    }
  }
  if (quarry?.deep) {
    for (let x = 49; x <= 57; x++) for (let z = -3; z <= 5; z++) for (let y = 61; y < 67; y++) {
      terrain.set(String([x, y, z]), cell(x, y, z, 'stone'));
    }
  }
  if (fuel) slots.push({ id: 'minecraft:' + fuel, count: 1, slot: 1 });
  if (sticks) slots.push({ id: 'minecraft:stick', count: sticks, slot: 2 });
  if (torches) slots.push({ id: 'minecraft:torch', count: torches, slot: 4 });
  if (sword) slots.push({ id: 'minecraft:wooden_sword', count: 1, slot: 7 });
  const lights = [];
  let mainHand = plank;
  const player = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: 53.50109352789152, y: 70, z: 1.583436191560793 } };
  let aim;
  let sealed = false;
  let poll = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes':
        assert.ok(sealed);
        return Object.assign(reflexes, args);
      case 'get_entities': return { entities: entitiesAt(ticks[poll]) };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'get_inventory': return { slots, mainHand };
      case 'select_slot': mainHand = slots.find(item => item.slot === args.slot) ?? { id: 'minecraft:air' }; return { mainHand };
      case 'craft':
        assert.ok(sealed && fuel && sticks > 0);
        assert.deepEqual(args, { item: 'minecraft:torch', count: 4 });
        slots.push({ id: args.item, count: args.count, slot: 4 });
        return { success: true };
      case 'interact_block':
        assert.ok(sealed);
        assert.equal(mainHand.id, 'minecraft:torch');
        lights.push({ tick: ticks[poll], ...args });
        terrain.set('53,67,1', cell(53, 67, 1, 'torch'));
        return { success: true };
      case 'look': aim = args.at; return {};
      case 'observe': {
        const gameTime = sealed ? ticks[Math.min(poll, ticks.length - 1)] : 10_627;
        if (sealed && gameTime === ticks.at(-1) && Object.keys(finalObservation).length) return { ...player, ...finalObservation };
        const block = terrain.get(String(aim));
        return { ...player, gameTime, timeOfDay: gameTime % 24_000,
          threats: sealed ? threatsAt(gameTime) : [],
          crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block': {
        const broken = terrain.get(String(args.pos))?.b;
        assert.ok(terrain.delete(String(args.pos)));
        if (sealed) {
          if (quarry && String(args.pos) !== cap) {
            quarry.mined.push(args.pos);
            assert.equal(ticks[poll], 17_536);
            assert.ok(terrain.has(cap));
            if (broken === 'minecraft:stone') {
              assert.equal(mainHand.id, 'minecraft:wooden_pickaxe');
              slots.find(item => item.slot === 6).count++;
            }
            return { broken: true };
          }
          if (tunnel) {
            assert.ok(terrain.has(cap), 'Keep the old roof closed');
            if (!tunnel.walks.length) assert.equal(ticks[poll], tunnel.start ?? ticks.at(-1), 'Wait before tunneling');
            if (args.pos[1] < (tunnel.lower && args.pos[0] >= 56 ? 68 : 69)) return { broken: true };
            tunnel.opened.push(args.pos);
          } else assert.equal(String(args.pos), cap);
          assert.notEqual(reflexes.evadeCreepers, false, 'Restore evasion before lifting the lid');
          assert.equal(ticks[poll], ticks.at(-1), 'Open the cap after a fresh dawn check clears the threat');
          sealed = false;
        } else if (args.pos[0] === 53 && args.pos[2] === 1) {
          player.position.y = args.pos[1];
          if (collectDirt && String(args.pos) === cap) {
            slots.push({ id: 'minecraft:dirt', count: 1, slot: 3 });
          }
        }
        return { broken: true };
      }
      case 'place_block':
        assert.equal(String(args.pos), cap);
        assert.equal(mainHand.id, collectDirt ? 'minecraft:dirt' : plank.id);
        terrain.set(cap, cell(...args.pos, mainHand.id.slice('minecraft:'.length)));
        sealed = true;
        return { blockAtPos: mainHand.id };
      case 'go_to':
        if (sealed) (quarry?.steps ?? tunnel.walks).push(args.pos);
        const [x, y, z] = args.pos;
        const mud = terrain.get(String([x, y - 1, z]))?.b === 'minecraft:mud';
        player.position = { x: x + 0.5, y: mud ? y - 0.125 : y, z: z + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player, {
    waitThroughNight: true,
    wait: async ms => { if (ms === 2_500) assert.ok(++poll < ticks.length); },
  }), true);
  assert.equal(player.position.y, tunnel?.lower ? 69 : 70);
  return lights;
}

test('a dugout stair still works after snow falls away with its support', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const surface = [-29, 70, -29];
  const unsupportedSnow = [-28, 70, -29];
  const terrain = new Map([[String(unsupportedSnow), cell(...unsupportedSnow, 'snow')]]);
  for (let x = -33; x <= -25; x++) {
    for (let z = -33; z <= -25; z++) {
      for (let y = 65; y < 70; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'dirt'));
    }
  }
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 100,
    position: { x: -28.5, y: 70, z: -28.5 } };
  const walks = [];
  let aim;
  let covered = false;
  let checkedSnow = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        if (args.size.every(side => side === 1)) {
          if (String(args.center) === String([-29, 69, -29])) return { cells: [cell(...args.center, 'dirt')] }; // intact roof
          assert.deepEqual(args.center, unsupportedSnow);
          checkedSnow = true;
          return { cells: [] };
        }
        return { cells: [...terrain.values()] };
      case 'get_inventory': return { mainHand: { id: 'minecraft:dirt' },
        slots: [{ id: 'minecraft:dirt', count: 4, slot: 0 }] };
      case 'select_slot': return { mainHand: { id: 'minecraft:dirt' } };
      case 'look': aim = args.at; return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block': {
        const [x, y, z] = args.pos;
        assert.ok(terrain.delete(String(args.pos)));
        if (!covered && x === surface[0] && z === surface[2]) player.position.y = y;
        if (String(args.pos) === '-28,69,-29') terrain.delete(String(unsupportedSnow));
        return { broken: true };
      }
      case 'place_block':
        covered = true;
        terrain.set(String(args.pos), cell(...args.pos, 'dirt'));
        return { blockAtPos: 'minecraft:dirt' };
      case 'go_to':
        walks.push(args.pos);
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.equal(checkedSnow, true);
  assert.deepEqual(walks, [[-28, 68, -29], [-27, 69, -29], [-26, 70, -29]]);
});

test('eKkBje: a dugout exit aims below the block center at a supported snow layer', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const snow = [16, 79, 195];
  const terrain = new Map([[String(snow), cell(...snow, 'snow')]]);
  for (let x = 9; x <= 17; x++) {
    for (let z = 191; z <= 199; z++) {
      for (let y = 74; y < 79; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'snow_block'));
    }
  }
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 100,
    position: { x: 13.5, y: 79, z: 195.5 } };
  const walks = [];
  let aim;
  let covered = false;
  let aimedLow = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        return { cells: args.size.every(side => side === 1)
          ? [terrain.get(String(args.center))].filter(Boolean) : [...terrain.values()] };
      case 'get_inventory':
        return { mainHand: { id: 'minecraft:dirt' }, slots: [{ id: 'minecraft:dirt', count: 4, slot: 0 }] };
      case 'select_slot': return { mainHand: { id: 'minecraft:dirt' } };
      case 'look':
        if (args.at) {
          aim = String(args.at) === String(snow) ? [17, 79, 195] : args.at;
        } else {
          assert.equal(player.position.y, 78, 'Aim from the last confirmed step');
          assert.ok(args.pitch > 20 && args.pitch < 40, 'Aim at the shallow layer beneath the block center');
          aimedLow = true;
          aim = snow;
        }
        return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block': {
        assert.ok(terrain.delete(String(args.pos)));
        if (!covered && args.pos[0] === 13 && args.pos[2] === 195) player.position.y = args.pos[1];
        return { broken: true };
      }
      case 'place_block':
        covered = true;
        terrain.set(String(args.pos), cell(...args.pos, 'dirt'));
        return { blockAtPos: 'minecraft:dirt' };
      case 'go_to':
        walks.push(args.pos);
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.ok(aimedLow);
  assert.deepEqual(walks, [[14, 77, 195], [15, 78, 195], snow]);
});

test('FoRB4Y: regain footing after a hit interrupts the low cut on the final stair', async () => {
  const { leaveEmergencyDugout } = await import('./expedition-home.mjs');
  const floor = [153, 120, -234], cap = [153, 122, -234], snow = [156, 123, -234];
  const exit = [[154, 121, -234], [155, 122, -234], snow].map(landing =>
    ({ landing, clear: landing === snow ? [snow] : [] }));
  let position = { x: 153.566, y: 120, z: -233.55 }, aim, cuts = 0, samples = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return {};
      case 'get_inventory': return { slots: [] };
      case 'get_blocks':
        if (String(args.center) === String(cap)) return { cells: [cell(...cap, 'dirt')] }; // intact roof
        assert.deepEqual(args.center, snow);
        return { cells: [cell(...snow, 'snow')] };
      case 'look':
        aim = args.at ?? snow;
        if (!args.at) assert.ok(Math.abs(args.pitch - (cuts ? 29.69 : 31.24)) < 0.1, 'Aim from the current stance');
        else if (String(aim) === String(snow)) aim = undefined;
        return {};
      case 'observe': {
        if (cuts === 1) {
          // Tick 24259 looked grounded, 24261 was airborne and the save at 24271 confirmed the landing.
          if (++samples === 2) position = { x: 155.559, y: 122.466, z: -233.501 };
          if (samples === 3) position = { x: 155.522, y: 122, z: -233.501 };
        }
        const crosshair = aim ? { type: 'block', pos: aim, block: aim === snow ? 'minecraft:snow' : 'minecraft:dirt' }
          : { type: 'miss' };
        return { inWorld: true, timeOfDay: 259, health: cuts ? 16 : 20, onGround: samples !== 2, position, crosshair,
          threats: cuts ? [{ type: 'minecraft:skeleton', distance: 13.1, lineOfSight: true }] : [] };
      }
      case 'break_block':
        if (String(args.pos) === String(cap)) return { broken: true };
        assert.deepEqual(args.pos, snow);
        if (++cuts === 1) return { broken: false, block: 'minecraft:snow', ticks: 1,
          reason: 'interrupted: took damage from unknown (fall, projectile or effect) (health 16.0)' };
        assert.ok(samples >= 5, 'Wait through knockback and confirm the player has settled');
        return { broken: true };
      case 'go_to':
        if (String(args.pos) === String(snow)) assert.equal(cuts, 2);
        position = { x: args.pos[0] + 0.581, y: args.pos[1], z: -233.501 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await leaveEmergencyDugout(action, { floor, cap, exit }, { wait: async () => {} }), true);
  assert.equal(position.y, 123);
});

test('5an3dS, nQkTZ1: recheck a guarded exit from the dugout floor without waiting another night', async () => {
  const { leaveEmergencyDugout } = await import('./expedition-home.mjs');
  for (const interruption of ['cut', 'climb']) {
    const floor = [176, 84, 178], cap = [176, 86, 178];
    const first = [176, 85, 179], last = [176, 86, 180];
    const plan = { floor, cap, exit: [{ landing: first, clear: [] }, { landing: last, clear: [last] }] };
    const solid = new Set([String(cap), String(last)]);
    const walks = [];
    let at = floor, aim, threat, interrupted = false, time = 23_990, dawnWaits = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'set_reflexes': return { evadeCreepers: false };
        case 'get_entities': return { entities: [] };
        case 'get_blocks': return { cells: solid.has(String(args.center)) ? [cell(...args.center, 'dirt')] : [] };
        case 'get_inventory': return { slots: [] };
        case 'look': aim = args.at; return {};
        case 'observe': return { inWorld: true, onGround: true, health: 20, gameTime: time, timeOfDay: time % 24_000,
          position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 }, threats: threat ? [threat] : [],
          crosshair: solid.has(String(aim)) ? { type: 'block', pos: aim, block: 'minecraft:dirt' } : { type: 'miss' } };
        case 'break_block':
          if (interruption === 'cut' && String(args.pos) === String(last) && !interrupted) {
            interrupted = true;
            threat = { type: 'minecraft:pillager', distance: 3.1, lineOfSight: true };
            return { broken: false, reason: 'interrupted: defending against minecraft:pillager' };
          }
          assert.ok(solid.delete(String(args.pos)), 'only mine an intact block');
          return { broken: true };
        case 'go_to':
          walks.push(args.pos);
          if (interruption === 'climb' && String(args.pos) === String(last) && !interrupted) {
            interrupted = true;
            threat = { type: 'minecraft:creeper', distance: 4, lineOfSight: true };
            at = floor;
            return { arrived: false, reason: 'backed away from a creeper' };
          }
          at = args.pos;
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    const wait = async ms => {
      time += Math.ceil(ms / 50);
      if (ms !== 2_500 || !interrupted) return;
      assert.deepEqual(at, floor);
      assert.equal(++dawnWaits, 1, 'resume once the mob clears at dawn');
      threat = undefined;
    };
    assert.equal(await leaveEmergencyDugout(action, plan, { waitThroughNight: true, wait }), true);
    assert.equal(dawnWaits, 1);
    assert.deepEqual(walks, interruption === 'cut' ? [first, floor, first, last] : [first, last, first, last]);
  }
});

test('9BP11D: a creeper retreat that lands on the cut stair can finish the dugout exit', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const terrain = new Map([['-119,64,-32', cell(-119, 64, -32, 'birch_log')]]);
  for (let x = -124; x <= -116; x++) {
    for (let z = -36; z <= -28; z++) {
      for (let y = 60; y <= 63; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'dirt'));
    }
  }
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 37,
    position: { x: -119.5, y: 64, z: -31.5 } };
  const walks = [];
  let aim;
  let capped = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'get_inventory': return { mainHand: { id: 'minecraft:birch_planks' },
        slots: [{ id: 'minecraft:birch_planks', count: 5, slot: 8 }] };
      case 'select_slot': return { mainHand: { id: 'minecraft:birch_planks' } };
      case 'look': aim = args.at; return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block':
        assert.ok(terrain.delete(String(args.pos)));
        if (!capped) player.position.y = args.pos[1];
        return { broken: true };
      case 'place_block':
        capped = true;
        terrain.set(String(args.pos), cell(...args.pos, 'birch_planks'));
        return { blockAtPos: 'minecraft:birch_planks' };
      case 'go_to':
        walks.push(args.pos);
        if (walks.length === 1) {
          assert.deepEqual(args.pos, [-120, 62, -31]);
          player.position = { x: -119.46, y: 62, z: -30.65 };
          return { arrived: false, reason: 'backed away from a creeper' };
        }
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.deepEqual(walks, [[-120, 62, -31], [-120, 63, -30], [-120, 64, -29]]);
});

test('fLZ65S: finish a dugout exit on the surface where the retreat actually stops', async () => {
  await checkSurfaceRetreat();
});

test('3Cd4Zx: resume scouting on a safe landing before the pursuing mob closes the gap', async () => {
  await checkSurfaceRetreat(true);
});

test('kdIMVE: a retreat from the second stair can reach the surface under a tree', async () => {
  await checkSurfaceRetreat(true, 'dark_oak_log');
  await assert.rejects(checkSurfaceRetreat(true, 'stone'), /Could not climb the emergency exit stair/);
});

test('mbF0Fl: a hit on the final jump still allows a safe landing, but further damage stops the exit', async () => {
  await checkSurfaceRetreat(false, undefined, { hit: 16, landed: 16 });
  await assert.rejects(checkSurfaceRetreat(false, undefined, { hit: 16, landed: 12 }), /Could not climb/);
  await assert.rejects(checkSurfaceRetreat(false, undefined, { hit: 6, landed: 6 }), /Could not climb/);
});

test('BaeqCs: a retreat onto the edge of a dry bank counts only while the feet overlap it', async () => {
  await checkSurfaceRetreat(true, undefined, undefined, 0.172);
  await assert.rejects(checkSurfaceRetreat(true, undefined, undefined, 0.35), /Could not climb/);
});

async function checkSurfaceRetreat(pursued = false, roof, damage, overhang) {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const surface = [-16, 71, -66];
  const exit = roof ? [-14, 70, -66] : [-13, 71, -66];
  const actualLanding = [-10, roof ? 70 : 72, -67];
  const terrain = new Map();
  for (let x = -20; x <= -9; x++) {
    for (let z = -70; z <= -62; z++) {
      const grassY = x > surface[0] ? 71 : 70;
      for (let y = 67; y <= grassY; y++) {
        terrain.set(String([x, y, z]), cell(x, y, z, y === grassY ? 'grass_block' : y === 67 ? 'stone' : 'dirt'));
      }
    }
  }
  if (roof) {
    for (let y = 69; y <= 73; y++) {
      const pos = [-10, y, -67];
      if (y === 70 || y === 71) terrain.delete(String(pos));
      else terrain.set(String(pos), cell(...pos, y === 69 ? 'grass_block' : roof));
    }
  }
  terrain.set(String(surface), cell(...surface, 'snow'));
  if (overhang) terrain.delete('-10,71,-67');
  const plank = { id: 'minecraft:spruce_planks', count: 5, slot: 8 };
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 412,
    position: { x: -15.5, y: 71, z: -65.5 } };
  // The native retreat may have nearly finished before control comes back.
  const retreat = pursued ? [
    [-10.042, 72, -66.294, true, 1],
    [-9.893, 72, -66.333, true, 0],
    [-9.869, 72, -66.339, true, 0],
  ] : [
    [-13.281, 71.001, -65.515, false, 22],
    [-13.095, 71.252, -65.575, false, 19],
    [-12.752, 71, -65.673, true, 16],
    [-12.300, 71.420, -65.700, false, 14],
    [-12.239, 72.166, -65.716, false, 11],
    [-11.996, 72.177, -65.780, false, 8],
    [-11.752, 72, -65.844, true, 6],
    [-10.994, 72, -66.043, true, 3],
    [-10.728, 72, -66.113, true, 2],
    [-10.042, 72, -66.294, true, 0],
    [-9.893, 72, -66.333, true, 0],
    [-9.869, 72, -66.339, true, 0],
  ];
  let aim;
  let capped = false;
  let fleeing = false;
  let sample = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        if (fleeing) {
          assert.deepEqual(args.center, [actualLanding[0], actualLanding[1] + 1, actualLanding[2]]);
          assert.ok(sample >= retreat.length, 'Survey after the retreat and its drift stop');
        }
        return { cells: [...terrain.values()].filter(({ x, y, z }) =>
          [x, y, z].every((value, axis) => Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'get_inventory': return { slots: [plank], mainHand: plank };
      case 'select_slot': return { mainHand: plank };
      case 'look': aim = args.at; return {};
      case 'observe': {
        if (fleeing) {
          const [x, y, z, onGround, moveTicksLeft] = retreat[Math.min(sample++, retreat.length - 1)];
          if (damage) player.health = onGround ? damage.landed : damage.hit;
          const threats = pursued ? [{ type: 'minecraft:creeper', distance: sample <= 7 ? 7.5 : 5.7 }] : [];
          const position = overhang ? { x: -9.435, y, z: -66 - overhang } : { x, y: roof ? 70 : y, z };
          return { ...player, position, onGround, agent: { moveTicksLeft }, threats };
        }
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block':
        assert.ok(terrain.delete(String(args.pos)));
        if (!capped) player.position.y = args.pos[1];
        return { broken: true };
      case 'place_block':
        capped = true;
        terrain.set(String(args.pos), cell(...args.pos, 'spruce_planks'));
        return { blockAtPos: plank.id };
      case 'go_to': {
        const [x, y, z] = args.pos;
        if (String(args.pos) === String(exit)) {
          fleeing = true;
          if (damage) return { arrived: false, reason: 'interrupted: took damage from unknown',
            player: { onGround: false, health: damage.hit } };
          return { arrived: false, reason: 'backed away from a creeper' };
        }
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
}

for (const [label, stopReason] of [
  ['3O6NDe: jump when the walker mistakes the cleared stair support for a wall', 'blocked by minecraft:dirt at 924,84,90 (feet); break it or go around'],
  // 1XqqH5: the last stair on a snowy bank ended at a ledge; the walker stopped one tick in with "drop of more than 3
  // blocks ahead" while verified footing sat one block below the cut landing. A player simply hops up.
  ['1XqqH5: hop onto the cut stair when the walker mistakes the ledge beyond it for a drop', 'drop of more than 3 blocks ahead, stopped'],
]) test(label, async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const surface = [924, 87, 89];
  const firstStep = [924, 85, 90];
  const support = [924, 84, 90];
  const floorPosition = { x: 924.5250883072592, y: 84, z: 89.50044737078272 };
  const stoppedPosition = { x: 924.5126034812453, y: 84, z: 89.69999998807907 };
  const terrain = new Map();
  for (let x = 921; x <= 927; x++) {
    for (let z = 86; z <= 92; z++) {
      const grassY = x === 927 && z >= 89 ? 85 : 86;
      for (let y = 83; y <= grassY; y++) terrain.set(String([x, y, z]), cell(x, y, z, y === grassY ? 'grass_block' : 'dirt'));
    }
  }
  terrain.set(String(surface), cell(...surface, 'snow'));
  terrain.set('924,87,90', cell(924, 87, 90, 'snow'));
  const stack = { id: 'minecraft:cobblestone', count: 16, slot: 5 };
  const pickaxe = { id: 'minecraft:diamond_pickaxe', count: 1, slot: 8, maxDamage: 1561, damage: 0 };
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 43,
    position: { ...floorPosition, y: surface[1] } };
  let mainHand = stack;
  let aim;
  let capped = false;
  let jumped = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        return { cells: [...terrain.values()].filter(({ x, y, z }) =>
          [x, y, z].every((value, axis) => Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'get_inventory': return { slots: [stack, pickaxe], mainHand };
      case 'select_slot':
        mainHand = args.slot === pickaxe.slot ? pickaxe : stack;
        return { mainHand };
      case 'look': aim = args.at; return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block':
        assert.notDeepEqual(args.pos, support);
        assert.ok(terrain.delete(String(args.pos)));
        if (!capped && args.pos[1] < surface[1]) player.position = { ...floorPosition, y: args.pos[1] };
        if (String(args.pos) === '924,86,90') terrain.delete('924,87,90');
        return { broken: true };
      case 'place_block':
        capped = true;
        terrain.set(String(args.pos), cell(...args.pos, 'cobblestone'));
        return { blockAtPos: stack.id };
      case 'go_to':
        if (String(args.pos) === String(firstStep)) {
          assert.deepEqual(player.position, floorPosition);
          player.position = stoppedPosition;
          return { arrived: false, reason: stopReason };
        }
        assert.ok(jumped, 'Reach the first stair before continuing up');
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      case 'move':
        assert.deepEqual(player.position, stoppedPosition);
        assert.ok(args.forward && args.jump && Math.abs(args.yaw - 0.9025832) < 0.01);
        jumped = true;
        player.position = { x: 924.5, y: 85, z: 90.5 };
        return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.ok(jumped && terrain.has(String(support)));
  assert.deepEqual(player.position, { x: 924.5, y: 87, z: 92.5 });
});

test('the dugout scout checks footing and resumes a stair cut interrupted by combat', async () => {
  await verifyInterruptedDugoutExit(false);
});

test('PSrzMN: finish defending the stair before retrying a cut through the opening', async () => {
  await verifyInterruptedDugoutExit(true);
});

test('FymM0x: let a hop finish before aiming back at the stair instead of the snow above it', async () => {
  await verifyInterruptedDugoutExit('hop');
});

test('SjYfE2: a mob briefly recoiling at the opening has not cleared the stair', async () => {
  await verifyInterruptedDugoutExit('recoil');
});

async function verifyInterruptedDugoutExit(obstruction) {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const cap = [-108, 71, -97];
  const firstStep = [-108, 70, -96];
  const terrain = new Map();
  for (let x = -111; x <= -105; x++) {
    for (let z = -100; z <= -94; z++) {
      for (let y = 68; y <= 71; y++) terrain.set(String([x, y, z]), cell(x, y, z, y === 71 ? 'grass_block' : 'dirt'));
    }
  }
  // The east exit is covered, leaving the stairs toward positive Z as the open route.
  terrain.set('-105,74,-97', cell(-105, 74, -97, 'jungle_log'));
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 48,
    position: { x: -107.5, y: 72, z: -96.5 } };
  const stack = { id: 'minecraft:jungle_planks', count: 5, slot: 8 };
  const walks = [];
  let aim;
  let capped = false;
  let landingSamples = 0;
  let interruptedCut;
  let retriedCut = false;
  let waited = 0;
  let airborne = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        return { cells: args.size.every(side => side === 1)
          ? [terrain.get(String(args.center))].filter(Boolean) : [...terrain.values()] };
      case 'get_inventory': return { mainHand: stack, slots: [stack] };
      case 'select_slot': return { mainHand: stack };
      case 'look':
        if (walks.length === 1) assert.ok(player.onGround && landingSamples >= 3, 'Verify stable footing before cutting again');
        aim = args.at;
        return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        if (walks.length === 1 && landingSamples++ === 1) {
          player.onGround = true;
          player.position = { x: -107.7101336274139, y: 70.1212968405392, z: -95.30000001192093 };
        }
        if (obstruction === 'hop' && walks.length === 1 && landingSamples > 3 && !interruptedCut && block) {
          interruptedCut = aim;
          airborne = 2;
        }
        if (airborne > 0) {
          airborne--;
          return { ...player, onGround: false, position: { ...player.position, y: player.position.y + 1.24 },
            crosshair: { type: 'block', pos: [aim[0], aim[1] + 1, aim[2]], block: 'minecraft:snow' } };
        }
        const threats = obstruction === 'recoil' && interruptedCut && waited < 1_000
          ? [{ type: 'minecraft:zombie', distance: 3.3, lineOfSight: waited !== 375 }]
          : obstruction === true && interruptedCut && waited < 1_000
          ? [{ type: 'minecraft:witch', distance: 1.3, lineOfSight: true }] : [];
        return { ...player, threats, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block':
        if (walks.length === 1 && !interruptedCut) {
          interruptedCut = args.pos;
          if (obstruction) return { broken: false, reason: 'interrupted: defending against minecraft:witch' };
          player.health = 16;
          return { broken: false, reason: 'interrupted: took damage from minecraft:skeleton #3570 (health 16.0)' };
        }
        if (walks.length === 1 && String(args.pos) === String(interruptedCut)) {
          assert.ok(!obstruction || obstruction === 'hop' || waited >= 1_000, 'The opening is still guarded');
          retriedCut = true;
        }
        assert.ok(terrain.delete(String(args.pos)));
        if (!capped) player.position.y = args.pos[1];
        if (String(args.pos) !== String(firstStep)) return { broken: true };
        player.health = 19;
        player.position = { x: -107.50039650380147, y: 69, z: -96.30000001192093 };
        return { broken: false, reason: 'interrupted: took damage from unknown (fall, projectile or effect) (health 19.0)' };
      case 'place_block':
        assert.deepEqual(args.pos, cap);
        capped = true;
        terrain.set(String(cap), cell(...cap, 'jungle_planks'));
        return { blockAtPos: stack.id };
      case 'go_to':
        walks.push(args.pos);
        if (walks.length === 1) {
          assert.deepEqual(args.pos, firstStep);
          player.onGround = false;
          player.position = { x: -107.71645400619776, y: 70.7531999805212, z: -95.30000001192093 };
          return { arrived: true, ticks: 0, player: { onGround: false } };
        }
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const wait = async ms => { if (interruptedCut && !retriedCut) waited += ms; };
  assert.equal(await shelterUnderRangedFire(action, player, { wait }), true);
  assert.ok(retriedCut, 'Finish the interrupted cut from the same stair before moving');
  assert.deepEqual(walks, [firstStep, [-108, 71, -95], [-108, 72, -94]]);
}

test('QJN84z: a shot on the exit stair sends the player back under cover even when the skeleton lost line of sight', async () => {
  const { retreatToDugoutFloor } = await import('./expedition-home.mjs');
  const plan = { floor: [70, 70, 149] };
  const run = async (threat) => {
    let walked = false;
    const action = async (name, args) => {
      if (name === 'observe') return { inWorld: true, onGround: true, health: 10.17, position: { x: 72.35, y: 72, z: 149.5 }, threats: [threat] };
      if (name === 'go_to') { walked = true; assert.deepEqual(args.pos, plan.floor); return { arrived: true }; }
      return {};
    };
    await retreatToDugoutFloor(action, plan, 13.17, async () => {}).catch(() => {});
    return walked;
  };
  assert.equal(await run({ type: 'minecraft:skeleton', distance: 15.8, lineOfSight: false }), true);
  // Not hit and no clear shot: no reason to retreat.
  const unhurt = async () => retreatToDugoutFloor(async n => n === 'observe'
    ? { inWorld: true, onGround: true, health: 20, position: { x: 0, y: 72, z: 0 }, threats: [{ type: 'minecraft:skeleton', distance: 15.8, lineOfSight: false }] } : {}, plan, 13.17, async () => {});
  assert.equal(await unhurt(), false);
});

test('zv5hoF: a creeper 7 blocks off holds the dugout climb, a distant one does not', async () => {
  const { creeperTooCloseToClimb } = await import('./expedition-home.mjs');
  const seen = threats => async () => ({ inWorld: true, dead: false, threats });
  assert.equal(await creeperTooCloseToClimb(seen([{ type: 'minecraft:creeper', distance: 7.1, lineOfSight: false }])), true);
  assert.equal(await creeperTooCloseToClimb(seen([{ type: 'minecraft:creeper', distance: 10 }])), false);
  assert.equal(await creeperTooCloseToClimb(seen([{ type: 'minecraft:spider', distance: 5 }])), false);
});

// C0wb9L: a night wool scout on mesa carried only a table, wool and a wooden pickaxe (real inventory)
// and never dug in. The first terracotta it mines is the roof, so it must start the shaft.
test('a night scout with no dirt or planks digs into mesa and roofs it with the terracotta it mines (C0wb9L)', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const cells = ['orange_terracotta', 'terracotta', 'red_terracotta', 'terracotta'].flatMap((type, layer) =>
    [64, 65, 66].flatMap(z => [493, 494, 495, 496, 497].map(x => cell(x, 92 + layer, z, type))));
  const player = { inWorld: true, onGround: true, health: 20, food: 5, timeOfDay: 15_300, threats: [],
    position: { x: 494.5, y: 96, z: 65.5 } };
  const slots = [{ id: 'minecraft:crafting_table', slot: 1, count: 1 }, { id: 'minecraft:white_wool', slot: 2, count: 2 },
    { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage: 1, maxDamage: 59 }];
  let breaks = 0;
  let aim;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots, mainHand: slots[0] };
      case 'select_slot': return { mainHand: slots[2] };
      case 'look': aim = args.at; return {};
      case 'observe': return { ...player, crosshair: aim && {
        pos: aim, block: cells.find(({ x, y, z }) => String([x, y, z]) === String(aim))?.b } };
      case 'break_block': breaks++; return { broken: false, reason: 'test stops after the first cut' };
      default: assert.fail(name);
    }
  };
  await shelterUnderRangedFire(action, player, { waitThroughNight: true, allowNearbySite: true }).catch(() => {});
  assert.ok(breaks > 0, 'The scout should start the shaft');
});

test('cQCZgR: a skeleton that walks up the dugout stair at 9 HP is fought, then the cut resumes', async () => {
  const { leaveEmergencyDugout } = await import('./expedition-home.mjs');
  const floor = [94, 101, 49], cap = [94, 103, 49];
  const first = [94, 102, 50], last = [94, 103, 51];
  const plan = { floor, cap, exit: [{ landing: first, clear: [first] }, { landing: last, clear: [last] }] };
  const solid = new Set([String(cap), String(first), String(last)]);
  let at = floor, aim, skeleton, struck = 0, cutsAtLast = 0;
  const sword = { slot: 5, id: 'minecraft:wooden_sword', count: 1 };
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_inventory': return { slots: [sword], mainHand: sword };
      case 'select_slot': return { mainHand: sword };
      case 'stop': return {};
      case 'get_blocks': return { cells: solid.has(String(args.center)) ? [cell(...args.center, 'dirt')] : [] };
      case 'get_entities': return { entities: skeleton ? [{ id: 5001, type: 'minecraft:skeleton', health: 6, distance: 1.3 }] : [] };
      case 'look': aim = args.at; return {};
      case 'observe': return { inWorld: true, onGround: true, health: 9, maxHealth: 20, attackStrength: 1, timeOfDay: 11_233,
        mainHand: sword, position: { x: at[0] + 0.46, y: at[1], z: at[2] + 0.72 },
        threats: skeleton ? [{ id: 5001, type: 'minecraft:skeleton', health: 6, distance: 1.3, lineOfSight: true }] : [],
        crosshair: skeleton ? { id: 5001, type: 'entity' } : solid.has(String(aim)) ? { type: 'block', pos: aim, block: 'minecraft:dirt' } : { type: 'miss' } };
      case 'break_block':
        if (String(args.pos) === String(last) && !cutsAtLast++) {
          skeleton = true;
          return { broken: false, reason: 'interrupted: defending against minecraft:skeleton' };
        }
        assert.ok(!skeleton, 'fight the skeleton before cutting again');
        solid.delete(String(args.pos));
        return { broken: true };
      case 'attack_entity': struck++; skeleton = false; return { attackStrength: 0 };
      case 'go_to':
        if (args.entityId) return { arrived: true };
        // The skeleton blocks the retreat back to the floor.
        if (String(args.pos) === String(floor)) return { arrived: false };
        at = args.pos;
        return { arrived: true };
      default: return {};
    }
  };
  const result = await leaveEmergencyDugout(action, { floor, cap, exit: [{ landing: first, clear: [] }, { landing: last, clear: [last] }] },
    { wait: async () => {} }).catch(error => error);
  assert.ok(!(result instanceof Error), String(result));
  assert.ok(struck >= 1);
  assert.equal(cutsAtLast, 2);
});

test('Qhb5ze: a roof that already fell away is not broken again before the climb', async () => {
  const { climbOutOfDugout } = await import('./expedition-home.mjs');
  const calls = [];
  const action = async (name, args) => {
    calls.push(name);
    if (name === 'get_blocks') return { cells: [], stats: { unloadedChunks: 0 } };
    assert.fail(name);
  };
  assert.equal(await climbOutOfDugout(action, { floor: [73, 61, -186], cap: [73, 63, -186], exit: [] }, 20, setTimeout), true);
  assert.deepEqual(calls, ['get_blocks']);
});

test('Ci7xyh: a zombie and skeleton on the top stair are fought before the exit gives up', async () => {
  const { climbOutOfDugout } = await import('./expedition-home.mjs');
  const floor = [219, 92, 528];
  const landing = [219, 93, 529];
  const plan = { floor, cap: [219, 94, 528], exit: [{ landing, clear: [] }] };
  const sword = { id: 'minecraft:wooden_sword', count: 1, slot: 5 };
  const zombie = { id: 3810, type: 'minecraft:zombie', distance: 2.5, health: 20, hostile: true, lineOfSight: true };
  const skeleton = { id: 3430, type: 'minecraft:skeleton', distance: 4.9, health: 20, hostile: true, lineOfSight: true };
  let hurt = true;
  let zombieAlive = true;
  const attacked = [];
  const pos = () => ({ x: 219.5, y: hurt ? 93.8 : 93, z: 529.5 });
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: !hurt, health: hurt ? 12 : 16, position: pos(),
        threats: zombieAlive ? [zombie, skeleton] : [skeleton] };
      case 'get_blocks': return { cells: [], stats: {} };
      case 'get_inventory': return { slots: [sword], mainHand: sword, selectedSlot: 5 };
      case 'get_entities': return { entities: zombieAlive ? [zombie] : [] };
      case 'stop': case 'look': case 'select_slot': case 'set_reflexes': return {};
      case 'attack_entity': attacked.push(args.entityId); zombieAlive = false; hurt = false; return {};
      case 'go_to': return hurt ? { arrived: false, reason: 'interrupted: took damage from minecraft:zombie #3810 (health 12.0)',
        player: { onGround: false, health: 12 } } : { arrived: true };
      default: return {};
    }
  };
  await assert.doesNotReject(climbOutOfDugout(action, plan, 20, setTimeout, { reopened: true }).catch(error => {
    // The mock does not model dugout footing; only the fight-back matters here.
    if (/Could not climb/.test(error.message) && attacked.length) return;
    throw error;
  }));
  assert.deepEqual(attacked, [3810]);
});

test('a dirt dugout steps down under its lid to the stone below (lcm5E0)', async () => {
  const { planShelterStep, dugoutStone } = await import('./expedition-navigation.mjs');
  // The trial's shape: floor at y72 in a grass hill, stone from y70 down, stairs leaving toward +x.
  const terrain = [];
  for (let x = 477; x <= 485; x++) {
    for (let z = -84; z <= -76; z++) {
      for (let y = 66; y <= 74; y++) {
        if (x === 481 && z === -80 && (y === 72 || y === 73)) continue;
        terrain.push(cell(x, y, z, y <= 70 ? 'stone' : 'dirt'));
      }
    }
  }
  const plan = { floor: [481, 72, -80], cap: [481, 74, -80],
    exit: [[482, 73, -80], [483, 74, -80], [484, 75, -80]].map(landing => ({ landing, clear: [] })) };
  assert.deepEqual(dugoutStone(terrain, plan), []);
  const next = planShelterStep(terrain, plan);
  assert.deepEqual(next.floor, [481, 71, -79]);
  assert.deepEqual(next.clear, [[481, 73, -79], [481, 72, -79], [481, 71, -79]]);
  assert.deepEqual(next.exit[0].landing, plan.floor, 'Climb back through the old floor');
  const wet = terrain.map(c => c.y === 70 ? { ...c, b: 'minecraft:water' } : c);
  assert.equal(planShelterStep(wet, plan), null, 'Never step down over water');
});
