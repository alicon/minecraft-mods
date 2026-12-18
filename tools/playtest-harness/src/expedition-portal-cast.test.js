const assert = require('node:assert/strict');
const test = require('node:test');

test('a durable stone pickaxe can clear a one-bucket portal mold', async () => {
  const { hasPortalCastingSupplies } = await import('./expedition-portal-cast.mjs');
  const materials = Array.from({ length: 4 }, () => ({ id: 'minecraft:cobblestone', count: 64 }));
  const supplies = pick => ({ slots: [...materials, { id: 'minecraft:water_bucket', count: 1 }, pick] });
  const stone = { id: 'minecraft:stone_pickaxe', maxDamage: 131, damage: 80 };
  assert.equal(hasPortalCastingSupplies(supplies(stone)), true);
  assert.equal(hasPortalCastingSupplies(supplies({ ...stone, damage: 100 })), false);
  assert.equal(hasPortalCastingSupplies(supplies({ ...stone, id: 'minecraft:wooden_pickaxe' })), false);
});

test('the dry bank mold clears low leaf litter when the center ray hits a form block behind it', async () => {
  const { castPortalOnDryBank } = await import('./expedition-portal-cast.mjs');
  const target = [62, 70, 44];
  const leafLitter = 'minecraft:leaf_litter';
  const player = { position: { x: 63.5, y: 70, z: 47.5 }, health: 20,
    onGround: true, dimension: 'minecraft:overworld', inWorld: true };
  const stone = { id: 'minecraft:andesite', count: 4 };
  const finished = new Error('verified first placement');
  let cover = leafLitter;
  let lowAims = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_blocks':
        assert.deepEqual(args.center, target);
        return { cells: cover ? [{ b: cover }] : [] };
      case 'look':
        if (args.at) {
          assert.deepEqual(args.at, target);
          player.crosshair = { pos: [61, 70, 44], block: 'minecraft:andesite' };
        } else {
          assert.ok(Number.isFinite(args.yaw) && args.pitch > 20);
          lowAims++;
          player.crosshair = lowAims < 2 ? { pos: [62, 69, 44], block: 'minecraft:grass_block' }
            : { pos: target, block: leafLitter };
        }
        return {};
      case 'get_inventory': return { mainHand: stone, slots: [stone] };
      case 'break_block':
        assert.equal(lowAims, 2);
        assert.deepEqual(args.pos, target);
        cover = undefined;
        return { broken: true };
      case 'place_block':
        assert.equal(cover, undefined);
        assert.deepEqual(args.pos, target);
        throw finished;
      default: assert.fail(name);
    }
  };
  await assert.rejects(castPortalOnDryBank(action, { origin: [64, 70, 46], front: [0, 1], path: [] }),
    error => error === finished);
});

test('the mold resumes from its own verified step after a watcher displaces the player', async () => {
  const { castPortalOnDryBank } = await import('./expedition-portal-cast.mjs');
  const site = { origin: [0, 64, 0], front: [0, 1], path: [] };
  const step = [-6, 64, 1];
  const landing = [-6, 65, 1];
  const nextStep = [-5, 64, 1];
  const player = { inWorld: true, dimension: 'minecraft:overworld', health: 20, onGround: true,
    position: { x: 0.5, y: 64, z: 1.5 } };
  const stone = { id: 'minecraft:cobblestone', count: 64 };
  const blocks = new Map();
  const nextPlacement = new Error('continued building at the selected bank');
  let displaced = false;
  let returned = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: [stone], mainHand: stone };
      case 'get_blocks': {
        const [x, y, z] = args.center;
        const block = blocks.get(String(args.center));
        return { cells: block ? [{ x, y, z, b: block }] : [] };
      }
      case 'go_to': {
        const [x, y, z] = args.pos;
        if (displaced && !returned) {
          assert.deepEqual(args.pos, landing);
          returned = true;
        }
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      case 'place_block':
        if (String(args.pos) === String(nextStep)) {
          assert.ok(returned, 'return to the placed step before building the next one');
          throw nextPlacement;
        }
        blocks.set(String(args.pos), stone.id);
        if (String(args.pos) === String(step)) {
          displaced = true;
          player.position = { x: 7.5, y: 64, z: 9.5 };
        }
        return { blockAtPos: stone.id };
      default: assert.fail(name);
    }
  };
  await assert.rejects(castPortalOnDryBank(action, site), error => error === nextPlacement);
});

for (const when of ['before', 'during']) {
  test(`the mold uses the dry scaffold placed ${when} the walk`, async () => {
    const { castPortalOnDryBank } = await import('./expedition-portal-cast.mjs');
    const site = { origin: [0, 64, 0], front: [0, 1], path: [] };
    const first = '-6,64,1';
    const watcherBlock = '-5,64,1';
    const player = { inWorld: true, dimension: 'minecraft:overworld', health: 20, onGround: true,
      position: { x: 0.5, y: 64, z: 1.5 } };
    const stone = { id: 'minecraft:cobblestone', count: 64 };
    const blocks = new Map();
    const continued = new Error('continued on the retained scaffold');
    let supportReads = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return player;
        case 'get_inventory': return { slots: [stone], mainHand: stone };
        case 'get_blocks': {
          const [x, y, z] = args.center;
          const block = blocks.get(String(args.center));
          if (block && String(args.center) === watcherBlock && args.size[1] === 1) supportReads++;
          return { cells: block ? [{ x, y, z, b: block }] : [] };
        }
        case 'go_to': {
          const [x, y, z] = args.pos;
          if (String(args.pos) === watcherBlock) {
            assert.equal(when, 'during');
            blocks.set(watcherBlock, stone.id);
            player.position = { x: x + 0.5, y: y + 1, z: z + 0.5 };
            return { arrived: true };
          }
          player.position = { x: x + 0.5, y, z: z + 0.5 };
          return { arrived: true };
        }
        case 'place_block': {
          const key = String(args.pos);
          assert.notEqual(key, watcherBlock);
          if (key === '-4,64,1') {
            assert.equal(supportReads, 2);
            throw continued;
          }
          blocks.set(key, stone.id);
          if (key === first) {
            if (when === 'before') blocks.set(watcherBlock, stone.id);
            player.position.y++;
          }
          return { blockAtPos: stone.id };
        }
        default: assert.fail(name);
      }
    };
    await assert.rejects(castPortalOnDryBank(action, site), error => error === continued);
  });
}

test('a watcher handoff out of reach returns to the wall stance before placing', async () => {
  const { castPortalOnDryBank } = await import('./expedition-portal-cast.mjs');
  const stance = [-1, 64, 1];
  const target = [-2, 64, -2];
  const site = { origin: [0, 64, 0], front: [0, 1], path: [] };
  const player = { inWorld: true, dimension: 'minecraft:overworld', health: 20, onGround: true,
    position: { x: -0.5, y: 64, z: 1.5 } };
  const stone = { id: 'minecraft:cobblestone', count: 64 };
  const continued = new Error('placed from the verified stance');
  let calls = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: [stone], mainHand: stone };
      case 'get_blocks':
        assert.deepEqual(args.center, target);
        return { cells: [] };
      case 'go_to':
        assert.deepEqual(args.pos, stance);
        player.position = { x: -0.5, y: 64, z: 1.5 };
        return { arrived: true };
      case 'place_block':
        assert.deepEqual(args.pos, target);
        if (++calls === 1) {
          player.position = { x: 12.5, y: 64, z: 1.5 };
          return { reason: 'out_of_range' };
        }
        assert.deepEqual(player.position, { x: -0.5, y: 64, z: 1.5 });
        throw continued;
      default: assert.fail(name);
    }
  };
  await assert.rejects(castPortalOnDryBank(action, site), error => error === continued);
  assert.equal(calls, 2);
});

test('the mold stays untouched until a reported snow break actually clears the cell', async () => {
  const { openCastPortalForm } = await import('./expedition-portal-cast.mjs');
  const site = { origin: [0, 64, 0], front: [0, 1] };
  const target = [0, 64, 1];
  const snow = [0, 65, 1];
  const blocks = new Map([[String(target), 'minecraft:cobblestone'], [String(snow), 'minecraft:snow']]);
  const form = new Map([[String(target), 'minecraft:cobblestone']]);
  const player = { inWorld: true, dimension: 'minecraft:overworld', health: 20, onGround: true,
    position: { x: -6.5, y: 64, z: 2.5 } };
  const tools = [{ id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131, damage: 0 },
    { id: 'minecraft:stone_shovel', slot: 1, count: 1, maxDamage: 131, damage: 0 }];
  const reachedMold = new Error('reached the verified mold block');
  let selected = 0;
  let snowBreaks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'go_to': {
        const [x, y, z] = args.pos;
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      case 'look': {
        const pos = blocks.has(String(snow)) ? snow : target;
        player.crosshair = { pos, block: blocks.get(String(pos)) };
        return {};
      }
      case 'get_blocks': {
        const [x, y, z] = args.center;
        const b = blocks.get(String(args.center));
        return { cells: b ? [{ x, y, z, b }] : [] };
      }
      case 'get_inventory': return { slots: tools, mainHand: tools[selected] };
      case 'select_slot':
        selected = args.slot;
        return { selected: true };
      case 'break_block':
        if (String(args.pos) === String(target)) {
          assert.equal(blocks.has(String(snow)), false);
          throw reachedMold;
        }
        assert.deepEqual(args.pos, snow);
        if (++snowBreaks === 2) assert.equal(blocks.delete(String(snow)), true);
        return { broken: true };
      default: assert.fail(name);
    }
  };
  await assert.rejects(openCastPortalForm(action, site, form), error => error === reachedMold);
  assert.equal(snowBreaks, 2);
});

test('casting stops if the original companion leaves the dry stay', async () => {
  const { verifyCastingCampStay } = await import('./expedition-portal-cast.mjs');
  const stayAt = [163.25, 113, 167.25];
  const original = { uuid: 'original', health: 12, sitting: true, sleeping: false, pos: stayAt };
  let dogs = [original];
  let floor = 'minecraft:stone';
  let expectedFloor = [163, 112, 167];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: dogs };
    assert.equal(name, 'get_blocks');
    const [x, y, z] = expectedFloor;
    assert.deepEqual(args.center, [x, y + 1, z]);
    return { cells: [162, 163].flatMap(x => [166, 167].map(z => ({ x, y, z, b: floor }))) };
  };
  assert.equal((await verifyCastingCampStay(action, 'original', stayAt)).uuid, 'original');
  // The native dog slid a fraction of a block after sitting on the dry bank.
  dogs = [{ ...original, pos: [162.89, 113, 166.98] }];
  expectedFloor = [162, 112, 166];
  assert.equal((await verifyCastingCampStay(action, 'original', stayAt)).uuid, 'original');
  dogs = [{ ...original, pos: [165.05, 113, 167.25] }];
  expectedFloor = [165, 112, 167];
  await assert.rejects(verifyCastingCampStay(action, 'original', stayAt), /original Mushroom left/);
  dogs = [{ ...original, sitting: false }, { ...original, uuid: 'replacement' }];
  await assert.rejects(verifyCastingCampStay(action, 'original', stayAt), /original Mushroom left/);
  dogs = [original];
  expectedFloor = [163, 112, 167];
  floor = 'minecraft:lava';
  await assert.rejects(verifyCastingCampStay(action, 'original', stayAt), /dry footing/);
});

test('the dry bank cast resumes the prepared wet cell after checking completed obsidian and the tracked form', async () => {
  const { castPortalOnDryBank } = await import('./expedition-portal-cast.mjs');
  const { portalSiteBlock } = await import('./expedition-portal-site.mjs');
  const site = { origin: [0, 64, 0], front: [0, 1], path: [], sources: [] };
  const at = (column, layer, row = 0) => portalSiteBlock(site, column, layer, row);
  const form = new Map();
  for (let layer = 0; layer <= 1; layer++) {
    for (let column = -2; column <= 3; column++) {
      for (const depth of [-2, -1, 0]) form.set(String(at(column, layer, depth)), 'minecraft:cobblestone');
    }
    for (let column = -6 + layer; column <= 2; column++) form.set(String(at(column, layer, 1)), 'minecraft:cobblestone');
  }
  const target = at(-1, 1);
  const well = at(-1, 1, -1);
  const prior = [at(0, 0), at(1, 0)];
  for (const pos of [target, well, ...prior]) form.delete(String(pos));
  const blocks = new Map(form);
  for (const pos of prior) blocks.set(String(pos), 'minecraft:obsidian');
  for (const pos of [target, well]) blocks.set(String(pos), 'minecraft:water');
  const stance = at(-1, 2, 1);
  const player = { inWorld: true, dimension: 'minecraft:overworld', health: 20, onGround: true,
    position: { x: stance[0] + 0.5, y: stance[1], z: stance[2] + 0.5 } };
  const bucket = { id: 'minecraft:lava_bucket', slot: 1, count: 1 };
  const ready = new Error('native lava input is aimed at the interrupted cell');
  let reachedUse = false;
  let visitingCamp = false;
  let savedAtCamp = false;
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') {
      const entries = args.size[0] === 1 ? [[String(args.center), blocks.get(String(args.center))]] : [...blocks];
      return { cells: entries.filter(([, id]) => id).map(([pos, b]) => {
        const [x, y, z] = pos.split(',').map(Number);
        return { x, y, z, b };
      }) };
    }
    if (name === 'get_inventory') return { slots: [bucket], mainHand: bucket };
    if (name === 'select_slot') return { mainHand: bucket };
    if (name === 'go_to' && visitingCamp) {
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
    if (name === 'look') {
      assert.deepEqual(args.at, at(-1, 0));
      player.crosshair = { pos: args.at, block: 'minecraft:cobblestone', face: 'up' };
      return {};
    }
    assert.equal(name, 'use_item', 'The resumed run must leave every completed and prepared block in place');
    assert.ok(savedAtCamp, 'The prepared checkpoint must be recorded before fluid use');
    reachedUse = true;
    throw ready;
  };
  const resume = { layer: 1, column: -1, form: [...form] };
  const onPrepared = async (prepared, visitCamp) => {
    assert.deepEqual(prepared, { ...resume, remaining: 8 });
    visitingCamp = true;
    await visitCamp(() => {
      assert.deepEqual([player.position.x, player.position.y, player.position.z].map(Math.floor), at(-7, 0, 1));
      savedAtCamp = true;
    });
    visitingCamp = false;
    assert.deepEqual([player.position.x, player.position.y, player.position.z].map(Math.floor), stance);
  };
  await assert.rejects(castPortalOnDryBank(action, site, { resume, onPrepared }), error => error === ready);
  assert.ok(reachedUse);
  reachedUse = false;
  blocks.delete(String(prior[0]));
  await assert.rejects(castPortalOnDryBank(action, site, { resume }), /saved obsidian/);
  assert.equal(reachedUse, false);
});

for (const z of [163.898, 164.1]) {
  test(`a lava warning at z=${z} never produces a forward control pulse`, async () => {
    const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
    const player = {
      inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
      position: { x: 167.505, y: 105, z: 167.433 },
    };
    const actions = [];
    const action = async name => {
      actions.push(name);
      if (name === 'observe') return player;
      if (name === 'get_blocks') return { cells: [] };
      assert.equal(name, 'go_to');
      player.position.z = z;
      return { arrived: false, reason: 'lava ahead, stopped' };
    };
    const walk = walkToCastingTile(action, [167, 105, 163]);
    if (z < 164) await walk;
    else await assert.rejects(walk, /lava ahead, stopped/);
    assert.equal(actions.filter(name => name === 'go_to').length, 1);
    assert.ok(!actions.includes('move'));
  });
}

test('a dry casting step resumes after regrouping with Mushroom', async () => {
  const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
  const tile = [64, 74, 49];
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
    position: { x: 64.5, y: 74, z: 47.5 } };
  let walks = 0;
  const action = async (name, args) => {
    if (name === 'observe') return player;
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, tile);
    if (++walks === 1) return { arrived: false, reason: 'interrupted: regrouped with Mushroom' };
    player.position.z = 49.5;
    return { arrived: true };
  };
  await walkToCastingTile(action, tile);
  assert.equal(walks, 2);
});

test('a dry casting step is retried when the player is moved after arrival', async () => {
  const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
  const tile = [-127, 108, -203];
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
    position: { x: -127.5, y: 108, z: -204.5 } };
  let walks = 0;
  const action = async (name, args) => {
    if (name === 'observe') return player;
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, tile);
    if (++walks === 1) {
      player.position = { x: -115.79, y: 108, z: -204.26 };
      return { arrived: true, position: [-126.55, 108, -202.61] };
    }
    player.position = { x: -126.5, y: 108, z: -202.5 };
    return { arrived: true, position: [-126.5, 108, -202.5] };
  };
  await walkToCastingTile(action, tile);
  assert.equal(walks, 2);
});

test('a casting step retries after the player lands despite an earlier high bridge result', async () => {
  const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
  const tile = [-151, 100, -259];
  const samples = [
    [-150.45, 101, -258.27, true],
    [-150.51, 100.77, -258.55, false],
    [-150.54, 100, -258.66, true],
    [-150.55, 100, -258.71, true],
  ];
  let walks = 0;
  const action = async (name, args) => {
    if (name === 'observe') {
      const [x, y, z, onGround] = walks === 1
        ? samples.shift() ?? [-150.49, 101, -256.38, true]
        : walks === 0 ? [-149.46, 101, -253.53, true] : [-150.5, 100, -258.5, true];
      return { inWorld: true, dimension: 'minecraft:overworld', onGround, health: 20, position: { x, y, z } };
    }
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, tile);
    if (++walks === 1) return { arrived: false, position: [-150.45, 101, -258.27],
      reason: 'landed at y 101 on top of -151,100,-259 instead of in it' };
    return { arrived: true };
  };
  await walkToCastingTile(action, tile);
  assert.equal(walks, 2);
});

test('a casting step routes around surveyed lava after the direct approach is refused', async () => {
  const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
  const tile = [-2, 108, 0];
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
    position: { x: 4.5, y: 108, z: 0.5 } };
  const lava = (x, z) => x >= 0 && x <= 2 && Math.abs(z) <= 1;
  const cells = [];
  for (let x = -8; x <= 9; x++) {
    for (let z = -8; z <= 8; z++) {
      cells.push({ x, y: 107, z, b: lava(x, z) ? 'minecraft:lava' : 'minecraft:stone' });
    }
  }
  const walks = [];
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') return { cells };
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    if (walks.length === 1) return { arrived: false, reason: 'lava ahead, stopped' };
    const [x, y, z] = args.pos;
    const fromX = Math.floor(player.position.x);
    const fromZ = Math.floor(player.position.z);
    const length = Math.abs(x - fromX) + Math.abs(z - fromZ);
    assert.ok(fromX === x || fromZ === z);
    for (let index = 1; index <= length; index++) {
      assert.equal(lava(fromX + index * Math.sign(x - fromX), fromZ + index * Math.sign(z - fromZ)), false);
    }
    player.position = { x: x + 0.5, y, z: z + 0.5 };
    return { arrived: true, position: [player.position.x, y, player.position.z] };
  };
  await walkToCastingTile(action, tile);
  assert.ok(walks.length > 2);
  assert.deepEqual(walks.at(-1), tile);
});

test('a dry casting stair can trim the leaves blocking its next descending step', async () => {
  const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
  const tile = [64, 74, 49];
  const leaf = [64, 76, 49];
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
    position: { x: 64.485, y: 75, z: 48.7 } };
  let walked = 0;
  let trimmed = false;
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'go_to') {
      assert.deepEqual(args.pos, tile);
      walked++;
      if (walked === 1) return { arrived: false, reason: 'blocked by minecraft:oak_leaves at 64,76,49 (head); break it or go around' };
      assert.ok(trimmed);
      player.position = { x: 64.5, y: 74, z: 49.5 };
      return { arrived: true };
    }
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, leaf);
      return { cells: [{ b: 'minecraft:oak_leaves' }] };
    }
    if (name === 'look') {
      assert.deepEqual(args.at, leaf);
      player.crosshair = { type: 'block', pos: leaf, block: 'minecraft:oak_leaves' };
      return {};
    }
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, leaf);
    trimmed = true;
    return { broken: true };
  };
  await walkToCastingTile(action, tile);
  assert.equal(walked, 2);
});

for (const layout of ['spent intake', 'only previously tried intakes', 'gated mold', 'water beside the frame', 'previously filled well',
  'a well that freezes during the lava trip', 'snow covering the lava pour line']) {
  test(`one bucket casts an obsidian cell and recovers the water using ${layout}`, async () => {
    const { castPortalCell } = await import('./expedition-portal-cast.mjs');
    const gated = layout === 'gated mold';
    const resumed = layout === 'previously filled well';
    const freezes = layout === 'a well that freezes during the lava trip';
    const covered = layout === 'snow covering the lava pour line';
    const target = [2, 64, 0];
    const well = [gated ? 0 : 1, 64, 0];
    const flowing = [3, 64, 4];
    const source = [4, 64, 4];
    const blocks = new Map([[String(flowing), 'minecraft:lava'], [String(source), 'minecraft:lava']]);
    const lavaFooting = [target[0], 63, 0];
    const snow = [target[0] + 1, 65, 0];
    const route = [];
    let aimed;
    let bucket = resumed ? 'minecraft:bucket' : 'minecraft:water_bucket';
    const pick = { id: 'minecraft:stone_pickaxe', slot: 1, count: 1, maxDamage: 131, damage: 0 };
    const hand = () => selected ? pick : { id: bucket };
    let selected = 0;
    let hit;
    if (resumed) {
      blocks.set(String(well), 'minecraft:water');
      blocks.set(String(target), 'minecraft:water');
    }
    const action = async (name, args) => {
      if (name === 'get_inventory') return { mainHand: hand(), slots: [{ id: bucket, slot: 0, count: 1 }, pick] };
      if (name === 'select_slot') {
        selected = args.slot;
        return { mainHand: hand() };
      }
      if (name === 'get_blocks') {
        const b = blocks.get(String(args.center));
        return { cells: b ? [{ b }] : [] };
      }
      if (name === 'look') {
        aimed = args.at;
        hit = String(aimed) === String(lavaFooting) && blocks.has(String(snow)) ? snow : aimed;
        return {};
      }
      if (name === 'observe') return { inWorld: true, health: 20, dimension: 'minecraft:overworld',
        crosshair: { pos: hit, block: blocks.get(String(hit)), face: 'up' } };
      if (name === 'break_block') {
        if (String(args.pos) === String(snow)) {
          assert.equal(blocks.delete(String(snow)), true);
          return { broken: true };
        }
        assert.deepEqual(args.pos, well);
        assert.equal(blocks.get(String(well)), 'minecraft:ice');
        assert.equal(selected, 1);
        blocks.set(String(well), 'minecraft:water');
        blocks.set(String(target), 'minecraft:water');
        return { broken: true };
      }
      assert.equal(name, 'use_item');
      assert.equal(selected, 0);
      if (bucket === 'minecraft:water_bucket') {
        assert.deepEqual(aimed, [well[0], 63, 0]);
        blocks.set(String(well), 'minecraft:water');
        if (!gated) blocks.set(String(target), 'minecraft:water');
        bucket = 'minecraft:bucket';
      } else if (bucket === 'minecraft:lava_bucket') {
        assert.deepEqual(hit, lavaFooting, 'Do not pour lava onto nearby snow');
        blocks.set(String(target), gated ? 'minecraft:lava' : 'minecraft:obsidian');
        bucket = 'minecraft:bucket';
      } else if (String(aimed) === String(source)) {
        assert.equal(route.at(-1), 'source:4,64,4');
        bucket = 'minecraft:lava_bucket';
      } else if (String(aimed) === String(well)) {
        assert.equal(blocks.get(String(target)), 'minecraft:obsidian');
        bucket = 'minecraft:water_bucket';
      } else {
        assert.deepEqual(aimed, flowing);
      }
      return {};
    };
    const spent = layout === 'spent intake';
    const triedIntakes = new Set(spent ? [String(flowing)] :
      layout === 'only previously tried intakes' ? [String(flowing), String(source)] : []);
    const result = await castPortalCell(action, {
      triedIntakes,
      target, well, sources: [flowing, source],
      toWell: () => route.push('well'), toLava: () => {
        route.push('source');
        if (freezes) {
          blocks.set(String(well), 'minecraft:ice');
          blocks.delete(String(target));
        }
      }, toTarget: () => {
        route.push('target');
        if (covered) blocks.set(String(snow), 'minecraft:snow');
      },
      toSource: pos => route.push(`source:${pos}`),
      openGate: gated ? () => {
        assert.equal(blocks.get(String(target)), 'minecraft:lava');
        blocks.set(String(target), 'minecraft:obsidian');
        route.push('gate');
      } : undefined,
    });
    assert.deepEqual(result, target);
    const activeRoute = ['source', 'source:3,64,4', 'source:4,64,4', 'target', 'well'];
    if (spent) activeRoute.splice(1, 1);
    if (!resumed) activeRoute.unshift('well');
    if (gated) activeRoute.splice(-1, 0, 'gate');
    assert.deepEqual(route, activeRoute);
    assert.ok(triedIntakes.has(String(source)));
    assert.equal(bucket, 'minecraft:water_bucket');
  });
}

test('a casting step centers on the verified dry stair when the walker arrives one block high', async () => {
  const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
  const tile = [-123, 112, -221];
  const [x, y, z] = tile;
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
    position: { x: -122.75, y: 113, z: -220.47 } };
  let walks = 0;
  let pulses = 0;
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'go_to') {
      walks++;
      assert.deepEqual(args.pos, tile);
      player.position.x = -122.2534;
      return { arrived: true };
    }
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, tile);
      return { cells: [{ x, y: y - 1, z, b: 'minecraft:cobblestone' }], stats: { unloadedChunks: 0 } };
    }
    if (name === 'move') {
      pulses++;
      assert.ok(args.forward && args.ticks === 1 && args.yaw > 80 && args.yaw < 110);
      player.position = { x: -122.38, y, z: -220.5 };
      return { completed: true };
    }
    assert.fail(name);
  };
  await walkToCastingTile(action, tile);
  assert.equal(walks, 1);
  assert.equal(pulses, 1);
});

test('a casting walk defers a queued avatar move until after the landing is verified', async () => {
  const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
  const tile = [-151, 100, -259];
  let position = { x: -150.5, y: 101, z: -256.5 };
  let walks = 0;
  let samples = 0;
  const action = async (name, args, options) => {
    if (name === 'go_to') {
      assert.deepEqual(args.pos, tile);
      assert.equal(++walks, 1);
      position = { x: -150.5, y: 100, z: -258.5 };
      return { arrived: true };
    }
    assert.equal(name, 'observe');
    if (walks) {
      samples++;
      if (!options?.deferAvatarSkill) position = { x: -150.5, y: 101, z: -256.5 };
    }
    return { position, inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld' };
  };
  await walkToCastingTile(action, tile);
  assert.equal(samples, 2);
});

test('casting waits for a dog that is still closing the gap to the safe parking tile', async () => {
  const { waitForCastingPark } = await import('./expedition-portal-cast.mjs');
  const tile = [-3, 113, 4];
  const distances = [8, 8, 8, 8, 8, 8, 8, 7.6, 7.2, 6.8, 6.3, 5.73, 5.38, 5.61, 5.1,
    4.7, 4, 3.1, 2.6, 1.4];
  let sample = 0;
  const observe = async (_, { radius }) => {
    const distance = distances[Math.min(sample++, distances.length - 1)];
    const dog = { uuid: 'original', health: 12, pos: [-2.5 + distance, 113, 4.5], sitting: false };
    return { entities: distance <= radius ? [dog] : [] };
  };
  const arrived = await waitForCastingPark(observe, 'original', tile, { wait: async () => {} });
  assert.equal(arrived?.uuid, 'original');
  assert.equal(sample, distances.length);
});

test('casting abandons the parking attempt after Mushroom stops approaching', async () => {
  const { waitForCastingPark } = await import('./expedition-portal-cast.mjs');
  const dog = { uuid: 'original', health: 12, pos: [3.5, 113, 4.5], sitting: false };
  let samples = 0;
  const observe = async () => {
    samples++;
    return { entities: [dog] };
  };
  assert.equal(await waitForCastingPark(observe, 'original', [-3, 113, 4], { wait: async () => {} }), undefined);
  assert.equal(samples, 13);
});

for (const short of [false, true]) {
test(`the caster recalls a scenting dog who stops ${short ? 'one tile short' : 'at the stay'}`, async () => {
  const { castPortalOnDryBank } = await import('./expedition-portal-cast.mjs');
  const beef = { id: 'minecraft:cooked_beef', count: 1, slot: 6 };
  const player = { inWorld: true, dimension: 'minecraft:overworld', health: 20, onGround: true,
    position: { x: -6.5, y: 64, z: 1.5 } };
  const parking = [-6.5, 64, 3.5];
  const original = { id: 24, uuid: 'original', health: 12, sleeping: false, sitting: false };
  const confirmedCamp = new Error('the original dog is seated on the dry bank');
  let selectedSlot = 0;
  let recalled = false;
  const inventory = () => ({ slots: [beef], selectedSlot, mainHand: selectedSlot === beef.slot ? beef : undefined });
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'go_to': {
        if (original.sitting) throw confirmedCamp;
        const [x, y, z] = args.pos;
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      case 'get_inventory': return inventory();
      case 'select_slot':
        selectedSlot = args.slot;
        if (selectedSlot === beef.slot) recalled = true;
        return inventory();
      case 'get_entities': {
        const pos = recalled ? (short && player.position.z < 5 ? [-6.5, 64, 2.5] : parking) : [-14.5, 64, 7.5];
        const { x, y, z } = player.position;
        return { entities: [{ ...original, pos, distance: Math.hypot(pos[0] - x, pos[1] - y, pos[2] - z) }] };
      }
      case 'get_blocks': return { cells: [3, 4, 5].map(z => ({ x: -7, y: 63, z, b: 'minecraft:stone' })) };
      case 'look': player.crosshair = { id: original.id }; return {};
      case 'interact_entity':
        assert.equal(args.entityId, original.id);
        assert.equal(inventory().mainHand, undefined);
        assert.equal(player.position.z, short ? 5.5 : 4.5);
        original.sitting = true;
        return { success: true };
      default: assert.fail(name);
    }
  };
  await assert.rejects(castPortalOnDryBank(action, { origin: [0, 64, 0], front: [0, 1], path: [] },
    { companionUuid: original.uuid }), error => error === confirmedCamp);
});
}

test('casting can park Mushroom on supported ground he actually reaches, clear of the mold', async () => {
  const { safeNearbyCastingPark, waitForCastingPark } = await import('./expedition-portal-cast.mjs');
  const site = { origin: [2, 113, 10], front: [0, 1] };
  const parking = [-5, 113, 14];
  // This is Mushroom's actual closest approach in the cNuXWg replay.
  const dog = { uuid: 'original', health: 12, distance: 3.11, pos: [-7.61, 113, 14.48], sitting: false };
  let blocks = [-9, -8, -7].map(x => ({ x, y: 112, z: 14, b: 'minecraft:stone' }));
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [dog] };
    assert.equal(name, 'get_blocks');
    assert.deepEqual(args.center, [-8, 113, 14]);
    return { cells: blocks, stats: { unloadedChunks: 0 } };
  };
  const canPark = pos => safeNearbyCastingPark(action, site, parking, pos);
  assert.equal(await waitForCastingPark(action, 'original', parking, { canPark, wait: async () => {} }), dog);
  assert.equal(await canPark([-7.61, 113, 13.48]), false, 'do not seat him closer to the mold');
  assert.equal(await canPark([-7.61, 113, 14.8]), false, 'do not seat him over the lip of the bank');
  blocks.push({ x: -6, y: 112, z: 14, b: 'minecraft:lava' });
  assert.equal(await canPark(dog.pos), false, 'do not seat him by another lava source');
});

test('in-range dog standing on a lip fails waitForCastingPark when canPark checks footprint (#773)', async () => {
  const { safeNearbyCastingPark, waitForCastingPark } = await import('./expedition-portal-cast.mjs');
  const site = { origin: [2, 113, 10], front: [0, 1], sources: [{ pos: [2, 112, 8], path: [[-5, 113, 15]] }] };
  const parking = [-5, 113, 14];
  // Within 1.5 blocks of planned park (-4.5, 14.5), but overhanging an unsupported edge at z=15 (#773 5DT9Xb).
  const lipDog = { uuid: 'original', health: 12, distance: 1.0, pos: [-4.5, 113, 14.85], sitting: false };
  const cells = [{ x: -5, y: 112, z: 14, b: 'minecraft:stone' }];
  const action = async name => name === 'get_entities' ? { entities: [lipDog] } : { cells, stats: { unloadedChunks: 0 } };
  const canPark = pos => safeNearbyCastingPark(action, site, parking, pos);
  assert.equal(await waitForCastingPark(action, 'original', parking, { canPark, wait: async () => {} }), undefined);
  // Also rejects parking on a source intake path tile.
  const intakeCells = [
    { x: -5, y: 112, z: 14, b: 'minecraft:stone' },
    { x: -5, y: 112, z: 15, b: 'minecraft:stone' },
  ];
  const intakeAction = async () => ({ cells: intakeCells, stats: { unloadedChunks: 0 } });
  assert.equal(await safeNearbyCastingPark(intakeAction, site, parking, [-4.5, 113, 15.2]), false);
});

test('verifyCastingCampStay tolerates slight sub-block footing like dirt_path (#773)', async () => {
  const { verifyCastingCampStay } = await import('./expedition-portal-cast.mjs');
  const dog = { uuid: 'original', sitting: true, sleeping: false, health: 12, pos: [-4.5, 112.9375, 14.5] };
  const action = async name => name === 'get_entities'
    ? { entities: [dog] }
    : { cells: [{ x: -5, y: 112, z: 14, b: 'minecraft:dirt_path' }], stats: { unloadedChunks: 0 } };
  const verified = await verifyCastingCampStay(action, 'original', [-4.5, 113, 14.5]);
  assert.equal(verified.uuid, 'original');
});

test('nDjnb2: solid ground under Mushroom does not prove that his body stayed dry', async () => {
  const { verifyCastingCampStay } = await import('./expedition-portal-cast.mjs');
  const dog = { uuid: 'original', sitting: true, sleeping: false, health: 12, pos: [-152.75, 99.07, -259.57] };
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [dog] };
    assert.equal(name, 'get_blocks');
    const cells = [-153, -154].map(x => ({ x, y: 98, z: -260, b: 'minecraft:stone' }));
    if (args.size[0] >= 3) cells.push({ x: -153, y: 99, z: -260, b: 'minecraft:water' });
    return { cells };
  };
  await assert.rejects(verifyCastingCampStay(action, 'original', [-152.48, 99, -259.55]), /dry footing/);
});

test('a prepared cast needs ten upright cells and an open unlit interior at the chosen bank', async () => {
  const { verifyCastAtBank, finishPreparedCast } = await import('./expedition-portal-cast.mjs');
  const { portalSiteBlock } = await import('./expedition-portal-site.mjs');
  for (const front of [[0, 1], [-1, 0], [0, -1], [1, 0]]) {
    const site = { origin: [-150, 99, -253], front };
    const at = (x, y) => portalSiteBlock(site, x, y, 0);
    const blocks = [[0, 1], [-1, 2], [-1, 2], [-1, 2], [0, 1]]
      .flatMap((columns, y) => columns.map(x => at(x, y)));
    const cells = blocks.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:obsidian' }));
    const view = { cells, stats: { unloadedChunks: 0 } };
    assert.deepEqual(verifyCastAtBank(view, site), { position: at(0, 1), axis: front[0] ? 'z' : 'x' });
    const calls = [];
    const action = async (name, args) => {
      calls.push([name, args]);
      return view;
    };
    assert.deepEqual(await finishPreparedCast(action, site, at(0, 1)), verifyCastAtBank(view, site));
    assert.deepEqual(calls, [
      ['get_blocks', { center: at(0, 1), size: [9, 9, 9], format: 'json' }],
      ['look', { at: at(0, 2) }],
    ]);
    assert.throws(() => verifyCastAtBank({ ...view, stats: { unloadedChunks: 1 } }, site));
    assert.throws(() => verifyCastAtBank(view, { origin: [-146, 99, -249], front }));
    for (const b of ['minecraft:nether_portal', 'minecraft:cobblestone', 'minecraft:water']) {
      const [x, y, z] = at(1, 3);
      assert.throws(() => verifyCastAtBank({ cells: [...cells, { x, y, z, b }] }, site));
    }
    cells.pop();
    assert.throws(() => verifyCastAtBank(view, site));
  }
});

test('2TFp23 finishes defending Mushroom before resuming the same casting approach', async () => {
  const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
  const tile = [-150, 99, -260];
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
    position: { x: -151.14, y: 100, z: -258.3 },
    threats: [{ id: 1424, type: 'minecraft:zombie', health: 0.97, distance: 2.1 }] };
  let checks = 0;
  const action = async (name, args, options) => {
    if (name === 'observe') {
      if (++checks === 2) {
        assert.ok(options.deferAvatarSkill);
        player.threats = [];
      }
      return player;
    }
    assert.equal(name, 'go_to');
    assert.deepEqual(player.threats, []);
    assert.deepEqual(args.pos, tile);
    player.position = { x: -149.5, y: 99, z: -259.5 };
    return { arrived: true };
  };
  action.defendingCompanion = () => true;
  await walkToCastingTile(action, tile);
});

test('casting never walks past an unresolved threat or waits in lava', async () => {
  const { walkToCastingTile } = await import('./expedition-portal-cast.mjs');
  for (const inLava of [true, false]) {
    let reads = 0;
    const action = async name => {
      assert.equal(name, 'observe');
      reads++;
      return { inWorld: true, dimension: 'minecraft:overworld', health: 20, inLava,
        threats: [{ distance: 2 }] };
    };
    action.defendingCompanion = () => true;
    await assert.rejects(walkToCastingTile(action, [0, 64, 0]), /unsafe/);
    assert.equal(reads, inLava ? 1 : 4);
  }
});

test('OvAuyU keeps the bank when a seated paw touches only spare intake routes', async () => {
  const { clearCastingIntakes } = await import('./expedition-portal-cast.mjs');
  const sources = Array.from({ length: 28 }, (_, i) => ({
    pos: [-147 + i, 98, -258], path: [[i < 3 ? -152 : -150, 99, -260]],
  }));
  const site = { sources };
  const dog = [-152.37, 99, -259.83];
  assert.deepEqual(clearCastingIntakes(site, dog).sources, sources.slice(3));
  assert.equal(site.sources.length, 28);
  assert.equal(clearCastingIntakes({ sources: sources.slice(0, 12) }, dog), null);
  assert.equal(clearCastingIntakes(site, [-152.51, 99, -259.56]), site);
});

test('the outer corner snow stays visible until cleared from the last shared stance', async () => {
  const { castPortalOnDryBank } = await import('./expedition-portal-cast.mjs');
  const player = { position: { x: -150.5, y: 99, z: -253.5 }, health: 20,
    onGround: true, dimension: 'minecraft:overworld', inWorld: true };
  const stone = { id: 'minecraft:cobblestone', count: 32 };
  const corner = [-148, 99, -250];
  const near = [-150, 99, -251];
  const blocks = new Map([[String(corner), 'minecraft:snow']]);
  const done = new Error('both columns built');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: [stone], mainHand: stone };
      case 'go_to': {
        const [x, y, z] = args.pos;
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      case 'get_blocks': {
        const b = blocks.get(String(args.center));
        return { cells: b ? [{ b }] : [] };
      }
      case 'look': {
        const pos = blocks.has(String(near)) ? near : corner;
        player.crosshair = { pos, block: blocks.get(String(pos)) };
        return {};
      }
      case 'break_block':
        assert.deepEqual(args.pos, corner);
        blocks.delete(String(corner));
        return { broken: true };
      case 'place_block':
        blocks.set(String(args.pos), stone.id);
        if (blocks.size === 18 && blocks.get(String(corner)) === stone.id) throw done;
        return { blockAtPos: stone.id };
      default: assert.fail(name);
    }
  };
  await assert.rejects(castPortalOnDryBank(action, { origin: [-150, 99, -253], front: [-1, 0], path: [] }),
    error => error === done);
});
