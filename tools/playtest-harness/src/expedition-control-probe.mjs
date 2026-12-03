import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import { assistedAction } from './expedition-assisted-controller.mjs';

assert.equal(process.env.MUSHROOM_EXPEDITION_CONTROL_PROBE, '1', 'Use the disposable controls fixture');
const report = process.env.MUSHROOM_ASSISTED_REPORT;
const owner = await assistedAction('observe');
assert.ok(owner.inWorld && owner.onGround && !owner.dead);
const origin = Object.values(owner.position).map(Math.floor);
const turns = [];
for (const yaw of [0, 175, -15, 155, 180]) {
  const started = performance.now();
  const result = await assistedAction('look', { yaw, pitch: 0 });
  assert.ok(Math.abs(((result.yaw - yaw + 540) % 360) - 180) < 0.01);
  turns.push({ yaw, ms: Math.round(performance.now() - started) });
}

const cover = [origin[0] + 3, origin[1], origin[2]];
assert.equal((await assistedAction('cover_retreat', { pos: cover, exposureTicks: 70 })).state, 'armed');
await writeFile(join(report, 'controls-probe-fireball'), '');
const samples = [];
for (let poll = 0; poll < 55; poll++) {
  const pose = await assistedAction('observe');
  samples.push({ tick: pose.gameTime, position: pose.position, health: pose.health, cover: pose.agent.coverRetreat });
  if (['arrived', 'blocked'].includes(pose.agent.coverRetreat.state)) break;
  await setTimeout(45);
}
await writeFile(join(report, 'controls-probe-result.json'), JSON.stringify({ turns, samples }, null, 2));
assert.ok(turns.filter(turn => turn.ms < 500).length >= 4, JSON.stringify(turns));
const started = samples.find(sample => sample.cover.state === 'retreating');
assert.ok(started, 'The client did not start its own retreat');
assert.equal(started.cover.trigger, 'incoming_fireball');
assert.equal(started.health, owner.health, 'The client waited for a hit before retreating');
assert.equal(samples.at(-1).cover.state, 'arrived', 'The client did not reach the cover waypoint');
assert.equal(samples.at(-1).health, owner.health, 'The fireball hit before the player reached cover');

process.exit(0);
