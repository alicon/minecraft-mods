const test = require('node:test');
const assert = require('node:assert/strict');

const cell = (x, y, z, block = 'grass_block') => ({ x, y, z, b: `minecraft:${block}` });

test('surface stepOut drops off canopy leaves onto lower support instead of chopping side leaves (#568)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  let playerY = 111;
  const broken = [];
  const canopy = [
    cell(0, 110, 0, 'jungle_leaves'),
    cell(1, 110, 0, 'jungle_leaves'),
    cell(1, 111, 0, 'jungle_leaves'),
    cell(0, 108, 0, 'grass_block'),
  ];
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks':
        return { cells: canopy, stats: { unloadedChunks: 0 } };
      case 'break_block':
        broken.push(args.pos);
        if (String(args.pos) === '0,110,0') playerY = 109;
        return { broken: true };
      case 'observe':
        return {
          inWorld: true, onGround: true, health: 20, inWater: false, dead: false,
          position: { x: 0.5, y: playerY, z: 0.5 }, threats: [],
        };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  const player = {
    inWorld: true, onGround: true, health: 20, inWater: false, dead: false,
    dimension: 'minecraft:overworld', position: { x: 0.5, y: 111, z: 0.5 }, threats: [],
  };
  assert.equal(await stepOut(action, player, [], [10, 111, 0], 'surface', new Set()), true);
  assert.deepEqual(broken, [[0, 110, 0]]);
  assert.equal(playerY, 109);
});

test('outbound eye route stops spinning surveys when every step is blocked instead of burning 600+ surveys (#693)', async () => {
  const { navigateToStronghold } = await import('./expedition-eye-route.mjs');
  let surveys = 0;
  let eyeTick = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return {
          inWorld: true, onGround: true, health: 20, inWater: false, dead: false,
          timeOfDay: 1_000, gameTime: 100, dimension: 'minecraft:overworld',
          position: { x: 0.5, y: 64, z: 0.5 }, threats: [],
        };
      case 'get_inventory':
        return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:ender_eye', count: 12 }] };
      case 'select_slot':
        return { selectedSlot: args.slot, mainHand: { id: 'minecraft:ender_eye' } };
      case 'look':
        return { looked: true };
      case 'use_item':
        eyeTick = 0;
        return { used: true };
      case 'get_entities':
        if (args.type === 'mushroom_yorkie:mushroom_yorkie') {
          return { entities: [{ uuid: 'dog-1', health: 12, distance: 1, pos: [0.5, 64, 0.5] }] };
        }
        if (args.type === 'minecraft:eye_of_ender') {
          eyeTick++;
          if (eyeTick === 1) return { entities: [] };
          const dx = eyeTick === 2 ? 1 : 6;
          return { entities: [{ uuid: `eye-${Math.floor(surveys / 2) + 1}`, pos: [0.5 + dx, 66, 0.5] }] };
        }
        return { entities: [] };
      case 'get_blocks':
        surveys++;
        // Isolated 1x1 stone pillar surrounded by air so no dry step or tunnel exists.
        return { cells: [cell(0, 63, 0, 'stone')], stats: { unloadedChunks: 0 } };
      case 'break_block':
        return { broken: false };
      default:
        return {};
    }
  };
  await assert.rejects(
    () => navigateToStronghold(action, 'dog-1', async () => {}),
    /Could not form a dry baseline/,
  );
  assert.ok(surveys < 120, `Expected bounded surveys when boxed in, got ${surveys}`);
});
