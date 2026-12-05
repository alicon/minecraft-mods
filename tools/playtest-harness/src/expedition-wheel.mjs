import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const requestName = 'watcher-wheel.json';
export const grantName = 'watcher-wheel-granted.json';
export const bridgeName = 'bridge.json';
// Not a limit on what the watcher may do: only how long a silent watcher (crashed, offline) holds the wheel.
const HEARTBEAT_MS = 30_000;

/** Let the live watcher open its own session on this run's loopback bridge. */
export async function shareBridge(report, port, token) {
  const pending = join(report, `.${bridgeName}.${process.pid}`);
  await writeFile(pending, JSON.stringify({ port, token }), { mode: 0o600 });
  await rename(pending, join(report, bridgeName));
}

async function current(path, now) {
  try {
    const request = JSON.parse(await readFile(path, 'utf8'));
    return now() - Date.parse(request?.at) <= HEARTBEAT_MS ? request : null;
  } catch {
    return null;
  }
}

/**
 * The rules are muscle memory; the live watcher (tools/mushroom-watcher) is the prefrontal cortex. Whenever it
 * asks for the wheel, the controller yields between actions, pauses, and waits until the watcher hands back or
 * stops checking in. The watcher drives with the same bridge tools as the controller, with no restrictions.
 */
export function watcherWheel(report, { now = Date.now, wait = sleep, log = row => console.log(JSON.stringify(row)) } = {}) {
  const request = join(report, requestName);
  const grant = join(report, grantName);
  return async function yieldIfAsked() {
    let asked = await current(request, now);
    if (!asked) return false;
    const started = now();
    await writeFile(grant, JSON.stringify({ at: new Date(started).toISOString(), id: asked.id ?? null }), { mode: 0o600 });
    log({ at: new Date(started).toISOString(), action: 'watcher_wheel', state: 'yielded',
      intent: String(asked.intent ?? '').slice(0, 300) });
    while (asked) {
      await wait(500);
      asked = await current(request, now);
    }
    await unlink(grant).catch(() => {});
    await unlink(request).catch(() => {});
    log({ at: new Date(now()).toISOString(), action: 'watcher_wheel', state: 'resumed',
      seconds: Math.round((now() - started) / 1000) });
    return true;
  };
}
