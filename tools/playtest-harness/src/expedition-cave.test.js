const assert = require('node:assert/strict');
const test = require('node:test');

test('3eaIDb: mark the right wall behind cover unless the zombie sees us during the swap', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const camp = [-46, 14, 146];
  const torch = { id: 'minecraft:torch', slot: 0, count: 46 };
  for (const exposed of [false, true]) {
    const cells = [[-46, 13, 146], [-47, 12, 146], [-48, 11, 146], [-47, 16, 146], [-47, 14, 145]]
      .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:stone' }));
    let here = camp;
    let selected = 8;
    let marked = false;
    const clicks = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [{ uuid: 'original', sitting: true }] };
        case 'get_inventory': return { slots: [torch], selectedSlot: selected };
        case 'get_blocks':
          if (args.size[0] !== 1) return { cells };
          assert.deepEqual(args.center, [-47, 14, 146]);
          return { cells: [{ x: -47, y: 14, z: 146, b: 'minecraft:wall_torch' }] };
        case 'go_to': here = args.pos; return { arrived: true };
        case 'look': return {};
        case 'observe': return {
          inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20, food: 20, gameTime: 2988,
          position: { x: here[0] + 0.24, y: here[1], z: 146.5 }, selectedSlot: selected, mainHand: selected === 0 ? torch : {},
          threats: [{ type: 'minecraft:zombie', distance: 6.2, lineOfSight: exposed && selected === 0 },
            { type: 'minecraft:creeper', distance: 11.6, lineOfSight: false }],
        };
        case 'select_slot': selected = args.slot; return { mainHand: selected === 0 ? torch : {} };
        case 'interact_block':
          assert.equal(selected, 0);
          clicks.push(args);
          return { success: true };
        default: assert.fail(name);
      }
    };
    const quiet = () => {};
    await runCaveExpedition(action, { camp, dog: 'original', targetY: 13 }, (_, text) => {
      if (text.startsWith('Marked the entry side')) marked = true;
    }, quiet, quiet);
    assert.deepEqual(clicks, exposed ? [] : [{ pos: [-47, 14, 145], face: 'south' }]);
    assert.equal(marked, !exposed);
    assert.equal(selected, 8);
    assert.deepEqual(here, camp);
  }
});

test('5R2plg: regain the mark from the tile where an ore pickup actually stops', async () => {
  const { returnToCaveMark } = await import('./expedition-cave.mjs');
  const mark = [103, 21, -4];
  const walks = [];
  let x = 103.9958;
  const action = async (name, args) => {
    if (name === 'observe') {
      const position = { x, y: 21, z: -3.7 };
      if (!walks.length) x = 104.0383;
      return { position, inWorld: true, onGround: true, health: 20 };
    }
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, [104, 21, -4]);
      return { cells: [{ x: 103, y: 20, z: -4, b: 'minecraft:stone' }] };
    }
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    x = 103.5;
    return { arrived: true };
  };
  assert.ok(await returnToCaveMark(action, mark));
  assert.deepEqual(walks, [mark]);
});

test('GcuXjQ: use a surveyed side step after a pickup and verify an interrupted landing', async () => {
  const { returnToCaveMark } = await import('./expedition-cave.mjs');
  const mark = [53, 21, 166];
  const via = [52, 21, 166];
  for (const blocked of [true, false]) {
    let tile = [52, 21, 167];
    const walks = [];
    const action = async (name, args) => {
      if (name === 'observe') return { inWorld: true, onGround: true, health: 17,
        position: { x: tile[0] + 0.5, y: tile[1], z: tile[2] + 0.5 } };
      if (name === 'get_blocks') return { cells: [
        ...[mark, via].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:stone' })),
        ...(blocked ? [{ x: 52, y: 21, z: 166, b: 'minecraft:lava' }] : []),
      ] };
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      tile = args.pos;
      return walks.length === 1 ? { arrived: false, reason: 'interrupted: took damage' } : { arrived: true };
    };
    assert.equal(await returnToCaveMark(action, mark), !blocked);
    assert.deepEqual(walks, blocked ? [] : [via, mark]);
  }
});

test('N27aMI, 3eLOFr: defend and recheck interrupted gravel from the mark before giving up or moving on', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const camp = [0, 22, 0];
  const face = [3, 20, 0];
  const floor = [21, 20, 19, 19, 18].map((y, x) => ({ x, y, z: 0, b: 'minecraft:stone' }));
  for (const after of ['clear', 'lava', 'interrupted', 'zombie']) {
    const sword = { id: 'minecraft:iron_sword', count: 1, slot: 1 };
    const zombie = { id: 188, type: 'minecraft:zombie', distance: 3.1, health: 5 };
    let fighting = false;
    let armed = false;
    let here = camp;
    let attempts = 0;
    let cleared = false;
    let checkedAgain = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [{ uuid: 'original', sitting: true }] };
        case 'get_blocks': {
          if (attempts && here[0] === 2) checkedAgain = true;
          const cells = floor.slice();
          if (!cleared) cells.push({ x: 3, y: 20, z: 0, b: 'minecraft:gravel' });
          if (after === 'lava' && attempts) cells.push({ x: 3, y: 20, z: 1, b: 'minecraft:lava' });
          return { cells };
        }
        case 'get_inventory': return { slots: after === 'zombie' ? [sword] : [] };
        case 'select_slot':
          assert.equal(args.slot, sword.slot);
          armed = true;
          return { mainHand: sword };
        case 'attack_entity':
          assert.ok(armed);
          assert.equal(args.entityId, zombie.id);
          fighting = false;
          return { success: true };
        case 'observe': return {
          inWorld: true, onGround: true, health: 20, food: 20, // The zombie steps behind cover by the time a fresh terrain survey comes back.
          threats: fighting && !checkedAgain ? [zombie] : [], gameTime: 100,
          position: { x: here[0] + 0.5, y: here[1], z: 0.5 },
          crosshair: { type: 'block', pos: face, block: 'minecraft:gravel' },
        };
        case 'look': return {};
        case 'break_block':
          assert.deepEqual(args.pos, face);
          assert.ok(++attempts <= 2);
          if (attempts === 1 && after === 'zombie') fighting = true;
          if (attempts === 1 || after === 'interrupted') return { broken: false, reason: 'interrupted: defending' };
          assert.ok(!fighting, 'finish defending before taking out the shovel again');
          assert.ok(checkedAgain);
          cleared = true;
          return { broken: true };
        case 'go_to':
          here = args.pos;
          if (here[0] >= 3) assert.ok(cleared && (after === 'clear' || after === 'zombie'));
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    const quiet = async () => {};
    let score;
    await runCaveExpedition(action, { camp, dog: 'original', targetY: 19 }, quiet, quiet, result => { score = result; });
    assert.equal(attempts, after === 'lava' ? 1 : 2);
    assert.equal(score.minimumY, after === 'clear' || after === 'zombie' ? 19 : 20);
    assert.deepEqual(here, camp);
  }
});

test('27TbzG: give a waiting Mushroom a low open-front shelter without blocking the cave path', async () => {
  const { shelterWaitingDog } = await import('./expedition-cave.mjs');
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const camp = [0, 151, 0];
  const dog = { uuid: 'original', sitting: true, health: 12, pos: [0.5, 151, -0.5] };
  const floor = [[-1, -1], [1, -1], [0, -2], [0, -1], [0, 0]]
    .map(([x, z]) => ({ x, y: 150, z, b: 'minecraft:grass_block' }));
  const stone = { slot: 4, count: 16, id: 'minecraft:cobblestone' };
  const placed = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [stone], selectedSlot: 4 };
    if (name === 'select_slot') return { mainHand: stone };
    if (name === 'place_block') {
      placed.push(args.pos);
      return { blockAtPos: stone.id };
    }
    assert.fail(name);
  };
  const path = [[1, 151, 0], [2, 151, 0]];
  const shelter = (pup = dog, route = path, cells = floor) =>
    shelterWaitingDog(action, pup, camp, route, caveSurvey(cells));
  await shelter({ ...dog, sitting: false });
  await shelter({ ...dog, pos: [0.94, 151, -0.5] });
  await shelter(dog, [[1, 151, -1]]);
  await shelter(dog, path, floor.slice(1));
  await shelter(dog, path, [...floor, { x: 1, y: 151, z: -1, b: 'minecraft:chest' }]);
  stone.count = 4;
  await shelter();
  assert.deepEqual(placed, []);
  stone.count = 16;
  assert.ok(await shelter());
  assert.deepEqual(placed, [[0, 151, -2], [0, 152, -2], [-1, 151, -1], [1, 151, -1], [0, 152, -1]]);
});

test('ravine expedition asks Mushroom to stay before surveying the approach', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const camp = [-592, 107, -144];
  const caveEntrance = [-591, 107, -144];
  const dog = { uuid: 'original', id: 227, health: 12, sleeping: false, recentlyHurt: false };
  const nearCamp = { pos: [-592.27, 107, -145.09], distance: 1.77 };
  const lateSightings = [
    { pos: [-592.96, 107, -145.9], distance: 2.81 },
    { pos: [-593.69, 106.92, -146.71], distance: 3.89 },
    { pos: [-594.09, 106.23, -147.14], distance: 4.54 },
    { pos: [-594.31, 105.34, -147.37], distance: 5.06 },
  ];
  const cells = Array.from({ length: 6 }, (_, step) => ({ x: camp[0] + step, y: 106, z: -144, b: 'minecraft:grass_block' }))
    .concat([{ x: -586, y: 105, z: -144, b: 'minecraft:stone' },
      { x: -585, y: 104, z: -144, b: 'minecraft:stone' }]);
  const enteredCave = new Error('Cave traversal reached');
  const events = [];
  let sitting = false;
  let surveyed = false;
  let aims = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks':
        surveyed = true;
        events.push('survey');
        return { cells };
      case 'get_inventory': return { selectedSlot: 0, slots: [] };
      case 'get_entities': {
        const sighting = !surveyed || sitting ? nearCamp : lateSightings[Math.min(aims, 3)];
        return { entities: [{ ...dog, ...sighting, sitting }] };
      }
      case 'observe': return {
        position: { x: -591.5, y: 107, z: -143.5 }, onGround: true, inWorld: true, health: 20, threats: [],
        crosshair: aims && !surveyed ? { type: 'entity', id: dog.id } : { type: 'miss' },
      };
      case 'look': aims++; return { yaw: 147.42, pitch: 24.1 };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        sitting = true;
        events.push('stay');
        return { success: true };
      case 'go_to':
        assert.deepEqual(args.pos, caveEntrance);
        assert.equal(sitting, true);
        throw enteredCave;
      default: assert.fail(name);
    }
  };
  const quiet = async () => {};
  await assert.rejects(runCaveExpedition(action, { camp, dog: dog.uuid, targetY: -53 }, quiet, quiet, quiet),
    error => error === enteredCave);
  assert.deepEqual(events, ['stay', 'survey']);
});

test('cave expedition steps closer when the entrance stay cue misses', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const camp = [0, 70, 0];
  const closer = [-1, 70, 0];
  const caveEntrance = [1, 70, 0];
  const dog = { uuid: 'original', id: 172, health: 12, sleeping: false, recentlyHurt: false };
  const sightings = [
    { pos: [-1.59, 70, -0.4], distance: 2.28 },
    { pos: [-2.54, 69.85, 0.46], distance: 3.04 },
    { pos: [-3.1, 69.18, 1], distance: 3.72 },
  ];
  const cells = [[-1, 69, 0], [0, 69, 0], [1, 69, 0], [2, 68, 0], [3, 67, 0]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' }));
  const enteredCave = new Error('Cave traversal reached');
  const walks = [];
  let tile = camp;
  let aims = 0;
  let sitting = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_inventory': return { selectedSlot: 0, slots: [] };
      case 'get_entities': {
        const sighting = sightings[Math.min(aims, sightings.length - 1)];
        return { entities: [{ ...dog, ...sighting, sitting,
          distance: tile === closer ? Math.hypot(2.6, 0.82, 0.5) : sighting.distance }] };
      }
      case 'observe': return {
        position: { x: tile[0] + 0.5, y: tile[1], z: tile[2] + 0.5 },
        inWorld: true, onGround: true, health: 20, threats: [],
        crosshair: tile === closer && aims >= 4 ? { type: 'entity', id: dog.id } : { type: 'miss' },
      };
      case 'look': aims++; return { yaw: 81.39, pitch: 32.31 };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.equal(tile, closer);
        sitting = true;
        return { success: true };
      case 'go_to':
        walks.push(args.pos);
        if (String(args.pos) === String(caveEntrance)) throw enteredCave;
        tile = String(args.pos) === String(closer) ? closer : camp;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const quiet = async () => {};
  await assert.rejects(runCaveExpedition(action, { camp, dog: dog.uuid, targetY: -47 }, quiet, quiet, quiet),
    error => error === enteredCave);
  assert.deepEqual(walks, [closer, camp, caveEntrance]);
  assert.equal(sitting, true);
});

test('OLflpf: leave half the native cave clock for the climb back to Mushroom', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const camp = [0, 124, 0];
  const cells = [0, 1, 2, 3].map(x => ({ x, y: 123 - x, z: 0, b: 'minecraft:stone' }));
  const walks = [];
  let here = camp;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [{ uuid: 'original', sitting: true }] };
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [] };
      case 'observe': return {
        inWorld: true, onGround: true, health: 20, food: 20, threats: [],
        position: { x: here[0] + 0.5, y: here[1], z: 0.5 },
        gameTime: 81_000 + ([0, 5_451][walks.length] ?? 12_000),
      };
      case 'go_to':
        here = args.pos;
        walks.push(here);
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const quiet = async () => {};
  let result;
  await runCaveExpedition(action, { camp, dog: 'original', targetY: -47 }, quiet, quiet, score => { result = score; });
  assert.deepEqual(walks, [[1, 123, 0], [2, 122, 0], [1, 123, 0], camp]);
  assert.deepEqual(result, { minimumY: 122, turnback: 'time to climb back' });
});

test('xqEr8h, VoaVUq: leave mobs behind the rock alone and heed visible or audible danger', async () => {
  const { defendCavePassage } = await import('./expedition-cave.mjs');
  const defend = (...threats) => defendCavePassage(name => assert.fail(name), { threats, health: 20 });
  const zombie = { id: 215, type: 'minecraft:zombie', distance: 2.5, lineOfSight: false };
  const creeper = { id: 233, type: 'minecraft:creeper', distance: 9.5, lineOfSight: false };
  assert.equal(await defend(zombie, creeper), '');
  assert.equal(await defend(zombie, { ...creeper, lineOfSight: true }), 'creeper nearby');
  assert.equal(await defend({ ...creeper, lineOfSight: undefined }), 'creeper nearby');
  assert.equal(await defend({ ...creeper, hissing: true }), 'creeper nearby');
  assert.equal(await defend({ ...zombie, type: 'minecraft:warden' }), 'Warden nearby');
});

test('BOVYQu: keep the sword ready for the same zombie coming back from knockback', async () => {
  const { defendCavePassage } = await import('./expedition-cave.mjs');
  const sword = { id: 'minecraft:iron_sword', slot: 1, count: 1 };
  const zombie = { id: 164, type: 'minecraft:zombie', distance: 2.9, health: 10.16, lineOfSight: true };
  const behind = { ...zombie, distance: 3.7, health: 4.98, lineOfSight: false };
  const observations = [zombie, behind, behind, { ...zombie, health: 4.98 }, { ...zombie, health: 0 }];
  let hits = 0;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [sword] };
    if (name === 'select_slot') return { mainHand: sword };
    if (name === 'observe') return { health: 20, threats: [observations.shift()] };
    assert.equal(name, 'attack_entity');
    assert.equal(args.entityId, zombie.id);
    assert.ok(observations.length === 4 || observations.length === 1, 'only swing at a visible target');
    hits++;
    return { targetAlive: hits === 1 };
  };
  assert.equal(await defendCavePassage(action, { health: 20, threats: [zombie] }), '');
  assert.equal(hits, 2);
});

test('follow the visible mob by id and stop as soon as stone blocks the hit', async () => {
  const { defendCavePassage } = await import('./expedition-cave.mjs');
  const sword = { id: 'minecraft:iron_sword', slot: 1, count: 1 };
  const player = { health: 20, threats: [false, true].map((lineOfSight, i) =>
    ({ id: 215 + i, type: 'minecraft:zombie', distance: 2.5, health: 20, lineOfSight })) };
  let hits = 0;
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [sword] };
    if (name === 'select_slot') return { mainHand: sword };
    if (name === 'attack_entity') {
      assert.equal(args.entityId, 216);
      hits++;
      return { status: 'blocked', blockedAt: [4, -14, 31] };
    }
    assert.fail(name);
  };
  assert.equal(await defendCavePassage(action, player), '');
  assert.equal(hits, 1);
});

test('stop engaging a mob that stepped behind cover while switching tools', async () => {
  const { defendCavePassage } = await import('./expedition-cave.mjs');
  const sword = { id: 'minecraft:iron_sword', slot: 0, count: 1 };
  const zombie = { id: 19, type: 'minecraft:zombie', distance: 2, health: 20, lineOfSight: true };
  const action = async name => {
    if (name === 'get_inventory') return { slots: [sword] };
    if (name === 'select_slot') return { mainHand: sword };
    if (name === 'observe') return { health: 20, threats: [{ ...zombie, lineOfSight: false }] };
    assert.fail(name);
  };
  assert.equal(await defendCavePassage(action, { health: 20, threats: [zombie] }), '');
});

for (const interrupted of [false, true]) test(interrupted
  ? 'fLVooe: recheck the opening when defense interrupts an ore break'
  : 'bckupJ: after mining coal above a gravel plug, look for the newly exposed way down', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const camp = [0, 22, 0];
  const floor = [21, 20, 19, 19, 18].map((y, x) => ({ x, y, z: 0, b: 'minecraft:stone' }));
  const tool = { id: 'minecraft:iron_pickaxe', slot: 0, count: 1, maxDamage: 250, damage: 0 };
  let here = camp;
  let surveyed = false;
  const dug = [];
  const action = async (name, args) => {
    const coal = dug.length === 0;
    const face = [3, coal ? 21 : 20, 0];
    switch (name) {
      case 'get_entities': return { entities: args.type === 'item' ? [] : [{ uuid: 'original', sitting: true }] };
      case 'get_blocks': {
        if (dug.length === 1 && here[0] === 2 && args.size[0] === 17) surveyed = true;
        const cells = floor.slice();
        if (dug.length < 2) cells.push({ x: 3, y: 20, z: 0, b: 'minecraft:gravel' });
        if (coal) cells.push({ x: 3, y: 21, z: 0, b: here[0] >= 2 ? 'minecraft:coal_ore' : 'minecraft:stone' });
        return { cells };
      }
      case 'get_inventory': return { slots: coal || interrupted ? [tool] : [tool, { id: 'minecraft:coal', count: 1, slot: 2 }] };
      case 'select_slot': return { mainHand: tool };
      case 'observe': return {
        inWorld: true, onGround: true, health: 20, food: 20, threats: [], gameTime: 100,
        position: { x: here[0] + 0.5, y: here[1], z: 0.5 },
        crosshair: { type: 'block', pos: face, block: coal ? 'minecraft:coal_ore' : 'minecraft:gravel' },
      };
      case 'look': return {};
      case 'break_block':
        assert.deepEqual(args.pos, face);
        if (!coal) assert.ok(surveyed, 'the gravel needs a fresh check for footing and hazards');
        dug.push(face);
        if (coal && interrupted) return { broken: false, reason: 'interrupted: defending against minecraft:zombie' };
        return { broken: true };
      case 'go_to':
        here = args.pos;
        if (here[0] >= 3) assert.equal(dug.length, 2);
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const quiet = async () => {};
  let score;
  await runCaveExpedition(action, { camp, dog: 'original', targetY: 19 }, quiet, quiet, result => { score = result; });
  assert.deepEqual(dug, [[3, 21, 0], [3, 20, 0]]);
  assert.equal(score.minimumY, 19);
  assert.deepEqual(here, camp);
});

test('PmVCEz, xGM4PF: wait for the landing before deciding where to rejoin the cave trail', async () => {
  const { returnToCaveMark } = await import('./expedition-cave.mjs');
  const mark = [12, 21, 24];
  const jump = { inWorld: true, onGround: false, health: 20, position: { x: 12.7, y: 22.2, z: 24.3 } };
  for (const inWater of [false, true]) {
    let observations = 0;
    const action = async name => {
      assert.equal(name, 'observe', 'no movement or survey before landing');
      return ++observations === 1 ? jump : { ...jump, onGround: !inWater, inWater,
        position: { x: 12.7, y: 21, z: 24.3 } };
    };
    assert.equal(await returnToCaveMark(action, mark, jump), !inWater);
    assert.ok(observations >= 2);
  }
});

test('hA1pye: regain a ledge after sliding just past it on the descent', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const camp = [0, 22, 0];
  const cells = [21, 20, 19, 19, 18].map((y, x) => ({ x, y, z: 0, b: 'minecraft:stone' }));
  const walked = [];
  let [x, y] = camp;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [{ uuid: 'original', sitting: true }] };
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [] };
      case 'observe': return {
        inWorld: true, onGround: true, health: 20, food: 20, threats: [], gameTime: 100,
        position: { x: walked.length === 3 ? 4.02269 : x + 0.5, y, z: 0.5 },
      };
      case 'look': return {};
      case 'go_to':
        walked.push(args.pos[0]);
        [x, y] = args.pos;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  let score;
  await runCaveExpedition(action, { camp, dog: 'original', targetY: 19 }, () => {}, () => {}, s => { score = s; });
  assert.deepEqual(score, { minimumY: 19, turnback: 'depth target' });
  assert.deepEqual(walked, [1, 2, 3, 3, 4, 3, 2, 1, 0]);
});

test('nQu3RQ: walk to the safe rim for Stay, then retrace the same dry steps', async () => {
  const { retryCompanionStay } = await import('./expedition-gear.mjs');
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const camp = [0, 72, -16];
  const dog = { uuid: 'original', id: 240, health: 12, pos: [0.54, 70, -18.82],
    sleeping: false, recentlyHurt: false, sitting: false };
  for (const clear of [true, false]) {
    const cells = [-16, -17, -18].map(z => ({ x: 0, y: 71, z, b: 'minecraft:grass_block' }));
    if (!clear) cells.push({ x: 0, y: 72, z: -18, b: 'minecraft:water' });
    let here = camp;
    let sitting = false;
    const walked = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { selectedSlot: 0, slots: [] };
        case 'get_entities': return { entities: [{ ...dog, sitting, distance: Math.hypot(here[2] + 0.5 - dog.pos[2], 2) }] };
        case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
          position: { x: 0.5, y: 72, z: here[2] + 0.5 },
          crosshair: here[2] === -18 ? { type: 'entity', id: dog.id } : { type: 'block' } };
        case 'look': return {};
        case 'interact_entity':
          assert.equal(args.entityId, dog.id);
          assert.equal(here[2], -18);
          sitting = true;
          return { success: true };
        case 'go_to':
          here = args.pos;
          walked.push(here[2]);
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await retryCompanionStay(action, camp, caveSurvey(cells), dog.uuid), clear);
    assert.deepEqual(walked, clear ? [-17, -18, -17, -16] : [-17, -16]);
  }
});

test('QO06E8: call Mushroom back if he leaves camp during the approach for Stay', async () => {
  const { retryCompanionStay } = await import('./expedition-gear.mjs');
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const camp = [-480, 71, 352];
  const rim = [-481, 71, 352];
  const cells = [camp, rim].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:grass_block' }));
  const food = { id: 'minecraft:cooked_beef', slot: 1, count: 2 };
  const dog = { uuid: 'original', id: 187, health: 12, sleeping: false, recentlyHurt: false, sitting: false,
    pos: [-482.96, 69.85, 353.98], distance: 3.93 };
  let selectedSlot = 0;
  let here = camp;
  const walked = [];
  let foodChecks = 0;
  const hand = () => ({ selectedSlot, slots: [food], mainHand: selectedSlot === food.slot ? food : undefined });
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
        position: { x: here[0] + 0.5, y: 71, z: 352.5 }, crosshair: { type: 'entity', id: dog.id } };
      case 'go_to':
        here = args.pos;
        walked.push(here);
        if (here[0] === rim[0]) {
          assert.equal(selectedSlot, food.slot, '8sM8Iq: show food before the dog can run down the ledge');
          Object.assign(dog, { pos: [-482.96, 69.1, 353.98], distance: 3.39 });
        }
        return { arrived: true };
      case 'get_entities':
        if (selectedSlot === food.slot && here[0] === rim[0] && ++foodChecks >= 2) {
          Object.assign(dog, { pos: [-481.5, 71, 352.5], distance: 1 });
        }
        return { entities: [{ ...dog }] };
      case 'get_inventory': return hand();
      case 'select_slot': selectedSlot = args.slot; return hand();
      case 'look': return {};
      case 'interact_entity':
        assert.ok(foodChecks >= 4);
        assert.equal(selectedSlot, 0);
        assert.equal(args.entityId, dog.id);
        dog.sitting = true;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await retryCompanionStay(action, camp, caveSurvey(cells), dog.uuid), true);
  assert.ok(dog.sitting);
  assert.deepEqual(walked, [rim, camp]);
});

test('5fylEL: reopen only the temporary plug on the step after the water drains', async () => {
  const { drainSpring } = await import('./expedition-cave.mjs');
  const here = [4, -12, 19];
  const source = [4, -13, 20];
  const stone = { id: 'minecraft:cobblestone', count: 16, slot: 3 };
  const pick = { id: 'minecraft:iron_pickaxe', count: 1, slot: 2, damage: 0, maxDamage: 250 };
  const calls = [];
  const action = async (name, args) => {
    switch (name) {
      case 'scan_blocks': return { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [source] }] };
      case 'get_inventory': return { slots: [stone, pick] };
      case 'select_slot': return { mainHand: args.slot === pick.slot ? pick : stone };
      case 'place_block': calls.push(['plug', args.pos]); return { blockAtPos: stone.id };
      case 'look': return {};
      case 'observe': return { crosshair: { block: stone.id, pos: source } };
      case 'break_block': calls.push(['clear', args.pos]); return { broken: true };
      default: assert.fail(name);
    }
  };
  const noPick = (name, args) => name === 'get_inventory' ? { slots: [stone] } : action(name, args);
  assert.equal(await drainSpring(noPick, source, here), false);
  assert.deepEqual(calls, []);
  assert.equal(await drainSpring(action, source, here), true);
  assert.deepEqual(calls, [['plug', source], ['clear', source]]);
});

test('scl9ob: wait for residual flow on the stair after plugging the only spring', async () => {
  const { drainSpring } = await import('./expedition-cave.mjs');
  const source = [6, -13, 23];
  const stone = { id: 'minecraft:cobblestone', count: 2, slot: 4 };
  let surveys = 0;
  const action = async name => {
    switch (name) {
      case 'scan_blocks': return { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [source] }] };
      case 'get_inventory': return { slots: [stone] };
      case 'select_slot': return { mainHand: stone };
      case 'place_block': return { blockAtPos: stone.id };
      case 'get_blocks':
        return { cells: [
          { x: 6, y: -15, z: 24, b: 'minecraft:deepslate' },
          { x: 6, y: -14, z: 24, b: ++surveys === 1 ? 'minecraft:water' : 'minecraft:air' },
          { x: 7, y: -14, z: 24, b: 'minecraft:water' },
        ] };
      default: assert.fail(name);
    }
  };
  assert.equal(await drainSpring(action, source, [5, -13, 24]), true);
  assert.equal(surveys, 2);
});

test('ggbCZF: plug only a confirmed source with available stone from dry footing', async () => {
  const { drainSpring } = await import('./expedition-cave.mjs');
  const source = [5, -13, 32];
  const stone = { id: 'minecraft:cobblestone', count: 2, slot: 3 };
  for (const test of ['flow', 'multiple', 'no stone', 'source', 'blocked']) {
    const placed = [];
    const action = async (name, args) => {
      switch (name) {
        case 'scan_blocks':
          assert.equal(args.waterSourcesOnly, true);
          return { waterSourcesOnly: true, matches: [{ name: 'minecraft:water',
            positions: test === 'multiple' ? [source, [4, -13, 32]] : [test === 'flow' ? [4, -13, 32] : source] }] };
        case 'get_inventory': return { slots: test === 'no stone' ? [] : [stone] };
        case 'select_slot': return { mainHand: stone };
        case 'get_blocks': return { cells: [] };
        case 'place_block':
          placed.push(args.pos);
          return { blockAtPos: test === 'blocked' ? 'minecraft:water' : stone.id };
        default: assert.fail(name);
      }
    };
    assert.equal(await drainSpring(action, source, [4, -13, 31]), test === 'source');
    assert.deepEqual(placed, test === 'source' || test === 'blocked' ? [source] : []);
  }
});

test('FAnVCM: fight off the interruption and recheck a surveyed stair once before marking it blocked', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const camp = [0, 22, 0];
  const sword = { id: 'minecraft:iron_sword', slot: 1, count: 1 };
  const floor = [21, 20, 19, 18].map((y, x) => ({ x, y, z: 0, b: 'minecraft:stone' }));
  const zombie = { id: 390, type: 'minecraft:zombie', health: 7, distance: 1.1, lineOfSight: true };
  for (const result of ['clear', 'creeper', 'blocked', 'Ha44xx']) {
    let here = camp;
    let attempts = 0;
    let hits = 0;
    let score;
    let surveyedAgain = false;
    const action = async (name, args) => {
      switch (name) {
        case 'look': return {};
        case 'get_entities': return { entities: [{ uuid: 'original', sitting: true }] };
        case 'get_blocks':
          if (attempts && here[0] === 2) surveyedAgain = true;
          return { cells: floor };
        case 'get_inventory': return { slots: [sword] };
        case 'select_slot': return { mainHand: sword };
        case 'observe': return {
          inWorld: true, onGround: true, food: 20, health: attempts ? 18.5 : 20, gameTime: 100,
          position: { x: here[0] + 0.5, y: here[1], z: 0.5 },
          threats: result === 'Ha44xx' || hits >= Math.min(attempts, 1) ? [] : [result === 'creeper' ? { ...zombie, type: 'minecraft:creeper' } : zombie],
        };
        case 'attack_entity':
          assert.equal(args.entityId, zombie.id);
          assert.notEqual(result, 'creeper');
          hits++;
          return { status: 'hit' };
        case 'go_to':
          if (args.pos[0] === 3) {
            assert.ok(++attempts <= 2);
            // Ha44xx: knockback undid arrival and the native reflex finished the zombie.
            if (attempts === 1 && result === 'Ha44xx') return { arrived: true };
            if (attempts === 1 || result === 'blocked') return { arrived: false, reason: 'interrupted: took damage' };
            assert.ok(surveyedAgain && hits === (result === 'Ha44xx' ? 0 : 1));
          }
          here = args.pos;
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    const quiet = async () => {};
    await runCaveExpedition(action, { camp, dog: 'original', targetY: 19 }, quiet, quiet, value => { score = value; });
    assert.equal(attempts, result === 'creeper' ? 1 : 2, result);
    assert.equal(score.minimumY, ['clear', 'Ha44xx'].includes(result) ? 19 : 20);
    assert.deepEqual(here, camp);
  }
});

test('X7zYuN, 8SxwxR: call a seated dog back off leaves before descending the cave', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const dog = { id: 223, uuid: 'original', health: 12, sleeping: false,
    sitting: true, pos: [-0.54, 77, -3.34], distance: 4.1 };
  const cells = Array.from({ length: 8 }, (_, x) => ({ x, y: 75 - Math.max(0, x - 5), z: 0, b: 'minecraft:stone' }));
  cells.push({ x: -1, y: 76, z: -4, b: 'minecraft:birch_leaves' }, { x: 0, y: 75, z: -1, b: 'minecraft:grass_block' });
  const beef = { slot: 1, id: 'minecraft:cooked_beef', count: 32 };
  const entered = new Error('started descent');
  const cues = [];
  let selectedSlot = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: dog.distance <= args.radius ? [{ ...dog }] : [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
        position: { x: 0.5, y: 76, z: 0.5 }, crosshair: { type: 'entity', id: dog.id } };
      case 'look': return {};
      case 'get_inventory': return { slots: [beef], selectedSlot, mainHand: selectedSlot === 1 ? beef : undefined };
      case 'select_slot':
        selectedSlot = args.slot;
        if (selectedSlot === 1) Object.assign(dog, { pos: [0.5, 76, -0.5], distance: 1 });
        return { selectedSlot, mainHand: selectedSlot === 1 ? beef : undefined };
      case 'interact_entity':
        assert.equal(args.entityId, 223);
        assert.equal(selectedSlot, 0);
        dog.sitting = !dog.sitting;
        cues.push(dog.sitting);
        return { success: true };
      case 'go_to': throw entered;
      default: assert.fail(name);
    }
  };
  const quiet = async () => {};
  await assert.rejects(runCaveExpedition(action, { camp: [0, 76, 0], dog: dog.uuid, targetY: -47 },
    quiet, quiet, quiet), error => error === entered);
  assert.deepEqual(cues, [false, true]);
  assert.deepEqual(dog.pos, [0.5, 76, -0.5]);
});

test('V1tXpm: take a dry step for Stay only with room behind cover', async () => {
  const { retryCompanionStay } = await import('./expedition-gear.mjs');
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const camp = [-32, -44, 0];
  const survey = caveSurvey([-32, -33].map(x => ({ x, y: -45, z: 0, b: 'minecraft:stone' })));
  for (const [lineOfSight, distance, allowed] of [[false, 6.4, true], [true, 6.4, false], [false, 5, false]]) {
    const dog = { uuid: 'original', id: 287, health: 12, pos: [-34.1, -44, 3.21], sitting: false, sleeping: false };
    const walked = [];
    let x = -32;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y: -44, z: 0.5 },
          threats: [{ type: 'minecraft:creeper', lineOfSight, distance }], crosshair: x === -33 ? { id: dog.id } : {} };
        case 'get_entities': return { entities: [{ ...dog, distance: x === -32 ? 3.76 : 3.15 }] };
        case 'go_to': x = args.pos[0]; walked.push(x); return { arrived: true };
        case 'get_inventory': return { selectedSlot: 0, slots: [] };
        case 'look': return {};
        case 'interact_entity': dog.sitting = true; return { success: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await retryCompanionStay(action, camp, survey, dog.uuid), allowed);
    assert.deepEqual(walked, allowed ? [-33, -32] : []);
  }
});

test('jB8M4e: after a creeper retreat, shoot from the landing and survey again before climbing', async () => {
  const { returnToCaveMark } = await import('./expedition-cave.mjs');
  const mark = [-46, 47, -42];
  const walks = [];
  let x = -47;
  let shots = 0;
  const scans = [];
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: x + 0.5, y: x + 93, z: -41.5 },
      threats: walks.length && !shots ? [{ id: 599, type: 'minecraft:creeper', distance: 6.3, lineOfSight: true }] : [] };
    if (name === 'get_blocks') {
      scans.push(args.center);
      return { cells: [-50, -49, -48, -47, -46].map(x => ({x, y:x+92, z:-42, b:'minecraft:stone'})) };
    }
    if (name === 'go_to') {
      walks.push(args.pos);
      if (walks.length === 1) {
        x = -49;
        return { arrived: false, reason: 'backed away from a creeper' };
      }
      assert.equal(shots, 1);
      x = args.pos[0];
      return { arrived: true };
    }
    if (name === 'get_inventory') return { slots: [{id:'minecraft:bow', count:1, slot:0}, {id:'minecraft:arrow', count:4, slot:1}] };
    if (name === 'select_slot') return { mainHand:{ id:'minecraft:bow' } };
    if (name === 'can_reach') return {ok:true};
    if (name === 'use_item') {
      assert.equal(args.entityId, 599);
      shots++;
      return {completed:true};
    }
    assert.fail(name);
  };
  assert.ok(await returnToCaveMark(action, mark));
  assert.deepEqual(scans, [[-47,46,-42], [-49,44,-42]]);
  assert.deepEqual(walks, [mark, [-48,45,-42], [-47,46,-42], mark]);
});

test('jB8M4e: never draw a bow into a fuse or walk blindly after losing the landing', async () => {
  const { returnToCaveMark } = await import('./expedition-cave.mjs');
  for (const danger of ['fuse', 'water', 'low health', 'no arrows', 'blocked']) {
    let walks = 0;
    const action = async (name, args) => {
      if (name === 'observe') return { inWorld: true, onGround: true,
        health: walks && danger === 'low health' ? 8 : 20,
        inWater: Boolean(walks && danger === 'water'),
        position: walks ? { x: -48.5, y: 44, z: -41.5 } : { x: -46.5, y: 46, z: -41.5 },
        threats: walks ? [{ id: 599, type: 'minecraft:creeper', distance: 5, lineOfSight: true,
          hissing: danger === 'fuse' }] : [] };
      if (name === 'get_blocks') return { cells: [{ x: -46, y: 46, z: -42, b: 'minecraft:stone' }] };
      if (name === 'go_to') {
        walks++;
        return { arrived: false, reason: 'interrupted: fleeing a creeper' };
      }
      if (name === 'get_inventory' && ['no arrows', 'blocked'].includes(danger)) {
        return { slots: [{ id: 'minecraft:bow', count: 1, slot: 0 },
          { id: 'minecraft:arrow', count: danger === 'blocked' ? 1 : 0, slot: 1 }] };
      }
      if (name === 'select_slot') return { mainHand: { id: 'minecraft:bow' } };
      if (name === 'can_reach') {
        assert.equal(args.suggest, false);
        return { ok: false, status: 'blocked' };
      }
      assert.fail(name);
    };
    assert.equal(await returnToCaveMark(action, [-46, 47, -42]), false);
    assert.equal(walks, 1);
  }
});

test('er99XM, pibFqF, 4LvEIL: keep a defending sword charged while the same creeper returns from knockback', async () => {
  const { returnToCaveMark } = await import('./expedition-cave.mjs');
  let walks = 0;
  let observations = 0;
  const action = async name => {
    if (name === 'observe') {
      const health = walks === 1 ? [20, 19, 19, 12, 5, 0][observations++] : 0;
      return { inWorld: true, onGround: true, health: 17, mainHand: { id: 'minecraft:iron_sword' },
        position: { x: walks >= 2 ? -45.5 : -46.5, y: walks >= 2 ? 47 : 46, z: -41.5 },
        agent: { moveTicksLeft: observations === 1 ? 24 : 0 },
        threats: health ? [{ id: 654, type: 'minecraft:creeper', health,
          distance: [3.1, 8.6][observations - 1] ?? 4.9, lineOfSight: observations !== 2 }] : [] };
    }
    if (name === 'get_blocks') return { cells: [{x:-46,y:46,z:-42,b:'minecraft:stone'}] };
    if (name === 'go_to') {
      if (++walks === 1) return {arrived:false, reason:'backed away from a creeper'};
      assert.ok(observations >= 6);
      return {arrived:true};
    }
    assert.fail(name);
  };
  assert.ok(await returnToCaveMark(action, [-46,47,-42]));
});

test('RqlZas: after sustained melee retreat, recheck each length of the stair up to the mark', async () => {
  const { returnToCaveMark } = await import('./expedition-cave.mjs');
  let x = -47;
  let fleeing = false;
  const scans = [];
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: x + 0.5, y: x + 93, z: -41.5 }, threats: [] };
    if (name === 'get_blocks') {
      scans.push(args.center[1]);
      return { cells: Array.from({ length: 5 }, (_, i) =>
        ({ x: x + i + 1, y: x + i + 93, z: -42, b: 'minecraft:stone' })) };
    }
    if (name === 'go_to') {
      if (!fleeing) {
        fleeing = true;
        x = -57;
        return { arrived: false, reason: 'interrupted: fleeing a creeper' };
      }
      assert.equal(args.pos[0], ++x);
      return { arrived: true };
    }
    assert.fail(name);
  };
  assert.ok(await returnToCaveMark(action, [-46, 47, -42]));
  assert.deepEqual(scans, [46, 36, 41, 46]);
});

test('mh6NVU: a second fight interruption on the same carved step still retries it', async () => {
  const { shouldRetryInterruptedStep } = await import('./expedition-cave.mjs');
  const counts = new Map();
  const next = [4, -5, 24];
  const current = [4, -4, 24];
  const player = { health: 20 };
  const zombie = { id: 501, type: 'minecraft:zombie', distance: 1.5, health: 7.252 };
  const stopped = { onGround: true, position: { x: 4.7, y: -4, z: 24.29 }, health: 17.8, threats: [zombie] };
  assert.equal(shouldRetryInterruptedStep(counts, next, stopped, player, current), true);
  assert.equal(shouldRetryInterruptedStep(counts, next, stopped, player, current), true);
  assert.equal(shouldRetryInterruptedStep(counts, next, stopped, player, current), true);
  assert.equal(shouldRetryInterruptedStep(counts, next, stopped, player, current), false);
  assert.equal(shouldRetryInterruptedStep(new Map(), next, { ...stopped, health: 20, threats: [] }, player, current), false);
});

test('9hK8JC: walk up to a dog that ignores recall food just past the camp radius', async () => {
  const { retryCompanionStay } = await import('./expedition-gear.mjs');
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const camp = [-208, 73, -80];
  const cells = [-80, -81, -82].map(z => ({ x: -208, y: 72, z, b: 'minecraft:grass_block' }));
  const food = { id: 'minecraft:cooked_beef', slot: 1, count: 64 };
  const dog = { uuid: 'original', id: 289, health: 12, sleeping: false, recentlyHurt: false, sitting: false,
    pos: [-207.36, 73, -83.98] };
  let selectedSlot = 0;
  let here = camp;
  const walked = [];
  const hand = () => ({ selectedSlot, slots: [food], mainHand: selectedSlot === food.slot ? food : undefined });
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
        position: { x: here[0] + 0.5, y: 73, z: here[2] + 0.5 }, crosshair: { type: 'entity', id: dog.id } };
      case 'go_to': here = args.pos; walked.push(here); return { arrived: true };
      case 'get_entities': return { entities: [{ ...dog, distance: Math.hypot(dog.pos[0] - here[0] - 0.5, dog.pos[2] - here[2] - 0.5) }] };
      case 'get_inventory': return hand();
      case 'select_slot': selectedSlot = args.slot; return hand();
      case 'look': return {};
      case 'interact_entity': dog.sitting = true; return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await retryCompanionStay(action, camp, caveSurvey(cells), dog.uuid), true);
  assert.ok(dog.sitting);
  assert.deepEqual(walked.at(-1), camp);
});

test('aidIiw: back at camp, stopping one tile beside the camp tile is home', async () => {
  const { returnToCaveMark } = await import('./expedition-cave.mjs');
  const mark = [-16, 68, 17];
  const action = async name => {
    if (name === 'get_blocks') return { cells: [] };
    return { position: { x: -14.98, y: 68, z: 17.78 }, inWorld: true, onGround: true, health: 20 };
  };
  assert.equal(await returnToCaveMark(action, mark), false);
  assert.equal(await returnToCaveMark(action, mark, undefined, false, { nextToIsEnough: true }), true);
});
