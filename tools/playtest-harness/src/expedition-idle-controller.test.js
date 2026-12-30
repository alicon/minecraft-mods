const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const pose = (gameTime, options = {}) => ({ inWorld: true, dimension: 'minecraft:overworld',
  gameTime, timeOfDay: 3_000, onGround: true, food: 18, health: 20, yaw: 0,
  position: { x: 0.5, y: 64, z: 0.5 }, threats: [], ...options });

test('the shared detector requires four native seconds of safe stillness without productive input', async () => {
  const { createIdleDetector } = await import('./expedition-idle-controller.mjs');
  const idle = createIdleDetector();
  idle.see('observe', pose(0));
  idle.see('look', { yaw: 90 });
  idle.see('break_block', { broken: false });
  idle.see('observe', pose(79));
  assert.equal(idle.isIdle(pose(79)), false);
  idle.see('observe', pose(80));
  assert.equal(idle.isIdle(pose(80)), true);
  idle.see('craft', { crafted: 1 });
  idle.see('observe', pose(90));
  assert.equal(idle.isIdle(pose(90)), false);
  idle.see('observe', pose(170, { position: { x: 1, y: 64, z: 0.5 } }));
  assert.equal(idle.isIdle(pose(170)), false);
  idle.see('observe', pose(250, { screen: 'InBedChatScreen' }));
  assert.equal(idle.isIdle(pose(251)), false);
});

test('d4laSP: after cutting a log in a wait, take the next chore without standing four seconds first', async () => {
  const { createIdleController } = await import('./expedition-idle-controller.mjs');
  const player = pose(5271, { timeOfDay: 5271, yaw: 179.07509, pitch: 4,
    position: { x: -29.496, y: 66, z: 130.485 } });
  const cells = [-31, -30, -27].map(x => ({ x, y: 66, z: 131, b: 'minecraft:short_grass' }));
  const cleared = [];
  let view;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: cells.filter(c => !cleared.includes(String([c.x, c.y, c.z]))) };
      case 'get_entities': return { entities: [] };
      case 'look': view = args; return;
      case 'observe': return { ...player, crosshair: { pos: view.at, block: 'minecraft:short_grass' } };
      case 'break_block': cleared.push(String(args.pos)); return { broken: true };
      default: assert.fail(name);
    }
  };
  const idle = createIdleController(action, { notice: async () => undefined });
  idle.restart({ ...player, gameTime: 5177 });
  const options = { anchor: [-28.5, 66, 130.5], due: 11500, leash: 4, tried: new Set() };
  await idle.pulse('before-bed', player, options);
  assert.equal(cleared.length, 1);
  idle.observe('break_block', { broken: true });
  // The trial's cuts were 22 ticks apart from start to next look.
  const next = { ...player, gameTime: 5293 };
  idle.observe('observe', next);
  assert.equal(await idle.pulse('between-objectives', next, options), undefined);
  await idle.pulse('before-bed', next, options);
  assert.equal(cleared.length, 2);
  idle.restart({ ...player, gameTime: 5315 });
  await idle.pulse('before-bed', { ...player, gameTime: 5316 }, options);
  assert.equal(cleared.length, 2, 'A new stretch of waiting starts with the usual pause');
});

test('a ready primary task prevents a fill and a later external reply stops an already-started fill', async () => {
  const { createIdleController, waitForIdleReply } = await import('./expedition-idle-controller.mjs');
  const calls = [];
  let ticks = 0;
  let reply;
  let finishedTurn;
  const action = async name => {
    calls.push(name);
    if (name === 'observe') return pose(ticks += 40);
    if (name === 'look') {
      queueMicrotask(() => reply('resume the main plan'));
      return new Promise(resolve => { finishedTurn = resolve; });
    }
    if (name === 'stop') {
      finishedTurn({ stopped: true });
      return {};
    }
    assert.fail(`Unexpected action ${name}`);
  };
  const idle = createIdleController(action, { notice: async () => ({ kind: 'idle' }) });
  idle.restart(pose(0));
  await idle.pulse('between-objectives', pose(80), { ready: () => true });
  assert.deepEqual(calls, []);

  action.idlePulse = idle.pulse;
  action.idleObserve = idle.observe;
  const result = await waitForIdleReply(action, () => new Promise(resolve => { reply = resolve; }), {
    activity: 'planner', start: pose(0), delay: async () => {},
  });
  assert.equal(result, 'resume the main plan');
  assert.deepEqual(calls, ['observe', 'observe', 'look', 'stop']);
});

test('idle pickup queries use an integer radius and honor the fractional camp leash', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(80, { position: { x: 2.5, y: 64, z: 0.5 } });
  const dirt = [0, 1, 2, 3].map(x => ({ x, y: 63, z: 0, b: 'minecraft:dirt' }));
  const apple = { id: 'minecraft:apple', count: 1 };
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: dirt };
      case 'get_entities':
        assert.deepEqual(args, { type: 'item', radius: 4 });
        return { entities: [
          { id: 10, pos: [3.6, 64, 0.5], item: apple },
          { id: 11, pos: [1.3, 64, 0.5], item: apple },
        ] };
      case 'observe': return player;
      case 'get_inventory': return { slots: pickedUp ? [apple] : [] };
      case 'go_to':
        assert.deepEqual(args.pos, [1, 64, 0], 'Leave the closer drop outside the camp leash alone');
        pickedUp = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const result = await doIdleWork(action, player, { anchor: [0.5, 64, 0.5], due: 200, tried: new Set(), leash: 2.5 });
  assert.deepEqual(result, { job: 'gather', arrived: true, item: apple.id, gathered: 1 });
});

test('WSjEbF: an empty daylight camp survey keeps the player within reach of the bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(4383, { timeOfDay: 4383, food: 20,
    position: { x: 73.49741609040613, y: 64, z: 64.41297919898102 } });
  const cells = [
    ...[71, 72, 73].map(x => ({ x, y: 63, z: 64, b: 'minecraft:grass_block' })),
    { x: 74, y: 64, z: 64, b: 'minecraft:grass_block' },
    ...[71, 72].map(x => ({ x, y: 64, z: 63, b: 'minecraft:white_bed' })),
  ];
  let turns = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: [] };
      case 'observe': return { ...player, gameTime: 4388 };
      case 'look':
        turns++;
        return {};
      case 'go_to': assert.fail(`Walked to ${args.pos} with no errand in the survey`);
      default: assert.fail(name);
    }
  };
  const options = { anchor: [72.5, 64, 63.5], due: 11_500, tried: new Set(), leash: 4 };
  assert.deepEqual(await doIdleWork(action, player, options), { job: 'survey' });
  assert.equal(await doIdleWork(action, player, options), undefined);
  assert.equal(turns, 1);
});

test('n9KANp: clear the bedside grass that would intercept feeding and recall before sleep', async () => {
  const { createIdleController } = await import('./expedition-idle-controller.mjs');
  const player = pose(5271, { timeOfDay: 5271, yaw: 179.07509, pitch: 4,
    position: { x: -29.496, y: 66, z: 130.485 } });
  const cells = [-31, -30, -27].map(x => ({ x, y: 66, z: 131, b: 'minecraft:short_grass' }));
  const cleared = [];
  let view;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: [] };
      case 'look': view = args; return;
      case 'observe': return { ...player, crosshair: { pos: view.at, block: 'minecraft:short_grass' } };
      case 'break_block': cleared.push(args.pos); return { broken: true };
      default: assert.fail(name);
    }
  };
  const idle = createIdleController(action, { notice: async () => undefined });
  idle.restart({ ...player, gameTime: 5177 });
  const options = { anchor: [-28.5, 66, 130.5], due: 11500, leash: 4, tried: new Set() };
  await idle.pulse('before-bed', player, options);
  assert.equal(cleared.length, 1);
  await idle.pulse('before-bed', { ...player, gameTime: 5371 }, options);
  assert.deepEqual(cleared, [[-30, 66, 131], [-31, 66, 131]]);
  assert.deepEqual(view, { yaw: player.yaw, pitch: player.pitch });
  await idle.pulse('before-bed', { ...player, gameTime: 5471 }, options);
  assert.equal(cleared.length, 2, 'leave distant grass and already tried tiles alone');
});

test('9JGbCu: a watcher survey leaves the bedside work for the next safe pulse', async () => {
  const { createIdleController } = await import('./expedition-idle-controller.mjs');
  const player = tick => pose(tick, { timeOfDay: tick, yaw: 266.20673, pitch: 4,
    position: { x: 202.9723, y: 68, z: -60.3987 } });
  const grass = { x: 203, y: 68, z: -62, b: 'minecraft:short_grass' };
  let aim;
  let scans = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': scans++; return { cells: [grass] };
      case 'look': aim = args.at; return;
      case 'observe': return { ...player(3143), crosshair: { pos: aim, block: grass.b } };
      case 'break_block': assert.deepEqual(args.pos, [203, 68, -62]); return { broken: true };
      default: assert.fail(name);
    }
  };
  const idle = createIdleController(action, { enabled: () => true,
    notice: async () => ({ kind: 'standing_over_single_block' }) });
  idle.restart(player(2964));
  const options = { anchor: [204.5, 68, -60.5], due: 11500, leash: 4, tried: new Set(), gatherSupplies: false };
  const pulse = tick => idle.pulse('before-bed', player(tick), options);
  assert.deepEqual(await pulse(3049), { job: 'survey' });
  assert.deepEqual(await pulse(3143), { job: 'clear-grass', block: grass.b, broken: true });
  assert.equal(await pulse(3230), undefined);
  const finished = scans;
  assert.equal(await pulse(3320), undefined);
  assert.equal(scans, finished, 'stop scanning after checking all reachable work');
});

async function clearedBedsideGrass(player, cells, anchor, attempts = 1, hit = aim => aim, activity = 'before-bed') {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const cleared = [];
  let aim;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: [] };
      case 'get_inventory': return { slots: [] };
      case 'look': aim = args.at; return;
      case 'observe': return { ...player, crosshair: { pos: hit(aim, cleared), block: 'minecraft:short_grass' } };
      case 'break_block': cleared.push(args.pos); return { broken: true };
      default: assert.fail(name);
    }
  };
  const options = { activity, anchor, due: 11_500, leash: 4, tried: new Set() };
  for (let i = 0; i < attempts; i++) await doIdleWork(action, player, options);
  return cleared;
}

test('JaYjpO: clear the grass beside the working furnace while dinner cooks', async () => {
  const player = pose(7074, { position: { x: -151.3, y: 63, z: 84.8 } });
  const cells = [
    { x: -153, y: 63, z: 84, b: 'minecraft:furnace' },
    { x: -154, y: 63, z: 84, b: 'minecraft:short_grass' },
    { x: -154, y: 63, z: 86, b: 'minecraft:short_grass' },
  ];
  const anchor = [-152.5, 63, 84.5];
  assert.deepEqual(await clearedBedsideGrass(player, cells, anchor, 2, undefined, 'cooking'), [[-154, 63, 84]]);
  assert.deepEqual(await clearedBedsideGrass(player, cells, anchor, 1, () => [-153, 63, 84], 'cooking'), []);
});

test('HgGWMO: pack the workbench one recipe at a time while three meals cook', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(6015, { timeOfDay: 6015, food: 20, position: { x: -145.636, y: 64, z: -8.503 } });
  const wait = { activity: 'cooking', anchor: [-144.5, 64, -8.5], due: 6433, tried: new Set() };
  const stock = { oak_log: 4, oak_planks: 2, stick: 3, stone_pickaxe: 1, mutton: 2 };
  const crafts = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: [{ x: -145, y: 64, z: -9, b: 'minecraft:furnace' }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: Object.entries(stock).map(([id, count]) => ({ id: 'minecraft:' + id, count })) };
    if (name === 'observe') return player;
    if (name === 'look') return;
    assert.equal(name, 'craft');
    crafts.push(args);
    return { success: true, crafted: args.count };
  };
  const work = () => doIdleWork(action, player, wait);
  assert.equal((await work())?.crafted, 4);
  assert.deepEqual(crafts, [{ item: 'minecraft:oak_planks', count: 4 }]);
  Object.assign(stock, { oak_log: 3, oak_planks: 6 });
  player.gameTime = 6112;
  assert.equal((await work())?.crafted, 1);
  assert.deepEqual(crafts[1], { item: 'minecraft:crafting_table', count: 1 });
  Object.assign(stock, { oak_planks: 2, crafting_table: 1 });
  player.gameTime = 6220;
  await work();
  assert.equal(crafts.length, 2, 'the packed kit needs no duplicate');
  Object.assign(stock, { oak_log: 0, stick: 1 });
  await work();
  assert.equal(crafts.length, 2, 'leave the last camp planks alone');
  stock.oak_log = 1;
  player.gameTime = 6417;
  await work();
  assert.equal(crafts.length, 2, 'yield to the finishing batch');
});

test('ZSfwtp: prepare fuel while dinner cooks so the next two portions can cook together', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const { campCookingFuel } = await import('./expedition-furnace.mjs');
  const player = pose(8337, { timeOfDay: 8337, food: 19, position: { x: 149.499, y: 116, z: 284.555 } });
  const wait = { activity: 'cooking', anchor: [148.5, 116, 285.5], due: 8851, tried: new Set(['look']) };
  const stock = { spruce_log: 3, stick: 2, stone_pickaxe: 1, crafting_table: 1, mutton: 3, cooked_mutton: 2 };
  const slots = () => Object.entries(stock).map(([id, count]) => ({ id: 'minecraft:' + id, count }));
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: [{ x: 148, y: 116, z: 285, b: 'minecraft:furnace' }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: slots() };
    if (name === 'observe') return player;
    assert.equal(name, 'craft');
    assert.deepEqual(args, { item: 'minecraft:spruce_planks', count: 4 });
    stock.spruce_log--;
    stock.spruce_planks = 4;
    return { success: true, crafted: 4 };
  };
  const work = () => doIdleWork(action, player, wait);
  assert.equal(campCookingFuel(slots(), stock.mutton - 1).meals, 1);
  assert.deepEqual(await work(), { job: 'camp-fuel', item: 'minecraft:spruce_planks', crafted: 4 });
  const fuel = campCookingFuel(slots(), stock.mutton - 1);
  assert.deepEqual([fuel.stack.id, fuel.items, fuel.meals], ['minecraft:spruce_planks', 2, 2]);
  assert.equal(await work(), undefined, 'one craft covers the batch');
  delete stock.spruce_planks;
  player.timeOfDay = 10_500;
  assert.equal(await work(), undefined, 'count the time left on the current batch before dusk');
  player.timeOfDay = 8337;
  stock.mutton = 1;
  assert.equal(await work(), undefined, 'keep Mushroom’s portion raw');
  Object.assign(stock, { mutton: 3, spruce_log: 1 });
  assert.equal(await work(), undefined, 'save the last log for camp');
});

test('HtPCO2: clear the nearer tuft before aiming through it at the far side of the bed', async () => {
  const player = pose(2749, { timeOfDay: 2749, position: { x: 14.776, y: 69, z: -176.601 } });
  const cells = [12, 13].map(x => ({ x, y: 69, z: -176, b: 'minecraft:short_grass' }));
  cells.push({ x: 12, y: 69, z: -177, b: 'minecraft:white_bed' });
  const near = [13, 69, -176];
  const cleared = await clearedBedsideGrass(player, cells, [13.5, 69, -176.5], 2,
    (aim, broken) => broken.length ? aim : near);
  assert.deepEqual(cleared, [near, [12, 69, -176]]);
});

test('qnxvQu: clear both tufts across the bed within Survival block reach', async () => {
  const player = pose(2828, { timeOfDay: 2828, position: { x: 82.9192, y: 72, z: -25.6407 } });
  const cells = [
    ...[-25, -24].map(z => ({ x: 82, y: 72, z, b: 'minecraft:white_bed' })),
    ...[81, 82].map(x => ({ x, y: 72, z: -23, b: 'minecraft:short_grass' })),
  ];
  const cleared = await clearedBedsideGrass(player, cells, [82.5, 72, -24.5], 2);
  assert.deepEqual(cleared, [[82, 72, -23], [81, 72, -23]]);
});

test('yefqaK: clear reachable grass beside the far half of the bed without walking', async () => {
  const player = pose(3958, { timeOfDay: 3958, food: 17, position: { x: 112.445, y: 71, z: 27.624 } });
  const cells = [
    ...[27, 28].map(z => ({ x: 110, y: 71, z, b: 'minecraft:brown_bed' })),
    ...[109, 110, 111].map(x => ({ x, y: 71, z: 29, b: 'minecraft:short_grass' })),
    { x: 114, y: 71, z: 26, b: 'minecraft:short_grass' },
  ];
  const cleared = await clearedBedsideGrass(player, cells, [110.5, 71, 27.5], 3);
  assert.deepEqual(cleared, [[111, 71, 29], [110, 71, 29], [109, 71, 29]]);
});

test('0VaiJi: clear grass on the step beside the bed before it blocks feeding Mushroom', async () => {
  const player = pose(7713, { timeOfDay: 7713, food: 19, position: { x: 44.49986, y: 68, z: 93.7 } });
  const target = [45, 69, 93];
  const cells = [
    ...[44, 45].map(x => ({ x, y: 68, z: 94, b: 'minecraft:brown_bed' })),
    { x: 46, y: 69, z: 92, b: 'minecraft:short_grass' },
    { x: 45, y: 69, z: 93, b: 'minecraft:short_grass' },
  ];
  const cleared = await clearedBedsideGrass(player, cells, [44.5, 68, 94.5]);
  assert.deepEqual(cleared, [target]);
});

test('IwrBHc: a before-bed survey keeps the clear view when the turn faces leaves', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(2502, { timeOfDay: 2502, food: 20, yaw: 95.56977, pitch: 4,
    position: { x: -65.23225914189261, y: 92, z: -53.420287281365994 },
    crosshair: { type: 'miss' } });
  const leaves = { type: 'block', pos: [-67, 93, -55], block: 'minecraft:birch_leaves', face: 'east' };
  for (const crosshair of [leaves, player.crosshair]) {
    const turns = [];
    const action = async (name, args) => {
      if (name === 'observe') return { ...player, gameTime: 2508, timeOfDay: 2508, yaw: 150.56976, crosshair };
      assert.equal(name, 'look');
      turns.push(args.yaw);
    };
    const job = await doIdleWork(action, player, {
      anchor: [-66.5, 92, -53.5], due: 11_500, tried: new Set(), leash: 4, lookOnly: true,
    });
    assert.deepEqual(job, { job: 'survey' });
    assert.deepEqual(turns, crosshair === leaves ? [150.56977, 95.56977] : [150.56977]);
  }
});

test('AgC1wm: a sheltered survey stops at a window instead of turning on to a wall', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const block = name => ({ type: 'block', block: `minecraft:${name}` });
  const player = pose(2502, { timeOfDay: 2502, yaw: 460.9079, pitch: 4,
    position: { x: 54.587, y: 72, z: 119.496 }, crosshair: block('spruce_door') });
  const turns = [];
  const walls = ['mossy_cobblestone', 'cobblestone', 'glass_pane', 'cobblestone'];
  const action = async (name, args) => {
    if (name === 'observe') return { ...player, crosshair: block(walls[turns.length - 1]) };
    assert.equal(name, 'look');
    turns.push(args.yaw);
  };
  const options = { anchor: [54.587, 72, 119.496], due: 11_500, lookOnly: true, leash: 0 };
  await doIdleWork(action, player, { ...options, tried: new Set() });
  assert.deepEqual(turns, [55, 110, 165].map(offset => player.yaw + offset));
  turns.length = 0;
  await doIdleWork(action, { ...player, crosshair: block('glass') }, { ...options, tried: new Set() });
  assert.deepEqual(turns, [player.yaw + 55, player.yaw]);
});

test('aKFdfA: look up from the leaf underfoot to survey camp after a descent', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(1714, { timeOfDay: 1714, food: 20, yaw: 251.55981, pitch: 85.70233,
    position: { x: 4.348863459615947, y: 72, z: -2.4496058454086778 },
    crosshair: { type: 'block', pos: [4, 71, -3], block: 'minecraft:spruce_leaves' } });
  const turns = [];
  const action = async (name, args) => {
    if (name === 'look') return turns.push(args);
    assert.equal(name, 'observe');
    const view = { ...player, ...turns.at(-1) };
    if (view.pitch === player.pitch) return view;
    // At eye level the first heading hits leaves, the next looks across camp.
    return { ...view, crosshair: turns.length === 1
      ? { ...player.crosshair, pos: [7, 73, -1] } : { type: 'miss' } };
  };
  await doIdleWork(action, player, {
    activity: 'before-bed', anchor: [2.5, 71, -0.5], due: 11_500, tried: new Set(), leash: 4, lookOnly: true,
  });
  assert.deepEqual(turns, [{ yaw: player.yaw + 55, pitch: 4 }, { yaw: player.yaw + 110, pitch: 4 }]);
});

test('8hlcjM: a before-bed survey turns past close leaves to a clear view', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(6379, { timeOfDay: 6379, food: 19, yaw: 0.011427044, pitch: 4,
    position: { x: 278.4999183485148, y: 73, z: 816.5942638268748 },
    crosshair: { type: 'block', pos: [278, 74, 817], block: 'minecraft:oak_leaves' } });
  const cells = [{ x: 278, y: 74, z: 817, b: 'minecraft:oak_leaves' },
    { x: 277, y: 74, z: 817, b: 'minecraft:oak_leaves' }];
  const turns = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') {
      const gameTime = 6383 + turns.length * 5;
      return { ...player, gameTime, timeOfDay: gameTime, yaw: turns.at(-1),
        crosshair: turns.length <= 1
          ? { type: 'block', pos: [277, 74, 817], block: 'minecraft:oak_leaves' }
          : { type: 'miss' } };
    }
    assert.equal(name, 'look');
    turns.push(args.yaw);
  };
  assert.deepEqual(await doIdleWork(action, player, {
    anchor: [279.5, 73, 816.5], due: 11_500, tried: new Set(), leash: 4,
  }), { job: 'survey' });
  // Skip the first sector covered by leaves. A blocked camera still overrides the scan.
  assert.deepEqual(turns, [player.yaw + 110, player.yaw + 165]);

  turns.length = 0;
  await doIdleWork(action, player, {
    anchor: [279.5, 73, 816.5], due: 11_500, tried: new Set(), leash: 4, lookOnly: true,
  });
  assert.deepEqual(turns, [player.yaw + 55, player.yaw + 110]);
});

test('rfrYDZ: collect a birch drop from dry footing inside the camp leash', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(6640, { timeOfDay: 6640, food: 20,
    position: { x: 87.45439571737883, y: 69, z: 19.650569146958468 } });
  const log = { id: 1647, pos: [90.34, 69, 19.05], item: { id: 'minecraft:birch_log', count: 1 } };
  const cells = [
    ...[87, 88, 90].map(x => ({ x, y: 68, z: 19, b: 'minecraft:grass_block' })),
    { x: 89, y: 68, z: 19, b: 'minecraft:dirt' },
    ...[88, 90].map(x => ({ x, y: 69, z: 19, b: 'minecraft:wildflowers' })),
    { x: 89, y: 71, z: 19, b: 'minecraft:birch_log' },
    { x: 86, y: 68, z: 19, b: 'minecraft:grass_block' },
  ];
  let carried = 6;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: [log] };
      case 'get_inventory': return { slots: [{ id: log.item.id, count: carried }] };
      case 'observe': return player;
      case 'go_to':
        assert.deepEqual(args.pos, [89, 69, 19]);
        assert.equal(args.stopDistance, 0.3);
        carried++;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const result = await doIdleWork(action, player, { anchor: [85.5, 69, 19.5], due: 11_500,
    tried: new Set(['89,69,19']), leash: 4 });
  assert.deepEqual(result, { job: 'gather', arrived: true, item: log.item.id, gathered: 1 });
});

test('rAlSVd: the bridge accepts the walk to a sapling just beyond camp', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(8720, { timeOfDay: 8720, position: { x: 20.50008, y: 64, z: 257.49212 } });
  const drop = { id: 1791, pos: [20.13, 64, 261.09], item: { id: 'minecraft:oak_sapling', count: 1 } };
  const cells = [257, 258, 259, 260, 261].map(z => ({ x: 20, y: 63, z, b: 'minecraft:grass_block' }));
  let collected = false;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [drop] };
    if (name === 'get_inventory') return { slots: collected ? [drop.item] : [] };
    if (name === 'observe') return player;
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [20, 64, 260]);
    assert.ok(args.stopDistance >= 0.3 && args.stopDistance <= 32, "'stopDistance' must be between 0.3 and 32");
    collected = true;
    return { arrived: true };
  };
  const result = await doIdleWork(action, player, {
    activity: 'before-bed', anchor: [19.5, 64, 257.5], due: 11_500, tried: new Set(['look']), leash: 4,
  });
  assert.deepEqual(result, { job: 'gather', arrived: true, item: drop.item.id, gathered: 1 });
});

test('onj3Fb: step down for a nearby sapling only with a dry way back', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(8074, { timeOfDay: 8074, position: { x: -41.657, y: 74, z: 179.510 } });
  const drop = { id: 2652, pos: [-44.46, 73, 180.07], item: { id: 'minecraft:oak_sapling', count: 1 } };
  const cells = [-42, -43, -44, -45].map(x => ({
    x, y: x < -43 ? 72 : 73, z: 179, b: 'minecraft:grass_block',
  }));
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [drop] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return player;
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    return { arrived: true };
  };
  const attempt = () => doIdleWork(action, player, {
    activity: 'before-bed', anchor: [-41.5, 74, 178.5], due: 11_500, tried: new Set(['look']), leash: 4,
  });
  await attempt();
  assert.deepEqual(walks, [[-45, 73, 179]]);
  cells.shift();
  assert.equal(await attempt(), undefined, 'skip the descent without confirmed footing back at camp');
});

test('KlNBjC: a dry step beside the seeds leaves them inside the pickup box', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5876, { timeOfDay: 5876, position: { x: 42.501, y: 67, z: -41.512 } });
  const drop = { id: 1451, pos: [43.51, 66, -39.74], item: { id: 'minecraft:wheat_seeds', count: 1 } };
  const cells = [-42, -41, -40].map(z => ({ x: 42, y: z === -40 ? 65 : 66, z, b: 'minecraft:grass_block' }));
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [drop] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return player;
    assert.equal(name, 'go_to');
    walks.push(args);
    return { arrived: true };
  };
  const attempt = () => doIdleWork(action, player, {
    activity: 'before-bed', anchor: [42.5, 67, -42.5], due: 11_500, tried: new Set(['look']), leash: 4,
  });
  await attempt();
  assert.deepEqual(walks.map(({ pos, stopDistance }) => [pos, stopDistance]), [[[42, 66, -40], 0.3]]);
  drop.pos[0] = 43.64;
  assert.equal(await attempt(), undefined, 'skip the walk if stopping short can leave the item out of reach');
});

test('neEMhd: turn around the table for a birch drop once the leaves clear', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(3728, { timeOfDay: 3728, food: 20, position: { x: -0.497, y: 70, z: -6.338 } });
  const log = { id: 692, pos: [-2.79, 70, -4.66], item: { id: 'minecraft:birch_log', count: 1 } };
  const cells = [
    ...[-1, -2, -3].flatMap(x => [-7, -6, -5].map(z => ({ x, y: 69, z, b: 'minecraft:grass_block' }))),
    { x: -2, y: 70, z: -6, b: 'minecraft:crafting_table' },
    ...[-6, -5].map(z => ({ x: -1, y: 70, z, b: 'minecraft:red_bed' })),
    { x: -2, y: 71, z: -7, b: 'minecraft:oak_leaves' },
  ];
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [log] };
    if (name === 'get_inventory') return { slots: walks.length === 2 ? [log.item] : [] };
    if (name === 'observe') return walks.length ? { ...player, position: { x: -2.5, y: 70, z: -6.5 } } : player;
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    return { arrived: true };
  };
  const attempt = (due = 11_500) => doIdleWork(action, player, {
    activity: 'before-bed', anchor: [-0.5, 70, -5.5], due, leash: 4, tried: new Set(['look']),
  });
  assert.equal(await attempt(), undefined);
  cells.pop();
  assert.equal(await attempt(3750), undefined, 'leave time for both legs');
  const result = await attempt();
  assert.deepEqual(walks, [[-3, 70, -7], [-3, 70, -5]]);
  assert.equal(result.gathered, 1);
});

test('ijfNB1: idle woodcutting skips a visible log across a gap', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const acrossGap = [64, 97, 34];
  const onDryGround = [61, 96, 34];
  const player = pose(6174, { timeOfDay: 6174, food: 20,
    position: { x: 61.4994019140956, y: 96, z: 33.42379865606483 } });
  const block = ([x, y, z], b) => ({ x, y, z, b: `minecraft:${b}` });
  const cells = [
    block(acrossGap, 'birch_log'), block([64, 96, 34], 'birch_log'),
    block([64, 95, 34], 'birch_log'), block([64, 98, 34], 'birch_leaves'),
    block([61, 95, 33], 'grass_block'), block([61, 95, 34], 'grass_block'),
    // A control log on the surveyed near bank is safe to collect.
    block(onDryGround, 'birch_log'), block([61, 98, 34], 'birch_leaves'),
  ];
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: [] };
      case 'observe': return { ...player, crosshair: { pos: aimed } };
      case 'look': aimed = args.at; return {};
      case 'break_block':
        assert.deepEqual(args.pos, onDryGround);
        return { broken: true };
      default: assert.fail(name);
    }
  };
  const result = await doIdleWork(action, player, {
    anchor: [59.5, 96, 32.5], due: 11_500, tried: new Set(), leash: 4,
  });
  assert.deepEqual(result, { job: 'gather-wood', block: 'minecraft:birch_log', broken: true });
});

test('only recent concrete watcher or noticer events supply idle context', async t => {
  const { idleNotice } = await import('./expedition-idle-controller.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'mushroom-idle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const now = Date.parse('2026-12-05T14:00:00Z');
  const encode = rows => rows.map(row => JSON.stringify(row) + '\n').join('');
  await writeFile(join(dir, 'actions.jsonl'), encode([
    { at: new Date(now - 80_000), action: 'noticed', kind: 'repeated_block' },
    { at: new Date(now - 1_000), action: 'look', details: 'idle' },
  ]));
  await writeFile(join(dir, 'watcher.jsonl'), encode([
    { observed_at: new Date(now - 5_000), noticed: [{ kind: 'idle' }] },
  ]));
  assert.deepEqual(await idleNotice(dir, now), { kind: 'idle', at: now - 5_000 });
  await writeFile(join(dir, 'watcher.jsonl'), encode([
    { observed_at: new Date(now - 5_000), noticed: [{ kind: 'idle' }] },
    { observed_at: new Date(now - 500), noticed: [] },
  ]));
  assert.equal(await idleNotice(dir, now), undefined);
});

test('a daytime adoption wait yields to idle work and gives the bed priority at bedtime', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [0, 64, 0];
  const calls = [];
  let daylight = true;
  let slept = false;
  const action = async (name, args) => {
    if (name === 'observe') return pose(slept ? 15_000 : daylight ? 4_000 : 13_000,
      { timeOfDay: slept ? 500 : daylight ? 4_000 : 13_000 });
    if (name === 'look') return {};
    if (name === 'get_entities') return { entities: slept ? [{ uuid: 'mushroom', health: 20 }] : [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'interact_block') {
      calls.push('sleep');
      assert.deepEqual(args.pos, bed);
      slept = true;
      return { screenOpened: 'InBedChatScreen' };
    }
    assert.fail(`Unexpected action ${name}`);
  };
  action.idlePulse = async (scope, player, options) => {
    calls.push(scope);
    assert.equal(scope, 'before-bed');
    assert.equal(player.timeOfDay, 4000);
    assert.ok(options.due <= 12_542);
    daylight = false;
    return { job: 'survey' };
  };
  assert.equal(await adoptAtNight(action, { bed }, () => {}, { fallen: 'older-dog', priorDog: 'mushroom' }), 'mushroom');
  assert.deepEqual(calls, ['before-bed', 'sleep']);
});

test('NzYf5U: resume unfinished shelter work once when the zombie clears in daylight', async () => {
  const camp = { bed: [842, 121, 906], door: [841, 121, 904], entrance: [841, 120, 902], table: [840, 120, 901] };
  const slots = [{ id: 'minecraft:wooden_pickaxe', count: 1, damage: 4, maxDamage: 59 },
    { id: 'minecraft:cobblestone', count: 4 }, { id: 'minecraft:mutton', count: 1 }];
  const checks = [[2351, 4.5, 'minecraft:zombie'], [2442, 14.2], [2533, 14.6]];
  assert.deepEqual(await shelterDepartures(camp, { x: 841.512, y: 121, z: 906.713 }, slots, checks), [2442]);
});

test('inH5oE: resume camp work again when a second threat clears before dusk', async () => {
  const camp = { bed: [24, 69, 37], door: [23, 69, 38], entrance: [21, 68, 38], table: [20, 68, 39] };
  const slots = [{ id: 'minecraft:wooden_pickaxe', count: 1, damage: 1, maxDamage: 59 },
    { id: 'minecraft:cobblestone', count: 1 }];
  const checks = [[1336, 7.2, 'minecraft:zombie_villager'], [1749, 11.4], [1841, 13],
    [3176, 11.6], [3267, 14.7], [3306, 14.7]];
  assert.deepEqual(await shelterDepartures(camp, { x: 25.532, y: 69, z: 38.5 }, slots, checks), [1841, 3267]);
});

async function shelterDepartures(camp, position, slots, checks) {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const exits = [];
  const done = new Error('End of bedside observations');
  const action = async (name, args) => {
    const [tick, distance, type = 'minecraft:creeper'] = checks[0];
    switch (name) {
      case 'observe': return pose(tick, { timeOfDay: tick, food: 20, position, threats: [{ type, distance }] });
      case 'get_inventory': return { slots };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: [] };
      case 'look': return false;
      case 'go_to':
        assert.deepEqual(args.pos, camp.entrance);
        assert.ok(!exits.includes(tick), 'A blocked exit must not start a loop');
        exits.push(tick);
        return { arrived: false };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async () => {
    checks.shift();
    if (!checks.length) throw done;
    return { job: 'survey' };
  };
  await assert.rejects(adoptAtNight(action, camp), done);
  return exits;
}

test('62lYp2: clear the feeding line before sleep even when adoption needs no supplies', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const { createIdleController } = await import('./expedition-idle-controller.mjs');
  const bed = [70, 86, -84];
  const grass = [70, 86, -83];
  const position = { x: 69.334, y: 86, z: -82.825 };
  const slots = [{ id: 'minecraft:mutton', count: 7 }];
  let time = 3589;
  let aim;
  const cleared = [];
  const action = async (name, args) => {
    if (name === 'observe') return pose(time, { position, timeOfDay: time,
      crosshair: { type: 'block', pos: aim, block: 'minecraft:short_grass' } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities' && args.type === 'item') return { entities: [] };
    if (name === 'get_entities') {
      return { entities: time === 0 ? [{ name: 'Mushroom', uuid: 'pup' }] : [] };
    }
    if (name === 'get_blocks') return { cells: [
      { x: 70, y: 86, z: -84, b: 'minecraft:white_bed' },
      { x: 70, y: 86, z: -83, b: 'minecraft:short_grass' },
    ] };
    if (name === 'look') { aim = args.at; return {}; }
    if (name === 'break_block') { cleared.push(args.pos); return { broken: true }; }
    if (name === 'interact_block') {
      assert.deepEqual(args.pos, bed);
      time = 0;
      slots.push({ id: 'mushroom_yorkie:field_guide', count: 1 });
      return { screenOpened: 'InBedChatScreen' };
    }
    assert.fail(name);
  };
  const idle = createIdleController(action, { enabled: () => true });
  idle.restart(pose(3495, { position }));
  action.idlePulse = async (...args) => {
    const job = await idle.pulse(...args);
    assert.deepEqual(cleared, [grass]);
    time = 12624;
    return job;
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { prepareStoneKit: false }), 'pup');
});

test('3K7scS, 9Sy2NK, ZWYyz8: eat below the regeneration threshold at camp and keep Mushroom’s last meal', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  for (const { startFood, portions, raw, tick, eat, threats = [], id = 'minecraft:cooked_mutton', gain = 6 } of [
    // KC4fYJ: two spiders out of sight at camp.
    { startFood: 17, portions: 24, raw: 0, tick: 8043, eat: true, id: 'minecraft:cooked_beef', gain: 8,
      threats: [526, 453].map(id => ({ id, type: 'minecraft:spider', distance: 14.7, lineOfSight: false })) },
    { startFood: 5, portions: 3, raw: 0, tick: 3192, eat: true, id: 'minecraft:apple', gain: 4 },
    // B0FzLw: at six food or less the player eats even Mushroom's last portion instead of starving at the bed.
    { startFood: 5, portions: 1, raw: 0, tick: 3192, eat: true, id: 'minecraft:apple', gain: 4 },
    { startFood: 7, portions: 1, raw: 0, tick: 3192, eat: false, id: 'minecraft:apple' },
    { startFood: 14, portions: 3, raw: 1, tick: 5353, eat: true, id: 'minecraft:bread', gain: 5 },
    { startFood: 14, portions: 1, raw: 0, tick: 5353, eat: false, id: 'minecraft:bread' },
    { startFood: 14, portions: 2, raw: 0, tick: 5353, eat: false, id: 'minecraft:chicken' },
    { startFood: 15, portions: 2, raw: 2, tick: 7206, eat: true },
    { startFood: 15, portions: 1, raw: 0, tick: 7206, eat: false },
    { startFood: 17, portions: 2, raw: 5, tick: 7344, eat: true },
    { startFood: 18, portions: 2, raw: 5, tick: 7344, eat: false },
  ]) {
    const meal = { id, slot: 7, count: portions };
    const slots = [meal];
    if (raw) slots.push({ id: 'minecraft:mutton', slot: 3, count: raw });
    let food = startFood;
    let time = tick;
    const action = async (name, args) => {
      if (name === 'observe') return pose(time, { timeOfDay: time, food, threats, pitch: 4,
        position: { x: 71.482, y: 78, z: 177.580 } });
      if (name === 'get_inventory') return { slots };
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'get_blocks') return { cells: [], stats: {} };
      if (name === 'get_entities') return { entities: time === 0 ? [{ name: 'Mushroom', uuid: 'pup' }] : [] };
      if (name === 'look') return {};
      if (name === 'select_slot') {
        assert.equal(args.slot, meal.slot);
        return { mainHand: meal };
      }
      if (name === 'use_item') {
        meal.count--;
        food = Math.min(20, food + gain);
        return { completed: true, food };
      }
      if (name === 'interact_block') {
        assert.equal(time, 12624);
        time = 0;
        slots.push({ id: 'mushroom_yorkie:field_guide', count: 1 });
        return { screenOpened: 'InBedChatScreen' };
      }
      assert.fail(name);
    };
    action.idlePulse = async () => {
      assert.equal(food, eat ? Math.min(20, startFood + gain) : startFood);
      time = 12624;
      return { job: 'survey' };
    };
    assert.equal(await adoptAtNight(action, { bed: [72, 78, 177] }), 'pup');
    assert.equal(meal.count, eat ? portions - 1 : portions);
  }
});

test('KuS17p: advancing dusk at the placed bed keeps the first sleep attempt on course', async t => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const { requestName, watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-bed-wheel-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const at = '2026-12-11T06:14:35.507Z';
  const request = join(report, requestName);
  const ask = id => writeFile(request, JSON.stringify({ at, id, intent: id }));
  const handoffs = [];
  const yieldWheel = watcherWheel(report, {
    now: () => Date.parse(at), wait: () => rm(request), log: row => handoffs.push(row.state),
  });
  const bed = [492, 70, 326];
  const position = { x: 492.52552815008397, y: 70, z: 328.5412954670165 };
  const dusk = [12112, 12185, 12310, 12542];
  let slept = false;
  const action = async (name, args) => {
    await yieldWheel();
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'look': return {};
      case 'observe': {
        if (slept) return pose(13179, { timeOfDay: 20, position });
        const timeOfDay = dusk.shift();
        const distance = timeOfDay === 12112 ? 9.1 : timeOfDay === 12185 ? 1.9 : undefined;
        return pose(timeOfDay, { timeOfDay, position, health: 19, food: 17,
          threats: distance ? [{ type: 'minecraft:zombie', distance }] : [] });
      }
      case 'get_entities': return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        assert.deepEqual(handoffs, ['declined'], 'The Rules still own the placed bed at the first sleep attempt');
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async (activity, player) => {
    assert.equal(activity, 'before-bed');
    if (player.timeOfDay === 12185) await ask('look for a lead and leash Mushroom');
    return { job: 'survey' };
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'older-dog', priorDog: 'mushroom' }),
    'mushroom');
  assert.ok(slept);
});

test('kOI9D6: pack a workbench in place only while a distant creeper stays behind cover', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  for (const [distance, lineOfSight, expected] of [[11.6, false, ['oak_planks', 'crafting_table']],
    [11.6, true, []], [8, false, []]]) {
    const slots = Object.entries({ stone_pickaxe: 1, oak_log: 14, oak_planks: 2, stick: 3 })
      .map(([item, count]) => ({ id: 'minecraft:' + item, count }));
    const crafts = [];
    const action = async name => {
      if (name === 'look') return {};
      if (name === 'observe') return pose(7110, { timeOfDay: 7110, position: { x: 9.63, y: 70, z: 143.50 },
        threats: [{ type: 'minecraft:creeper', distance, lineOfSight }] });
      if (name === 'get_inventory') return { slots };
      if (name === 'get_entities') return { entities: [] };
      assert.fail(name);
    };
    const done = new Error('First wait');
    action.idlePulse = async () => { throw done; };
    await assert.rejects(adoptAtNight(action, { bed: [8, 70, 143] }, async (id, count) => {
      crafts.push(id.slice(10));
      slots.push({ id, count });
    }), done);
    assert.deepEqual(crafts, expected);
  }
});

test('EXrQLd: pick up a reachable camp drop and get back to the bed at dusk', async () => {
  const bed = [-61, 66, 54];
  const drop = { id: 3056, pos: [-64.44, 66, 54.88], item: { id: 'minecraft:spruce_log', count: 1 } };
  const ground = [-65, -64, -63, -62, -61].map(x => ({ x, y: 65, z: 54, b: 'minecraft:grass_block' }));
  const cells = [...ground, { x: -64, y: 66, z: 54, b: 'minecraft:fern' },
    { x: -61, y: 66, z: 54, b: 'minecraft:black_bed' }];
  await checkCampPickup(bed, drop, cells, { x: -62.46711150380534, y: 66, z: 54.650131341718655 }, 9_118);
});

test('caHpSL: collect the sapling around the raised bank and return to bed', async () => {
  const bed = [-65, 64, -127];
  const drop = { id: 857, pos: [-61.71, 64, -130.12], item: { id: 'minecraft:oak_sapling', count: 1 } };
  const cells = [-65, -64, -63, -62].flatMap(x => [-131, -130, -129, -128, -127]
    .map(z => ({ x, y: 63, z, b: 'minecraft:grass_block' })));
  for (const [x, z] of [[-63, -128], [-62, -128], [-62, -129], [-62, -130]]) {
    cells.push({ x, y: 64, z, b: 'minecraft:grass_block' });
  }
  cells.push({ x: -65, y: 64, z: -127, b: 'minecraft:red_bed' });
  await checkCampPickup(bed, drop, cells, { x: -64.45943, y: 64, z: -127.35291 }, 1991);
});

async function checkCampPickup(bed, drop, cells, position, gameTime) {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let pickedUp = false;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return pose(gameTime, { timeOfDay: gameTime, position, health: 18, food: 14,
        threats: [{ type: 'minecraft:creeper', distance: 10.2, lineOfSight: false }] });
      case 'look': return {};
      case 'get_blocks': return { cells };
      case 'get_entities':
        if (args.type === 'item') return { entities: pickedUp ? [] : [drop] };
        return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
      case 'get_inventory': return { slots: [{ id: drop.item.id, count: pickedUp ? 3 + drop.item.count : 3 }] };
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        pickedUp ||= x === Math.floor(drop.pos[0]) && z === Math.floor(drop.pos[2]);
        return { arrived: true, position: [position.x, y, position.z] };
      }
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        assert.ok(Math.hypot(position.x - bed[0] - 0.5, position.z - bed[2] - 0.5) <= 3);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async (activity, player, options) => {
    assert.equal(activity, 'before-bed');
    const job = await doIdleWork(action, player, options);
    assert.deepEqual(job, { job: 'gather', arrived: true, item: drop.item.id, gathered: drop.item.count });
    gameTime = 12_558;
    return job;
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'old', priorDog: 'mushroom' }), 'mushroom');
  assert.ok(pickedUp && slept);
}

test('lVKhev: collect loose sticks beside the bed before sleeping', async () => {
  const drop = { id: 1258, pos: [48.88, 67, 31.13], item: { id: 'minecraft:stick', count: 2 } };
  const cells = [46, 47, 48].flatMap(x => [31, 32].map(z => ({ x, y: 66, z, b: 'minecraft:grass_block' })));
  for (const x of [47, 48]) cells.push({ x, y: 67, z: 32, b: 'minecraft:red_bed' });
  await checkCampPickup([47, 67, 32], drop, cells, { x: 46.50025, y: 67, z: 32.47402 }, 6361);
});

test('WWaCRu: turn past the table and step up for two sticks before returning to bed', async () => {
  const drop = { id: 2869, pos: [172.23, 74, -671.12], item: { id: 'minecraft:stick', count: 2 } };
  const cells = [171, 172].flatMap(x => [-675, -674, -673, -672, -671].map(z =>
    ({ x, y: z < -673 ? 72 : 73, z, b: 'minecraft:grass_block' })));
  cells.push({ x: 171, y: 73, z: -674, b: 'minecraft:crafting_table' },
    { x: 170, y: 73, z: -675, b: 'minecraft:white_bed' });
  await checkCampPickup([170, 73, -675], drop, cells, { x: 171.748, y: 73, z: -674.725 }, 10032);
});

test('NBuMOl: clear short grass for a spare sapling and plant on the next safe turn', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(4938, { position: { x: 58.5, y: 74, z: -32.58 } });
  const site = [60, 74, -30];
  const grass = { x: 60, y: 74, z: -30, b: 'minecraft:short_grass' };
  const sapling = { slot: 1, id: 'minecraft:oak_sapling', count: 4 };
  const attempt = async ({ carrying = true, danger = false, blocked = false, covered = false } = {}) => {
    const cells = [59, 60].map(x => ({ x, y: 74, z: -33, b: 'minecraft:brown_bed' }));
    cells.push({ x: 60, y: 73, z: -30, b: 'minecraft:grass_block' }, grass);
    if (covered) cells.push({ x: 60, y: 76, z: -30, b: 'minecraft:oak_leaves' });
    const moves = [];
    const tried = new Set(['look']);
    const action = async (name, args) => {
      switch (name) {
        case 'get_blocks': return { cells };
        case 'get_inventory': return { slots: carrying ? [sapling] : [], selectedSlot: 1 };
        case 'select_slot': return { mainHand: sapling };
        case 'look': return;
        case 'observe': return { ...player, threats: danger ? [{ distance: 5 }] : [],
          crosshair: { type: 'block', pos: site, block: blocked ? 'minecraft:crafting_table' : grass.b } };
        case 'break_block':
          moves.push(['clear', args.pos]);
          cells.splice(cells.indexOf(grass), 1);
          return { broken: true };
        case 'place_block': moves.push(['plant', args.pos]); return { blockAtPos: sapling.id };
        default: assert.fail(name);
      }
    };
    for (const tick of [4938, 5038, 5138]) {
      await doIdleWork(action, { ...player, gameTime: tick }, { activity: 'before-bed', tried, gatherSupplies: false,
        anchor: [60.5, 74, -32.5], leash: 6, due: 11500 });
      if (tick === 4938) assert.ok(moves.length <= 1);
    }
    return moves;
  };
  assert.deepEqual(await attempt(), [['clear', site], ['plant', site]]);
  for (const options of [{ carrying: false }, { danger: true }, { blocked: true }, { covered: true }]) {
    assert.deepEqual(await attempt(options), []);
  }
});

test('FPyuH2: plant on the same open soil when a sapling arrives during the wait', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const cells = [36, 37].map(z => ({ x: -8, y: 66, z, b: 'minecraft:red_bed' }));
  cells.push({ x: -6, y: 64, z: 40, b: 'minecraft:grass_block' });
  const tried = new Set(['look']);
  const planted = [];
  const sapling = { slot: 1, id: 'minecraft:oak_sapling', count: 1 };
  for (const tick of [1335, 1925]) {
    const player = pose(tick, { position: { x: -8.505, y: 66, z: 39.455 } });
    await doIdleWork(async (name, args) => {
      switch (name) {
        case 'observe': return player;
        case 'get_blocks': return { cells };
        case 'get_entities': return { entities: [] };
        case 'get_inventory': return { slots: tick === 1335 ? [] : [sapling], selectedSlot: 1 };
        case 'select_slot': return { mainHand: sapling };
        case 'place_block': planted.push([tick, args.pos]); return { blockAtPos: sapling.id };
        default: assert.fail(name);
      }
    }, player, { activity: 'before-bed', anchor: [-7.5, 66, 37.5], leash: 5, due: 12542, tried });
  }
  assert.deepEqual(planted, [[1925, [-6, 65, 40]]]);
});

test('KZK0Qo: plant spare birch on clear ground one step below the field bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(7020, { position: { x: 50.508, y: 77, z: 8.5 } });
  const cells = [
    { x: 51, y: 77, z: 8, b: 'minecraft:white_bed' },
    { x: 51, y: 77, z: 7, b: 'minecraft:white_bed' },
    { x: 47, y: 77, z: 7, b: 'minecraft:oak_sapling' },
    { x: 48, y: 75, z: 11, b: 'minecraft:grass_block' },
    { x: 49, y: 75, z: 11, b: 'minecraft:grass_block' },
  ];
  const sapling = { slot: 1, id: 'minecraft:birch_sapling', count: 2 };
  const planted = [];
  await doIdleWork(async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: [] };
      case 'get_inventory': return { slots: [sapling], selectedSlot: 1 };
      case 'select_slot': return { mainHand: sapling };
      case 'place_block': planted.push(args.pos); return { blockAtPos: sapling.id };
      default: assert.fail(name);
    }
  }, player, { activity: 'before-bed', anchor: [51.5, 77, 8.5], leash: 5, due: 11_500, tried: new Set(['look']) });
  assert.deepEqual(planted, [[49, 76, 11]]);
});

test('JbVexZ: replant within reach while dinner cooks without walking away from the furnace', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(4950, { position: { x: 52.5, y: 103, z: 85.5 } });
  const sapling = { slot: 2, id: 'minecraft:oak_sapling', count: 1 };
  const cells = [50, 51].map(x => ({ x, y: 103, z: 84, b: 'minecraft:white_bed' }));
  cells.push({ x: 51, y: 103, z: 85, b: 'minecraft:furnace' });
  const planted = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [sapling], selectedSlot: 2 };
      case 'select_slot': return { mainHand: sapling };
      case 'place_block': planted.push(args.pos); return { blockAtPos: sapling.id };
      default: assert.fail(name);
    }
  };
  const cook = ticks => doIdleWork(action, player, { activity: 'cooking', anchor: [51.5, 103, 85.5],
    due: player.gameTime + ticks, gatherSupplies: false, tried: new Set(['look']) });
  // Keep the far half of the bed, furnace and owner's footing clear. Do not reach past four and a half blocks.
  for (const [x, z] of [[50, 82], [49, 85], [53, 85], [57, 85]]) cells.push({ x, y: 102, z, b: 'minecraft:grass_block' });
  await cook(600);
  assert.deepEqual(planted, []);
  cells.push({ x: 55, y: 102, z: 85, b: 'minecraft:grass_block' });
  await cook(180);
  assert.deepEqual(planted, []);
  assert.equal((await cook(600))?.job, 'plant-sapling');
  assert.deepEqual(planted, [[55, 103, 85]]);
});

test('eitNrd: plant one spare sapling in the open beyond the bed while waiting for night', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5637, { position: { x: 3.32, y: 68, z: -14.63 } });
  const site = (x, y, z, name) => ({ x, y, z, b: 'minecraft:' + name });
  const cells = [site(4, 68, -13, 'yellow_bed'), site(4, 68, -12, 'yellow_bed'),
    site(3, 67, -13, 'grass_block'), site(3, 67, -15, 'grass_block'),
    site(5, 67, -16, 'grass_block'), site(5, 70, -16, 'oak_leaves'), site(3, 67, -18, 'grass_block')];
  const sapling = { slot: 1, id: 'minecraft:oak_sapling', count: 1 };
  const planted = [];
  let current = player;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return current;
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [sapling], selectedSlot: 1 };
      case 'select_slot': assert.equal(args.slot, 1); return { mainHand: sapling };
      case 'place_block': planted.push(args.pos); return { placed: true, blockAtPos: sapling.id };
      default: assert.fail(name);
    }
  };
  const pulse = tried => doIdleWork(action, player, { activity: 'before-bed', anchor: [4.5, 68, -12.5],
    leash: 6, due: 11_500, gatherSupplies: false, tried });
  const tried = new Set(['look']);
  assert.equal((await pulse(tried))?.job, 'plant-sapling');
  await pulse(tried);
  assert.deepEqual(planted, [[3, 68, -18]]);
  current = { ...player, threats: [{ distance: 5 }] };
  await pulse(new Set(['look']));
  current = player;
  cells.pop();
  await pulse(new Set(['look']));
  assert.equal(planted.length, 1, 'Leave the bed, player stance and covered ground clear');
});

test('9Ls1tv: pack the portable quarry kit inside shelter before waiting for bedtime', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [238, 64, -168], door: [239, 64, -166], table: [238, 63, -163] };
  const slots = [{ id: 'minecraft:jungle_log', count: 1 }, { id: 'minecraft:oak_planks', count: 5 },
    { id: 'minecraft:stick', count: 1 }, { id: 'minecraft:wooden_pickaxe', count: 1 },
    { id: 'minecraft:chicken', count: 1 }, { id: 'minecraft:cobblestone', count: 1 }];
  const crafts = [];
  const action = async name => {
    if (name === 'observe') return pose(9600, { timeOfDay: 9600, food: 16, position: { x: 239.5, y: 64, z: -167.64 } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'look') return {};
    assert.fail(name);
  };
  const done = new Error('Waiting for bedtime');
  action.idlePulse = async () => { throw done; };
  const craft = async (id, count) => {
    crafts.push([id, count]);
    slots.push({ id, count });
  };
  await assert.rejects(adoptAtNight(action, camp, craft), done);
  assert.deepEqual(crafts, [['minecraft:jungle_planks', 4], ['minecraft:crafting_table', 1], ['minecraft:stick', 4]]);
});

test('AnBKg4: replant spare oaks on separate clear sites before bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(6959, { position: { x: 76.625, y: 64, z: 167.5 } });
  const cells = [166, 167].map(z => ({ x: 74, y: 64, z, b: 'minecraft:white_bed' }));
  for (const [x, z] of [[77, 164], [78, 164], [76, 170]]) cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
  const sapling = { slot: 0, id: 'minecraft:oak_sapling', count: 2 };
  const planted = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: sapling.count ? [sapling] : [], selectedSlot: 0 };
      case 'select_slot': return { mainHand: sapling };
      case 'place_block': {
        const [x, y, z] = args.pos;
        cells.push({ x, y, z, b: sapling.id });
        planted.push(args.pos);
        sapling.count--;
        return { blockAtPos: sapling.id };
      }
      default: assert.fail(name);
    }
  };
  const tried = new Set(['look']);
  for (let i = 0; i < 3; i++) await doIdleWork(action, player, { activity: 'before-bed',
    anchor: [74.5, 64, 167.5], leash: 5, due: 11500, gatherSupplies: false, tried });
  assert.deepEqual(planted, [[77, 64, 164], [76, 64, 170]]);
});

test('0bstBl: a blocked planting site leaves other soil available next pulse', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const cells = [41, 42].map(x => ({ x, y: 64, z: -151, b: 'minecraft:brown_bed' }));
  for (const x of [41, 43]) cells.push({ x, y: 63, z: -154, b: 'minecraft:grass_block' });
  const sapling = { slot: 1, id: 'minecraft:acacia_sapling', count: 1 };
  const planted = [];
  let player;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [sapling], selectedSlot: 1 };
      case 'select_slot': return { mainHand: sapling };
      case 'place_block':
        planted.push(args.pos);
        return args.pos[0] === 41 ? { status: 'blocked', blockedAt: [42, 64, -153] } : { blockAtPos: sapling.id };
      default: assert.fail(name);
    }
  };
  const tried = new Set(['look']);
  for (const tick of [9003, 9103]) {
    player = pose(tick, { position: { x: 43.646, y: 64, z: -150.607 } });
    await doIdleWork(action, player, { activity: 'before-bed', anchor: [42.5, 64, -150.5],
      leash: 5, due: 11500, gatherSupplies: false, tried });
  }
  assert.deepEqual(planted, [[41, 64, -154], [43, 64, -154]]);
});

test('drMdJj: a clear view before walking back to bed does not cover the new stance', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const options = { activity: 'before-bed', anchor: [183.5, 76, 313.5], due: 11500,
    leash: 4, tried: new Set(), gatherSupplies: false };
  const trunk = { type: 'block', block: 'minecraft:spruce_log', pos: [182, 77, 312] };
  const turns = [];
  const wait = (tick, z, crosshair) => {
    const player = pose(tick, { timeOfDay: tick, position: { x: 181.54, y: 76, z },
      yaw: -88.71, pitch: 4, crosshair });
    return doIdleWork(async (name, args) => {
      if (name === 'get_blocks') return { cells: [] };
      if (name === 'observe') return { ...player, crosshair: { type: 'miss' } };
      assert.equal(name, 'look');
      turns.push(args.yaw);
    }, player, options);
  };
  await wait(10206, 311.5, { type: 'miss' });
  assert.deepEqual(await wait(11334, 312.44, trunk), { job: 'survey' });
  assert.equal(await wait(11426, 312.44, trunk), undefined);
  assert.equal(turns.length, 2);
});

test('7BpYP6: look past a new obstruction once even from the same camp tile', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const options = { activity: 'before-bed', anchor: [27.5, 81, 27.5], due: 12542, leash: 5, tried: new Set() };
  const cells = [[27, 25], [29, 23]].map(([x, z]) => ({ x, y: 81, z, b: 'minecraft:grass_block' }));
  const bed = pose(10642, { timeOfDay: 10642, position: { x: 29.423, y: 80, z: 26.466 }, yaw: -270.85022, pitch: 4,
    crosshair: { type: 'block', block: 'minecraft:white_bed', pos: [27, 81, 26] } });
  const planted = pose(11922, { timeOfDay: 11922, position: { x: 29.503, y: 80, z: 26.849 }, yaw: -128.0849, pitch: 9.393747,
    crosshair: { type: 'block', block: 'minecraft:birch_sapling', pos: [32, 81, 24] } });
  const turns = [];
  const wait = player => doIdleWork(async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { ...player, crosshair: { type: 'miss' } };
    assert.equal(name, 'look');
    turns.push(args);
  }, player, options);
  await wait(bed);
  assert.deepEqual(await wait(planted), { job: 'survey' });
  assert.equal(await wait({ ...planted, gameTime: 12108, timeOfDay: 12108 }), undefined);
  assert.deepEqual(turns, [{ yaw: bed.yaw + 165, pitch: 4 }, { yaw: planted.yaw + 55, pitch: 4 }]);
});

test('y4N8B8: turn around the bed to pick up seeds from beside it', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(8704, { timeOfDay: 8704, position: { x: -33.519, y: 66, z: 32.517 } });
  const seeds = { id: 2078, pos: [-35.6, 66.56, 34.81], item: { id: 'minecraft:wheat_seeds', count: 1 } };
  const cells = [
    ...[-36, -35, -34].flatMap(x => [32, 33, 34, 35].map(z => ({ x, y: 65, z, b: 'minecraft:grass_block' }))),
    ...[-36, -35].map(x => ({ x, y: 66, z: 34, b: 'minecraft:brown_bed' })),
    { x: -36, y: 66, z: 32, b: 'minecraft:grass_block' },
    { x: -35, y: 66, z: 33, b: 'minecraft:torch' },
  ];
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [seeds] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return walks.length ? { ...player, position: { x: -33.5, y: 66, z: 35.5 } } : player;
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    return { arrived: true };
  };
  await doIdleWork(action, player, { activity: 'before-bed', anchor: [-34.5, 66, 34.5],
    due: 11_500, leash: 5, tried: new Set(['look', 'area-clear']) });
  assert.deepEqual(walks, [[-34, 66, 35], [-36, 66, 35]]);
});

test('ls4shL: gather fallen spruce with a mushroom growing on it before bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(8723, { timeOfDay: 8723, position: { x: -287.483, y: 66, z: -293.467 } });
  const cells = [];
  for (let z = -298; z <= -294; z++) {
    for (let x = -288; x <= -286; x++) cells.push({ x, y: 65, z, b: 'minecraft:dirt' });
    cells.push({ x: -286, y: 66, z, b: 'minecraft:spruce_log' });
  }
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'look') return void (aimed = args.at);
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [-286, 66, -295]);
    return { broken: true };
  };
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor: [-288.5, 66, -294.5],
    due: 11500, tried: new Set(['look', 'sapling']), leash: 5 });
  assert.equal(await pulse(), undefined);
  cells.push({ x: -286, y: 67, z: -297, b: 'minecraft:red_mushroom' });
  const middle = cells.find(c => c.y === 66 && c.z === -296);
  middle.b = 'minecraft:dirt';
  assert.equal(await pulse(), undefined, 'a gap separates the reachable logs from the mushroom');
  middle.b = 'minecraft:spruce_log';
  assert.equal((await pulse())?.job, 'gather-wood');
});

test('yeypxV: finish a 62-tick birch log in one attempt while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5915, { timeOfDay: 5915, position: { x: -33.31, y: 64, z: -161.02 } });
  const cells = [67, 68, 69, 70].map(y => ({ x: -34, y, z: -162,
    b: y === 70 ? 'minecraft:birch_leaves' : 'minecraft:birch_log' }));
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { ...player, crosshair: { pos: [-34, 67, -162] } };
    if (name === 'look') return;
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [-34, 67, -162]);
    return { broken: args.maxTicks >= 62 };
  };
  const job = await doIdleWork(action, player, { activity: 'cooking', anchor: [-33.31, 64, -161.02],
    due: 6135, tried: new Set(['look']) });
  assert.equal(job?.broken, true);
});

test('gCZPSI: collect the bottom oak log from beside the trunk during a bed wait', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5746, { timeOfDay: 5746, health: 16, position: { x: 69.365, y: 104, z: 70.505 } });
  const cells = [
    [69, 103, 70, 'grass_block'], [70, 103, 70, 'grass_block'], [70, 104, 70, 'leaf_litter'],
    [69, 104, 71, 'crafting_table'], [69, 107, 71, 'oak_leaves'],
    [70, 104, 71, 'oak_log'], [70, 105, 71, 'oak_log'], [70, 106, 71, 'oak_log'],
  ].map(([x, y, z, block]) => ({ x, y, z, b: 'minecraft:' + block }));
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'look') return void (aimed = args.at);
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [70, 104, 71]);
    return { broken: true };
  };
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor: [68.5, 104, 70.5],
    due: 11500, tried: new Set(['look']), leash: 5 });
  assert.equal(await pulse(), undefined);
  cells.push({ x: 70, y: 103, z: 71, b: 'minecraft:dirt' });
  assert.equal((await pulse())?.job, 'gather-wood');
});

test('Nb5aEj: see the canopy above the last reachable log before bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(7479, { timeOfDay: 7479, position: { x: 185.989, y: 76, z: -28.5 } });
  const cells = [
    [185, 75, 'leaf_litter'], [185, 78, 'oak_leaves'], [186, 75, 'grass_block'],
    [186, 79, 'oak_log'], [186, 80, 'oak_leaves'],
  ].map(([x, y, block]) => ({ x, y, z: -29, b: 'minecraft:' + block }));
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells: cells.filter(c => Math.abs(c.y - args.center[1]) <= Math.floor(args.size[1] / 2)) };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'look') return void (aimed = args.at);
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [186, 79, -29]);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, {
    activity: 'before-bed', anchor: [183.5, 77, -27.5], leash: 5, due: 11500, tried: new Set(),
  });
  assert.equal(job?.job, 'gather-wood');
});

test('lGvuCu: craft spare sticks at the shelter even when adoption skips gathering', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [-6, 68, 48], door: [-7, 68, 45] };
  const slots = [{ id: 'minecraft:crafting_table', count: 1 }, { id: 'minecraft:bread', count: 9 },
    { id: 'minecraft:wooden_sword', count: 1 }, { id: 'minecraft:wooden_pickaxe', count: 1 },
    { id: 'minecraft:stick', count: 1 }, { id: 'minecraft:spruce_planks', count: 5 },
    { id: 'minecraft:stone_pickaxe', count: 1 }, { id: 'minecraft:furnace', count: 1 }];
  const crafts = [];
  const action = async name => {
    if (name === 'observe') return pose(1752, { timeOfDay: 1752, food: 20, position: { x: -6.492, y: 68, z: 46.636 } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'look') return {};
    assert.fail(name);
  };
  const done = new Error('Waiting for bedtime');
  action.idlePulse = async () => { throw done; };
  const craft = async (id, count) => { crafts.push([id, count]); };
  await assert.rejects(adoptAtNight(action, camp, craft, { prepareStoneKit: false }), done);
  assert.deepEqual(crafts, [['minecraft:stick', 4]]);
});

test('iTfLsi: finish a reachable birch above a dry pickup lane while waiting for adoption', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(4720, { timeOfDay: 4720, food: 20,
    position: { x: -37.41872194083066, y: 104, z: -25.422792792876887 } });
  const bed = [-37, 104, -26];
  const cells = [-26, -27, -28, -29].map(z => ({ x: -38, y: 103, z, b: 'minecraft:grass_block' }));
  cells.push({ x: -38, y: 106, z: -29, b: 'minecraft:birch_log' },
    { x: -38, y: 107, z: -28, b: 'minecraft:birch_leaves' });
  let aim;
  const action = async (name, args) => {
    if (name === 'observe') return { ...player, crosshair: { pos: aim } };
    if (name === 'get_blocks') return { cells };
    // 60MSsz: with no dog food the wait goes to finding some first, so this player carries a meal.
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:mutton', count: 1, slot: 0 }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'look') return void (aim = args.at);
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [-38, 106, -29]);
    return { broken: true };
  };
  const done = new Error('First idle job');
  action.idlePulse = async (activity, pose, options) => {
    const job = await doIdleWork(action, pose, { activity, ...options });
    assert.equal(job?.job, 'gather-wood');
    throw done;
  };
  await assert.rejects(adoptAtNight(action, { bed }, null, { prepareStoneKit: false, sleepStarted: true }), done);
});

test('qcLmKM: survey the open side of camp instead of the first gap in the leaves', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5881, { timeOfDay: 5881, food: 20, yaw: 102.820526, pitch: 4,
    position: { x: -313.572, y: 88, z: 403.484 },
    crosshair: { type: 'block', pos: [-318, 89, 402], block: 'minecraft:oak_leaves' } });
  const cells = [-318, -317, -316, -315, -314, -313].flatMap(x =>
    [399, 400, 401].map(z => ({ x, y: 89, z, b: 'minecraft:birch_leaves' })));
  cells.push({ x: -318, y: 89, z: 402, b: 'minecraft:oak_leaves' });
  const turns = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { ...player, yaw: turns.at(-1),
      crosshair: turns.at(-1) < 180 ? { type: 'block', block: 'minecraft:birch_leaves' } : { type: 'miss' } };
    assert.equal(name, 'look');
    turns.push(args.yaw);
  };
  const wait = { activity: 'before-bed', anchor: [-313.5, 88, 404.5], due: 11_500, tried: new Set(), leash: 5 };
  assert.deepEqual(await doIdleWork(action, player, wait), { job: 'survey' });
  assert.deepEqual(turns, [player.yaw + 165]);
  assert.equal(await doIdleWork(action, await action('observe'), wait), undefined);
  assert.equal(turns.length, 1);
});

test('qY1OyJ: pack a field table before bed even with a stone pickaxe', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [356, 63, -698], table: [354, 63, -700] };
  const slots = Object.entries({ wooden_pickaxe: 1, stone_pickaxe: 1, furnace: 1, birch_log: 14,
    birch_planks: 1, stick: 2, mutton: 1, cooked_mutton: 2 }).map(([item, count]) => ({ id: 'minecraft:' + item, count }));
  const crafts = [];
  const action = async name => {
    if (name === 'observe') return pose(5875, { timeOfDay: 5875, food: 20, position: { x: 355.5, y: 63, z: -698.63 } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [{ x: 356, y: 63, z: -699, b: 'minecraft:torch' }] };
    if (name === 'look') return {};
    assert.fail(name);
  };
  const done = new Error('Waiting for bedtime');
  action.idlePulse = async () => { throw done; };
  await assert.rejects(adoptAtNight(action, camp, async (id, count) => {
    crafts.push([id, count]);
    slots.push({ id, count });
  }), done);
  assert.deepEqual(crafts, [['minecraft:birch_planks', 4], ['minecraft:crafting_table', 1]]);
});

test('2zCkPP: continue a productive pickup walk, then stop if stalled', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const options = { anchor: [149.5, 64, -136.5], leash: 5, due: 11500, tried: new Set(['look']) };
  const log = { id: 2070, pos: [147.85, 65, -131.43], item: { id: 'minecraft:oak_log', count: 1 } };
  const cells = [-136, -135, -134, -133, -132].map(z => ({ x: 148, y: 64, z, b: 'minecraft:grass_block' }));
  let player = pose(6678, { position: { x: 148.81, y: 65, z: -135.12 } });
  const walks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: [log] };
      case 'get_inventory': return { slots: [] };
      case 'go_to':
        walks.push(args.pos);
        return { arrived: false, position: [148.51, 65, -134.11] };
      default: assert.fail(name);
    }
  };
  await doIdleWork(action, player, options);
  assert.deepEqual(walks, [[148, 65, -133]]);
  player = pose(6797, { position: { x: 148.51, y: 65, z: -134.11 } });
  await doIdleWork(action, player, options);
  assert.equal(walks.length, 2);
  await doIdleWork(action, player, options);
  assert.equal(walks.length, 2);
});

test('4Ol0G3: a player short of wood walks to the oak beside the bed and fells it', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(5138, { timeOfDay: 5138, position: { x: -80.503, y: 69, z: -141.551 } });
  const cells = [{ x: -81, y: 69, z: -143, b: 'minecraft:white_bed' }, { x: -80, y: 69, z: -143, b: 'minecraft:white_bed' },
    { x: -85, y: 73, z: -138, b: 'minecraft:oak_leaves' }];
  // The canopy starts at head height all around the trunk.
  for (let x = -85; x <= -83; x++) {
    for (let z = -140; z <= -138; z++) if (x !== -85 || z !== -138) cells.push({ x, y: 70, z, b: 'minecraft:oak_leaves' });
  }
  for (let x = -86; x <= -77; x++) {
    for (let z = -146; z <= -137; z++) cells.push({ x, y: 68, z, b: 'minecraft:grass_block' });
  }
  for (let y = 69; y <= 72; y++) cells.push({ x: -85, y, z: -138, b: 'minecraft:oak_log' });
  let aimed;
  const walks = [];
  const broken = [];
  const punched = [];
  // DDVTRN left the stone pickaxe selected in slot 8 after recovering the furnace.
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, damage: 1, maxDamage: 131 };
  let selected = pick.slot;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return {
      mainHand: selected === pick.slot ? pick : null, slots: [pick, { id: 'minecraft:birch_planks', count: 1, slot: 4 }],
    };
    if (name === 'select_slot') {
      selected = args.slot;
      return { selectedSlot: selected };
    }
    if (name === 'observe') {
      const hidden = aimed?.[1] === 71 && !punched.includes(71);
      return { ...player, crosshair: hidden ? { pos: [-84, 71, -138], block: 'minecraft:oak_leaves' } : { pos: aimed } };
    }
    if (name === 'look') return void (aimed = args.at);
    if (name === 'go_to') {
      walks.push(args.pos);
      const [x, , z] = args.pos;
      return !punched.length && x <= -83 && z >= -140
        ? { arrived: false, reason: `blocked by minecraft:oak_leaves at ${x},70,${z} (head); break it or go around` }
        : { arrived: true };
    }
    assert.equal(name, 'break_block');
    if (args.pos[0] === -85 && args.pos[2] === -138) assert.notEqual(selected, pick.slot, 'spare the pickaxe on logs');
    (args.pos[0] === -85 && args.pos[2] === -138 ? broken : punched).push(args.pos[1]);
    return { broken: true };
  };
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor: [-80.5, 69, -142.5],
    due: 11_500, tried: new Set(['look', 'sapling']), leash: 5 });

  assert.deepEqual(await pulse(), { job: 'gather-wood', block: 'minecraft:oak_log', broken: true, logs: 4 });
  assert.deepEqual(broken, [69, 70, 71, 72]);
  assert.deepEqual(punched, [70, 71], 'breaks the leaves in the way of the feet and the eyes');
  const under = walks.findIndex(pos => String(pos) === '-85,69,-138');
  assert.ok(under > 0, 'steps under the trunk for the drops');
  assert.deepEqual(walks.at(-1), [-81, 69, -142], 'and goes back to where the wait was');
  const [x, , z] = walks[under - 1];
  assert.equal(Math.abs(x + 85) + Math.abs(z + 138), 1, 'chops from beside the trunk');
});

test('ZaUzJL: finish the active oak cut before aiming at the stump and walking for drops', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(4834, { timeOfDay: 4834, position: { x: 16.5, y: 63, z: 1.48 } });
  const stump = [20, 63, -6], log = [20, 64, -6];
  const cells = [63, 64, 65].map(y => ({ x: 20, y, z: -6, b: y === 65 ? 'minecraft:oak_leaves' : 'minecraft:oak_log' }));
  for (let x = 16; x <= 20; x++) for (let z = -6; z <= 1; z++) cells.push({ x, y: 62, z, b: 'minecraft:dirt' });
  const cuts = [], walks = [];
  const swing = [String(log), null];
  let checked = false;
  const action = async (name, args) => {
    if (name === 'get_blocks' && args.size[0] === 1) {
      assert.equal(swing.length, 0, 'wait for the swing to finish before checking the log');
      assert.deepEqual(args.center, log);
      checked = true;
      return { cells: [], stats: { unloadedChunks: 0 } };
    }
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') {
      const breaking = cuts.length === 1 ? swing.shift() : null;
      return { ...player, agent: { breaking }, crosshair: { pos: checked ? stump : log, block: 'minecraft:oak_log' } };
    }
    if (cuts.length) assert.ok(checked, 'verify the active cut before turning or walking away');
    if (name === 'look') return;
    if (name === 'go_to') {
      walks.push(args.pos);
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    return cuts.length === 1 ? null : { broken: true };
  };
  const work = await doIdleWork(action, player, { activity: 'before-bed', anchor: [16.5, 63, 0.5],
    due: 12542, leash: 5, tried: new Set() });
  assert.deepEqual(cuts, [log, stump]);
  assert.equal(work.logs, 2);
  assert.ok(walks.some(tile => String(tile) === String(stump)));
  assert.deepEqual(walks.at(-1), [16, 63, 1]);
});

test('ORJ0LN: a survey ending at Y98 cannot show a walk over the ridge at Y99', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(3739, { position: { x: 54.5, y: 94, z: 34.5 } });
  const cells = [{ x: 54, y: 98, z: 49, b: 'minecraft:coal_ore' }];
  for (let z = 34; z <= 48; z++) {
    cells.push({ x: 54, y: Math.min(98, 93 + z - 34), z, b: 'minecraft:dirt' });
  }
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells, origin: [22, 84, 2], size: [65, 15, 65] };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:wooden_pickaxe', count: 1, maxDamage: 59 }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return player;
    if (name === 'look') return;
    assert.fail(name + JSON.stringify(args));
  };
  await doIdleWork(action, player, { activity: 'before-bed', anchor: [54.5, 94, 34.5],
    due: 12542, tried: new Set(['look', 'sapling', 'no-tree', 'stone']), leash: 5 });
});

test('hlIMKt: a player waiting for bed walks down to coal showing near camp and mines it', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(7591, { timeOfDay: 7591, position: { x: -37.5, y: 72, z: -52.6 } });
  const cells = [{ x: -38, y: 72, z: -51, b: 'minecraft:yellow_bed' }, { x: -33, y: 69, z: -51, b: 'minecraft:coal_ore' }];
  // Camp at y=72 steps down one block at a time to a floor at y=69 beside the coal.
  for (let x = -40; x <= -32; x++) {
    for (let z = -55; z <= -50; z++) {
      const floor = x <= -36 ? 71 : x === -35 ? 70 : x === -34 ? 69 : 68;
      cells.push({ x, y: floor, z, b: 'minecraft:grass_block' });
    }
  }
  let coal = 1;
  let aimed;
  const walks = [];
  const broken = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: cells.filter(cell => !broken.includes(String([cell.x, cell.y, cell.z]))) };
    if (name === 'get_inventory') {
      const slots = [{ id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 }, { id: 'minecraft:birch_log', slot: 1, count: 12 },
        { id: 'minecraft:coal', slot: 2, count: coal }];
      return { slots, mainHand: slots[0], selectedSlot: 0 };
    }
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:stone_pickaxe' } };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:coal_ore' } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      walks.push(args.pos);
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.push(String(args.pos));
    return { broken: true };
  };
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor: [-37.5, 72, -50.5],
    due: 11_500, tried: new Set(['look', 'sapling']), leash: 5 });

  coal = 8;
  assert.notEqual((await pulse())?.job, 'mine-coal', 'a stocked player stays by the bed');
  assert.deepEqual(walks, []);
  coal = 1;
  player = pose(7600, { timeOfDay: 7600, position: { x: -37.5, y: 72, z: -52.6 } });
  assert.deepEqual(await pulse(), { job: 'mine-coal', mined: 1 });
  assert.deepEqual(broken, ['-33,69,-51']);
  assert.equal(walks[0][1], 69, 'reaches the floor beside the coal');

  // SAdMCH: the coal shelf was ten blocks below the wait by the brown bed.
  cells.length = walks.length = 0;
  cells.push({ x: 10, y: 127, z: -34, b: 'minecraft:brown_bed' },
    { x: -4, y: 119, z: -41, b: 'minecraft:coal_ore' });
  for (let x = -5; x <= 10; x++) {
    cells.push({ x, y: Math.max(116, Math.min(126, x + 118)), z: -32, b: 'minecraft:grass_block' });
  }
  for (let z = -33; z >= -42; z--) cells.push({ x: -5, y: 116, z, b: 'minecraft:stone' });
  player = pose(5715, { timeOfDay: 5715, position: { x: 9.5, y: 127, z: -31.42 } });
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [10, 127, -34],
    due: 11500, tried: new Set(['look', 'sapling']), leash: 5 });
  assert.equal(job?.mined, 1);
  assert.deepEqual(walks.at(-1), [9, 127, -32]);
});

test('PQKyLg: take exposed iron within reach during the wait for bedtime', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(2679, { timeOfDay: 2679, position: { x: 54.581, y: 123, z: 818.499 } });
  const ore = [53, 122, 816];
  const cells = [{ x: 53, y: 122, z: 816, b: 'minecraft:iron_ore' },
    { x: 54, y: 122, z: 818, b: 'minecraft:stone' }];
  const pick = { id: 'minecraft:stone_pickaxe', count: 1, slot: 5, maxDamage: 131, damage: 0 };
  const broken = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [pick], mainHand: pick, selectedSlot: 5 };
    if (name === 'look') return assert.deepEqual(args.at, ore);
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: ore, block: cells[0].b } };
    assert.equal(name, 'break_block');
    broken.push(args.pos);
    return { broken: true };
  };
  await doIdleWork(action, player, { activity: 'before-bed', anchor: [56.5, 124, 818.5],
    due: 12542, tried: new Set(['look', 'sapling', 'no-tree', 'coal', 'stone']) });
  assert.deepEqual(broken, [ore]);
});

test('UUNiQu: with one cobblestone, no coal and no tree, mine the stone showing below camp instead of staring at the sky', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(4555, { timeOfDay: 4555, position: { x: 192.71, y: 71, z: 199.66 } });
  const cells = [{ x: 192, y: 71, z: 200, b: 'minecraft:yellow_bed' }];
  // The camp steps down one block at a time to the quarry floor beside the stone.
  for (let x = 190; x <= 198; x++) {
    for (let z = 198; z <= 201; z++) {
      cells.push({ x, y: x <= 194 ? 70 : x === 195 ? 69 : x === 196 ? 68 : 67, z, b: 'minecraft:grass_block' });
    }
  }
  cells.push({ x: 199, y: 68, z: 199, b: 'minecraft:stone' });
  let cobblestone = 64;
  let aimed;
  const broken = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: cells.filter(cell => !broken.includes(String([cell.x, cell.y, cell.z]))) };
    if (name === 'get_inventory') {
      const slots = [{ id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 },
        { id: 'minecraft:cobblestone', slot: 1, count: cobblestone }];
      return { slots, mainHand: slots[0], selectedSlot: 0 };
    }
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:stone_pickaxe' } };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:stone' } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.push(String(args.pos));
    return { broken: true };
  };
  const tried = new Set(['look', 'sapling']);
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor: [192.5, 71, 200.5],
    due: 12_542, tried, leash: 4.5 });

  assert.notEqual((await pulse())?.job, 'mine-stone', 'a full stack is enough');
  cobblestone = 1;
  tried.delete('stone');
  player = pose(4600, { timeOfDay: 4600, position: { x: 192.71, y: 71, z: 199.66 } });
  assert.deepEqual(await pulse(), { job: 'mine-stone', mined: 1 });
  assert.deepEqual(broken, ['199,68,199']);
  assert.ok(!tried.has('stone'), 'free to go back for more');
});

test('0OeSns: walk back down a stair that keeps turning to mine the quarry 6 blocks from the bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(6268, { timeOfDay: 6268, position: { x: -42.48, y: 82, z: -76.5 } });
  // The only way from camp to the stone turns at every other block and drops four.
  const stair = [[-43, 82, -77], [-43, 82, -78], [-42, 81, -78], [-42, 81, -79], [-41, 80, -79],
    [-41, 80, -80], [-40, 79, -80], [-40, 79, -79], [-39, 78, -79]];
  const cells = stair.map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:grass_block' }));
  const stone = [-39, 78, -81];
  cells.push({ x: stone[0], y: stone[1], z: stone[2], b: 'minecraft:stone' });
  const walked = [];
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') {
      const slots = [{ id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 }];
      return { slots, mainHand: slots[0], selectedSlot: 0 };
    }
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:stone_pickaxe' } };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:stone' } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      walked.push(args.pos);
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    return { broken: true };
  };

  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-42.48, 82, -76.5],
    due: 12_542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']), leash: 3 });
  assert.equal(job?.job, 'mine-stone');
  assert.ok(walked.length > 4, 'the walk has more than four straight legs');
});

test('L6jcG5: with no wood and time to kill, walk back to the half-chopped oak 16 blocks away', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(4200, { timeOfDay: 4200, position: { x: -6.5, y: 88, z: 10.5 } });
  const cells = [{ x: -6, y: 88, z: 10, b: 'minecraft:yellow_bed' }];
  for (let x = -15; x <= -4; x++) {
    for (let z = -9; z <= 13; z++) cells.push({ x, y: 87, z, b: 'minecraft:grass_block' });
  }
  // The bottom four logs went into the starter tools. These are what the first visit left.
  const trunk = [[-10, 92, -6], [-9, 92, -5], [-10, 93, -6], [-9, 92, -4]];
  cells.push(...trunk.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:oak_log' })),
    { x: -9, y: 94, z: -5, b: 'minecraft:oak_leaves' }, { x: -10, y: 94, z: -5, b: 'minecraft:oak_leaves' });
  let aimed;
  const broken = [];
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: cells.filter(cell => !broken.includes(String([cell.x, cell.y, cell.z]))) };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:mutton', count: 3 }] };
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'go_to') {
      walks.push(args);
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.push(String(args.pos));
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-5.5, 88, 10.5],
    due: 11_500, tried: new Set(['look', 'sapling']), leash: 5 });
  assert.equal(job.job, 'gather-wood');
  assert.equal(job.logs, trunk.length);
  assert.deepEqual([...broken].sort(), trunk.map(String).sort());
  assert.deepEqual([Math.floor(player.position.x), Math.floor(player.position.z)], [-7, 10], 'back at camp');
  // A ten-block leg needs more than the old fixed 45 ticks.
  assert.ok(walks.some(walk => walk.maxTicks >= 100), 'long legs get time to finish');
});

test('6zM2n8: with 65 acacia logs and no cobblestone, mine exposed stone before another tree', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const anchor = [129.5, 64, 402.5];
  let player = pose(8990, { timeOfDay: 8990, position: { x: 128.5, y: 65, z: 404.5 } });
  const cells = [];
  for (let z = 402; z <= 433; z++) {
    for (let x = 126; x <= 129; x++) cells.push({ x, y: z < 404 ? 63 : 64, z, b: 'minecraft:grass_block' });
  }
  cells.push({ x: 127, y: 68, z: 423, b: 'minecraft:acacia_log' },
    { x: 127, y: 69, z: 423, b: 'minecraft:acacia_leaves' },
    { x: 126, y: 66, z: 433, b: 'minecraft:stone' });
  const slots = [{ id: 'minecraft:stone_pickaxe', slot: 6, count: 1, maxDamage: 131 },
    { id: 'minecraft:acacia_log', slot: 14, count: 64 }, { id: 'minecraft:acacia_log', slot: 18, count: 1 }];
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots, mainHand: slots[0], selectedSlot: 6 };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    if (name === 'look') return void (aimed = args.at);
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed,
      block: aimed?.[2] === 423 ? 'minecraft:acacia_log' : 'minecraft:stone' } };
    if (name === 'select_slot') return { mainHand: slots[0] };
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [126, 66, 433]);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor,
    due: 12542, tried: new Set(['look', 'sapling', 'coal']), leash: 5 });
  assert.deepEqual(job, { job: 'mine-stone', mined: 1 });
});

test('hHr1jk: with enough wood and coal and minutes left before bed, fell the next tree anyway', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(7478, { timeOfDay: 7478, position: { x: -6.5, y: 103, z: -7.5 } });
  const cells = [];
  for (let x = -12; x <= 0; x++) {
    for (let z = -13; z <= -3; z++) cells.push({ x, y: 102, z, b: 'minecraft:grass_block' });
  }
  const trunk = [103, 104, 105, 106].map(y => [-4, y, -6]);
  cells.push(...trunk.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:birch_log' })),
    { x: -4, y: 106, z: -5, b: 'minecraft:birch_leaves' });
  let aimed;
  const broken = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: cells.filter(cell => !broken.includes(String([cell.x, cell.y, cell.z]))) };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:oak_log', count: 14 },
      { id: 'minecraft:coal', count: 8 }, { id: 'minecraft:stone_pickaxe', count: 1 }] };
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.push(String(args.pos));
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-6.5, 103, -7.5],
    due: 12_500, tried: new Set(['look', 'sapling']), leash: 3 });
  assert.equal(job?.job, 'gather-wood');
  assert.equal(job.logs, trunk.length);
});

test('odVvWP: travel farther for timber when camp or a planned house needs it', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const { starterHousePlanks } = await import('./expedition-house.mjs');
  const anchor = [0.5, 64, 0.5];
  const cells = [];
  for (let x = -1; x <= 10; x++) for (let z = -2; z <= 2; z++) {
    cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
  }
  const trunk = [64, 65, 66, 67].map(y => [8, y, 0]);
  cells.push(...trunk.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:birch_log' })),
    { x: 8, y: 67, z: 1, b: 'minecraft:birch_leaves' });
  const tried = new Set(['look', 'sapling', 'coal', 'stone']);
  const gather = async (logs, housePlanks = 0, site = tried, time = 9676) => {
    let player = pose(time, { timeOfDay: time, position: { x: anchor[0], y: anchor[1], z: anchor[2] } });
    let aimed;
    const walks = [];
    const broken = [];
    const axe = { id: 'minecraft:stone_axe', count: 1, slot: 0, maxDamage: 131 };
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells: cells.filter(cell => !broken.includes(String([cell.x, cell.y, cell.z]))) };
      if (name === 'get_entities') return { entities: [] };
      if (name === 'get_inventory') return { slots: [axe, { id: 'minecraft:oak_log', count: logs }], mainHand: axe };
      if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:birch_log' } };
      if (name === 'look') return void (aimed = args.at);
      if (name === 'go_to') {
        walks.push(args.pos);
        const [x, y, z] = args.pos;
        player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
        return { arrived: true };
      }
      assert.equal(name, 'break_block');
      broken.push(String(args.pos));
      return { broken: true };
    };
    await doIdleWork(action, player, { activity: 'before-bed', anchor, due: 12542, tried: site, leash: 5, housePlanks });
    return { walks, broken };
  };
  // 8Y0Hfh: a surplus trip stays off the list only while it cannot finish before field work ends.
  assert.deepEqual(await gather(17, 0, tried, 11_450), { walks: [], broken: [] });
  assert.ok((await gather(2)).broken.length, 'a new shortage can still reach the tree');
  const fresh = () => new Set(['look', 'sapling', 'coal', 'stone']);
  const plan = starterHousePlanks();
  assert.ok((await gather(12, plan, fresh())).broken.length, 'a declared build can still fund a longer trip');
  assert.equal((await gather(Math.ceil(plan / 4), plan, fresh())).broken.length, trunk.length,
    '8Y0Hfh: with nothing nearer to do, a funded player still takes the tree instead of standing');
});

test('8Y0Hfh: with every reserve full, clear the bedside first, then walk to a farther tree instead of standing', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const anchor = [30.5, 70, -115.5];
  const cells = [{ x: 30, y: 70, z: -117, b: 'minecraft:short_grass' }];
  for (let x = 29; x <= 45; x++) for (let z = -119; z <= -114; z++) {
    cells.push({ x, y: 69, z, b: 'minecraft:grass_block' });
  }
  const trunk = [70, 71, 72, 73].map(y => [43, y, -117]);
  cells.push(...trunk.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:spruce_log' })),
    { x: 43, y: 73, z: -116, b: 'minecraft:spruce_leaves' });
  let player = pose(7334, { timeOfDay: 7334, position: { x: 31.5, y: 70, z: -117.5 } });
  let aimed;
  const gone = new Set();
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: cells.filter(c => !gone.has(String([c.x, c.y, c.z]))) };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:spruce_log', count: 14 },
      { id: 'minecraft:coal', count: 8 }, { id: 'minecraft:cobblestone', count: 64 },
      { id: 'minecraft:iron_axe', count: 1, slot: 0, maxDamage: 250 }] };
    if (name === 'observe') {
      const cell = cells.find(c => String([c.x, c.y, c.z]) === String(aimed));
      return { ...player, mainHand: { id: 'minecraft:iron_axe' }, crosshair: { type: 'block', pos: aimed, block: cell?.b } };
    }
    if (name === 'look') return void (aimed = args.at);
    if (name === 'select_slot' || name === 'click_slot') return { success: true, mainHand: { id: 'minecraft:iron_axe' } };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    gone.add(String(args.pos));
    return { broken: true };
  };
  const tried = new Set(['look', 'sapling', 'coal', 'stone']);
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor, due: 12_542, tried, leash: 5 });
  assert.equal((await pulse())?.job, 'clear-grass');
  const job = await pulse();
  assert.equal(job?.job, 'gather-wood');
  assert.equal(job.logs, trunk.length);
});

test('4wlzKy: camp work carries on past 17:30 until the bed opens', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  // 17:32 in game. The player stood at the field bed for another minute.
  const player = pose(11_533, { timeOfDay: 11_533, position: { x: -46.5, y: 73, z: -287.5 } });
  const cells = [{ x: -47, y: 72, z: -289, b: 'minecraft:white_bed' }, { x: -46, y: 72, z: -288, b: 'minecraft:grass_block' },
    { x: -46, y: 73, z: -288, b: 'minecraft:short_grass' }];
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:short_grass' } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'break_block') return { broken: true };
    assert.fail(name);
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-46.5, 72, -288.5],
    due: 12_542, tried: new Set(['coal', 'no-tree']), leash: 5 });
  assert.deepEqual(job, { job: 'clear-grass', block: 'minecraft:short_grass', broken: true });
});

test('7u0h2l: fell the tall birch beside the bed, whose leaves start four blocks above its foot', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(6606, { timeOfDay: 6606, position: { x: 96.56, y: 80, z: -258.39 } });
  const cells = [];
  for (let x = 90; x <= 101; x++) {
    for (let z = -266; z <= -255; z++) cells.push({ x, y: 79, z, b: 'minecraft:grass_block' });
  }
  cells.push(...[80, 81, 82, 83, 84, 85, 86].map(y => ({ x: 95, y, z: -263, b: 'minecraft:birch_log' })),
    { x: 95, y: 87, z: -263, b: 'minecraft:birch_leaves' }, { x: 96, y: 84, z: -263, b: 'minecraft:birch_leaves' });
  let aimed;
  const broken = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: cells.filter(cell => !broken.includes(String([cell.x, cell.y, cell.z]))) };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:birch_planks', count: 2 }] };
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.push(String(args.pos));
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [96.56, 80, -258.39],
    due: 12_542, tried: new Set(['look', 'sapling']), leash: 3 });
  assert.equal(job?.job, 'gather-wood');
  assert.ok(broken.includes('95,80,-263'), 'starts at the foot of the trunk');
  assert.ok(job.logs >= 5);
});

test('yAPKYO: a trunk that climbs out of view is a tree, though its leaves are out of sight', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  // The jungle trunk two blocks from the bed, as surveyed: logs to the top of the view, no leaves below that.
  const work = async top => {
    let player = pose(10_575, { timeOfDay: 10_575, position: { x: -64.72, y: 68, z: 54.3 } });
    const cells = [{ x: -64, y: 68, z: 54, b: 'minecraft:brown_bed' }];
    for (let x = -70; x <= -58; x++) {
      for (let z = 48; z <= 60; z++) cells.push({ x, y: 67, z, b: 'minecraft:grass_block' });
    }
    for (let y = 68; y <= top; y++) cells.push({ x: -62, y, z: 54, b: 'minecraft:jungle_log' });
    let aimed;
    const broken = [];
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells: cells.filter(cell => !broken.includes(String([cell.x, cell.y, cell.z]))) };
      if (name === 'get_entities') return { entities: [] };
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
      if (name === 'look') return void (aimed = args.at);
      if (name === 'go_to') {
        const [x, y, z] = args.pos;
        player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
        return { arrived: true };
      }
      assert.equal(name, 'break_block');
      broken.push(String(args.pos));
      return { broken: true };
    };
    const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-63.5, 68, 54.5],
      due: 12_542, tried: new Set(['look', 'sapling']), leash: 5 });
    return { job, broken };
  };
  const tall = await work(76);
  assert.equal(tall.job?.job, 'gather-wood');
  assert.ok(tall.broken.includes('-62,68,54'), 'starts at the foot of the trunk');
  // A short bare post might be somebody's build. Leave it.
  assert.deepEqual((await work(71)).broken, []);
});

test('MwHXbC: a hidden zombie past seven blocks does not stop work beside the bed', async () => {
  const { safeIdleWork } = await import('./expedition-idle-work.mjs');
  const near = (distance, lineOfSight) => pose(10_334, { timeOfDay: 10_334,
    threats: [{ type: 'minecraft:zombie', distance, lineOfSight }] });
  assert.equal(safeIdleWork(near(8.1, false)), true);
  assert.equal(safeIdleWork(near(9.8, false)), true);
  assert.equal(safeIdleWork(near(7.9, true)), false);
  assert.equal(safeIdleWork(near(7, false)), false);
});

test('2XoPCN: zombies seen 8.3 and 9.6 blocks away in a cave do not stop a healthy quarrying player', async () => {
  const { safeIdleWork } = await import('./expedition-idle-work.mjs');
  const threats = [{ type: 'minecraft:zombie', distance: 8.3, lineOfSight: true },
    { type: 'minecraft:zombie', distance: 9.6, lineOfSight: true }];
  assert.equal(safeIdleWork(pose(6_564, { timeOfDay: 6_564, threats })), true);
  const skeleton = [{ type: 'minecraft:skeleton', distance: 9.6, lineOfSight: true }];
  assert.equal(safeIdleWork(pose(6_564, { timeOfDay: 6_564, threats: skeleton })), false);
});

test('C5ukyA: with no wood and three minutes to kill, walk to the oak 22 blocks from the bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(8309, { timeOfDay: 8309, position: { x: -33.5, y: 70, z: 166.5 } });
  const cells = [{ x: -35, y: 70, z: 166, b: 'minecraft:white_bed' }];
  for (let x = -38; x <= -30; x++) {
    for (let z = 140; z <= 169; z++) cells.push({ x, y: 69, z, b: 'minecraft:grass_block' });
  }
  const trunk = [70, 71, 72, 73, 74, 75].map(y => [-33, y, 144]);
  cells.push(...trunk.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:oak_log' })),
    { x: -33, y: 76, z: 144, b: 'minecraft:oak_leaves' });
  let aimed;
  const broken = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') {
      return { cells: cells.filter(cell => Math.abs(cell.x - args.center[0]) <= (args.size[0] - 1) / 2
        && Math.abs(cell.z - args.center[2]) <= (args.size[2] - 1) / 2 && !broken.includes(String([cell.x, cell.y, cell.z]))) };
    }
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:stick', count: 1 }] };
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.push(String(args.pos));
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-33.5, 70, 166.5],
    due: 12_542, tried: new Set(['look', 'sapling']), leash: 4.5 });
  assert.equal(job?.job, 'gather-wood');
  assert.ok(job.logs >= 4, `felled ${job.logs}`);
  assert.deepEqual([Math.floor(player.position.x), Math.floor(player.position.z)], [-34, 166], 'back at camp');
});

for (const [title, pick, maxDamage, damage, mined] of [
  ['TlaVkg: take all the stone needed from a ledge 23 blocks from the bed before walking home', 'minecraft:stone_pickaxe', 131, 0, 12],
  ['rOG3g6: keep the pickaxe usable on the way home from optional camp mining', 'minecraft:wooden_pickaxe', 59, 49, 2],
]) test(title, async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(5000, { timeOfDay: 5000, position: { x: 283.5, y: 66, z: 100.5 } });
  const cells = [{ x: 283, y: 66, z: 101, b: 'minecraft:white_bed' }];
  for (let x = 282; x <= 305; x++) {
    for (let z = 86; z <= 102; z++) cells.push({ x, y: 65, z, b: 'minecraft:grass_block' });
  }
  // Twelve stone showing in one face, with 8 cobblestone already carried.
  for (let y = 66; y <= 69; y++) {
    for (let z = 87; z <= 89; z++) cells.push({ x: 303, y, z, b: 'minecraft:stone' });
  }
  let aimed;
  const broken = new Set();
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: cells.filter(cell => !broken.has(String([cell.x, cell.y, cell.z]))) };
    if (name === 'get_inventory') {
      const slots = [{ id: pick, slot: 0, count: 1, maxDamage, damage: damage + broken.size },
        { id: 'minecraft:cobblestone', slot: 1, count: 8 }];
      return { slots, mainHand: slots[0], selectedSlot: 0 };
    }
    if (name === 'select_slot') return { mainHand: { id: pick } };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:stone' } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.add(String(args.pos));
    return { broken: true };
  };

  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [283.5, 66, 100.5],
    due: 12_542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']), leash: 5 });
  assert.deepEqual(job, { job: 'mine-stone', mined });
  assert.equal(broken.size, mined);
});

test('6VjjzM: mine the coal showing in the quarry 6 blocks below camp instead of standing at the bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(4563, { timeOfDay: 4563, position: { x: 46.5, y: 72, z: 67.75 } });
  // A stair from camp down to a quarry floor at Y=65, with coal in its far face.
  const floor = Array.from({ length: 14 }, (_, i) => ({ x: 46, y: Math.max(64, 71 - i), z: 67 + i, b: 'minecraft:dirt' }));
  const cells = [...floor, { x: 46, y: 66, z: 80, b: 'minecraft:coal_ore' }];
  let aimed;
  const broken = new Set();
  const action = async (name, args) => {
    if (name === 'get_blocks') {
      return { cells: cells.filter(cell => ['x', 'y', 'z'].every((axis, i) =>
        Math.abs(cell[axis] - args.center[i]) <= (args.size[i] - 1) / 2) && !broken.has(String([cell.x, cell.y, cell.z]))) };
    }
    if (name === 'get_inventory') {
      const slots = [{ id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 }];
      return { slots, mainHand: slots[0], selectedSlot: 0 };
    }
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:stone_pickaxe' } };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:coal_ore' } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.add(String(args.pos));
    return { broken: true };
  };

  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [46.5, 72, 67.75],
    due: 12_542, tried: new Set(['look', 'sapling', 'no-tree']), leash: 5 });
  assert.deepEqual(job, { job: 'mine-coal', mined: 1 });
});

test('UQ2bi8: with minutes to kill, walk down the slope to the oak 32 blocks from the bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  // The player stood by the workbench, two blocks south of the bed, with no wood at all.
  let player = pose(4817, { timeOfDay: 4817, position: { x: 43.48, y: 72, z: 156.56 } });
  const cells = [{ x: 44, y: 72, z: 154, b: 'minecraft:white_bed' }];
  // Grass stepping down from camp (stand at 72) to the oak's foot (stand at 70).
  for (let x = 43; x <= 48; x++) {
    for (let z = 120; z <= 158; z++) cells.push({ x, y: z >= 140 ? 71 : z >= 132 ? 70 : 69, z, b: 'minecraft:grass_block' });
  }
  cells.push(...[70, 71, 72, 73, 74].map(y => ({ x: 46, y, z: 122, b: 'minecraft:oak_log' })),
    { x: 46, y: 75, z: 122, b: 'minecraft:oak_leaves' });
  let aimed;
  const broken = new Set();
  const action = async (name, args) => {
    if (name === 'get_blocks') {
      return { cells: cells.filter(cell => [cell.x, cell.y, cell.z]
        .every((v, i) => Math.abs(v - args.center[i]) <= (args.size[i] - 1) / 2) && !broken.has(String([cell.x, cell.y, cell.z]))) };
    }
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:stick', count: 1 }] };
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'look') {
      // dwgoAb: at arm's length the next log hides the foot of the trunk.
      const middle = [46, 71, 122];
      aimed = String(args.at) === '46,70,122' && !broken.has(String(middle)) ? middle : args.at;
      return;
    }
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.add(String(args.pos));
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [44.5, 72, 154.5],
    due: 12_542, tried: new Set(['look', 'sapling']), leash: 4 });
  assert.equal(job?.job, 'gather-wood');
  assert.ok(broken.has('46,70,122'), 'take the stump after clearing the log in front');
  assert.ok(job.logs >= 4, `felled ${job.logs}`);
  assert.deepEqual([Math.floor(player.position.x), Math.floor(player.position.z)], [43, 156], 'back at camp');
});

test('0sUYdf: turn newly mined stone into a sword at the camp table before bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [232, 69, 384], table: [232, 68, 387] };
  const slots = ['stone_pickaxe', 'wooden_sword', 'stick', 'furnace', 'cooked_mutton']
    .map(item => ({ id: 'minecraft:' + item, count: 1 }));
  const done = new Error('Waiting for bedtime');
  const crafts = [];
  const action = async (name, args) => {
    if (name === 'observe') return pose(5693, { timeOfDay: 5693, food: 20,
      position: { x: 230.58, y: 68, z: 385.5 }, crosshair: { pos: camp.table } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [{ x: 232, y: 68, z: 387, b: 'minecraft:crafting_table' }] };
    if (name === 'look' || name === 'stop') return {};
    if (name === 'interact_block') {
      assert.deepEqual(args.pos, camp.table);
      return { screenOpened: 'CraftingScreen' };
    }
    assert.fail(name);
  };
  action.idlePulse = async () => {
    if (slots.some(stack => stack.id === 'minecraft:cobblestone')) throw done;
    slots.push({ id: 'minecraft:cobblestone', count: 2 });
    return { job: 'mine-stone', mined: 2 };
  };
  await assert.rejects(adoptAtNight(action, camp, async id => crafts.push(id), { prepareStoneKit: false }), done);
  assert.deepEqual(crafts, ['minecraft:stone_sword']);
});

test('TfWiGt: pack the field kit when wood arrives during the bed wait', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [16, 64, -91], table: [18, 64, -92] };
  const slots = ['stone_pickaxe', 'stick', 'furnace', 'cooked_mutton'].map(item => ({ id: 'minecraft:' + item, count: 1 }));
  const crafts = [];
  const done = new Error('Waiting for bedtime');
  let gathered = false;
  const action = async name => {
    if (name === 'observe') return pose(5583, { timeOfDay: 5583, food: 19, position: { x: 17, y: 64, z: -93 } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [] };
    if (name === 'look') return {};
    assert.fail(name);
  };
  action.idlePulse = async () => {
    if (gathered) throw done;
    gathered = true;
    slots.push({ id: 'minecraft:oak_log', count: 6 });
    return { job: 'gather-wood', broken: true, logs: 7 };
  };
  await assert.rejects(adoptAtNight(action, camp, async (id, count) => {
    crafts.push(id);
    slots.push({ id, count });
  }, { prepareStoneKit: false }), done);
  assert.deepEqual(crafts, ['minecraft:oak_planks', 'minecraft:oak_planks', 'minecraft:crafting_table', 'minecraft:stick']);
});

test('OYWnRC: a blocked step on the way to stone leaves another approach open', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5480, { timeOfDay: 5480, position: { x: -72.73, y: 100, z: -45.4 } });
  const cells = [];
  for (const x of [-73, -72]) for (let z = -46; z >= -53; z--)
    cells.push({ x, y: 99, z, b: 'minecraft:grass_block' });
  cells.push({ x: -73, y: 100, z: -54, b: 'minecraft:stone' });
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131 }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      walks.push(args.pos);
      return { arrived: false, position: [-72.5, 101, -52.25] };
    }
    assert.fail(name);
  };
  const tried = new Set(['look', 'sapling', 'no-tree', 'coal']);
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor: [-73.5, 100, -45.5], due: 12542, tried });
  await pulse();
  await pulse();
  assert.deepEqual(walks[0], [-73, 100, -53]);
  assert.equal(walks.length, 2);
  assert.notDeepEqual(walks[1], walks[0]);
});

test('mzHDHK: turn back at the first unsafe stair and remember it on the next supply trip', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const home = [-159, 95, -46];
  const player = pose(5480, { timeOfDay: 5480, position: { x: -158.5, y: 95, z: -45.5 } });
  const cells = [95, 95, 94, 94, 93, 93, 92, 91].map((y, index) =>
    ({ x: -159 - index, y: y - 1, z: -46, b: 'minecraft:grass_block' }));
  for (const z of [-45, -44]) cells.push({ x: -166, y: 90, z, b: 'minecraft:grass_block' });
  cells.push({ x: -166, y: 91, z: -43, b: 'minecraft:stone' });
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const tried = new Set(['look', 'sapling', 'no-tree', 'coal']);
  let here = home;
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [pick], mainHand: pick, selectedSlot: 0 };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { ...player, position: { x: here[0] + 0.5, y: here[1], z: here[2] + 0.5 },
      threats: [{ type: 'minecraft:zombie', distance: here[0] <= -166 ? 7 : 8, lineOfSight: false }] };
    assert.equal(name, 'go_to');
    assert.equal(args.pos[2], -46, 'stay out of the passage beyond the dangerous stair');
    here = args.pos;
    walks.push(here);
    return { arrived: true };
  };
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor: [-158.5, 95, -45.5], due: 12542, tried });
  await pulse();
  assert.ok(walks.some(([x]) => x === -166));
  assert.deepEqual(walks.at(-1), home);
  const firstTrip = walks.length;
  await pulse();
  assert.equal(walks.length, firstTrip);
});

test('9QaK4C: remember an unsafe mining spot across errands and use a different approach', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const home = [-159, 95, -46];
  const blocked = [-165, 95, -46];
  const player = pose(10036, { timeOfDay: 10036, position: { x: -158.6, y: 95, z: -45.5 } });
  const cells = [];
  for (let x = -165; x <= -159; x++) for (const z of [-44, -45, -46]) {
    cells.push({ x, y: 94, z, b: 'minecraft:grass_block' });
  }
  cells.push({ x: -166, y: 95, z: -46, b: 'minecraft:coal_ore' }, { x: -166, y: 96, z: -46, b: 'minecraft:stone' },
    { x: -166, y: 95, z: -44, b: 'minecraft:stone' });
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131 };
  const walks = [];
  let here = home;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [pick], mainHand: pick, selectedSlot: 8 };
      case 'get_entities': return { entities: [] };
      case 'select_slot': return { mainHand: pick };
      case 'go_to':
        walks.push(args.pos);
        if (walks.length > 2 && args.pos[0] === -165) return { arrived: false };
        here = args.pos;
        return { arrived: true };
      case 'observe': return { ...player, position: { x: here[0] + 0.5, y: here[1], z: here[2] + 0.5 },
        threats: [{ type: 'minecraft:zombie', distance: String(here) === String(blocked) ? 6.1 : 9, lineOfSight: false }] };
      default: assert.fail(name);
    }
  };
  const tried = new Set(['look', 'sapling', 'no-tree']);
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor: [-158.5, 95, -45.5], due: 12542, tried });
  await pulse();
  assert.deepEqual(walks, [blocked, home]);
  await pulse();
  assert.deepEqual(walks.at(-1), [-165, 95, -44]);
  assert.ok(!walks.slice(2).some(step => String(step) === String(blocked)));
});

test('rCnY2Z: finish the last step down before mining camp coal', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(8341, { timeOfDay: 8341, position: { x: -470.5, y: 71, z: 25.5 } });
  const cells = [
    { x: -471, y: 70, z: 25, b: 'minecraft:dirt' },
    { x: -471, y: 69, z: 26, b: 'minecraft:stone' },
    { x: -471, y: 71, z: 27, b: 'minecraft:coal_ore' },
  ];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131 };
  let falling, aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [pick], mainHand: pick, selectedSlot: 8 };
    if (name === 'select_slot') return { mainHand: pick };
    if (name === 'go_to') {
      if (falling) {
        assert.deepEqual(args.pos, [-471, 71, 25]);
        return { arrived: true };
      }
      assert.deepEqual(args.pos, [-471, 70, 26]);
      falling = [70.9216, 70.7664];
      return { arrived: true, position: [-470.5, 71, 26.38] };
    }
    if (name === 'observe') {
      if (!falling) return player;
      return { ...player, onGround: !falling.length, position: { x: -470.5, y: falling.shift() ?? 70, z: 26.49 },
        crosshair: { type: 'block', pos: aimed, block: 'minecraft:coal_ore' } };
    }
    if (name === 'look') return void (aimed = args.at);
    assert.equal(name, 'break_block');
    assert.equal(falling.length, 0);
    assert.deepEqual(args.pos, [-471, 71, 27]);
    return { broken: true };
  };
  assert.deepEqual(await doIdleWork(action, player, { activity: 'before-bed', anchor: [-470.5, 71, 25.5],
    due: 12_542, tried: new Set(['look', 'sapling', 'no-tree']), leash: 5 }), { job: 'mine-coal', mined: 1 });
});

test('9RoxBK: clear the vine and chop the jungle log on the same trip before bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(6611, { timeOfDay: 6611, position: { x: -698.5, y: 72, z: -470.5 } });
  const cells = [{ x: -704, y: 72, z: -474, b: 'minecraft:jungle_log' },
    { x: -704, y: 74, z: -474, b: 'minecraft:jungle_leaves' }];
  for (let x = -705; x <= -698; x++) {
    for (let z = -475; z <= -470; z++) cells.push({ x, y: 71, z, b: 'minecraft:grass_block' });
  }
  const vine = [-703, 73, -474];
  const cuts = [];
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'go_to') return { arrived: true };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'observe') return { ...player, crosshair: aimed && !cuts.length
      ? { pos: vine, block: 'minecraft:vine' } : { pos: aimed } };
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-698.5, 72, -470.5],
    due: 12542, tried: new Set(['look', 'sapling']), leash: 5 });
  assert.equal(job?.job, 'gather-wood');
  assert.deepEqual(cuts, [vine, [-704, 72, -474]]);
  assert.equal(job.logs, 1);
});

test('ZNJSaU: leave the canopy underfoot intact when aiming down at a birch', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const start = pose(11865, { position: { x: -112.5, y: 90, z: -75.5 } });
  const cells = [{ x: -135, y: 89, z: -81, b: 'minecraft:birch_log' },
    { x: -136, y: 92, z: -81, b: 'minecraft:birch_leaves' }];
  for (let x = -137; x <= -111; x++) {
    for (let z = -82; z <= -74; z++) cells.push({ x, y: x < -120 ? 88 : 89, z, b: 'minecraft:grass_block' });
  }
  let aimed;
  const cuts = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'go_to') return { arrived: true };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'observe') return aimed ? pose(12121, { position: { x: -135.49974, y: 93, z: -80.5424 },
      crosshair: { pos: [-136, 92, -81], block: 'minecraft:birch_leaves' } }) : start;
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    return { broken: true };
  };
  await doIdleWork(action, start, { activity: 'before-bed', anchor: [-110.5, 90, -73.5],
    due: 12542, tried: new Set(['look', 'sapling']), leash: 5 });
  assert.deepEqual(aimed, [-135, 89, -81]);
  assert.deepEqual(cuts, []);
});

test('SQZpes: keep working at camp while a daylight spider stays beyond three blocks', async () => {
  const { safeIdleWork } = await import('./expedition-idle-work.mjs');
  const nearSpider = (timeOfDay, distance) => pose(timeOfDay, { timeOfDay,
    threats: [{ type: 'minecraft:spider', distance, lineOfSight: true }] });
  assert.equal(safeIdleWork(nearSpider(8632, 7.7)), true);
  assert.equal(safeIdleWork(nearSpider(9272, 5.2)), true);
  assert.equal(safeIdleWork(nearSpider(9272, 3)), false);
  assert.equal(safeIdleWork(nearSpider(13000, 7.7)), false);
});

test('ejZm46: return to dry ground beside the table when the player overhangs air', async () => {
  const player = pose(5794, { position: { x: -40.8044, y: 94, z: -49.7347 }, food: 19 });
  const cells = Array.from({ length: 8 }, (_, i) =>
    ({ x: -41, y: 92, z: -51 - i, b: 'minecraft:grass_block' }));
  cells.push({ x: -42, y: 93, z: -51, b: 'minecraft:crafting_table' },
    { x: -41, y: 91, z: -50, b: 'minecraft:grass_block' },
    { x: -41, y: 93, z: -58, b: 'minecraft:oak_log' },
    { x: -41, y: 94, z: -58, b: 'minecraft:oak_leaves' });
  assert.deepEqual(await woodTripHome(player, cells, [-39.5, 92, -49.5]), [-41, 93, -51]);
});

test('DvaKAP: step off the bed for birch and return beside it', async () => {
  const player = pose(5344, { position: { x: -94.4155, y: 66.5625, z: -62.9609 } });
  const cells = [
    { x: -95, y: 66, z: -63, b: 'minecraft:white_bed' },
    { x: -94, y: 65, z: -63, b: 'minecraft:grass_block' },
    { x: -93, y: 65, z: -63, b: 'minecraft:grass_block' },
    { x: -93, y: 65, z: -62, b: 'minecraft:grass_block' },
    { x: -93, y: 64, z: -61, b: 'minecraft:dirt' },
    { x: -93, y: 65, z: -61, b: 'minecraft:birch_log' },
    { x: -93, y: 67, z: -61, b: 'minecraft:birch_leaves' },
  ];
  assert.deepEqual(await woodTripHome(player, cells, [-94.5, 66, -63.5]), [-94, 66, -63]);
});

async function woodTripHome(player, cells, anchor) {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const route = [];
  let target;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: args.size[0] === 9 ? cells.filter(c => Math.abs(c.z - args.center[2]) <= 4) : cells };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [] };
      case 'go_to': route.push(args.pos); return { arrived: true };
      case 'look': target = args.at; return {};
      case 'observe': return { ...player, crosshair: { pos: target } };
      case 'break_block': return { broken: true };
      default: assert.fail(name);
    }
  };
  const work = await doIdleWork(action, player, { activity: 'before-bed', anchor,
    leash: 6, due: 12542, tried: new Set() });
  assert.equal(work?.job, 'gather-wood');
  assert.equal(work.logs, 1);
  return route.at(-1);
}

test('8eW2j8: walk to a tree and back from a village path just below ground level', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(2649, { position: { x: 44.76, y: 62.9375, z: -2.54 } });
  const cells = Array.from({ length: 8 }, (_, i) => ({ x: 44 + i, y: 62, z: -3,
    b: i === 0 ? 'minecraft:dirt_path' : 'minecraft:grass_block' }));
  cells.push({ x: 51, y: 63, z: -3, b: 'minecraft:acacia_log' },
    { x: 51, y: 64, z: -3, b: 'minecraft:acacia_leaves' });
  const route = [];
  let target;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { pos: target } };
      case 'get_inventory': return { slots: [{ id: 'minecraft:acacia_planks', count: 3 }] };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: args.size[0] > 9 ? cells : cells.slice(0, 5) };
      case 'go_to':
        route.push(args.pos);
        return { arrived: true };
      case 'look': target = args.at; return {};
      case 'break_block':
        assert.deepEqual(args.pos, [51, 63, -3]);
        return { broken: true };
      default: assert.fail(name);
    }
  };
  const work = await doIdleWork(action, player, { activity: 'before-bed', anchor: [44.5, 63, -2.5],
    leash: 6, due: 9000, tried: new Set() });
  assert.equal(work?.job, 'gather-wood');
  assert.equal(work.logs, 1);
  assert.deepEqual(route.at(-1), [44, 63, -3]);
});

test('Zxcb95: cut the nearby birch before walking across the forest for a larger oak', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(9429, { position: { x: -68.76, y: 69, z: -81.5 } });
  const cells = [];
  // Flatten the slope so both trunks have clear round trips.
  for (let x = -94; x <= -68; x++) {
    for (let z = -87; z <= -61; z++) cells.push({ x, y: 68, z, b: 'minecraft:grass_block' });
  }
  for (const [x, z, type, height] of [[-78, -86, 'birch', 7], [-93, -62, 'oak', 6]]) {
    for (let y = 69; y < 69 + height; y++) cells.push({ x, y, z, b: 'minecraft:' + type + '_log' });
    cells.push({ x, y: 69 + height, z, b: 'minecraft:' + type + '_leaves' });
  }
  for (const x of [-94, -92, -91]) cells.push({ x, y: 73, z: -62, b: 'minecraft:oak_log' });
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') return { arrived: true };
    if (name === 'look') aimed = args.at;
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'break_block') return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-69.5, 69, -81.5],
    due: 12542, tried: new Set(['look', 'sapling', 'coal']) });
  assert.equal(job?.block, 'minecraft:birch_log');
});

test('DoCzZO: take the clear birch instead of jumping into leaves for a taller oak', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(8205, { position: { x: -101.2, y: 80, z: 124.5 } });
  const cells = [];
  const add = (x, y, z, id) => cells.push({ x, y, z, b: 'minecraft:' + id });
  for (let x = -102; x <= -91; x++) add(x, 79, 124, 'grass_block');
  for (let x = -92; x <= -88; x++) {
    add(x, x < -89 ? 79 : 80, 123, 'grass_block');
    if (x <= -89) add(x, 82, 123, 'birch_leaves');
  }
  for (let y = 80; y <= 84; y++) add(-91, y, 124, 'birch_log');
  for (let y = 81; y <= 86; y++) add(-88, y, 123, 'oak_log');
  add(-88, 87, 123, 'oak_leaves');
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'go_to') return { arrived: args.pos[1] === 80 };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    assert.equal(name, 'break_block');
    return { broken: true };
  };
  const work = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-101, 80, 122],
    due: 12542, tried: new Set(['look']) });
  assert.equal(work?.block, 'minecraft:birch_log');
  assert.equal(work.logs, 5);
});

test('fOqBUe: harvest a sapling that grows after the camp tree search ran out', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(7028, { position: { x: -56.647, y: 111, z: 91.5 } });
  const tried = new Set(['look', 'no-tree', 'coal', 'stone']);
  const sapling = { slot: 4, id: 'minecraft:oak_sapling', count: 1 };
  const cells = [-60, -59].map(x => ({ x, y: 111, z: 92, b: 'minecraft:white_bed' }));
  for (let x = -56; x >= -58; x--) {
    for (let z = 92; z <= 94; z++) cells.push({ x, y: z < 94 ? 110 : 109, z, b: 'minecraft:grass_block' });
  }
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [sapling], selectedSlot: 4 };
    if (name === 'select_slot') return { mainHand: sapling };
    if (name === 'place_block') {
      assert.deepEqual(args.pos, [-56, 110, 94]);
      return { blockAtPos: sapling.id };
    }
    if (name === 'go_to') return { arrived: true };
    if (name === 'look') aimed = args.at;
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'break_block') return { broken: true };
  };
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', tried,
    anchor: [-58.5, 111, 92.5], leash: 5, due: 12542 });
  assert.equal((await pulse())?.planted, true);
  player.gameTime = 8113;
  player.position = { x: -57.485, y: 111, z: 92.464 };
  for (let y = 110; y <= 115; y++) cells.push({ x: -56, y, z: 94, b: 'minecraft:oak_log' });
  cells.push({ x: -56, y: 116, z: 94, b: 'minecraft:oak_leaves' });
  assert.equal((await pulse())?.job, 'gather-wood');
});

test('lwKQdm: stop pushing through the canopy when the leaf cannot be broken', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(9085, { position: { x: 169.5, y: 79, z: -75.5 } });
  const cells = [];
  for (let x = 169; x <= 178; x++) cells.push({ x, y: 78, z: -76, b: 'minecraft:grass_block' });
  for (let y = 79; y <= 82; y++) cells.push({ x: 178, y, z: -76, b: 'minecraft:spruce_log' });
  cells.push({ x: 178, y: 83, z: -76, b: 'minecraft:spruce_leaves' });
  const attempts = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'go_to') return { arrived: false,
      reason: 'blocked by minecraft:spruce_leaves at 173,80,-76 (head); break it or go around' };
    assert.equal(name, 'break_block');
    attempts.push(args.pos);
    return { ok: false, status: 'blocked', blockedAt: [174, 80, -76] };
  };
  await doIdleWork(action, player, { activity: 'before-bed', anchor: [169, 79, -76],
    due: 12542, tried: new Set(['look']) });
  assert.deepEqual(attempts, [[173, 80, -76]]);
});

test('g1VoCx: give a ten-block stone walk enough time to finish the descent', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(9895, { timeOfDay: 9895, position: { x: -616.77, y: 67, z: 392.5 } });
  const cells = [];
  for (let z = 392; z >= 382; z--)
    cells.push({ x: -617, y: z >= 384 ? 66 : z - 318, z, b: 'minecraft:grass_block' });
  cells.push({ x: -617, y: 65, z: 381, b: 'minecraft:stone' });
  let walk;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131 }] };
    assert.equal(name, 'go_to');
    walk = args;
    return { arrived: false, position: [-616.5, 66.54, 382.98], ticks: 46 };
  };
  await doIdleWork(action, player, { activity: 'before-bed', anchor: [-616.5, 67, 392.5],
    due: 12542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']) });
  assert.deepEqual(walk.pos, [-617, 65, 382]);
  assert.ok(walk.maxTicks > 46, 'the player was still airborne at tick 46');
});

test('lD1tkx: reconsider camp supplies after mining beyond the five-block start radius', async () => {
  const { workOutsideShelter } = await import('./expedition-home.mjs');
  const entrance = [15, 89, 13];
  const player = pose(6766, { timeOfDay: 6766, position: { x: 15.5, y: 89, z: 13.5 } });
  const cells = [];
  for (let x = 6; x <= 16; x++) {
    for (let z = 8; z <= 14; z++) cells.push({ x, y: 88, z, b: 'minecraft:gravel' });
  }
  cells.push({ x: 8, y: 89, z: 10, b: 'minecraft:stone' });
  let aimed;
  const mined = [];
  const action = async (name, args) => {
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:stone_pickaxe' } };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:stone' } };
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') {
      const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
      return { slots: [pick], mainHand: pick, selectedSlot: 0 };
    }
    if (name === 'get_entities') return { entities: [] };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
    if (name === 'break_block') {
      cells.pop();
      mined.push(args.pos);
      if (mined.length === 1) cells.push({ x: 15, y: 89, z: 9, b: 'minecraft:stone' });
      return { broken: true };
    }
    assert.fail(name);
  };
  await workOutsideShelter(action, entrance);
  assert.deepEqual(mined, [[8, 89, 10], [15, 89, 9]]);
});

test('8QDA6N: land after picking up stone and mine the next exposed block before leaving', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(6582, { timeOfDay: 6582, position: { x: -750.5, y: 93, z: -85.5 } });
  const cells = [-751, -750, -749, -748, -747].map(x => ({ x, y: 92, z: -85, b: 'minecraft:grass_block' }));
  cells.push({ x: -747, y: 92, z: -86, b: 'minecraft:stone' },
    { x: -747, y: 91, z: -86, b: 'minecraft:gravel' }, { x: -745, y: 92, z: -83, b: 'minecraft:stone' });
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131 };
  let aimed, falling;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [pick], mainHand: pick, selectedSlot: 8 };
    if (name === 'select_slot') return { mainHand: pick };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
    if (name === 'observe') {
      const onGround = !falling?.length;
      if (falling) player.position = { x: -746.3, y: falling.shift() ?? 92, z: -85.7 };
      return { ...player, onGround, crosshair: { type: 'block', pos: aimed, block: 'minecraft:stone' } };
    }
    if (name === 'look') return void (aimed = args.at);
    assert.equal(name, 'break_block');
    if (!falling) falling = [93.42, 92.676, 92.162];
    else assert.equal(falling.length, 0);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-750.5, 93, -85.5],
    due: 12_542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']), leash: 5 });
  assert.deepEqual(job, { job: 'mine-stone', mined: 2 });
});

test('HWZq7H: take stone beside the quarry stairs and keep every tread on the route home', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const player = pose(6500);
  const home = [0, 64, 0], landing = [5, 61, 0];
  const cells = [63, 63, 63, 62, 61, 60].map((y, x) =>
    ({ x, y, z: 0, b: x === 4 ? 'minecraft:stone' : 'minecraft:dirt' }));
  cells.push({ x: 6, y: 61, z: 0, b: 'minecraft:stone' });
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const broken = [];
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [pick], mainHand: pick, selectedSlot: 0 };
    if (name === 'select_slot') return { mainHand: pick };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:stone' } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    broken.push(args.pos);
    return { broken: true };
  };
  await doIdleWork(action, player, { activity: 'before-bed', anchor: [0.5, 64, 0.5],
    due: 12542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']), leash: 5 });
  assert.deepEqual(broken, [[6, 61, 0]]);
  const left = cells.filter(c => !broken.some(pos => String(pos) === String([c.x, c.y, c.z])));
  assert.ok(dryWaypoint(left, landing, [], undefined, 'surface', new Set(), undefined, [home]));
});

test('H0rFGh: take the stairs into the quarry instead of walking over its roof', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(6539, { timeOfDay: 6539, position: { x: -137.25, y: 66, z: -18.37 } });
  const cells = [[-138, 65, -19], [-138, 65, -20], [-138, 64, -21], [-139, 63, -21], [-140, 62, -21],
    [-141, 61, -21], [-142, 60, -21], [-142, 59, -20], [-142, 64, -21], [-142, 63, -20]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:dirt' }));
  cells.push({ x: -143, y: 60, z: -20, b: 'minecraft:stone' });
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, damage: 1, maxDamage: 131 };
  let aimed, landing;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [pick], mainHand: pick, selectedSlot: 0 };
    if (name === 'select_slot') return { mainHand: pick };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      assert.ok(!landing, 'finish landing before moving on');
      assert.ok(player.position.y - y <= 1, 'do not skip stairs under the roof');
      if (player.position.y === 66 && y === 65) {
        // The second trip reported arrival on the rim. The first trip settled two observations later.
        player.position = { x: -137.35, y: 66, z: -20.44 };
        landing = [66, 65.54, 65];
      } else player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true, position: Object.values(player.position) };
    }
    if (name === 'observe') {
      if (landing) {
        player.position.y = landing.shift();
        if (!landing.length) landing = undefined;
      }
      return { ...player, onGround: player.position.y !== 65.54, crosshair: { pos: aimed, block: 'minecraft:stone' } };
    }
    if (name === 'look') return void (aimed = args.at);
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [-143, 60, -20]);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [-137.5, 66, -18.5],
    due: 12542, tried: new Set(['look', 'no-tree', 'coal']) });
  assert.deepEqual(job, { job: 'mine-stone', mined: 1 });
  assert.deepEqual(player.position, { x: -137.5, y: 66, z: -18.5 });
});

test('jgL8ko: a repeated high arrival can still land and mine before returning to bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const { checkStepArrival } = await import('./expedition-target-reach.mjs');
  const player = pose(8985, { timeOfDay: 8985, position: { x: -16.5, y: 104, z: 47.38 } });
  const cells = [
    { x: -17, y: 103, z: 47, b: 'minecraft:dirt' },
    { x: -18, y: 102, z: 47, b: 'minecraft:stone' },
    { x: -19, y: 104, z: 47, b: 'minecraft:stone' },
  ];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131 };
  let aimed, falling;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [pick], mainHand: pick, selectedSlot: 8 };
    if (name === 'select_slot') return { mainHand: pick };
    if (name === 'go_to') {
      if (falling) {
        assert.deepEqual(args.pos, [-17, 104, 47]);
        return { arrived: true };
      }
      assert.deepEqual(args.pos, [-18, 103, 47]);
      falling = [103.7664];
      return checkStepArrival(new Map([['-18,103,47', 4]]), args, { arrived: true, position: [-17.3, 104, 47.6] });
    }
    if (name === 'observe') return falling ? { ...player, onGround: !falling.length,
      position: { x: -17.47, y: falling.shift() ?? 103, z: 47.55 },
      crosshair: { type: 'block', pos: aimed, block: 'minecraft:stone' } } : player;
    if (name === 'look') return void (aimed = args.at);
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [-19, 104, 47]);
    return { broken: true };
  };
  assert.deepEqual(await doIdleWork(action, player, { activity: 'before-bed', anchor: [-16.5, 104, 47.5],
    due: 12542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']), leash: 5 }), { job: 'mine-stone', mined: 1 });
});

test('OL9mIK: land beside the oak before aiming at the trunk', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(10864, { timeOfDay: 10864, position: { x: 168.5, y: 64, z: 39.32 } });
  const cells = [];
  for (let x = 158; x <= 170; x++) {
    for (let z = 31; z <= 42; z++) cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
  }
  cells.push({ x: 159, y: 65, z: 31, b: 'minecraft:oak_log' });
  cells.push({ x: 158, y: 66, z: 31, b: 'minecraft:oak_leaves' });
  let aimed;
  let walked = false;
  const heights = [64.9216, 64.53584];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      walked = true;
      return { arrived: true };
    }
    if (name === 'observe' && walked) {
      const y = heights.shift() ?? 64;
      return pose(11167, { timeOfDay: 11167, position: { x: 159.5, y, z: 32.6 },
        onGround: y === 64, crosshair: { pos: aimed } });
    }
    if (name === 'observe') return player;
    if (name === 'look') aimed = args.at;
    if (name === 'break_block') return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [169.5, 64, 41.5],
    due: 12542, tried: new Set(['look', 'sapling']), leash: 5 });
  assert.equal(job?.logs, 1);
});

test('rUPOJf: another spruce beyond the same unsafe step does not send us back to the drop', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(8322, { timeOfDay: 8322, position: { x: 48.28, y: 91, z: 30.57 } });
  const cells = [[48, 30], [47, 30], [46, 30], [45, 30], [45, 31], [44, 31], [43, 31], [44, 32]]
    .map(([x, z]) => ({ x, y: 90, z, b: 'minecraft:grass_block' }));
  for (const [x, z] of [[43, 31], [44, 32]]) {
    cells.push({ x, y: 91, z, b: 'minecraft:spruce_log' }, { x, y: 92, z, b: 'minecraft:spruce_leaves' });
  }
  let stops = 0;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return player;
    if (name === 'go_to') {
      if (String(args.pos) !== '45,91,31') return { arrived: true };
      stops++;
      return { arrived: false, position: [45.5, 91, 31.12], reason: 'drop of more than 3 blocks ahead, stopped' };
    }
  };
  const tried = new Set(['look', 'sapling', 'coal', 'stone']);
  const pulse = () => doIdleWork(action, player, { activity: 'before-bed', anchor: [47.5, 91, 31.5], due: 12542, tried });
  await pulse();
  assert.equal(stops, 1);
  await pulse();
  assert.equal(stops, 1);
});

test('j7PHVo: cut reachable oak while cooking when pickup takes one dry turn', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(7975, { position: { x: -215.333, y: 103, z: -44.953 } });
  const log = [-218, 103, -43];
  const cells = [
    [-216, 102, -45, 'grass_block'], [-216, 102, -44, 'grass_block'],
    [-217, 102, -44, 'grass_block'], [-218, 102, -43, 'dirt'],
    [-215, 103, -44, 'furnace'], [...log, 'oak_log'], [-218, 104, -43, 'oak_log'],
    [-218, 105, -43, 'oak_leaves'],
  ].map(([x, y, z, block]) => ({ x, y, z, b: 'minecraft:' + block }));
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'look') return;
    if (name === 'observe') return { ...player, crosshair: { pos: log } };
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, log);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'cooking', anchor: [-214.5, 103, -43.5],
    due: 8292, tried: new Set(['look']) });
  assert.equal(job?.broken, true);
});

test('a3g0hC: step down before turning to collect oak beside a stump while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(4648, { timeOfDay: 4648, food: 20, position: { x: 11.508, y: 72, z: -141.88 } });
  const log = [9, 72, -145];
  const cells = [
    [12, 72, -143, 'furnace'], [9, 71, -145, 'oak_log'], [...log, 'oak_log'], [9, 74, -144, 'oak_leaves'],
    ...[-142, -143, -144, -145].map(z => [10, 70, z, 'grass_block']),
  ].map(([x, y, z, block]) => ({ x, y, z, b: 'minecraft:' + block }));
  const item = { id: 'minecraft:oak_log', count: 1 };
  const entities = [], walks = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities };
    if (name === 'get_inventory') return { slots: walks.length === 2 ? [item] : [] };
    if (name === 'observe') return { ...player, crosshair: { pos: log, block: item.id } };
    if (name === 'look') return;
    if (name === 'break_block') {
      assert.deepEqual(args.pos, log);
      cells.splice(cells.findIndex(c => c.b === item.id && c.y === 72), 1);
      entities.push({ id: 1, pos: [9.12, 72, -144.45], item });
      return { broken: true };
    }
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    const [x, y, z] = args.pos;
    player.position = { x: x + 0.5, y, z: z + 0.5 };
    return { arrived: true };
  };
  const wait = { activity: 'cooking', anchor: [12.5, 72, -142.5], due: 5149, tried: new Set(['look']) };
  assert.equal(await doIdleWork(action, player, wait), undefined, 'require a way back up');
  cells.push({ x: 11, y: 71, z: -142, b: 'minecraft:grass_block' });
  assert.equal((await doIdleWork(action, player, wait))?.broken, true);
  assert.equal(await doIdleWork(action, player, wait), undefined, 'leave a drop outside pickup reach');
  entities[0].pos = [9.5, 72, -144.5];
  assert.equal((await doIdleWork(action, player, wait))?.gathered, 1);
  assert.deepEqual(walks, [[10, 71, -142], [10, 71, -145]]);
});

test('wF5ZOC: collect a log within reach from the edge of the crafting table while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const cells = [
    [-217, 68, 9, 'crafting_table'], [-217, 69, 7, 'furnace'], [-216, 68, 8, 'dirt'],
    [-216, 69, 8, 'acacia_log'], [-216, 70, 8, 'acacia_log'], [-216, 71, 8, 'acacia_leaves'],
  ].map(([x, y, z, block]) => ({ x, y, z, b: 'minecraft:' + block }));
  for (const [x, reachable] of [[-216.07, true], [-216.99, false]]) {
    const player = pose(5703, { timeOfDay: 5703, position: { x, y: 69, z: 9.5 } });
    const cuts = [];
    const action = async (name, args) => {
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_blocks') return { cells };
      if (name === 'get_entities') return { entities: [] };
      if (name === 'observe') return { ...player, crosshair: { pos: [-216, 69, 8] } };
      if (name === 'look') return;
      assert.equal(name, 'break_block');
      cuts.push(args.pos);
      return { broken: true };
    };
    await doIdleWork(action, player, { activity: 'cooking', anchor: [-216.5, 69, 7.5],
      due: 6290, tried: new Set(['look', 'sapling']) });
    assert.deepEqual(cuts, reachable ? [[-216, 69, 8]] : []);
  }
});

test('POP27N: cut the adjacent jungle log from the furnace stance without walking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(8274, { timeOfDay: 8274, position: { x: 342.7, y: 64, z: 390.318 } });
  const cells = [
    [342, 63, 390, 'oak_leaves'], [342, 64, 391, 'furnace'],
    [343, 63, 390, 'jungle_log'], [343, 64, 390, 'jungle_log'], [343, 65, 390, 'jungle_log'],
    [343, 67, 390, 'jungle_log'], [342, 68, 390, 'jungle_leaves'],
  ].map(([x, y, z, block]) => ({ x, y, z, b: 'minecraft:' + block }));
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { ...player, crosshair: { pos: [343, 64, 390] } };
    if (name === 'look') return;
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [343, 64, 390]);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'cooking', anchor: [342.5, 64, 391.5],
    due: 8178 + 600, tried: new Set(['look']) });
  assert.equal(job?.broken, true);
});

test('dS3JZv: a step down during the turn needs a fresh aim at the birch', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(11807, { timeOfDay: 11807, position: { x: 52.5, y: 87, z: 30.5 } });
  const cells = Array.from({ length: 10 }, (_, i) => ({ x: 44 + i, y: 86, z: 30, b: 'minecraft:dirt' }));
  cells.push({ x: 44, y: 87, z: 30, b: 'minecraft:birch_log' },
    { x: 44, y: 88, z: 30, b: 'minecraft:birch_log' }, { x: 44, y: 89, z: 30, b: 'minecraft:birch_leaves' });
  const heights = [88, 87.76637];
  let walked = false, y = 88, hit;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      walked = true;
      return { arrived: true };
    }
    if (name === 'look') hit = y === 87 ? args.at : [44, 88, 30];
    if (name === 'observe' && walked) {
      y = heights.shift() ?? 87;
      return pose(12063, { timeOfDay: 12063, position: { x: 45.36, y, z: 30.5 },
        onGround: Number.isInteger(y), crosshair: { pos: hit } });
    }
    if (name === 'observe') return player;
    if (name === 'break_block') return { broken: y === 87 && String(args.pos) === '44,87,30' };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [52.5, 87, 30.5],
    due: 12542, tried: new Set(['look', 'sapling']), leash: 5 });
  assert.equal(job?.logs, 1);
});

test('4XczcT: walk around the hole under a branch when collecting the cut logs', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(4800, { position: { x: 31.5, y: 66, z: 149.5 } });
  const cells = [];
  for (let x = 30; x <= 34; x++) {
    for (let z = 138; z <= 150; z++) {
      if (x === 32 && z < 140) cells.push({ x, y: 62, z, b: 'minecraft:water' });
      else cells.push({ x, y: 65, z, b: 'minecraft:grass_block' });
    }
  }
  for (let y = 66; y <= 70; y++) cells.push({ x: 32, y, z: 140, b: 'minecraft:oak_log' });
  cells.push({ x: 32, y: 71, z: 140, b: 'minecraft:oak_leaves' },
    { x: 33, y: 69, z: 138, b: 'minecraft:oak_log' });
  const steps = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: cells.filter(c => [c.x, c.y, c.z]
      .every((v, i) => Math.abs(v - args.center[i]) <= args.size[i] / 2)) };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return player;
    if (name === 'look') player.crosshair = { pos: args.at };
    if (name === 'break_block') return { broken: true };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      steps.push(args.pos);
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [31.5, 66, 149.5],
    due: 12542, tried: new Set(['look', 'sapling']), leash: 4 });
  assert.equal(job?.logs, 6);
  const pickup = steps.findIndex(step => String(step) === '33,66,138');
  assert.ok(pickup > 0);
  assert.equal(steps[pickup - 1][0], 33, 'round the corner before going under the far branch');
  assert.deepEqual(steps.at(-1), [31, 66, 149]);
});

for (const foot of [68, 66]) test(`tTHCWc: chop the oak at height ${foot} from the adjacent grass step`, async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(2080, { position: { x: 11.52, y: 65, z: -14.5 } });
  const cells = Array.from({ length: 6 }, (_, i) => ({ x: 8, y: foot + i, z: -45, b: 'minecraft:oak_log' }));
  cells.push({ x: 8, y: foot - 1, z: -45, b: 'minecraft:dirt' },
    { x: 8, y: foot + 6, z: -45, b: 'minecraft:oak_leaves' });
  for (let z = -44; z <= -12; z++) {
    for (let x = 8; x <= 11; x++) cells.push({ x, y: z < -35 ? 66 : z < -25 ? 65 : 64, z, b: 'minecraft:grass_block' });
  }
  const steps = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: cells.filter(c => [c.x, c.y, c.z]
      .every((v, i) => Math.abs(v - args.center[i]) <= args.size[i] / 2)) };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return player;
    if (name === 'go_to') {
      steps.push(args.pos);
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
    if (name === 'look') player.crosshair = { pos: args.at };
    if (name === 'break_block') return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [9.5, 65, -12.5],
    due: 12542, tried: new Set(['look', 'sapling']), leash: 4 });
  assert.equal(job?.job, 'gather-wood');
  assert.ok(steps.some(pos => String(pos) === '8,67,-44'));
  assert.ok(steps.some(pos => String(pos) === `8,${foot},-45`), 'collect at the trunk base');
  assert.deepEqual(steps.at(-1), [11, 65, -15]);
});

test('cmmTbN: make an axe before cutting camp logs when no stone kit is planned', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [233, 65, -114], table: [235, 64, -117] };
  const slots = Object.entries({ jungle_log: 7, stick: 5, wooden_pickaxe: 1, crafting_table: 1, mutton: 5 })
    .map(([item, count]) => ({ id: 'minecraft:' + item, count }));
  const crafts = [];
  const done = new Error('First idle job');
  const action = async name => {
    if (name === 'observe') return pose(9541, { timeOfDay: 9541, food: 18,
      position: { x: 233.47, y: 65, z: -114.77 }, crosshair: { pos: camp.table } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [{ x: 235, y: 64, z: -117, b: 'minecraft:crafting_table' }] };
    if (name === 'look' || name === 'stop') return {};
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    assert.fail(name);
  };
  action.idlePulse = async () => { throw done; };
  await assert.rejects(adoptAtNight(action, camp, async (id, count) => {
    crafts.push(id);
    slots.push({ id, count });
  }, { prepareStoneKit: false }), done);
  assert.deepEqual(crafts, ['minecraft:jungle_planks', 'minecraft:wooden_axe']);
});

test('zAan8G: make an axe when timber arrives after the stone kit', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [100, 65, -132], table: [99, 65, -133] };
  const slots = ['stone_pickaxe', 'furnace', 'crafting_table', 'birch_planks', 'torch', 'cooked_mutton']
    .map(item => ({ id: 'minecraft:' + item, count: 1 }));
  slots.push({ id: 'minecraft:stick', count: 4 });
  const crafts = [];
  const done = new Error('Next camp job');
  const action = async name => {
    if (name === 'observe') return pose(6650, { timeOfDay: 6650, food: 19,
      position: { x: 101.5, y: 66, z: -129.5 }, crosshair: { pos: camp.table } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [{ x: 99, y: 65, z: -133, b: 'minecraft:crafting_table' },
      { x: 101, y: 66, z: -131, b: 'minecraft:torch' }] };
    if (name === 'look' || name === 'stop') return {};
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    assert.fail(name);
  };
  action.idlePulse = async () => {
    if (slots.some(stack => stack.id === 'minecraft:birch_log')) throw done;
    slots.push({ id: 'minecraft:birch_log', count: 5 });
    return { job: 'gather-wood', broken: true, logs: 5 };
  };
  await assert.rejects(adoptAtNight(action, camp, async (id, count) => {
    crafts.push(id);
    slots.push({ id, count });
  }, { prepareStoneKit: false }), done);
  assert.deepEqual(crafts, ['minecraft:birch_planks', 'minecraft:wooden_axe']);
});

test('tJRaKZ: retry the camp sword once grass stops blocking the table', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [-42, 69, -82], table: [-45, 69, -82] };
  const slots = ['stone_pickaxe', 'wooden_sword', 'stick', 'furnace', 'mutton']
    .map(item => ({ id: 'minecraft:' + item, count: 1 }));
  slots.push({ id: 'minecraft:cobblestone', count: 64 });
  const done = new Error('Next camp job');
  const crafts = [];
  let cleared = false;
  const action = async name => {
    if (name === 'observe') return pose(9805, { timeOfDay: 9805, food: 20,
      position: { x: -42.5, y: 68, z: -80.58 }, crosshair: { pos: cleared ? camp.table : [-44, 69, -81] } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [{ x: -45, y: 69, z: -82, b: 'minecraft:crafting_table' }] };
    if (name === 'can_reach') return { ok: cleared };
    if (name === 'look' || name === 'stop') return {};
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    assert.fail(name);
  };
  action.idlePulse = async () => {
    if (cleared) throw done;
    cleared = true;
    return { job: 'clear-grass', block: 'minecraft:short_grass', broken: true };
  };
  await assert.rejects(adoptAtNight(action, camp, async id => crafts.push(id), { prepareStoneKit: false }), done);
  assert.deepEqual(crafts, ['minecraft:stone_sword']);
});

test('dXrucx: upgrade the wooden axe once with spare stone before waiting for bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [-14, 66, 6], table: [-11, 66, 5] };
  const slots = ['stone_pickaxe', 'stone_sword', 'furnace', 'cooked_mutton']
    .map(item => ({ id: 'minecraft:' + item, count: 1 }));
  slots.push({ id: 'minecraft:wooden_axe', count: 1, damage: 1, maxDamage: 59 },
    { id: 'minecraft:stick', count: 5 }, { id: 'minecraft:cobblestone', count: 64 });
  const crafts = [];
  const done = new Error('Next camp job');
  const action = async name => {
    if (name === 'observe') return pose(9538, { timeOfDay: 9538, food: 19,
      position: { x: -11.5, y: 66, z: 4.5 }, crosshair: { pos: camp.table } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [{ x: -11, y: 66, z: 5, b: 'minecraft:crafting_table' }] };
    if (name === 'look' || name === 'stop') return {};
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    assert.fail(name);
  };
  let cleared = false;
  action.idlePulse = async () => {
    if (cleared) throw done;
    cleared = true;
    return { job: 'clear-grass', broken: true };
  };
  await assert.rejects(adoptAtNight(action, camp, async (id, count) => {
    crafts.push(id);
    slots.push({ id, count, damage: 0, maxDamage: 131 });
  }, { prepareStoneKit: false }), done);
  assert.deepEqual(crafts, ['minecraft:stone_axe']);
});

async function beforeBedQuarry(torchCount) {
  const { createIdleController } = await import('./expedition-idle-controller.mjs');
  const player = pose(8908, { timeOfDay: 8908, position: { x: -125.75, y: 79, z: 12.70 } });
  const cells = [
    { x: -126, y: 78, z: 12, b: 'minecraft:stone' },
    { x: -126, y: 79, z: 13, b: 'minecraft:stone' },
  ];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131 };
  const events = [];
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: torchCount ? [pick, { id: 'minecraft:torch', count: torchCount, slot: 6 }] : [pick],
      mainHand: pick, selectedSlot: 8 };
    if (name === 'select_slot') return { mainHand: pick };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:stone' } };
    if (name === 'look') return void (aimed = args.at);
    assert.equal(name, 'break_block');
    events.push(args.pos);
    return { broken: true };
  };
  action.lightAtWaypoint = async () => { events.push('light'); return torchCount ? undefined : 'unlit'; };
  const idle = createIdleController(action);
  idle.observe('observe', { ...player, gameTime: 8828 });
  idle.observe('observe', player);
  await idle.pulse('before-bed', player, { due: 12542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']) });
  return events;
}

test('TThgP7: before-bed mining checks passage light before swinging', async () => {
  assert.deepEqual((await beforeBedQuarry(3)).slice(0, 2), ['light', [-126, 79, 13]]);
});

test('j8Ljz4: stop stockpiling stone at an unlit face without torch supplies', async () => {
  assert.deepEqual(await beforeBedQuarry(0), ['light']);
});

test('xlwq5D: finish a birch stump under its separated crown while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5321, { position: { x: -95.591, y: 82, z: -4.455 } });
  const stump = [-97, 82, -4];
  const cells = [
    [-96, 81, -5, 'grass_block'], [-96, 81, -4, 'grass_block'], [-97, 81, -4, 'dirt'],
    [-97, 82, -6, 'furnace'], [...stump, 'birch_log'], [-96, 89, -4, 'birch_leaves'],
    ...[86, 87, 88, 89].map(y => [-97, y, -4, 'birch_log']),
  ].map(([x, y, z, block]) => ({ x, y, z, b: 'minecraft:' + block }));
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'look') { aimed = args.at; return; }
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, stump);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'cooking', anchor: [-96.5, 82, -5.5],
    due: 5841, tried: new Set(['look']) });
  assert.equal(job?.broken, true);
});

test('n3NFb7: clearing a leaf turns the camera away from the spruce log while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5365, { position: { x: -54.478, y: 68, z: 13.522 } });
  const log = [-54, 71, 13], leaf = [-55, 70, 13];
  const cells = [[...log, 'spruce_log'], [...leaf, 'spruce_leaves'], [-55, 72, 13, 'spruce_leaves'],
    [-55, 67, 13, 'grass_block'], [-54, 67, 13, 'grass_block']]
    .map(([x, y, z, block]) => ({ x, y, z, b: 'minecraft:' + block }));
  const cuts = [];
  let crosshair;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return { ...player, crosshair };
    if (name === 'look') {
      assert.deepEqual(args.at, log);
      crosshair = cuts.length ? { pos: log, block: 'minecraft:spruce_log' }
        : { pos: leaf, block: 'minecraft:spruce_leaves' };
      return;
    }
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    crosshair = { pos: [-55, 71, 13], block: 'minecraft:spruce_leaves' };
    return { broken: true };
  };
  await doIdleWork(action, player, { activity: 'cooking', anchor: [-54.5, 68, 14.5],
    due: 5876, tried: new Set(['look']) });
  assert.deepEqual(cuts, [leaf, log]);
});

test('6vduwB: set down the carried table to replace a broken axe before more camp work', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [11, 69, -43] };
  const table = 'minecraft:crafting_table';
  const slots = ['crafting_table', 'stone_pickaxe', 'furnace', 'torch', 'cooked_mutton']
    .map((item, slot) => ({ id: 'minecraft:' + item, count: 1, slot }));
  slots.push({ id: 'minecraft:stick', count: 4 }, { id: 'minecraft:dark_oak_log', count: 64 },
    { id: 'minecraft:dark_oak_log', count: 4 }, { id: 'minecraft:oak_log', count: 4 });
  const cells = [{ x: 10, y: 68, z: -46, b: 'minecraft:grass_block' },
    { x: 11, y: 69, z: -43, b: 'minecraft:white_bed' }];
  const done = new Error('Next camp job');
  const crafts = [];
  const action = async (name, args) => {
    if (name === 'observe') return pose(9441, { timeOfDay: 9441, food: 20,
      position: { x: 11.45, y: 69, z: -44.32 } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'select_slot') return { mainHand: slots[args.slot] };
    if (name === 'place_block') {
      assert.deepEqual(args.pos, [10, 69, -46]);
      slots[0].count--;
      cells.push({ x: 10, y: 69, z: -46, b: table });
      return { placed: true, blockAtPos: table };
    }
    if (name === 'interact_block') {
      assert.deepEqual(args.pos, [10, 69, -46]);
      return { screenOpened: 'CraftingScreen' };
    }
    if (name === 'look' || name === 'stop') return {};
    assert.fail(name);
  };
  action.idlePulse = async () => { throw done; };
  await assert.rejects(adoptAtNight(action, camp, async (id, count) => {
    crafts.push(id);
    slots.push({ id, count });
  }, { prepareStoneKit: false }), done);
  assert.deepEqual(crafts, ['minecraft:dark_oak_planks', 'minecraft:wooden_axe', table]);
});

test('cBVwQt: walk across the field camp to upgrade a wooden sword before sleep', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [-41, 68, -46], table: [-44, 69, -43] };
  const slots = ['stone_pickaxe', 'wooden_sword', 'stick', 'furnace', 'cooked_mutton']
    .map(item => ({ id: 'minecraft:' + item, count: 1 }));
  slots.push({ id: 'minecraft:cobblestone', count: 64 });
  const done = new Error('Next camp job');
  const crafts = [];
  let position = { x: -38.5, y: 68, z: -46.402 };
  const action = async (name, args) => {
    if (name === 'observe') return pose(7658, { timeOfDay: 7658, food: 20, position,
      crosshair: { pos: position.x < -41 ? camp.table : null } });
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') {
      const cells = [];
      for (let x = -44; x <= -39; x++) for (let z = -47; z <= -43; z++)
        cells.push({ x, y: 67, z, b: 'minecraft:grass_block' });
      if (args.size[0] >= 11) cells.push({ x: -44, y: 69, z: -43, b: 'minecraft:crafting_table' });
      return { cells };
    }
    if (name === 'go_to') {
      position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
      return { arrived: true };
    }
    if (name === 'look' || name === 'stop') return {};
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    assert.fail(name);
  };
  action.idlePulse = async () => { throw done; };
  await assert.rejects(adoptAtNight(action, camp, async id => crafts.push(id), { prepareStoneKit: false }), done);
  assert.deepEqual(crafts, ['minecraft:stone_sword']);
});

test('HPhaAS: collect a suspended log from beside its clear landing while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5434, { position: { x: 173.7, y: 66, z: -186.828 } });
  const cells = [
    ...[173, 174].flatMap(x => [-187, -186].map(z => ({ x, y: 65, z, b: 'minecraft:dirt' }))),
    ...[67, 69, 70, 71, 72].map(y => ({ x: 174, y, z: -186,
      b: y === 72 ? 'minecraft:birch_leaves' : 'minecraft:birch_log' })),
  ];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return { ...player, crosshair: { pos: [174, 67, -186] } };
    if (name === 'look') return;
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [174, 67, -186]);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'cooking', anchor: [172.5, 66, -185.5],
    due: 5797, tried: new Set(['look']) });
  assert.equal(job?.broken, true);
});

for (const [trial, time, logs] of [['5tjz8X', 11_613, 57], ['4ywcBS', 11_419, 14]]) {
  test(`${trial}: clear the bedside when a surplus timber trip cannot finish before dusk`, async () => {
    const { doIdleWork } = await import('./expedition-idle-work.mjs');
    const player = pose(time, { timeOfDay: time, position: { x: 34.5, y: 66, z: -17.5 } });
    const cells = [{ x: 34, y: 66, z: -17, b: 'minecraft:short_grass' },
      { x: 46, y: 71, z: -13, b: 'minecraft:birch_leaves' }];
    for (let x = 33; x <= 46; x++) {
      for (let z = -20; z <= -13; z++) cells.push({ x, y: 65, z, b: 'minecraft:grass_block' });
    }
    for (let y = 66; y <= 71; y++) cells.push({ x: 46, y, z: -14, b: 'minecraft:birch_log' });
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells };
      if (name === 'get_entities') return { entities: [] };
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:birch_log', count: logs }] };
      if (name === 'look') return;
      if (name === 'observe') return { ...player, crosshair: { pos: [34, 66, -17], block: 'minecraft:short_grass' } };
      if (name === 'break_block') return { broken: true };
      assert.fail(name + JSON.stringify(args));
    };
    const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [33.5, 66, -19.5],
      due: 12_542, tried: new Set(['look', 'sapling']), leash: 5 });
    assert.equal(job?.job, 'clear-grass');
  });
}

test('a9mW3M: use replenished sticks for an axe after making a sword before bed', async () => {
  const crafts = await campSwordCrafts(8846, 50, 2);
  assert.deepEqual(crafts, ['stone_sword', 'oak_planks', 'stick', 'stone_axe']);
});

test('NHLjlA: use spare sticks for an axe before closing the sword workbench', async () => {
  const crafts = await campSwordCrafts(8058, 49, 5);
  assert.deepEqual(crafts, ['stone_sword', 'stone_axe']);
});

test('EBN3bn: put the camp sword in the wooden sword’s hotbar slot', async () => {
  const swaps = [];
  await campSwordCrafts(9795, 13, 6, swaps);
  assert.deepEqual(swaps, [{ slot: 34, action: 'swap', hotbar: 5 }]);
});

async function campSwordCrafts(timeOfDay, cobblestone, stick, swaps = []) {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [50, 64, 30], door: [48, 64, 31], table: [49, 64, 30] };
  const stock = { cobblestone, oak_log: 16, oak_planks: 1, crafting_table: 1,
    wooden_sword: 1, wooden_pickaxe: 1, stick, stone_pickaxe: 1, furnace: 1 };
  const crafts = [];
  const action = async (name, args) => {
    if (name === 'get_container') return { slots: [{ section: 'player', invSlot: 33, slot: 34 }] };
    if (name === 'click_slot') return swaps.push(args);
    if (name === 'observe') return pose(timeOfDay, { timeOfDay, food: 17,
      position: { x: 50.42, y: 64, z: 31.48 }, crosshair: { pos: camp.table } });
    if (name === 'get_inventory') return { slots: Object.entries(stock).map(([item, count]) => ({
      id: 'minecraft:' + item, count, ...(item === 'wooden_sword' && { slot: 5 }),
      ...(item === 'stone_sword' && { slot: 33, damage: 0, maxDamage: 131 }),
    })) };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [{ x: 49, y: 64, z: 30, b: 'minecraft:crafting_table' }] };
    if (name === 'look' || name === 'stop') return {};
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    assert.fail(name);
  };
  const done = new Error('Waiting for bedtime');
  action.idlePulse = async () => { throw done; };
  await assert.rejects(adoptAtNight(action, camp, async (id, count) => {
    const item = id.slice(10);
    crafts.push(item);
    if (item === 'stone_sword') {
      stock.cobblestone -= 2;
      stock.stick--;
    }
    stock[item] = (stock[item] ?? 0) + count;
  }, { prepareStoneKit: false }), done);
  return crafts;
}

test('JV31RP: cut and collect birch beside a one-block rise while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(6336, { position: { x: 191.292, y: 65, z: -31.559 } });
  const cells = [
    ...[191, 192, 193].flatMap(x => [-32, -31, -30].map(z => ({ x, y: 64, z, b: 'minecraft:dirt' }))),
    ...[-32, -31, -30].map(z => ({ x: 193, y: 65, z, b: 'minecraft:dirt' })),
    ...[67, 68, 69, 70].map(y => ({ x: 193, y, z: -30, b: 'minecraft:birch_log' })),
    { x: 192, y: 70, z: -30, b: 'minecraft:birch_leaves' },
  ];
  const item = { id: 'minecraft:birch_log', count: 1 };
  const entities = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return { ...player, crosshair: { pos: [193, 67, -30] } };
    if (name === 'look') return;
    if (name === 'break_block') {
      assert.deepEqual(args.pos, [193, 67, -30]);
      return { broken: true };
    }
    assert.equal(name, 'go_to');
    assert.equal(args.pos[1], 65);
    player.position = { x: args.pos[0] + 0.5, y: 65, z: args.pos[2] + 0.5 };
    return { arrived: true };
  };
  const wait = { activity: 'cooking', anchor: [190.5, 65, -30.5], due: 6850, tried: new Set(['look']) };
  assert.equal((await doIdleWork(action, player, wait))?.broken, true);
  entities.push({ id: 1, pos: [193.5, 66, -29.5], item });
  assert.equal((await doIdleWork(action, player, wait))?.arrived, true);
  assert.deepEqual(player.position, { x: 192.5, y: 65, z: -29.5 });
});

test('i2Kzwj: take needed stone on the same visit when the coal is obscured', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const anchor = [32.5, 111, 50.5];
  let player = pose(6987, { timeOfDay: 6987, position: { x: 32.5, y: 111, z: 50.5 } });
  const cells = Array.from({ length: 10 }, (_, i) => ({ x: 32, y: 110, z: 50 + i, b: 'minecraft:dirt' }));
  cells.push({ x: 31, y: 110, z: 59, b: 'minecraft:coal_ore' },
    { x: 32, y: 111, z: 60, b: 'minecraft:stone' });
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [pick], mainHand: pick, selectedSlot: 0 };
    if (name === 'select_slot') return { mainHand: pick };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: [32, 111, 60], block: 'minecraft:stone' } };
    if (name === 'look') return;
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      if (player.position.z > 59) {
        assert.deepEqual(args.pos, [32, 111, 50]);
        return { arrived: true };
      }
      assert.deepEqual(args.pos, [32, 111, 59]);
      player = { ...player, position: { x: 32.27, y: 111, z: 59.41 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, [32, 111, 60]);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor,
    due: 12542, tried: new Set(['look', 'sapling', 'no-tree']), leash: 5 });
  assert.deepEqual(job, { job: 'mine-stone', mined: 1 });
});

test('0X2GMv: survey from just outside the furnace work radius without walking away', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(3745, { position: { x: -25.7066, y: 85, z: 12.6939 }, yaw: -134.84, pitch: 19.81,
    crosshair: { type: 'block', pos: [-24, 85, 10], block: 'minecraft:furnace' } });
  const calls = [];
  const action = async name => {
    calls.push(name);
    return pose(3746, { crosshair: { type: 'miss' } });
  };
  const options = { activity: 'cooking', anchor: [-23.5, 85, 10.5], due: 4265, tried: new Set() };
  assert.deepEqual(await doIdleWork(action, player, options), { job: 'survey' });
  assert.equal(await doIdleWork(action, player, options), undefined);
  assert.deepEqual(calls, ['look', 'observe']);
});

test('YYeOFH: step beside a stump hidden by the crafting table while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(6537, { position: { x: -408.083, y: 64, z: -366.7 } });
  const stump = [-410, 64, -368], table = [-409, 64, -368];
  const cells = [
    [-409, 63, -367, 'grass_block'], [-410, 63, -367, 'grass_block'], [-410, 63, -368, 'dirt'],
    [...table, 'crafting_table'], [...stump, 'birch_log'], [-410, 66, -368, 'birch_log'],
    [-410, 66, -367, 'birch_leaves'],
  ].map(([x, y, z, block]) => ({ x, y, z, b: 'minecraft:' + block }));
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'look') { assert.deepEqual(args.at, stump); aimed = player.position.x < -409 ? stump : table; return; }
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed } };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [-410, 64, -367]);
      player.position = { x: -409.5, y: 64, z: -366.5 };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, stump);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'cooking', anchor: [-408.5, 64, -365.5],
    due: 7051, tried: new Set(['look']) });
  assert.equal(job?.broken, true);
});

test('5bbjUq: bring timber back for an axe before hand-cutting the rest of the dark oak', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(5189, { timeOfDay: 5189, position: { x: 79.5, y: 64, z: 52.5 } });
  const cells = [];
  for (let x = 78; x <= 91; x++) for (let z = 51; z <= 58; z++) {
    cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
  }
  for (let x = 89; x <= 90; x++) for (let z = 56; z <= 57; z++) {
    for (let y = 64; y <= 71; y++) cells.push({ x, y, z, b: 'minecraft:dark_oak_log' });
    cells.push({ x, y: 72, z, b: 'minecraft:dark_oak_leaves' });
  }
  const slots = [{ id: 'minecraft:stick', count: 3 }, { id: 'minecraft:dark_oak_planks', count: 2 }];
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots };
    if (name === 'observe') return { ...player, crosshair: { pos: aimed } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'go_to') return { arrived: true };
    assert.equal(name, 'break_block');
    return { broken: true, ticks: 67 };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [79.5, 64, 52.5],
    due: 12542, tried: new Set(['look', 'sapling']), leash: 5 });
  assert.equal(job.logs, 3);
});

test('ixoIyB: clear only the leaves blocking the view while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const block = 'minecraft:oak_leaves';
  const pos = [10, 79, 112];
  const player = pose(5842, { position: { x: 9.345, y: 78, z: 112.62 },
    crosshair: { type: 'block', block, pos } });
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: [8, 10].map(x => ({ x, y: 79, z: 112, b: block })) };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'look') return;
    if (name === 'observe') return player;
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, pos);
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'cooking', anchor: [9.5, 77, 111.5],
    due: 6265, tried: new Set(['look']) });
  assert.equal(job?.broken, true);
});

test('8pTlch: reach a workbench beyond camp from dry ground inside camp', async () => {
  const { openNearbyExpeditionTable } = await import('./expedition-home.mjs');
  const fieldCamp = { bed: [-148, 94, 139], table: [-149, 94, 144] };
  let position = { x: -145.51, y: 95, z: 138.50 };
  const action = async (name, args) => {
    if (name === 'observe') return pose(8904, { timeOfDay: 8904, position,
      crosshair: { pos: position.z >= 142 ? fieldCamp.table : null } });
    if (name === 'get_blocks') {
      // Grass heights from the 05:54:47 survey, starting at (-149, 138).
      const cells = [
        [92, 93, 93, 94], [92, 93, 93, 94], [92, 93, 93, 94],
        [92, 93, 94, 94], [93, 93, 94, 95], [93, 94, 94, 95],
      ].flatMap((row, dz) => row.map((y, dx) => ({ x: -149 + dx, y, z: 138 + dz, b: 'minecraft:grass_block' })));
      return { cells };
    }
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      assert.ok(Math.hypot(x + 148, y - 94, z - 139) <= 5);
      position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
    if (name === 'look' || name === 'stop') return {};
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    assert.fail(name);
  };
  assert.deepEqual(await openNearbyExpeditionTable(action, { fieldCamp }), fieldCamp.table);
});

test('EDgLeg: skip the quarry when the only stone supports the walk home', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(11715, { timeOfDay: 11715, position: { x: -305.5, y: 73, z: 90.5 } });
  const cells = [{ x: -308, y: 63, z: 76, b: 'minecraft:stone' },
    { x: -307, y: 64, z: 76, b: 'minecraft:stone' },
    { x: -306, y: 72, z: 90, b: 'minecraft:grass_block' }];
  for (let z = 77; z <= 90; z++) cells.push({ x: -307, y: Math.min(72, z - 12), z, b: 'minecraft:grass_block' });
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 }] };
    if (name === 'go_to') assert.fail(`walked toward protected stone via ${args.pos}`);
  };
  await doIdleWork(action, player, { activity: 'before-bed', anchor: [-304.5, 73, 88.5],
    due: 12542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']) });
});

test('kwKXAd: take the short walk to the near face of the dark oak', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(7345, { position: { x: 84.54, y: 102, z: -141.5 } });
  const cells = [];
  for (let x = 84; x <= 93; x++) for (let z = -145; z <= -141; z++) {
    if (x === 89 && z > -144) continue;
    cells.push({ x, y: z <= -144 || x < 87 ? 101 : 100, z, b: 'minecraft:grass_block' });
  }
  for (const x of [90, 91]) for (const z of [-143, -142]) {
    for (let y = 101; y <= 106; y++) cells.push({ x, y, z, b: 'minecraft:dark_oak_log' });
    cells.push({ x, y: 107, z, b: 'minecraft:dark_oak_leaves' });
  }
  let stance, firstAim;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') { stance = args.pos; return { arrived: true }; }
    if (name === 'observe') return player;
    if (name === 'look' && args.at) firstAim ??= stance;
  };
  await doIdleWork(action, player, { activity: 'before-bed', anchor: [83.5, 102, -140.5],
    due: 12542, tried: new Set(['look', 'sapling', 'coal']) });
  assert.deepEqual(firstAim, [90, 102, -144]);
});

test('e7fCPg: cut the exposed birch above the base while cooking', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(4145, { timeOfDay: 4145, position: { x: -65.3, y: 64, z: -23.23628 } });
  const cells = [
    [-66, 63, 'grass_block'], [-65, 63, 'dirt'], [-65, 64, 'birch_log'],
    [-65, 65, 'birch_log'], [-65, 67, 'birch_log'], [-66, 67, 'birch_leaves'],
  ].map(([x, y, block]) => ({ x, y, z: -24, b: 'minecraft:' + block }));
  for (const x of [-65, -66]) cells.push({ x, y: 63, z: -23, b: 'minecraft:grass_block' });
  const crosshair = { type: 'block', pos: [-65, 65, -24], block: 'minecraft:birch_log' };
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { ...player, crosshair };
    if (name === 'look') return assert.deepEqual(args.at, [-65, 64, -24]);
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, crosshair.pos);
    return { broken: true };
  };
  const tried = new Set(['look']);
  const job = await doIdleWork(action, player, { activity: 'cooking', anchor: [-66.5, 64, -23.5],
    due: 4046 + 600, tried });
  assert.equal(job?.broken, true);
  assert.equal(tried.has('-65,64,-24'), false);
});

test('M3AqLl: short of wood, fell a birch a few steps away while dinner cooks', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  // 25 s beside the furnace with two planks and three mutton cooking; the birch was five blocks west.
  const cells = [{ x: 107, y: 71, z: 610, b: 'minecraft:furnace' }];
  for (let x = 101; x <= 110; x++) {
    for (let z = 609; z <= 614; z++) cells.push({ x, y: 70, z, b: 'minecraft:grass_block' });
  }
  for (const y of [71, 72, 73]) cells.push({ x: 102, y, z: 612, b: 'minecraft:birch_log' });
  cells.push({ x: 102, y: 74, z: 612, b: 'minecraft:birch_leaves' });
  const run = async due => {
    let position = { x: 108.08, y: 71, z: 611.63 };
    let aimed;
    const broken = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return pose(3618, { timeOfDay: 3618, food: 20, position,
          crosshair: aimed && { type: 'block', pos: aimed, block: 'minecraft:birch_log' } });
        case 'get_blocks': return { cells: cells.filter(c => !broken.includes(String([c.x, c.y, c.z]))) };
        case 'get_inventory': return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:birch_planks', count: 2 }] };
        case 'get_entities': return { entities: [] };
        case 'look': aimed = args.at; return;
        case 'go_to':
          position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
          return { arrived: true, position: [position.x, position.y, position.z] };
        case 'break_block': broken.push(String(args.pos)); return { broken: true };
        default: return {};
      }
    };
    const job = await doIdleWork(action, await action('observe'), { activity: 'cooking',
      anchor: [107.5, 71, 610.5], due, tried: new Set(['look', 'sapling', 'cooking-craft']) });
    return { job, position };
  };
  const { job, position } = await run(4040);
  assert.equal(job?.job, 'gather-wood');
  assert.equal(job.logs, 3);
  assert.ok(Math.hypot(position.x - 107.5, position.z - 610.5) <= 4, 'back beside the furnace');
  assert.notEqual((await run(3700)).job?.job, 'gather-wood', 'no trip when dinner is nearly ready');
});

test('vTnOhG: with dinner nearly ready, plan no trip and stay at the furnace', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const cells = [{ x: -196, y: 66, z: -697, b: 'minecraft:furnace' }];
  for (let x = -200; x <= -190; x++) {
    for (let z = -700; z <= -693; z++) cells.push({ x, y: 65, z, b: 'minecraft:grass_block' });
  }
  const surveys = [];
  const action = async (name, args) => {
    if (name === 'observe') return pose(7343, { timeOfDay: 7343, food: 17, position: { x: -194.3, y: 66, z: -696.6 } });
    if (name === 'get_blocks') { surveys.push(args.size[0]); return { cells }; }
    if (name === 'get_inventory') return { slots: [{ slot: 0, id: 'minecraft:stone_pickaxe', count: 1 }] };
    if (name === 'get_entities') return { entities: [] };
    return {};
  };
  const job = await doIdleWork(action, await action('observe'), { activity: 'cooking', anchor: [-195.5, 66, -696.5],
    due: 7389, tried: new Set() });
  assert.deepEqual(job, { job: 'survey' });
  assert.deepEqual(surveys, [9]);
});

test('Cg8rhX: short of stone, mine the exposed stone nearby while dinner cooks', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  // 25 s beside the furnace from tick 7049, no cobblestone, stone showing a few blocks away.
  const cells = [{ x: 103, y: 64, z: 34, b: 'minecraft:furnace' }, { x: 98, y: 64, z: 35, b: 'minecraft:stone' }];
  for (let x = 96; x <= 107; x++) {
    for (let z = 32; z <= 38; z++) cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
  }
  const run = async due => {
    let position = { x: 103.5, y: 64, z: 35.5 };
    let aimed, cobblestone = 0;
    const has = pos => cells.find(cell => String([cell.x, cell.y, cell.z]) === String(pos));
    const gone = new Set();
    const action = async (name, args) => {
      if (name === 'observe') {
        const hit = aimed && !gone.has(String(aimed)) && has(aimed);
        return pose(7049, { timeOfDay: 7049, food: 19, position,
          crosshair: hit ? { type: 'block', pos: aimed, block: hit.b } : { type: 'miss' } });
      }
      if (name === 'get_blocks') return { cells: cells.filter(c => !gone.has(String([c.x, c.y, c.z]))) };
      if (name === 'get_inventory') {
        const slots = [{ id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131 },
          { id: 'minecraft:cobblestone', slot: 1, count: cobblestone }];
        return { slots, mainHand: slots[0], selectedSlot: 8 };
      }
      if (name === 'get_entities') return { entities: [] };
      if (name === 'select_slot') return { mainHand: { id: 'minecraft:stone_pickaxe' } };
      if (name === 'look') return void (aimed = args.at);
      if (name === 'go_to') {
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: [position.x, position.y, position.z] };
      }
      if (name === 'break_block') {
        gone.add(String(args.pos));
        cobblestone++;
        return { broken: true };
      }
      return {};
    };
    const job = await doIdleWork(action, await action('observe'), { activity: 'cooking',
      anchor: [103.5, 64, 34.5], due, tried: new Set(['look', 'sapling', 'cooking-craft']) });
    return { job, position };
  };
  const { job, position } = await run(7522);
  assert.deepEqual(job, { job: 'mine-stone', mined: 1 });
  assert.ok(Math.hypot(position.x - 103.5, position.z - 34.5) <= 4, 'back beside the furnace');
  assert.notEqual((await run(7200)).job?.job, 'mine-stone', 'no trip when dinner is nearly ready');
});

test('J2Zdqf: cut the two dirt blocks off the stone walked to instead of standing by the bed', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const player = pose(4548, { timeOfDay: 4548, position: { x: 88.5, y: 65, z: 41.47 } });
  const cells = [{ x: 88, y: 64, z: 41, b: 'minecraft:grass_block' }, { x: 88, y: 64, z: 40, b: 'minecraft:stone' },
    { x: 88, y: 65, z: 40, b: 'minecraft:dirt' }, { x: 88, y: 66, z: 40, b: 'minecraft:dirt' }];
  const broken = [];
  let cobblestone = 0;
  let aimed;
  const has = pos => cells.find(cell => String([cell.x, cell.y, cell.z]) === String(pos));
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: [...cells] };
    if (name === 'get_inventory') {
      const slots = [{ id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131 },
        { id: 'minecraft:cobblestone', slot: 1, count: cobblestone }];
      return { slots, mainHand: slots[0], selectedSlot: 8 };
    }
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:stone_pickaxe' } };
    if (name === 'observe') {
      // From the stance, the dirt above the stone is what the crosshair hits until it is cut.
      const hit = aimed && (String(aimed) === '88,64,40' && has([88, 65, 40]) ? has([88, 65, 40]) : has(aimed));
      return { ...player, crosshair: hit ? { type: 'block', pos: [hit.x, hit.y, hit.z], block: hit.b } : { type: 'miss' } };
    }
    if (name === 'look') return void (aimed = args.at);
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') return { arrived: true };
    assert.equal(name, 'break_block');
    const [cell] = cells.splice(cells.indexOf(has(args.pos)), 1);
    broken.push(`${cell.b} ${args.pos}`);
    if (cell.b === 'minecraft:stone') cobblestone++;
    return { broken: true };
  };

  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [86.5, 67, 36.5],
    due: 12_542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']), leash: 8 });
  assert.deepEqual(broken, ['minecraft:dirt 88,66,40', 'minecraft:dirt 88,65,40', 'minecraft:stone 88,64,40']);
  assert.deepEqual(job, { job: 'mine-stone', mined: 1 });
});

test('QDrk3e: logs and a furnace do not light the quarry face', async () => {
  const { hasShelterLightingSupplies, stillUnlit } = await import('./expedition-home.mjs');
  const stock = { slots: [{ id: 'minecraft:oak_log', count: 18 }, { id: 'minecraft:furnace', count: 1 },
    { id: 'minecraft:stick', count: 6 }] };
  const face = { block_light: 0, sky_light: 7 };
  assert.equal(hasShelterLightingSupplies(stock), true);
  assert.equal(stillUnlit(face, stock), 'unlit');
  assert.equal(stillUnlit({ block_light: 0, sky_light: 15 }, stock), undefined);
  assert.equal(stillUnlit(face, { slots: [{ id: 'minecraft:torch', count: 1 }] }), undefined);
});

test('GWIIyx: walk out of a bending quarry tunnel along what was dug, not straight through the rock', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  let player = pose(8379, { timeOfDay: 8379, position: { x: 0.5, y: 64, z: 0.5 } });
  // Mining left the player round a bend from where they started cutting, as at [-9,63,2] to [-15,64,0].
  const camp = (x, z) => x >= 0 && x <= 3 && Math.abs(z) <= 1;
  const tunnel = (x, z) => (x === 3 && z >= 0 && z <= 4) || (z === 4 && x >= 3 && x <= 7);
  let dug = false;
  const open = (x, z) => camp(x, z) || (dug && tunnel(x, z));
  const world = () => {
    const cells = [{ x: 4, y: 64, z: 0, b: 'minecraft:stone' }];
    for (let x = -1; x <= 9; x++) {
      for (let z = -2; z <= 6; z++) {
        cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
        for (const y of [64, 65]) {
          if (!open(x, z) && !(x === 4 && z === 0 && y === 64)) cells.push({ x, y, z, b: 'minecraft:dirt' });
        }
      }
    }
    return dug ? cells.filter(cell => cell.b !== 'minecraft:stone') : cells;
  };
  // The straight-line mover stops at the first solid block between here and the target.
  const clear = ([x, , z]) => Array.from({ length: 41 }, (_, i) => i / 40).every(t =>
    open(Math.floor(player.position.x + (x + 0.5 - player.position.x) * t),
      Math.floor(player.position.z + (z + 0.5 - player.position.z) * t)));
  let aimed;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: world() };
    if (name === 'get_inventory') {
      const slots = [{ id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 },
        { id: 'minecraft:cobblestone', slot: 1, count: dug ? 64 : 63 }];
      return { slots, mainHand: slots[0], selectedSlot: 0 };
    }
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:stone_pickaxe' } };
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: aimed, block: 'minecraft:stone' } };
    if (name === 'look') return void (aimed = args.at);
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      if (!clear(args.pos)) return { arrived: false, reason: 'blocked by minecraft:stone' };
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    }
    assert.equal(name, 'break_block');
    dug = true;
    player = { ...player, position: { x: 7.5, y: 64, z: 4.5 } };
    return { broken: true };
  };
  const job = await doIdleWork(action, player, { activity: 'before-bed', anchor: [0.5, 64, 0.5],
    due: 12_542, tried: new Set(['look', 'sapling', 'no-tree', 'coal']), leash: 3 });
  assert.equal(job?.mined, 1);
  assert.deepEqual([player.position.x, player.position.z], [0.5, 0.5], 'back where the player was waiting');
});
