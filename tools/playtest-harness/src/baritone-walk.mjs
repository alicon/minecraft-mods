import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { canHopToward } from './expedition-unstuck.mjs';

/** Connect to the disposable world's local path bridge. */
export function baritoneClient(save, port = process.env.MUSHROOM_EXPEDITION_BARITONE_PORT) {
  const number = Number(port);
  assert.ok(Number.isInteger(number) && number >= 1024 && number <= 65535,
    'Set MUSHROOM_EXPEDITION_BARITONE_PORT to the path bridge port');
  return async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${number}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedSave: save, ...body }), redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const result = await response.json();
    assert.ok(response.ok && result.ok, `Baritone ${path} failed: ${result.error ?? response.status}`);
    return result;
  };
}

const ROCK_OR_SOIL = /\bblocked by minecraft:(?:dirt|grass_block|coarse_dirt|rooted_dirt|sand|red_sand|gravel|clay|stone|cobblestone|andesite|diorite|granite|deepslate) at /;

function safe(player) {
  return player?.inWorld && player.dimension === 'minecraft:overworld' && !player.dead
    && !player.inWater && !player.onFire && player.health >= 8
    && !player.threats?.some(threat => threat.distance <= 16);
}

/** Use the route thresholds tested by the dojo before falling back to ordinary walking. */
export function dojoTerrainPlan(player, { pos, maxTicks }) {
  if (!safe(player) || !player.onGround || !Array.isArray(pos) || pos.length !== 3
      || !pos.every(Number.isFinite) || !Number.isSafeInteger(maxTicks) || maxTicks < 1) return null;
  const { x, y, z } = player.position;
  const distance = Math.hypot(pos[0] - x, pos[2] - z);
  const climb = Math.abs(pos[1] - y);
  if (distance < 24 && (distance < 8 || climb < 4)) return null;
  return Math.min(360, Math.max(maxTicks, Math.ceil(20 + 5 * distance + 6 * climb)));
}

/** Let Baritone try one blocked route, then return control to the ordinary mover. */
export function blockedWalkRecovery(action, bridge, record = () => {}) {
  let lastObstruction;
  return async (args, walked, plannedTicks) => {
    if (!plannedTicks && (!canHopToward(walked) || !ROCK_OR_SOIL.test(walked.reason)
        || !Array.isArray(args.pos) || args.pos.length !== 3 || !args.pos.every(Number.isFinite)
        || !Number.isInteger(args.maxTicks) || args.maxTicks < 1)) return walked;
    const player = await action('observe');
    if (!safe(player) || !player.onGround) return walked;
    const [x, y, z] = args.pos.map(Math.floor);
    const from = [player.position.x, player.position.y, player.position.z].map(Math.floor);
    const reason = plannedTicks ? 'Dojo route thresholds' : walked.reason;
    const obstruction = `${from}:${x},${y},${z}:${reason}`;
    if (obstruction === lastObstruction) return walked;
    lastObstruction = obstruction;
    record(plannedTicks ? 'path-terrain' : 'path-blocked', { from, target: [x, y, z], reason });
    await action('stop');
    const stopped = await action('observe');
    if (!safe(stopped) || stopped.agent?.moveTicksLeft !== 0) return walked;
    const maxTicks = plannedTicks ?? Math.min(360, 2 * args.maxTicks);
    const deadline = performance.now() + 4000 + 125 * maxTicks;
    let status;
    try {
      status = await bridge('/path_to', { pos: { x, y, z }, maxTicks, allowBreak: true, allowPlace: true });
      record('path-started', { status, target: [x, y, z], reason });
      while (status.state === 'pathing' && performance.now() < deadline) {
        const observed = await action('observe');
        if (!safe(observed) || observed.agent?.moveTicksLeft > 0) break;
        status = await bridge('/path_status', {});
        if (status.state === 'pathing') await sleep(125);
      }
    } finally {
      if (!status || status.inputsHeld || status.state === 'pathing') status = await bridge('/path_cancel', {});
      assert.equal(status.inputsHeld, false, 'Baritone still owns movement after recovery');
      record('path-terminal', { status, target: [x, y, z] });
    }
    if (status.state !== 'arrived') return walked;
    const arrived = await action('observe');
    if (!safe(arrived)) return walked;
    // The native mover owns the exact stop distance and final arrival check.
    return await action('go_to', { ...args, maxTicks: Math.min(args.maxTicks, 20) });
  };
}
