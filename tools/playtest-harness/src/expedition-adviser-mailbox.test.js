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
