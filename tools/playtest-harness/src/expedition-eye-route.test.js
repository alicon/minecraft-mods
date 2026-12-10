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

test('the Eye confirming Mushroom’s scent is used to finish the stronghold approach', async () => {
  const { navigateToStronghold } = await import('./expedition-eye-route.mjs');
  const firstThrow = { x: -1531.5, y: 68, z: -933.5 };
  let position = { ...firstThrow, z: firstThrow.z - 8 };
  let regrouped = false;
  let throws = 0;
  let sample = 0;
  let found = false;
  const sights = [
    [[-1531.5, 70, -933.5], [-1530.61, 70, -929.36]],
    [[-1512.5, 68.9, -889.34], [-1515.41, 66.58, -885.72]],
  ];
  const fixes = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { position, gameTime: 100, timeOfDay: 1_000, inWorld: true, onGround: true,
          health: 20, food: 20, dimension: 'minecraft:overworld', threats: [] };
      case 'get_inventory':
        return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:ender_eye', count: 12 - throws }] };
      case 'select_slot':
        return { mainHand: { id: 'minecraft:ender_eye' } };
      case 'use_item':
        assert.ok(regrouped, 'Regroup with Mushroom before throwing the first Eye');
        throws++;
        sample = 0;
        return { success: true };
      case 'get_entities':
        if (args.type === 'minecraft:eye_of_ender' && throws && sample < 2) {
          return { entities: [{ uuid: `eye-${throws}`, pos: sights[throws - 1][sample++] }] };
        }
        if (args.type === 'mushroom_yorkie:mushroom_yorkie') {
          const near = [position.x - 1, position.y, position.z];
          return { entities: [{ uuid: 'dog-1', health: 12, distance: regrouped ? 1 : 8,
            pos: regrouped ? near : [firstThrow.x, firstThrow.y, firstThrow.z], sitting: false, sleeping: false }] };
        }
        return { entities: [] };
      case 'get_blocks': {
        const [x, , z] = args.center;
        return { stats: { unloadedChunks: 0 }, cells: Array.from({ length: 23 * 23 }, (_, i) =>
          cell(x + i % 23 - 11, 67, z + Math.floor(i / 23) - 11)) };
      }
      case 'go_to':
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default:
        return {};
    }
  };
  action.followMovingCompanion = async (uuid, _player, target) => {
    assert.equal(uuid, 'dog-1');
    assert.deepEqual(await target(), Object.values(firstThrow));
    position = firstThrow;
    regrouped = true;
  };
  const origins = [];
  const result = await navigateToStronghold(action, 'dog-1', (kind, value) => {
    if (kind === 'bearing') origins.push(value.origin);
    if (kind === 'fix') fixes.push(value);
  }, { strongholdFound: async () => {
    if (found) return null;
    found = true;
    position = { x: -1512.5, y: 68, z: -889.34 };
    return [-1513.45, 69, -885.8];
  } });
  assert.deepEqual(origins, [firstThrow]);
  assert.equal(throws, 2);
  assert.equal(fixes.length, 1);
  assert.ok(Math.hypot(result.x - -1520, result.z - -880) < 3);
  assert.ok(Math.hypot(position.x - -1520, position.z - -880) <= 12);
});

test('watchThrownEye checks for flying Eye or stack drop before retrying an interrupted throw (#481)', async () => {
  const { watchThrownEye } = await import('./expedition-eye-route.mjs');
  let useCalls = 0;
  let eyeSamples = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:ender_eye', count: useCalls > 0 ? 11 : 12 }] };
      case 'select_slot':
        return { selectedSlot: 0, mainHand: { id: 'minecraft:ender_eye' } };
      case 'look':
        return { looked: true };
      case 'use_item':
        useCalls++;
        return null; // Interrupted right after throwing
      case 'get_entities':
        if (args.type === 'minecraft:eye_of_ender') {
          eyeSamples++;
          if (eyeSamples === 1) return { entities: [] };
          const dx = eyeSamples <= 2 ? 1 : 6;
          return { entities: [{ uuid: 'eye-1', pos: [dx, 66, 0] }] };
        }
        return { entities: [] };
      case 'observe':
        return { inWorld: true, dead: false, inWater: false, health: 20, position: { x: 0, y: 64, z: 0 }, threats: [] };
      default:
        return {};
    }
  };
  const result = await watchThrownEye(action);
  assert.equal(useCalls, 1, 'Should not throw a second Eye after interrupted use_item already launched one');
  assert.equal(result.eye, 'eye-1');
});

test('watchThrownEye recovers a nearby dropped Eye of Ender when safe (#481)', async () => {
  const { watchThrownEye } = await import('./expedition-eye-route.mjs');
  let eyeSamples = 0;
  const picked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:ender_eye', count: 12 }] };
      case 'select_slot':
        return { selectedSlot: 0, mainHand: { id: 'minecraft:ender_eye' } };
      case 'look':
        return { looked: true };
      case 'use_item':
        return { used: true };
      case 'get_entities':
        if (args.type === 'minecraft:eye_of_ender') {
          eyeSamples++;
          if (eyeSamples === 1) return { entities: [] };
          return { entities: [{ uuid: 'eye-2', pos: [eyeSamples === 2 ? 1 : 7, 66, 0] }] };
        }
        if (args.type === 'minecraft:item') {
          return { entities: [{ id: 77, item: { id: 'minecraft:ender_eye' }, pos: [8, 64, 0] }] };
        }
        return { entities: [] };
      case 'observe':
        return { inWorld: true, dead: false, inWater: false, health: 20, position: { x: 0, y: 64, z: 0 }, threats: [] };
      case 'go_to':
        picked.push(args.entityId);
        return { arrived: true };
      default:
        return {};
    }
  };
  await watchThrownEye(action);
  assert.deepEqual(picked, [77]);
});

test('bestBearingFix keeps earlier bearings and selects the best-conditioned intersection (#481)', async () => {
  const { bestBearingFix } = await import('./expedition-eye-route.mjs');
  const bearings = [
    { origin: { x: 0, z: 0 }, bearing: { x: 1, z: 0 } },
    { origin: { x: 20, z: 1 }, bearing: { x: 0.999, z: -0.045 } }, // nearly parallel
    { origin: { x: 100, z: 100 }, bearing: { x: 0, z: -1 } }, // perpendicular at (100, 0)
  ];
  const fix = bestBearingFix(bearings, { x: 100, z: 100 });
  assert.ok(fix);
  assert.ok(Math.abs(fix.x - 100) < 1 && Math.abs(fix.z - 0) < 1, `Expected (100, 0), got ${JSON.stringify(fix)}`);
});
