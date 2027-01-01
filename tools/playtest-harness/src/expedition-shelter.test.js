const assert = require('node:assert/strict');
const test = require('node:test');

const cell = (x, y, z, type) => ({ x, y, z, b: `minecraft:${type}` });
const bed = [3, 64, 0];
const door = [1, 64, 0];
const entrance = [0, 64, 0];
const inside = [2, 64, 0];
const house = [
  ...[-1, 0, 1, 2, 3, 4].map(x => cell(x, 63, 0, 'oak_planks')),
  cell(3, 64, 0, 'red_bed'), cell(4, 64, 0, 'red_bed'),
  cell(1, 64, 0, 'oak_door'), cell(1, 65, 0, 'oak_door'),
  cell(2, 66, 0, 'oak_planks'), cell(3, 66, 0, 'oak_planks'),
];

async function setCampTable(camp, position, cells, reach = () => ({ ok: true })) {
  const { placeCampWorkbench } = await import('./expedition-home.mjs');
  const table = { id: 'minecraft:crafting_table', slot: 1, count: 1 };
  const action = async (name, args) => {
    if (name === 'observe') return { position, health: 20, onGround: true };
    if (name === 'get_inventory') return { slots: [table] };
    if (name === 'select_slot') return { mainHand: table };
    if (name === 'get_blocks') return { cells };
    if (name === 'can_reach') return reach(args);
    if (name === 'place_block') {
      cells.push(cell(...args.pos, 'crafting_table'));
      return { placed: true, blockAtPos: table.id };
    }
    assert.fail(name);
  };
  return placeCampWorkbench(action, camp, false);
}

test('7vqX3q: keep the step just inside the door clear when porch stairs lead to the yard', async () => {
  const camp = { bed: [-143, 71, 183], door: [-146, 71, 182], entrance: [-148, 70, 182] };
  const cells = [cell(-145, 70, 182, 'oak_planks'), cell(-144, 70, 182, 'oak_planks'),
    cell(-144, 70, 181, 'oak_planks')];
  assert.deepEqual(await setCampTable(camp, { x: -144.63, y: 71, z: 183.62 }, cells), [-144, 71, 181]);
});

test('3KFJsw: leave a way out beside both halves of the bed when setting down a workbench', async () => {
  const camp = { bed: [-171, 63, 34], door: [-174, 63, 36], entrance: [-175, 63, 36] };
  const position = { x: -172.216, y: 63, z: 36.494 };
  const floor = [cell(-172, 62, 35, 'grass_block'), cell(-171, 62, 35, 'grass_block'),
    cell(-171, 63, 34, 'blue_bed'), cell(-172, 63, 34, 'blue_bed'), cell(-171, 63, 36, 'furnace')];
  assert.equal(await setCampTable(camp, position, [...floor]), undefined);
  assert.deepEqual(await setCampTable(camp, position, [...floor, cell(-173, 62, 34, 'grass_block'),
    cell(-173, 62, 37, 'grass_block')]), [-173, 63, 37]);
});

test('2uVMLo: skip an optional workbench through the wall and use a reachable spot', async () => {
  const camp = { bed: [-171, 63, 34], door: [-174, 63, 36], entrance: [-175, 63, 36] };
  const position = { x: -172.216, y: 63, z: 36.494 };
  const yard = [cell(...camp.door, 'spruce_door'), cell(-174, 64, 36, 'spruce_door'),
    cell(-175, 62, 34, 'snow_block'), cell(-174, 64, 35, 'blue_ice'),
    cell(-175, 62, 38, 'grass_block'), cell(-175, 63, 38, 'short_grass')];
  const reach = ({ pos, operation }) => {
    assert.equal(operation, pos[0] === -175 && pos[2] === 38 ? 'block' : 'place');
    return pos[0] < -174 ? { ok: false, status: 'blocked', blockedAt: [-174, 64, 35] } : { ok: true };
  };
  assert.equal(await setCampTable(camp, position, [...yard], reach), undefined);
  assert.deepEqual(await setCampTable(camp, position, [...yard, cell(-170, 62, 38, 'stone')], reach),
    [-170, 63, 38]);
});

test('6iF7re: a hut with no floor left for a table sends the player out the door to set it in the yard', async () => {
  const { placeCampWorkbench } = await import('./expedition-home.mjs');
  const camp = { bed: [768, 64, -211], door: [770, 64, -212], entrance: [771, 64, -212] };
  const table = { id: 'minecraft:crafting_table', slot: 1, count: 1 };
  let outside = false;
  const cells = [cell(770, 64, -212, 'jungle_door'), cell(770, 65, -212, 'jungle_door')];
  for (let x = 764; x <= 775; x++) for (let z = -216; z <= -208; z++) cells.push(cell(x, 63, z, 'sand'));
  const yard = ([x]) => x >= 772;
  const action = async (name, args) => {
    if (name === 'observe') return { position: outside ? { x: 771.5, y: 64, z: -211.5 } : { x: 767.5, y: 64, z: -211.5 },
      health: 20, onGround: true };
    if (name === 'get_inventory') return { slots: [table] };
    if (name === 'select_slot') return { mainHand: table };
    if (name === 'get_blocks') return { cells: outside || args.size.every(n => n === 1) ? cells : cells.filter(c => c.b.endsWith('door')) };
    if (name === 'interact_block') return { success: true };
    if (name === 'go_to') { outside = true; return { arrived: true, position: [771.5, 64, -211.5] }; }
    if (name === 'can_reach') return { ok: true };
    if (name === 'place_block') {
      if (!outside || !yard(args.pos)) return { ok: false, status: 'blocked' };
      cells.push(cell(...args.pos, 'crafting_table'));
      return { placed: true, blockAtPos: table.id };
    }
    assert.fail(name);
  };
  const placed = await placeCampWorkbench(action, camp);
  assert.ok(outside, 'walked out of the hut');
  assert.ok(placed && placed[0] >= 772, `table in the yard, got ${placed}`);
});

test('a sheltered bed needs a complete bed, overhead cover and a supported doorway', async () => {
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  assert.deepEqual(shelteredBed(house, bed), { bed, door, entrance, inside });
  assert.equal(shelteredBed(house.filter(c => !(c.x === 4 && c.y === 64)), bed), undefined);
  assert.equal(shelteredBed(house.filter(c => c.y !== 66), bed), undefined);
  assert.equal(shelteredBed(house.filter(c => !(c.x === 0 && c.y === 63)), bed), undefined);
});

test('n5d9iR: step through soft snow to the bed in a covered camp without a door', async () => {
  const { prepareAdoptionCamp } = await import('./expedition-home.mjs');
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  const bed = [-204, 82, -249];
  const workbench = [-205, 82, -253];
  const start = [-203, 81, -247];
  const landing = [-203, 82, -249];
  const wall = [cell(-203, 82, -248, 'snow_block'), cell(-203, 83, -248, 'snow_block')];
  const cells = [
    cell(...bed, 'red_bed'), cell(-205, 82, -249, 'red_bed'), cell(...workbench, 'crafting_table'),
    ...[-205, -204, -203].flatMap(x => [cell(x, 81, -249, 'snow_block'), cell(x, 84, -249, 'snow_block')]),
    cell(-203, 81, -248, 'snow_block'), cell(-203, 80, -247, 'grass_block'), ...wall,
  ];
  assert.equal(shelteredBed(cells, bed), undefined, 'a caller needing a closable door must still get one');
  const open = cells => shelteredBed(cells, bed, { allowOpen: true });
  assert.deepEqual(open(cells).inside, landing);
  assert.deepEqual(open(cells.filter(c => !wall.includes(c))).snow, []);
  assert.equal(open(cells.filter(c => c.y !== 80)), undefined);
  assert.equal(open([...cells, cell(-203, 84, -248, 'sand')]), undefined);
  assert.equal(open([...cells, cell(-202, 83, -248, 'water')]), undefined);
  assert.equal(open([...cells, cell(-203, 83, -247, 'stone')]), undefined);
  let tile = start;
  let aim;
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 10, timeOfDay: 10977, threats: [],
        position: { x: tile[0] + 0.5, y: tile[1], z: tile[2] + 0.5 },
        crosshair: aim && { type: 'block', pos: aim, block: String(aim) === String(bed) ? 'minecraft:red_bed' : 'minecraft:snow_block' } };
      case 'get_inventory': return { slots: [] };
      case 'scan_blocks': return { matches: args.blocks?.some(id => id.endsWith('_log')) ? [] : [{ positions: [bed] }] };
      case 'get_blocks': return { cells };
      case 'look': aim = args.at; return {};
      case 'break_block': cuts.push(args.pos); return { broken: true };
      case 'go_to': tile = args.pos; return { arrived: true };
      default: assert.fail(name);
    }
  };
  const camp = await prepareAdoptionCamp(action, () => assert.fail('already furnished'), async () => false);
  assert.deepEqual(cuts, [[-203, 83, -248], [-203, 82, -248]]);
  assert.deepEqual(tile, landing);
  assert.deepEqual(camp, { bed, table: workbench });
});

test('kaPVbP: when there are no sheep, look for a real bed near a sighted villager', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  let x = -36;
  let looked = false;
  let found = false;
  const approaching = new Error('Walking to the house');
  const fields = Array.from({ length: 36 }, (_, i) => cell(i - 36, 63, 0, 'sand'));
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 18, threats: [],
        position: { x: x + 0.5, y: 64, z: 0.5 } };
      case 'get_inventory': return { slots: [] };
      case 'scan_blocks':
        if (x === -36) return { matches: [] };
        assert.ok(looked && x >= -29);
        found = true;
        return { matches: [{ positions: [bed] }] };
      case 'get_entities':
        if (args.type !== 'minecraft:villager') return { entities: [] };
        looked = true;
        return { entities: [{ id: 77, type: 'minecraft:villager', pos: [-13.5, 64, 0.5], distance: 23 }] };
      case 'get_blocks': return { cells: [...fields, ...house] };
      case 'go_to':
        assert.ok(looked, 'Check for a village before wandering away from the houses');
        assert.ok(Array.isArray(args.pos) && args.pos[0] > x, 'Walk on dry ground toward the houses');
        if (found) throw approaching;
        x = args.pos[0];
        return { arrived: true, position: [x + 0.5, 64, 0.5], player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, async () => {}), error => error === approaching);
});

test('aEEUwJ: look for an out-of-range furnished bed near a live villager before following it', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const start = [-50, 64, 0];
  const villager = { id: 77, type: 'minecraft:villager', pos: [2.5, 34, 0.5], distance: 60 };
  const ground = Array.from({ length: 13 }, (_, i) => cell(start[0] + i, 63, 0, 'grass_block'));
  const walking = new Error('Walking toward the sheltered bed');
  const decisions = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 18, threats: [],
        position: { x: start[0] + 0.5, y: 64, z: 0.5 } };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: args.type === villager.type ? [villager] : [] };
      case 'scan_blocks': {
        const center = args.center ?? start;
        assert.ok(args.radius <= 32, 'The bridge caps the scan radius at 32');
        return { matches: bed.every((value, axis) => Math.abs(value - center[axis]) <= args.radius)
          ? [{ positions: [bed] }] : [] };
      }
      case 'get_blocks': return { cells: [...house, ...ground] };
      case 'go_to':
        assert.match(decisions.at(-1), /see a bed/i);
        assert.ok(args.pos[0] > start[0], 'Begin a dry approach toward the bed');
        throw walking;
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, async () => {},
    decision => decisions.push(decision)), error => error === walking);
});

test('VKGxPg: a hungry scout approaches the snow-covered doorstep of a packed ice house', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const bed = [-285, 103, -172];
  const cells = [
    ...[-176, -175, -174, -173].map(z => cell(-305, 102, z, 'grass_block')),
    ...Array.from({ length: 21 }, (_, i) => cell(-305 + i, 102, -172, 'grass_block')),
    cell(...bed, 'blue_bed'), cell(-285, 103, -171, 'blue_bed'),
    cell(-288, 103, -172, 'spruce_door'), cell(-288, 104, -172, 'spruce_door'),
    cell(-285, 106, -172, 'packed_ice'), cell(-287, 106, -172, 'packed_ice'),
    cell(-289, 103, -172, 'snow'),
  ];
  const walking = new Error('Walking to shelter');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 18.5, food: 6, timeOfDay: 10392,
        position: { x: -304.59, y: 103, z: -175.5 } };
      case 'get_inventory': return { slots: [] };
      case 'scan_blocks': return { matches: [{ positions: [bed] }] };
      case 'get_blocks': return { cells };
      case 'get_entities': assert.fail('Started another sheep search beside a reachable bed');
      case 'look': return {};
      case 'go_to':
        assert.deepEqual(args.pos, [-305, 103, -172]);
        throw walking;
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, async () => {}), error => error === walking);
});

test('VKGxPg: a snow block roof and wool floor shelter the second village bed', async () => {
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  const bed = [-282, 104, -152];
  const cells = [
    cell(...bed, 'white_bed'), cell(-282, 104, -151, 'white_bed'),
    cell(-283, 104, -149, 'spruce_door'), cell(-283, 105, -149, 'spruce_door'),
    cell(-282, 106, -152, 'snow_block'), cell(-283, 106, -150, 'snow_block'),
    cell(-282, 103, -152, 'light_gray_wool'), cell(-283, 103, -150, 'light_gray_wool'),
    cell(-283, 103, -149, 'light_gray_wool'), cell(-283, 103, -148, 'grass_block'),
    cell(-283, 104, -148, 'snow'),
  ];
  assert.deepEqual(shelteredBed(cells, bed)?.entrance, [-283, 104, -148]);
  cells.at(-1).b = 'minecraft:powder_snow';
  assert.equal(shelteredBed(cells, bed), undefined);
});

test('a savanna village house accepts full acacia wood below its bed and doorway', async () => {
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  const bed = [-2, 107, 33];
  const door = [-1, 107, 35];
  const inside = [-1, 107, 34];
  const entrance = [-1, 107, 36];
  const house = [
    cell(-2, 106, 33, 'acacia_wood'), cell(-1, 106, 34, 'acacia_wood'),
    cell(-1, 106, 35, 'acacia_wood'), cell(-1, 106, 36, 'dirt'),
    cell(-2, 107, 33, 'red_bed'), cell(-2, 107, 32, 'red_bed'),
    cell(-1, 107, 35, 'acacia_door'), cell(-1, 108, 35, 'acacia_door'),
    cell(-2, 111, 33, 'acacia_planks'), cell(-1, 111, 34, 'acacia_planks'),
  ];
  assert.deepEqual(shelteredBed(house, bed), { bed, door, entrance, inside });
});

test('a generated desert house provides a bed on smooth sandstone under a cut sandstone ceiling', async () => {
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  const bed = [139, 70, 166];
  const door = [138, 70, 168];
  const inside = [138, 70, 167];
  const entrance = [138, 70, 169];
  const shelter = [
    cell(139, 70, 165, 'green_bed'), cell(...bed, 'green_bed'),
    cell(139, 69, 166, 'smooth_sandstone'), cell(138, 69, 167, 'smooth_sandstone'),
    cell(138, 69, 168, 'smooth_sandstone'), cell(138, 69, 169, 'smooth_sandstone'),
    cell(...door, 'jungle_door'), cell(138, 71, 168, 'jungle_door'),
    cell(139, 72, 166, 'smooth_sandstone_slab'), cell(138, 72, 167, 'smooth_sandstone_slab'),
  ];
  assert.deepEqual(shelteredBed(shelter, bed), { bed, door, inside, entrance });
  for (const entry of shelter.filter(block => block.b.endsWith('_slab'))) entry.b = 'minecraft:cut_sandstone';
  assert.deepEqual(shelteredBed(shelter, bed), { bed, door, inside, entrance });
});

test('village doorsteps give the shelter route a supported landing beyond the stairs', async () => {
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  const interior = house.filter(c => !(c.x <= 0 && c.y === 63));
  for (const stairs of ['oak_stairs', 'cobblestone_stairs']) {
    const yard = cell(-1, 62, 0, 'dirt_path');
    const porch = cell(0, 63, 0, stairs);
    const expected = { bed, door, entrance: [-1, 63, 0], inside };
    assert.deepEqual(shelteredBed([...interior, porch, yard], bed), expected);
    assert.equal(shelteredBed([...interior, porch], bed), undefined);
    assert.equal(shelteredBed([...interior, porch, yard, cell(0, 64, 0, 'oak_fence')], bed), undefined);
  }
});

test('a stone scout walks out over a clear stair before retracing the room (S4VTIs)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { onGround: true, position: { x: -382.453, y: 79, z: -342.499 } };
  const previous = [-383, 79, -342];
  const here = [-383, 79, -343];
  const room = [
    cell(-383, 78, -342, 'oak_planks'), cell(-383, 78, -343, 'oak_planks'), cell(-383, 83, -343, 'oak_planks'),
    cell(-382, 78, -343, 'cobblestone'), cell(-382, 79, -343, 'oak_door'), cell(-382, 80, -343, 'oak_door'),
    cell(-381, 78, -343, 'oak_stairs'), cell(-381, 82, -343, 'oak_stairs'),
  ];
  const scout = async (...yard) => {
    const walks = [];
    await stepOut(async (name, args) => {
      if (name === 'get_blocks') return { cells: [...room, ...yard] };
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      return { arrived: true };
    }, player, [previous, here], undefined, 'stone');
    return walks;
  };
  const path = cell(-380, 77, -343, 'dirt_path');
  assert.deepEqual(await scout(path), [[-380, 78, -343]]);
  assert.deepEqual(await scout(path, cell(-381, 79, -343, 'oak_fence')), [previous]);
  assert.deepEqual(await scout(cell(-380, 77, -343, 'water')), [previous]);
});

test('a bed far below the wool scout needs an observed dry approach', async () => {
  const { findShelteredBed } = await import('./expedition-shelter.mjs');
  const player = { position: { x: -18.5, y: 85, z: 0.5 } };
  const landing = cell(-19, 84, 0, 'stone');
  const slope = Array.from({ length: 16 }, (_, index) => cell(-18 + index, 83 - index, 0, 'stone'));
  slope.push(cell(0, 64, 1, 'stone'), cell(-1, 65, 1, 'stone'), cell(-2, 66, 1, 'stone'),
    cell(-3, 67, 1, 'stone'));
  const action = route => async (name, args) => {
    if (name === 'scan_blocks') return { matches: [{ positions: [bed] }] };
    assert.equal(name, 'get_blocks');
    if (String(args.center) === String(bed)) return { cells: house };
    return { cells: [...house, landing, ...route], stats: { unloadedChunks: 0 } };
  };
  assert.equal(await findShelteredBed(action([]), player, new Set()), undefined);
  const reachable = await findShelteredBed(action(slope), player, new Set());
  assert.deepEqual(reachable?.entrance, entrance);
  assert.ok(reachable.approach.cells.includes(landing));
});

test('a hillside house that needs a long climb is scouted before committing to the door', async () => {
  const { findShelteredBed } = await import('./expedition-shelter.mjs');
  const player = { position: { x: -20.5, y: 56, z: 0.5 } };
  const ridge = Array.from({ length: 21 }, (_, index) => cell(-21 + index, Math.min(55 + index, 63), 0, 'grass_block'));
  const scan = route => async (name, args) => {
    if (name === 'scan_blocks') return { matches: [{ positions: [bed] }] };
    assert.equal(name, 'get_blocks');
    if (String(args.center) === String(bed)) return { cells: house };
    return { cells: [...house, ...route], stats: { unloadedChunks: 0 } };
  };
  const reachable = await findShelteredBed(scan(ridge), player, new Set());
  assert.deepEqual(reachable?.entrance, entrance);
  assert.ok(reachable.approach?.cells.includes(ridge[0]));
  assert.equal(await findShelteredBed(scan(ridge.slice(0, 8)), player, new Set()), undefined);
});

test('the player enters through a wooden door and closes it from inside', async () => {
  const { enterShelter } = await import('./expedition-shelter.mjs');
  for (const startsOpen of [false, true]) {
    let open = startsOpen;
    let inHouse = false;
    const clicks = [];
    const action = async (name, args) => {
      if (name === 'go_to') {
        assert.deepEqual(args.pos, inside);
        if (open) inHouse = true;
        return { arrived: open };
      }
      if (name === 'look') return {};
      if (name === 'observe') return { crosshair: { pos: door } };
      if (name === 'interact_block') {
        assert.deepEqual(args.pos, door);
        clicks.push(inHouse);
        open = !open;
        return { success: true };
      }
      assert.fail(name);
    };
    assert.equal(await enterShelter(action, { door, entrance, inside }), true);
    assert.deepEqual(clicks, startsOpen ? [true] : [false, true]);
    assert.ok(inHouse && !open);
  }
});

test('a nearby house gives the Survival run a bed from a full block or lowered path', async () => {
  const { prepareAdoptionCamp } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, position: { x: 0.5, y: 64, z: 0.5 },
    crosshair: { pos: door } };
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return player;
      case 'scan_blocks':
        assert.ok(args.blocks.includes('minecraft:red_bed'));
        return { matches: [{ positions: [bed] }] };
      case 'get_blocks': return { cells: house };
      case 'go_to': return { arrived: true };
      case 'look': return {};
      case 'interact_block': return { success: true };
      default: assert.fail(`Unexpected ${name}`);
    }
  };
  assert.deepEqual(await prepareAdoptionCamp(action, () => assert.fail('No bed crafting needed'),
    () => assert.fail('No animal scouting needed')), { bed, door, entrance });
  player.position.y = 63.9375;
  assert.deepEqual(await prepareAdoptionCamp(action, () => assert.fail('No bed crafting needed'),
    () => assert.fail('No animal scouting needed')), { bed, door, entrance });
});

test('the wool scout returns to the placed table to craft the bed', async () => {
  const { prepareAdoptionCamp } = await import('./expedition-home.mjs');
  const table = [15, 80, 30];
  const player = { position: { x: 9.49, y: 84, z: 20.61 } };
  const slots = [{ id: 'minecraft:white_wool', count: 3 }, { id: 'minecraft:oak_planks', count: 3 }];
  let arrived = false;
  let opened = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots };
      case 'observe': return player;
      case 'scan_blocks':
        assert.ok(args.blocks.includes('minecraft:crafting_table'));
        return { matches: [{ name: 'minecraft:crafting_table', positions: [table] }] };
      case 'go_to':
        assert.deepEqual(args.pos, table);
        arrived = true;
        return { arrived };
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        assert.ok(arrived);
        opened = true;
        return { screenOpened: 'CraftingScreen' };
      default: assert.fail(`Unexpected ${name}`);
    }
  };
  const bedCrafted = new Error('Bed crafted');
  await assert.rejects(prepareAdoptionCamp(action, async (item, quantity) => {
    assert.ok(opened);
    assert.equal(item, 'minecraft:white_bed');
    assert.equal(quantity, 1);
    throw bedCrafted;
  }), error => error === bedCrafted);
});

test('the camp uses a bed in the backpack before scouting for wool', async () => {
  const { prepareAdoptionCamp } = await import('./expedition-home.mjs');
  const bedItem = 'minecraft:red_bed';
  const tableItem = 'minecraft:crafting_table';
  const campBed = [-3, 71, -11];
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 712,
    position: { x: -3.472, y: 71, z: -7.618 } };
  const slots = [
    { id: 'minecraft:cobblestone', slot: 4, count: 16 },
    { id: 'minecraft:cooked_beef', slot: 11, count: 64 },
    { id: bedItem, slot: 12, count: 1 },
    { id: tableItem, slot: 13, count: 1 },
  ];
  const blocks = [
    cell(-3, 70, -12, 'grass_block'), cell(-3, 70, -11, 'grass_block'),
    cell(-3, 70, -10, 'grass_block'), cell(-3, 71, -10, 'leaf_litter'), cell(-3, 72, -10, 'oak_leaves'),
    cell(-5, 70, -9, 'grass_block'), cell(-5, 72, -9, 'oak_leaves'),
  ];
  const crafted = [];
  let selectedSlot = 2;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots, selectedSlot };
      case 'get_container': return { slots: slots.map(({ slot }) => ({ slot, invSlot: slot, section: 'player' })) };
      case 'click_slot':
        slots.find(stack => stack.slot === args.slot).slot = args.hotbar;
        return {};
      case 'select_slot':
        selectedSlot = args.slot;
        return { mainHand: slots.find(stack => stack.slot === selectedSlot) };
      case 'observe': return player;
      case 'get_blocks': return { cells: blocks };
      case 'look':
      case 'stop': return {};
      case 'place_block': {
        const [stack] = slots.splice(slots.findIndex(entry => entry.slot === selectedSlot), 1);
        blocks.push({ x: args.pos[0], y: args.pos[1], z: args.pos[2], b: stack.id });
        return { placed: true, blockAtPos: stack.id };
      }
      case 'interact_block':
        if (args.face === 'up') {
          const [x, y, z] = args.pos;
          assert.deepEqual([x, y + 1, z], campBed);
          slots.splice(slots.findIndex(entry => entry.slot === selectedSlot), 1);
          blocks.push(cell(...campBed, 'red_bed'));
          blocks.push(cell(-3, 71, -12, 'red_bed'));
          return { success: true };
        }
        return { screenOpened: 'CraftingScreen' };
      case 'go_to':
        assert.deepEqual(args.pos, campBed);
        return { arrived: true };
      case 'scan_blocks':
      case 'get_entities': assert.fail('Started a bed or sheep search with a usable bed in the backpack');
      default: assert.fail(`Unexpected ${name}`);
    }
  };
  assert.deepEqual(await prepareAdoptionCamp(action, async item => crafted.push(item),
    () => assert.fail('No animal scouting needed')), { bed: campBed, table: [-5, 71, -9] });
  assert.deepEqual(crafted, ['minecraft:furnace']);
});

test('a camp uses the complete bed after the placement reply reports failure', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const item = 'minecraft:white_bed';
  const stack = { id: item, slot: 4, count: 1 };
  const player = { position: { x: -50.6313, y: 101, z: 37.8588 }, onGround: true };
  const foot = [-53, 100, 39];
  const head = [-54, 100, 39];
  const terrain = [cell(-53, 99, 39, 'grass_block'), cell(-54, 99, 39, 'grass_block'),
    cell(-53, 99, 38, 'grass_block'), cell(-53, 100, 40, 'grass_block')];
  let placed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: placed ? [] : [stack] };
      case 'select_slot':
        assert.equal(args.slot, stack.slot);
        return { mainHand: stack };
      case 'observe': return player;
      case 'get_blocks': return { cells: placed
        ? [cell(...foot, 'white_bed'), cell(...head, 'white_bed')] : terrain };
      case 'look': return {};
      case 'interact_block':
        assert.equal(placed, false, 'Check the existing bed before trying another spot');
        assert.deepEqual(args, { pos: [-53, 99, 39], face: 'up' });
        placed = true;
        return { success: false, result: 'Fail' };
      default: assert.fail(`Unexpected ${name}`);
    }
  };
  assert.deepEqual(await placeBeside(action, item), foot);
});

test('WzSNzE: clear the leaves blocking the carried bed and retry on the same support', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const stack = { id: 'minecraft:red_bed', slot: 4, count: 1 };
  const cover = [0, 77, 4];
  const terrain = [4, 5, 6].map(z => cell(0, 76, z, 'spruce_leaves'));
  terrain.push(cell(...cover, 'spruce_leaves'));
  let clicks = 0;
  const action = async (name, args, options) => {
    switch (name) {
      case 'observe': return { position: { x: 0.597, y: 76, z: 2.403 }, onGround: true };
      case 'get_inventory': return { slots: [stack] };
      case 'select_slot': return { mainHand: stack };
      case 'look': return {};
      case 'get_blocks': return { cells: [...terrain] };
      case 'get_entities': return { entities: [] };
      case 'break_block':
        assert.deepEqual(args.pos, cover);
        terrain.pop();
        return { broken: true };
      case 'interact_block':
        assert.deepEqual(args, { pos: [0, 76, 5], face: 'up' });
        assert.deepEqual(options, { allowPillar: false });
        clicks++;
        if (terrain.length === 4) return { status: 'blocked', blockedAt: cover };
        terrain.push(cell(0, 77, 5, 'red_bed'), cell(0, 77, 6, 'red_bed'));
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, stack.id, { required: false }), [0, 77, 5]);
  assert.equal(clicks, 2);
});

test('kIVtl8: a bed fits in the wall beside the player only when both halves clear the player', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const bed = { id: 'minecraft:yellow_bed', slot: 4, count: 1 };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 3, count: 1, maxDamage: 131 };
  const cell = (y, z, b = 'stone') => ({ x: -393, y, z, b: 'minecraft:' + b });
  const wall = [-46, -47].flatMap(z => [cell(90, z, 'dirt'), cell(91, z)]);
  for (const [z, fits] of [[-44.63, true], [-44.75, false]]) {
    let mainHand = bed, crosshair, placed = false;
    const cuts = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, crosshair,
          position: { x: -392.297, y: 90, z } };
        case 'get_inventory': return { mainHand, slots: [bed, pick] };
        case 'select_slot':
          mainHand = args.slot === pick.slot ? pick : bed;
          return { mainHand };
        case 'get_blocks': return { cells: placed ? [cell(91, -46, 'yellow_bed'), cell(91, -47, 'yellow_bed')] : wall };
        case 'look':
          crosshair = { pos: args.at, block: 'minecraft:stone' };
          return {};
        case 'break_block':
          assert.equal(mainHand.id, pick.id);
          cuts.push(args.pos);
          return { broken: true };
        case 'interact_block':
          assert.deepEqual(args.pos, [-393, 90, -46]);
          assert.equal(mainHand.id, bed.id);
          placed = true;
          return { success: true };
        default: assert.fail(name);
      }
    };
    const spot = await placeBeside(action, bed.id, { required: false });
    assert.deepEqual(spot, fits ? [-393, 91, -46] : undefined);
    assert.deepEqual(cuts, fits ? [[-393, 91, -46], [-393, 91, -47]] : []);
  }
});

test('j3mi6r: click the supported bed footprint instead of the adjacent trunk', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const item = 'minecraft:black_bed';
  const stack = { id: item, slot: 2, count: 1 };
  const foot = [14, 71, -141];
  const head = [13, 71, -141];
  const support = [14, 70, -141];
  const terrain = [cell(...support, 'grass_block'), cell(13, 70, -141, 'grass_block'),
    cell(14, 71, -140, 'spruce_log'), cell(15, 71, -142, 'crafting_table')];
  const player = { position: { x: 16.577, y: 70, z: -142.506 }, onGround: true };
  let used = false;
  let bedBlocks = [];
  const action = async (name, args, options) => {
    switch (name) {
      case 'get_inventory': return { slots: used ? [] : [stack] };
      case 'select_slot': return { mainHand: stack };
      case 'observe': return player;
      case 'look': return {};
      case 'get_blocks': return { cells: [...terrain, ...bedBlocks] };
      case 'get_entities': return { entities: [] };
      case 'place_block':
        used = true;
        return { placed: true, clicked: [14, 71, -140], face: 'north', blockAtPos: item };
      case 'interact_block':
        assert.deepEqual(args, { pos: support, face: 'up' });
        assert.deepEqual(options, { allowPillar: false });
        used = true;
        bedBlocks = [cell(...foot, 'black_bed'), cell(...head, 'black_bed')];
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, item), foot);
  assert.ok(used);
});

test('a missed observation after crafting the furnace does not lose the new camp', async () => {
  const { prepareAdoptionCamp } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const bedItem = 'minecraft:white_bed';
  const slots = ['white_wool', 'oak_planks', 'crafting_table', 'white_bed', 'cobblestone']
    .map((item, slot) => ({ id: `minecraft:${item}`, slot, count: 8 }));
  const player = { position: { x: 0.5, y: 64, z: 0.5 }, health: 20, food: 20, timeOfDay: 5900 };
  const blocks = [-3, -2, -1, 0, 1, 2, 3].flatMap(x => [-3, -2, -1, 0, 1, 2, 3]
    .map(z => cell(x, 63, z, 'grass_block')));
  const placed = {};
  const crafted = [];
  const moves = [];
  let selected;
  let observationsAfterFurnace = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots };
      case 'select_slot':
        selected = slots[args.slot].id;
        return { mainHand: { id: selected } };
      case 'observe':
        if (!crafted.includes('minecraft:furnace')) return player;
        return ++observationsAfterFurnace === 1 ? null : { ...player, timeOfDay: 12000 };
      case 'get_blocks': return { cells: blocks };
      case 'look':
      case 'stop': return {};
      case 'place_block': {
        const [x, y, z] = args.pos;
        placed[selected] = args.pos;
        blocks.push({ x, y, z, b: selected });
        return { placed: true, blockAtPos: selected };
      }
      case 'interact_block':
        if (args.face === 'up') {
          assert.equal(selected, bedItem);
          const [x, y, z] = args.pos;
          placed[bedItem] = [x, y + 1, z];
          blocks.push(cell(x, y + 1, z, 'white_bed'), cell(x + 1, y + 1, z, 'white_bed'));
          return { success: true };
        }
        assert.deepEqual(args.pos, placed[table]);
        return { screenOpened: 'CraftingScreen' };
      case 'go_to':
        moves.push(args.pos);
        return { arrived: true };
      default: assert.fail(`Unexpected ${name}`);
    }
  };
  const camp = await prepareAdoptionCamp(action, async item => crafted.push(item),
    () => assert.fail('No animal scouting needed'));
  assert.deepEqual(camp, { table: placed[table], bed: placed[bedItem] });
  assert.deepEqual(crafted, [bedItem, 'minecraft:furnace']);
  assert.equal(observationsAfterFurnace, 2);
  assert.deepEqual(moves, [camp.bed]);
});

test('a field camp stops chopping once it can pack the next stone kit', async () => {
  const { prepareAdoptionCamp } = await import('./expedition-home.mjs');
  const table = [95, 79, 19];
  const log = [96, 80, 20];
  const bedItem = 'minecraft:white_bed';
  const player = { position: { x: 94.554, y: 79, z: 20.486 }, health: 20, food: 18, timeOfDay: 6997 };
  const planks = { id: 'minecraft:oak_planks', count: 5 };
  const slots = [planks, { id: 'minecraft:birch_log', count: 1 }, { id: 'minecraft:stick', count: 1 },
    { id: 'minecraft:white_wool', count: 3 }, { id: 'minecraft:mutton', count: 6 },
    { id: 'minecraft:wooden_pickaxe', damage: 0, maxDamage: 59, count: 1 }];
  const blocks = [92, 93, 94, 95, 96].flatMap(x => [17, 18, 19, 20, 21]
    .map(z => cell(x, 78, z, 'grass_block')));
  blocks.push(cell(...table, 'crafting_table'), cell(...log, 'dark_oak_log'));
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots };
      case 'observe': return { ...player, crosshair: { pos: log } };
      case 'scan_blocks': return { matches: [{ positions: [table] }] };
      case 'get_blocks': return { cells: blocks };
      case 'go_to': return { arrived: true };
      case 'interact_block': {
        if (args.face !== 'up') return { screenOpened: 'CraftingScreen' };
        const [x, y, z] = args.pos;
        blocks.push(cell(x, y + 1, z, 'white_bed'), cell(x + 1, y + 1, z, 'white_bed'));
        return { success: true };
      }
      case 'select_slot': return { mainHand: { id: bedItem } };
      case 'look':
      case 'stop': return {};
      case 'break_block': assert.fail(`Chopped ${args.pos} with enough wood for the next kit`);
      default: assert.fail(`Unexpected ${name}`);
    }
  };
  const camp = await prepareAdoptionCamp(action, async item => {
    assert.equal(item, bedItem);
    planks.count -= 3;
    slots.push({ id: bedItem, slot: 6, count: 1 });
  });
  assert.deepEqual(camp.table, table);
  assert.ok(camp.bed);
});

test('the new camp looks away from the bed to eat before continuing camp work', async () => {
  const { prepareAdoptionCamp } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const bedItem = 'minecraft:white_bed';
  const meal = { id: 'minecraft:mutton', slot: 3, count: 3 };
  const slots = [
    { id: 'minecraft:white_wool', slot: 0, count: 3 },
    { id: 'minecraft:birch_planks', slot: 1, count: 5 },
    { id: table, slot: 2, count: 1 },
    meal,
  ];
  // 65t5M3: the first use at food 16 and time 2320 targeted the new bed.
  const player = { position: { x: 666.65, y: 69, z: -95.46 }, food: 16, health: 20, timeOfDay: 2320, pitch: 63 };
  const blocks = [664, 665, 666, 667, 668].flatMap(x => [-98, -97, -96, -95, -94].map(z => cell(x, 68, z, 'grass_block')));
  const placed = new Map();
  let selected;
  let uses = 0;
  let returnedToBed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots };
      case 'observe': return { ...player };
      case 'select_slot':
        selected = slots.find(stack => stack.slot === args.slot);
        return { mainHand: selected };
      case 'get_blocks': return { cells: blocks };
      case 'stop': return {};
      case 'look':
        player.pitch = args.pitch ?? 63;
        return {};
      case 'place_block': {
        const [x, y, z] = args.pos;
        placed.set(selected.id, args.pos);
        blocks.push({ x, y, z, b: selected.id });
        return { placed: true, blockAtPos: selected.id };
      }
      case 'interact_block':
        if (args.face === 'up') {
          assert.equal(selected.id, bedItem);
          const [x, y, z] = args.pos;
          placed.set(bedItem, [x, y + 1, z]);
          blocks.push(cell(x, y + 1, z, 'white_bed'), cell(x + 1, y + 1, z, 'white_bed'));
          return { success: true };
        }
        assert.deepEqual(args.pos, placed.get(table));
        return { screenOpened: 'CraftingScreen' };
      case 'use_item':
        assert.equal(selected.id, meal.id);
        assert.equal(args.ticks, 36);
        uses++;
        if (player.pitch < 0) {
          player.food += 2;
          meal.count--;
        }
        return { completed: true, food: player.food };
      case 'go_to':
        assert.deepEqual(args.pos, placed.get(bedItem));
        returnedToBed = true;
        return { arrived: true };
      default: assert.fail(`Unexpected ${name}`);
    }
  };
  await prepareAdoptionCamp(action, async (item, count) => {
    assert.equal(item, bedItem);
    slots.push({ id: item, slot: 4, count });
  }, () => assert.fail('The wool is already collected'));
  assert.equal(uses, 1);
  assert.equal(player.food, 18);
  assert.equal(meal.count, 2);
  assert.ok(returnedToBed);
});

test('an open door that blocks the walker at its hinge can be crossed on centered footing', async () => {
  const { enterShelter } = await import('./expedition-shelter.mjs');
  const player = { onGround: true, position: { x: 0.7, y: 64, z: 0.29 }, crosshair: { pos: door } };
  let open = true;
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'go_to': return { arrived: false, reason: 'blocked by minecraft:oak_door at 1,64,0 (feet)' };
      case 'observe': return player;
      case 'move':
        moves.push(args.yaw);
        assert.equal(args.back, true);
        if (player.position.z < 0.5 && args.yaw > 90) {
          player.position.z = 0.5;
          player.position.x = 1.1;
        } else if (args.yaw === 90 && player.position.z === 0.5) player.position.x = 2.5;
        return {};
      case 'look': return {};
      case 'interact_block':
        assert.ok(player.position.x > 2, 'Do not close the open door while still outside');
        open = !open;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await enterShelter(action, { door, entrance, inside }), true);
  assert.equal(moves.length, 2);
  assert.ok(moves[0] > 90);
  assert.equal(moves[1], 90);
  assert.equal(open, false);
});

test('a low door header stops auto-jump but allows a level return from a village path', async () => {
  const { enterShelter } = await import('./expedition-shelter.mjs');
  const door = [71, 71, 55];
  const incoming = { x: 71.48, y: 70.9375, z: 55.51 };
  const player = { onGround: true, position: incoming, crosshair: { pos: door } };
  let closedFromInside = false;
  const action = async (name, args) => {
    switch (name) {
      case 'go_to': return { arrived: false,
        reason: 'blocked by minecraft:acacia_log at 71,73,55 (above head (blocks jumping)); break it or go around' };
      case 'observe': return player;
      case 'move':
        assert.equal(args.back, true);
        assert.equal(args.jump, undefined);
        player.position = { x: 71.5, y: 71, z: 56.1 };
        return {};
      case 'look': return {};
      case 'interact_block':
        assert.deepEqual(args.pos, door);
        closedFromInside = player.position.z >= 56;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await enterShelter(action, { door, inside: [71, 71, 56] }));
  assert.equal(closedFromInside, true);
});

test('the savanna door exit clears an open hinge when the player is barely off center', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  const door = [-1, 107, 35];
  const player = { onGround: true, position: { x: -0.5158, y: 107, z: 34.7 } };
  const action = async (name, args) => {
    if (name === 'go_to') return { arrived: false, reason: 'blocked by minecraft:acacia_door at -1,107,35 (feet)' };
    if (name === 'observe') return player;
    assert.equal(name, 'move', 'Do not toggle an already open door');
    assert.equal(args.back, true, 'Forward pulses can auto-jump against the open hinge');
    if (args.yaw < 180) player.position.x = -0.5;
    if (args.yaw === 180 && player.position.x === -0.5) player.position.z = 36.3;
    return {};
  };
  assert.equal(await leaveShelter(action, { door, entrance: [-1, 107, 36] }), true);
});

test('a village door that closes again is retried from the same threshold', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  const door = [71, 71, 55];
  const entrance = [71, 71, 54];
  const player = { onGround: true, position: { x: 71.5, y: 71, z: 56.3 }, crosshair: { pos: door } };
  let toggles = 0;
  let open = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'look': return {};
      case 'move': return {};
      case 'interact_block':
        assert.deepEqual(args.pos, door);
        open = ++toggles === 2;
        return { success: true };
      case 'go_to':
        assert.deepEqual(args.pos, entrance);
        if (open) return { arrived: true };
        return { arrived: false, reason: 'blocked by minecraft:acacia_door at 71,71,55 (feet); break it or go around' };
      default: assert.fail(name);
    }
  };
  assert.equal(await leaveShelter(action, { door, entrance }), true);
  assert.equal(toggles, 2);
});

test('vftG11: a cliff stop on the porch counts only after the player stays on the dry step', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  const door = [159, 69, -334], entrance = [159, 69, -333];
  for (const landing of ['porch', 'drifted', 'wet']) {
    let open = false, walks = 0, checks = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'go_to':
          assert.deepEqual(args.pos, entrance);
          walks++;
          return open ? { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped', position: [159.5, 69, -332.86] }
            : { arrived: false, reason: 'blocked by minecraft:cobblestone at 159,71,-334 (above head (blocks jumping))',
              position: [159.51, 69, -333.49] };
        case 'observe':
          if (!open) return { inWorld: true, onGround: true, position: { x: 159.51, y: 69, z: -333.49 },
            crosshair: { pos: [159, 70, -334], block: 'minecraft:spruce_door', face: 'north' } };
          checks++;
          return { inWorld: true, health: 20, onGround: true, inWater: landing === 'wet',
            position: { x: 159.5, y: 69, z: checks === 1 ? -332.86 : landing === 'drifted' ? -331.9 : -332.63 } };
        case 'interact_block':
          assert.equal(open, false, 'do not shut the door on the way out');
          open = true;
          return { success: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await leaveShelter(action, { door, entrance }), landing === 'porch', landing);
    assert.equal(walks, 2);
    if (landing === 'porch') assert.ok(checks >= 3, 'wait for the player to stop on the entrance');
  }
});

test('ZWOBCo opens the door straight ahead before backing into it under a low header', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  const door = [138, 65, 296];
  const entrance = [140, 64, 296];
  let open = false;
  const action = async (name, args) => {
    switch (name) {
      case 'go_to':
        assert.deepEqual(args.pos, entrance);
        return open ? { arrived: true } : { arrived: false,
          reason: 'blocked by minecraft:oak_planks at 138,67,296 (above head (blocks jumping))' };
      case 'observe': return { onGround: true, position: { x: 138.5125, y: 65, z: 296.5002 },
        crosshair: { pos: [138, 66, 296], block: 'minecraft:oak_door', face: 'west' } };
      case 'look': return {};
      case 'interact_block':
        assert.deepEqual(args.pos, [138, 66, 296]);
        open = true;
        return { success: true };
      default: assert.fail(`Unexpected ${name} with a closed door directly ahead`);
    }
  };
  assert.equal(await leaveShelter(action, { door, entrance }), true);
});

test('6Na5Kn opens the door from the center of the porch step before trying to sidestep', async () => {
  const { enterShelter } = await import('./expedition-shelter.mjs');
  const door = [-245, 89, -258];
  const upper = [-245, 90, -258];
  const inside = [-245, 89, -259];
  let open = false;
  let crossed = false;
  const action = async (name, args) => {
    if (name === 'go_to') {
      assert.deepEqual(args.pos, inside);
      if (!open) return { arrived: false, reason: 'blocked by minecraft:oak_door at -245,89,-258 (feet)' };
      crossed = true;
      return { arrived: true };
    }
    if (name === 'observe') return { onGround: true,
      position: crossed ? { x: -244.49, y: 89, z: -258.64 } : { x: -244.49999, y: 89, z: -256.7 },
      crosshair: { pos: upper, block: 'minecraft:oak_door', face: crossed ? 'west' : 'south' } };
    assert.equal(name, 'interact_block', 'Use the door already in sight before moving again');
    assert.deepEqual(args.pos, upper);
    open = !open;
    return { success: true };
  };
  assert.ok(await enterShelter(action, { door, inside }, { requireClosed: true }));
  assert.ok(crossed && !open);
});

test('FdxCUb uses the door already under the crosshair before walking down the step', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  const door = [2, 68, 91];
  const entrance = [4, 67, 91];
  const upper = [2, 69, 91];
  let open = false;
  const action = async (name, args) => {
    switch (name) {
      case 'go_to':
        assert.deepEqual(args.pos, entrance);
        return open ? { arrived: true } : { arrived: false, reason: 'timed out 1.99 blocks away' };
      case 'observe': return { onGround: true, position: { x: 2.5125, y: 68, z: 91.5208 },
        crosshair: { pos: upper, block: 'minecraft:oak_door', face: 'west' } };
      case 'interact_block':
        assert.deepEqual(args.pos, upper);
        open = !open;
        return { success: true };
      default: assert.fail(`Unexpected ${name} while already aimed at the door`);
    }
  };
  assert.equal(await leaveShelter(action, { door, entrance }), true);
});

test('SpUjt9: step over the sill from a lower path before toggling an open door', async () => {
  const { enterShelter } = await import('./expedition-shelter.mjs');
  const door = [121, 85, 33];
  const inside = [121, 85, 34];
  const player = { onGround: true, position: { x: 121.41, y: 84.9375, z: 32.7 },
    crosshair: { pos: [121, 86, 33], face: 'east' } };
  const action = async (name, args) => {
    switch (name) {
      case 'go_to': return { arrived: false,
        reason: 'blocked by minecraft:spruce_planks at 121,84,33 (feet); break it or go around' };
      case 'observe': return player;
      case 'move':
        assert.ok(args.back && !args.jump);
        player.position = { x: 121.5, y: 85, z: 34.2 };
        return {};
      case 'interact_block':
        assert.ok(player.position.z >= 34, 'only close the door from inside');
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await enterShelter(action, { door, inside }, { requireClosed: true }), true);
});

test('a low village doorway retries the door when the header masks a blocked exit', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  const door = [-1056, 68, -538];
  const entrance = [-1058, 67, -538];
  const player = { onGround: true, position: { x: -1055.5125, y: 68, z: -537.5 }, crosshair: { pos: door } };
  let toggles = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'look': return {};
      case 'move':
        if (toggles === 2) player.position = { x: -1057.5, y: 67, z: -537.5 };
        return {};
      case 'interact_block':
        assert.deepEqual(args.pos, door);
        toggles++;
        return { success: true };
      case 'go_to': return { arrived: false,
        reason: 'blocked by minecraft:mossy_cobblestone at -1056,70,-538 (above head (blocks jumping))' };
      default: assert.fail(name);
    }
  };
  assert.equal(await leaveShelter(action, { door, entrance }), true);
  assert.equal(toggles, 2);
});

test('a villager blocking the door interaction does not erase a verified arrival inside', async () => {
  const { enterShelter } = await import('./expedition-shelter.mjs');
  const door = [-403, 121, 97];
  const inside = [-403, 121, 96];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -402.48, y: 121, z: 96.19 }, crosshair: { type: 'entity', entity: 'minecraft:villager' } };
  const actions = [];
  const action = async (name, args) => {
    actions.push(name);
    switch (name) {
      case 'go_to':
        assert.deepEqual(args.pos, inside);
        return { arrived: true };
      case 'look': return {};
      case 'observe': return player;
      default: assert.fail('Only use the door if its block is visible');
    }
  };
  assert.equal(await enterShelter(action, { door, inside }), true);
  assert.equal(actions.filter(name => name === 'go_to').length, 1);
  player.threats = [{ distance: 4 }];
  assert.equal(await enterShelter(action, { door, inside }), false);
});

test('a player halfway through a doorway settles before retrying a timed-out walk', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  let observations = 0;
  let exited = false;
  const action = async (name, args) => {
    switch (name) {
      case 'go_to': return { arrived: false, reason: 'timed out 0.99 blocks away' };
      case 'observe':
        observations++;
        return { onGround: observations > 1,
          position: { x: exited ? 0.5 : 1.49, y: observations === 1 ? 64.97 : 64, z: 0.54 } };
      case 'move':
        assert.ok(observations > 1);
        assert.equal(args.back, true);
        assert.ok(args.yaw > 270 && args.yaw < 290);
        exited = true;
        return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await leaveShelter(action, { door, entrance }), true);
  assert.ok(exited);
});


test('a paired shelter keeps the door open until Mushroom is confirmed inside', async () => {
  const { enterShelter } = await import('./expedition-shelter.mjs');
  const door = [1, 64, 0];
  const inside = [2, 64, 0];
  let dogInside = false;
  let doorUses = 0;
  const action = async (name, args) => {
    if (name === 'go_to') {
      assert.deepEqual(args.pos, inside);
      return { arrived: true };
    }
    if (name === 'look') return true;
    if (name === 'observe') return { crosshair: { pos: door } };
    if (name === 'interact_block') {
      assert.ok(dogInside);
      doorUses++;
      return { success: true };
    }
    assert.fail(name);
  };
  const options = { beforeClosing: async () => dogInside };
  assert.equal(await enterShelter(action, { door, inside }, options), false);
  assert.equal(doorUses, 0);
  dogInside = true;
  assert.equal(await enterShelter(action, { door, inside }, options), true);
  assert.equal(doorUses, 1);
});

test('qVj8Ut: use a snowy village bed under a blue ice roof', async () => {
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  const bed = [-39, 63, 8];
  const cells = [
    cell(...bed, 'blue_bed'), cell(-39, 63, 7, 'blue_bed'),
    cell(-39, 62, 8, 'grass_block'), cell(-39, 62, 7, 'grass_block'),
    cell(-39, 65, 8, 'packed_ice'), cell(-39, 65, 7, 'blue_ice'),
    cell(-37, 66, 9, 'blue_ice'), cell(-37, 62, 9, 'grass_block'),
    cell(-37, 63, 10, 'spruce_door'), cell(-37, 64, 10, 'spruce_door'),
    cell(-37, 62, 10, 'grass_block'), cell(-37, 62, 11, 'dirt_path'),
  ];
  assert.deepEqual(shelteredBed(cells, bed),
    { bed, door: [-37, 63, 10], entrance: [-37, 63, 11], inside: [-37, 63, 9] });
});

test('HirNWY: a sheltered bed seen 30 blocks up stays the destination when no dry walk reaches it', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  // The trial had blue beds at y148 while scouting at y118: scanned, verified, then forgotten.
  const high = house.map(block => ({ ...block, y: block.y + 30 }));
  const fields = Array.from({ length: 41 }, (_, i) => cell(i - 40, 63, 0, 'snow_block'));
  const reports = [];
  const walking = new Error('Walked');
  let target;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 5, threats: [],
        position: { x: -19.5, y: 64, z: 0.5 } };
      case 'get_inventory': return { slots: [] };
      case 'scan_blocks': return { matches: [{ positions: [[bed[0], bed[1] + 30, bed[2]]] }] };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: [...fields, ...high] };
      case 'go_to': target = args.pos; throw walking;
      case 'look': case 'move': return {};
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, async () => {},
    async line => reports.push(line)), error => error === walking);
  assert.equal(reports.at(-1), 'I can see a bed. Making a way up to the house.');
  assert.ok(target[0] > -20, `walks toward the house, not ${target}`);
});

test('x8urJE: try the village again from fresh ground around a ravine', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  let x = 80;
  const retry = new Error('Fresh village approach');
  const path = Array.from({ length: 32 }, (_, i) => cell(80 + i, 70, 254, 'grass_block'));
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 17, threats: [],
        position: { x: x + 0.5, y: 71, z: 254.5 } };
      case 'get_inventory': return { slots: [] };
      case 'scan_blocks': return { matches: [] };
      case 'get_entities': {
        if (args.type !== 'minecraft:villager') return { entities: [] };
        const pos = x === 80 ? [32.5, 64, 312.01] : [52.49, 66, 317.14];
        return { entities: [{ type: args.type, pos, distance: Math.hypot(x + 0.5 - pos[0], 71 - pos[1], 254.5 - pos[2]) }] };
      }
      case 'get_blocks': return { cells: x < 96 ? path : path.concat(
        Array.from({ length: 11 }, (_, i) => cell(96, 70, 255 + i, 'grass_block'))) };
      case 'go_to':
        if (x === 96) {
          assert.ok(args.pos[2] > 254, 'Turn toward the village at the dry fork');
          throw retry;
        }
        x++;
        return { arrived: true, position: [x + 0.5, 71, 254.5], player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, async () => {}), error => error === retry);
});

test('iUzpFU: short grass on both sides of the village door leaves the bed accessible', async () => {
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  const cells = [
    ...[177, 178].flatMap(x => [cell(x, 67, 82, 'acacia_wood'), cell(x, 68, 82, 'orange_bed')]),
    cell(177, 72, 82, 'acacia_planks'), cell(179, 72, 81, 'acacia_planks'),
    cell(179, 67, 81, 'acacia_wood'), cell(179, 68, 81, 'short_grass'),
    cell(180, 67, 81, 'acacia_wood'), cell(180, 68, 81, 'acacia_door'), cell(180, 69, 81, 'acacia_door'),
    cell(181, 67, 81, 'dirt_path'), cell(181, 68, 81, 'short_grass'),
  ];
  const target = [177, 68, 82];
  assert.deepEqual(shelteredBed(cells, target), {
    bed: target, door: [180, 68, 81], entrance: [181, 68, 81], inside: [179, 68, 81],
  });
  assert.equal(shelteredBed([...cells, cell(181, 69, 81, 'stone')], target), undefined);
});

test('fU8ogt leaves through the oak door without handing its frame to digging recovery', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  let open = false;
  const action = async (name, args, options) => {
    if (name === 'go_to') {
      assert.equal(options?.nativeWalkOnly, true);
      return open ? { arrived: true } : { arrived: false,
        reason: 'blocked by minecraft:cobblestone at 512,66,-144 (above head (blocks jumping)); break it or go around' };
    }
    if (name === 'observe') return { onGround: true, position: { x: 512.5002, y: 64, z: -143.5125 },
      crosshair: { pos: [512, 65, -144], block: 'minecraft:oak_door', face: 'south' } };
    assert.equal(name, 'interact_block');
    assert.deepEqual(args.pos, [512, 65, -144]);
    open = true;
    return { success: true };
  };
  assert.equal(await leaveShelter(action, { door: [512, 64, -144], entrance: [512, 63, -146] }), true);
});

test('dgdmdl: walk across supported carpet to a covered bed without cutting it', async () => {
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  const bed = [65, 91, -154];
  const cells = [
    cell(...bed, 'red_bed'), cell(65, 91, -155, 'red_bed'), cell(69, 91, -155, 'crafting_table'),
    ...[65, 66, 67, 68].map(x => cell(x, 90, -154, 'snow_block')),
    ...[65, 66].map(x => cell(x, 93, -154, 'snow_block')),
    ...[66, 67, 68].map(x => cell(x, 91, -154, 'white_carpet')),
  ];
  const open = cells => shelteredBed(cells, bed, { allowOpen: true });
  assert.deepEqual(open(cells), { bed, inside: [66, 91, -154], entrance: [68, 91, -154],
    snow: [], table: [69, 91, -155] });
  assert.equal(open(cells.filter(c => c.x !== 67 || c.y !== 90)), undefined);
});

test('8mXjBa: descend a surveyed shelf toward a village instead of retracing the ridge', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const position = { x: -449.52, y: 100, z: 99.5 };
  const villager = { type: 'minecraft:villager', pos: [-445.5, 64, 175.5], distance: 84.19 };
  const cells = [cell(-450, 99, 99, 'grass_block'), cell(-449, 100, 99, 'grass_block'),
    cell(-450, 97, 100, 'grass_block'), cell(-450, 98, 100, 'snow'),
    cell(-450, 96, 101, 'grass_block'), cell(-449, 97, 101, 'grass_block'),
    cell(-449, 96, 102, 'grass_block'), cell(-448, 96, 102, 'grass_block'),
    cell(-447, 97, 102, 'grass_block'), cell(-446, 97, 102, 'grass_block')];
  const descended = new Error('Walking down to the next terrace');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 12, threats: [], position };
      case 'get_inventory': return { slots: [] };
      case 'scan_blocks': return { matches: [] };
      case 'get_entities': return { entities: args.type === villager.type ? [villager] : [] };
      case 'get_blocks': return { cells, stats: { unloadedChunks: 0 } };
      case 'go_to':
        assert.deepEqual(args.pos, [-450, 98, 100]);
        throw descended;
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, async () => {}), e => e === descended);
});

test('BhK4Rr: line up with the opening when the walk catches the post beside the door', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  const door = [374, 69, 1];
  const entrance = [372, 68, 1];
  let position = { x: 375.3, y: 69, z: 2.68 };
  let steps = 0;
  const action = async (name, args) => {
    if (name === 'go_to') return { arrived: false,
      reason: 'blocked by minecraft:white_terracotta at 374,69,2 (feet); break it or go around' };
    if (name === 'observe') return { inWorld: true, position, onGround: true };
    assert.equal(name, 'move', 'Get in front of the doorway before trying to use it');
    assert.ok(args.back);
    if (!steps++) {
      // Back northwest from the wall onto the door line.
      assert.ok(args.yaw > 270 && args.yaw < 360);
      position = { x: 375.3, y: 69, z: 1.5 };
    } else {
      position = { x: 372.5, y: 68, z: 1.5 };
    }
  };
  assert.ok(await leaveShelter(action, { door, entrance }));
  assert.equal(steps, 2);
});

test('yGrH41: a table on a lone sea log under a canopy swims for the bank when every click grazes the log', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const stack = { id: 'minecraft:crafting_table', slot: 6, count: 1 };
  // Trial numbers: feet at 134.5, 63, -425.3 on a one-log stack; water all around, oak leaves from y=64 up.
  const terrain = [cell(134, 62, -426, 'oak_log'), cell(134, 61, -426, 'oak_log'), cell(133, 64, -426, 'oak_leaves')];
  for (let x = 126; x <= 142; x++) for (let z = -434; z <= -418; z++) for (const y of [61, 62]) {
    if (x !== 134 || z !== -426) terrain.push(x >= 140 ? cell(x, y, z, 'dirt') : cell(x, y, z, 'water'));
  }
  const swims = [];
  let placed = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, onGround: true, air: 300, position: { x: 134.5, y: 63, z: -425.3 } };
      case 'get_inventory': return { slots: [stack] };
      case 'select_slot': return { mainHand: stack };
      case 'get_blocks': return { cells: [...terrain] };
      case 'place_block': placed++; return { status: 'blocked', blockedAt: [134, 62, -426] };
      case 'get_entities': return { entities: [] };
      case 'look': case 'stop': return {};
      default: if (placed) swims.push(name); console.log(name, JSON.stringify(args)); return { success: true };
    }
  };
  await assert.rejects(placeBeside(action, stack.id), /No nearby supported position/);
  assert.ok(swims.length > 0, 'after every click grazed the log, swam off it instead of failing');
});

test('CEbwvX: a table with no footing on a felled trunk walks down to open ground before giving up', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const stack = { id: 'minecraft:crafting_table', slot: 6, count: 1 };
  // Trial numbers: feet at 2.7, 69, -0.46 on a lone trunk top; the surrounding ground is three blocks lower.
  const terrain = [cell(2, 68, -1, 'spruce_log'), cell(2, 67, -1, 'spruce_log'), cell(2, 66, -1, 'spruce_log')];
  for (let x = -6; x <= 10; x++) for (let z = -8; z <= 6; z++) {
    if (x !== 2 || z !== -1) terrain.push(cell(x, 66, z, 'grass_block'));
  }
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, onGround: true,
        position: moves.length ? { x: 4.5, y: 67, z: -1.5 } : { x: 2.7, y: 69, z: -0.46 } };
      case 'get_inventory': return { slots: [stack] };
      case 'select_slot': return { mainHand: stack };
      case 'get_blocks': return { cells: [...terrain] };
      case 'go_to': moves.push(args); return { success: true };
      case 'look': case 'stop': return {};
      case 'get_entities': return { entities: [] };
      default: return { placed: false };
    }
  };
  await assert.rejects(placeBeside(action, stack.id), /No nearby supported position/);
  assert.ok(moves.length > 0, 'walked toward open ground instead of failing at once');
});

test('y4vezF: a table on a branch stub four blocks above the forest floor climbs down before giving up', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const stack = { id: 'minecraft:crafting_table', slot: 6, count: 1 };
  // Trial numbers: feet at -16.57, 69, -463.5 on a log stub; grass floor at y64 so the stand is y65 (drop of 4).
  const terrain = [cell(-17, 68, -464, 'dark_oak_log')];
  for (let x = -25; x <= -9; x++) for (let z = -472; z <= -456; z++) terrain.push(cell(x, 64, z, 'grass_block'));
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, onGround: true,
        position: moves.length ? { x: -12.5, y: 65, z: -460.5 } : { x: -16.57, y: 69, z: -463.5 } };
      case 'get_inventory': return { slots: [stack] };
      case 'select_slot': return { mainHand: stack };
      case 'get_blocks': return { cells: terrain.filter(c => Math.abs(c.y - 69) <= (args.size[1] - 1) / 2) };
      case 'go_to': moves.push(args); return { success: true };
      case 'look': case 'stop': return {};
      case 'get_entities': return { entities: [] };
      default: return { placed: false };
    }
  };
  await assert.rejects(placeBeside(action, stack.id), /No nearby supported position/);
  assert.ok(moves.length > 0, 'walked down toward the forest floor instead of failing at once');
});

test('9ZB1qx: leaving a bed room with two doors in a row opens the inner door that blocks the walk', async () => {
  const { leaveShelter } = await import('./expedition-shelter.mjs');
  const door = [15, 91, 225];
  const inner = [17, 91, 225];
  const entrance = [14, 91, 225];
  const open = new Set();
  const player = { onGround: true, position: { x: 18.3, y: 91, z: 224.93 } };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { pos: player.aim } };
      case 'look': player.aim = args.at; return {};
      case 'move': return {};
      case 'interact_block': open.has(String(args.pos)) ? open.delete(String(args.pos)) : open.add(String(args.pos)); return { success: true };
      case 'go_to':
        if (!open.has(String(inner))) return { arrived: false, reason: 'blocked by minecraft:spruce_door at 17,91,225 (feet); break it or go around' };
        if (!open.has(String(door))) return { arrived: false, reason: 'blocked by minecraft:spruce_door at 15,91,225 (feet); break it or go around' };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await leaveShelter(action, { door, entrance }), true);
});

test('W4i97X: enter an igloo by its tunnel, not from a spot under the same dome', async () => {
  const { shelteredBed } = await import('./expedition-shelter.mjs');
  const bed = [277, 63, -220];
  // The surveyed igloo, x 272..280. S snow block, B bed, T workbench, c carpet, . air.
  const layers = {
    62: ['SSSSSSSSS', 'SSSSSSSSS', 'SSSSSSSSS', 'SSSSSSSSS', 'SSSSSSSSS', 'SSSSSSSSS', 'SSSSSSSSS', 'SSSSSSSSS', 'SSSSSSSSS'],
    63: ['..S.S....', '..S.S....', '.S...S...', '.S.ccc.S.', '..cccB.S.', '.TcccBS..', '.ScccS...', '..SSS....', '.........'],
    64: ['..S.S....', '..S.S....', '.S...S...', 'S.....S..', 'S.....S..', 'S.....S..', '.S...S...', '..SSS....', '.........'],
    65: ['...S.....', '...S.....', '..SSS....', '.S...S...', '.S...S...', '.S...S...', '..SSS....', '.........', '.........'],
    66: ['.........', '.........', '.........', '..SSS....', '..SSS....', '..SSS....', '.........', '.........', '.........'],
  };
  const names = { S: 'snow_block', B: 'red_bed', T: 'crafting_table', c: 'white_carpet' };
  const cells = Object.entries(layers).flatMap(([y, rows]) => rows.flatMap((row, dz) => [...row]
    .flatMap((b, dx) => names[b] ? [cell(272 + dx, Number(y), -224 + dz, names[b])] : [])));
  cells.push(...[273, 274, 275, 276, 277].map(x => cell(x, 62, -225, 'snow_block')));
  const site = shelteredBed(cells, bed, { allowOpen: true });
  assert.deepEqual(site.entrance, [275, 63, -225]);
  assert.deepEqual(site.snow, []);
  assert.deepEqual(site.route.at(-1), site.inside);
  assert.deepEqual(site.route[0], [275, 63, -220]);
});

test('423uXm: a bed found as the wool search runs out is still walked to', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  // The trial saw a bed and had walked 10 rounds toward it when the round limit ended the run.
  const fields = Array.from({ length: 24 }, (_, i) => cell(i - 24, 63, 0, 'grass_block'));
  let x = -14;
  let elsewhere = 392; // rounds spent scouting before the bed comes into view
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 18, threats: [],
        position: { x: x + 0.5, y: 64, z: 0.5 }, crosshair: { pos: door } };
      case 'get_inventory': return { slots: [] };
      case 'scan_blocks': return { matches: [{ positions: [bed] }] };
      case 'get_blocks': return { cells: [...fields, ...house] };
      case 'get_entities': return { entities: [] };
      case 'go_to':
        if (x >= 0) return { arrived: true };
        x++; // one block a round, so the walk outlasts the 8 rounds left
        return { arrived: true, position: [x + 0.5, 64, 0.5], player: { onGround: true } };
      case 'look': case 'move': return {};
      case 'interact_block': return { success: true };
      default: assert.fail(name);
    }
  };
  const found = await gatherWool(action, async () => false, undefined, async () => {}, async () => {}, [],
    { tendSupplies: async () => elsewhere-- > 0 });
  assert.deepEqual(found.bed, bed);
});

test('8GmanN: camp work never aims at stone buried behind other blocks', async () => {
  const { prepareCamp } = await import('./expedition-home.mjs');
  // The trial's stance, with a solid rock face to the south.
  const position = { x: -7.3, y: 67, z: -42.4 };
  const cells = [];
  for (let x = -10; x <= -5; x++) {
    for (let z = -42; z <= -39; z++) {
      for (let y = 66; y <= 70; y++) if (z > -42 || y === 66) cells.push(cell(x, y, z, 'stone'));
    }
  }
  const aimed = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { position, health: 20, food: 20, timeOfDay: 1900 };
      case 'get_inventory': return { slots: [{ slot: 0, id: 'minecraft:wooden_pickaxe', count: 1, maxDamage: 59 }] };
      case 'get_blocks': return { cells };
      case 'look': aimed.push(args.at); return {};
      case 'go_to': return { arrived: true };
      default: assert.fail(name);
    }
  };
  await prepareCamp(action, () => assert.fail('nothing to craft'), undefined, [-9, 67, -45], true);
  assert.ok(aimed.length > 0);
  for (const [, y, z] of aimed) assert.ok(z <= -41, `aimed at buried stone ${[y, z]}`);
});

test('b6abVp: a one-block doorstep over the path is jumped, not given up on', async () => {
  const { enterShelter } = await import('./expedition-shelter.mjs');
  const door = [253, 71, 11];
  const inside = [252, 71, 11];
  let jumped = false;
  const open = new Set();
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [], position: { x: 255.3, y: 69.94, z: 11.5 }, crosshair: {} };
      case 'look': return {};
      case 'move': jumped = jumped || args.jump === true; return {};
      case 'interact_block': return { success: true };
      case 'go_to': return jumped ? { arrived: true }
        : { arrived: false, reason: 'blocked by minecraft:grass_block at 254,69,11 (feet); break it or go around', position: [255.3, 69.94, 11.5] };
      default: assert.fail(name);
    }
  };
  await enterShelter(action, { door, inside });
  assert.equal(jumped, true);
});

test('ywN13T: a jump that does not move the player lines up across the door instead of repeating', async () => {
  const { enterShelter } = await import('./expedition-shelter.mjs');
  const door = [-335, 104, 211];
  const inside = [-335, 104, 210];
  let position = { x: -334.5, y: 103.94, z: 212.3 };
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [], position, crosshair: {} };
      case 'look': return {};
      case 'interact_block': return { success: true };
      case 'move':
        moves.push(args);
        if (args.jump) return { player: { position: [position.x, 104.96, position.z] } };
        position = { x: -334.5, y: 104, z: 210.5 };
        return {};
      case 'go_to': return { arrived: false, reason: 'blocked by minecraft:cobblestone at -335,103,211 (feet); break it or go around',
        position: [position.x, position.y, position.z] };
      default: assert.fail(name);
    }
  };
  assert.equal(await enterShelter(action, { door, inside }), true);
  assert.equal(moves.filter(move => move.jump).length, 1);
  assert.ok(moves.some(move => move.back));
});
