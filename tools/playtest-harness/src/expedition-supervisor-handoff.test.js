const assert = require('node:assert/strict');
const { mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const player = (x, z = 0) => ({
  inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
  gameTime: 200, position: { x: x + 0.5, y: 64, z: z + 0.5 },
});

test('a bounded handoff records each stall, revokes its input, and returns to Rules after interruption', async t => {
  const { createSurvivalSupervisor } = await import('./expedition-supervisor-handoff.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-supervisor-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const receipts = join(report, 'survival-takeovers');
  const records = async () => Promise.all((await readdir(receipts)).filter(name => name.endsWith('.json'))
    .map(name => readFile(join(receipts, name), 'utf8').then(JSON.parse)));
  let now = 1000;
  let current = player(0);
  let mutationCount = 0;
  let stops = 0;
  let lateAction;
  const input = async name => {
    if (name === 'observe') return current;
    if (name === 'stop') stops++;
    if (name === 'break_block') mutationCount++;
    return {};
  };
  const supervisor = createSurvivalSupervisor(report, async () => true, {
    clock: () => now,
    limitMs: 50,
    plan: () => ({ tactic: 'fixture' }),
    recover: async leased => {
      lateAction = leased;
      if (current.position.x < 5) {
        await leased('break_block', {});
        current = player(2);
        return { landing: [2, 64, 0] };
      }
      if (current.position.x < 15) {
        const active = (await records()).find(row => row.position[0] === 10);
        await writeFile(join(receipts, active.id + '.cancel'), '');
      } else {
        now += 51;
      }
      await leased('break_block', {});
      assert.fail('Expired or cancelled input reached the bridge');
    },
  });
  const stall = { objective: 'stone', reason: 'no walkable exit' };
  assert.equal(await supervisor(input, current, stall), undefined);
  assert.deepEqual(await supervisor(input, current, stall), player(2));
  await assert.rejects(lateAction('break_block', {}), /handoff-ended/);
  for (const x of [10, 20]) {
    current = player(x);
    await supervisor(input, current, stall);
    await supervisor(input, current, stall);
  }
  assert.equal(mutationCount, 1);
  assert.equal(stops, 3);
  const all = (await records()).sort((a, b) => a.position[0] - b.position[0]);
  assert.deepEqual(all.map(row => row.events.map(({ event }) => event)), [
    ['requested', 'accepted', 'attempted', 'verified', 'returned-to-rules'],
    ['requested', 'accepted', 'attempted', 'cancelled', 'returned-to-rules'],
    ['requested', 'accepted', 'attempted', 'timeout', 'returned-to-rules'],
  ]);
});

test('egress planning distinguishes unsupported footing, mineable blockage and missing supplies', async () => {
  const { planSurvivalEgress } = await import('./expedition-supervisor-handoff.mjs');
  const cell = (x, y, z, b = 'cobblestone') => ({ x, y, z, b: 'minecraft:' + b });
  const start = [0, 64, 0];
  const stock = { slots: [{ id: 'minecraft:oak_planks', count: 2 }, { id: 'minecraft:oak_door', count: 1 }, { id: 'minecraft:wooden_pickaxe', count: 1 }] };
  const home = { door: [0, 64, 1], entrance: [0, 64, 2] };
  const door = { cells: [cell(0, 63, 2), cell(0, 63, 0)] };
  assert.equal(planSurvivalEgress(door, start, home, stock).tactic, 'repair-doorway');
  assert.equal(planSurvivalEgress(door, start, home, { slots: [] }), undefined);

  const cuts = { cells: [cell(0, 63, 1), cell(0, 63, 2), cell(0, 64, 1), cell(0, 65, 1)] };
  assert.equal(planSurvivalEgress(cuts, start, undefined, stock).tactic, 'mine-blocked-exit');
  cuts.cells[2].b = 'minecraft:lava';
  assert.equal(planSurvivalEgress(cuts, start, undefined, stock), undefined);
});

test('an unavailable tactic writes a uniquely scoped harness repair for a disposable replay', async t => {
  const { createSurvivalSupervisor } = await import('./expedition-supervisor-handoff.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-supervisor-repair-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const repairInbox = join(report, 'repairs');
  const supervisor = createSurvivalSupervisor(report, async () => true, { repairInbox, plan: () => undefined });
  const state = player(0);
  const inputs = [];
  const action = async name => { inputs.push(name); return {}; };
  await supervisor(action, state, { objective: 'home', reason: 'unsupported passage' });
  await supervisor(action, state, { objective: 'home', reason: 'unsupported passage' });
  const [pending] = await readdir(repairInbox);
  const repair = JSON.parse(await readFile(join(repairInbox, pending), 'utf8'));
  assert.equal(pending, repair.id + '.json');
  assert.deepEqual(repair.events.map(event => event.event), ['requested', 'unavailable']);
  assert.deepEqual(repair.repair, { owner: 'harness', replay: 'disposable', reason: 'No supported safe egress' });
  assert.deepEqual(inputs, ['get_blocks', 'get_inventory']);
});

test('one gameplay assertion can request bounded recovery without retrying the same incident', async t => {
  const { createSurvivalSupervisor, recoverSurvivalAssertion } = await import('./expedition-supervisor-handoff.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-supervisor-assertion-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  let current = player(0);
  const inputs = [];
  const reviews = [];
  const plan = { tactic: 'mine-blocked-exit', landing: [2, 64, 0] };
  const action = async name => {
    inputs.push(name);
    return name === 'observe' ? current : {};
  };
  const supervisor = createSurvivalSupervisor(report, async () => true, {
    clock: () => 1000,
    plan: () => plan,
    advise: async (evidence, remainingMs) => {
      reviews.push({ evidence, remainingMs });
      return { goal: 'recover', reason: 'Verified support beyond the cut', provider: 'test' };
    },
    recover: async leased => {
      await leased('break_block', {});
      current = player(2);
      return { landing: plan.landing };
    },
  });
  const checkpoint = { phase: 'iron' };
  const failure = new assert.AssertionError({ message: 'No reachable workbench' });
  assert.equal(await recoverSurvivalAssertion(supervisor, action, new Error('Transport ended'), checkpoint), undefined);
  assert.deepEqual(inputs, []);
  assert.deepEqual(await recoverSurvivalAssertion(supervisor, action, failure, checkpoint), player(2));
  assert.equal(await recoverSurvivalAssertion(supervisor, action, failure, checkpoint), undefined);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].remainingMs, 45_000);
  assert.equal(reviews[0].evidence.reason, failure.message);
  assert.deepEqual(reviews[0].evidence.plan, plan);
  assert.equal(inputs.filter(name => name === 'break_block').length, 1);
  const directory = join(report, 'survival-takeovers');
  const [name] = await readdir(directory);
  const receipt = JSON.parse(await readFile(join(directory, name), 'utf8'));
  assert.equal(receipt.kind, 'harness');
  assert.equal(receipt.trigger, 'assertion');
  assert.deepEqual(receipt.events.map(({ event }) => event),
    ['requested', 'advised', 'accepted', 'attempted', 'verified', 'returned-to-rules']);
});
