import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const requestName = 'watcher-wheel.json';
export const grantName = 'watcher-wheel-granted.json';
export const bridgeName = 'bridge.json';
const HEARTBEAT_MS = 30_000;
const MAX_WHEEL_MS = 45_000;
const controllerWheel = new AsyncLocalStorage();

export const withControllerWheel = (reason, work) => controllerWheel.run(reason, work);
export const controllerWheelReason = () => controllerWheel.getStore();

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
 * A player finishes the bite before reaching for another item. The watcher can hand back mid-use (a 32-tick eat), and
 * the bridge keeps holding use on whatever is in hand, so the controller waits for the held use to end before it acts
 * (5gnMeW: the wheel timed out with useTicksLeft 19 on cooked beef, the refuge swapped a water bucket into that hand,
 * the held use poured it on the end stone, and hold() asserted water_bucket against an empty bucket).
 */
export async function letHeldUseFinish(observe, { wait = sleep, maxPolls = 40 } = {}) {
  for (let poll = 0; poll < maxPolls; poll++) {
    if (!((await observe())?.agent?.useTicksLeft > 0)) return poll;
    await wait(50);
  }
  return maxPolls;
}

/**
 * The rules are muscle memory; the live watcher (tools/mushroom-watcher) is the prefrontal cortex. Whenever it
 * asks for the wheel, the controller yields at a safe handoff until handback, a stale heartbeat, or the time limit.
 * The watcher drives with the same bridge tools as the controller, with no restrictions.
 */
export function watcherWheel(report, { now = Date.now, wait = sleep, log = row => console.log(JSON.stringify(row)) } = {}) {
  const request = join(report, requestName);
  const grant = join(report, grantName);
  let declinedRequest;
  return async function yieldIfAsked() {
    let asked = await current(request, now);
    if (!asked) return false;
    const id = asked.id ?? asked.at;
    if (id === declinedRequest) return false;
    const reason = controllerWheelReason();
    if (reason) {
      // Heartbeats carry the same plan. Require a fresh request after the player changes position.
      declinedRequest = id;
      log({ at: new Date(now()).toISOString(), action: 'watcher_wheel', state: 'declined', reason });
      return false;
    }
    const started = now();
    await writeFile(grant, JSON.stringify({ at: new Date(started).toISOString(), id: asked.id ?? null }), { mode: 0o600 });
    log({ at: new Date(started).toISOString(), action: 'watcher_wheel', state: 'yielded',
      intent: String(asked.intent ?? '').slice(0, 300) });
    while (asked && now() - started < MAX_WHEEL_MS) {
      await wait(500);
      asked = await current(request, now);
    }
    await unlink(grant).catch(() => {});
    await unlink(request).catch(() => {});
    log({ at: new Date(now()).toISOString(), action: 'watcher_wheel', state: 'resumed',
      seconds: Math.round((now() - started) / 1000), ...(asked ? { reason: 'time_limit' } : {}) });
    return true;
  };
}
