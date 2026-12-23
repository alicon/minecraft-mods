const assert = require('node:assert/strict');
const test = require('node:test');

function platform() {
  return Array.from({ length: 25 }, (_, i) =>
    ({ x: 98 + i % 5, y: 48, z: -2 + Math.floor(i / 5), b: 'minecraft:obsidian' }));
}

test('End camp leaves clearance for a dog standing across block boundaries', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = platform();
  cells.push({ x: 102, y: 49, z: 1, b: 'minecraft:cave_air' });
  const camp = planEndCamp(cells, [101.1, 49, 1.1], [100, 49, 0]);
  assert.ok(camp);
  assert.ok([[102, 49, 1], [101, 49, 2]].some(pos => String(pos) === String(camp.mat)));
  assert.ok(camp.placements.some(pos => String(pos) === '101,51,1'));
  assert.ok(camp.placements.some(pos => String(pos) === String([camp.mat[0], 51, camp.mat[2]])));
  assert.ok(![...camp.placements, ...camp.threshold]
    .some(pos => pos[1] < 51 && [100, 101].includes(pos[0]) && [0, 1].includes(pos[2])));
});

test('End camp rejects a mat over the void and construction on an isolated foothold', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = [{ x: 101, y: 48, z: 1, b: 'minecraft:obsidian' }];
  assert.equal(planEndCamp(cells, [101.5, 49, 1.5], [101, 49, 1]), null);
});

test('End camp chooses a reachable lower terrace across supported steps', async () => {
  const { planLowerEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = [];
  for (let x = 0; x < 17; x++) {
    for (let z = 0; z < 13; z++) {
      cells.push({ x, y: Math.min(55, 51 + Math.floor(Math.max(0, x - 3) / 2)), z, b: 'minecraft:end_stone' });
    }
  }
  const area = { origin: [0, 48, 0], size: [17, 15, 13], cells };
  const start = [13, 56, 6];
  const dog = [14.5, 56, 6.5];
  const route = planLowerEndCamp(area, start, dog);
  assert.ok(route.length > 0);
  assert.equal(route.at(-1)[1], 52);
  assert.ok(route.every((step, i) => {
    const previous = route[i - 1] ?? start;
    return Math.abs(step[0] - previous[0]) + Math.abs(step[2] - previous[2]) === 1
      && Math.abs(step[1] - previous[1]) <= 1
      && cells.some(block => block.x === step[0] && block.y === step[1] - 1 && block.z === step[2]);
  }));
  assert.deepEqual(planLowerEndCamp({ ...area, cells: cells.filter(block => block.x !== 6) }, start, dog), []);
  const narrow = cells.map(block => ({ ...block, y: Math.min(55, 51 + Math.max(0, block.x - 4)) }));
  assert.deepEqual(planLowerEndCamp({ ...area, cells: narrow }, start, dog), []);
});

test('an End camp on the landing terrace keeps ground-level runoff outside the dog and mat', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  // MDL7Os: the water landing on the upper terrace flooded the dog at [60,58,8].
  const cells = [];
  for (let x = 55; x <= 65; x++) {
    for (let z = 3; z <= 13; z++) {
      cells.push({ x, y: 57, z, b: 'minecraft:end_stone' });
      if (x >= 59 && x <= 62 && z >= 7 && z <= 10) cells.push({ x, y: 60, z, b: 'minecraft:obsidian' });
    }
  }
  const shelter = [60, 58, 8];
  const plan = planEndCamp(cells, [60.5, 58, 8.5], [58, 58, 6]);
  assert.ok(plan);
  const rooms = new Set([String(shelter), String(plan.mat)]);
  const solid = new Set([...plan.placements, ...plan.threshold].map(String));
  const lip = new Set();
  for (const [x, y, z] of [shelter, plan.mat]) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const edge = String([x + dx, y, z + dz]);
      if (!rooms.has(edge)) {
        assert.ok(solid.has(edge), `Runoff can enter at ${edge}`);
        lip.add(edge);
      }
    }
  }
  assert.ok(!lip.has(String(plan.entrance)));
  assert.ok([...lip].some(edge => {
    const [x, y, z] = edge.split(',').map(Number);
    return !solid.has(String([x, y + 1, z]));
  }), 'Mushroom can step over a low lip when recalled');
});

test('the End camp leaves its closest threshold open until the far side is built', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = Array.from({ length: 49 }, (_, i) =>
    ({ x: 56 + i % 7, y: 60, z: 3 + Math.floor(i / 7), b: 'minecraft:end_stone' }));
  const plan = planEndCamp(cells, [59.45, 61, 6.44], [58, 61, 6]);
  const distances = plan.threshold.map(pos => Math.hypot(...pos.map((axis, i) => axis - plan.entrance[i])));
  assert.ok(distances.length > 1);
  assert.deepEqual(distances, [...distances].sort((a, b) => b - a));
});

async function buildCamp(startsSeated, hasRoof = true, { returnToGround = false, fromSide = false, moveForRoof = false } = {}) {
  const { shelterAtEndArrival } = await import('./expedition-end-camp.mjs');
  const cells = platform();
  const dog = { uuid: 'original', id: 12, health: 12, sitting: startsSeated, pos: [100.5, 49, 0.5], distance: 2 };
  for (let x = 99; hasRoof && x <= 102; x++) {
    for (let z = -1; z <= 2; z++) cells.push({ x, y: 51, z, b: 'minecraft:obsidian' });
  }
  const slots = [{ id: 'minecraft:cobblestone', slot: 0, count: 64 },
    { id: 'mushroom_yorkie:camp_mat', slot: 1, count: 1 },
    { id: 'minecraft:diamond_pickaxe', slot: 2, count: 1 }];
  let selected;
  let position = { x: 99.5, y: 49, z: 0.5 };
  let readsSinceUse = 0;
  let uses = 0;
  const placements = [];
  let scaffold;
  let removedScaffold = false;
  let firstHighBlock = false;
  let lowerAngleNeeded = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:the_end', health: 20, position,
        crosshair: { id: dog.id } };
      case 'get_entities':
        if (uses && ++readsSinceUse === 2) {
          dog.sitting = true;
          dog.pos = [101.1, 49, 0.5];
        }
        return { entities: [{ ...dog }] };
      case 'look': return {};
      case 'interact_entity': uses++; return { success: true };
      case 'get_blocks': return { cells: scaffold ? [...cells, scaffold] : cells };
      case 'set_reflexes': return {};
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      case 'select_slot':
        selected = slots.find(item => item.slot === args.slot);
        return { mainHand: selected };
      case 'get_inventory': return { slots, mainHand: selected };
      case 'place_block':
        if (!hasRoof && args.pos[1] === 51) {
          if (!firstHighBlock && position.y === 49) {
            // SWIXf8: the preceding placement shifted the player to an outside tile beside the entrance.
            if (fromSide) position = { x: 99.5, y: 49, z: 2.5 };
            return { status: 'blocked' };
          }
          if (returnToGround && firstHighBlock && position.y === 50) {
            lowerAngleNeeded = true;
            return { status: 'blocked' };
          }
          // Reaching the other roof face can carry the player onto a different low wall.
          if (firstHighBlock && moveForRoof && position.y === 50) position = { x: 101.5, y: 50, z: -0.5 };
          firstHighBlock = true;
        }
        if (String(args.pos) === String([position.x, position.y, position.z].map(Math.floor))) {
          const [x, y, z] = args.pos;
          scaffold = { x, y, z, b: selected.id };
          position = { ...position, y: y + 1 };
          return { placed: true, blockAtPos: selected.id };
        }
        placements.push({ pos: args.pos, block: selected.id });
        return { blockAtPos: selected.id };
      case 'can_reach':
        return { status: 'blocked', pillar: true,
          reposition: [Math.floor(position.x), position.y + 1, Math.floor(position.z)] };
      case 'break_block':
        assert.deepEqual(args.pos, [scaffold.x, scaffold.y, scaffold.z]);
        if (fromSide) assert.deepEqual(args.pos, [99, 49, 2]);
        if (moveForRoof) assert.deepEqual([Math.floor(position.x), position.y - 1, Math.floor(position.z)], args.pos);
        assert.equal(selected.id, 'minecraft:diamond_pickaxe');
        position = { ...position, y: position.y - 1 };
        removedScaffold = true;
        scaffold = undefined;
        return { broken: true, block: 'minecraft:cobblestone' };
      case 'interact_block': return { success: true };
      default: assert.fail(name);
    }
  };
  const result = await shelterAtEndArrival(action, dog.uuid, () => {});
  assert.deepEqual(result.shelter, [startsSeated ? 100 : 101, 49, 0]);
  assert.equal(uses, startsSeated ? 0 : 1);
  assert.ok(placements.some(({ pos, block }) => pos[1] === 49 && block === 'minecraft:cobblestone'));
  assert.ok(placements.some(({ pos, block }) => String(pos) === String(result.mat)
    && block === 'mushroom_yorkie:camp_mat'));
  assert.equal(removedScaffold, !hasRoof);
  assert.equal(lowerAngleNeeded, returnToGround);
}

test('a prepared camp adds side cover without releasing the original seated dog', () => buildCamp(true));
test('End camp waits for a delayed sit and builds around the new footing', () => buildCamp(false));
test('End camp steps up to place a blocked roof and removes its temporary step', () => buildCamp(true, false));
test('End camp returns to the ground when a finished roof block hides the next face', () =>
  buildCamp(true, false, { returnToGround: true }));
test('NealIp: return to the temporary step after reaching the far roof from another tile', () =>
  buildCamp(true, false, { moveForRoof: true }));
test('SWIXf8: step up beside the entrance and remove the same scaffold after finishing the roof', () =>
  buildCamp(true, false, { fromSide: true }));

test('jtYYH5: mark the mat while its floor is still visible from the entrance', async () => {
  const { shelterAtEndArrival } = await import('./expedition-end-camp.mjs');
  const cells = Array.from({ length: 20 }, (_, i) =>
    ({ x: 52 + i % 5, y: 55, z: -3 + Math.floor(i / 5), b: 'minecraft:end_stone' }));
  for (const x of [55, 56]) cells.push({ x, y: 56, z: 0, b: 'minecraft:end_stone' });
  const dog = { uuid: 'original', health: 12, sitting: true, pos: [54.9, 56, -1.87], distance: 2 };
  const slots = [{ slot: 0, id: 'minecraft:cobblestone', count: 64 },
    { slot: 1, id: 'mushroom_yorkie:camp_mat', count: 1 }];
  let position = { x: 55.5, y: 56, z: -2.5 };
  let selected;
  let wall = false;
  let marked = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, position };
      case 'get_entities': return { entities: [dog] };
      case 'get_blocks': return { cells };
      case 'set_reflexes': return {};
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      case 'get_inventory': return { slots, mainHand: selected };
      case 'select_slot':
        selected = slots.find(slot => slot.slot === args.slot);
        return { mainHand: selected };
      case 'place_block':
        if (String(args.pos) === '55,57,-1') wall = true;
        if (wall && String(args.pos) === '54,56,-1') return { status: 'blocked', blockedAt: [55, 57, -1] };
        return { blockAtPos: selected.id };
      case 'interact_block':
        marked = !wall && String(args.pos) === '54,56,-1';
        return { success: marked };
      default: assert.fail(name);
    }
  };
  const camp = await shelterAtEndArrival(action, dog.uuid, () => {});
  assert.deepEqual(camp, { mat: [54, 56, -1], shelter: [54, 56, -2] });
  assert.ok(marked && wall);
});

test('GQPl28: come back to the entrance when the far wall is out of reach after a roof placement', async () => {
  const { shelterAtEndArrival } = await import('./expedition-end-camp.mjs');
  const cells = Array.from({ length: 24 }, (_, i) =>
    ({ x: 51 + i % 6, y: 55, z: -3 + Math.floor(i / 6), b: 'minecraft:end_stone' }));
  const dog = { uuid: 'original', health: 12, sitting: true, pos: [54.51, 56, -1.05], distance: 2 };
  const slots = [{ slot: 0, id: 'minecraft:cobblestone', count: 64 },
    { slot: 1, id: 'mushroom_yorkie:camp_mat', count: 1 }];
  const entrance = { x: 55.5, y: 56, z: -2.5 };
  const positions = [];
  let position = entrance;
  let selected;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, position };
      case 'get_entities': return { entities: [dog] };
      case 'get_blocks': return { cells };
      case 'set_reflexes': return {};
      case 'get_inventory': return { slots, mainHand: selected };
      case 'select_slot':
        selected = slots.find(slot => slot.slot === args.slot);
        return { mainHand: selected };
      case 'place_block':
        if (String(args.pos) === '55,58,-2') position = { x: 57.35, y: 57, z: -2.49 };
        if (String(args.pos) === '52,58,-2') {
          positions.push(position.x);
          if (position !== entrance) return { status: 'out_of_range' };
        }
        return { blockAtPos: selected.id };
      case 'go_to':
        assert.deepEqual(args.pos, [55, 56, -3]);
        position = entrance;
        return { arrived: true };
      case 'can_reach': return { status: 'out_of_range' };
      case 'interact_block': return { success: true };
      default: assert.fail(name);
    }
  };
  const camp = await shelterAtEndArrival(action, dog.uuid, () => {});
  assert.deepEqual(camp, { mat: [53, 56, -2], shelter: [54, 56, -2] });
  assert.deepEqual(positions, [57.35, 55.5]);
});

test('b5Z5nt: go around the new wall to return to the entrance', async () => {
  const { reachEndCampEntrance } = await import('./expedition-end-camp.mjs');
  const entrance = [69, 57, 15];
  const dog = [67.93, 57, 14.09];
  const ledge = Array.from({ length: 5 }, (_, i) => [65 + i, 57, 16]);
  const floor = [...ledge, entrance].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:end_stone' }));
  floor.push({ x: 65, y: 57, z: 15, b: 'minecraft:end_stone' },
    ...[57, 58, 59].map(y => ({ x: 66, y, z: 15, b: 'minecraft:cobblestone' })));
  const walks = [];
  let pos;
  let area;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return area;
      case 'observe': return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20,
        position: { x: pos[0] + 0.5, y: pos[1], z: pos[2] + 0.5 } };
      case 'go_to':
        walks.push(args.pos);
        if (walks.length === 1) return { arrived: false, reason: 'blocked by minecraft:cobblestone at 66,58,15 (feet)' };
        pos = args.pos;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  for (area of [{ cells: floor, stats: { unloadedChunks: 1 } },
    { cells: floor.filter(cell => cell.x !== 67) },
    { cells: [...floor, { x: 67, y: 57, z: 16, b: 'minecraft:water' }] }]) {
    pos = [65, 58, 15];
    walks.length = 0;
    await assert.rejects(reachEndCampEntrance(action, entrance, dog), /supported End camp entrance/);
    assert.deepEqual(walks, [entrance]);
  }
  area = { cells: floor };
  walks.length = 0;
  assert.equal(await reachEndCampEntrance(action, entrance, dog), true);
  assert.deepEqual(walks, [entrance, ...ledge, entrance]);
  assert.equal(await reachEndCampEntrance(action, entrance, dog), false);
});

test('qRKpeG and Tz5gDZ: recheck the landing after a blocked or timed out roof return', async () => {
  const { reachEndCampEntrance } = await import('./expedition-end-camp.mjs');
  const entrance = [-357, 68, -327];
  const landed = { x: -356.37, y: 68, z: -329.3 };
  for (const [reason, water, health] of [
    ['blocked by minecraft:cobblestone at -357,69,-329 (feet)', false, 20],
    ['blocked by minecraft:cobblestone at -357,69,-329 (feet)', true, 20],
    ['timed out 1.42 blocks away', false, 20],
    ['timed out 1.42 blocks away', true, 20],
    ['timed out 1.42 blocks away', false, 8],
    ['interrupted by damage', false, 20],
  ]) {
    const walks = [];
    let checks = 0;
    const action = async (name, args) => {
      if (name === 'observe') {
        const airborne = walks.length === 1 && ++checks === 1;
        const position = !walks.length ? { x: -354.41, y: 69, z: -329.53 }
          : airborne ? { ...landed, y: 68.9216 }
            : walks.length === 1 ? landed : { x: walks.at(-1)[0] + 0.5, y: 68, z: walks.at(-1)[2] + 0.5 };
        return { inWorld: true, dimension: 'minecraft:the_end', position, onGround: !airborne,
          health, inWater: water && checks > 1 };
      }
      if (name === 'go_to') {
        walks.push(args.pos);
        return walks.length === 1 ? { arrived: false, reason }
          : { arrived: true };
      }
      if (name === 'get_blocks') {
        assert.ok(!water && checks >= 2);
        return { cells: [-330, -329, -328, -327].map(z => ({ x: -357, y: 67, z, b: 'minecraft:end_stone' })) };
      }
      assert.fail(name);
    };
    const returning = reachEndCampEntrance(action, entrance, [-355.5, 68, -328.5]);
    if (water || health < 12 || reason.startsWith('interrupted')) {
      await assert.rejects(returning, /supported End camp entrance/);
      assert.deepEqual(walks, [entrance]);
    } else {
      assert.equal(await returning, true);
      assert.deepEqual(walks, [entrance, [-357, 68, -329], [-357, 68, -328], entrance]);
    }
  }
});

test('a late landing on the entrance does not require another walk', async () => {
  const { reachEndCampEntrance } = await import('./expedition-end-camp.mjs');
  let walked = false;
  const action = async name => {
    if (name === 'observe') {
      return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20,
        position: { x: walked ? -356.5 : -353.5, y: 68, z: -326.5 } };
    }
    if (name === 'go_to' && !walked) {
      walked = true;
      return { arrived: false, reason: 'timed out 0.41 blocks away' };
    }
    assert.fail(name);
  };
  assert.equal(await reachEndCampEntrance(action, [-357, 68, -327], [-355.5, 68, -328.5]), true);
});

test('a blocked lower terrace roof can be built from the supported side of the entrance', async () => {
  const { shelterAtEndArrival } = await import('./expedition-end-camp.mjs');
  // sueXrq: the two wall tops hid [48,56,2] after the bridge moved to the south side.
  const tops = [
    [0, 0, 53, 53, 53, 53, 53, 53],
    [0, 53, 53, 53, 53, 53, 53, 54],
    [0, 53, 53, 53, 53, 53, 54, 54],
    [53, 53, 53, 53, 53, 54, 54, 54],
    [53, 53, 53, 54, 54, 54, 54, 54],
    [53, 53, 54, 54, 54, 54, 54, 54],
    [53, 54, 54, 54, 54, 54, 54, 54],
  ];
  const cells = tops.flatMap((row, z) => row.flatMap((y, column) => y ? [
    { x: 46 + column, y: 53, z, b: 'minecraft:end_stone' },
    ...(y === 54 ? [{ x: 46 + column, y, z, b: 'minecraft:end_stone' }] : []),
  ] : []));
  const dog = { uuid: 'original', health: 12, sitting: true, pos: [48.9, 54, 2.23], distance: 3 };
  const slots = [{ slot: 0, id: 'minecraft:cobblestone', count: 64 },
    { slot: 1, id: 'mushroom_yorkie:camp_mat', count: 1 }];
  let selected;
  let position = { x: 49.56, y: 54, z: 3.53 };
  let sideUsed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, position };
      case 'get_entities': return { entities: [dog] };
      case 'get_blocks': return { cells };
      case 'set_reflexes': return {};
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      case 'get_inventory': return { slots, mainHand: selected };
      case 'select_slot':
        selected = slots.find(slot => slot.slot === args.slot);
        return { mainHand: selected };
      case 'can_reach': return { status: 'blocked', blockedAt: [48, 56, 3] };
      case 'place_block':
        if (String(args.pos) === '47,56,3') position = { x: 48.76, y: 55, z: 5.36 };
        if (String(args.pos) === '48,56,2') {
          sideUsed ||= position.x === 50.5 && position.y === 54 && position.z === 2.5;
          if (!sideUsed) return { status: 'blocked', blockedAt: [48, 56, 3] };
        }
        // A roof placement can move the player onto the floor reserved for the mat.
        if (String(args.pos) === '47,56,2') position = { x: 47.65, y: 54, z: 2.62 };
        if (selected.id === 'mushroom_yorkie:camp_mat') {
          assert.notDeepEqual([Math.floor(position.x), position.y, Math.floor(position.z)], args.pos);
        }
        return { blockAtPos: selected.id };
      case 'interact_block': return { success: true };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await shelterAtEndArrival(action, dog.uuid, () => {}), {
    shelter: [48, 54, 2], mat: [47, 54, 2],
  });
  assert.equal(sideUsed, true);
});

test('the generated dragon arena puts the mat beside Mushroom under the existing roof', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = [];
  for (let x = 16; x <= 23; x++) {
    for (let z = -2; z <= 6; z++) {
      cells.push({ x, y: 62, z, b: 'minecraft:end_stone' });
      if (x >= 19 && x <= 22 && z >= 2 && z <= 5) cells.push({ x, y: 65, z, b: 'minecraft:obsidian' });
    }
  }
  const camp = planEndCamp(cells, [20.5, 63, 3.5], [18, 63, 1]);
  assert.ok(camp);
  const [x, y, z] = camp.mat;
  assert.equal(Math.abs(x - 20) + Math.abs(z - 3), 1);
  assert.ok(cells.some(block => block.x === x && block.z === z && block.y === y + 2));
  assert.ok(camp.placements.some(pos => pos[1] === 63));
});

test('6JMX5K: keep the low entrances beneath the roof when water spills over its edge', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = [];
  for (let x = 13; x <= 23; x++) for (let z = -4; z <= 6; z++) {
    cells.push({ x, y: 59, z, b: 'minecraft:end_stone' });
    if (x >= 19 && x <= 22 && z >= 2 && z <= 5) cells.push({ x, y: 62, z, b: 'minecraft:obsidian' });
  }
  const plan = planEndCamp(cells, [20.5, 60, 3.5], [18, 60, 1]);
  assert.ok(plan.threshold.length, 'Leave Mushroom a way out after the fight');
  const solid = new Set([...cells.map(c => [c.x, c.y, c.z]), ...plan.placements].map(String));
  for (const [x, y, z] of plan.threshold) {
    assert.ok(solid.has(String([x, y + 2, z])), `Water can fall onto the low sill at ${x},${z}`);
  }
});

test('Kv0kdv checks the occupied camp below the surface before trying to build another one', async () => {
  const { shelterAtEndArrival } = await import('./expedition-end-camp.mjs');
  const saved = { shelter: [57, 52, 7], mat: [58, 52, 7] };
  const original = { uuid: 'original', sitting: true, health: 12, pos: [57.5, 52, 7.5], distance: 8.19 };
  const terrain = [57, 58].flatMap(x => [51, 55].map(y => ({ x, y, z: 7, b: 'minecraft:end_stone' })));
  const mat = { x: 58, y: 52, z: 7, b: 'mushroom_yorkie:camp_mat' };
  const cells = [...terrain, mat];
  const build = new Error('normal camp construction');
  const play = (dog, blocks, unloadedChunks = 0) => shelterAtEndArrival(async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:the_end', health: 20,
        position: { x: 64.57, y: 56, z: 6.5 } };
      case 'get_entities': return { entities: [{ ...original, uuid: 'another' }, dog] };
      case 'set_reflexes': return {};
      case 'get_blocks':
        if (String(args.center) !== String(saved.shelter)) throw build;
        return { cells: blocks, stats: { unloadedChunks } };
      default: assert.fail('An intact camp needs no movement or interaction: ' + name);
    }
  }, original.uuid, () => {}, saved);

  assert.deepEqual(await play(original, cells), saved);
  for (const [dog, blocks, unloaded] of [
    [original, [...cells, { x: 57, y: 52, z: 7, b: 'minecraft:water' }]],
    [original, [...cells, { x: 58, y: 53, z: 7, b: 'minecraft:end_stone' }]],
    [original, terrain], [original, cells.filter(c => c.x !== 57 || c.y !== 55)],
    [original, cells.filter(c => c.x !== 58 || c.y !== 51)], [original, cells, 1],
    [{ ...original, sitting: false }, cells], [{ ...original, pos: [60, 52, 7] }, cells],
  ]) {
    await assert.rejects(play(dog, blocks, unloaded), error => error === build);
  }
});

test('YOrP5S: a walk that carries past a stair can settle on the next surveyed tile', async () => {
  const { walkEndCampStep } = await import('./expedition-end-camp.mjs');
  const next = [55, 57, 2];
  const after = [55, 57, 1];
  for (const [change, expected] of [
    [{}, true], [{ position: { x: 54.99, y: 57, z: 1.77 } }, false],
    [{ inWater: true }, false], [{ onFire: true }, false], [{ health: 11 }, false],
  ]) {
    let sample = 0;
    const action = async (name, args) => {
      if (name === 'go_to') {
        assert.deepEqual(args.pos, next);
        return { arrived: true, position: [55.46, 58, 2.76] };
      }
      assert.equal(name, 'observe');
      const pose = { inWorld: true, dimension: 'minecraft:the_end', health: 20, onGround: true };
      if (sample++ === 0) return { ...pose, position: { x: 55.45, y: 58, z: 2.63 } };
      return { ...pose, position: { x: 55.06, y: 57, z: 1.77 }, ...change };
    };
    const landed = walkEndCampStep(action, [55, 58, 3], next, [after]);
    if (expected) assert.equal(await landed, after);
    else await assert.rejects(landed, /lower End camp/);
  }
});

test('xIIO9O, BsaOHK: resume only the same supported End step after a hit', async () => {
  const { walkEndCampStep } = await import('./expedition-end-camp.mjs');
  const from = [63, 63, 6];
  const next = [64, 62, 6];
  for (const [landing, health, expected, walks] of [
    [from, 18.1, true, 2], [next, 18.1, true, 1], [from, 11, false, 1], [[63, 63, 7], 18, false, 1],
    [from, 14, false, 2],
  ]) {
    let calls = 0;
    let samples = 0;
    const action = async (name, args) => {
      if (name === 'observe') {
        const [x, y, z] = calls === 2 && expected ? next : landing;
        return { inWorld: true, dimension: 'minecraft:the_end', health, onGround: ++samples > 1,
          position: { x: x + 0.45, y, z: z + 0.5 } };
      }
      assert.equal(name, 'go_to');
      assert.deepEqual(args.pos, next);
      assert.ok(++calls <= walks);
      if (calls === 2 && expected) return { arrived: true };
      return { arrived: false, position: [63.44, 63, 6.5],
        reason: 'interrupted: took damage from minecraft:enderman #70 (health 18.1)' };
    };
    const result = walkEndCampStep(action, from, next);
    if (expected) await result;
    else await assert.rejects(result, /lower End camp/);
    assert.equal(calls, walks);
  }
});

test('rVFtDM, tvWl3A, GEjkHI, m6fIWN, QOC7AT: break an Enderman chase with water before continuing down to camp', async () => {
  const { walkEndCampStep } = await import('./expedition-end-camp.mjs');
  const from = [63, 63, 6];
  const next = [64, 62, 6];
  const lower = [65, 62, 6];
  for (const hit of ['during', 'after', 'none', 'downstream', 'beside', 'late-launch']) {
    let samples = 0;
    let draining = 0;
    let wetAhead = false;
    const inputs = [];
    let wet = false;
    let here = from;
    let selectedSlot = 0;
    const bucket = () => ({ slot: 8, id: wet ? 'minecraft:bucket' : 'minecraft:water_bucket', count: 1 });
    const action = async (name, args) => {
      switch (name) {
        case 'go_to':
          assert.equal(wetAhead, false, 'the player is already dry but the next stair is still flooded');
          inputs.push('walk');
          if (!['after', 'none', 'late-launch'].includes(hit) && inputs.length === 1) {
            return { arrived: false, reason: 'interrupted: took damage from minecraft:enderman #56 (health 18.1)' };
          }
          assert.deepEqual(args.pos, hit === 'beside' ? lower : next);
          here = args.pos;
          return { arrived: true };
        case 'observe': {
          // 8vH8aS: the hit was reported one tick before the player left the ground.
          const launching = hit === 'late-launch';
          const airborne = launching && ++samples === 2;
          if (launching && samples >= 3) here = lower;
          return {
            inWorld: true, dimension: 'minecraft:the_end', onGround: !airborne, health: 18.1, inWater: wet || draining-- > 0,
            events: (hit === 'after' || launching && samples === 1) && inputs.length === 1
              ? ['took 1.9 damage from minecraft:enderman #56'] : [],
            threats: inputs.length === 1 ? [{ id: 56, type: 'minecraft:enderman', distance: 2,
              lineOfSight: !launching || samples > 1 }] : [],
            position: { x: here[0] + 0.5, y: here[1], z: here[2] + 0.5 },
          };
        }
        case 'get_blocks': {
          const cells = wetAhead ? [{ x: next[0], y: next[1], z: next[2], b: 'minecraft:water' }] : [];
          wetAhead = false;
          return { cells };
        }
        case 'get_inventory': return { slots: [bucket()], selectedSlot };
        case 'select_slot':
          selectedSlot = args.slot;
          return { mainHand: selectedSlot === 8 ? bucket() : {} };
        case 'look': assert.equal(args.pitch, 90); return {};
        case 'use_item':
          assert.equal(selectedSlot, 8);
          inputs.push(wet ? 'refill' : 'pour');
          if (wet && ['downstream', 'beside'].includes(hit)) {
            here = hit === 'downstream' ? lower : [66, 62, 6];
            draining = 2;
          }
          if (wet && hit === 'during') wetAhead = true;
          wet = !wet;
          return { success: true };
        default: assert.fail(name);
      }
    };
    const landed = await walkEndCampStep(action, from, next, [lower]);
    if (['downstream', 'beside', 'late-launch'].includes(hit)) assert.equal(landed, lower);
    assert.deepEqual(inputs, hit === 'none' ? ['walk']
      : ['during', 'beside'].includes(hit) ? ['walk', 'pour', 'refill', 'walk'] : ['walk', 'pour', 'refill']);
  }
});

test('oj4L4G and ZLqLl2: place the far sill before the walls hide it and keep the entrance open', async () => {
  const { planEndCamp, shelterAtEndArrival } = await import('./expedition-end-camp.mjs');
  for (const [pos, player] of [
    [[69.64, 57, 1.5], [69, 57, 0]],
    [[65.44, 57, 2.48], [66, 57, 1]],
  ]) {
    const cells = Array.from({ length: 121 }, (_, i) => ({
      x: player[0] - 5 + i % 11, y: 56, z: player[2] - 5 + Math.floor(i / 11), b: 'minecraft:end_stone',
    }));
    const plan = planEndCamp(cells, pos, player);
    const dog = { uuid: 'original', health: 12, sitting: true, pos, distance: 2 };
    const slots = [{ slot: 0, id: 'minecraft:cobblestone', count: 64 },
      { slot: 1, id: 'mushroom_yorkie:camp_mat', count: 1 }];
    let selected, here = player;
    const placed = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20,
          position: { x: here[0] + 0.5, y: here[1], z: here[2] + 0.5 } };
        case 'get_entities': return { entities: [dog] };
        case 'get_blocks': return { cells };
        case 'set_reflexes': return {};
        case 'get_inventory': return { slots, mainHand: selected };
        case 'select_slot': selected = slots[args.slot]; return { mainHand: selected };
        case 'go_to': here = args.pos; return { arrived: true };
        case 'place_block':
          placed.push(args.pos);
          return { blockAtPos: selected.id };
        case 'interact_block': return { success: true };
        default: assert.fail(name);
      }
    };
    await shelterAtEndArrival(action, dog.uuid, () => {});
    assert.ok(plan.threshold.length > 1);
    const middle = placed.slice(plan.threshold.length, -1);
    assert.deepEqual(placed, [plan.mat, ...plan.threshold.slice(0, -1), ...middle, plan.threshold.at(-1)]);
    assert.deepEqual(middle, [...plan.placements].sort((a, b) => a[1] - b[1]),
      'XR2ldk: finish the bottom of both walls before hiding the far corner');
  }
});

test('wEZG0b, sbCQlm: build from the low opening beside the dog on a narrow End shelf', async () => {
  const { planEndCamp } = await import('./expedition-end-camp.mjs');
  const cells = [];
  // The eastern cliff narrows the flat shelf beside Mushroom.
  for (const [row, east] of [-17, -15, -14, -16, -17, -17, -18].entries()) {
    for (let x = -21; x <= -14; x++) {
      const top = x < east ? 59 : row < 2 ? 60 : 63;
      for (let y = 59; y <= top; y++) cells.push({ x, y, z: row + 32, b: 'minecraft:end_stone' });
    }
  }
  for (const [z, owner] of [[34.66, [-17, 60, 35]], [36.5, [-19, 60, 37]]]) {
    const plan = planEndCamp(cells, [-17.5, 60, z], owner);
    const last = plan.threshold.at(-1);
    assert.ok(plan.sideSteps.some(step => String(step) === String(last)), 'keep the walk-in side open');
  }
});
test('L5pjps: walk around the outside to finish the mat roof when both near faces are hidden', async () => {
  const { shelterAtEndArrival } = await import('./expedition-end-camp.mjs');
  const cells = [];
  for (let x = -44; x <= -30; x++) for (let z = -15; z <= -1; z++) {
    cells.push({ x, y: 59, z, b: 'minecraft:end_stone' });
    if (x + z >= -40) cells.push({ x, y: 60, z, b: 'minecraft:end_stone' });
  }
  const dog = { uuid: 'original', health: 12, sitting: true, pos: [-35.5, 60, -8.27], distance: 2 };
  const slots = [{ slot: 0, id: 'minecraft:cobblestone', count: 64 },
    { slot: 1, id: 'mushroom_yorkie:camp_mat', count: 1 }];
  let position = { x: -36.70, y: 60, z: -7.45 };
  let selected;
  let blocked = 0;
  const hasFace = () => position.x > -34.99 || position.z < -8.01;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, position };
      case 'get_entities': return { entities: [dog] };
      case 'get_blocks': return { cells, size: args.size, origin: args.center.map((n, i) => n - (args.size[i] >> 1)),
        stats: { unloadedChunks: 0 } };
      case 'set_reflexes': return {};
      case 'go_to': {
        const [x, y, z] = args.pos;
        const onSill = cells.some(c => c.x === x && c.y === y && c.z === z && c.b === 'minecraft:cobblestone');
        position = { x: x + 0.5, y: y + Number(onSill), z: z + 0.5 };
        assert.notDeepEqual([x, z], [-36, -9]);
        assert.notDeepEqual([x, z], [-35, -9]);
        return { arrived: true, position: [position.x, position.y, position.z] };
      }
      case 'get_inventory': return { slots, mainHand: selected };
      case 'select_slot':
        selected = slots.find(slot => slot.slot === args.slot);
        return { mainHand: selected };
      case 'can_reach': return hasFace() ? { ok: true, status: 'ok' } : { status: 'blocked', blockedAt: [-36, 62, -9] };
      case 'interact_block': return { success: true };
      case 'place_block': {
        const [x, y, z] = args.pos;
        if (String(args.pos) === '-35,62,-9' && !hasFace()) {
          blocked++;
          return { status: 'blocked', blockedAt: [-36, 62, -9] };
        }
        cells.push({ x, y, z, b: selected.id });
        return { blockAtPos: selected.id };
      }
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await shelterAtEndArrival(action, dog.uuid, () => {}), {
    shelter: [-36, 60, -9], mat: [-35, 60, -9],
  });
  assert.ok(blocked > 0);
  assert.equal(cells.filter(c => c.b === 'minecraft:cobblestone').length, 13);
});

test('roof approach faces the support in every orientation and rejects unsafe or unknown floors', async () => {
  const { endRoofRoute } = await import('./expedition-end-camp.mjs');
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const cells = [];
    for (let x = -5; x <= 5; x++) for (let z = -5; z <= 5; z++) cells.push({ x, y: 59, z, b: 'minecraft:end_stone' });
    const here = [dz * 3, 60, dx * 3];
    const supported = { x: -dx, y: 62, z: -dz, b: 'minecraft:cobblestone' };
    const area = { origin: [-5, 57, -5], size: [11, 9, 11], cells, stats: { unloadedChunks: 0 } };
    const route = () => endRoofRoute(area, here, [0, 62, 0], [0.5 - dx, 60, 0.5 - dz]);
    assert.deepEqual(route(), []);
    cells.push(supported);
    assert.deepEqual(route().at(-1), [dx * 2, 60, dz * 2]);
    area.stats.unloadedChunks = 1;
    assert.deepEqual(route(), []);
    area.stats.unloadedChunks = 0;
    cells.push({ x: dx, y: 62, z: dz, b: 'minecraft:cobblestone' });
    assert.deepEqual(route(), []);
    cells.pop();
    cells.push({ x: dx * 2, y: 60, z: dz * 2, b: 'minecraft:lava' });
    assert.deepEqual(route(), []);
    cells.pop();
    area.cells = cells.filter(c => c.x !== dx * 2 || c.z !== dz * 2);
    assert.deepEqual(route(), []);
  }
});
