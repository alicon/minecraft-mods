const assert = require('node:assert/strict');
const test = require('node:test');

function cell(x, y, z, type = 'grass_block') {
  return { x, y, z, b: `minecraft:${type}` };
}

test('stone mining keeps the block under an overlapping edge of the player (qLNhxH)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: 77.59527018511724, y: 141, z: 113.83298727807211 } };
  const support = [77, 140, 114];
  const exposedStone = [78, 140, 113];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage: 5, maxDamage: 59 };
  const broken = [];
  let aimed;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { pos: aimed, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...support, 'stone'), cell(...exposedStone, 'stone')] };
      case 'look': aimed = args.at; return {};
      case 'get_inventory': return { mainHand: pick,
        slots: [pick, { id: 'minecraft:cobblestone', count: 5 + broken.length, slot: 2 }] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [77, 150, 108], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
  assert.deepEqual(broken, [exposedStone]);
});

test('R0y3cw: two cobble pickups down a staircase keep both steps for the climb out', async () => {
  const { mineVisible, leaveQuarry } = await import('./expedition-home.mjs');
  const stairs = [[24, 66, 11], [24, 65, 10]];
  const protectedGround = new Set(['24,65,11', '24,64,10', '24,63,9']);
  const saved = [];
  const mined = new Set();
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 7, count: 1, maxDamage: 59 };
  const cuts = [[24, 63, 8], [24, 62, 7], [24, 62, 8]];
  let position = { x: 24.7, y: 64, z: 9.3 };
  let airborne = false;
  let cobble = 0;
  const action = async (name, args) => {
    const stone = cuts[cobble];
    switch (name) {
      case 'observe': {
        const player = { inWorld: true, onGround: !airborne, health: 20,
          position: airborne ? { ...position, y: position.y + 1.2 } : position,
          crosshair: { pos: stone, block: 'minecraft:stone' } };
        airborne = false;
        return player;
      }
      case 'get_blocks':
        // The two landings have the solid supports asserted below after each pickup.
        if (args.size[0] === 3 && args.size[1] === 5) {
          assert.deepEqual(args.center, stone);
          return { cells: [cell(stone[0], stone[1] - 1, stone[2], 'stone')] };
        }
        return { cells: [cell(...stone, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: [pick, { id: 'minecraft:cobblestone', count: cobble }] };
      case 'look': return {};
      case 'break_block': assert.deepEqual(args.pos, stone); return { broken: true };
      case 'get_entities': return { entities: [{ id: 833 + cobble, pos: [24.7, stone[1], stone[2] + 0.3],
        item: { id: 'minecraft:cobblestone' } }] };
      case 'go_to':
        if (args.pos) {
          const [x, y, z] = args.pos;
          assert.equal(y, position.y + 1, 'each return jump needs just one block of height');
          assert.ok(protectedGround.has(String([x, y - 1, z])));
          position = { x: x + 0.5, y, z: z + 0.5 };
          return { arrived: true };
        }
        position = { x: 24.7, y: stone[1], z: stone[2] + 0.3 };
        airborne = true;
        cobble++;
        return { arrived: true, position: [24.7, stone[1] + 0.92, stone[2] + 0.5] };
      default: assert.fail(name);
    }
  };
  const mine = () => mineVisible(action, [24, 66, 15], mined, new Set(['minecraft:stone']),
    new Set(['minecraft:cobblestone']), protectedGround, { uncoverShallowStone: true, stairs,
      saveQuarry: (steps, landing) => saved.push([steps.length, landing]) });
  assert.equal(await mine(), true);
  assert.equal(await mine(), true);
  assert.deepEqual(stairs.slice(2), [[24, 64, 9], [24, 63, 8]]);
  assert.deepEqual(saved, [[3, [24, 63, 8]], [4, [24, 62, 7]]]);
  assert.ok(protectedGround.has('24,62,8') && protectedGround.has('24,61,7'));
  assert.equal(await mine(), false, 'leave the return step intact');
  await leaveQuarry(action, stairs);
  assert.equal(position.y, 66);
});

test('KSrHP6: keep the next stair intact until its stone is within pickup depth', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const position = { x: 85.44418, y: 79, z: 76.47351 };
  const stone = [84, 77, 76];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 7, count: 1, maxDamage: 59 };
  let broken = false;
  const action = async name => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: { pos: stone, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...stone, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: [pick, { id: 'minecraft:cobblestone', count: Number(broken) }] };
      case 'look': return {};
      case 'break_block': broken = true; return { broken };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  const mine = () => mineVisible(action, [93, 80, 65], new Set(), new Set(['minecraft:stone']),
    new Set(['minecraft:cobblestone']), new Set(), { uncoverShallowStone: true, stairs: [[85, 80, 77]] });
  assert.equal(await mine(), false);
  assert.equal(broken, false);
  position.y--;
  assert.equal(await mine(), true);
});

test('pEUPNA: leave buried stone alone on the surface when its drop would stay out of reach', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [139, 69, 793];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 7, count: 1, maxDamage: 59 };
  const action = async name => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x: 139.50199277700517, y: 71, z: 792.6999999880791 } };
      case 'get_blocks': return { cells: [cell(139, 71, 793, 'grass_block'), cell(139, 70, 793, 'dirt'),
        cell(...stone, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: [pick] };
      default: assert.fail(`nothing to dig, but called ${name}`);
    }
  };
  assert.equal(await mineVisible(action, [132, 72, 783], new Set(), new Set(['minecraft:stone']),
    new Set(['minecraft:cobblestone']), new Set(), { uncoverShallowStone: true }), false);
});

test('mine around the dirt corner without cutting the return stair (cqmkaN)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const position = { x: 599.500004, y: 64, z: 215.3 };
  const target = [600, 64, 216], stair = [599, 64, 216], dirt = [600, 65, 215];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage: 6, maxDamage: 59 };
  let hit = dirt, count = 6;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: { pos: hit, block: hit === dirt ? 'minecraft:dirt' : 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...dirt, 'dirt'), cell(...target, 'stone'), cell(...stair, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: [pick, { id: 'minecraft:cobblestone', count }] };
      case 'look': {
        if (args.at) { hit = dirt; return {}; }
        const yaw = args.yaw * Math.PI / 180;
        const distance = 0.62 / Math.tan(args.pitch * Math.PI / 180);
        // Cross z=216 before x=600, then intersect the stone top at y=65.
        assert.ok(position.x - 0.7 * Math.tan(yaw) < 600);
        const x = position.x - distance * Math.sin(yaw), z = position.z + distance * Math.cos(yaw);
        assert.ok(x > 600 && x < 601 && z > 216 && z < 217);
        hit = target;
        return {};
      }
      case 'break_block': assert.deepEqual(args.pos, target); count++; return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [599, 68, 228], new Set(), new Set(['minecraft:stone']),
    new Set(['minecraft:cobblestone']), new Set([String(stair)])), true);
});

test('stone mining leaves the wall holding back water and takes the dry face (BkjUbo)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const position = { x: 207.7, y: 58, z: -817.65779 };
  const wall = [208, 59, -819];
  const dry = [208, 59, -817];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage: 10, maxDamage: 59 };
  let aimed;
  let cobble = 8;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: { pos: aimed, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...wall, 'stone'), cell(208, 59, -820, 'water'), cell(...dry, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: [pick, { id: 'minecraft:cobblestone', count: cobble }] };
      case 'look': aimed = args.at; return {};
      case 'break_block':
        assert.deepEqual(args.pos, dry);
        cobble++;
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [185, 63, -833], new Set(), new Set(['minecraft:stone']),
    new Set(['minecraft:cobblestone']), new Set(), { uncoverShallowStone: true }), true);
});

test('a fire interruption stops further mining and walks away from the lava', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const positions = [];
  let attempts = 0;
  let target;
  let player = { inWorld: true, health: 9, position: { x: 0.5, y: 1, z: 0.5 } };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { pos: target, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: args.size[0] === 11
        ? [cell(1, 1, 0, 'stone'), cell(2, 1, 0, 'stone'), cell(-2, 0, 0, 'lava')]
        : Array.from({ length: 10 }, (_, x) => cell(x, 0, 0)) };
      case 'get_inventory': return { slots: [pick], mainHand: pick };
      case 'look':
        target = args.at;
        return {};
      case 'break_block':
        attempts++;
        player = { ...player, health: 8 };
        return { broken: false, reason: 'interrupted: took damage from fire (health 8.0)' };
      case 'go_to': {
        const [x, y, z] = args.pos;
        positions.push(args.pos);
        player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
        return { arrived: true };
      }
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await mineVisible(action, [50, 1, 0], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), false);
  assert.equal(attempts, 1);
  assert.deepEqual(positions, [[7, 1, 0]]);
});

test('a preferred mining target goes first without losing the normal attempts', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const player = { inWorld: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const aimed = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { pos: aimed.at(-1), block: 'minecraft:iron_ore' } };
      case 'get_blocks': return { cells: [cell(1, 64, 0, 'iron_ore'), cell(2, 64, 0, 'iron_ore'),
        cell(3, 64, 0, 'iron_ore'), cell(0, 63, 0, 'iron_ore')] };
      case 'get_inventory': return { slots: [pick], mainHand: pick };
      case 'look': aimed.push(args.at); return {};
      case 'break_block': return { broken: false };
      default: assert.fail(name);
    }
  };
  const mine = chooseMiningTarget => mineVisible(action, [50, 64, 0], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron']), new Set(), { chooseMiningTarget });
  await mine();
  assert.deepEqual(aimed.splice(0), [[1, 64, 0], [2, 64, 0], [3, 64, 0]]);
  await mine((_player, targets) => targets[1]);
  assert.deepEqual(aimed, [[2, 64, 0], [1, 64, 0], [3, 64, 0]]);
});

test('breaking an ore without picking up its drop does not count as mining progress', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  let breaks = 0;
  const action = async name => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, position: { x: 0.5, y: 1, z: 0.5 },
        crosshair: { pos: [1, 1, 0], block: 'minecraft:iron_ore' } };
      case 'get_blocks': return { cells: [cell(1, 1, 0, 'iron_ore')] };
      case 'get_inventory': return { slots: [pick], mainHand: pick };
      case 'look': return {};
      case 'break_block':
        breaks++;
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await mineVisible(action, [50, 1, 0], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron'])), false);
  assert.equal(breaks, 1);
});

test('a visible basalt lip is removed safely to collect the mined raw iron', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const lip = [1, 1, 0];
  const ore = [2, 2, 0];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const floor = [cell(0, 0, 0), cell(1, 0, 0, 'smooth_basalt'), cell(2, 1, 0, 'smooth_basalt')];
  const cut = [];
  let target;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 1, z: 0.5 },
        crosshair: { pos: target, block: String(target) === String(lip) ? 'minecraft:smooth_basalt' : 'minecraft:iron_ore' } };
      case 'get_blocks': return { cells: [...floor, cell(...lip, 'smooth_basalt'), ...(cut.length ? [] : [cell(...ore, 'iron_ore')])] };
      case 'get_inventory': return { slots: collected ? [pick, { id: 'minecraft:raw_iron', count: 1 }] : [pick],
        mainHand: pick };
      case 'look': target = args.at; return {};
      case 'break_block':
        cut.push(args.pos);
        return { broken: true };
      case 'get_entities': return { entities: [{ id: 1115, item: { id: 'minecraft:raw_iron', count: 1 },
        pos: [2.5, 2.15, 0.5], distance: 2.3 }] };
      case 'go_to':
        assert.equal(args.entityId, 1115);
        if (cut.length < 2) return { arrived: false, reason: 'blocked by minecraft:smooth_basalt at 1,1,0 (feet); break it or go around' };
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [50, 1, 0], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron'])), true);
  assert.deepEqual(cut, [ore, lip]);
});

test('a miner follows the same iron drop through successive visible headroom blockers', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [3, 1, 0];
  const blockers = [[1, 2, 0], [2, 2, 0]];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const drop = { id: 17, item: { id: 'minecraft:raw_iron', count: 1 }, pos: [3.2, 1.1, 0.5] };
  const removed = new Set();
  let x = 0.5;
  let aim = ore;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 1, z: 0.5 },
        crosshair: { pos: aim, block: String(aim) === String(ore) ? 'minecraft:iron_ore' : 'minecraft:stone' } };
      case 'get_blocks': return { cells: [
        ...[0, 1, 2, 3].map(i => cell(i, 0, 0)),
        ...[...blockers, ore].filter(pos => !removed.has(String(pos)))
          .map(pos => cell(...pos, String(pos) === String(ore) ? 'iron_ore' : 'stone')),
      ] };
      case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, drop.item] : [pick] };
      case 'look': aim = args.at; return {};
      case 'break_block': removed.add(String(args.pos)); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to': {
        assert.equal(args.entityId, drop.id);
        const blocked = blockers.find(pos => !removed.has(String(pos)));
        if (blocked) {
          x = blocked[0] - 0.5;
          return { arrived: false, reason: `blocked by minecraft:stone at ${blocked} (head); break it or go around` };
        }
        collected = true;
        return { arrived: true };
      }
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [50, 1, 0], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron'])), true);
  assert.deepEqual([...removed], [ore, ...blockers].map(String));
});

test('CdAf1J: clear headroom over the iron drop even when it lies near a block edge', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [-29, 63, 47];
  const head = [-29, 64, 47];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const drop = { id: 314, pos: [-28.41, 63.35, 47.43], item: { id: 'minecraft:raw_iron', count: 1 } };
  const broken = [];
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: broken.length ? { x: -27.7, y: 63, z: 47.86 } : { x: -27.36, y: 63, z: 44.5 },
        crosshair: broken.length ? { pos: head, block: 'minecraft:stone' } : { pos: ore, block: 'minecraft:iron_ore' } };
      case 'get_blocks': return { cells: [cell(-29, 62, 47), cell(-28, 62, 48),
        ...[cell(...ore, 'iron_ore'), cell(...head)].slice(broken.length)] };
      case 'get_inventory': return { mainHand: pick, slots: [pick, { ...drop.item, count: collected ? 3 : 2 }] };
      case 'look': return {};
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        if (broken.length === 1) return { arrived: false, reason: 'blocked by minecraft:stone at -29,64,47 (head)' };
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const success = await mineVisible(action, [-33, 63, 55], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron']));
  assert.deepEqual(broken, [ore, head]);
  assert.equal(success, true);
});

test('a blocked mining pickup takes the surveyed step to the drop column (7i2yXt)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const landing = [-22, 86, 8];
  const overhang = [-22, 88, 8];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, maxDamage: 59 };
  const drop = { id: 859, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [-21.27, 86.4, 8.29] };
  const cuts = [];
  let position = { x: -20.45922, y: 87, z: 8.30000001 };
  let aim;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: { pos: aim, block: String(aim) === String(landing) ? 'minecraft:stone' : 'minecraft:dirt' } };
      case 'get_blocks': return { cells: [
        cell(-21, 86, 8), cell(-22, 85, 8, 'stone'), cell(-22, 87, 7),
        cell(-21, 85, 9, 'stone'), cell(-21, 86, 9), cell(-21, 87, 9),
        ...(cuts.length ? [] : [cell(...landing, 'stone')]),
        ...(cuts.length < 2 ? [cell(...overhang)] : []),
      ] };
      case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, drop.item] : [pick] };
      case 'select_slot': return {};
      case 'look': aim = args.at; return {};
      case 'break_block': cuts.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to':
        if (args.entityId === drop.id) {
          position = { ...position, x: -20.7 };
          return { arrived: false, reason: 'blocked by minecraft:dirt at -22,87,7 (feet); break it or go around' };
        }
        assert.deepEqual(args.pos, landing);
        position = { x: -21.5, y: 86, z: 8.5 };
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [-20, 92, 12], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
  assert.deepEqual(cuts, [landing, overhang]);
});

test('vPtoh9: step down beside a diagonal coal drop without cutting the way home', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const { withinPickupWidth } = await import('./expedition-navigation.mjs');
  const ore = [1, 64, 20], step = [1, 64, 21], roof = [1, 66, 21];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131, damage: 3 };
  const drop = { id: 2036, pos: [1.62, 64.53, 20.4], item: { id: 'minecraft:coal', count: 1 } };
  const settled = { ...drop, pos: [1.88, 64, 20.13] };
  const cuts = [];
  const start = { x: 0.55, y: 65, z: 21.7 };
  let position = start, aim, scans = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: { pos: aim, block: String(aim) === String(ore) ? 'minecraft:coal_ore' : 'minecraft:dirt' } };
      case 'get_blocks': return { cells: [
        cell(0, 64, 21, 'stone'), cell(0, 65, 20, 'stone'), cell(0, 64, 20, 'stone'),
        cell(1, 63, 20, 'coal_ore'), cell(1, 63, 21, 'stone'), cell(1, 66, 20, 'dirt'),
        ...(cuts.length ? [] : [cell(...ore, 'coal_ore')]), cell(...roof, 'dirt'),
      ] };
      case 'get_inventory': {
        const { x, y, z } = position;
        const reached = y === settled.pos[1] && withinPickupWidth([x, y, z], settled.pos);
        return { mainHand: pick, slots: reached ? [pick, drop.item] : [pick] };
      }
      case 'look': aim = args.at; return {};
      case 'select_slot': return {};
      case 'break_block': cuts.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [scans++ ? settled : drop] };
      case 'go_to':
        if (args.entityId === drop.id) {
          assert.equal(position, start, 'stay on the step during the pickup delay');
          position = { x: 0.7, y: 66, z: 20.3 };
          return { arrived: false, reason: 'blocked by minecraft:dirt at 1,66,20 (feet); break it or go around' };
        }
        assert.deepEqual(args.pos, step);
        assert.deepEqual(cuts, [ore, roof]);
        position = { x: 1.5, y: 64, z: 21.6 }; // The native walk can stop short of center.
        return { arrived: true };
      case 'move':
        assert.equal(position.z, 21.6);
        assert.equal(args.ticks, 1);
        assert.equal(args.forward, true);
        assert.equal(Math.abs(args.yaw), 180);
        position = { x: 1.5, y: 64, z: 21.5 };
        return {};
      default: assert.fail(name);
    }
  };
  const route = new Set(['0,64,21', '0,65,20']);
  const mine = () => mineVisible(action, [11, 67, 7], new Set(), new Set(['minecraft:coal_ore']),
    new Set(['minecraft:coal']), route);
  assert.equal(await mine(), true, 'coal reached inventory');
  position = start;
  scans = 0;
  cuts.length = 0;
  route.add(String(roof));
  assert.equal(await mine(), false, 'leave a protected overhang intact');
  assert.deepEqual(cuts, [ore]);
});

test('a blocked pickup steps back off the rim before judging the drop (BUhTDK)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [106, 65, -109];
  const dirt = [106, 67, -109];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, maxDamage: 59 };
  const drop = { id: 1260, pos: [106.73, 65.13, -108.63], item: { id: 'minecraft:cobblestone', count: 1 } };
  const cuts = [];
  let aim;
  let position = { x: 107.30000001192093, y: 66, z: -108.34662800223416 };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: { pos: aim, block: String(aim) === String(stone) ? 'minecraft:stone' : 'minecraft:dirt' } };
      case 'get_blocks': return { cells: [
        cell(107, 65, -109, 'stone'), cell(106, 64, -109, 'stone'),
        ...[64, 65, 66].map(y => cell(107, y, -108, 'stone')),
        cell(...dirt, 'dirt'), ...(cuts.length ? [] : [cell(...stone, 'stone')]),
      ] };
      case 'get_inventory': return { mainHand: pick, slots: position.y === 65 ? [pick, drop.item] : [pick] };
      case 'look': aim = args.at; return {};
      case 'select_slot': return {};
      case 'break_block': cuts.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to':
        if (args.entityId === drop.id && cuts.length === 1) {
          position = { x: 107.30000001192093, y: 67, z: -108.2505711097648 };
          return { arrived: false, reason: 'blocked by minecraft:dirt at 106,67,-109 (feet); break it or go around' };
        }
        assert.deepEqual(args.pos, cuts.length === 1 ? [107, 66, -109] : stone);
        position = cuts.length === 1 ? { x: 107.447, y: 66, z: -108.393 } : { x: 106.5, y: 65, z: -108.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const pickedUp = await mineVisible(action, [92, 70, -101], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone']), new Set(['107,66,-108', '107,65,-109']));
  assert.deepEqual(cuts, [stone, dirt]);
  assert.equal(pickedUp, true);
});

test('quarry pickup still counts cobblestone that enters inventory before the walk request', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [-6, 76, 204];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const drop = { id: 6060, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [-6.8, 75, 204.5] };
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: -6.8, y: 75, z: 204.5 },
        crosshair: { pos: stone, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...stone, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, drop.item] : [pick] };
      case 'look': return {};
      case 'break_block': assert.deepEqual(args.pos, stone); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        collected = true;
        throw new Error('{"error":"no entity with id 6060"}');
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [-14, 80, 206], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
});

test('quarry pickup waits for inventory after reaching a freshly mined drop', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [1, 64, 0];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const drop = { id: 347, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [1.5, 64, 0.5] };
  let arrived = false;
  let pickupChecks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
        crosshair: { pos: stone, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...stone, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: arrived && ++pickupChecks >= 2 ? [pick, drop.item] : [pick] };
      case 'look': return {};
      case 'break_block': assert.deepEqual(args.pos, stone); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        assert.equal(arrived, false);
        arrived = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [50, 64, 0], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
  assert.equal(pickupChecks, 2);
});

test('a mining pickup waits for touchdown before rechecking a closer drop (NLoX4f)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [-29, 63, 47];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const drop = { id: 307, pos: [-28.55, 63.19, 47.52], item: { id: 'minecraft:raw_iron', count: 1 } };
  let walks = 0;
  let landingSamples = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const airborne = walks > 0 && ++landingSamples === 1;
        return { inWorld: true, health: 20, onGround: !airborne,
          position: walks ? { x: -29.3, y: airborne ? 63.1213 : 63, z: 48.15 } : { x: -29.49, y: 63, z: 44.49 },
          crosshair: { pos: ore, block: 'minecraft:iron_ore' } };
      }
      case 'get_blocks': return { cells: [cell(...ore, 'iron_ore')] };
      case 'get_inventory': return { mainHand: pick, slots: [pick, { ...drop.item, count: walks === 2 ? 3 : 2 }] };
      case 'look': return {};
      case 'break_block': return { broken: true };
      case 'get_entities': return { entities: [{ ...drop, distance: walks ? 1.68 : 3.18 }] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        if (++walks === 1) return { arrived: false, reason: 'timed out 1.68 blocks away',
          position: [-29.3, 64.18, 48.12], player: { onGround: false } };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [-33, 63, 55], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron'])), true);
});

test('a mining pickup retries a timed-out approach only when the drop is still closer and the player is safe', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [-17, 70, -44];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const drop = { id: 320, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [-16.6, 70.14, -43.26], distance: 3.31 };
  for (const situation of ['closer', 'same distance', 'near a threat']) {
    let walks = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20,
          position: walks ? { x: -15.7, y: 69, z: -43.1 } : { x: -13.5, y: 69, z: -43.5 },
          threats: walks && situation === 'near a threat' ? [{ distance: 2 }] : [],
          crosshair: { pos: stone, block: 'minecraft:stone' } };
        case 'get_blocks': return { cells: [cell(...stone, 'stone')] };
        case 'get_inventory': return { mainHand: pick, slots: walks === 2 ? [pick, drop.item] : [pick] };
        case 'look': return {};
        case 'break_block': assert.deepEqual(args.pos, stone); return { broken: true };
        case 'get_entities': return { entities: [{ ...drop, distance: walks && situation !== 'same distance' ? 1.56 : 3.31 }] };
        case 'go_to':
          assert.equal(args.entityId, drop.id);
          if (++walks === 1) return { arrived: false, reason: 'timed out 1.56 blocks away',
            position: [-15.7, 69.12, -43.1], player: { onGround: false } };
          return { arrived: false, reason: 'target entity is gone' };
        default: assert.fail(name);
      }
    };
    assert.equal(await mineVisible(action, [-14, 69, -42], new Set(),
      new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), situation === 'closer');
    assert.equal(walks, situation === 'closer' ? 2 : 1);
  }
});

test('i8WBac: wait for a diagonal iron drop inside the pickup box before walking off the rim', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:diamond_pickaxe', slot: 8, count: 1, maxDamage: 1561 };
  const ore = [-27, -14, -157];
  for (const [z, inReach] of [[-156.29, true], [-156.05, false]]) {
    const drop = { id: 929, pos: [-26.75, -13.42, z], item: { id: 'minecraft:raw_iron', count: 1 } };
    let scans = 0;
    let walks = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20,
          position: { x: -25.767, y: -14, z: -157.5 },
          crosshair: { pos: ore, block: 'minecraft:deepslate_iron_ore' } };
        case 'get_blocks': return { cells: [cell(...ore, 'deepslate_iron_ore'),
          cell(-26, -15, -158, 'deepslate'), cell(-27, -15, -157, 'deepslate'),
          cell(-28, -17, -157, 'deepslate')] };
        case 'get_inventory': return { slots: scans > 1 || walks ? [pick, drop.item] : [pick] };
        case 'look': return {};
        case 'select_slot': return { mainHand: pick };
        case 'break_block': assert.deepEqual(args.pos, ore); return { broken: true };
        case 'get_entities': return { entities: ++scans === 1 ? [drop] : [] };
        case 'go_to':
          assert.equal(args.entityId, drop.id);
          walks++;
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    assert.ok(await mineVisible(action, [-32, 75, -176], new Set(), new Set(['minecraft:deepslate_iron_ore']),
      new Set([drop.item.id]), new Set(), { guardExposures: true }));
    assert.equal(walks, inReach ? 0 : 1);
    assert.equal(scans, inReach ? 2 : 1);
  }
});

test('a mining pickup stays on the rim of a two-block cut but takes a one-block step', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, maxDamage: 59 };
  const start = { x: 114.5407, y: 70, z: 54.5001 };
  for (const [dropY, reachable] of [[68.13, false], [69.13, true]]) {
    const stone = [114, Math.floor(dropY), 53];
    const drop = { id: 1221, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [114.53, dropY, 53.61] };
    let position = start;
    let mined = false;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, position,
          crosshair: { pos: stone, block: 'minecraft:stone' } };
        case 'get_blocks': return { cells: [cell(114, 69, 54), cell(114, stone[1] - 1, 53, 'stone'),
          ...(mined ? [] : [cell(...stone, 'stone')])] };
        case 'get_inventory': return { mainHand: pick, slots: position === start ? [pick] : [pick, drop.item] };
        case 'look': return {};
        case 'break_block': assert.deepEqual(args.pos, stone); mined = true; return { broken: true };
        case 'get_entities': return { entities: [drop] };
        case 'go_to':
          assert.equal(args.entityId, drop.id);
          position = { x: 114.64, y: stone[1], z: 53.3 };
          return { arrived: true, position: [114.6, 70, 53.67] };
        default: assert.fail(name);
      }
    };
    const pickedUp = await mineVisible(action, [104, 70, 54], new Set(),
      new Set(['minecraft:stone']), new Set(['minecraft:cobblestone']));
    assert.equal(pickedUp, reachable, `Pickup from y=${dropY}`);
    assert.equal(position.y, reachable ? 69 : 70);
  }
});

test('pickup steps down from a ledge only when the drop still has safe footing', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [113, 73, 129];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const drop = { id: 311, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [113.35, 73.17, 129.27] };
  for (const caseName of ['dry', 'gone', 'water']) {
    let position = { x: 113.43, y: 74, z: 131.57 };
    let collected = false;
    let moves = 0;
    let landingWalks = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, position,
          crosshair: { pos: stone, block: 'minecraft:stone' } };
        case 'get_blocks':
          if (args.size[0] === 11) return { cells: [cell(...stone, 'stone')] };
          assert.deepEqual(args.center, stone);
          return { cells: [cell(113, 72, 129, 'stone'),
            ...(caseName === 'water' ? [cell(...stone, 'water')] : [])] };
        case 'look': return {};
        case 'break_block': assert.deepEqual(args.pos, stone); return { broken: true };
        case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, drop.item] : [pick] };
        case 'get_entities': return { entities: collected ? [] : [drop] };
        case 'go_to':
          if (args.entityId === drop.id) {
            position = { x: 113.35, y: 74, z: 130.11 };
            collected = caseName === 'gone';
          } else {
            assert.deepEqual(args.pos, stone);
            landingWalks++;
            position = { x: 113.26, y: 74, z: 129.68 };
          }
          return { arrived: true, position: [position.x, position.y, position.z] };
        case 'move':
          moves++;
          position = { x: 113.5, y: 73, z: 129.5 };
          collected = true;
          return {};
        default: assert.fail(name);
      }
    };
    assert.equal(await mineVisible(action, [50, 74, 0], new Set(), new Set(['minecraft:stone']),
      new Set(['minecraft:cobblestone'])), caseName !== 'water');
    assert.equal(moves, caseName === 'dry' ? 1 : 0);
    assert.equal(landingWalks, caseName === 'dry' ? 1 : 0);
  }
});

test('bvJmr6: aim at the soil above shallow stone when snow at the feet blocks the lower sightline', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [-29, 61, 1];
  const dirt = [-29, 62, 1];
  const turf = [-29, 63, 1];
  const snow = [-29, 63, 2];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const cuts = [];
  const mined = new Set();
  let dogPresent = true;
  let aim;
  const action = async (name, args) => {
    const face = [turf, dirt, stone][cuts.length];
    switch (name) {
      case 'get_blocks': return { cells: [cell(...snow, 'snow'), cell(-29, 62, 2, 'grass_block'),
        ...[cell(...turf, 'grass_block'), cell(...dirt, 'dirt'), cell(...stone, 'stone')].slice(cuts.length)] };
      case 'observe': {
        const clear = String(aim) === String(face);
        return { inWorld: true, onGround: true, health: 20, // pEUPNA: one step down, so the stone's drop is within pickup reach.
          position: { x: -28.57, y: 62, z: 2.49 },
          crosshair: clear ? { pos: face, block: ['minecraft:grass_block', 'minecraft:dirt', 'minecraft:stone'][cuts.length] }
            : { pos: snow, block: 'minecraft:snow' } };
      }
      case 'look': aim = args.at; return {};
      case 'get_inventory': return { slots: [pick, { id: 'minecraft:cobblestone', count: Number(cuts.length === 3) }] };
      case 'get_entities': return { entities: dogPresent ? [{ pos: [-28.5, 64, 1.5] }] : [] };
      case 'select_slot': return { mainHand: pick };
      case 'break_block':
        assert.deepEqual(args.pos, face);
        cuts.push(args.pos);
        return { broken: true };
      default: assert.fail(name);
    }
  };
  const quarry = () => mineVisible(action, [-39, 63, 7], mined, new Set(['minecraft:stone']),
    new Set(['minecraft:cobblestone']), new Set(), { uncoverShallowStone: true });
  assert.equal(await quarry(), false);
  assert.deepEqual(cuts, []);
  dogPresent = false;
  assert.equal(await quarry(), true);
  assert.deepEqual(cuts, [turf]);
  assert.equal(mined.size, 0);
  assert.equal(await quarry(), true);
  assert.deepEqual(cuts, [turf, dirt, stone]);
  assert.deepEqual([...mined], [String(stone)]);
});

test('the starter quarry removes the observed soil cap over nearby stone', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const home = [71, 71, 57];
  const stone = [107, 64, 28];
  const cap = [107, 65, 28];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const shovel = { id: 'minecraft:wooden_shovel', slot: 1, count: 1, maxDamage: 59 };
  let selected = 0;
  let aimed;
  const broken = [];
  let collected = false;
  const actions = async (name, args) => {
    switch (name) {
      case 'observe': {
        const pos = !broken.length && aimed && String(aimed) === String(stone) ? cap : aimed;
        return { inWorld: true, onGround: true, health: 20, position: { x: 107.5, y: 64, z: 27.5 },
          crosshair: pos && { pos, block: String(pos) === String(cap) ? 'minecraft:dirt' : 'minecraft:stone' } };
      }
      case 'get_blocks': return { cells: [cell(107, 63, 27, 'stone'), cell(...cap, 'dirt'), cell(...stone, 'stone')] };
      case 'get_inventory':
        return { slots: [pick, shovel, ...(collected ? [{ id: 'minecraft:cobblestone', count: 1 }] : [])],
          mainHand: [pick, shovel][selected], selectedSlot: selected };
      case 'look': aimed = args.at; return {};
      case 'select_slot': selected = args.slot; return { mainHand: [pick, shovel][selected] };
      case 'break_block':
        broken.push(args.pos);
        return { broken: true };
      case 'get_entities': return { entities: args.type === 'item'
        ? [{ id: 17, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [107.5, 64, 28.5], distance: 1 }] : [] };
      case 'go_to': collected = true; return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await mineVisible(actions, home, new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone']), new Set(), { uncoverShallowStone: true }));
  assert.deepEqual(broken, [cap, stone]);
});

test('the stone kit retrieves cobblestone one step below through observed dry headroom', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [1, 63, 0];
  const dirt = [1, 65, 0];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const floor = [cell(0, 63, 0), cell(1, 62, 0)];
  const cut = [];
  let aim;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
        crosshair: { pos: aim, block: String(aim) === String(dirt) ? 'minecraft:dirt' : 'minecraft:stone' } };
      case 'get_blocks': return { cells: [...floor, cell(...dirt, 'dirt'), ...(cut.length ? [] : [cell(...stone, 'stone')])] };
      case 'get_inventory': return { slots: collected ? [pick, { id: 'minecraft:cobblestone', count: 1 }] : [pick],
        mainHand: pick };
      case 'look': aim = args.at; return {};
      case 'break_block': cut.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [{ id: 17, item: { id: 'minecraft:cobblestone', count: 1 },
        pos: [1.5, 63.3, 0.5], distance: 1.2 }] };
      case 'select_slot': return { selectedSlot: args.slot };
      case 'go_to':
        assert.equal(args.entityId, 17);
        if (cut.length < 2) return { arrived: false, reason: 'blocked by minecraft:dirt at 1,65,0 (head); break it or go around' };
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [50, 64, 0], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
  assert.deepEqual(cut, [stone, dirt]);
});

test('the miner takes reachable iron at the actual crosshair when it lands on a neighboring block', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [5, 34, 83];
  const coveredOre = [5, 33, 83];
  const stone = [5, 35, 83];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const mined = new Set();
  let hit = { pos: stone, block: 'minecraft:stone' };
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 6.5, y: 34, z: 83.3 },
        crosshair: hit };
      case 'get_blocks': return { cells: [cell(...stone), cell(...ore, 'iron_ore'), cell(...coveredOre, 'iron_ore')] };
      case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, { id: 'minecraft:raw_iron', count: 1 }] : [pick] };
      case 'look':
        hit = String(args.at) === String(coveredOre) ? { pos: ore, block: 'minecraft:iron_ore' }
          : { pos: stone, block: 'minecraft:stone' };
        return {};
      case 'break_block':
        assert.deepEqual(args.pos, ore);
        collected = true;
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [-7, 78, 156], mined, new Set(['minecraft:iron_ore']),
    new Set(['minecraft:raw_iron'])), true);
  assert.deepEqual([...mined], [String(ore)]);
});

test('PXh70Q: aim down the open quarry at stone beyond the nearest twelve blocked targets', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const position = { x: 119.2194, y: 90, z: -27.4897 };
  const wall = [116, 89, -28];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, count: 1, damage: 10, maxDamage: 131 };
  // Survey 2156, layers from Y=89 up. Each row runs east from X=116.
  const blocks = { s: 'stone', d: 'dirt', g: 'grass_block', t: 'torch' };
  const layers = [
    ['ssssss', 's..t.s', 's..sss', 'ssssss'],
    ['ssssss', 's....s', 's...ss', 'dddddd'],
    ['dddssd', 'dddddd', 'dd...g', 'dddddd'],
  ];
  const cells = layers.flatMap((rows, y) => rows.flatMap((row, z) => [...row].flatMap((id, x) =>
    id === '.' ? [] : [cell(116 + x, 89 + y, -30 + z, blocks[id])])));
  let crosshair, collected = false;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position, crosshair };
    if (name === 'get_blocks') return { origin: [116, 89, -30], size: [6, 3, 4], cells };
    if (name === 'get_inventory') return { mainHand: pick, slots: [pick, { id: 'minecraft:cobblestone', count: collected ? 2 : 1 }] };
    if (name === 'look') {
      assert.deepEqual(args.at, wall);
      crosshair = { pos: wall, block: 'minecraft:stone' };
      return {};
    }
    if (name === 'break_block') {
      assert.deepEqual(args.pos, wall);
      collected = true;
      return { broken: true };
    }
    if (name === 'get_entities') return { entities: [] };
    assert.fail(name);
  };
  assert.equal(await mineVisible(action, [124, 94, -26], new Set(), new Set(['minecraft:stone']),
    new Set(['minecraft:cobblestone']), new Set(['119,89,-28', '120,90,-28'])), true);
});

test('KyUpMg: leave buried ore alone until a cut exposes a face', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [2, 64, 0];
  const cells = [cell(...ore, 'iron_ore'), cell(2, 65, 0, 'dirt'), cell(2, 63, 0),
    cell(3, 64, 0, 'coal_ore'), cell(2, 64, -1), cell(2, 64, 1), cell(1, 64, 0)];
  const looks = [];
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'look') { looks.push(args.at); return {}; }
    assert.fail(name);
  };
  const mined = new Set();
  const mine = () => mineVisible(action, [16, 64, 0], mined, new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron']));
  assert.equal(await mine(), false);
  assert.deepEqual(looks, []);
  cells.pop();
  assert.equal(await mine(), false);
  assert.deepEqual(looks, [ore]);
  assert.equal(mined.size, 0, 'Seeing a face alone earns no ore');
});

test('KyUpMg: aim at the exposed coal face above the stair lip', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [-176, 63, 32];
  const support = [-176, 62, 32];
  const position = { x: -175.3457, y: 61, z: 33.3 };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 1, count: 1, maxDamage: 131 };
  let hit;
  let collected = false;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position, crosshair: hit };
    if (name === 'get_blocks') return { cells: [cell(...ore, 'coal_ore'), cell(...support)] };
    if (name === 'get_inventory') return { mainHand: pick, slots: collected ? [pick, { id: 'minecraft:coal', count: 1 }] : [pick] };
    if (name === 'look') {
      hit = { pos: support, block: 'minecraft:stone' };
      if (!args.at) {
        const yaw = args.yaw * Math.PI / 180;
        const toFace = (ore[2] + 1 - position.z) / Math.cos(yaw);
        const x = position.x - Math.sin(yaw) * toFace;
        const y = position.y + 1.62 - Math.tan(args.pitch * Math.PI / 180) * toFace;
        if (x > ore[0] && x < ore[0] + 1 && y > ore[1] && y < ore[1] + 1) hit = { pos: ore, block: 'minecraft:coal_ore' };
      }
      return {};
    }
    if (name === 'break_block') {
      assert.deepEqual(args.pos, ore);
      collected = true;
      return { broken: true };
    }
    if (name === 'get_entities') return { entities: [] };
    assert.fail(name);
  };
  assert.equal(await mineVisible(action, [-118, 67, 14], new Set(), new Set(['minecraft:coal_ore']),
    new Set(['minecraft:coal']), new Set([String(support)])), true);
  assert.equal(collected, true);
});

test('the miner aims at the exposed side of ore under an overhang', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [5, 73, -3];
  const support = [5, 74, -3];
  const position = { x: 6.5126, y: 73, z: -2.3951 };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 1, count: 1, maxDamage: 131 };
  const breaks = [];
  let hit;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: hit && { pos: hit, block: hit === support ? 'minecraft:stone' : 'minecraft:iron_ore' } };
      case 'get_blocks': return { cells: [cell(...ore, 'iron_ore'), cell(...support)] };
      case 'get_inventory': return { mainHand: pick, slots: breaks.length
        ? [pick, { id: 'minecraft:raw_iron', count: 1 }] : [pick] };
      case 'look': {
        if (args.at) {
          assert.deepEqual(args.at, ore);
          hit = support;
        } else {
          const yaw = args.yaw * Math.PI / 180;
          const pitch = args.pitch * Math.PI / 180;
          const toFace = (ore[0] + 1 - position.x) / -Math.sin(yaw);
          const faceY = position.y + 1.62 - Math.tan(pitch) * toFace;
          const faceZ = position.z + Math.cos(yaw) * toFace;
          assert.ok(faceY > ore[1] && faceY < ore[1] + 1, 'Aim enters the exposed side below the overhang');
          assert.ok(faceZ > ore[2] && faceZ < ore[2] + 1, 'Aim stays within the ore face');
          hit = ore;
        }
        return {};
      }
      case 'break_block':
        breaks.push(args.pos);
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  for (const protectedGround of [new Set(), new Set([String(support)])]) {
    assert.equal(await mineVisible(action, [50, 64, 0], new Set(), new Set(['minecraft:iron_ore']),
      new Set(['minecraft:raw_iron']), protectedGround), true);
    assert.deepEqual(breaks.splice(0), [ore]);
  }
});

test('the quarry changes tools at the soil-to-stone boundary and keeps the pickaxe off dirt', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, damage: 0, maxDamage: 131 };
  const shovel = { id: 'minecraft:wooden_shovel', slot: 1, count: 1, damage: 0, maxDamage: 59 };
  const pos = [1, 1, 0];
  let slots = [pick, shovel];
  let selectedSlot = 0;
  let block = 'minecraft:dirt';
  const breaking = [];
  const action = async (name, args) => {
    const mainHand = () => slots.find(stack => stack.slot === selectedSlot);
    if (name === 'look') return {};
    if (name === 'observe') return { crosshair: { pos, block } };
    if (name === 'get_inventory') return { selectedSlot, mainHand: mainHand(), slots };
    if (name === 'select_slot') {
      selectedSlot = args.slot;
      return { mainHand: mainHand() };
    }
    assert.equal(name, 'break_block');
    breaking.push(mainHand()?.id);
    return { broken: true };
  };
  assert.ok((await breakVisible(action, pos))?.broken);
  block = 'minecraft:iron_ore';
  assert.ok((await breakVisible(action, pos))?.broken);
  block = 'minecraft:grass_block';
  slots = [pick];
  assert.ok((await breakVisible(action, pos))?.broken);
  block = 'minecraft:iron_ore';
  slots = [{ ...pick, id: 'minecraft:wooden_pickaxe' }];
  assert.equal(await breakVisible(action, pos), null);
  assert.deepEqual(breaking, [shovel.id, pick.id, undefined]);
});

test('an animal masking a stair block can be avoided by aiming at its exposed edge (uXIBSa)', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const pos = [50, 87, 67];
  const animal = { type: 'entity', id: 5021, entity: 'minecraft:trader_llama' };
  const player = { inWorld: true, onGround: true, position: { x: 51.7, y: 85, z: 67.3 } };
  const broken = [];
  let edgeVisible = true;
  let aim;
  const action = async (name, args) => {
    switch (name) {
      case 'look': aim = args; return {};
      case 'observe': return { ...player, crosshair: edgeVisible && Math.abs(aim.pitch) < 22
        ? { type: 'block', pos, block: 'minecraft:grass_block' } : animal };
      case 'get_inventory': return { slots: [] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      default: assert.fail(`Unexpected control while an animal is in the way: ${name}`);
    }
  };
  assert.ok((await breakVisible(action, pos))?.broken);
  assert.deepEqual(broken, [pos]);
  edgeVisible = false;
  assert.equal(await breakVisible(action, pos), null);
  assert.deepEqual(broken, [pos]);
});

test('lhfSIs: aim above the sand step that hides the center of the exit cut', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const target = [-191, 62, 655];
  const support = [-191, 61, 655];
  const position = { x: -191.3, y: 60, z: 655.505 };
  const cuts = [];
  let aim;
  const action = async (name, args) => {
    if (name === 'look') { aim = args; return {}; }
    if (name === 'observe') {
      // At the west face the center ray is only 61.95 blocks high, still in the supporting step.
      const radians = Math.PI / 180;
      const run = (target[0] - position.x) / -Math.sin(aim.yaw * radians);
      const y = position.y + 1.62 - run * Math.tan(aim.pitch * radians);
      const z = position.z + run * Math.cos(aim.yaw * radians);
      const pos = y >= 62 && y < 63 && Math.floor(z) === 655 ? target : support;
      return { inWorld: true, onGround: true, position, crosshair: { type: 'block', pos, block: 'minecraft:sand' } };
    }
    if (name === 'get_inventory') return { slots: [] };
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    return { broken: true };
  };
  assert.ok((await breakVisible(action, target))?.broken);
  assert.deepEqual(cuts, [target]);
});

test('a quarry cut reaches the exposed dirt face below an overhang (f8SV8M)', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const pos = [12, 63, 21];
  const overhang = [12, 64, 21];
  const player = { inWorld: true, onGround: true,
    position: { x: 12.032673081227571, y: 63, z: 22.30000001192093 } };
  let aim;
  let faceOpen = true;
  const broken = [];
  const action = async (name, args) => {
    switch (name) {
      case 'look': aim = args; return {};
      case 'observe': {
        // The near face is at z=22. The center aim hits the block directly above it.
        const radians = Math.PI / 180;
        const distance = (player.position.z - 22) / -Math.cos(aim.yaw * radians);
        const x = player.position.x - distance * Math.sin(aim.yaw * radians);
        const y = player.position.y + 1.62 - distance * Math.tan(aim.pitch * radians);
        const visible = faceOpen && x >= 12 && x < 13 && y >= 63 && y < 64;
        return { ...player, crosshair: { type: 'block', pos: visible ? pos : overhang, block: 'minecraft:dirt' } };
      }
      case 'get_inventory': return { slots: [] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.ok((await breakVisible(action, pos))?.broken);
  assert.deepEqual(broken, [pos]);
  faceOpen = false;
  assert.equal(await breakVisible(action, pos), null);
  assert.deepEqual(broken, [pos]);
});

test('lHDcjF: a quarry stair cuts the thin snow layer the middle aim passes over', async () => {
  const { descendQuarry } = await import('./expedition-home.mjs');
  const cells = [cell(81, 62, 554, 'dirt'), cell(82, 62, 554, 'dirt'), cell(82, 63, 554), cell(82, 64, 554, 'snow'),
    cell(80, 60, 554, 'dirt'), cell(80, 61, 554, 'dirt'), cell(80, 62, 554, 'dirt'), cell(80, 63, 554),
    cell(80, 64, 554, 'snow')];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 81.3, y: 63, z: 554.5 } };
  let aim;
  const broken = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: cells.filter(c => !broken.includes(String([c.x, c.y, c.z]))) };
      case 'look': aim = args; return {};
      case 'observe': {
        let pos = aim?.at;
        if (String(pos) === '80,64,554') pos = [77, 64, 554];
        if (aim && !aim.at) pos = [80, 64, 554];
        return { ...player, crosshair: pos && { type: 'block', pos,
          block: cells.find(c => String([c.x, c.y, c.z]) === String(pos))?.b ?? 'minecraft:snow' } };
      }
      case 'get_inventory': return { selectedSlot: 0, slots: [] };
      case 'break_block': broken.push(String(args.pos)); return { broken: true };
      case 'go_to':
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(player.position) };
      default: assert.fail(name);
    }
  };
  const landing = await descendQuarry(action, player, [0, 64, 0], [], new Set());
  assert.deepEqual(landing, [80, 62, 554]);
  assert.ok(broken.includes('80,64,554') && broken.includes('80,63,554'), String(broken));
});

test('packing a starter table can clear the leaf block actually in its sightline', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const table = [-461, 69, -292];
  const obstruction = [-462, 70, -292];
  const broken = [];
  const action = async (name, args) => {
    if (name === 'look') return {};
    if (name === 'observe') return { crosshair: broken.length
      ? { pos: table, block: 'minecraft:crafting_table' }
      : { pos: obstruction, block: 'minecraft:oak_leaves' } };
    if (name === 'get_inventory') return { slots: [] };
    assert.equal(name, 'break_block');
    broken.push(args.pos);
    return { broken: true };
  };
  assert.equal(await breakVisible(action, table), null);
  assert.ok((await breakVisible(action, table, undefined, { clearNearbyLeaves: true }))?.broken);
  assert.deepEqual(broken, [obstruction, table]);
});

test('a route to an elevated camp climbs instead of stopping directly below it', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const terrain = [
    cell(0, 0, 0), cell(1, 0, 0), cell(2, 0, 0),
    cell(0, 1, 1), cell(1, 2, 1), cell(2, 3, 1), cell(2, 3, 0),
  ];
  assert.deepEqual(dryWaypoint(terrain, [0, 1, 0], [], [2, 4, 0]), [0, 2, 1]);
});

test('Nether powder crafting spends only as many rods as needed when resuming', async () => {
  const { craftBlazePowder } = await import('./expedition-blaze-rods.mjs');
  const powderItem = 'minecraft:blaze_powder';
  let powder = 10;
  let rods = 2;
  const action = async name => {
    assert.equal(name, 'get_inventory');
    return { slots: [{ id: powderItem, count: powder }, { id: 'minecraft:blaze_rod', count: rods }] };
  };
  const craft = async (item, amount) => {
    assert.equal(item, powderItem);
    assert.equal(amount, 2);
    powder += amount;
    rods--;
  };
  await craftBlazePowder(action, craft, 12);
  await craftBlazePowder(action, craft, 12);
  assert.equal(powder, 12);
  assert.equal(rods, 1);
});

test('the respawn route picks up the original dropped guide before the remaining gear', async () => {
  const { recoverDroppedLoadout } = await import('./expedition-home.mjs');
  const guide = 'mushroom_yorkie:field_guide';
  const picked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, position: { x: 11.5, y: 64, z: 10.5 } };
      case 'get_entities': return { entities: [
        { id: 10, item: { id: 'minecraft:stone_pickaxe' }, pos: [10.2, 64, 10] },
        { id: 11, item: { id: guide }, pos: [10.8, 64, 10] },
        { id: 12, item: { id: 'minecraft:coal' }, pos: [11, 61, 11] },
      ] };
      case 'go_to':
        assert.equal(args.stopDistance, 0.3, 'The native bridge requires at least 0.3 blocks');
        picked.push(args.entityId);
        return { arrived: true };
      case 'get_inventory': return { slots: picked.includes(11) ? [{ id: guide, count: 1 }] : [] };
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  await recoverDroppedLoadout(action, [10, 64, 10]);
  assert.deepEqual(picked, [11, 10]);
});

test('the respawn route can verify the original live companion when the guide is gone', async () => {
  const { recoverDroppedLoadout } = await import('./expedition-home.mjs');
  const companionUuid = '032ed6d2-13a5-466b-8750-1f1b02ce3e36';
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 15, position: { x: 10, y: 64, z: 10 } };
      case 'get_inventory': return { slots: [
        { id: 'minecraft:stone_pickaxe', count: 1 },
        { id: 'minecraft:furnace', count: 1 },
      ] };
      case 'get_entities': return { entities: args.type === 'mushroom_yorkie:mushroom_yorkie'
        ? [{ uuid: companionUuid, health: 5 }] : [] };
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await recoverDroppedLoadout(action, [10, 64, 10], { companionUuid }), 'companion');
});

test('visible gear selects direct recovery in safe daylight, then equips the shield', async () => {
  const { daylightLoadoutIsVisible, recoverDroppedLoadout } = await import('./expedition-home.mjs');
  const guide = 'mushroom_yorkie:field_guide';
  const shield = 'minecraft:shield';
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
    health: 18.3, food: 17, timeOfDay: 2_200,
    position: { x: -20.5, y: 63, z: 51.5 } };
  const destination = [-21, 63, 51];
  const picked = [];
  let equipped = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_entities': return { entities: [
        { id: 10, item: { id: shield }, pos: [-18.7, 64, 51.7] },
        { id: 11, item: { id: guide }, pos: [-21.3, 63, 51.5] },
      ] };
      case 'go_to': picked.push(args.entityId); return { arrived: true };
      case 'get_container': return { slots: [{ id: shield, section: 'player', slot: 38 }] };
      case 'click_slot':
        assert.deepEqual(args, { slot: 38, action: 'swap', hotbar: 40 });
        equipped = true;
        return {};
      case 'get_inventory': return { slots: [
        ...picked.includes(10) ? [{ id: shield, slot: equipped ? 40 : 2, count: 1 }] : [],
        ...picked.includes(11) ? [{ id: guide, slot: 3, count: 1 }] : [],
      ] };
      default: assert.fail(name);
    }
  };
  assert.equal(await daylightLoadoutIsVisible(action, { ...player, timeOfDay: 14_000 }, destination), false);
  assert.equal(await daylightLoadoutIsVisible(action, player, [0, 63, 0]), false);
  assert.equal(await daylightLoadoutIsVisible(action, player, destination), true);
  assert.equal(await recoverDroppedLoadout(action, destination, { direct: true }), 'guide');
  assert.deepEqual(picked, [11, 10]);
  assert.equal(equipped, true);
});

test('recovery widens its distance from pursuing zombies before returning to gear', async () => {
  const { recoverDroppedLoadout } = await import('./expedition-home.mjs');
  const zombie = { id: 36, type: 'minecraft:zombie', pos: [8.2, 64, 0.5], distance: 7.7, hostile: true };
  const guide = 'mushroom_yorkie:field_guide';
  const floor = Array.from({ length: 9 }, (_, x) => cell(-x, 63, 0));
  let retreated = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, health: 20, threats: retreated ? [] : [zombie],
          position: { x: retreated ? -5.5 : 0.5, y: 64, z: 0.5 } };
      case 'get_entities':
        return { entities: args.type === 'item'
          ? [{ id: 80, item: { id: guide }, pos: [-5, 64, 0] }] : [zombie] };
      case 'get_blocks':
        return { cells: floor };
      case 'go_to':
        if (args.pos) {
          assert.ok(args.pos[0] < 0);
          retreated = true;
          return { arrived: true, position: args.pos };
        }
        assert.ok(retreated);
        assert.equal(args.entityId, 80);
        collected = true;
        return { arrived: true };
      case 'get_inventory':
        return { slots: collected ? [{ id: guide, count: 1 }] : [] };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await recoverDroppedLoadout(action, [-5, 64, 0]), 'guide');
});

test('a gear recovery with low health stops before approaching the old death location', async () => {
  const { recoverDroppedLoadout } = await import('./expedition-home.mjs');
  await assert.rejects(recoverDroppedLoadout(async name => {
    assert.equal(name, 'observe');
    return { inWorld: true, health: 5, position: { x: 11.5, y: 64, z: 10.5 } };
  }, [10, 64, 10]), /return to the dropped gear became unsafe/);
});

test('plank restocking picks up a fallen log before leaving the chopped tree', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const camp = [182, 70, -168];
  const logs = [
    { id: 545, item: { id: 'minecraft:oak_log' }, pos: [182.26, 69, -168.87] },
    { id: 561, item: { id: 'minecraft:oak_log' }, pos: [182.88, 69, -168.12] },
    { id: 562, item: { id: 'minecraft:oak_log' }, pos: [183, 66, -168] },
  ];
  let stock = [{ id: 'minecraft:oak_planks', count: 4 }];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 182.7, y: 70, z: -167.93 } };
      case 'scan_blocks': return { matches: [] };
      case 'get_entities': return { entities: logs };
      case 'go_to':
        assert.equal(args.entityId, 561);
        stock.push({ id: 'minecraft:oak_log', count: 1 });
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await ensurePlanks(action, async (item, quantity) => {
    assert.equal(item, 'minecraft:oak_planks');
    stock = [{ id: item, count: stock[0].count + quantity }];
  }, 8, undefined, { camp }), true);
  assert.equal(stock[0].count, 8);
});

test('timber scouting leaves a failed canopy log for a reachable trunk found farther away', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const canopy = [0, 69, 0];
  const trunk = [15, 64, 0];
  let x = 0.5;
  let lookedAt;
  let stock = [{ id: 'minecraft:oak_planks', count: 2 }];
  const approached = [];
  const broken = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
        crosshair: lookedAt === trunk ? { pos: trunk, block: 'minecraft:oak_log' } : undefined };
      case 'scan_blocks': {
        const positions = args.radius > 12 || x >= 5 ? [canopy, trunk] : [canopy];
        return { matches: [{ name: 'minecraft:oak_log', positions }] };
      }
      case 'get_blocks': return { cells: Array.from({ length: 17 }, (_, i) => cell(i, 63, 0, 'grass_block')) };
      case 'go_to':
        if (args.entityId === 11) {
          stock.push({ id: 'minecraft:oak_log', count: 1 });
        } else if (args.maxTicks === 65) {
          approached.push(args.pos);
          if (args.pos === canopy) return { arrived: false, reason: 'timed out above the ground' };
        } else {
          assert.ok(args.pos[0] > x, 'walk toward the other trunk');
          x = args.pos[0] + 0.5;
        }
        return { arrived: true };
      case 'look': lookedAt = args.at; return {};
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [{ id: 11, item: { id: 'minecraft:oak_log' } }] };
      default: assert.fail(name);
    }
  };
  await ensurePlanks(action, async (item, count) => { stock = [{ id: item, count: 2 + count }]; }, 3);
  assert.deepEqual(approached, [canopy, trunk]);
  assert.deepEqual(broken, [trunk]);
  assert.equal(stock[0].count, 6);
});

test('a log cut from above is collected after it falls into reach', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const log = [1, 69, 0];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
  const axe = { id: 'minecraft:stone_axe', slot: 1, maxDamage: 131 };
  const stock = [axe];
  let selected = false;
  let scans = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock, mainHand: selected ? axe : undefined };
      case 'scan_blocks': return { matches: [{ name: 'minecraft:oak_log', positions: [log] }] };
      case 'look': return {};
      case 'observe': return { ...player, crosshair: { pos: log, block: 'minecraft:oak_log' } };
      case 'select_slot': selected = args.slot === axe.slot; return { mainHand: axe };
      case 'break_block': return { broken: true };
      case 'get_entities':
        return { entities: ++scans < 2 ? [] : [{ id: 11, item: { id: 'minecraft:oak_log' } }] };
      case 'go_to':
        if (args.entityId === 11) stock.push({ id: 'minecraft:oak_log', count: 1 });
        return { arrived: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await ensurePlanks(action, async (item, count) => stock.push({ id: item, count }), 3);
  assert.equal(stock.at(-1).id, 'minecraft:oak_planks');
  assert.ok(selected, 'use the owned axe for chopping timber');
});

test('starter timber pickup clears head-level leaves after cutting a log', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const trunk = [4, 69, 4];
  const leaves = [4, 71, 3];
  const drop = { id: 574, pos: [4.25, 69.5, 4], item: { id: 'minecraft:oak_log' } };
  const stock = [];
  const broken = [];
  let pickups = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 3.7, y: 70, z: 3.7 },
        crosshair: { pos: trunk, block: 'minecraft:oak_log' } };
      case 'scan_blocks': return { matches: [{ name: 'minecraft:oak_log', positions: [trunk] }] };
      case 'get_blocks': return { cells: [] };
      case 'get_inventory': return { slots: stock };
      case 'look': return {};
      case 'get_entities': return { entities: [drop] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        if (!args.entityId) return { arrived: true };
        pickups++;
        if (broken.length < 2) return { arrived: false, position: [3.7, 70, 3.7],
          reason: 'blocked by minecraft:oak_leaves at 4,71,3 (head); break it or go around' };
        stock.push({ id: 'minecraft:oak_log', count: 1 });
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  await ensurePlanks(action, async (item, count) => stock.push({ id: item, count }), 4);
  assert.deepEqual(broken, [trunk, leaves]);
  assert.equal(pickups, 2);
  assert.ok(stock.some(stack => stack.id === 'minecraft:oak_planks' && stack.count === 4));
});

test('the player clears tall grass from the crosshair before packing the camp furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-226, 69, -120];
  const grass = [-225, 70, -119];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, maxDamage: 131 };
  const broken = [];
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe':
        return { crosshair: broken.length ? { pos: furnace, block: 'minecraft:furnace' }
          : { pos: grass, block: 'minecraft:tall_grass' } };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnace);
        assert.deepEqual(broken, [grass, furnace]);
        pickedUp = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(pickedUp);
});

test('packing the furnace follows the item that fell onto the lower bank', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-14, 79, 156];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 6, maxDamage: 131 };
  const walks = [];
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { crosshair: { pos: furnace, block: 'minecraft:furnace' } };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'break_block': return { broken: true };
      case 'get_entities': return { entities: [
        { id: 60, pos: [-13.5, 79, 156.5], item: { id: 'minecraft:birch_log' } },
        { id: 61, pos: [-14.875, 78, 157.475], item: { id: 'minecraft:furnace' } },
      ] };
      case 'go_to':
        walks.push(args.pos ?? args.entityId);
        if (args.entityId === 61) pickedUp = true;
        return { arrived: true, position: args.entityId ? [-14.875, 78, 157.475] : [-13.39, 79.56, 156.66] };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.deepEqual(walks, [furnace, 61]);
});

test('the player clears the spruce leaf block that hides the camp furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [120, 71, 206];
  const leaves = [120, 72, 206];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 3, maxDamage: 131 };
  const broken = [];
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { crosshair: broken.length ? { pos: furnace, block: 'minecraft:furnace' }
        : { pos: leaves, block: 'minecraft:spruce_leaves' } };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnace);
        assert.deepEqual(broken, [leaves, furnace]);
        pickedUp = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(pickedUp);
});

test('ykpvvo: walk around the gap when the direct pickup would drop us off the bank', async () => {
  const { collectCampFurnace } = await import('./expedition-home.mjs');
  const furnace = [116, 101, 580];
  const drop = { id: 1799, pos: [116.78, 101, 580.88], item: { id: 'minecraft:furnace', count: 1 } };
  const cells = [cell(115, 100, 578, 'grass_block'), cell(115, 100, 579, 'grass_block'),
    cell(115, 101, 580, 'grass_block'), cell(115, 100, 580, 'dirt'), cell(116, 100, 580, 'grass_block')];
  let position = [115.76, 101, 578.89];
  const walks = [];
  let direct = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: String(position) === String(furnace) ? [drop.item] : [] };
      case 'get_entities': return { entities: [drop] };
      case 'observe': {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z } };
      }
      case 'get_blocks': return { cells };
      case 'look': return {};
      case 'go_to':
        if (args.entityId != null) {
          direct++;
          return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped', position };
        }
        walks.push(args.pos);
        position = args.pos;
        return { arrived: true, position };
      default: assert.fail(name);
    }
  };
  assert.equal(await collectCampFurnace(action, furnace, 0), true);
  assert.equal(direct, 1);
  assert.deepEqual(walks, [[115, 102, 580], furnace]);
});

test('RWFOUU: aim under the canopy to pack a furnace from the bank where we just used it', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-88, 66, 59];
  const position = { x: -83.34393, y: 66, z: 58.49817 };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131 };
  let hit, packed = false;
  const broken = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: packed ? [pick, { id: 'minecraft:furnace', count: 1 }] : [pick], mainHand: pick };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position, crosshair: hit };
      case 'look': {
        // The initial ray enters the canopy at z=59. A lower ray must still hit the east face of the furnace.
        const yaw = (args.yaw ?? 76.44724) * Math.PI / 180;
        const pitch = (args.pitch ?? 14.68049) * Math.PI / 180;
        const leafDistance = (59 - position.z) / Math.cos(yaw);
        const faceDistance = (position.x + 87) / Math.sin(yaw);
        const faceHeight = position.y + 1.62 - faceDistance * Math.tan(pitch);
        const faceZ = position.z + faceDistance * Math.cos(yaw);
        hit = position.y + 1.62 - leafDistance * Math.tan(pitch) >= 67
          ? { type: 'block', block: 'minecraft:oak_leaves', pos: [-86, 67, 59] }
          : faceHeight >= 66 && faceHeight < 67 && faceZ >= 59 && faceZ < 60
            ? { type: 'block', block: 'minecraft:furnace', pos: furnace } : { type: 'miss' };
        return {};
      }
      case 'get_blocks': return { cells: [] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnace);
        assert.deepEqual(broken, [furnace]);
        packed = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await recoverPlacedFurnace(action, furnace));
  assert.ok(packed);
});

test('the player shovels the supported grass beside a furnace screened by leaves', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-9, 75, 144];
  const leaves = [[-9, 76, 145], [-9, 76, 144]];
  const grass = [-9, 75, 145];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 2, maxDamage: 131 };
  const shovel = { id: 'minecraft:wooden_shovel', slot: 3, maxDamage: 59 };
  const broken = [];
  let aim;
  let mainHand = pickaxe;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': aim = args; return {};
      case 'observe': {
        const crosshair = Number.isFinite(aim.pitch)
          ? (broken.includes(grass) ? { pos: furnace, block: 'minecraft:furnace' } : { pos: grass, block: 'minecraft:grass_block' })
          : { pos: leaves[Math.min(broken.length, 1)], block: 'minecraft:oak_leaves' };
        return { inWorld: true, onGround: true, health: 20, position: { x: -9.3, y: 75, z: 145.3 }, crosshair };
      }
      case 'get_blocks': return { cells: [cell(-9, 74, 145, 'dirt')] };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, shovel, { id: 'minecraft:furnace', count: 1 }] : [pickaxe, shovel], mainHand };
      case 'select_slot':
        mainHand = [pickaxe, shovel].find(tool => tool.slot === args.slot);
        return { mainHand };
      case 'break_block':
        if (String(args.pos) === String(grass)) assert.equal(mainHand, shovel);
        if (String(args.pos) === String(furnace)) assert.equal(mainHand, pickaxe);
        broken.push([leaves[0], grass, furnace].find(pos => String(pos) === String(args.pos)));
        return { broken: true };
      case 'go_to': pickedUp = true; return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.deepEqual(broken, [leaves[0], grass, furnace]);
});

test('packing a low furnace clears the supported birch log on the sightline', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-69, 68, -157];
  const log = [-69, 68, -156];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 2, maxDamage: 131 };
  const broken = [];
  let mainHand = pickaxe;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x: -68.46, y: 68, z: -154.7 },
          crosshair: broken.length ? { pos: furnace, block: 'minecraft:furnace' }
            : { pos: log, block: 'minecraft:birch_log' } };
      case 'get_blocks': return { cells: [cell(-69, 67, -156, 'dirt')] };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe], mainHand };
      case 'select_slot':
        mainHand = args.slot === pickaxe.slot ? pickaxe : undefined;
        return { mainHand };
      case 'break_block':
        assert.equal(mainHand, broken.length ? pickaxe : undefined);
        broken.push(args.pos);
        return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnace);
        pickedUp = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.deepEqual(broken, [log, furnace]);
});

test('the player steps onto dry ground beside Mushroom before packing the camp furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [252, 83, 149];
  const side = [251, 83, 149];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, maxDamage: 131 };
  const cells = [cell(251, 82, 150), cell(251, 82, 149), cell(252, 83, 149, 'furnace')];
  let position = [251.38, 83, 150.46];
  let moved = false;
  let broken = false;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: moved ? { pos: furnace, block: 'minecraft:furnace' }
            : { type: 'entity', id: 3340, entity: 'mushroom_yorkie:mushroom_yorkie' } };
      }
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'go_to':
        assert.deepEqual(args.pos, broken ? furnace : side);
        if (broken) pickedUp = true;
        else moved = true;
        position = args.pos;
        return { arrived: true, position };
      case 'break_block':
        assert.ok(moved);
        assert.deepEqual(args.pos, furnace);
        broken = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(pickedUp);
});

test('matching wool switches recipes for mixed dye ingredients and wool colors', async () => {
  const { matchWoolWithDye } = await import('./expedition-home.mjs');
  const stacks = new Map([
    ['minecraft:white_wool', 1],
    ['minecraft:black_wool', 1],
    ['minecraft:light_gray_wool', 1],
    ['minecraft:azure_bluet', 1],
    ['minecraft:oxeye_daisy', 1],
  ]);
  const inventory = () => ({ slots: Array.from(stacks, ([id, count]) => ({ id, count })) });
  const dye = 'minecraft:light_gray_dye';
  const wool = 'minecraft:light_gray_wool';
  const ingredientByOutput = new Map([
    [dye, ['minecraft:azure_bluet', 'minecraft:oxeye_daisy']],
    [wool, ['minecraft:white_wool', 'minecraft:black_wool']],
  ]);
  const craft = async (item, quantity) => {
    const ingredient = ingredientByOutput.get(item).find(id => stacks.get(id));
    assert.ok(stacks.get(ingredient) >= quantity, 'The selected native recipe uses only one ingredient type');
    stacks.set(ingredient, stacks.get(ingredient) - quantity);
    if (item === wool) {
      assert.ok(stacks.get(dye) >= quantity);
      stacks.set(dye, stacks.get(dye) - quantity);
    }
    stacks.set(item, (stacks.get(item) ?? 0) + quantity);
  };
  const action = async name => {
    assert.equal(name, 'get_inventory');
    return inventory();
  };
  assert.equal(await matchWoolWithDye(action, craft, inventory()), 'light_gray');
  assert.equal(stacks.get(wool), 3);
});

test('the player steps around the crafting table blocking the camp furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-139, 75, -513];
  const table = [-139, 75, -512];
  const side = [-138, 75, -513];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 6, maxDamage: 131 };
  const cells = [cell(-138, 74, -512), cell(-138, 74, -513),
    cell(...furnace, 'furnace'), cell(...table, 'crafting_table')];
  let position = [-137.57, 75, -511.26];
  let moved = false;
  let broken = false;
  let packed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: moved ? { pos: furnace, block: 'minecraft:furnace' }
            : { pos: table, block: 'minecraft:crafting_table' } };
      }
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: packed ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'go_to':
        assert.deepEqual(args.pos, broken ? furnace : side);
        if (broken) packed = true;
        else moved = true;
        position = args.pos;
        return { arrived: true, position };
      case 'break_block':
        assert.deepEqual(args.pos, furnace);
        broken = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(packed);
});

for (const plant of ['bamboo', 'lilac', 'peony', 'rose_bush', 'sunflower']) {
  test(`0nUq5F, LywvQo: clear the ${plant} hiding the camp furnace`, async () => {
    const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
    const furnace = [29, 78, 78];
    const cover = [30, 79, 79];
    const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, maxDamage: 131 };
    const position = { x: 31.55, y: 78, z: 79.39 };
    const cuts = [];
    let packed = false;
    const action = async (name, args) => {
      switch (name) {
        case 'look': return {};
        case 'observe':
          return { inWorld: true, onGround: true, health: 20, position, crosshair: cuts.length
            ? { pos: furnace, block: 'minecraft:furnace' } : { pos: cover, block: `minecraft:${plant}` } };
        case 'get_blocks': return { cells: [cell(31, 77, 79), cell(...furnace, 'furnace'), cell(...cover, plant)] };
        case 'get_inventory':
          return { slots: packed ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe], mainHand: pickaxe };
        case 'break_block':
          cuts.push(args.pos);
          return { broken: true };
        case 'go_to':
          assert.deepEqual(args.pos, furnace);
          packed = true;
          return { arrived: true, position: args.pos };
        default: assert.fail(name);
      }
    };
    assert.equal(await recoverPlacedFurnace(action, furnace), true);
    assert.deepEqual(cuts, [cover, furnace]);
  });
}

test('the player walks around a solid sightline obstruction to pack a reachable furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-220, 73, 134];
  const stem = [-219, 73, 134];
  const side = [-220, 73, 135];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 8, maxDamage: 131 };
  const cells = [
    ...[-220, -219, -218].flatMap(x => [135, 136].map(z => cell(x, 72, z, 'grass_block'))),
    cell(-217, 72, 136, 'grass_block'),
    cell(-220, 73, 136, 'white_bed'),
    cell(...stem, 'mushroom_stem'),
    cell(...furnace, 'furnace'),
  ];
  let position = [-217.3956, 73, 136.4732];
  let hasSight = false;
  let furnaceBroken = false;
  let packed = false;

  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: hasSight ? { pos: furnace, block: 'minecraft:furnace' }
            : { pos: stem, block: 'minecraft:mushroom_stem' } };
      }
      case 'get_blocks': return { cells };
      case 'get_inventory':
        return { slots: packed ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe], mainHand: pickaxe };
      case 'go_to':
        if (furnaceBroken) {
          assert.deepEqual(args.pos, furnace);
          packed = true;
        } else {
          assert.ok(cells.some(tile => tile.x === args.pos[0] && tile.y === args.pos[1] - 1
            && tile.z === args.pos[2] && tile.b === 'minecraft:grass_block'));
          hasSight = String(args.pos) === String(side);
        }
        position = args.pos;
        return { arrived: true, position };
      case 'break_block':
        assert.ok(hasSight);
        assert.deepEqual(args.pos, furnace);
        furnaceBroken = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };

  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(packed);
});

test('the player walks around the camp bed to pack an out-of-reach furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [0, 1, 0];
  const bed = [0, 1, 3];
  const side = [1, 1, 0];
  const pickaxe = { id: 'minecraft:iron_pickaxe', slot: 0, maxDamage: 250 };
  const floor = Array.from({ length: 8 }, (_, z) => cell(1, 0, z));
  const cells = [...floor, cell(...furnace, 'furnace'), cell(...bed, 'white_bed')];
  let position = [1.5, 1, 7.5];
  let reached = false;
  let broken = false;
  let packed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: reached ? { pos: furnace, block: 'minecraft:furnace' } : { pos: bed, block: 'minecraft:white_bed' } };
      }
      case 'get_blocks': return { cells };
      case 'get_inventory':
        return { slots: packed ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe], mainHand: pickaxe };
      case 'go_to':
        assert.deepEqual(args.pos, broken ? furnace : side);
        position = args.pos;
        reached = true;
        packed = broken;
        return { arrived: true, position };
      case 'break_block':
        assert.ok(reached);
        assert.deepEqual(args.pos, furnace);
        broken = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
});

test('a loose furnace is picked up after clearing the leaf that blocks headroom (vEnBZF)', async () => {
  const { collectCampFurnace } = await import('./expedition-home.mjs');
  const furnace = 'minecraft:furnace';
  const leaf = [6, 66, 23];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 5.7, y: 65, z: 23.32 } };
  let cleared = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: collected ? [{ id: furnace, count: 1 }] : [] };
      case 'get_entities': return { entities: [{ id: 1556, item: { id: furnace }, pos: [6.1, 65, 23.3] }] };
      case 'observe': return player;
      case 'go_to':
        assert.equal(args.entityId, 1556);
        if (cleared) {
          collected = true;
          return { arrived: true };
        }
        return { arrived: false, position: [5.7, 65, 23.32],
          reason: 'blocked by minecraft:oak_leaves at 6,66,23 (head); break it or go around' };
      case 'break_block':
        assert.deepEqual(args.pos, leaf);
        cleared = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await collectCampFurnace(action, [4, 64, 23], 0), true);
});

test('RWFOUU: cut just enough headroom beside a trunk to walk up to the dropped furnace', async () => {
  const { collectCampFurnace } = await import('./expedition-home.mjs');
  const drop = { id: 364, item: { id: 'minecraft:furnace', count: 1 }, pos: [-88.02, 66, 58.83] };
  let cells = [-88, -87, -86].flatMap(x => [cell(x, 65, 58), cell(x, 65, 59), cell(x, 67, 59, 'oak_leaves')]);
  cells.push(cell(-87, 66, 58, 'oak_log'));
  let position = { x: -85.7, y: 66, z: 58.7 };
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: position.x === -87.5 && position.z === 59.5 ? [drop.item] : [] };
      case 'get_entities': return { entities: [drop] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position };
      case 'get_blocks': return { cells };
      case 'break_block':
        cuts.push(args.pos);
        cells = cells.filter(c => String([c.x, c.y, c.z]) !== String(args.pos));
        return { broken: true };
      case 'go_to': {
        if (args.entityId === drop.id) {
          assert.equal(cuts.length, 0, 'do not turn back into the trunk midway around it');
          return { arrived: false, reason: 'blocked by minecraft:oak_log at -87,66,58 (feet)' };
        }
        const [x, y, z] = args.pos;
        assert.ok(!cells.some(c => c.x === x && c.z === z && c.y >= y));
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: Object.values(position) };
      }
      default: assert.fail(name);
    }
  };
  assert.equal(await collectCampFurnace(action, [-88, 66, 59], 0), true);
  assert.deepEqual(cuts, [[-86, 67, 59], [-87, 67, 59], [-88, 67, 59]]);
});

test('a furnace under leaves can be picked up from the gap beside a log (NEVmEH)', async () => {
  const { collectCampFurnace } = await import('./expedition-home.mjs');
  const drop = { id: 1574, item: { id: 'minecraft:furnace', count: 1 }, pos: [-66.96, 74, -73.64] };
  const cells = [-68, -67].flatMap(x => [cell(x, 73, -72), cell(x, 73, -73, 'dirt'),
    cell(x, 73, -74), cell(x, 75, -74, 'oak_leaves')]);
  cells.push(cell(-67, 74, -73, 'oak_log'));
  let position = { x: -66.997, y: 74, z: -71.7 };
  const steps = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: position.x === -67.5 && position.z === -72.5 ? [drop.item] : [] };
      case 'get_entities': return { entities: [drop] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position };
      case 'get_blocks': return { cells };
      case 'go_to':
        if (args.entityId === drop.id) return { arrived: false, reason: 'blocked by minecraft:oak_log at -67,74,-73 (feet)' };
        steps.push(args.pos);
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: [position.x, y, position.z] };
      default: assert.fail(name);
    }
  };
  assert.equal(await collectCampFurnace(action, [-68, 74, -73], 0), true);
  assert.deepEqual(steps, [[-68, 74, -72], [-68, 74, -73]]);
});

test('a dropped furnace on a shelf is collected by taking the dry route around an obstructed climb', async () => {
  const { collectCampFurnace } = await import('./expedition-home.mjs');
  const furnace = { id: 3419, item: { id: 'minecraft:furnace', count: 1 }, pos: [2.2, 65, 0.35] };
  const terrain = [cell(0, 63, 0, 'dirt'), cell(0, 63, 1, 'dirt'), cell(1, 64, 0, 'dirt'),
    cell(1, 66, 0, 'oak_leaves'), cell(1, 64, 1, 'dirt'), cell(2, 64, 1, 'dirt'), cell(2, 64, 0, 'dirt')];
  let onApproach = false;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: pickedUp ? [furnace.item] : [] };
      case 'get_entities': return { entities: [furnace] };
      case 'get_blocks': return { cells: terrain, stats: { unloadedChunks: 0 } };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
      case 'go_to':
        if (args.pos) {
          assert.deepEqual(args.pos, [0, 64, 1]);
          onApproach = true;
          return { arrived: true, position: [0.5, 64, 1.5] };
        }
        assert.equal(args.entityId, furnace.id);
        if (!onApproach) return { arrived: false, reason: 'blocked by minecraft:dirt at 1,64,0 (feet)' };
        pickedUp = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await collectCampFurnace(action, [2, 65, 0], 0), true);
});

test('T5eHju: a null survey makes mineVisible give up instead of crashing the run', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, position: { x: -623.5, y: 98, z: 60.5 } };
  const action = async name => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') return null;
    return {};
  };
  assert.equal(await mineVisible(action, [-623, 98, 60], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), false);
});

test('a drop on the lip of a lava fall is left where it lies (1E19ME)', async () => {
  const { collectMineDrop } = await import('./expedition-home.mjs');
  const item = { id: 1294, pos: [29.34, 78.22, 30.51], item: { id: 'minecraft:cobblestone' } };
  const run = async below => {
    const walks = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20,
          position: { x: 27.5519, y: 79, z: 31.6193 } };
        case 'get_blocks': return { origin: [28, 74, 29], size: [3, 9, 3],
          cells: [cell(29, 77, 30, 'stone'), cell(28, 76, 30, below)] };
        case 'go_to': walks.push(args); return { arrived: true };
        default: assert.fail(name);
      }
    };
    await collectMineDrop(action, item, [21, 76, 26]);
    return walks.length;
  };
  assert.equal(await run('lava'), 0);
  assert.equal(await run('stone'), 1);
});

test('8igvEH: a mid-air hop after a salvaged board does not end the plank salvage', async () => {
  const { finishWithNearbyPlanks } = await import('./expedition-home.mjs');
  const stock = [{ id: 'minecraft:dark_oak_planks', count: 4 }];
  let airborne = 0;
  let broken = 0;
  const action = async (name) => {
    switch (name) {
      case 'get_inventory': return { slots: stock };
      case 'observe': // right after the first board the player is mid-air for one frame, as in the trial
        return { inWorld: true, health: 20, onGround: !(broken === 1 && airborne++ === 0), position: { x: -37.5, y: 76, z: 45.6 },
          threats: [], crosshair: { type: 'block', pos: [-38, 79, 46], block: 'minecraft:dark_oak_planks' } };
      case 'get_blocks': return { cells: [{ x: -38, y: 79, z: 46, b: 'minecraft:dark_oak_planks' }, { x: -38, y: 78, z: 46, b: 'minecraft:terracotta' }] };
      case 'break_block': broken++; stock[0].count++; return { broken: true, block: 'minecraft:dark_oak_planks' };
      case 'get_entities': return { entities: [] };
      case 'look': case 'select_slot': return {};
      default: return {};
    }
  };
  assert.equal(await finishWithNearbyPlanks(action, 6), true);
  assert.ok(broken >= 2, 'keeps breaking boards after the airborne observe');
});
