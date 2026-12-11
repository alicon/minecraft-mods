const assert = require('node:assert/strict');
const { mkdtemp, readFile, rename, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout } = require('node:timers/promises');
const test = require('node:test');

test('the Windows advice mailbox ignores the previous reply and returns only an allowed new task', async t => {
  const { askExpeditionMailbox, replyName, requestName } = await import('./expedition-adviser-mailbox.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-fleet-mailbox-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const goals = { 'gather-food': 'Find food.' };
  const observation = { tick: 100, food: 5 };
  await writeFile(join(report, replyName), JSON.stringify({ id: 'previous', choice: { goal: 'continue', reason: 'Keep going.' } }));
  const reply = askExpeditionMailbox(report, '12345678', observation, goals, { timeout: 1000, interval: 5 });
  let request;
  for (let attempt = 0; attempt < 100 && !request; attempt++) {
    request = await readFile(join(report, requestName), 'utf8').then(JSON.parse).catch(() => null);
    if (!request) await setTimeout(5);
  }
  assert.equal(request.id, '12345678');
  assert.deepEqual(request.observation, observation);
  const choice = { goal: 'gather-food', reason: 'Hunger is low.' };
  await writeFile(join(report, 'reply.pending'), JSON.stringify({ id: request.id, choice, provider: 'test' }));
  await rename(join(report, 'reply.pending'), join(report, replyName));
  assert.deepEqual(await reply, { ...choice, provider: 'test' });
});

test('the Mac relay accepts a fresh request only from a ready campaign and cannot target user directories', async () => {
  const { pendingWindowsAdvice, windowsCampaignLocation } = await import('../../mushroom-pool/advise-windows-campaign.mjs');
  const request = { version: 1, id: '1234abcd', observation: { tick: 12500 },
    goals: { 'gather-food': 'Find food.' }, expiresAt: 35_000 };
  assert.equal(pendingWindowsAdvice({ status: 'ready', request }, 10_000), request);
  for (const mail of [
    { status: 'held', request },
    { status: 'ready', request, replyId: request.id },
    { status: 'ready', request: { ...request, expiresAt: 10_000 } },
    { status: 'ready', request: { ...request, goals: { 'run-command': 'Bypass the player.' } } },
  ]) assert.equal(pendingWindowsAdvice(mail, 10_000), null);
  assert.match(windowsCampaignLocation('expedition-1234abcd-client-29860', 'expedition-survival.win-20261202-223005-1234abcd'), /mode=\(fresh\|restore\)/);
  assert.throws(() => windowsCampaignLocation('../user-save', 'any'), /exact checkout/);
});

test('a Windows adviser file can be delivered without being accepted, and only fresh native evidence proves a task', async t => {
  const { askExpeditionMailbox, replyName, requestName } = await import('./expedition-adviser-mailbox.mjs');
  const { createFleetCampaign } = await import('./expedition-fleet-campaign.mjs');
  const home = await mkdtemp(join(tmpdir(), 'mushroom-mailbox-outcomes-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { mkdir } = require('node:fs/promises');
  const boot = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', gameTime: 2000,
    health: 11, food: 15, timeOfDay: 3000, position: { x: 0.5, y: 64, z: 0.5 } };
  for (const threat of [true, false]) {
    const report = join(home, threat ? 'threat' : 'safe');
    await mkdir(report);
    const trace = join(report, 'expedition-review-decisions.jsonl');
    const records = async () => (await readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse);
    let player = { ...boot };
    let carried = { slots: [] };
    const { reviewAtBoundary } = await createFleetCampaign(report, async () => {}, {
      avatarChat: false,
      ask: (folder, id, observation, goals) =>
        askExpeditionMailbox(folder, id, observation, goals, { timeout: 1000, interval: 5 }),
      forage: async () => { carried = { slots: [{ id: 'minecraft:bread', count: 1 }] }; },
      eat: async () => { player.food = 20; carried = { slots: [] }; },
    });
    const action = async name => name === 'get_inventory' ? carried : player;
    const phase = { phase: 'stone' };
    await reviewAtBoundary(action, player, phase);
    let request;
    for (let tries = 0; tries < 30 && !request; tries++) {
      request = await readFile(join(report, requestName), 'utf8').then(JSON.parse).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!request) await setTimeout(10);
    }
    assert.ok(request, 'The Windows runner requested an adviser decision');
    const stagedReply = join(report, 'reply.pending');
    await writeFile(stagedReply, JSON.stringify({ id: request.id, provider: 'windows-mailbox-test',
      choice: { goal: 'gather-food', reason: 'Gather one meal safely.' } }));
    await rename(stagedReply, join(report, replyName));
    for (let tries = 0; tries < 20 && (await records()).at(-1).event === 'requested'; tries++) {
      await setTimeout(10);
      if (threat) player.threats = [{ type: 'minecraft:skeleton', distance: 10 }];
      await reviewAtBoundary(action, player, phase);
    }
    const rows = await records();
    assert.deepEqual(rows.map(row => row.event), threat ? ['requested', 'selected', 'outcome']
      : ['requested', 'selected', 'accepted', 'attempted', 'outcome']);
    assert.equal(rows.at(-1).result, threat ? 'unsuitable-at-boundary' : 'made-progress');
    if (!threat) assert.equal(rows.at(-1).evidence.foodNow, 20);
  }
});
