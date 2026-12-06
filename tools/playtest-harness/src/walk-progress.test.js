const assert = require('node:assert/strict');
const test = require('node:test');

test('local arrivals that return to a visited cell cannot masquerade as route progress', async () => {
  const { observeWalk } = await import('./walk-progress.mjs');
  const rejected = new Set();
  const goal = [8, 22, 3];
  const a = [0.5, 22, 0.5];
  const b = [1.5, 22, 0.5];
  assert.equal(observeWalk(rejected, a, { arrived: true, position: b }, goal, 0).arrived, true);
  const returned = observeWalk(rejected, b, { arrived: true, position: a }, goal, 500);
  assert.equal(returned.trapped, true);
  assert.equal(returned.arrived, false);
  assert.ok(rejected.has('1,22,0>0,0'));
  assert.ok(rejected.has('0,22,0>1,0'));
});

test('a blocked bridge result cannot report an arrival, even with ok true', async () => {
  const { walkResult } = await import('./walk-progress.mjs');
  const result = { ok: true, arrived: true, reason: 'blocked by minecraft:stone_bricks at 1,22,0 (head)' };
  assert.equal(walkResult(result).arrived, false);
  assert.equal(result.arrived, true);
});

test('a switchback gets time to rejoin the route, and roaming never refills the stall clock', async () => {
  const { observeWalk } = await import('./walk-progress.mjs');
  const rejected = new Set();
  const goal = [8, 22, 0];
  for (let index = 0; index < 10; index++) {
    const result = observeWalk(rejected, [-index + 0.5, 22, 0.5],
      { arrived: true, position: [-index - 0.5, 22, 0.5] }, goal, index * 1000);
    assert.equal(result.arrived, true);
  }
  let result;
  for (let index = 10; index <= 20; index++) {
    result = observeWalk(rejected, [-index + 0.5, 22, 0.5],
      { arrived: true, position: [-index - 0.5, 22, 0.5] }, goal, index * 1000);
  }
  assert.equal(result.trapped, true);
  assert.equal(result.goalProgress.withoutProgressMs, 20_000);
  assert.equal(result.goalProgress.best, 8);
});

test('trapped share charges only measured walks in a stalled best-distance stretch', async () => {
  const { movementShare } = await import('./walk-progress.mjs');
  const walk = [
    { route: 1, revision: 1, gained: true, elapsedMs: 1000, withoutProgressMs: 0 },
    { route: 1, revision: 1, elapsedMs: 3000, withoutProgressMs: 19_000 },
    { route: 1, revision: 1, elapsedMs: 5000, withoutProgressMs: 24_000 },
  ];
  assert.deepEqual(movementShare(walk), {
    movement_seconds: 9, trapped_seconds: 8, trapped_share: 8 / 9,
  });
});

test('the shared recovery clears a two-high passage toward the goal and skips a column with lava behind it', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone_bricks';
  for (const flooded of [false, true]) {
    const cells = [
      { x: 1, y: 21, z: 0, b: stone },
      { x: 1, y: 22, z: 0, b: stone },
      { x: 1, y: 23, z: 0, b: stone },
      ...(flooded ? [{ x: 2, y: 22, z: 0, b: 'minecraft:lava' }] : []),
    ];
    const cleared = [];
    const walked = [];
    let position = { x: 0.5, y: 22, z: 0.5 };
    let pos;
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: true,
        inWorld: true, crosshair: pos && { pos, block: stone } };
      if (name === 'get_blocks') return { cells };
      if (name === 'look') { pos = args.at; return {}; }
      if (name === 'get_inventory') {
        const tool = { id: 'minecraft:iron_pickaxe', maxDamage: 250, damage: 1, slot: 0 };
        return { slots: [tool], mainHand: tool };
      }
      if (name === 'break_block') {
        cleared.push(args.pos);
        const [x, y, z] = args.pos;
        cells.splice(cells.findIndex(cell => cell.x === x && cell.y === y && cell.z === z), 1);
        return { broken: true };
      }
      if (name === 'go_to') {
        walked.push(args.pos);
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      assert.fail(name);
    };
    const recovered = await recoverWalkRoute(action, [4, 22, 0], [], new Set(), 'stronghold');
    assert.equal(recovered, !flooded);
    assert.deepEqual(cleared, flooded ? [] : [[1, 23, 0], [1, 22, 0]]);
    assert.deepEqual(walked, flooded ? [] : [[1, 22, 0]]);
  }
});
