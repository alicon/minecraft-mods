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

test('the companion guard releases the path lease before starting recovery', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  const calls = [];
  const recover = blockedWalkRecovery(async () => ready, async path => {
    calls.push(path);
    return path === '/path_to' ? { state: 'pathing', inputsHeld: true } : { state: 'idle', inputsHeld: false };
  }, undefined, {
    pause: async () => true,
    afterPause: async () => { calls.push('regroup'); },
  });
  assert.equal(await recover(move, blocked), blocked);
  assert.deepEqual(calls, ['/path_to', '/path_cancel', 'regroup']);
});

test('live follow updates the UUID target and releases movement when close', async () => {
  const { followMovingEntity } = await import('./baritone-walk.mjs');
  let clock = 0;
  const positions = [2, 4, 7];
  const targets = [[6, 60, .5], [8, 60, .5], [10, 60, .5], [10, 60, .5]];
  const calls = [];
  const events = [];
  const uuid = 'ec2d9a68-58a3-4010-9a0d-d89bdc5b9770';
  const pose = x => ({ ...ready, position: { ...ready.position, x } });
  const followed = await followMovingEntity(async name => {
    if (name === 'observe') return pose(positions.shift());
    assert.equal(name, 'stop');
  }, async (path, input) => {
    calls.push(path);
    if (path === '/follow_entity') assert.deepEqual(input, { uuid, radius: 3, maxTicks: 300 });
    if (path === '/follow_stop') return { state: 'idle', inputsHeld: false };
    return { state: 'pathing', inputsHeld: true };
  }, (event, detail) => events.push([event, detail]), uuid, ready, () => targets.shift(), {
    now: () => clock,
    wait: async ms => { clock += ms; },
  });
  assert.equal(followed.fallback, false);
  assert.equal(followed.player.position.x, 7);
  assert.deepEqual(calls, ['/follow_entity', '/path_status', '/path_status', '/follow_stop']);
  assert.equal(events.at(-1)[1].reason, 'caught up');
});

test('live follow hands off to surveyed travel before following a dog below the shelf', async () => {
  const { followMovingEntity } = await import('./baritone-walk.mjs');
  const shelf = (x, z) => ({ ...ready, position: { x, y: 89, z } });
  const start = shelf(446.3, 45.5);
  const poses = [shelf(452.72, 40.18), shelf(453.13, 39.31), shelf(453.86, 38.14)];
  const targets = [[459.61, 87, 29.84], [456.84, 86.02, 35.75], [456.79, 85.23, 35.48]];
  const calls = [];
  let clock = 0;
  const followed = await followMovingEntity(async action => {
    if (action === 'observe') return poses.shift();
    assert.equal(action, 'stop');
  }, async route => {
    calls.push(route);
    return route === '/follow_stop' ? { state: 'idle', inputsHeld: false }
      : { state: 'pathing', inputsHeld: true };
  }, () => {}, 'ec2d9a68-58a3-4010-9a0d-d89bdc5b9770', start, () => targets.shift(), {
    now: () => clock,
    wait: async ms => { clock += ms; },
  });
  assert.equal(followed.fallback, true);
  assert.equal(followed.reason, 'target below standing ground');
  assert.deepEqual(followed.player.position, { x: 453.13, y: 89, z: 39.31 });
  assert.deepEqual(calls, ['/follow_entity', '/path_status', '/follow_stop']);
});

test('live follow leaves an already lower target to surveyed travel without starting a path', async () => {
  const { followMovingEntity } = await import('./baritone-walk.mjs');
  const followed = await followMovingEntity(async () => ready, async route => {
    assert.fail(`Unexpected movement request ${route}`);
  }, () => {}, 'ec2d9a68-58a3-4010-9a0d-d89bdc5b9770', ready, async () => [8, 56, 0.5]);
  assert.equal(followed.fallback, true);
  assert.equal(followed.reason, 'target below standing ground');
});

test('live follow releases movement and offers ordinary walking after no progress', async () => {
  const { followMovingEntity } = await import('./baritone-walk.mjs');
  let clock = 0;
  const calls = [];
  const followed = await followMovingEntity(async () => ready, async route => {
    calls.push(route);
    return route === '/follow_stop' ? { state: 'idle', inputsHeld: false } : { state: 'pathing', inputsHeld: true };
  }, () => {}, 'ec2d9a68-58a3-4010-9a0d-d89bdc5b9770', ready, () => [12, 60, .5], {
    now: () => clock,
    wait: async ms => { clock += ms; },
  });
  assert.equal(followed.fallback, true);
  assert.equal(calls.at(-1), '/follow_stop');
  assert.ok(clock >= 5_000 && clock < 5_500);
});

test('live follow keeps live tracking when lease expires while still keeping pace (#541)', async () => {
  const { followMovingEntity } = await import('./baritone-walk.mjs');
  let clock = 0;
  let x = 0;
  const pose = px => ({ ...ready, position: { ...ready.position, x: px } });
  const followed = await followMovingEntity(async name => {
    if (name === 'observe') {
      x += 2;
      return pose(x);
    }
  }, async (route, input) => {
    if (route === '/follow_entity') {
      assert.equal(input.radius, 2);
      assert.equal(input.maxTicks, 500);
      return { state: 'pathing', inputsHeld: true };
    }
    if (route === '/follow_stop') return { state: 'idle', inputsHeld: false };
    return { state: 'failed', reason: 'tick_timeout', inputsHeld: false };
  }, () => {}, 'ec2d9a68-58a3-4010-9a0d-d89bdc5b9770', pose(0), () => [x + 3.5, 60, 0.5], {
    radius: 2,
    maxTicks: 500,
    now: () => clock,
    wait: async ms => { clock += ms; },
  });
  assert.equal(followed.fallback, false);
  assert.equal(followed.reason, 'tick_timeout');
  assert.ok(followed.progressBlocks >= 1);
});

test('when Baritone times out, the named block is broken and the step retried (kQMCZc)', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  const dug = [];
  const events = [];
  const action = async (name, args) => {
    if (name === 'observe') return ready;
    if (name === 'go_to') return { arrived: true, maxTicks: args.maxTicks };
  };
  const bridge = async route => route === '/path_to' ? { state: 'pathing', inputsHeld: true }
    : { state: 'failed', reason: 'tick_timeout', inputsHeld: false };
  const recover = blockedWalkRecovery(action, bridge, event => events.push(event),
    { dig: async pos => { dug.push(pos); return { broken: true }; } });
  assert.deepEqual(await recover(move, blocked), { arrived: true, maxTicks: 20 });
  assert.deepEqual(dug, [[3, 60, 0]]);
  assert.deepEqual(events, ['path-blocked', 'path-started', 'path-terminal', 'path-dug']);
  const cancelled = blockedWalkRecovery(action, async route => route === '/path_to'
    ? { state: 'pathing', inputsHeld: true } : { state: 'idle', reason: 'cancelled', inputsHeld: false },
  () => {}, { dig: () => assert.fail('a cancelled path does not dig') });
  assert.deepEqual(await cancelled(move, blocked), blocked);
});

test('dmrGvt retries from the new footing without digging the old grass step', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  const target = { pos: [-157, 71, -193], stopDistance: 2.1, maxTicks: 65 };
  let position = { x: -154, y: 69, z: -193 };
  const recover = blockedWalkRecovery(async (name, args) => {
    if (name === 'observe') return { ...ready, position };
    if (name === 'go_to') {
      assert.deepEqual(args, { ...target, maxTicks: 20 });
      return { arrived: true, ticks: 0 };
    }
  }, async () => {
    position = { x: -155.25, y: 70, z: -192.5 };
    return { state: 'failed', reason: 'tick_timeout', inputsHeld: false };
  }, undefined, { dig: () => assert.fail('already past the grass step') });
  assert.deepEqual(await recover(target, {
    arrived: false, reason: 'blocked by minecraft:grass_block at -155,69,-193 (feet); break it or go around',
  }), { arrived: true, ticks: 0 });
});

test('7xP36i retries only a lost status reply and records the unanswered endpoint', async t => {
  const { baritoneClient } = await import('./baritone-walk.mjs');
  const requests = [];
  const events = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([new URL(url).pathname, JSON.parse(options.body).expectedSave]);
    if (requests.length !== 2) throw new DOMException('deadline', 'TimeoutError');
    return Response.json({ ok: true, state: 'idle', inputsHeld: false });
  });
  const bridge = baritoneClient('disposable', 12345, (name, data) => events.push([name, data.path]));
  assert.equal((await bridge('/path_status', {})).state, 'idle');
  await assert.rejects(bridge('/follow_entity', {}), /bridge .*unavailable.*follow_entity/);
  await assert.rejects(bridge('/path_status', {}), /bridge .*unavailable.*path_status/);
  assert.deepEqual(requests.map(([path]) => path),
    ['/path_status', '/path_status', '/follow_entity', '/path_status', '/path_status']);
  assert.ok(requests.every(([, save]) => save === 'disposable'));
  assert.deepEqual(events.map(([name, path]) => [name, path]), [
    ['path-timeout', '/path_status'], ['path-timeout', '/follow_entity'],
    ['path-timeout', '/path_status'], ['path-timeout', '/path_status'],
  ]);
});

test('a dark ridge releases the lease for one light and companion check before resuming', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  for (const retry of [false,true]) {
    const order = [];
    let starts = 0;
    const bridge = async route => {
      order.push(route);
      if (route === '/path_to' && ++starts === 1) return { state:'pathing', inputsHeld:true };
      return {state:route === '/path_cancel' ? 'stopped' : 'arrived', inputsHeld:false};
    };
    const action = async name => name === 'observe' ? ready : {arrived:true};
    const recover = blockedWalkRecovery(action, bridge, undefined, {
      needsLight: () => true,
      lightAndCheck: async () => { order.push('light-and-check'); return retry; },
    });
    const result = await recover(move, blocked);
    assert.deepEqual(order, ['/path_to','/path_cancel','light-and-check',...(retry ? ['/path_to'] : [])]);
    assert.equal(result.arrived, retry);
  }
});

test('the assisted ridge compares routes from the original approach with a bounded lease', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  const calls = [];
  const recover = blockedWalkRecovery(async name => name === 'observe' ? ready : {arrived:true},
    async (route,body) => { calls.push([route,body.maxTicks]); return {state:'arrived',inputsHeld:false}; },
    undefined, { preparedRidge:true });
  await recover({...move,maxTicks:920},{arrived:false,reason:'ridge approach'});
  assert.deepEqual(calls,[['/path_to',920]]);
});

test('only a surveyed, supported ore seam beats a long detour', async () => {
  const { ridgeWaypoint } = await import('./baritone-walk.mjs');
  const start = [0,60,0], goal = [24,60,0];
  const cells = [];
  for (let x=4;x<20;x++) for (let z=-16;z<=16;z++) for(let y=59;y<=64;y++) {
    cells.push({x,y,z,b:x===5 && !z && y===60 ? 'minecraft:coal_ore' : 'minecraft:stone'});
  }
  const choose = rows => ridgeWaypoint(start,goal,{cells:rows});
  assert.deepEqual(choose(cells),[12,60,0]);
  assert.equal(choose(cells.filter(c=>Math.abs(c.z)<=2)),null);
  assert.equal(choose(cells.filter(c=>c.x!==8||c.y!==59||c.z!==0)),null);
  assert.equal(choose([...cells,{x:9,y:61,z:1,b:'minecraft:lava'}]),null);
  assert.equal(choose(cells.filter(c=>c.y<62)),null);
});

test('mL4ZL8: resume a prepared detour once after verified stationary regroup, never after backtracking', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  for (const backedUp of [true,false]) {
    let leases = 0;
    const action = async name => name === 'observe' ? ready : {arrived:true};
    const bridge = async route => {
      if (route === '/path_to' && ++leases === 1) return {state:'pathing',inputsHeld:true};
      return {state:route==='/path_cancel'?'idle':'arrived',inputsHeld:false};
    };
    const recover = blockedWalkRecovery(action,bridge,undefined,{
      preparedRidge:true, pause:()=>true,
      afterPause:async()=>backedUp ? {arrived:false,reason:'interrupted: regrouped with Mushroom'} : undefined,
      together:async()=>true,
    });
    const result = await recover(move,{arrived:false,reason:'ridge approach'});
    assert.equal(leases,backedUp?1:2);
    assert.equal(result.arrived,!backedUp);
  }
});

test('a regroup that changes the stance gets one fresh survey and retains the original deadline', async () => {
  const { ridgeRoute } = await import('./baritone-walk.mjs');
  const attempts = [];
  const interrupted = {arrived:false, reason:'interrupted: regrouped with Mushroom'};
  const next = {...ready,position:{x:1.5,y:60,z:.5}};
  const walk = async (stance, args) => {
    attempts.push([stance.position.x,args.maxTicks]);
    return interrupted;
  };
  assert.equal(await ridgeRoute(ready,move,walk,async()=>next,async()=>true),interrupted);
  assert.equal(attempts.length,2);
  assert.equal(attempts[1][0],1.5);
  assert.ok(attempts[1][1] <= move.maxTicks);
  attempts.length = 0;
  await ridgeRoute(ready,move,walk,async()=>({...next,onFire:true}),async()=>true);
  assert.equal(attempts.length,1);
});

test('after a ridge waypoint or regroup the old rock is no longer a dig target', async () => {
  const { blockedWalkRecovery } = await import('./baritone-walk.mjs');
  const recover = blockedWalkRecovery(async name => name === 'observe' ? ready : undefined,
    async () => ({ state: 'failed', inputsHeld: false }), undefined,
    { dig: () => assert.fail('stale obstruction from the previous stance') });
  assert.equal(await recover(move, blocked, { x: -2, y: 60, z: 0 }), blocked);
});
