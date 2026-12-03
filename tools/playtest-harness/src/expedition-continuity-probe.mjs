import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { assistedAction as play } from './expedition-assisted-controller.mjs';

assert.equal(process.env.MUSHROOM_EXPEDITION_CONTINUITY_PROBE, '1');
const report = process.env.MUSHROOM_ASSISTED_REPORT;
const marker = join(report, 'continuity-probe-driver');
const first = await writeFile(marker, String(process.pid), { flag: 'wx' }).then(() => true, error => {
  if (error.code !== 'EEXIST') throw error;
  return false;
});
const original = await play('observe');
assert.equal(original.dimension, 'minecraft:the_nether');
assert.ok(original.inWorld && !original.dead);
if (first) process.exit(7);

const prior = await readFile(marker, 'utf8');
assert.notEqual(prior, String(process.pid));
await writeFile(join(report, 'continuity-probe-deaths'), '');
let respawned;
for (let attempt = 0; attempt < 90; attempt++) {
  await setTimeout(300);
  const pose = await play('observe');
  if (pose.inWorld && !pose.dead && pose.dimension === 'minecraft:overworld') {
    respawned = pose;
    break;
  }
}
assert.ok(respawned, 'The owner did not respawn in the same world');
assert.equal(await readFile(join(report, 'continuity-probe-result'), 'utf8'), 'owner_dead=true,companion_dead=true');
const look = await play('look', { yaw: 90, pitch: 0 });
assert.ok(Number.isFinite(look.yaw), 'The driver could not control the respawned owner');
await writeFile(join(report, 'continuity-probe-verified.json'), JSON.stringify({
  restartedDriver: true, respawned: respawned.position, health: respawned.health, tookInput: true,
}));
await writeFile(join(report, 'assisted-stop-request'), '');
await setTimeout(6000);
