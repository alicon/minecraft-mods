const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');

test('projects read-only observations and distinguishes attempted from dropped advice', async () => {
  const { project } = await import('./expedition-debug-view.mjs');
  const dog = { type: 'mushroom_yorkie:mushroom_yorkie', uuid: 'original', health: 12.5, distance: 3.4 };
  const actions = [
    { action: 'controller_restored_save', dog: 'original' },
    { action: 'get_entities', observation: { entities: [{ ...dog, uuid: 'other' }, dog] } },
  ].map(row => JSON.stringify(row));
  const reviews = [
    { event: 'attempted', goal: 'find-food' },
    { event: 'outcome', goal: 'ask-for-help', result: 'expired' },
    { event: 'selected', goal: 'read-the-map' },
  ].map(row => JSON.stringify(row));
  const view = project(['[2026-12-03T18:00:00Z] Objective | Walk to §camp.'], actions, reviews);
  assert.deepEqual(view.lines, [
    'Objective · Walk to camp.',
    'Acted on · find food',
    'Dropped · ask for help (expired)',
    'Mushroom last seen · 12.5 HP, 3 blocks away',
  ]);
  assert.deepEqual(project([], ['partial JSON'], [], view).lines, view.lines);
});

test('publishes the same live view from frozen Mac and Windows reports', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mushroom-frozen-debug-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projector = join(__dirname, 'expedition-debug-view.mjs');
  const runNames = ['expedition-survival.abcd12', 'expedition-survival.win-20261204-012345-aabbccdd'];

  await Promise.all(runNames.map(async run => {
    const windows = run.includes('.win-');
    const attempt = join(root, windows ? 'windows attempt' : 'mac attempt');
    const report = join(attempt, run);
    await mkdir(report, { recursive: true });
    const line = '[2026-12-04T01:20:00Z] Objective | Get iron from the quarry.';
    const log = windows ? `\uFEFF${line}\r\n` : `${line}\n`;
    await writeFile(join(report, 'playtest.log'), log);
    await writeFile(join(report, 'actions.jsonl'), '{"ok":true,"action":"break_block"}\n');
    await writeFile(join(report, 'status'), 'ready');
    await promisify(execFile)(process.execPath, [projector, '--benchmark-root', attempt, '0.5']);
    const view = JSON.parse(await readFile(join(report, 'debug-view.json'), 'utf8'));
    assert.deepEqual(view, ['Objective · Get iron from the quarry.', 'Acted on · break block']);
    assert.equal(await readFile(join(report, 'status'), 'utf8'), 'ready');
    assert.equal(await readFile(join(report, 'playtest.log'), 'utf8'), log);
  }));
});

test('projects a stage goal, decision reason, player vitals and anonymous run label', async () => {
  const { project } = await import('./expedition-debug-view.mjs');
  const time = '[2026-12-04T01:20:00Z] ';
  const view = project([
    time + 'Objective | Gather logs.',
    time + 'Progress | Collected three of five logs.',
    time + 'Decision | Retreat because health is low.',
  ], [JSON.stringify({ observation: { health: 6, maxHealth: 20, food: 7, gameTime: 1100 } })], [],
  {}, { stage: 'S1-stone', lane: 'Mac', driver: 'Rules', label: 'anon-123' });
  assert.match(view.lines[0], /S1-stone.*three of five logs/);
  assert.match(view.lines[1], /Retreat because health is low/);
  assert.deepEqual(view.context.player, { health: 6, maxHealth: 20, food: 7 });
  assert.equal(view.context.label, 'anon-123');
  assert.equal(view.context.seed, undefined);
});

test('tracks Baritone handoff and prioritizes a newer dropped decision', async () => {
  const { project } = await import('./expedition-debug-view.mjs');
  const run = { stage: 'S2-iron', label: 'opaque' };
  const decision = '[2026-12-05T04:01:00.000Z] Decision | Mine iron because the quarry is safe.';
  const actions = [{ action: 'path-started', status: { state: 'pathing' } }, { action: 'observe', ok: true }].map(JSON.stringify);
  const reviews = [JSON.stringify({
    at: '2026-12-05T04:01:02.000Z', event: 'outcome', goal: 'try-another-route', result: 'unsafe-boundary',
    evidence: { attempted: false },
  })];
  const view = project([decision], actions, reviews, {}, run);
  assert.equal(view.context.driver, 'Baritone');
  assert.equal(view.context.thinking, 'Dropped try another route: unsafe boundary');
  const interrupted = project([], [JSON.stringify({ action: 'path-interrupted' })], [], view, run);
  assert.equal(interrupted.context.driver, 'Rules');
});

test('RQzFPX switches the decision from timber to scouting when the bed search starts', async () => {
  const { project } = await import('./expedition-debug-view.mjs');
  const run = { stage: 'S0-adopt' };
  const cutting = project([
    '[2026-12-10T05:11:15.666Z] Objective | Collect wood and make the starter tools.',
    '[2026-12-10T05:15:02.762Z] Decision | No timber in sight. Look for fresh ground and a rise to scout from.',
  ], [], [], {}, run);
  const searching = project([
    '[2026-12-10T05:16:40.985Z] Objective | Find a sheltered bed, or gather wool to make one.',
  ], [], [], cutting, run);
  assert.doesNotMatch(searching.lines.join(' '), /timber/);

  const scouting = project([
    '[2026-12-10T05:26:14.387Z] Scouting | No sheep nearby. Looking for open grassland.',
  ], [JSON.stringify({ observation: { health: 13, food: 6 } })], [], searching, run);
  assert.equal(scouting.lines[1], 'Decision · No sheep nearby. Looking for open grassland.');
  assert.equal(scouting.context.decision, 'No sheep nearby. Looking for open grassland.');
});

test('a fresh wait replaces an old scouting message until work resumes (QPnnrX)', async () => {
  const { project } = await import('./expedition-debug-view.mjs');
  const log = ['[2026-12-12T09:47:36.984Z] Scouting | Following dry ground toward a sheep.'];
  const at = '2026-12-12T09:55:04.256Z';
  const run = { stage: 'S0-adopt' };
  const actions = [
    { at, action: 'observe', observation: { dimension: 'minecraft:overworld', timeOfDay: 19_935 } },
    { at, action: 'stationary_activity', activity: 'shelter', ok: true },
  ].map(JSON.stringify);
  const show = (rows, age = 0, lines = log, previous = {}) =>
    project(lines, rows, [], previous, run, null, null, Date.parse(at) + age);
  const waiting = show(actions);
  assert.equal(waiting.lines[1], 'Decision · Waiting under cover · 01:56 in game');
  assert.equal(waiting.context.decision, 'Waiting under cover · 01:56 in game');
  const original = 'Following dry ground toward a sheep.';
  assert.equal(show(actions, 30_000, [], waiting).context.decision, original);
  assert.equal(show([...actions, JSON.stringify({ action: 'break_block', ok: true })]).context.decision, original);
  assert.equal(show(actions, 6000, [...log, '[2026-12-12T09:55:06.000Z] Decision | Climb out.']).context.decision, 'Climb out.');
  assert.equal(show([JSON.stringify({ at, action: 'stationary_activity', activity: 'smelting', ok: true })])
    .context.decision, 'Smelting ore');
});

test('shows the Avatar as driver with its intent while it holds the wheel', async () => {
  const { project } = await import('./expedition-debug-view.mjs');
  const run = { stage: 'S1-stone', label: 'opaque' };
  const taken = project([], [
    { action: 'watcher_wheel', state: 'yielded', intent: 'Hop down, find Mushroom.' },
    { action: 'go_to', ok: true, by: 'watcher' },
    { action: 'path-started', status: { state: 'pathing' } },
  ].map(JSON.stringify), [], {}, run);
  assert.equal(taken.context.driver, 'Avatar driving');
  assert.ok(taken.lines.includes('Avatar driving · Hop down, find Mushroom.'));
  const back = project([], [JSON.stringify({ action: 'watcher_wheel', state: 'resumed' })], [], taken, run);
  assert.equal(back.context.driver, 'Rules');
  assert.ok(back.lines.includes('Rules · opaque'));
});

test('shows stress on the driver line only when it matters and is fresh', async () => {
  const { project, stressLabel } = await import('./expedition-debug-view.mjs');
  const now = Date.parse('2026-12-05T23:00:00Z');
  const at = new Date(now - 2000).toISOString();
  assert.equal(stressLabel({ at, level: 0.1, why: [], mode: 'settled' }, now), '');
  assert.equal(stressLabel({ at, level: 0.8, why: ['no progress for 120s'], mode: 'settled' }, now),
    'stress 0.8 (no progress for 120s)');
  assert.equal(stressLabel({ at, level: 0.2, why: [], mode: 'danger' }, now), 'stress 0.2 · danger');
  assert.equal(stressLabel({ at: new Date(now - 60_000).toISOString(), level: 0.9, why: [], mode: 'settled' }, now), '');
  const view = project([], [], [], {}, { stage: 'S2-iron', label: 'abc' }, null, null, now, null,
    { at, level: 0.8, why: ['no progress for 120s'], mode: 'settled' });
  assert.ok(view.lines.includes('Rules · abc · stress 0.8 (no progress for 120s)'));
});

test('a held-out snapshot omits its seed and replaces seed mentions in controller text', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mushroom-private-thought-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const report = join(root, 'expedition-survival.zz1111');
  const seed = '-876543210';
  await mkdir(report);
  await writeFile(join(report, 'status'), 'ready');
  await writeFile(join(report, 'playtest.log'), `[2026-12-05T04:01:00.000Z] Objective | Explore seed ${seed}.\n`);
  // Allow the first report read to finish when harness subprocesses contend for startup time.
  await promisify(execFile)(process.execPath, [join(__dirname, 'expedition-debug-view.mjs'), '--benchmark-root', root, '5'], {
    env: { ...process.env, MUSHROOM_EXPEDITION_PRIVATE_RUN: '1', MUSHROOM_EXPEDITION_SEED: seed,
      MUSHROOM_EXPEDITION_SEGMENT: 'S2-iron' },
  });
  for (const name of ['debug-view.json', 'thought-view.json']) {
    const text = await readFile(join(report, name), 'utf8');
    assert.ok(!text.includes(seed));
    assert.ok(!text.includes('zz1111'));
    assert.match(text, /held-out/);
  }
});

test('projects native Dojo watch state and the record announcement to both views', async () => {
  const { project } = await import('./expedition-debug-view.mjs');
  const watch = {
    drill: 'ledge', title: 'Step up a ledge', belt: 'blue', try: 7, temperature: 1,
    score: 92, best: 92, strategy: 'pillar up', biome: 'minecraft:desert',
    award: { text: 'NEW RECORD', at: new Date().toISOString() },
  };
  const view = project([], [], [], {}, { stage: 'dojo', drill: 'ledge' }, watch);
  assert.equal(view.lines[0], 'Dojo · ledge · Step up a ledge · blue belt');
  assert.match(view.lines[1], /Try 7.*T=1.00.*92.0/);
  assert.match(view.context.thinking, /NEW RECORD.*pillar up/);
  assert.equal(view.context.dojo.biome, 'minecraft:desert');
  const spoken = { at: new Date().toISOString(), source: 'Avatar', line: '[Avatar] New best! Mushroom is available for autographs.' };
  const voiced = project([], [], [], view, { stage: 'dojo', drill: 'ledge' }, watch, spoken);
  assert.equal(voiced.lines.at(-1), 'Avatar · New best! Mushroom is available for autographs.');
  assert.equal(voiced.context.thinking, 'NEW RECORD · New best! Mushroom is available for autographs.');
  assert.equal(voiced.lines[2], 'Decision · Trying: pillar up');
});

test('a watcher thought replaces the fallback briefly and clears when its reading window ends', async () => {
  const { project, selectNarration } = await import('./expedition-debug-view.mjs');
  const started = Date.parse('2026-12-05T20:00:00Z');
  const run = { stage: 'S1-stone' };
  const watched = { at: new Date(started).toISOString(), source: 'Avatar', line: 'That birch is winning.' };
  const fallback = { ...watched, at: new Date(started + 5_000).toISOString(), line: 'On to the next one.' };
  const at = elapsed => {
    const now = started + elapsed;
    return project([], [], [], {}, run, null, selectNarration(watched, fallback, now), now);
  };
  const live = at(5999);
  assert.match(live.lines.at(-1), /^Avatar · That birch is winning\.$/);
  assert.equal(live.context.narration.expiresAt, started + 6000);
  const expired = at(6000);
  assert.equal(expired.context.narration, undefined);
  assert.equal(expired.context.thinking, 'Awaiting a controller decision');
  assert.ok(!expired.lines.some(line => line.startsWith('Avatar · ')));
  assert.equal(at(-1).context.narration, undefined);
  const next = { ...fallback, at: new Date(started + 30_000).toISOString() };
  assert.equal(selectNarration(watched, next, started + 31_000), next);
});

test('native companion vitals update independently of task-specific entity scans', async () => {
  const { project } = await import('./expedition-debug-view.mjs');
  const run = { stage: 'S1-stone' };
  const sheepScan = JSON.stringify({ observation: { entities: [{ type: 'minecraft:sheep', health: 8 }] } });
  const snapshot = { status: 'present', health: 18, distance: 2, sameDimension: true };
  const view = project([], [sheepScan], [], {}, run, null, null, 0, snapshot);
  assert.ok(view.lines.some(line => line.includes('Mushroom 18 HP, 2 blocks away')));
  assert.equal(view.context.mushroom.health, 18);
  const elsewhere = project([], [], [], view, run, null, null, 0, { ...snapshot, sameDimension: false });
  assert.ok(elsewhere.lines.some(line => line.includes('Mushroom 18 HP, in another dimension')));
  assert.equal(elsewhere.context.mushroom.distance, null);
  const pending = project([], [], [], view, run, null, null, 0, { status: 'pending' });
  assert.ok(pending.lines.some(line => line.includes('Mushroom adoption pending')));
  assert.deepEqual(pending.context.mushroom, { status: 'pending' });
});

test('wellbeing rows record Mushroom health, distance and hurt for scoring (#880)', async () => {
  const { wellbeingRow } = await import('./expedition-debug-view.mjs');
  assert.deepEqual(wellbeingRow({ health: 12, distance: 21, recentlyHurt: true }, { health: 17.5 }, 0),
    { at: '1970-01-01T00:00:00.000Z', health: 12, distance: 21, hurt: true, playerHealth: 17.5 });
  assert.equal(wellbeingRow({ status: 'unavailable' }, null, 0), null);
  assert.equal(wellbeingRow({ health: 8, distance: null, sitting: true }, null, 0).distance, null);
});
