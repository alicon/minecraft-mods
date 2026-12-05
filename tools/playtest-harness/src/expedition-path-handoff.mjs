import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { hasShelterLightingSupplies, nearbyScoutingThreat, retreatFromNearbyMob, safeToLightShelter } from './expedition-home.mjs';

const SAMPLE_MS = 60;
const LONG_PATH_BLOCKS = 24;
const CARE_SAMPLE_AGE = 40;
const LIGHT_CHECK_SPACING = 4;
const TUNNEL_DROPS = ['cobblestone', 'cobbled_deepslate', 'coal', 'raw_iron']
  .map(item => `minecraft:${item}`);

export async function craftPassageTorch(action) {
  const torch = 'minecraft:torch';
  if ((await action('craft', { item: torch, count: 4 }))?.success) return true;
  // The recipe book can be locked even though a Survival player can click
  // the ordinary 2×2 grid. Leave any pre-existing inventory work alone.
  const menu = await action('get_container');
  if (menu?.type !== 'inventory' || menu.carried || !menu.slots?.every(slot =>
    slot.section !== 'grid' && slot.section !== 'result')) return false;
  const find = ids => menu.slots.find(slot => slot.section === 'player' && ids.includes(slot.id));
  const fuel = find(['minecraft:coal', 'minecraft:charcoal']);
  const stick = find(['minecraft:stick']);
  if (!fuel || !stick) return false;
  const place = async (source, target) => {
    const picked = await action('click_slot', { slot: source.slot, action: 'left' });
    if (picked?.carried?.id !== source.id) return false;
    try {
      return Boolean(await action('click_slot', { slot: target, action: 'right' }));
    } finally {
      const current = await action('get_container');
      if (current?.carried?.id === source.id) await action('click_slot', { slot: source.slot, action: 'left' });
    }
  };
  try {
    if (!await place(fuel, 1) || !await place(stick, 3)) return false;
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await action('get_container');
      const output = current?.slots.find(slot => slot.section === 'result' && slot.id === torch);
      if (output) {
        await action('click_slot', { slot: output.slot, action: 'shift' });
        return (await action('get_inventory'))?.slots.some(slot => slot.id === torch && slot.count > 0);
      }
      await setTimeout(75);
    }
    return false;
  } finally {
    const current = await action('get_container');
    if (current?.type === 'inventory' && !current.carried) {
      for (const slot of current.slots.filter(entry => entry.section === 'grid')) {
        await action('click_slot', { slot: slot.slot, action: 'shift' });
      }
    }
  }
}

export function needsPassageLight(status, player, previous) {
  const light = status?.passage;
  if (!light || !Number.isFinite(light.blockLight) || !Number.isFinite(light.skyLight)
      || Math.max(light.blockLight, light.skyLight) > 7 || !safeToLightShelter(player)) return false;
  const { x, y, z } = status.pos;
  return !previous || Math.hypot(x - previous.x, y - previous.y, z - previous.z) >= LIGHT_CHECK_SPACING;
}

function pickupTotals(stock) {
  return Object.fromEntries(TUNNEL_DROPS.map(item => [
    item, stock.slots.filter(stack => stack.id === item).reduce((sum, stack) => sum + stack.count, 0),
  ]));
}

function immediateLightSupplies(stock) {
  return stock?.slots.some(stack => stack.count > 0 && /:(?:torch|coal|charcoal)$/.test(stack.id))
    && hasShelterLightingSupplies(stock);
}

export function boundedDojoWalk(player, pos, maxTicks, { blocked = false } = {}) {
  if (!player?.inWorld || player.dimension !== 'minecraft:overworld' || !player.onGround
      || !Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isFinite)
      || !Number.isSafeInteger(maxTicks) || maxTicks < 1) return null;
  const { x, y, z } = player.position;
  const horizontal = Math.hypot(pos[0] - x, pos[2] - z);
  const elevation = Math.abs(pos[1] - y);
  const hardRoute = horizontal >= LONG_PATH_BLOCKS || horizontal >= 8 && elevation >= 4;
  const stalledRoute = blocked && (horizontal >= 4 || elevation >= 2);
  if (!hardRoute && !stalledRoute) return null;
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
    visited = [], rejectedSteps = new Set(), companion, defend, allowTerrainChanges = false, lightPassage,
  } = {}) {
    let player = await settleInputs();
    if (!safe(player)) return { arrived: false, reason: 'unsafe_path_start' };
    const distance = Math.hypot(pos[0] + 0.5 - player.position.x, pos[1] - player.position.y,
      pos[2] + 0.5 - player.position.z);
    let travellingDog;
    if (distance > LONG_PATH_BLOCKS || allowTerrainChanges) {
      const care = await latestCare(player, companion);
      if (companion || care) {
        report?.('path-care', { distance, care });
        if (!care?.following || care.staying || care.needsFood || !Number.isFinite(care.distance)
            || care.distance > care.followLimit) return { arrived: false, reason: 'companion_needs_care' };
        travellingDog = care.dog;
      }
    }

    const initialStock = lightPassage && await action('get_inventory');
    const haul = initialStock?.slots && pickupTotals(initialStock);
    const peak = { ...haul };
    const countPickups = stock => {
      if (!haul || !stock?.slots) return;
      const totals = pickupTotals(stock);
      for (const item of TUNNEL_DROPS) peak[item] = Math.max(peak[item], totals[item]);
    };
    const deadline = performance.now() + 4000 + 200 * maxTicks;
    let remaining = maxTicks;
    let status;
    let mayOwnPath = false;
    let lastLightCheck;
    try {
      while (remaining > 0 && performance.now() < deadline) {
        if (!safe(player) || nearbyScoutingThreat(player)) return { arrived: false, reason: 'unsafe_path_start' };
        mayOwnPath = true;
        status = await bridge('path_to', { pos: { x: pos[0], y: pos[1], z: pos[2] },
          allowBreak: allowTerrainChanges, allowPlace: allowTerrainChanges, maxTicks: remaining });
        report?.('path-started', { status, target: pos, remaining });
        let estimated = false;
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
          if (status.state !== 'pathing') continue;
          if (!estimated && Number.isFinite(status.estimatedTicksRemaining)) {
            report?.('path-estimate', { target: pos, ticks: status.estimatedTicksRemaining });
            estimated = true;
          }
          if (lightPassage && needsPassageLight(status, player, lastLightCheck)) {
            lastLightCheck = status.pos;
            const stock = await action('get_inventory');
            countPickups(stock);
            if (immediateLightSupplies(stock)) {
              status = await bridge('path_cancel');
              assertReleased(status);
              mayOwnPath = false;
              remaining -= Math.max(1, status.ticks);
              player = await settleInputs();
              if (travellingDog && !await regroup(player, travellingDog)) {
                return { arrived: false, reason: 'companion_did_not_regroup' };
              }
              const light = safeToLightShelter(player) && await lightPassage();
              if (light) report?.('path-lit-passage', { light, dog: travellingDog ?? null });
              player = await settleInputs();
              break;
            }
          }
          await setTimeout(SAMPLE_MS);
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
        if (haul) {
          countPickups(await action('get_inventory'));
          report?.('path-resource-haul', {
            collectedAtLeast: Object.fromEntries(TUNNEL_DROPS.map(item => [item, peak[item] - haul[item]])),
          });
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
