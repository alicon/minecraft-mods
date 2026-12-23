import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { starterWoodCounter, strongholdFeet, WOOD_LOGS } from './expedition-home.mjs';
import { dryWaypoint, hasDrySupport, pickupNeighbors } from './expedition-navigation.mjs';
import { openSkillMailbox } from './expedition-skills.mjs';

const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const OPEN = /^(?:minecraft:)?(?:air|cave_air|void_air|short_grass|tall_grass)$/;

async function waitForNative(report, file) {
  for (let i = 0; i < 40; i++) {
    if (await readFile(join(report, file), 'utf8').then(line => line === 'verified', () => false)) return;
    await wait(50);
  }
  throw new Error(`The server did not verify ${file}`);
}

async function notifyNative(report, file, value) {
  const path = join(report, file);
  await writeFile(path + '.pending', JSON.stringify(value), { mode: 0o600 });
  await rename(path + '.pending', path);
}

async function itemDrops(action) {
  const drops = await action('get_entities', { type: 'item', radius: 9, max: 64 });
  assert.ok(Array.isArray(drops?.entities), 'The bridge did not observe nearby drops');
  return drops.entities;
}

async function findPickupWalk(action, player, drop) {
  const here = strongholdFeet(player);
  const [x, y, z] = drop.pos.map(Math.floor);
  const survey = await action('get_blocks', { center: here, size: [13, 9, 13], format: 'json' });
  assert.ok(Array.isArray(survey?.cells) && !survey.stats?.unloadedChunks, 'The pickup survey has missing chunks');
  const destinations = [];
  for (let feetY = y; drop.pos[1] - feetY < 2.3; feetY--) {
    destinations.push([x, feetY, z], ...pickupNeighbors([x, feetY, z], drop.pos));
  }
  const distance = ([px, py, pz]) => Math.hypot(px + 0.5 - drop.pos[0], py - drop.pos[1], pz + 0.5 - drop.pos[2]);
  return destinations.sort((a, b) => distance(a) - distance(b)).find(step => String(step) !== String(here)
    && dryWaypoint(survey.cells, here, [], undefined, undefined, undefined, undefined, [step],
      { longDryRoute: true, survey }));
}

async function findTimberWalk(action, player) {
  const { x, y, z } = player.position;
  const center = [x, y, z].map(Math.floor);
  const survey = await action('get_blocks', { center, size: [21, 9, 21], format: 'json' });
  assert.ok(Array.isArray(survey?.cells) && !survey.stats?.unloadedChunks, 'The timber survey has missing chunks');
  const cells = new Map(survey.cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const clear = key => !cells.has(key) || OPEN.test(cells.get(key));
  const wood = new Set(WOOD_LOGS.map(log => `minecraft:${log}`));
  const candidates = [];
  for (const { x: tx, y: ty, z: tz, b } of survey.cells) {
    if (!wood.has(b) || Math.hypot(tx + 0.5 - x, ty - y, tz + 0.5 - z) > 10) continue;
    for (const [dx, dz] of SIDES) {
      // A head-height log avoids grass occluding the lowest log's near face.
      const sx = tx + dx, sy = ty - 1, sz = tz + dz;
      const distance = Math.hypot(sx + 0.5 - x, sy - y, sz + 0.5 - z);
      if (distance < 1.25 || Math.abs(y - sy) > 3 || !hasDrySupport(cells.get(`${sx},${sy - 1},${sz}`))) continue;
      if (!clear(`${sx},${sy},${sz}`) || !clear(`${sx},${sy + 1},${sz}`)) continue;
      candidates.push({ target: [tx, ty, tz], feet: [sx, sy, sz], distance });
    }
  }
  const route = candidates.sort((a, b) => a.distance - b.distance).find(({ feet }) =>
    dryWaypoint(survey.cells, center, [], undefined, undefined, undefined, undefined, [feet],
      { longDryRoute: true, survey }));
  assert.ok(route, 'No nearby natural log has a distinct reachable dry waypoint');
  return route;
}

export async function runSkillTransferProbe(action, report, record, objective) {
  const origin = await action('observe');
  assert.ok(origin?.inWorld && !origin.dead && origin.onGround && !origin.inWater, 'Expected a dry Survival start');
  const carriedWood = starterWoodCounter(objective);
  assert.equal(carriedWood(await action('get_inventory')), 0, 'The run started with wood');
  const { target, feet } = await findTimberWalk(action, origin);
  await notifyNative(report, 'skill-transfer-target.json', target);
  await waitForNative(report, 'native-skill-transfer-target');

  const boundary = await openSkillMailbox(report, record);
  const api = join(report, 'skill-api');
  async function invoke(name, [x, y, z]) {
    const handle = randomUUID().replaceAll('-', '');
    await writeFile(join(api, 'requests', handle), JSON.stringify({ at: Date.now(), name, args: { x, y, z } }), { mode: 0o600 });
    assert.equal(await boundary(action), true, 'The native mailbox did not execute the request');
    const status = JSON.parse(await readFile(join(api, 'statuses', handle), 'utf8'));
    assert.equal(status.state, 'succeeded', status.error || `${name} did not succeed`);
    return { ...status.result, handle };
  }
  assert.equal((await invoke('go_to', feet)).arrived, true);
  const landing = await action('observe');
  assert.ok(landing?.onGround && Math.hypot(landing.position.x - origin.position.x,
    landing.position.z - origin.position.z) >= 1, 'The walk did not physically reach new dry footing');
  const prior = new Set((await itemDrops(action)).map(drop => drop.id));
  const mined = await invoke('mine_block', target);
  assert.ok(mined.broken && woodBlock(mined.block), 'The bridge did not confirm a newly broken log');
  let drop;
  for (let i = 0; i < 12 && !drop; i++) {
    const drops = (await itemDrops(action)).filter(item => item.item?.id === mined.block
      && !prior.has(item.id) && item.pos?.length === 3
      && Math.hypot(...item.pos.map((value, axis) => value - target[axis] - 0.5)) < 2.5);
    assert.ok(drops.length <= 1, 'Could not distinguish the cut log from another nearby drop');
    [drop] = drops;
    if (!drop) await wait(80);
  }
  assert.ok(Number.isSafeInteger(drop?.id), 'No fresh matching drop from the cut log');
  await notifyNative(report, 'skill-transfer-drop.json', drop.id);
  await waitForNative(report, 'native-skill-transfer-drop');

  const matchingWood = inventory => (inventory?.slots ?? []).reduce((count, stack) =>
    count + (stack.id === mined.block ? stack.count : 0), 0);
  const before = matchingWood(await action('get_inventory'));
  assert.equal(before, 0, 'The cut log was already carried before the pickup walk');
  const current = (await itemDrops(action)).find(item => item.id === drop.id);
  assert.ok(current, 'The cut log disappeared before the pickup walk');
  const pickupFeet = await findPickupWalk(action, landing, current);
  assert.ok(pickupFeet, 'No distinct dry pickup waypoint for the cut log');
  const walk = await invoke('go_to', pickupFeet);
  assert.equal(walk.arrived, true);
  for (let i = 0; i < 30; i++) {
    const inventory = await action('get_inventory');
    const after = matchingWood(inventory);
    if (after === before + 1 && !(await itemDrops(action)).some(item => item.id === drop.id)) {
      record('starter_wood_pickup', { cut: mined.handle, walk: walk.handle, drop: drop.id, item: mined.block, before, after });
      assert.equal(carriedWood(inventory), 4, 'Expected one newly carried log');
      return;
    }
    await wait(80);
  }
  throw new Error('The pickup walk did not collect the matching cut log');
}

function woodBlock(block) {
  return typeof block === 'string' && block.endsWith('_log');
}
