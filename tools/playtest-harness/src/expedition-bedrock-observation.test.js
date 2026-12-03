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

test('the read-only dedicated server probe emits separate official-client observations', async t => {
  const { bedrockFoodEvidence } = await import('./expedition-bedrock-observation.mjs');
  const folder = await mkdtemp(join(tmpdir(), 'mushroom-bedrock-evidence-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const probe = await readFile(resolve(__dirname, '../../../scripts/fixtures/mushroom-bedrock-switch-survival.js'), 'utf8');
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
  const host = player('host', 8);
  const guest = player('guest', 11);
  vm.runInNewContext(probe.replace(/^import .*?;\n/, ''), {
    console: { warn: line => log.push(line) }, system,
    world: { getTimeOfDay: () => 2000, getAllPlayers: () => [host, guest] },
  });
  poll();
  host.food = 12;
  system.currentTick = 22;
  poll();
  const path = join(folder, 'server.log');
  await writeFile(path, log.join('\n') + '\n');
  assert.equal((await bedrockFoodEvidence(path, 'host', 20, 22)).completed, true);
  assert.equal((await bedrockFoodEvidence(path, 'guest', 20, 22)).completed, false);
  await assert.rejects(bedrockFoodEvidence(path, 'other', 20, 22), /Missing two ordered/);
});
