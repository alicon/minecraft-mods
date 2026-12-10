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
          { id: 10, pos: [3.4, 64, 0.5], item: apple },
          { id: 11, pos: [1.5, 64, 0.5], item: apple },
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
    assert.ok(options.due < 12_542);
    daylight = false;
    return { job: 'survey' };
  };
  assert.equal(await adoptAtNight(action, { bed }, () => {}, { fallen: 'older-dog', priorDog: 'mushroom' }), 'mushroom');
  assert.deepEqual(calls, ['before-bed', 'sleep']);
});
