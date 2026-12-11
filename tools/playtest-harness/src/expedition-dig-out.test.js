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

test('a scout spawns inside powder snow and clears both occupied blocks before scouting', async () => {
  const { clearPowderSnow } = await import('./expedition-dig-out.mjs');
  const { act, broken } = world({ 19: 'minecraft:stone', 20: 'minecraft:powder_snow', 21: 'minecraft:powder_snow' });
  const player = await act('observe');
  player.crosshair = { block: 'minecraft:powder_snow', pos: [464, 21, 1445] };
  assert.equal(await clearPowderSnow(act, player), true);
  assert.deepEqual(broken, [[464, 21, 1445], [464, 20, 1445]]);
});

test('a scout facing powder snow across the trail leaves it alone', async () => {
  const { clearPowderSnow } = await import('./expedition-dig-out.mjs');
  const player = {
    inWorld: true, position: { x: 464.3, y: 20, z: 1445.7 },
    crosshair: { block: 'minecraft:powder_snow', pos: [464, 21, 1447] },
  };
  assert.equal(await clearPowderSnow(() => assert.fail('The block is outside the player'), player), false);
});

test('a powder snow exit cuts a short supported passage and avoids a deep drop', async () => {
  const { powderSnowExit } = await import('./expedition-navigation.mjs');
  const cell = (x, y, z, type) => ({ x, y, z, b: `minecraft:${type}` });
  const terrain = [
    cell(1, 79, 0, 'stone'), cell(1, 84, 0, 'powder_snow'), cell(1, 85, 0, 'powder_snow'),
    cell(0, 84, 1, 'stone'), cell(0, 85, 1, 'powder_snow'), cell(0, 86, 1, 'powder_snow'),
    cell(0, 82, 2, 'stone'), cell(0, 84, 2, 'powder_snow'),
    cell(0, 82, 3, 'stone'), cell(0, 83, 3, 'snow'),
  ];
  assert.deepEqual(powderSnowExit(terrain, [0, 85, 0]), [
    { landing: [0, 85, 1], clear: [[0, 86, 1], [0, 85, 1]] },
    { landing: [0, 83, 2], clear: [[0, 84, 2]] },
    { landing: [0, 83, 3], clear: [[0, 83, 3]] },
  ]);
});
