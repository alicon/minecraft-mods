import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { nearbyScoutingThreat, retreatFromNearbyMob } from './expedition-home.mjs';

const SAMPLE_MS = 60;
const LONG_PATH_BLOCKS = 24;
const CARE_SAMPLE_AGE = 40;

export function boundedDojoWalk(player, pos, maxTicks) {
  if (!player?.inWorld || player.dimension !== 'minecraft:overworld' || !player.onGround
      || !Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isFinite)
      || !Number.isSafeInteger(maxTicks) || maxTicks < 1) return null;
  const { x, y, z } = player.position;
  const horizontal = Math.hypot(pos[0] - x, pos[2] - z);
  const elevation = Math.abs(pos[1] - y);
  if (horizontal < LONG_PATH_BLOCKS && (horizontal < 8 || elevation < 4)) return null;
  const ticks = Math.min(360, Math.max(maxTicks, Math.ceil(20 + 5 * horizontal + 6 * elevation)));
  return { pos: pos.map(Math.floor), maxTicks: ticks };
}

export function createScoutingPath({ port, expectedSave, action, careFile, report }) {
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const base = `http://127.0.0.1:${port}`;

  async function bridge(command, payload = {}) {
    const response = await fetch(`${base}/${command}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedSave, ...payload }),
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
    });
    const body = await response.json();
    assert.ok(response.ok && body.ok, `Expedition ${command} failed: ${body.error ?? response.status}`);
    return body;
  }

  async function settleInputs() {
    await action('stop');
    const player = await action('observe');
    assert.equal(player?.agent?.moveTicksLeft, 0, 'The native agent still owns movement after stop');
    return player;
  }

  async function latestCare(player, dog) {
    const sample = await readFile(careFile, 'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    return sample?.dog && (!dog || sample.dog === dog) && sample.dimension === player.dimension
      && sample.tick <= player.gameTime + 2 && player.gameTime - sample.tick <= CARE_SAMPLE_AGE
      ? sample : null;
  }

  async function regroup(player, dog) {
    const firstTick = player.gameTime;
    const deadline = performance.now() + 15_000;
    let patience = null;
    while (performance.now() < deadline && safe(player) && !nearbyScoutingThreat(player)) {
      const latest = await latestCare(player, dog);
      patience ??= latest?.followGraceTicks;
      if (latest?.following && !latest.staying && Number.isFinite(latest.distance)
          && latest.distance <= latest.followLimit) {
        report?.('path-regrouped', { dog, distance: latest.distance, limit: latest.followLimit });
        return true;
      }
      if (patience != null && player.gameTime - firstTick >= patience) break;
      await setTimeout(250);
      player = await action('observe');
    }
    return false;
  }

  return async function walk(pos, maxTicks, {
    visited = [], rejectedSteps = new Set(), companion, defend, allowTerrainChanges = false,
  } = {}) {
    let player = await settleInputs();
    if (!safe(player)) return { arrived: false, reason: 'unsafe_path_start' };
    const distance = Math.hypot(pos[0] + 0.5 - player.position.x, pos[1] - player.position.y,
      pos[2] + 0.5 - player.position.z);
    let travellingDog;
    if (distance > LONG_PATH_BLOCKS) {
      const care = await latestCare(player, companion);
      if (companion || care) {
        report?.('path-care', { distance, care });
        if (!care?.following || care.staying || care.needsFood || !Number.isFinite(care.distance)
            || care.distance > care.followLimit) return { arrived: false, reason: 'companion_needs_care' };
        travellingDog = care.dog;
      }
    }

    const deadline = performance.now() + 4000 + 200 * maxTicks;
    let remaining = maxTicks;
    let status;
    let mayOwnPath = false;
    try {
      while (remaining > 0 && performance.now() < deadline) {
        if (!safe(player) || nearbyScoutingThreat(player)) return { arrived: false, reason: 'unsafe_path_start' };
        mayOwnPath = true;
        status = await bridge('path_to', { pos: { x: pos[0], y: pos[1], z: pos[2] },
          allowBreak: allowTerrainChanges, allowPlace: allowTerrainChanges, maxTicks: remaining });
        report?.('path-started', { status, target: pos, remaining });
        while (status.state === 'pathing' && performance.now() < deadline) {
          player = await action('observe');
          const threat = player && nearbyScoutingThreat(player);
          if (!safe(player) || threat || player.agent?.moveTicksLeft !== 0) {
            status = await bridge('path_cancel');
            assertReleased(status);
            mayOwnPath = false;
            remaining -= Math.max(1, status.ticks);
            report?.('path-interrupted', { status, detectedTick: player?.gameTime, threat: threat?.type });
            player = await settleInputs();
            if (!safe(player) || !threat) return { arrived: false, reason: 'path_interrupted' };
            if (!await defend?.(player)) await retreatFromNearbyMob(action, player, visited, rejectedSteps);
            do {
              await setTimeout(SAMPLE_MS);
              player = await action('observe');
            } while (safe(player) && nearbyScoutingThreat(player) && performance.now() < deadline);
            player = await settleInputs();
            break;
          }
          status = await bridge('path_status');
          if (status.state === 'pathing') await setTimeout(SAMPLE_MS);
        }
        if (status.state === 'pathing') return { arrived: false, reason: 'path_wall_timeout' };
        if (!mayOwnPath) continue;
        assertReleased(status);
        mayOwnPath = false;
        player = await settleInputs();
        const position = [status.pos.x, status.pos.y, status.pos.z];
        report?.('path-terminal', { status, agent: player.agent });
        if (status.state !== 'arrived') return { arrived: false, reason: status.reason, position };
        if (travellingDog && !await regroup(player, travellingDog)) {
          return { arrived: false, reason: 'companion_did_not_regroup' };
        }
        return { arrived: true, position };
      }
      return { arrived: false, reason: 'path_budget_exhausted' };
    } finally {
      if (mayOwnPath) {
        const stopped = await bridge('path_cancel');
        assertReleased(stopped);
        await settleInputs();
      }
    }
  };
}

function safe(player) {
  return player?.inWorld && !player.dead && !player.inWater && !player.onFire && player.health >= 8;
}

function assertReleased(status) {
  assert.ok(status.state !== 'pathing' && status.inputsHeld === false,
    'Baritone still owns native input after the path handoff');
}
