const test = require('node:test');
const assert = require('node:assert/strict');

test('parkour prioritizes completion and penalizes time and falls', async () => {
  const { parkourScore } = await import('./dojo-parkour.mjs');
  const run = { cleared: 7, falls: 1, ticks: 500, completed: true };
  assert.ok(parkourScore(run, 7) > parkourScore({ ...run, cleared: 6, completed: false }, 7));
  assert.ok(parkourScore(run, 7) > parkourScore({ ...run, falls: 2 }, 7));
  assert.ok(parkourScore(run, 7) > parkourScore({ ...run, ticks: 600 }, 7));
});

test('parkour sprints into the lip, jumps once, and brakes on the landing', async () => {
  const { parkourPulse } = await import('./dojo-parkour.mjs');
  const { AGILITY } = await import('./expedition-agility.mjs');
  const station = { kind: 'sprint', launch: [5.5, 280, 0.5], land: [11.5, 280, 0.5] };
  const pulse = (x, onGround = true) => parkourPulse({ position: { x, y: 280, z: 0.5 }, onGround }, station, AGILITY).gait;
  assert.equal(pulse(4).sprint, true);
  assert.equal(pulse(4).jump, false);
  assert.equal(pulse(5.8).jump, true);
  assert.equal(pulse(7, false).jump, undefined);
  assert.equal(pulse(11.1, false).back, true);
});

test('shared steering faces the travel direction for jumps and natural walks', async () => {
  const { steerToward, faceTravel } = await import('./expedition-agility.mjs');
  const actions = [];
  const action = (name, args) => actions.push({ name, args });
  const pose = { yaw: 0, position: { x: 0, z: 0 } };
  const target = { x: 3, z: 0 };
  await faceTravel(action, pose, target, 4);
  assert.ok(actions.length > 1);
  assert.deepEqual(actions.at(-1).args, { yaw: -90, pitch: 4 });
  await steerToward(action, pose, target, { jump: true });
  assert.deepEqual(actions.at(-1).args, { forward: true, yaw: -90, ticks: 4, jump: true });
});

test('a corner approach keeps travelling past the launch block center', async () => {
  const { parkourPulse } = await import('./dojo-parkour.mjs');
  const { AGILITY } = await import('./expedition-agility.mjs');
  const corner = { kind: 'corner', launch: [5.5, 280, 0.5], land: [8.5, 280, 1.5] };
  const pulse = x => parkourPulse({ position: { x, y: 280, z: 0.5 }, onGround: true }, corner, AGILITY);
  assert.ok(pulse(5.6).target.x > 5.6);
  assert.equal(pulse(5.6).target.z, 0.5);
  assert.equal(pulse(5.8).target.z, 1.5);
  assert.equal(pulse(5.8).gait.jump, true);
});
