const assert = require('node:assert/strict');
const test = require('node:test');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const vm = require('node:vm');

test('shared evidence credits a meal and original companion for the client that took the actions', async () => {
  const { bedrockExpeditionObservation } = await import('./expedition-bedrock-observation.mjs');
  const { verifyExpeditionTask } = await import('./expedition-task-evidence.mjs');
  const frame = {
    playerId: 'switch', tick: 22, dimension: 'minecraft:overworld', position: { x: 0, y: 72, z: 0 },
    health: 17, food: 8, stacks: [[1, 'minecraft:chicken', 2], [2, 'minecraft:iron_pickaxe', 1]],
    dogs: [{ id: 'original', ownerId: 'switch', health: 10, pos: { x: 3, y: 72, z: 0 } }],
    nearby: [
      { type: 'minecraft:skeleton', hostile: true, screened: false, pos: { x: 5, y: 72, z: 0 } },
      { type: 'minecraft:creeper', hostile: true, screened: true, pos: { x: 4, y: 72, z: 0 } },
    ],
  };
  assert.equal(bedrockExpeditionObservation(frame, 'guest', 20, 'original'), null);
  assert.equal(bedrockExpeditionObservation(frame, 'switch', 22, 'original'), null);
  const before = bedrockExpeditionObservation({ ...frame, tick: 20, stacks: [] }, 'switch', 19, 'original');
  const after = bedrockExpeditionObservation(frame, 'switch', 20, 'original');
  assert.equal(after.health, 17);
  assert.equal(after.foodUnits, 2);
  assert.deepEqual(after.threats, [{ type: 'minecraft:skeleton', distance: 5 }]);
  assert.equal(verifyExpeditionTask('gather-food', before, after).completed, true);
  assert.equal(verifyExpeditionTask('reunite-mushroom', { companionId: 'original' }, after).completed, true);
  assert.equal(bedrockExpeditionObservation({ ...frame, playerId: 'guest' }, 'guest', 21, 'original').companion, undefined);
});

test('the shared read-only observer emits separate client records in the Survival and retail host fixtures', async t => {
  const { bedrockFoodEvidence } = await import('./expedition-bedrock-observation.mjs');
  const folder = await mkdtemp(join(tmpdir(), 'mushroom-bedrock-evidence-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const probe = await readFile(resolve(__dirname, '../../../scripts/fixtures/survival-observer.js'), 'utf8');
  let poll;
  const log = [];
  const system = { currentTick: 20, runInterval: fn => { poll = fn; } };
  const dimension = {
    id: 'minecraft:overworld', getBlock: () => ({ typeId: 'minecraft:air' }), getEntities: () => [],
  };
  const player = (id, food) => ({
    id, name: id, dimension, isOnGround: true, selectedSlotIndex: 0, location: { x: 1, y: 71, z: 1 }, food,
    getRotation: () => ({ x: 0, y: 0 }), getBlockFromViewDirection: () => undefined,
    getEntitiesFromViewDirection: () => [], getGameMode: () => 'survival',
    getHeadLocation: () => ({ x: 1, y: 72, z: 1 }),
    getComponent(kind) {
      if (kind === 'minecraft:health') return { currentValue: 16 };
      if (kind === 'minecraft:player.hunger') return { currentValue: this.food };
      if (kind === 'minecraft:inventory') return { container: { size: 1, getItem: () => undefined } };
      throw new Error('Unexpected component ' + kind);
    },
  });
  for (const navigation of [true, false]) {
    log.length = 0;
    system.currentTick = 20;
    const host = player('host', 8);
    const guest = player('guest', 11);
    vm.runInNewContext(probe.replace(/^import .*?;\n/, '').replace('export function', 'function')
      + `\nstartSurvivalObserver({ navigation: ${navigation} });`, {
      console: { warn: line => log.push(line) }, system,
      world: { getTimeOfDay: () => 2000, getAllPlayers: () => [host, guest] },
    });
    poll();
    host.food = 12;
    system.currentTick = 22;
    poll();
    const path = join(folder, `server-${navigation}.log`);
    await writeFile(path, log.join('\n') + '\n');
    assert.equal((await bedrockFoodEvidence(path, 'host', 20, 22)).completed, true);
    assert.equal((await bedrockFoodEvidence(path, 'guest', 20, 22)).completed, false);
    await assert.rejects(bedrockFoodEvidence(path, 'other', 20, 22), /Missing two fresh/);
    assert.equal(log.some(line => line.includes('"terrain":')), navigation);
  }
});

test('the dedicated fixture stages two non-operator players with separate food and a visible threat', async () => {
  const source = await readFile(resolve(__dirname, '../../../scripts/fixtures/mushroom-bedrock-expedition-client-controls.js'), 'utf8');
  let load;
  let stagePair;
  let canObserve;
  const drops = [];
  const threats = [];
  const dimension = {
    id: 'minecraft:overworld',
    fillBlocks() {},
    spawnItem(stack, pos) { drops.push([stack.typeId, pos.x]); },
    spawnEntity(type, pos) {
      return { addEffect(effect, duration, options) { threats.push([type, pos.z, effect, options.amplifier]); } };
    },
  };
  const member = name => ({
    id: name, name, dimension, playerPermissionLevel: 'member', location: { x: 0, y: 65, z: 0 },
    getGameMode: () => 'survival',
    teleport(position) { this.location = position; },
  });
  const first = member('First');
  const second = member('Second');
  const players = [second];
  const world = {
    gameRules: {}, getAllPlayers: () => [...players], tickingAreaManager: { async createTickingArea() {} },
    afterEvents: { worldLoad: { subscribe(callback) { load = callback; } } }, sendMessage() {},
  };
  vm.runInNewContext(source.replace(/^import .*?;\n/gm, ''), {
    world, GameMode: { Survival: 'survival' }, PlayerPermissionLevel: { Member: 'member' },
    ItemStack: class { constructor(typeId) { this.typeId = typeId; } },
    BlockVolume: class {},
    console: { warn() {} },
    system: { runInterval(callback) { stagePair = callback; }, clearRun() {} },
    startSurvivalObserver(options) { canObserve = options.when; },
  });
  load();
  assert.equal(world.gameRules.showCoordinates, true);
  assert.equal(world.gameRules.doMobSpawning, false);
  await stagePair();
  assert.deepEqual(drops, []);
  players.push(first);
  await stagePair();
  assert.equal(canObserve(players), true);
  assert.equal(first.location.y, 221);
  assert.equal(second.location.y, 221);
  assert.deepEqual(drops, [['minecraft:cooked_beef', -0.5], ['minecraft:cooked_beef', 5.5]]);
  assert.deepEqual(threats, [['minecraft:husk', 12.5, 'slowness', 255]]);
});

test('paired evidence requires disjoint native input paths and fresh isolated motion for each player', async t => {
  const { bedrockPairedControlEvidence, bedrockFoodEvidence } = await import('./expedition-bedrock-observation.mjs');
  const folder = await mkdtemp(join(tmpdir(), 'mushroom-bedrock-paired-evidence-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'server.log');
  function frame(tick, playerId, x, food = 15) {
    return { tick, playerId, dimension: 'minecraft:overworld', position: { x, y: 72, z: 0 },
      stacks: [], health: 20, food, mode: 'Survival',
      nearby: [{ type: 'minecraft:husk', hostile: true, screened: false, pos: { x: 5, y: 72, z: 11 } }],
      inputMode: playerId === 'one' ? 'Gamepad' : 'KeyboardAndMouse' };
  }
  const frames = [
    frame(20, 'one', 0), frame(20, 'two', 20),
    frame(24, 'one', 1.5), frame(24, 'two', 20),
    frame(28, 'one', 3, 17), frame(28, 'two', 20),
    frame(40, 'one', 3, 17), frame(40, 'two', 20),
    frame(44, 'one', 3, 17), frame(44, 'two', 22),
    frame(48, 'one', 3, 17), frame(48, 'two', 24, 18),
  ];
  const write = rows => writeFile(path, rows.map(row =>
    'MUSHROOM_SWITCH_NAVIGATION_STATE ' + JSON.stringify(row)).join('\n') + '\n');
  const actions = [
    { playerId: 'one', inputPath: 'switch-net-usb', startTick: 20, endTick: 28, task: 'gather-food', expectedInputMode: 'Gamepad', expectedThreat: 'minecraft:husk' },
    { playerId: 'two', inputPath: 'windows-keyboard', startTick: 40, endTick: 48, task: 'gather-food', expectedInputMode: 'KeyboardAndMouse', expectedThreat: 'minecraft:husk' },
  ];
  await write(frames);
  const paired = await bedrockPairedControlEvidence(path, actions);
  assert.equal(paired.completed, true);
  assert.deepEqual(paired.turns.map(turn => [turn.playerId, turn.moved, turn.otherMoved]), [
    ['one', 3, 0], ['two', 4, 0],
  ]);
  await assert.rejects(bedrockPairedControlEvidence(path, [{ ...actions[0], inputPath: actions[1].inputPath },
    actions[1]]), /independent/);
  await assert.rejects(bedrockPairedControlEvidence(path, [actions[0], { ...actions[1], startTick: 24 }]), /disjoint/);
  await write(frames.map(row => row.tick === 28 && row.playerId === 'two' ? frame(28, 'two', 23) : row));
  assert.equal((await bedrockPairedControlEvidence(path, actions)).completed, false);
  await write(frames.map(row => row.tick === 24 && row.playerId === 'two' ? frame(24, 'two', 23) : row));
  assert.equal((await bedrockPairedControlEvidence(path, actions)).completed, false,
    'an idle client that moves and returns during the active turn is still a control conflict');
  await write(frames.filter(row => row.tick !== 24));
  assert.equal((await bedrockPairedControlEvidence(path, actions)).completed, false,
    'time without observations cannot establish that the other client stayed put');
  await write(frames.map(row => row.tick === 28 && row.playerId === 'one' ? { ...row, inputMode: 'Touch' } : row));
  assert.equal((await bedrockPairedControlEvidence(path, actions)).completed, false);
  await write(frames.map(row => row.playerId === 'two' ? { ...row, nearby: [] } : row));
  assert.equal((await bedrockPairedControlEvidence(path, actions)).completed, false,
    'a declared threat check needs a visible hostile observation from both clients');
  await write(frames.filter(row => row.tick < 40));
  await assert.rejects(bedrockPairedControlEvidence(path, actions), /Missing.*native observations/);
  await assert.rejects(bedrockFoodEvidence(path, 'one', 20, 40), /Missing.*native observations/);
});
