const assert = require('node:assert/strict');
const test = require('node:test');

const stone = 'minecraft:end_stone';
const camp = { shelter: [2, 1, 0], mat: [3, 1, 0] };
const start = [0, 1, 0];

function buriedPlatform() {
  const tiles = [];
  for (let x = -5; x <= 5; x++) {
    for (let z = -5; z <= 5; z++) {
      for (let y = 0; y <= 3; y++) {
        if (y > 0 && y < 3 && Math.abs(x) <= 2 && Math.abs(z) <= 2) continue;
        tiles.push({ x, y, z, b: stone });
      }
    }
  }
  return { origin: [-5, 0, -5], size: [11, 15, 11], cells: tiles, stats: { unloadedChunks: 0 } };
}

test('End route rises through observed stone while preserving the camp roof', async () => {
  const { planEndStairs } = await import('./expedition-end-route.mjs');
  const plan = planEndStairs(buriedPlatform(), start, camp);
  assert.ok(plan?.length >= 3);
  assert.ok(plan.at(-1).next[1] >= 3);
  let previous = start;
  for (const { next, clear } of plan) {
    assert.equal(Math.abs(next[0] - previous[0]) + Math.abs(next[2] - previous[2]), 1);
    assert.ok([0, 1].includes(next[1] - previous[1]));
    assert.ok(clear.every(([x, y, z]) => !(y <= 3 && [camp.shelter, camp.mat]
      .some(pos => Math.abs(x - pos[0]) + Math.abs(z - pos[2]) <= 1))));
    previous = next;
  }
});

test('End route rejects an unloaded survey and a platform with no supported exit', async () => {
  const { planEndStairs } = await import('./expedition-end-route.mjs');
  const surveyed = buriedPlatform();
  assert.equal(planEndStairs({ ...surveyed, stats: { unloadedChunks: 1 } }, start, camp), null);
  assert.equal(planEndStairs({ ...surveyed, cells: [{ x: 0, y: 0, z: 0, b: 'minecraft:obsidian' }] }, start, camp), null);
});

test('an End step can finish when the walker stops on the supported tile before the void', async () => {
  const { placeBridgeStep } = await import('./expedition-end-route.mjs');
  const next = [64, 56, 6];
  const cobble = 'minecraft:cobblestone';
  function bridge(position) {
    return name => {
      switch (name) {
        case 'place_block': return { blockAtPos: cobble };
        case 'go_to': return { arrived: false, position, reason: 'drop of more than 3 blocks ahead, stopped' };
        case 'observe': {
          const [x, y, z] = position;
          return { inWorld: true, onGround: true, health: 20, position: { x, y, z } };
        }
        default: assert.fail(name);
      }
    };
  }
  const step = { next, place: [[64, 55, 6]] };
  await placeBridgeStep(bridge([64.16, 56, 6.5]), step, cobble);
  await assert.rejects(placeBridgeStep(bridge([63.95, 55, 6.5]), step, cobble), /drop of more than 3 blocks/);
});

test('planEndBridge spans a void gap from a floating obsidian platform with a 2-wide companion deck', async () => {
  const { planEndBridge } = await import('./expedition-end-route.mjs');
  const cells = [];
  for (let x = -2; x <= 2; x++) {
    for (let z = -2; z <= 2; z++) {
      cells.push({ x, y: 48, z, b: 'minecraft:obsidian' });
    }
  }
  for (let x = 7; x <= 12; x++) {
    for (let z = -4; z <= 4; z++) {
      cells.push({ x, y: 48, z, b: stone });
    }
  }
  const area = { origin: [-4, 46, -6], size: [18, 12, 13], cells, stats: { unloadedChunks: 0 } };
  const floatingCamp = { shelter: [-1, 49, 1], mat: [-1, 49, 2] };
  const bridge = planEndBridge(area, [0, 49, 0], floatingCamp);
  assert.ok(bridge?.steps.length >= 4);
  assert.ok(bridge.steps.every(step => step.place.length === 2),
    'Each void span step should place main + shoulder blocks so Mushroom crosses safely');
  assert.deepEqual(bridge.landing[1], 49);
  assert.ok(bridge.landing[0] >= 7);
});
