const assert = require('node:assert/strict');
const { test } = require('node:test');

// Tick 865 and the next bite (877) from expedition-survival.d07bRq.
const dog = {
  type: 'mushroom_yorkie:mushroom_yorkie', uuid: '370c743d-bd57-472c-aa91-d1b5668d18bb',
  pos: [-1588.96, 81, 266.68], distance: 4.78, health: 9.9, recentlyHurt: false,
};
const zombie = {
  type: 'minecraft:zombie', uuid: 'f5c63136-1316-4011-8868-822cf1387ac7', id: 251, hostile: true,
  pos: [-1588.58, 79, 264.87], distance: 2.25, health: 18.06,
};
const owner = {
  gameTime: 865, position: { x: -1587.6464280131613, y: 77, z: 264.3209686951645 }, health: 20,
  onGround: true, attackStrength: 0.36, crosshair: { type: 'block', pos: [-1588, 80, 265] },
};
const observe = (gameTime, position = owner.position) =>
  ({ action: 'observe', observation: { gameTime, position } });
const sample = (...entities) => ({ action: 'get_entities', args: { radius: 24, max: 128 }, observation: { entities } });
const stop = { action: 'stop', ok: true };
const interrupt = { action: 'companion_emergency', dog: dog.uuid };
const bite = { tick: 857, pos: [-1589, 80, 266] };
const evidence = { dogUuid: dog.uuid, bites: [bite], deaths: [], surveyedStep: true, finished: true };
const start = [observe(865), sample(zombie, dog)];
const resolvePursuit = [
  observe(872, { x: -1589, y: 79, z: 266 }),
  { action: 'attack_entity', args: { entityId: zombie.id }, ok: true },
  sample({ ...zombie, health: 12.156 }, dog), interrupt, sample(dog),
];

test('d07bRq controller stops travel at the recorded tick-865 trigger', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const calls = [];
  const started = await defendCompanion(async name => {
    calls.push(name);
    if (name === 'get_entities') return { entities: [zombie, dog] };
    if (name === 'observe') return owner;
    if (name === 'get_inventory') return { slots: [] };
    return {};
  }, owner, dog.uuid);
  assert.equal(started, true);
  assert.equal(calls[1], 'stop');
});

test('d07bRq replay detector rejects the recorded refusal even if later actions save the dog', async () => {
  const { hillsideRescueVerdict } = await import('./expedition-hillside-rescue.mjs');
  const late = hillsideRescueVerdict({
    ...evidence, bites: [bite, { tick: 877, pos: [-1589, 81, 266] }],
    actions: [...start, { action: 'go_to', args: { pos: [-1587, 76, 264] } }, observe(877), stop,
      observe(884, resolvePursuit[0].observation.position), ...resolvePursuit.slice(1)],
  });
  assert.equal(late.reason, 'late travel interrupt');
  assert.equal(late.triggerTick, 865);
  assert.equal(late.firstInterruptTick, 877);
  assert.equal(late.originalDogAlive, true);
});

test('d07bRq detector requires pursuit, a timely interception upstairs, and the original dog at arrival', async () => {
  const { hillsideRescueVerdict } = await import('./expedition-hillside-rescue.mjs');
  const actions = [...start, stop, ...resolvePursuit];
  const check = (changes = {}) => hillsideRescueVerdict({ ...evidence, actions, ...changes });
  assert.equal(check().verdict, 'pass');
  assert.equal(check().interceptionTick, 872);
  assert.equal(check({ actions: [observe(865), sample(dog)] }).verdict, 'inconclusive');
  assert.equal(check({ surveyedStep: false }).verdict, 'inconclusive');
  assert.equal(check({ actions: [...actions, sample({ ...dog, uuid: 'replacement' })] }).reason,
    'original dog did not arrive alive');
  assert.equal(check({ deaths: [{ tick: 957, dog_uuid: dog.uuid }] }).reason, 'original dog did not arrive alive');
  assert.equal(check({ actions: actions.filter(row => row.action !== 'attack_entity') }).reason,
    'pursuer interception unverified');
  assert.equal(check({ actions: actions.map(row => row.observation?.gameTime === 872
    ? observe(872) : row) }).reason, 'pursuer interception unverified');
  const pursuit = { dog: dog.uuid, pursuer: zombie.uuid, targetingDog: true, tick: 855,
    distance: 2.7, dogY: 80.94, pursuerY: 79 };
  assert.equal(check({ bites: [], pursuit }).verdict, 'pass');
  const climbed = { ...zombie, pos: [-1588.53, 80.08, 265.79] };
  const firstBridgeSample = [observe(865), sample(climbed, dog), stop, ...resolvePursuit];
  assert.equal(check({ bites: [], pursuit, actions: firstBridgeSample }).verdict, 'pass');
  assert.equal(check({ bites: [], actions: firstBridgeSample }).verdict, 'inconclusive');
  assert.equal(check({ bites: [], pursuit: { ...pursuit, targetingDog: false } }).verdict, 'inconclusive');
  for (const geometry of [{ distance: 6.1 }, { distance: -1 }, { distance: undefined }, { dogY: 79.9 }, { dogY: 82.1 }]) {
    assert.equal(check({ bites: [], pursuit: { ...pursuit, ...geometry } }).verdict, 'inconclusive');
  }
  assert.equal(check({ pursuit: { ...pursuit, distance: 6.1 } }).verdict, 'pass',
    'A native bite can still establish the archived pursuit independently');
  assert.equal(check({ bites: [], pursuit, actions: [...start, { action: 'go_to', args: { pos: owner.position } },
    stop, ...resolvePursuit] }).reason, 'late travel interrupt');
  assert.equal(check({ bites: [], pursuit: { ...pursuit, pursuer: 'different zombie' } }).verdict, 'inconclusive');
  assert.equal(check({ bites: [], pursuit: { ...pursuit, tick: 824 } }).verdict, 'inconclusive');
});
