const assert = require('node:assert/strict');
const test = require('node:test');

function owner(gameTime, x, y, z, extra = {}) {
  return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
    position: { x, y, z }, health: 20, gameTime, ...extra };
}

function dog(distance, pos, extra = {}) {
  return { uuid: 'mushroom', distance, pos, health: 12, sitting: false, sleeping: false, ...extra };
}

async function rig(afterBackStep) {
  const { createCompanionTether } = await import('./expedition-companion-tether.mjs');
  let time = 0;
  let player;
  let pet;
  const calls = [];
  const states = [];
  const beforeTravel = createCompanionTether(async (name, args) => {
    if (name === 'get_entities') return { entities: pet ? [pet] : [] };
    if (name === 'observe') return player;
    calls.push({ name, args, time });
    if (name === 'go_to' && afterBackStep) pet = afterBackStep;
  }, async (uuid, at, trail) => {
    calls.push({ name: 'regroup', uuid, at, trail, time });
    return dog(5, at);
  }, (event, { state }) => {
    assert.equal(event, 'companion_tether');
    states.push(state);
  }, { now: () => time, wait: async ms => { time += ms; } });
  return {
    calls, states,
    async sample(nextPlayer, nextDog) {
      player = nextPlayer;
      pet = nextDog;
      await beforeTravel(player, 'mushroom');
    },
  };
}

test('the recorded stronghold drop stops the next outbound walk and retraces the previous step', async () => {
  const lowerDip = [-1801.1, 78, -526.38];
  const { sample, calls, states } = await rig(dog(7.5, [-1802, 84, -529]));
  await sample(owner(275, -1797.47, 86, -535.45), dog(11.85, [-1804.5, 81.33, -527.13]));
  await sample(owner(282, -1798.30, 86, -535.51), dog(11.02, [-1803.26, 81.69, -526.66]));
  await sample(owner(313, -1798.50, 87, -540.31), dog(16.79, lowerDip));

  assert.deepEqual(calls, [
    { name: 'stop', args: undefined, time: 0 },
    { name: 'go_to', args: { pos: [-1799, 86, -536], stopDistance: 0.4, maxTicks: 30 }, time: 0 },
  ]);
  assert.deepEqual(states, ['hold', 'regrouped']);
});

test('after ten seconds apart on flat ground, call the existing regroup route', async () => {
  const { sample, calls, states } = await rig();
  await sample(owner(200, 0.5, 64, 0.5), dog(9, [-8.5, 64, 0.5]));
  await sample(owner(238, 5.5, 64, 0.5), dog(14, [-8.5, 64, 0.5], { health: 9.9 }));

  assert.deepEqual(calls.map(call => [call.name, call.time]), [['stop', 0], ['go_to', 0], ['regroup', 10_000]]);
  assert.deepEqual(calls.at(-1).at, [-8.5, 64, 0.5]);
  assert.deepEqual(calls.at(-1).trail, [[0, 64, 0], [5, 64, 0]]);
  assert.deepEqual(states, ['hold', 'return', 'regrouped']);
});

test('a narrowing gap, explicit stay, and an unsafe place to stop leave travel alone', async () => {
  for (const next of [
    { gap: 12.9 },
    { gap: 17, pet: { sitting: true } },
    { gap: 17, pet: { sleeping: true } },
    { gap: 17, player: { threats: [{ distance: 3 }] } },
    { gap: 17, player: { dimension: 'minecraft:the_nether' } },
  ]) {
    const { sample, calls } = await rig();
    await sample(owner(200, 5.5, 64, 0.5), dog(14, [-8.5, 64, 0.5]));
    await sample(owner(220, 6.5, 64, 0.5, next.player), dog(next.gap, [-8.5, 64, 0.5], next.pet));
    assert.deepEqual(calls, []);
  }
});
