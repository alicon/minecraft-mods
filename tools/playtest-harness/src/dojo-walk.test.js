const assert = require('node:assert/strict');
const test = require('node:test');

let PRODUCTION_WALK; let angleBetween; let headingTo; let walkScore; let walkTry;
test.before(async () => {
  ({ PRODUCTION_WALK, angleBetween, headingTo, walkScore, walkTry } = await import('./dojo-walk.mjs'));
});

// A flat toy world: go_to moves 0.2 blocks per tick toward the goal; the camera lags unless pre-turned.
function toyWorld({ wall = false, reason = 'blocked by minecraft:stone at 5,64,0' } = {}) {
  const state = { position: { x: 0.5, y: 64, z: 0.5 }, yaw: 90, gameTime: 0, calls: [] };
  return {
    state,
    async action(name, args = {}) {
      state.calls.push(name);
      if (name === 'observe') {
        return { ...state, position: { ...state.position }, inWorld: true, dead: false, health: 20 };
      }
      if (name === 'look') {
        if (Number.isFinite(args.yaw)) state.yaw = args.yaw;
        return { yaw: state.yaw };
      }
      if (name === 'move') {
        state.gameTime += args.ticks;
        return { completed: true };
      }
      if (name === 'go_to') {
        const goal = { x: args.pos[0] + 0.5, z: args.pos[2] + 0.5 };
        const left = Math.hypot(goal.x - state.position.x, goal.z - state.position.z);
        const ticks = Math.min(args.maxTicks, Math.ceil(left / 0.2));
        state.gameTime += ticks;
        if (wall) return { arrived: false, reason };
        const step = Math.min(left, ticks * 0.2);
        const f = left > 0 ? step / left : 0;
        state.position.x += (goal.x - state.position.x) * f;
        state.position.z += (goal.z - state.position.z) * f;
        // Without a pre-turn the camera only partly follows: the crab walk.
        state.yaw = (state.yaw + angleBetween(state.yaw, headingTo({ x: 0, z: 0 }, goal)) * 0.5) % 360;
        return { arrived: step >= left - 1e-9 };
      }
      throw new Error(`unexpected ${name}`);
    },
  };
}

const arena = { try: 1, start: [0, 64, 0], target: [20, 64, 0], distance: 20, rise: 0, biome: 'minecraft:plains' };

test('pre-turning removes the facing error that production walking leaves', async () => {
  const crab = await walkTry(toyWorld().action, arena, PRODUCTION_WALK);
  const turned = await walkTry(toyWorld().action, arena, { ...PRODUCTION_WALK, preTurn: true, segmentTicks: 20 });
  assert.ok(crab.reached && turned.reached);
  assert.ok(crab.facingError > 20, `crab facing error ${crab.facingError}`);
  assert.ok(turned.facingError < 1, `turned facing error ${turned.facingError}`);
  assert.ok(turned.score > crab.score);
});

test('a wall ends the try when unstuck is off and scores partial progress', async () => {
  const world = toyWorld({ wall: true });
  const outcome = await walkTry(world.action, arena, PRODUCTION_WALK);
  assert.equal(outcome.reached, false);
  assert.equal(outcome.unstuck, 0);
  assert.equal(outcome.score, 0);
});

test('unstuck strategies try moves before giving up', async () => {
  const world = toyWorld({ wall: true });
  const outcome = await walkTry(world.action, arena, { ...PRODUCTION_WALK, unstuck: 'both', segmentTicks: 40 });
  assert.ok(outcome.unstuck > 0);
  assert.ok(world.state.calls.includes('move'));
});

test('score ordering: reached beats not reached, faster beats slower', () => {
  const base = { reached: true, ticks: 55, progress: 1, facingError: 0 };
  assert.ok(walkScore(base) > walkScore({ ...base, ticks: 300 }));
  assert.ok(walkScore({ ...base, ticks: 600, facingError: 90 }) > walkScore({ reached: false, progress: 0.99 }));
  assert.equal(walkScore(base), 100);
  assert.ok(walkScore(base) > walkScore({ ...base, wastedMotion: 4 }));
});

test('standing far below the marker is not arrival', async () => {
  const { walkTry: run, PRODUCTION_WALK: production } = await import('./dojo-walk.mjs');
  let time = 0;
  const action = async name => {
    if (name === 'observe') {
      time += 20;
      return { gameTime: time, inWorld: true, dead: false, onGround: true, health: 20, yaw: 0,
        position: { x: 20.5, y: 44, z: 0.5 } };
    }
    if (name === 'go_to') return { arrived: false, reason: 'no path' };
    return {};
  };
  const outcome = await run(action, { target: [20, 64, 0] }, production);
  assert.equal(outcome.reached, false);
  assert.ok(outcome.score < 40);
  assert.ok(outcome.ticks > 0);
});

test('a hazard stop never triggers a hop, even with unstuck on', async () => {
  for (const reason of ['drop of more than 3 blocks', 'lava ahead at 3,60,0', 'took damage', 'blocked by minecraft:oak_leaves at 1,65,0 (head)']) {
    const world = toyWorld({ wall: true, reason });
    const outcome = await walkTry(world.action, arena, { ...PRODUCTION_WALK, unstuck: 'both', segmentTicks: 40 });
    assert.equal(outcome.unstuck, 0, reason);
    assert.ok(!world.state.calls.includes('move'), reason);
  }
});

test('dig breaks a soft blocking block and its head room, never stone', async () => {
  const { digThrough } = await import('./dojo-walk.mjs');
  const calls = [];
  const action = async (name, args) => { calls.push([name, args]); return { broken: true }; };
  assert.equal(await digThrough(action, { reason: 'blocked by minecraft:dirt at 4,70,2' }), true);
  assert.deepEqual(calls.map(c => c[1].pos), [[4, 70, 2], [4, 71, 2]]);
  calls.length = 0;
  assert.equal(await digThrough(action, { reason: 'blocked by minecraft:stone at 4,70,2' }), false);
  assert.equal(await digThrough(action, { reason: 'drop of more than 3 blocks ahead, stopped' }), false);
  assert.equal(calls.length, 0);
});

test('carve a step: mine the top block and head room with the right tool, then hop up', async () => {
  const { carveStep } = await import('./dojo-walk.mjs');
  const calls = [];
  const action = async (name, args) => {
    calls.push([name, args]);
    if (name === 'get_inventory') return { slots: [{ slot: 2, id: 'minecraft:stone_pickaxe' }, { slot: 4, id: 'minecraft:wooden_shovel' }] };
    if (name === 'break_block') return { broken: true };
    return {};
  };
  assert.equal(await carveStep(action, { reason: 'blocked by minecraft:stone at 4,65,2' }, 64, 90), true);
  assert.deepEqual(calls.find(c => c[0] === 'select_slot')[1], { slot: 2 });
  assert.deepEqual(calls.filter(c => c[0] === 'break_block').map(c => c[1].pos), [[4, 65, 2], [4, 66, 2]]);
  assert.equal(calls.at(-1)[0], 'move');
  calls.length = 0;
  const bare = async (name, args) => { calls.push([name, args]); return name === 'get_inventory' ? { slots: [] } : { broken: true }; };
  assert.equal(await carveStep(bare, { reason: 'blocked by minecraft:stone at 4,65,2' }, 64, 90), false);
  assert.equal(await carveStep(bare, { reason: 'blocked by minecraft:dirt at 4,65,2' }, 64, 90), true);
});

test('a closed door is opened, not treated as a wall', async () => {
  const { openDoorway } = await import('./dojo-walk.mjs');
  const calls = [];
  const action = async (name, args) => {
    calls.push(name);
    if (name === 'observe') return { position: { x: 0.5, y: 64, z: 0.5 }, crosshair: { pos: [3, 64, 0] } };
    if (name === 'interact_block') return { success: true };
    return {};
  };
  assert.equal(await openDoorway(action, { reason: 'blocked by minecraft:oak_door at 3,64,0 (feet)' }), true);
  assert.ok(calls.includes('interact_block'));
  assert.equal(await openDoorway(action, { reason: 'blocked by minecraft:stone at 3,64,0' }), false);
});

test('the baritone arm hands the whole route to the path bridge and scores the arrival', async () => {
  const { walkTry: run, PRODUCTION_WALK: production } = await import('./dojo-walk.mjs');
  let time = 0;
  let x = 0.5;
  const action = async name => {
    if (name === 'observe') {
      time += 20;
      x = Math.min(20.5, x + 5);
      return { gameTime: time, inWorld: true, dead: false, onGround: true, health: 20, yaw: -90, position: { x, y: 64, z: 0.5 } };
    }
    return {};
  };
  const requests = [];
  const baritone = async (path, body) => {
    requests.push([path, body]);
    if (path === '/path_to') return { state: 'pathing', reason: 'accepted' };
    return x >= 20.5 ? { state: 'arrived', reason: 'goal_reached' } : { state: 'pathing', reason: 'pathing' };
  };
  const outcome = await run(action, { target: [20, 64, 0], save: 'w' }, { ...production, pathfinder: 'baritone', allowBreak: true, baritone });
  assert.equal(outcome.reached, true);
  assert.deepEqual(requests[0][1].pos, { x: 20, y: 64, z: 0 });
  assert.equal(requests[0][1].allowBreak, true);
});
