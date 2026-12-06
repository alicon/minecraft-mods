import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { STRONGHOLD_MASONRY } from './expedition-navigation.mjs';
import { canHopToward } from './expedition-unstuck.mjs';
import { observeWalk, walkProgressSample } from './walk-progress.mjs';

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

const ROCK_OR_SOIL = /^minecraft:(?:dirt|grass_block|coarse_dirt|rooted_dirt|sand|red_sand|gravel|clay|stone|cobblestone|andesite|diorite|granite|deepslate)$/;

function safe(player) {
  return player?.inWorld && player.dimension === 'minecraft:overworld' && !player.dead
    && !player.inWater && !player.onFire && player.health >= 8
    && !player.threats?.some(threat => threat.distance <= 16);
}

/** Hand off a blocked route. Renew a native lease only when it made progress. */
export function blockedWalkRecovery(action, bridge, record = () => {}) {
  let lastObstruction;
  return async (args, walked, { surveyedGoal = false, canContinue } = {}) => {
    if (!surveyedGoal) {
      const obstructionMaterial = /\bblocked by (minecraft:[a-z0-9_]+) at /.exec(walked?.reason ?? '')?.[1];
      if (!canHopToward(walked) || !(ROCK_OR_SOIL.test(obstructionMaterial) || STRONGHOLD_MASONRY.test(obstructionMaterial))) return walked;
    }
    if (!Array.isArray(args.pos) || args.pos.length !== 3 || !args.pos.every(Number.isFinite)
        || !Number.isInteger(args.maxTicks) || args.maxTicks < 1) return walked;
    const reason = surveyedGoal ? 'surveyed route goal' : walked.reason;
    const player = await action('observe');
    if (!safe(player) || !player.onGround) return walked;
    if (canContinue && !await canContinue(player)) return { ...walked, interrupted: true };
    const [x, y, z] = args.pos.map(Math.floor);
    const from = [player.position.x, player.position.y, player.position.z].map(Math.floor);
    const obstruction = `${from}:${x},${y},${z}:${reason}`;
    if (obstruction === lastObstruction) return walked;
    lastObstruction = obstruction;
    record(surveyedGoal ? 'path-surveyed' : 'path-blocked', { from, target: [x, y, z], reason });
    await action('stop');
    const stopped = await action('observe');
    if (!safe(stopped) || stopped.agent?.moveTicksLeft !== 0) return walked;
    const maxTicks = Math.min(360, 2 * args.maxTicks);
    const target = [x, y, z];
    const route = new Set();
    let position = stopped.position;
    let startedAt = performance.now();
    let status;
    for (;;) {
      const deadline = performance.now() + 4000 + 125 * maxTicks;
      let gained = false;
      let stalled = false;
      let best;
      status = undefined;
      try {
        status = await bridge('/path_to', { pos: { x, y, z }, maxTicks, allowBreak: true, allowPlace: !surveyedGoal });
        record('path-started', { status, target, reason });
        while (status.state === 'pathing' && performance.now() < deadline) {
          const observed = await action('observe');
          if (!safe(observed) || observed.agent?.moveTicksLeft > 0) break;
          const observedAt = performance.now();
          const progress = observeWalk(route, position, { position: observed.position }, target,
            observedAt, startedAt, false);
          // A normal recovery is already measured by the Rules walk that called it.
          const sample = surveyedGoal && walkProgressSample(progress, observedAt - startedAt);
          if (sample) record('walk_goal_sample', sample);
          position = observed.position;
          startedAt = observedAt;
          if (progress?.goalProgress) {
            gained ||= progress.goalProgress.gained;
            best = progress.goalProgress.best;
          }
          if (canContinue && !await canContinue(observed)) return { ...walked, interrupted: true, advanced: gained };
          if (progress?.trapped) {
            stalled = true;
            break;
          }
          status = await bridge('/path_status', {});
          if (status.state === 'pathing') await sleep(125);
        }
      } finally {
        if (!status || status.inputsHeld || status.state === 'pathing') status = await bridge('/path_cancel', {});
        assert.equal(status.inputsHeld, false, 'Baritone still owns movement after recovery');
        record('path-terminal', { status, target });
      }
      if (status.state !== 'failed' || status.reason !== 'tick_timeout' || !gained || stalled) break;
      record('path-lease-renewed', { target, best });
    }
    if (status.state !== 'arrived') return walked;
    const arrived = await action('observe');
    if (!safe(arrived)) return walked;
    // The native mover owns the exact stop distance and final arrival check.
    return await action('go_to', { ...args, maxTicks: Math.min(args.maxTicks, 20) });
  };
}
