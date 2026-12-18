const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, writeFile, access } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

const goal = 'gather-food';
const condition = 'safeForFieldAdvice || daylightRecovery';
const point = { x: 399, y: 69, z: 399 };
const dimension = 'minecraft:overworld';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'expedition-player-monitor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function rows(root, name = 'mushroom-violations.jsonl') {
  const data = await readFile(join(root, name), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  return data.trim().split('\n').filter(Boolean).map(JSON.parse);
}

async function expire(monitor, id, tick, name = goal) {
  const advice = { id, goal: name };
  await monitor.selected(advice, { tick, position: point, dimension });
  for (let step = 0; step < 5; step++) monitor.blocked(advice, condition, tick + step);
  await monitor.settle(advice, false, { tick: tick + 1_200 });
}

test('three real skipped IDs count after reattach and retain the field safety gate', async t => {
  const { monitorAdvice } = await import('./expedition-player-monitor.mjs');
  const root = await fixture(t);
  let monitor = await monitorAdvice(root, 'portal');
  await expire(monitor, 'first', 70_520);
  await expire(monitor, 'second', 71_857);
  assert.deepEqual(await rows(root), []);
  monitor = await monitorAdvice(root, 'portal');
  await expire(monitor, 'third', 73_361);
  await expire(monitor, 'third', 73_361);
  await expire(monitor, 'fourth', 75_831);
  const [violation] = await rows(root);
  assert.equal((await rows(root)).length, 1);
  assert.equal(violation.subject, 'player');
  assert.equal(violation.id, 'P4-advice-dropped');
  assert.equal(violation.tick, 74_561);
  assert.deepEqual(violation.thresholds.decision_ids, ['first', 'second', 'third']);
  assert.deepEqual(violation.thresholds.conditions, [condition, condition, condition]);
  assert.equal((await rows(root, 'player-decision-dispositions.jsonl')).length, 4);
});

test('starting work or selecting a different goal breaks the advice streak', async t => {
  const { monitorAdvice } = await import('./expedition-player-monitor.mjs');
  const root = await fixture(t);
  const monitor = await monitorAdvice(root, 'portal');
  await expire(monitor, 'food-1', 20);
  await expire(monitor, 'food-2', 1_400);
  const done = { id: 'food-3', goal };
  await monitor.selected(done, { tick: 2_700, position: point, dimension });
  await monitor.settle(done, true, { tick: 2_701 });
  await expire(monitor, 'food-4', 4_000);
  await expire(monitor, 'food-5', 5_200);
  await expire(monitor, 'route-1', 6_500, 'search-ruins');
  await expire(monitor, 'food-6', 7_700);
  assert.deepEqual(await rows(root), []);
});

test('repeated narration flags once until position, inventory or milestone changes', async t => {
  const { monitorPlayerLoop } = await import('./expedition-player-monitor.mjs');
  const root = await fixture(t);
  const monitor = monitorPlayerLoop(root);
  const observe = x => monitor.observe('observe', { inWorld: true, gameTime: 1_234, position: { ...point, x }, dimension });
  const inventory = count => monitor.observe('get_inventory', { slots: [{ id: 'minecraft:oak_log', count }] });
  const repeat = async count => {
    for (let i = 0; i < count; i++) await monitor.narrate('Objective', 'Get into the shelter');
  };
  observe(point.x);
  inventory(1);
  await repeat(4);
  assert.deepEqual(await rows(root), []);
  observe(point.x + 1);
  await repeat(4);
  inventory(2);
  await repeat(4);
  await monitor.narrate('Milestone', 'Made a bed');
  await repeat(4);
  assert.deepEqual(await rows(root), []);
  await repeat(3);
  assert.deepEqual((await rows(root)).map(row => [row.id, row.subject, row.thresholds.repetitions]),
    [['P5-loop', 'player', 5]]);
});

test('the shelter marker belongs to the active controller and survives nested shelter work', async t => {
  const { withPlayerShelterGoal } = await import('./expedition-player-monitor.mjs');
  const root = await fixture(t);
  await writeFile(join(root, 'controller-owner'), 'controller-current');
  const marker = join(root, 'player-shelter-goal-controller-current');
  const status = join(root, 'status');
  await withPlayerShelterGoal(async () => {
    await access(marker);
    await withPlayerShelterGoal(() => access(marker), status);
    await access(marker);
  }, status);
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('three contacts with the same log produce one grounded line and one structured notice', async () => {
  const { obstacleNoticer } = await import('./expedition-player-monitor.mjs');
  const notice = obstacleNoticer();
  const hit = { arrived: false, reason: 'blocked by minecraft:oak_log at -1,65,3 (head)' };
  assert.equal(notice('go_to', hit, 0), undefined);
  assert.equal(notice('go_to', hit, 100), undefined);
  assert.equal(notice('go_to', { ...hit, arrived:true }, 200), undefined);
  for (const t of [300, 400]) assert.equal(notice('go_to', hit, t), undefined);
  const event = notice('go_to', hit, 500);
  assert.equal(event.kind, 'repeated_block');
  assert.equal(event.count, 3);
  assert.deepEqual(event.position, [-1,65,3]);
  assert.equal(event.durationMs, 200);
  assert.match(event.line, /oak log/i);
  assert.equal(notice('go_to', hit, 600), undefined);
  assert.equal(notice('go_to', hit, 70000), undefined);
  assert.equal(notice('go_to', hit, 135000), undefined);
});
