const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const bed = [0, 65, 0];
const head = [1, 65, 0];
const bedItem = 'minecraft:red_bed';
const plank = 'minecraft:oak_planks';
const door = 'minecraft:oak_door';
const torch = 'minecraft:torch';
const glass = 'minecraft:glass';

function ground() {
  const blocks = new Map();
  for (let x = -8; x <= 8; x++) {
    for (let z = -8; z <= 8; z++) {
      blocks.set(`${x},63,${z}`, 'minecraft:stone');
      blocks.set(`${x},64,${z}`, 'minecraft:dirt');
    }
  }
  blocks.set(String(bed), bedItem);
  blocks.set(String(head), bedItem);
  return blocks;
}

function scan(blocks, center = bed, size = [17, 7, 17]) {
  const cells = [];
  for (const [id, b] of blocks) {
    const [x, y, z] = id.split(',').map(Number);
    if ([x, y, z].every((n, axis) => Math.abs(n - center[axis]) <= Math.floor(size[axis] / 2))) cells.push({ x, y, z, b });
  }
  return { cells };
}

test('KzdSPL: craft an axe before the next camp timber search once two logs are in hand', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [33, 67, 29], table: [34, 67, 30] };
  const slots = ['stone_pickaxe', 'furnace'].map(item => ({ id: 'minecraft:' + item, count: 1 }));
  slots.push({ id: 'minecraft:birch_log', count: 2 }, { id: 'minecraft:stick', count: 3 },
    { id: 'minecraft:mutton', count: 4 });
  const crafts = [];
  const search = new Error('Next timber search');
  const action = async name => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 4551,
      position: { x: 31.256, y: 67, z: 32.767 }, threats: [], crosshair: { pos: camp.table } };
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [{ x: 34, y: 67, z: 30, b: 'minecraft:crafting_table' }] };
    if (name === 'look' || name === 'stop') return {};
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    if (name === 'scan_blocks') throw search;
    assert.fail(name);
  };
  await assert.rejects(adoptAtNight(action, camp, async (id, count) => {
    crafts.push(id);
    slots.push({ id, count });
  }, { housePlanks: 56 }), search);
  assert.deepEqual(crafts, ['minecraft:birch_planks', 'minecraft:wooden_axe']);
});

test('dfQkuw: use safe daylight to gather timber for the planned house beyond the camp reserve', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const { starterHousePlanks } = await import('./expedition-house.mjs');
  const target = starterHousePlanks();
  assert.equal(target, 56);
  const camp = { bed: [187, 63, -69], table: [187, 63, -67] };
  async function searchedForTimber({ housePlanks = target, birch = 6, timeOfDay = 6099, threats = [] } = {}) {
    let searched = false;
    const slots = [
      { id: 'minecraft:oak_log', count: 2 }, { id: 'minecraft:birch_log', count: birch },
      { id: 'minecraft:mutton', count: 4 }, { id: 'minecraft:stick', count: 3 },
      { id: 'minecraft:stone_pickaxe', count: 1 }, { id: 'minecraft:furnace', count: 1 },
    ];
    const action = async (name, args) => {
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 17, timeOfDay,
        position: { x: 187.97, y: 63.5625, z: -69.916 }, threats };
      if (name === 'get_inventory') return { slots };
      if (name === 'get_entities') return { entities: [] };
      if (name === 'get_blocks') return { cells: [] };
      if (name === 'scan_blocks') {
        assert.ok(args.blocks.includes('birch_log'));
        searched = true;
        return { matches: [] };
      }
      assert.fail(name);
    };
    const cooking = new Error('Started preparing fuel');
    await assert.rejects(adoptAtNight(action, camp, () => { throw cooking; }, { housePlanks }), e => e === cooking);
    return searched;
  }
  assert.equal(await searchedForTimber(), true);
  assert.equal(await searchedForTimber({ birch: 12 }), false);
  assert.equal(await searchedForTimber({ housePlanks: 0 }), false);
  assert.equal(await searchedForTimber({ timeOfDay: 10300 }), false);
  assert.equal(await searchedForTimber({ threats: [{ distance: 11 }] }), false);
});

test('starter architecture fits the original bed and constrains model choices to surveyed sites and stock', async () => {
  const { designStarterHouse, surveyHouseSites } = await import('./expedition-house.mjs');
  const blocks = ground();
  const sites = surveyHouseSites(scan(blocks), bed);
  assert.ok(sites.length > 1);
  assert.ok(sites.every(site => site.floor.length === 4 && !site.floor.some(([x, , z]) => z === 0 && (x === 0 || x === 1))));
  const stock = new Map([[plank, 55]]);
  const invalid = await designStarterHouse(sites, stock, async () => ({
    name: 'Invented', siteId: 'unseen', wall: 'minecraft:gold_block', roof: plank,
  }));
  assert.equal(invalid.provider, 'local');
  assert.equal(invalid.siteId, sites[0].id);
  assert.equal(invalid.wall, plank);
  const chosen = await designStarterHouse(sites, stock, async () => ({
    name: 'The morning porch', siteId: sites.at(-1).id, wall: plank, roof: plank, provider: 'vision',
  }));
  assert.equal(chosen.siteId, sites.at(-1).id);
  assert.equal(chosen.provider, 'vision');
  blocks.delete(String(head));
  assert.deepEqual(surveyHouseSites(scan(blocks), bed), []);
});

async function buildCottage(t, interruption, stopAt = 1) {
  const { buildStarterHouse, surveyHouseSites } = await import('./expedition-house.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-house-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const blocks = ground();
  const plan = surveyHouseSites(scan(blocks), bed).at(-1);
  const inventory = new Map([[plank, 60], [door, 0], [glass, 1], [torch, 4]]);
  const items = [...inventory.keys()];
  const groundY = plan.door[1];
  let feet = plan.entrance;
  let selected;
  let lookedAt;
  let doorOpen = false;
  let uses = 0;
  const camp = { bed, table: [-7, 65, -7] };
  let tableOpen = false;
  let hole;
  const dug = [];
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
      food: 18, timeOfDay: 3000, threats: [], crosshair: { pos: lookedAt },
      position: { x: feet[0] + 0.5, y: feet[1], z: feet[2] + 0.5 } };
    if (name === 'get_blocks') {
      const view = scan(blocks, args.center, args.size);
      if (hole && !blocks.has(String(hole)) && args.size[0] > 1 && stopAt === 4) {
        const [x, y, z] = hole;
        view.cells.push({ x, y, z, b: 'minecraft:air' });
      }
      return view;
    }
    if (name === 'get_inventory') return { slots: items.flatMap((id, slot) => inventory.get(id) > 0
      ? [{ id, slot, count: inventory.get(id) }] : []) };
    if (name === 'select_slot') {
      selected = items[args.slot];
      return { mainHand: { id: selected } };
    }
    if (name === 'break_block') {
      assert.notEqual(blocks.get(String(args.pos)), bedItem);
      assert.ok(blocks.has(String(args.pos)), 'never mine a missing tile twice');
      dug.push(String(args.pos));
      blocks.delete(String(args.pos));
      if (interruption && dug.length === stopAt) {
        hole = args.pos;
        throw new Error('client disconnected after digging');
      }
      return { broken: true };
    }
    if (name === 'place_block') {
      assert.ok(inventory.get(selected) > 0);
      assert.ok(!blocks.has(String(args.pos)));
      blocks.set(String(args.pos), selected);
      if (selected === door) blocks.set(String([args.pos[0], groundY + 1, args.pos[2]]), selected);
      inventory.set(selected, inventory.get(selected) - 1);
      return { placed: true, blockAtPos: selected };
    }
    if (name === 'look') {
      lookedAt = args.at ?? plan.door;
      return {};
    }
    if (name === 'stop') {
      tableOpen = false;
      return {};
    }
    if (name === 'interact_block') {
      if (String(args.pos) === String(camp.table)) {
        tableOpen = true;
        return { success: true };
      }
      assert.deepEqual(args.pos, plan.door);
      uses++;
      doorOpen = !doorOpen;
      return { success: true };
    }
    if (name === 'go_to') {
      if (!doorOpen && blocks.get(String(plan.door)) === door && String(args.pos) === String(plan.entrance)) {
        return { arrived: false, reason: `blocked by ${door} at ${plan.door} (feet)` };
      }
      feet = args.pos;
      return { arrived: true };
    }
    if (name === 'move') return { completed: false };
    assert.fail(`Unexpected action ${name}`);
  };
  const craft = async (item, amount) => {
    assert.ok(tableOpen);
    assert.equal(item, door);
    assert.equal(amount, 1);
    inventory.set(plank, inventory.get(plank) - 6);
    inventory.set(door, 3);
  };
  const run = () => buildStarterHouse(action, craft, camp, report, {
    design: async () => ({ siteId: plan.id, name: 'The morning porch', wall: plank, roof: plank, provider: 'test' }),
  });
  if (interruption) {
    await assert.rejects(run(), /client disconnected/);
    interruption(blocks, hole);
  }
  const candidate = await run();
  return { candidate, blocks, doorOpen, uses, report, dug, hole, run };
}

test('the builder closes a working door, preserves both bed halves and attests the shell and light', async t => {
  const { candidate, blocks, doorOpen, uses, report } = await buildCottage(t);
  assert.equal(candidate?.home, 'The morning porch');
  assert.equal(doorOpen, false);
  assert.equal(uses, 2);
  assert.equal(blocks.get(String(head)), bedItem);
  assert.equal(blocks.get(String(bed)), bedItem);
  const evidence = JSON.parse(await readFile(join(report, 'house-build.json'), 'utf8'));
  assert.equal(evidence.status, 'verified');
  assert.ok(Object.values(evidence.features).every(Boolean));
});

test('a restart between digging and laying a floorboard finishes the original cottage', async t => {
  for (const board of [1, 2, 3, 4]) {
    const { candidate, blocks, dug, hole, uses } = await buildCottage(t, () => {}, board);
    assert.equal(candidate?.home, 'The morning porch');
    assert.equal(blocks.get(String(hole)), plank);
    assert.equal(new Set(dug).size, 4);
    assert.equal(dug.length, 4);
    assert.equal(uses, 2);
  }
});

test('a resumed floor repair leaves a changed block alone and requires intact backing', async t => {
  const occupied = await buildCottage(t, (blocks, pos) => blocks.set(String(pos), 'minecraft:chest'));
  assert.equal(occupied.candidate, undefined);
  assert.equal(occupied.blocks.get(String(occupied.hole)), 'minecraft:chest');
  assert.equal(occupied.dug.length, 1);
  const gap = await buildCottage(t, (blocks, [x, y, z]) => blocks.delete(String([x, y - 1, z])));
  assert.equal(gap.candidate, undefined);
  assert.equal(gap.blocks.has(String(gap.hole)), false);
  assert.equal(gap.dug.length, 1);
  const [x, y, z] = gap.hole;
  gap.blocks.set(String([x, y - 1, z]), 'minecraft:stone');
  assert.equal((await gap.run())?.home, 'The morning porch');
  assert.equal(gap.dug.length, 4);
});

test('ih9Kua: full stone flooring around a dirt bedroom supports the cottage and its porch', async () => {
  const { surveyHouseSites } = await import('./expedition-house.mjs');
  const { hasDrySupport } = await import('./expedition-navigation.mjs');
  const blocks = ground();
  const porch = [-1, 65, 1];
  const fits = () => surveyHouseSites(scan(blocks), bed).some(site => String(site.door) === String(porch));
  for (const floor of ['smooth_stone', 'polished_andesite', 'polished_diorite', 'polished_granite', 'tuff']) {
    for (let x = -4; x <= 5; x++) for (let z = -4; z <= 5; z++) {
      if (x < 0 || x > 1 || z < 0 || z > 2) blocks.set([x, 64, z].join(','), 'minecraft:' + floor);
    }
    assert.equal(fits(), true, floor);
  }
  for (const floor of ['smooth_stone_slab', 'polished_andesite_stairs', 'lava', 'air']) {
    blocks.set('-1,64,1', 'minecraft:' + floor);
    assert.equal(hasDrySupport('minecraft:' + floor), false);
    assert.equal(fits(), false, floor);
  }
});
