const assert = require('node:assert/strict');
const test = require('node:test');

function world(blocks) {
  const broken = [];
  const act = async (name, args) => {
    if (name === 'observe') return { inWorld: true, dead: false, position: { x: 464.3, y: 20, z: 1445.7 } };
    if (name === 'get_blocks') {
      return { cells: Object.entries(blocks).map(([y, b]) => ({ x: 464, y: Number(y), z: 1445, b })) };
    }
    if (name === 'break_block') {
      broken.push(args.pos);
      return { broken: true };
    }
    throw new Error(`unexpected ${name}`);
  };
  return { act, broken };
}

test('a player buried in gravel breaks out head first', async () => {
  const { digOutIfBuried } = await import('./expedition-dig-out.mjs');
  const { act, broken } = world({ 20: 'minecraft:gravel', 21: 'minecraft:gravel', 22: 'minecraft:air' });
  assert.equal(await digOutIfBuried(act), true);
  assert.deepEqual(broken, [[464, 21, 1445], [464, 20, 1445]]);
});

test('a player standing in open air breaks nothing', async () => {
  const { digOutIfBuried } = await import('./expedition-dig-out.mjs');
  const { act, broken } = world({ 20: 'minecraft:cave_air', 21: 'minecraft:air', 22: 'minecraft:gravel' });
  assert.equal(await digOutIfBuried(act), false);
  assert.deepEqual(broken, []);
});
