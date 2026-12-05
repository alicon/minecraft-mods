const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const player = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', yaw: 0,
  position: { x: 0.5, y: 65, z: 0.5 }, threats: [], health: 20, food: 18, timeOfDay: 6_000 };
const now = Date.now();
const episode = new Date(now - 20_000).toISOString();
const row = { at: new Date(now - 1000).toISOString(), observed_at: new Date(now - 5_000).toISOString(), boredom: { episode, kind: 'idle',
  count: 3, position: player.position } };

test('a watcher problem cannot move a sleeping, threatened or already moving player', async () => {
  const { safeBoredomSignal } = await import('./expedition-watcher-response.mjs');
  assert.deepEqual(safeBoredomSignal(row, player, now), row.boredom);
  for (const changed of [
    { sleeping: true }, { timeOfDay: 14_000 }, { threats: [{ type: 'minecraft:zombie' }] },
    { health: 6 }, { inWater: true }, { onGround: false }, { position: { x: 2, y: 65, z: 0.5 } },
  ]) assert.equal(safeBoredomSignal(row, { ...player, ...changed }, now), null);
  assert.equal(safeBoredomSignal({ ...row, boredom: { ...row.boredom, count: 2 } }, player, now), null);
  assert.equal(safeBoredomSignal({ ...row, at: new Date(now + 30_000).toISOString() }, player, now + 30_000), null);
  assert.equal(safeBoredomSignal({ ...row, boredom: null }, player, now), null);
});

test('the opt-in reaction tries one passable side, and restart cannot repeat the same episode', async t => {
  const { watcherResponse } = await import('./expedition-watcher-response.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'mushroom-watcher-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'watcher.jsonl'), JSON.stringify(row) + '\n');
  assert.equal(watcherResponse(directory, false), undefined);
  const commands = [];
  const act = async (name, args) => {
    commands.push([name, args]);
    if (name === 'get_blocks') {
      return { cells: [{ x: 1, y: 64, z: 0, b: 'minecraft:grass_block' },
        { x: -1, y: 64, z: 0, b: 'minecraft:grass_block' }, { x: -1, y: 65, z: 0, b: 'minecraft:crafting_table' }] };
    }
    return { arrived: true };
  };
  assert.deepEqual(await watcherResponse(directory, true)(player, act), { ...row.boredom, target: [1, 65, 0], arrived: true });
  assert.deepEqual(commands.map(command => command[0]), ['get_blocks', 'go_to']);
  assert.equal(await watcherResponse(directory, true)(player, act), undefined);
  assert.equal(commands.length, 2);
});
