import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const ownerName = /^[a-zA-Z0-9_-]{1,100}$/;
const kindName = /^(?:other:)?[a-z][a-z0-9-]{0,35}$/;
const verdictId = /^[a-f0-9]{64}$/;

async function optional(path) {
  return readFile(path, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
}

export class ObserverStop extends Error {}

export async function observerStop(report, enabled) {
  const ownerFile = join(report, 'controller-owner');
  const owner = enabled ? (await optional(ownerFile)).trim() : '';
  if (!ownerName.test(owner)) return;

  // The producer can only request a stop for this disposable controller.
  await writeFile(join(report, 'observer-stop-enabled'), owner + '\n', { mode: 0o600 });
  const inbox = join(report, 'observer-stop-request.json');
  const receipt = join(report, 'observer-stop-receipt.json');
  return async player => {
    if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.inLava
        || player.onFire || player.screen || !(player.air >= 300) || !(player.health > 0)
        || player.threats?.some(threat => !Number.isFinite(threat.distance) || threat.distance <= 8)) return;
    const text = await optional(inbox);
    if (!text) return;
    let request;
    try {
      request = JSON.parse(text);
    } catch {
      return;
    }
    if (request?.owner !== owner || typeof request.kind !== 'string' || !kindName.test(request.kind)
        || typeof request.id !== 'string' || !verdictId.test(request.id)
        || request.score !== 3 || !Number.isSafeInteger(request.tick)
        || !Number.isSafeInteger(player.gameTime) || player.gameTime < request.tick
        || (await optional(ownerFile)).trim() !== owner) return;
    const pending = `${receipt}.${process.pid}.pending`;
    await writeFile(pending, JSON.stringify({ ...request, safe_tick: player.gameTime }) + '\n', { mode: 0o600 });
    await rename(pending, receipt);
    throw new ObserverStop(`wtf:${request.kind}`);
  };
}
