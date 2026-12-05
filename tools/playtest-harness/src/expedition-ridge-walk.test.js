const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const handoff = import('./expedition-path-handoff.mjs');

const player = {
  inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld', gameTime: 120,
  position: { x: 0.5, y: 64, z: 0.5 }, agent: { moveTicksLeft: 0 },
};

test('a blocked short crossing can try Baritone without replacing ordinary short walks', async () => {
  const { boundedDojoWalk } = await handoff;
  assert.equal(boundedDojoWalk(player, [10, 64, 0], 90), null);
  assert.deepEqual(boundedDojoWalk(player, [10, 64, 0], 90, { blocked: true }),
    { pos: [10, 64, 0], maxTicks: 90 });
  assert.equal(boundedDojoWalk({ ...player, dimension: 'minecraft:the_end' }, [10, 64, 0], 90, { blocked: true }), null);
});

test('only a dark roofed passage requests a light at a safe, new footing', async () => {
  const { needsPassageLight } = await handoff;
  const status = { passage: { blockLight: 6, skyLight: 2 }, pos: { x: 8, y: 64, z: 2 } };
  assert.ok(needsPassageLight(status, player));
  assert.ok(!needsPassageLight({ ...status, passage: { blockLight: 0, skyLight: 10 } }, player));
  assert.ok(!needsPassageLight({ pos: status.pos }, player));
  assert.ok(!needsPassageLight(status, { ...player, health: 9 }));
  assert.ok(!needsPassageLight(status, player, { x: 6, y: 64, z: 2 }));
});

test('a ridge route releases Baritone before lighting, resumes and counts pickups with the same dog', async t => {
  const { createScoutingPath } = await handoff;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mushroom-ridge-'));
  const careFile = path.join(dir, 'dog.json');
  const dog = 'c6514fc8-6ee5-4eca-b45b-040297000001';
  await writeFile(careFile, JSON.stringify({
    dog, dimension: player.dimension, tick: 120, following: true, staying: false, distance: 2, followLimit: 8,
  }));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const actions = [];
  let paths = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.once('end', () => {
      const route = request.url;
      actions.push(route);
      if (route === '/path_to') paths++;
      const common = { ok: true, ticks: 26, pos: { x: 8, y: 64, z: 0 }, inputsHeld: false };
      const reply = route === '/path_cancel' ? { ...common, state: 'idle' }
        : route === '/path_status' && paths === 2 ? { ...common, state: 'arrived', pos: { x: 13, y: 64, z: 0 } }
          : { ...common, state: 'pathing', passage: { blockLight: 0, skyLight: 4 }, estimatedTicksRemaining: 56 };
      response.end(JSON.stringify(reply));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  let inputsReleased, inventories = 0;
  const early = [{ id: 'minecraft:stick', count: 2 }];
  const dug = [...early, { id: 'minecraft:coal', count: 1 }, { id: 'minecraft:cobblestone', count: 3 }];
  const exit = [...early, { id: 'minecraft:cobblestone', count: 8 }, { id: 'minecraft:raw_iron', count: 2 }];
  const action = async name => {
    if (name === 'stop') {
      inputsReleased = actions.at(-1) === '/path_cancel';
      return {};
    }
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [early, dug, exit][inventories++] };
    assert.fail(name);
  };
  const reports = {};
  const walk = createScoutingPath({
    port: server.address().port, expectedSave: 'Codex Expedition Survival', action, careFile,
    report: (name, data) => { reports[name] = data; },
  });
  const result = await walk([13, 64, 0], 120, {
    companion: dog, allowTerrainChanges: true, lightPassage: async () => {
      assert.equal(inputsReleased, true);
      return [7, 64, 0];
    },
  });
  assert.deepEqual(result, { arrived: true, position: [13, 64, 0] });
  assert.deepEqual(actions, ['/path_to', '/path_status', '/path_cancel', '/path_to', '/path_status']);
  assert.equal(reports['path-regrouped'].dog, dog);
  assert.equal(reports['path-lit-passage'].dog, dog);
  assert.equal(reports['path-estimate'].ticks, 56);
  assert.deepEqual(reports['path-resource-haul'].collectedAtLeast, {
    'minecraft:cobblestone': 8, 'minecraft:cobbled_deepslate': 0,
    'minecraft:coal': 1, 'minecraft:raw_iron': 2,
  });
});

test('a locked recipe book falls back to one coal and one stick in the native grid', async () => {
  const { craftPassageTorch } = await handoff;
  const operations = [];
  let held, phase = 0;
  const coal = { id: 'minecraft:coal', count: 2, section: 'player', slot: 23 };
  const stick = { id: 'minecraft:stick', count: 8, section: 'player', slot: 24 };
  const torch = { id: 'minecraft:torch', count: 4, section: 'result', slot: 0 };
  const action = async (name, args) => {
    switch (name) {
      case 'craft': return null;
      case 'get_inventory': return { slots: phase >= 3 ? [torch] : [coal, stick] };
      case 'get_container': return { type: 'inventory', carried: held, slots: phase === 2 ? [coal, stick, torch] : [coal, stick] };
      case 'click_slot':
        operations.push([args.slot, args.action]);
        if (args.action === 'left') held = held ? undefined : args.slot === 23 ? coal : stick;
        else phase++;
        return { carried: held };
      default: assert.fail(name);
    }
  };
  assert.ok(await craftPassageTorch(action));
  assert.deepEqual(operations, [[23, 'left'],[1, 'right'],[23, 'left'],
    [24, 'left'],[3, 'right'],[24, 'left'],[0, 'shift']]);
  assert.equal(held, undefined);
});
