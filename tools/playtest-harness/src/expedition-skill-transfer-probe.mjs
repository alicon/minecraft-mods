import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { starterWoodCounter, WOOD_LOGS } from './expedition-home.mjs';
import { dryWaypoint, hasDrySupport } from './expedition-navigation.mjs';
import { openSkillMailbox } from './expedition-skills.mjs';

const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const OPEN = /^(?:minecraft:)?(?:air|cave_air|void_air|short_grass|tall_grass)$/;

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
  const request = join(report, 'skill-transfer-target.json');
  await writeFile(request + '.pending', JSON.stringify(target), { mode: 0o600 });
  await rename(request + '.pending', request);
  const verified = join(report, 'native-skill-transfer-target');
  let accepted = false;
  for (let i = 0; i < 40 && !accepted; i++) {
    accepted = await readFile(verified, 'utf8').then(line => line === 'verified', () => false);
    if (!accepted) await wait(50);
  }
  assert.ok(accepted, 'Native server did not verify the selected natural log');

  const boundary = await openSkillMailbox(report, record);
  const api = join(report, 'skill-api');
  async function invoke(name, [x, y, z]) {
    const handle = randomUUID().replaceAll('-', '');
    await writeFile(join(api, 'requests', handle), JSON.stringify({ at: Date.now(), name, args: { x, y, z } }), { mode: 0o600 });
    assert.equal(await boundary(action), true, 'The native mailbox did not execute the request');
    const status = JSON.parse(await readFile(join(api, 'statuses', handle), 'utf8'));
    assert.equal(status.state, 'succeeded', status.error || `${name} did not succeed`);
    return status.result;
  }
  assert.equal((await invoke('go_to', feet)).arrived, true);
  const landing = await action('observe');
  assert.ok(landing?.onGround && Math.hypot(landing.position.x - origin.position.x,
    landing.position.z - origin.position.z) >= 1, 'The walk did not physically reach new dry footing');
  const mined = await invoke('mine_block', target);
  assert.ok(mined.broken && woodBlock(mined.block), 'The bridge did not confirm a newly broken log');
  for (let i = 0; i < 30; i++) {
    if (carriedWood(await action('get_inventory')) >= 4) return;
    await wait(80);
  }
  throw new Error('The log was cut but did not reach the Survival inventory');
}

function woodBlock(block) {
  return typeof block === 'string' && block.endsWith('_log');
}
