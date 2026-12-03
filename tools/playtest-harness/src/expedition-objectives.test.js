const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

test('an available suggestion waits for the active objective to stall', async () => {
  const { expeditionPlanner } = await import('./expedition-objectives.mjs');
  const planner = expeditionPlanner();
  const tasks = {
    'replace-pickaxe': { available: true, progress: 0 },
    'scout-local': { available: true },
  };
  const suggestion = { name: 'scout-local', id: 'coach-1' };
  assert.equal(planner.choose({ tick: 0, tasks, suggestion }).objective, 'replace-pickaxe');
  tasks['replace-pickaxe'].progress = 4;
  assert.equal(planner.choose({ tick: 500, tasks, suggestion }).objective, 'replace-pickaxe');
  assert.equal(planner.choose({ tick: 1100, tasks, suggestion }).objective, 'replace-pickaxe');
  const after = planner.choose({ tick: 1140, tasks, suggestion });
  assert.equal(after.objective, 'scout-local');
  assert.equal(after.adviceId, 'coach-1');
  assert.deepEqual(after.previous, { objective: 'replace-pickaxe', status: 'stalled' });
});

test('verified inventory completes a task and safety can interrupt the next one', async () => {
  const { expeditionPlanner } = await import('./expedition-objectives.mjs');
  const planner = expeditionPlanner();
  const tasks = {
    'replace-pickaxe': { available: true },
    'stone-tools': { available: true },
    shelter: { available: false },
  };
  assert.equal(planner.choose({ tick: 0, tasks }).objective, 'replace-pickaxe');
  tasks['replace-pickaxe'] = { available: false, done: true };
  const next = planner.choose({ tick: 100, tasks });
  assert.equal(next.objective, 'stone-tools');
  assert.equal(next.previous.status, 'completed');
  tasks.shelter.available = true;
  assert.equal(planner.choose({ tick: 101, tasks, urgent: 'shelter' }).objective, 'shelter');
  const stalledShelter = planner.choose({ tick: 741, tasks, urgent: 'shelter' });
  assert.equal(stalledShelter.previous.status, 'stalled');
  assert.equal(stalledShelter.objective, 'shelter');
});

test('the same planner can switch selection policy between actions and reject invalid updates', async t => {
  const { expeditionPlanner, expeditionObjectiveOrder } = await import('./expedition-objectives.mjs');
  const planner = expeditionPlanner();
  const dir = await mkdtemp(join(tmpdir(), 'mushroom-policy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'policy.json');
  const tasks = { 'stone-tools': { available: true }, 'scout-local': { available: true } };
  const options = { tick: 1, tasks, suggestion: { name: 'scout-local', id: 'coach-2' } };
  assert.equal(planner.choose(options).objective, 'stone-tools');
  const policy = { revision: 1, advice: 'prefer', stallTicks: 640, order: expeditionObjectiveOrder };
  await writeFile(file, JSON.stringify(policy));
  assert.equal((await planner.readPolicy(file)).status, 'applied');
  assert.equal(planner.choose({ ...options, tick: 2 }).objective, 'scout-local');
  await writeFile(file, JSON.stringify({ ...policy, revision: 2, order: ['teleport'] }));
  assert.equal((await planner.readPolicy(file)).status, 'rejected');
  assert.equal(planner.choose({ ...options, tick: 3 }).revision, 1);
});
