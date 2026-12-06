const assert = require('node:assert/strict');
const { test } = require('node:test');

const ready = {
  inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
  position: { x: 0.5, y: 60, z: 0.5 }, agent: { moveTicksLeft: 0 }, threats: [],
};
const move = { pos: [12, 63, 4], stopDistance: 0.3, maxTicks: 90 };
const blocked = { arrived: false, reason: 'blocked by minecraft:stone at 3,60,0 (feet)' };

test('a confirmed rock blockage hands off once and checks ordinary arrival after release', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  const operations = [];
  const events = [];
  const action = async (name, args) => {
    operations.push(name);
    if (name === 'observe') return ready;
    if (name === 'go_to') {
      assert.deepEqual(args, { ...move, maxTicks: 20 });
      return { arrived: true };
    }
  };
  const bridge = async (route, body) => {
    operations.push(route);
    if (route === '/path_to') {
      assert.deepEqual(body, { pos: { x: 12, y: 63, z: 4 }, maxTicks: 180, allowBreak: true, allowPlace: true });
      return { state: 'pathing', inputsHeld: true };
    }
    return { state: 'arrived', inputsHeld: false };
  };
  const recover = blockedWalkRecovery(action, bridge, (event, detail) => events.push([event, detail]));
  assert.deepEqual(await recover(move, blocked), { arrived: true });
  assert.deepEqual(await recover(move, blocked), blocked);
  assert.deepEqual(operations, ['observe', 'stop', 'observe', '/path_to', 'observe', '/path_status',
    'observe', 'go_to', 'observe']);
  assert.deepEqual(events.map(([event]) => event), ['path-blocked', 'path-started', 'path-terminal']);
  assert.equal(events[1][1].status.state, 'pathing');
  assert.equal(events[2][1].status.inputsHeld, false);
});

test('confirmed stronghold masonry takes the same lease as a rock blockage', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  const first = { pos: [504, -2, -1382], stopDistance: 0.3, maxTicks: 45 };
  const outcomes = [
    'blocked by minecraft:mossy_stone_bricks at 503,-2,-1379 (feet); break it or go around',
    'blocked by minecraft:cracked_stone_bricks at 499,-1,-1379 (head); break it or go around',
    'blocked by minecraft:stone_bricks at 1407,25,-776 (feet); break it or go around',
  ];
  const pathCalls = [];
  const recover = blockedWalkRecovery(async (name, args) => {
    if (name === 'observe') return ready;
    if (name === 'stop') return;
    assert.equal(name, 'go_to');
    assert.deepEqual(args, { ...first, maxTicks: 20 });
    return { arrived: true };
  }, async (name, request) => {
    assert.equal(name, '/path_to');
    pathCalls.push(request);
    return { state: 'arrived', inputsHeld: false };
  });
  for (const reason of outcomes) {
    assert.deepEqual(await recover(first, { arrived: false, reason }), { arrived: true });
  }
  assert.equal(pathCalls.length, outcomes.length);
});

test('a successful walk, an unverified blockage or a hazard does not take a path lease', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  const recover = blockedWalkRecovery(() => assert.fail('walk recovery should not run'), () => assert.fail('no path lease'));
  for (const outcome of [{ arrived: true }, { arrived: false, reason: 'timed out 4 blocks away' },
    { arrived: false, reason: 'blocked by minecraft:oak_door at 3,60,0' },
    { arrived: false, reason: 'blocked by minecraft:lava at 3,60,0' }]) {
    assert.equal(await recover(move, outcome), outcome);
  }
});

test('a threat cancels Baritone before Rules can move again', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  const calls = [];
  let observations = 0;
  const recover = blockedWalkRecovery(async name => {
    if (name === 'stop') return;
    assert.equal(name, 'observe');
    if (++observations === 3) return { ...ready, threats: [{ distance: 6 }] };
    return ready;
  }, async path => {
    calls.push(path);
    return path === '/path_to' ? { state: 'pathing', inputsHeld: true } : { state: 'idle', inputsHeld: false };
  });
  assert.equal(await recover(move, blocked), blocked);
  assert.deepEqual(calls, ['/path_to', '/path_cancel']);
});

test('Baritone renews an expired lease only when it gained real progress', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  for (const advances of [true, false]) {
    let leases = 0;
    const renewed = [];
    const action = async name => {
      if (name === 'stop') return;
      if (name === 'go_to') return { arrived: true };
      assert.equal(name, 'observe');
      return { ...ready, position: { ...ready.position, x: advances && leases > 0 ? 8.5 : 0.5 } };
    };
    const bridge = async name => {
      if (name === '/path_to') {
        leases++;
        return { state: 'pathing', inputsHeld: true };
      }
      assert.equal(name, '/path_status');
      return leases === 1
        ? { state: 'failed', reason: 'tick_timeout', inputsHeld: false }
        : { state: 'arrived', inputsHeld: false };
    };
    const recover = blockedWalkRecovery(action, bridge, event => {
      if (event === 'path-lease-renewed') renewed.push(event);
    });
    assert.equal((await recover(move, blocked)).arrived, advances);
    assert.equal(leases, advances ? 2 : 1);
    assert.equal(renewed.length, advances ? 1 : 0);
  }
});
