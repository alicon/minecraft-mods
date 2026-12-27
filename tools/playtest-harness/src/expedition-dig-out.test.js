const assert = require('node:assert/strict');
const test = require('node:test');

function world(blocks, position = { x: 464.3, y: 20, z: 1445.7 }) {
  const broken = [];
  const x = Math.floor(position.x);
  const z = Math.floor(position.z);
  const act = async (name, args) => {
    if (name === 'observe') return { inWorld: true, dead: false, position };
    if (name === 'get_blocks') {
      return { cells: Object.entries(blocks).map(([y, b]) => ({ x, y: Number(y), z, b })) };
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

test('a scout clears powder snow at its feet even when the crosshair misses', async () => {
  const { clearPowderSnow } = await import('./expedition-dig-out.mjs');
  const { act, broken } = world({ 86: 'minecraft:snow_block', 87: 'minecraft:powder_snow' },
    { x: 0.5, y: 87, z: 0.5 });
  const player = { ...await act('observe'), crosshair: { type: 'miss' } };
  assert.equal(await clearPowderSnow(act, player), true);
  assert.deepEqual(broken, [[0, 87, 0]]);
});

test('a scout facing powder snow across the trail leaves it alone', async () => {
  const { clearPowderSnow } = await import('./expedition-dig-out.mjs');
  const { act, broken } = world({ 19: 'minecraft:stone' });
  const player = {
    ...await act('observe'),
    crosshair: { block: 'minecraft:powder_snow', pos: [464, 21, 1447] },
  };
  assert.equal(await clearPowderSnow(act, player), false);
  assert.deepEqual(broken, []);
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

test('NbJZyL: the wool scout clears powder at its feet and walks onto solid snow', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const cell = (x, y, z, type) => ({ x, y, z, b: 'minecraft:' + type });
  let terrain = [
    cell(0, 83, 0, 'dirt'), cell(0, 84, 0, 'powder_snow'),
    cell(1, 83, 0, 'dirt'), cell(1, 84, 0, 'powder_snow'),
    cell(1, 84, -1, 'snow_block'), cell(1, 85, -1, 'snow'),
    cell(-1, 83, 0, 'powder_snow'),
  ];
  let pos = [0, 84, 0];
  const cuts = [];
  const pose = () => ({ inWorld: true, onGround: true, health: 20, threats: [], crosshair: { type: 'miss' },
    position: { x: pos[0] + 0.26, y: pos[1], z: pos[2] + 0.68 } });
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return pose();
      case 'get_blocks': return { cells: terrain };
      case 'break_block':
        cuts.push(args.pos);
        terrain = terrain.filter(c => String([c.x, c.y, c.z]) !== String(args.pos));
        return { broken: true };
      case 'go_to':
        pos = args.pos;
        return { arrived: true, position: pos };
      default: assert.fail(name);
    }
  };
  assert.ok(await stepOut(action, pose(), [], [27, 86, -67]));
  assert.deepEqual(cuts, [[0, 84, 0], [1, 84, 0], [1, 85, -1]]);
  assert.deepEqual(pos, [1, 85, -1]);
});

test('EgLFrJ: after clearing the drift, cut a supported stair through dirt to open air', async () => {
  const { powderSnowExit } = await import('./expedition-navigation.mjs');
  const cell = (x, y, z, b) => ({ x, y, z, b: 'minecraft:' + b });
  const bank = [cell(0, 73, 0, 'stone'), cell(0, 76, 0, 'powder_snow'), cell(5, 79, 0, 'snow')];
  for (let x = 1; x <= 5; x++) {
    for (let y = 74; y <= 78; y++) bank.push(cell(x, y, 0, y === 78 ? 'snow_block' : 'dirt'));
  }
  const plan = cells => powderSnowExit(cells, [0, 74, 0]);
  const steps = plan(bank);
  assert.deepEqual(steps.map(step => step.landing), [[1, 75, 0], [2, 76, 0], [3, 77, 0], [4, 78, 0], [5, 79, 0]]);
  assert.deepEqual(steps[0].clear, [[0, 76, 0], [1, 75, 0], [1, 76, 0]]);
  assert.deepEqual(plan([...bank, cell(2, 77, 1, 'lava')]), []);
  assert.deepEqual(plan([...bank, cell(3, 79, 0, 'gravel')]), []);
  assert.deepEqual(plan(bank.filter(b => b.x !== 3 || b.y !== 76)), []);
});

test('SuEogw: a player spawned on a cactus walks off it instead of cutting it', async () => {
  const { digOutIfBuried } = await import('./expedition-dig-out.mjs');
  const calls = [];
  const act = async (name, args) => {
    calls.push([name, args]);
    if (name === 'observe') return { inWorld: true, dead: false, position: { x: 0.5, y: 72.9375, z: 0.5 } };
    if (name === 'get_blocks') {
      const cells = [{ x: 0, y: 72, z: 0, b: 'minecraft:cactus' }, { x: 1, y: 72, z: 0, b: 'minecraft:cactus' }];
      return { cells: args.size[0] === 1 ? cells.slice(0, 1) : cells };
    }
    return { ok: true };
  };
  assert.equal(await digOutIfBuried(act), true);
  assert.equal(calls.some(([name]) => name === 'break_block'), false);
  const move = calls.find(([name]) => name === 'move')[1];
  assert.notEqual(Math.round(move.yaw), -90);
});
