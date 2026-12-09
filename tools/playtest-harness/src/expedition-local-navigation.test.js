const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

function world(dimension, layout, openDoor) {
  const blocks = () => {
    const cells = [];
    for (let x = -9; x < 18; x++) {
      for (let z = -9; z < 18; z++) {
        for (let y = 0; y <= 4; y++) {
          const b = layout(x, y, z);
          if (b) cells.push({ x, y, z, b });
        }
      }
    }
    return cells;
  };
  let pose = { position: { x: 2.5, y: 1, z: 2.5 }, pitch: 12, yaw: 0,
    inWorld: true, onGround: true, dimension, gameTime: 0 };
  return {
    native: async (name, args) => {
      if (name === 'observe') return { ...pose };
      if (name === 'look') {
        pose = { ...pose, ...args, crosshair: args.at && { pos: args.at } };
        return {};
      }
      if (name === 'interact_block' && openDoor) { openDoor(args.pos); return { success: true }; }
      if (name === 'get_blocks') return { origin: [-9, -2, -9], size: [27, 15, 27], cells: blocks() };
      if (name === 'go_to') {
        const [x, y, z] = args.pos;
        if (layout(x, y, z) === 'minecraft:oak_door') {
          return { arrived: false, position: Object.values(pose.position), reason: `oak_door at ${x},${y},${z} (blocked)` };
        }
        assert.equal(layout(x, y, z), undefined);
        assert.equal(layout(x, y + 1, z), undefined);
        assert.ok(layout(x, y - 1, z));
        pose = { ...pose, position: { x: x + 0.5, y, z: z + 0.5 } };
        return { arrived: true, position: Object.values(pose.position) };
      }
      assert.fail(`Unexpected input ${name}`);
    },
    tick(newTick, yaw) { pose = { ...pose, gameTime: newTick, yaw }; },
  };
}

const stone = 'minecraft:stone';
const room = (x, y, z) => {
  if (y === 0) return stone;
  if (x < 0 || x > 4 || z < 0 || z > 4) return;
  if (y === 3 || (y <= 2 && (x === 0 || x === 4 || z === 4 || z === 0 && x !== 3))) return stone;
};
const tunnel = (x, y, z) => {
  if (y === 0) return stone;
  if (x < 1 || x > 3 || z < 0 || z > 15) return;
  if (y === 3 || (y <= 2 && (x === 1 || x === 3 || z === 0 || z === 15))) return stone;
};

test('a spin with no travel is a stall even when native yaw goes past full turns', async () => {
  const { stalledNavigation } = await import('./expedition-field-vision.mjs');
  const poses = Array.from({ length: 10 }, (_, i) => ({
    dimension: 'minecraft:overworld', gameTime: i * 15, yaw: -61_000 - i * 45, position: { x: 2, y: 1, z: 2 },
  }));
  assert.equal(stalledNavigation(poses).turned, 405);
  assert.equal(stalledNavigation(poses.map((pose, i) => ({
    ...pose, position: { ...pose.position, x: pose.position.x + i / 3 },
  }))), undefined);
  assert.equal(stalledNavigation(poses.map(pose => ({ ...pose, yaw: 0 })), 3).failedMoves, 3);
});

for (const [name, dimension, layout] of [
  ['room with an offset exit', 'minecraft:overworld', room],
  ['tunnel that stays under a roof', 'minecraft:the_nether', tunnel],
]) {
  test(`learns and reloads a verified route in a ${name}`, async t => {
    const { localNavigation, recallRoute } = await import('./expedition-local-navigation.mjs');
    const report = await mkdtemp(join(tmpdir(), 'mushroom-local-navigation-'));
    t.after(() => rm(report, { recursive: true, force: true }));
    const surroundings = world(dimension, layout);
    const navigator = await localNavigation(surroundings.native, report, async () => {});
    for (let tick = 0; tick <= 360; tick += 15) {
      surroundings.tick(tick, -(tick / 15) * 45);
      await navigator.recover(await navigator.play('observe'));
    }
    const records = JSON.parse(await readFile(join(report, 'navigation-memory.json'), 'utf8'));
    assert.ok(recallRoute(records, dimension, [2, 1, 2]).length > 0);
    assert.deepEqual(recallRoute(records, 'minecraft:the_end', [2, 1, 2]), []);
    assert.deepEqual(recallRoute(records, dimension, [20, 1, 20]), []);
  });
}

test('a visible wooden door can be opened in an enclosure without a roof', async t => {
  const { localNavigation } = await import('./expedition-local-navigation.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-local-navigation-door-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  let doorOpen = false;
  const layout = (x, y, z) => {
    if (y === 3) return;
    if (x === 3 && z === 0 && (y === 1 || y === 2)) return doorOpen ? undefined : 'minecraft:oak_door';
    return room(x, y, z);
  };
  const surroundings = world('minecraft:overworld', layout, pos => {
    assert.equal(pos[0], 3);
    assert.equal(pos[2], 0);
    doorOpen = true;
  });
  const navigator = await localNavigation(surroundings.native, report, async () => {});
  for (let tick = 0; tick <= 525; tick += 15) {
    surroundings.tick(tick, -(tick / 15) * 45);
    await navigator.recover(await navigator.play('observe'));
  }
  assert.ok(doorOpen);
  const records = JSON.parse(await readFile(join(report, 'navigation-memory.json'), 'utf8'));
  assert.ok(records[0].steps.some(([, , z]) => z < 0));
});
