const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const player = {
  inWorld: true, onGround: true, dimension: 'minecraft:overworld', gameTime: 1000,
  position: { x: 7, y: 72, z: 10 }, food: 6, health: 18, timeOfDay: 5000,
};
const before = { slots: [] };

test('a real Rules boundary stays playable while advice is pending and records a visible food gain', async t => {
  const { createFleetCampaign } = await import('./expedition-fleet-campaign.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-fleet-task-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let carried = before;
  let fed = player;
  let executions = 0;
  const boundary = await createFleetCampaign(report, async () => {}, {
    ask: () => pending,
    forage: async () => {
      executions++;
      carried = { slots: [{ id: 'minecraft:bread', count: 1 }] };
      return true;
    },
    eat: async () => {
      carried = before;
      fed = { ...player, food: 11 };
      return true;
    },
  });
  const action = async name => name === 'get_inventory' ? carried : fed;
  await boundary(action, player, { phase: 'stone', dog: 'original' });
  assert.equal(executions, 0);
  release({ goal: 'gather-food', reason: 'The player needs food.', provider: 'test' });
  await pending;
  await boundary(action, player, { phase: 'iron', dog: 'original' });
  const events = (await readFile(join(report, 'expedition-review-decisions.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.map(event => event.event), ['requested', 'selected', 'accepted', 'outcome']);
  assert.equal(events[3].id, events[2].id);
  assert.equal(events[3].result, 'made-progress');
  assert.equal(events[3].evidence.foodNow, 11);
  assert.equal(executions, 1);
});

test('the Rules boundary declines advice if a threat appears while the adviser is thinking', async t => {
  const { createFleetCampaign } = await import('./expedition-fleet-campaign.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-fleet-threat-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const boundary = await createFleetCampaign(report, async () => {}, {
    ask: async () => ({ goal: 'gather-food', reason: 'The player needs food.', provider: 'test' }),
    forage: async () => assert.fail('Rules must keep input while a threat is close'),
  });
  await boundary(async () => before, player, { phase: 'camp' });
  await boundary(async () => before, {
    ...player, threats: [{ type: 'minecraft:skeleton', distance: 4 }],
  }, { phase: 'adoption' });
  const events = (await readFile(join(report, 'expedition-review-decisions.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).result, 'unsuitable-at-boundary');
  assert.equal(events.some(event => event.event === 'accepted'), false);
});
