const test = require('node:test');
const assert = require('node:assert/strict');

const cell = (x, y, z, b) => ({ x, y, z, b: `minecraft:${b}` });

test('mineScentDigCue mines a safe sealed wall cued by Mushroom within 6 blocks (#550)', async () => {
  const { mineScentDigCue } = await import('./expedition-scent-wall.mjs');
  const terrain = new Map([
    ['7,64,3', cell(7, 64, 3, 'stone_bricks')],
    ['7,65,3', cell(7, 65, 3, 'stone_bricks')],
    ['7,63,3', cell(7, 63, 3, 'stone_bricks')],
  ]);
  const broken = [];
  let crosshair;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks':
        return { cells: [...terrain.values()], stats: { unloadedChunks: 0 } };
      case 'observe':
        return { inWorld: true, dead: false, onGround: true, health: 20, position: { x: 5.5, y: 64, z: 3.5 }, crosshair };
      case 'get_inventory':
        return { selectedSlot: 0, mainHand: { id: 'minecraft:iron_pickaxe' },
          slots: [{ slot: 0, id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 0 }] };
      case 'select_slot':
        return { selectedSlot: 0, mainHand: { id: 'minecraft:iron_pickaxe' } };
      case 'look':
        crosshair = args.at && { pos: args.at, block: terrain.get(String(args.at))?.b };
        return { crosshair };
      case 'break_block':
        broken.push(args.pos);
        terrain.delete(String(args.pos));
        return { broken: true };
      default:
        return {};
    }
  };
  const dog = { uuid: 'mush', distance: 2.5, custom: { scent: { state: 'dig_cue', digSpot: { x: 7, y: 64, z: 3 } } } };
  assert.equal(await mineScentDigCue(action, dog), true);
  assert.deepEqual(broken, [[7, 65, 3], [7, 64, 3]]);
});

test('mineScentDigCue refuses hazardous walls adjacent to lava and ignores cues beyond 6 blocks (#550)', async () => {
  const { mineScentDigCue } = await import('./expedition-scent-wall.mjs');
  const lavaCells = [
    cell(7, 64, 3, 'stone_bricks'),
    cell(7, 65, 3, 'stone_bricks'),
    cell(8, 64, 3, 'lava'),
  ];
  let broke = false;
  const action = async name => {
    if (name === 'get_blocks') return { cells: lavaCells, stats: { unloadedChunks: 0 } };
    if (name === 'break_block') broke = true;
    return {};
  };
  const closeDog = { uuid: 'mush', distance: 2.0, custom: { scent: { state: 'dig_cue', digSpot: { x: 7, y: 64, z: 3 } } } };
  assert.equal(await mineScentDigCue(action, closeDog), false);
  assert.equal(broke, false);
  const farDog = { uuid: 'mush', distance: 9.0, custom: { scent: { state: 'dig_cue', digSpot: { x: 7, y: 64, z: 3 } } } };
  assert.equal(await mineScentDigCue(action, farDog), false);
});

test('mineScentDigCue surveys above the head block before opening a wall', async () => {
  const { mineScentDigCue } = await import('./expedition-scent-wall.mjs');
  const cells = [cell(7, 64, 3, 'stone_bricks'), cell(7, 65, 3, 'stone_bricks'), cell(7, 66, 3, 'water')];
  const action = async (name, args) => {
    assert.equal(name, 'get_blocks', 'A flooded wall should be rejected before the bot prepares a cut');
    const bottom = args.center[1] - Math.floor(args.size[1] / 2);
    return { cells: cells.filter(({ y }) => y >= bottom && y < bottom + args.size[1]),
      stats: { unloadedChunks: 0 } };
  };
  assert.equal(await mineScentDigCue(action, { distance: 2 }, { noticedSpot: [7, 64, 3] }), false);
});

test('mineScentDigCue never breaks a looted chest the nose points at (IeJ7YS)', async () => {
  const { mineScentDigCue } = await import('./expedition-scent-wall.mjs');
  const broken = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: [cell(2, 126, 3, 'chest')], stats: { unloadedChunks: 0 } };
    if (name === 'break_block') { broken.push(args.pos); return { broken: true }; }
    return {};
  };
  const dog = { uuid: 'mush', distance: 3.5, custom: { scent: { state: 'dig_cue', digSpot: { x: 2, y: 126, z: 3 } } } };
  assert.equal(await mineScentDigCue(action, dog), false);
  assert.deepEqual(broken, []);
});

test('snAcS7: hold the low block until the last gravel above Mushroom has landed and been cleared', async () => {
  const { mineScentDigCue } = await import('./expedition-scent-wall.mjs');
  const spot = [-328, -33, 1902];
  const head = [-328, -32, 1902];
  for (const roof of ['deepslate', 'lava']) {
    const cuts = [];
    let loose = 3;
    let falling = false;
    let crosshair;
    const action = async (name, args) => {
      switch (name) {
        case 'get_blocks': {
          const cells = [cell(...spot, 'deepslate')];
          if (!falling) {
            if (loose) cells.push(cell(...head, 'gravel'));
            // rZ4zDH: the next falling block was still in the air as its predecessor landed.
            if (loose !== 2) cells.push(cell(-328, -31, 1902, loose > 1 ? 'gravel' : roof));
          }
          falling = false;
          return { cells };
        }
        case 'observe': return { inWorld: true, onGround: true, health: 20,
          position: { x: -330.5, y: -33, z: 1902.5 }, crosshair };
        case 'get_inventory': return { selectedSlot: 0, mainHand: { id: 'minecraft:iron_pickaxe' },
          slots: [{ slot: 0, id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 0 }] };
        case 'look':
          crosshair = { pos: args.at, block: args.at[1] === head[1] ? 'minecraft:gravel' : 'minecraft:deepslate' };
          return { crosshair };
        case 'break_block':
          cuts.push(args.pos);
          if (args.pos[1] === head[1]) falling = --loose > 0;
          else assert.equal(loose, 0, 'the dog could enter while gravel is falling');
          return { broken: true };
        default: assert.fail(name);
      }
    };
    const opened = await mineScentDigCue(action, { distance: 2.17 }, { noticedSpot: spot });
    assert.equal(opened, roof === 'deepslate');
    assert.deepEqual(cuts, opened ? [head, head, head, spot] : [head, head]);
  }
});
