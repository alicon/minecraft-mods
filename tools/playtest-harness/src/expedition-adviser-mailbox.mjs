import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseCampaignAdvice } from './expedition-coach.mjs';

export const requestName = 'fleet-advice-request.json';
export const replyName = 'fleet-advice-reply.json';

export async function askExpeditionMailbox(report, id, observation, goals, { timeout = 55_000, interval = 750 } = {}) {
  const request = join(report, requestName);
  const staging = `${request}.${process.pid}.pending`;
  const reply = join(report, replyName);
  const expiresAt = Date.now() + timeout;
  await writeFile(staging, JSON.stringify({ version: 1, id, observation, goals, expiresAt }), { mode: 0o600 });
  await rename(staging, request);
  while (Date.now() < expiresAt) {
    const answered = await readFile(reply, 'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (answered?.id === id) {
      const choice = parseCampaignAdvice(JSON.stringify(answered.choice), goals, observation.strategyResearch?.id,
        { avatarVoice: Boolean(observation.avatarVoice) });
      return { ...choice, provider: typeof answered.provider === 'string' ? answered.provider : 'fleet-mailbox' };
    }
    await setTimeout(interval);
  }
  throw new Error('The fleet adviser reply did not arrive within the task envelope');
}
