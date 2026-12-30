const assert = require('node:assert/strict');
const test = require('node:test');

test('the underground portal route equips the carried pickaxe to clear tuff', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const pos = [454, -53, -296];
  const pickaxe = { id: 'minecraft:wooden_pickaxe', slot: 4, maxDamage: 59, damage: 12 };
  let mainHand = { id: 'minecraft:cobblestone' };
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { crosshair: { pos, block: 'minecraft:tuff' } };
      case 'get_inventory': return { mainHand, slots: [pickaxe] };
      case 'select_slot':
        assert.equal(args.slot, pickaxe.slot);
        mainHand = pickaxe;
        return { mainHand };
      case 'break_block':
        assert.deepEqual(args.pos, pos);
        return { broken: mainHand === pickaxe };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await breakVisible(action, pos), { broken: true });
});

function portalCells(axis, missing) {
  const at = (along, y, normal, b) => axis === 'x' ? { x: along, y, z: normal, b } : { x: normal, y, z: along, b };
  const frame = [[0, -1], [1, -1], [-1, 0], [2, 0], [-1, 1], [2, 1], [-1, 2], [2, 2], [0, 3], [1, 3]];
  return [
    ...frame.filter(([along, y]) => !missing || `${along},${y}` !== String(missing))
      .map(([along, y]) => at(along, y, 0, 'minecraft:obsidian')),
    ...[-3, -2, -1, 1, 2, 3].map(normal => at(0, -1, normal, 'minecraft:cobblestone')),
  ];
}

test('portal search matches both axes, budgets the exact repair and selects a dry landing', async () => {
  const { findPortalFrame } = await import('./expedition-nether.mjs');
  for (const axis of ['x', 'z']) {
    const cells = portalCells(axis, [-1, 2]);
    const player = axis === 'x' ? { x: 0.5, y: 0, z: 4.5 } : { x: 4.5, y: 0, z: 0.5 };
    assert.equal(findPortalFrame(cells, player), undefined);
    assert.deepEqual(findPortalFrame(cells, player, 1), {
      axis, lit: false, opening: [0, 0, 0], missing: [axis === 'x' ? [-1, 2, 0] : [0, 2, -1]],
      landing: axis === 'x' ? [0, 0, 3] : [3, 0, 0],
    });
  }
});

test('the village ruin with a three-block opening needs only its missing top block', async () => {
  const { findPortalFrame } = await import('./expedition-nether.mjs');
  const obsidian = [
    [1, 71, 47], [2, 71, 47], [3, 71, 47], [4, 71, 47], [5, 71, 47],
    [1, 72, 47], [1, 73, 47], [1, 74, 47], [5, 72, 47], [5, 73, 47], [5, 74, 47],
    [2, 75, 47], [4, 75, 47], [5, 75, 47],
  ].map(([x, y, z]) => ({ x, y, z, b: 'minecraft:obsidian' }));
  const terrain = [
    { x: 1, y: 75, z: 47, b: 'minecraft:crying_obsidian' },
    ...[48, 49, 50].map(z => ({ x: 2, y: 71, z, b: 'minecraft:netherrack' })),
  ];
  const player = { x: 2.5, y: 72, z: 50.5 };
  const frame = findPortalFrame([...obsidian, ...terrain], player, 1);
  assert.deepEqual(frame, {
    opening: [2, 72, 47], axis: 'x', missing: [[3, 75, 47]], lit: false, landing: [2, 72, 50],
  });
  assert.equal(findPortalFrame([...obsidian, ...terrain], player, 0), undefined);

  const belowFrame = [
    { x: 2, y: 72, z: 46, b: 'minecraft:netherrack' },
    { x: 3, y: 71, z: 46, b: 'minecraft:netherrack' },
    ...[44, 45, 46].map(z => ({ x: 4, y: 70, z, b: 'minecraft:netherrack' })),
  ];
  assert.deepEqual(findPortalFrame([...obsidian, ...belowFrame], { x: 4.5, y: 71, z: 43.5 }, 1), {
    opening: [4, 72, 47], axis: 'x', missing: [[3, 75, 47]], lit: false, landing: [4, 71, 44],
  });
});

test('portal search rejects crying obsidian and refuses a landing across lava or a drop', async () => {
  const { findPortalFrame } = await import('./expedition-nether.mjs');
  const player = { x: 0.5, y: 0, z: 4.5 };
  const cells = portalCells('x');
  const crying = cells.map(block => block.x === -1 && block.y === 2
    ? { ...block, b: 'minecraft:crying_obsidian' } : block);
  assert.equal(findPortalFrame(crying, player, 1), undefined);
  const blocked = cells.filter(block => !(block.y === -1 && block.z === -1));
  blocked.push({ x: 0, y: 0, z: 1, b: 'minecraft:lava' });
  assert.equal(findPortalFrame(blocked, player), undefined);
});

test('the portal scout climbs toward the observed upright frame above its current elevation', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const ramp = Array.from({ length: 8 }, (_, x) => ({ x, y: 63 + x, z: 0, b: 'minecraft:stone' }));
  const frame = portalCells('x').map(({ x, y, z, b }) => ({ x: x + 7, y: y + 71, z: z - 3, b }));
  const raisedFrame = [[6, 72, -3], [6, 73, -3]];
  const lavaCap = [[-3, 70, 0], [-4, 70, 0]];
  let here = [0, 64, 0];
  let climbed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, dimension: OVERWORLD,
          position: { x: here[0] + 0.5, y: here[1], z: here[2] + 0.5 } };
      case 'get_inventory': return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
      case 'get_blocks': return { cells: here[1] >= 67 ? frame : ramp };
      case 'scan_blocks': return { matches: [{ name: 'minecraft:obsidian', positions: [...lavaCap, ...raisedFrame] }] };
      case 'go_to':
        assert.ok(args.pos[0] > here[0] && args.pos[1] > here[1], 'Follow supported rising ground to the frame');
        here = args.pos;
        climbed = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const result = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), undefined,
    { chooseRoute: () => assert.fail('A high observed portal should give the scout an objective') });
  assert.ok(climbed);
  assert.deepEqual(result.frame.landing, [7, 71, 0]);
});

test('the portal scout walks down supported ground toward a lower upright frame', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const ramp = Array.from({ length: 8 }, (_, x) => ({ x, y: 72 - x, z: 0, b: 'minecraft:stone' }));
  const frame = portalCells('x').map(({ x, y, z, b }) => ({ x: x + 8, y: y + 65, z: z - 3, b }));
  let here = [0, 73, 0];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, dimension: OVERWORLD,
          position: { x: here[0] + 0.5, y: here[1], z: here[2] + 0.5 } };
      case 'get_inventory': return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
      case 'get_blocks': return { cells: here[1] <= 68 ? frame : ramp };
      case 'scan_blocks':
        return { matches: [{ name: 'minecraft:obsidian', positions: [[7, 65, -3], [7, 66, -3]] }] };
      case 'go_to':
        assert.ok(args.pos[0] > here[0] && args.pos[1] < here[1], 'Descend on supported ground toward the frame');
        here = args.pos;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const result = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), undefined,
    { chooseRoute: () => assert.fail('A lower observed portal should give the scout an objective') });
  assert.deepEqual(result.frame.landing, [8, 65, 0]);
});

test('the Survival route loots obsidian and flint and crafts its own ignition', async () => {
  const { prepareNetherPortal } = await import('./expedition-nether.mjs');
  const chest = [2, 0, 3];
  const area = [...portalCells('x', [-1, 2]), { x: chest[0], y: chest[1], z: chest[2], b: 'minecraft:chest' }];
  const player = { inWorld: true, health: 20, food: 20, gameTime: 500, timeOfDay: 500, dimension: 'minecraft:overworld',
    position: { x: 0.5, y: 0, z: 3.5 }, crosshair: { pos: chest, block: 'minecraft:chest' } };
  const inventory = new Set(['minecraft:iron_ingot']);
  const content = new Set(['minecraft:obsidian', 'minecraft:flint', 'minecraft:iron_nugget', 'minecraft:cobblestone']);
  const actions = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: [...inventory].map(id => ({ id, count: 1 })) };
      case 'get_blocks': return { cells: area };
      case 'look': assert.deepEqual(args.at, chest); return {};
      case 'interact_block': assert.deepEqual(args.pos, chest); return { screenOpened: 'ContainerScreen' };
      case 'get_container': return { slots: [...content].map(id => ({ id, section: 'container' })) };
      case 'transfer_items':
        assert.equal(args.to, 'player');
        assert.ok(content.delete(args.item));
        inventory.add(args.item);
        return { moved: 1 };
      case 'stop': actions.push(name); return {};
      default: assert.fail(name);
    }
  };
  const craft = async (item, amount) => {
    assert.equal(item, 'minecraft:flint_and_steel');
    assert.equal(amount, 1);
    assert.ok(inventory.delete('minecraft:flint') && inventory.delete('minecraft:iron_ingot'));
    inventory.add(item);
    actions.push(item);
  };
  const prepared = await prepareNetherPortal(action, craft);
  assert.equal(prepared.lighter, 'minecraft:flint_and_steel');
  assert.deepEqual(prepared.frame.missing, [[-1, 2, 0]]);
  assert.ok(inventory.has('minecraft:iron_nugget'));
  assert.deepEqual([...content], ['minecraft:cobblestone']);
  assert.deepEqual(actions, ['stop', 'minecraft:flint_and_steel']);
});

test('a portal supplies chest is opened only when the player can actually see it', async () => {
  const { collectPortalLoot } = await import('./expedition-nether.mjs');
  const result = await collectPortalLoot(async name => {
    if (name === 'look') return {};
    if (name === 'observe') return { crosshair: { pos: [1, 0, 0], block: 'minecraft:stone' } };
    assert.fail(name);
  }, [2, 0, 0]);
  assert.equal(result, false);
});

test('a visible portal supplies chest is looted before following another scent', async () => {
  const { collectPortalLoot } = await import('./expedition-nether.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const chest = [6, 110, 2];
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 9859,
    position: { x: 8.14, y: 110, z: 2.5 }, crosshair: { pos: chest, block: 'minecraft:chest' } };
  const dog = { uuid: 'original', health: 12, sitting: false, sleeping: false, pos: [1.25, 110, 0.49] };
  const scent = createScentFollower({
    action: async () => ({ entities: [dog] }), now: () => 5000,
    readNotice: async () => ({ at: 4800, target: 'structure.mushroom_yorkie.buried_treasure' }),
    followMoving: async () => ({ player: { ...player, crosshair: null }, reason: 'caught up' }),
    report: () => {},
  });
  let moved = 0;
  const action = async (name, args) => {
    if (name === 'look' || name === 'stop') return {};
    if (name === 'observe') return player;
    if (name === 'interact_block') {
      assert.deepEqual(args.pos, chest);
      if ((await scent(player, dog.uuid)).crosshair) return { screenOpened: 'ContainerScreen' };
      return {};
    }
    if (name === 'get_container') return { slots: [{ section: 'container', id: 'minecraft:obsidian', count: 10 }] };
    if (name === 'transfer_items') {
      assert.deepEqual(args, { to: 'player', item: 'minecraft:obsidian' });
      moved += 10;
      return { moved: 10 };
    }
    assert.fail(name);
  };
  assert.equal(await collectPortalLoot(action, chest), true);
  assert.equal(moved, 10);
});

test('a portal scout picks up gravel and recycles the same block until it earns flint', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const gravel = 'minecraft:gravel';
  const flint = 'minecraft:flint';
  const iron = 'minecraft:iron_ingot';
  const lighter = 'minecraft:flint_and_steel';
  // xkjtuK: pickup walks now require dry footing under the whole path to the drop.
  const area = [...portalCells('x'), ...[1, 2].map(x => ({ x, y: -1, z: 3, b: 'minecraft:cobblestone' }))];
  const player = { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 500, timeOfDay: 500,
    dimension: OVERWORLD, position: { x: 0.5, y: 0, z: 3.5 } };
  const stock = new Set([iron]);
  let gravelBlock = [2, 0, 3];
  let drop;
  let breaks = 0;
  let placements = 0;
  let topAims = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: [...stock].map(id => ({ id, count: 1, slot: id === gravel ? 1 : 0 })) };
      case 'get_blocks': {
        const cells = gravelBlock ? [...area, { x: gravelBlock[0], y: gravelBlock[1], z: gravelBlock[2], b: gravel }] : area;
        return { cells };
      }
      case 'look':
        if (args.at) {
          assert.deepEqual(args.at, gravelBlock);
          player.crosshair = placements ? { pos: [0, -1, 2], block: 'minecraft:cobblestone' }
            : { pos: gravelBlock, block: gravel };
        } else {
          assert.ok(placements && Number.isFinite(args.yaw) && Number.isFinite(args.pitch));
          player.crosshair = { pos: gravelBlock, block: gravel, face: 'up' };
          topAims++;
        }
        return {};
      case 'select_slot':
        assert.equal(args.slot, 1);
        return { mainHand: { id: gravel } };
      case 'place_block':
        assert.ok(stock.delete(gravel));
        assert.equal(gravelBlock, undefined);
        gravelBlock = args.pos;
        placements++;
        return { placed: true, blockAtPos: gravel };
      case 'break_block': {
        assert.deepEqual(args.pos, gravelBlock);
        const item = ++breaks >= 3 ? flint : gravel;
        drop = { id: breaks, item: { id: item }, pos: gravelBlock.map(value => value + 0.5) };
        gravelBlock = undefined;
        return { broken: true };
      }
      case 'get_entities': return { entities: drop ? [drop] : [] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        stock.add(drop.item.id);
        drop = undefined;
        return { arrived: true };
      case 'scan_blocks': assert.fail('The scout should use the gravel dropped on its dry approach');
      default: assert.fail(name);
    }
  };
  const craft = async (item, amount) => {
    assert.equal(item, lighter);
    assert.equal(amount, 1);
    assert.ok(stock.delete(flint) && stock.delete(iron));
    stock.add(item);
  };
  assert.equal((await prepareNetherPortal(action, craft)).lighter, lighter);
  assert.equal(breaks, 3);
  assert.equal(placements, 2);
  assert.equal(topAims, 2);
});

test('a bounded ruin scout returns to the iron route if the ruin cannot be repaired', async () => {
  const { prepareNetherPortal } = await import('./expedition-nether.mjs');
  const stock = { slots: [
    { id: 'minecraft:water_bucket', count: 1 },
    { id: 'minecraft:flint_and_steel', count: 1 },
    { id: 'minecraft:cobblestone', count: 64 },
    { id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131, damage: 1 },
  ] };
  const player = { inWorld: true, onGround: true, health: 20, food: 20,
    dimension: 'minecraft:overworld', timeOfDay: 100, gameTime: 100, position: { x: 0.5, y: 64, z: 0.5 } };
  let surveys = 0;
  const action = async (name, args) => {
    if (name === 'observe') {
      assert.ok(++surveys <= 48, 'The optional detour must end before the normal iron search');
      return player;
    }
    if (name === 'get_inventory') return stock;
    if (name === 'get_blocks') return { cells: [{ x: 0, y: 63, z: 0, b: 'minecraft:stone' }] };
    if (name === 'scan_blocks') {
      assert.deepEqual(args.blocks, ['minecraft:obsidian'], 'The detour must not hunt for a casting pool');
      return { matches: [] };
    }
    assert.fail(name);
  };
  assert.equal(await prepareNetherPortal(action, () => assert.fail('No usable frame'), undefined, { ruinOnly: true }), null);
  assert.ok(surveys > 1);
});

test('a saved partial portal checks its own lava bank before the ordinary scout can move', async () => {
  const { prepareNetherPortal } = await import('./expedition-nether.mjs');
  const casting = { site: { origin: [63,70,46], front: [1,0] }, prepared: { remaining: 4 } };
  let surveyed = false;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
    assert.equal(name, 'get_blocks', 'A saved partial portal must be checked before any scout controls');
    assert.deepEqual(args.center, [63,72,46]);
    surveyed = true;
    return { cells: [], origin: [47,66,30], size: [33,13,33] };
  };
  await assert.rejects(prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), {}, { casting }),
    /enough lava routes for the saved portal mold/);
  assert.ok(surveyed);
});

test('portal scouting uses a remembered bearing when no structure is visible', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const sawMove = new Error('Reached the first step along the remembered bearing');
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
      dimension: OVERWORLD, position: { x: 0.5, y: 64, z: 0.5 } };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells: Array.from({ length: 19 }, (_, index) =>
      ({ x: index - 9, y: 63, z: 0, b: 'minecraft:stone' })) };
    if (name === 'scan_blocks') return { matches: [] };
    if (name === 'go_to') {
      assert.ok(args.pos[0] < 0 && args.pos[1] === 64);
      throw sawMove;
    }
    assert.fail(name);
  };
  await assert.rejects(prepareNetherPortal(action, () => assert.fail('No known frame'), undefined,
    { rememberedScent: [-50, 79, 0], chooseRoute: () => assert.fail('The remembered bearing should guide the first step') }),
  error => error === sawMove);
});

test('the natural casting retry looks for a lava pool before distant ruined frames', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const noticedLava = new Error('Reached the first pool survey');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 5000,
    gameTime: 1000, dimension: OVERWORLD, position: { x: 0.5, y: 64, z: 0.5 } };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:water_bucket', count: 1 },
      { id: 'minecraft:flint_and_steel', count: 1 },
      { id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 0 },
    ] };
    if (name === 'get_blocks') return { cells: [] };
    if (name === 'scan_blocks') {
      assert.deepEqual(args.blocks, ['minecraft:lava']);
      throw noticedLava;
    }
    assert.fail(name);
  };
  await assert.rejects(prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), undefined,
    { preferNaturalCasting: true }), error => error === noticedLava);
});

test('a stocked player surveys the nearby lava bank before nightfall', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const reachedSurvey = new Error('Reached the nearby bank survey');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 10_876,
    gameTime: 1000, dimension: OVERWORLD, position: { x: 0.5, y: 64, z: 0.5 } };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:water_bucket', count: 1 },
      { id: 'minecraft:flint_and_steel', count: 1 },
      { id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131, damage: 0 },
      { id: 'minecraft:cobblestone', count: 64 },
      { id: 'minecraft:cobblestone', count: 64 },
      { id: 'minecraft:cobblestone', count: 64 },
    ] };
    if (name === 'get_blocks') {
      if (args.size[0] === 29) throw reachedSurvey;
      return { cells: Array.from({ length: 12 }, (_, index) =>
        ({ x: 2 + index % 4, y: 63, z: Math.floor(index / 4), b: 'minecraft:lava' })) };
    }
    assert.fail(`Unexpected action before surveying nearby lava: ${name}`);
  };
  await assert.rejects(prepareNetherPortal(action, () => assert.fail('Already carrying ignition')), reachedSurvey);
});

test('campaign advice can redirect the portal scout from lava to ruined frames', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const ruinsSurvey = new Error('Reached the first ruins survey');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 5000,
    gameTime: 1000, dimension: OVERWORLD, position: { x: 0.5, y: 64, z: 0.5 } };
  const advice = { id: 'test', goal: 'search-ruins' };
  let changed = false;
  const portalCoach = {
    shouldConsider: () => true,
    consider: async observation => {
      assert.equal(observation.currentObjective, 'Find a surface lava pool in daylight');
      return advice;
    },
    accepted: async selected => {
      assert.equal(selected, advice);
      changed = true;
    },
    outcome: async () => assert.fail('A changed priority is not evidence of a portal site'),
  };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:water_bucket', count: 1 },
      { id: 'minecraft:flint_and_steel', count: 1 },
      { id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 0 },
      { id: 'minecraft:cooked_mutton', count: 2 },
      { id: 'minecraft:white_bed', count: 1 },
    ] };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', pos: [1, 64, 0], distance: 1, health: 16 }] };
    if (name === 'get_blocks') return { cells: [] };
    if (name === 'scan_blocks') {
      assert.ok(changed);
      assert.ok(args.blocks.includes('minecraft:obsidian'));
      throw ruinsSurvey;
    }
    assert.fail(name);
  };
  await assert.rejects(prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), { bed: [40, 64, 0] },
    { preferNaturalCasting: true, companionUuid: 'original', portalCoach }), error => error === ruinsSurvey);
});

test('portal advice earns credit only after surveying a usable ruin for the new route', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 5000, gameTime: 1000,
    dimension: OVERWORLD, position: { x: 0.5, y: 64, z: 4.5 } };
  const advice = { id: 'ruin', goal: 'search-ruins' };
  const site = portalCells('x').map(cell => ({ ...cell, y: cell.y + 64 }));
  const events = [];
  let surveyed = false;
  const portalCoach = {
    shouldConsider: () => true,
    consider: async (obs, offered) => {
      assert.equal(obs.scope, 'portal-scout');
      assert.ok(offered['search-ruins']);
      return advice;
    },
    accepted: async () => events.push(['accepted', surveyed]),
    outcome: async (choice, result, evidence) => events.push([choice.id, result, evidence.site, surveyed]),
  };
  const route = await prepareNetherPortal(async name => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', pos: [1, 64, 4], distance: 1, health: 16 }] };
    if (name === 'get_blocks') {
      surveyed = true;
      return { cells: site };
    }
    assert.fail(name);
  }, () => assert.fail('Already carrying ignition'), undefined, { companionUuid: 'original', portalCoach });
  assert.deepEqual(events, [['accepted', false], ['ruin', 'route-target-verified', route.frame.landing, true]]);
});

test('a scout waiting out the night can request and act on fresh advice', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 18, timeOfDay: 14_500,
    gameTime: 1000, dimension: OVERWORLD, position: { x: 0.5, y: 64, z: 4.5 }, threats: [] };
  const site = portalCells('x').map(cell => ({ ...cell, y: cell.y + 64 }));
  const events = [];
  const portalCoach = {
    shouldConsider: () => true,
    consider: async observation => {
      if (observation.review === 'portal scout departure') {
        events.push('bed-selected');
        return { id: 'bed-before-night', goal: 'prepare-bed' };
      }
      assert.equal(observation.daylightWaits, 1);
      assert.equal(observation.clock, 14_500);
      events.push('requested');
      return { id: 'change-route', goal: 'search-ruins' };
    },
    accepted: async () => { events.push('accepted'); },
    outcome: async (_choice, result) => { events.push(result); },
  };
  let waits = 0;
  const action = async name => {
    if (name === 'observe') {
      if (events.includes('bed-selected') && ++waits === 1) player.gameTime += 1_250;
      return { ...player };
    }
    if (name === 'get_entities') return { entities: [{ uuid: 'original', pos: [1, 64, 4], distance: 1, health: 16 }] };
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:flint_and_steel', count: 1 }, { id: 'minecraft:beef', count: 4 },
    ] };
    if (name === 'get_blocks') return { cells: events.includes('accepted') ? site : [] };
    if (name === 'scan_blocks') return { matches: [] };
    assert.fail(name);
  };
  action.reportStationary = () => assert.fail('The scout went idle without asking for a fresh plan');
  const route = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), undefined, {
    companionUuid: 'original', portalCoach, preferNaturalCasting: true,
  });
  assert.deepEqual(events, ['bed-selected', 'no-safe-task-boundary', 'requested', 'accepted', 'route-target-verified']);
  assert.equal(route.lighter, 'minecraft:flint_and_steel');
});

test('an exhausted portal route changes the search in the same Survival session', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 18, timeOfDay: 5000,
    gameTime: 1000, dimension: OVERWORLD, position: { x: 10.5, y: 64, z: 20.5 }, threats: [] };
  let surveys = 0;
  let replans = 0;
  const cells = portalCells('x').map(({ x, y, z, b }) => ({ x: x + 10, y: y + 64, z: z + 18, b }));
  const action = async name => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') {
      surveys++;
      return { cells: replans ? cells : [] };
    }
    if (name === 'scan_blocks') return { matches: [] };
    assert.fail(name);
  };
  const portal = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), undefined, {
    preferNaturalCasting: true,
    onScoutReplan: async ({ from, strategy }) => {
      assert.ok(surveys >= 240);
      assert.deepEqual(from, [10, 64, 20]);
      assert.equal(strategy, 'search-ruins');
      replans++;
    },
  });
  assert.equal(replans, 1);
  assert.deepEqual(portal.frame.opening, [10, 64, 18]);
  assert.equal(portal.lighter, 'minecraft:flint_and_steel');
});

const portalFoodCases = [[17, 2, 2], [6, 2, 2], [14, 8, 0]];
for (const [hunger, dropDistance, initialPortions] of portalFoodCases) test(`a food detour works at ${hunger} hunger and ${dropDistance} blocks`, async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const detourComplete = new Error('Measured an earned portion');
  const player = { inWorld: true, onGround: true, health: 20, food: hunger, timeOfDay: 5000,
    gameTime: 1000, dimension: OVERWORLD, position: { x: 0.5, y: 64, z: 0.5 } };
  const advice = { id: 'test', goal: 'gather-food' };
  let portions = initialPortions;
  let collected = 0;
  const portalCoach = {
    shouldConsider: () => true,
    consider: async () => advice,
    outcome: async (selected, result, evidence) => {
      assert.equal(selected.id, advice.id);
      assert.equal(result, hunger <= 14 ? 'hunger-restored' : 'food-restocked');
      assert.equal(portions, hunger <= 14 ? 2 : 3);
      assert.deepEqual([evidence.before, evidence.after], [initialPortions, portions]);
      assert.equal(evidence.food, hunger <= 14 ? hunger + 3 : hunger);
      throw detourComplete;
    },
  };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: portions ? [{ id: 'minecraft:beef', count: portions, slot: 0 }] : [] };
    if (name === 'get_entities') return { entities: args.type
      ? [{ uuid: 'original', pos: [1, 64, 0], distance: 1, health: 11 }]
      : [{ id: 7 + collected, item: { id: 'minecraft:beef' }, pos: [dropDistance, 64, 0], distance: dropDistance }] };
    if (name === 'get_blocks') return { cells: [] };
    if (name === 'go_to') {
      assert.equal(args.entityId, 7 + collected);
      collected++;
      portions++;
      return { arrived: true };
    }
    if (name === 'look') return true;
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:beef' } };
    if (name === 'use_item') {
      portions--;
      player.food = hunger + 3;
      return { completed: true, food: player.food };
    }
    assert.fail(name);
  };
  await assert.rejects(prepareNetherPortal(action, () => assert.fail('No crafting needed'), { bed: [40, 64, 0] },
    { preferNaturalCasting: true, companionUuid: 'original', portalCoach }), error => error === detourComplete);
});

test('a restored portal scout packs a bed and recovers its workbench away from camp', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const startedLavaSearch = new Error('Reached the lava scout with a bed');
  const table = 'minecraft:crafting_table';
  const bed = 'minecraft:white_bed';
  const spot = [2, 64, 0];
  const slots = [
    { id: 'minecraft:water_bucket', count: 1 },
    { id: 'minecraft:flint_and_steel', count: 1 },
    { id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 0 },
    { id: table, count: 1, slot: 3 },
    { id: 'minecraft:white_wool', count: 3 },
    { id: 'minecraft:oak_planks', count: 3 },
    { id: 'minecraft:cooked_mutton', count: 2 },
  ];
  let placed = false;
  let open = false;
  let crafts = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 18,
        timeOfDay: 5000, gameTime: 1000, dimension: OVERWORLD, position: { x: 0.5, y: 64, z: 0.5 },
        crosshair: placed ? { pos: spot, block: table } : undefined };
      case 'get_inventory': return { slots };
      case 'get_entities': return { entities: [{ uuid: 'original', pos: [1, 64, 0], distance: 1, health: 16 }] };
      case 'get_blocks': return { cells: [{ x: 2, y: 63, z: 0, b: 'minecraft:stone' },
        ...(placed ? [{ x: 2, y: 64, z: 0, b: table }] : [])] };
      case 'select_slot':
        assert.equal(args.slot, 3);
        return { mainHand: { id: table } };
      case 'place_block':
        assert.deepEqual(args.pos, spot);
        slots.splice(slots.findIndex(stack => stack.id === table), 1);
        placed = true;
        return { placed: true, blockAtPos: table };
      case 'look': return {};
      case 'interact_block':
        assert.deepEqual(args.pos, spot);
        assert.ok(placed);
        open = true;
        return { screenOpened: 'CraftingScreen' };
      case 'stop':
        assert.ok(args.closeScreen);
        open = false;
        return {};
      case 'break_block':
        assert.deepEqual(args.pos, spot);
        assert.ok(!open);
        placed = false;
        slots.push({ id: table, count: 1, slot: 3 });
        return { broken: true };
      case 'scan_blocks':
        assert.deepEqual(args.blocks, ['minecraft:lava']);
        assert.ok(slots.some(stack => stack.id === bed), 'The scout left without a field bed');
        assert.ok(slots.some(stack => stack.id === table), 'The portable workbench was left behind');
        assert.equal(crafts, 1);
        throw startedLavaSearch;
      default: assert.fail(name);
    }
  };
  const craft = async (item, count) => {
    assert.equal(item, bed);
    assert.equal(count, 1);
    assert.ok(open);
    crafts++;
    slots.push({ id: bed, count });
  };
  await assert.rejects(prepareNetherPortal(action, craft, { bed: [40, 64, 0] },
    { preferNaturalCasting: true, companionUuid: 'original' }), error => error === startedLavaSearch);
});

test('a night start without a bed looks for cover before spending the daylight scout budget', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const checkingCover = new Error('Surveying cover for the night');
  const player = { inWorld: true, onGround: true, health: 20, food: 17, timeOfDay: 22600,
    gameTime: 125200, dimension: OVERWORLD, position: { x: 0.5, y: 64, z: 0.5 } };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells: [] };
    if (name === 'get_entities' && args.type) return {
      entities: [{ uuid: 'original', health: 20, distance: 2, pos: [2, 64, 0] }],
    };
    if (name === 'get_entities' && args.radius === 12) throw checkingCover;
    assert.fail(`Unexpected action before sheltered daylight: ${name}`);
  };
  await assert.rejects(prepareNetherPortal(action, () => assert.fail('No bed supplies'), undefined,
    { preferNaturalCasting: true, companionUuid: 'original' }), error => error === checkingCover);
});

test('Nether pearl gathering skips a forest on a different elevation', async () => {
  const { gatherWarpedForestPearls } = await import('./expedition-pearls.mjs');
  const action = async name => {
    if (name === 'observe') return { dimension: 'minecraft:the_nether', onGround: true, health: 20, position: { y: 64 } };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:stone_sword', maxDamage: 131, damage: 1, count: 1 }] };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:warped_nylium',
      positions: Array.from({ length: 12 }, (_, x) => [x, 74, 0]) }] };
    assert.fail('Scouting must not leave the return landing for this forest');
  };
  await gatherWarpedForestPearls(action, 'original', 20);
});

test('a wounded portal scout looks for a dugout before running under nighttime arrows', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const plannedCover = new Error('Reached the emergency dugout survey');
  const owner = { inWorld: true, onGround: true, health: 9, food: 16, dimension: OVERWORLD,
    timeOfDay: 14328, gameTime: 75152, position: { x: 498.6, y: 66, z: -39.58 },
    threats: [{ id: 12, type: 'minecraft:skeleton', distance: 9 }] };
  const action = async (name, args) => {
    if (name === 'observe') return owner;
    assert.equal(name, 'get_blocks', 'The wounded scout should first inspect the nearby cover');
    assert.deepEqual(args.size, [15, 11, 15]);
    throw plannedCover;
  };
  await assert.rejects(prepareNetherPortal(action, () => assert.fail('Crafting while exposed'), undefined),
    error => error === plannedCover);
});

test('a critically wounded portal scout checks a retreat from an immediate threat', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const assessedThreat = new Error('Reached the retreat threat survey');
  const owner = { inWorld: true, onGround: true, health: 2.7, food: 17, dimension: OVERWORLD,
    timeOfDay: 9000, gameTime: 76240, position: { x: -123.7, y: 65, z: -261.4 },
    threats: [{ id: 12, type: 'minecraft:skeleton', distance: 1 }] };
  const action = async name => {
    if (name === 'observe') return owner;
    assert.equal(name, 'get_entities');
    throw assessedThreat;
  };
  await assert.rejects(prepareNetherPortal(action, () => assert.fail('Crafting while exposed'), undefined),
    error => error === assessedThreat);
});

test('a ruin scout repairs and lights the opening using only recovered chest supplies', async () => {
  const { lightNetherPortal, prepareNetherPortal } = await import('./expedition-nether.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const chest = [2, 0, 3];
  const cells = [...portalCells('x', [-1, 2]), { x: 2, y: 0, z: 3, b: 'minecraft:chest' }];
  const stock = [];
  const contents = new Set(['minecraft:obsidian', 'minecraft:fire_charge']);
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 500, gameTime: 500,
    dimension: 'minecraft:overworld', position: { x: 0.5, y: 0, z: 3.5 },
    crosshair: { pos: chest, block: 'minecraft:chest' } };
  let held;
  let repaired = false;
  let lit = false;
  let clock = 1_000;
  const followScent = createScentFollower({
    action: async () => ({ entities: [{ uuid: 'original', pos: [9.5, 0, 3.5], health: 12, sitting: false,
      sleeping: false }] }),
    followMoving: () => assert.fail('A mineshaft scent must not pull the player away from the portal'),
    readNotice: async () => ({ at: clock, target: 'structure.mushroom_yorkie.mineshaft' }),
    report: () => {}, now: () => clock,
  });
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        clock += 1_000;
        return followScent(player, 'original');
      case 'get_inventory': return { slots: stock };
      case 'get_blocks': return { cells: lit ? [{ x: 0, y: 0, z: 0, b: 'minecraft:nether_portal' }] : cells };
      case 'look': assert.deepEqual(args.at, chest); return {};
      case 'interact_block':
        if (args.pos.join() === chest.join()) return { screenOpened: 'ContainerScreen' };
        assert.deepEqual(args.pos, [0, -1, 0]);
        assert.ok(repaired && held === 'minecraft:fire_charge');
        lit = true;
        return { success: true };
      case 'get_container': return { slots: [...contents].map(id => ({ id, section: 'container' })) };
      case 'transfer_items':
        assert.equal(args.to, 'player');
        assert.ok(contents.delete(args.item));
        stock.push({ id: args.item, count: 1 });
        return { moved: 1 };
      case 'go_to':
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      case 'place_block':
        assert.deepEqual(args.pos, [-1, 2, 0]);
        assert.equal(held, 'minecraft:obsidian');
        repaired = true;
        return { blockAtPos: held };
      case 'stop': return {};
      default: assert.fail(name);
    }
  };
  const ruin = await prepareNetherPortal(action, () => assert.fail('Used earned loot directly'), undefined, { ruinOnly: true });
  assert.equal(ruin.lighter, 'minecraft:fire_charge');
  assert.deepEqual(await lightNetherPortal(action, (_, item) => { held = item; }, ruin), [0, 0, 0]);
  assert.ok(lit);
});

test('waiting for Mushroom at a Nether crossing ignores a new mineshaft lead', async () => {
  const { NETHER, OVERWORLD, withCompanion } = await import('./expedition-nether.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const original = { uuid: 'original', pos: [4.5, 64, 0.5], distance: 4, health: 12, sitting: false, sleeping: false };
  let observations = 0;
  const followScent = createScentFollower({
    action: async () => ({ entities: [original] }),
    readNotice: async () => ({ at: 1_000, target: 'structure.mushroom_yorkie.mineshaft' }),
    followMoving: () => assert.fail('The first crossing observation must not follow a scent'),
    report() {}, now: () => 1_000,
  });
  const action = async name => {
    if (name === 'get_entities') return { entities: [original] };
    assert.equal(name, 'observe');
    return followScent({ inWorld: true, onGround: true, health: 20, timeOfDay: 200,
      position: { x: 0.5, y: 64, z: 0.5 }, dimension: observations++ ? NETHER : OVERWORLD }, original.uuid);
  };
  const arrived = await withCompanion(action, NETHER, original.uuid);
  assert.equal(arrived.dimension, NETHER);
});

test('portal scouting waits for the original dog before surveying an available frame', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const player = { inWorld: true, onGround: true, health: 20, dimension: OVERWORLD,
    position: { x: 0.5, y: 0, z: 4.5 } };
  const original = { uuid: 'original', health: 12, distance: 9, pos: [0.5, 0, 13.5] };
  const neighbor = { uuid: 'other-dog', health: 12, distance: 1, pos: [1.5, 0, 4.5] };
  let observations = 0;
  const action = async (name) => {
    switch (name) {
      case 'observe': return player;
      case 'get_entities':
        observations++;
        return { entities: [neighbor, observations > 1 ? { ...original, distance: 4, pos: [0.5, 0, 8.5] } : original] };
      case 'get_inventory': return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
      case 'get_blocks':
        assert.ok(observations >= 2, 'Do not survey the next route before the original dog catches up');
        return { cells: portalCells('x') };
      default: assert.fail(name);
    }
  };
  const result = await prepareNetherPortal(action, () => assert.fail('Already carrying flint and steel'), undefined,
    { companionUuid: original.uuid });
  assert.deepEqual(result.frame.landing, [0, 0, 3]);
});

test('a restored portal runner returns to its seated dog before scouting', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const original = { uuid: 'original', id: 41, health: 12, pos: [0.5, 0, 12.2], sleeping: false };
  const neighbor = { ...original, uuid: 'different-dog', id: 42 };
  const track = Array.from({ length: 21 }, (_, z) => ({ x: 0, y: -1, z, b: 'minecraft:stone' }));
  const ignition = { id: 'minecraft:flint_and_steel', slot: 0, count: 1 };
  const uses = [];
  let sitting = true;
  let z = 4.5;
  let crosshair;
  const action = async (name, args) => {
    const distance = Math.abs(original.pos[2] - z);
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, dimension: OVERWORLD,
          position: { x: 0.5, y: 0, z }, crosshair };
      case 'get_entities':
        return { entities: [{ ...neighbor, sitting: true, distance: 1 },
          ...(args.radius >= distance ? [{ ...original, sitting, distance }] : [])] };
      case 'get_blocks':
        return { cells: sitting ? track : portalCells('x').map(cell => ({ ...cell, z: cell.z + 9 })) };
      case 'go_to':
        assert.ok(sitting && args.pos[2] > z && args.pos[2] < original.pos[2], 'Approach the original dog on dry ground');
        z = args.pos[2] + 0.5;
        return { arrived: true, position: [0.5, 0, z] };
      case 'look':
        assert.equal(args.entityId, original.id);
        crosshair = { id: original.id };
        return {};
      case 'get_inventory':
        assert.ok(distance <= 4, 'Do not start the portal search while the original dog is sitting out of reach');
        return { slots: [ignition] };
      case 'select_slot':
        assert.notEqual(args.slot, ignition.slot);
        return {};
      case 'interact_entity':
        uses.push(args.entityId);
        sitting = false;
        return { success: true };
      default: assert.fail(name);
    }
  };
  const result = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), undefined,
    { companionUuid: original.uuid });
  assert.equal(result.lighter, ignition.id);
  assert.deepEqual(uses, [original.id]);
});

test('portal scouting descends through a checked canopy layer before resuming the search', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const canopy = [0, 68, 6];
  const ground = [{ x: 0, y: 68, z: 6, b: 'minecraft:oak_leaves' },
    { x: 0, y: 67, z: 6, b: 'minecraft:oak_leaves' },
    // The landing stays attached after the leaf above it is cut.
    { x: 0, y: 66, z: 6, b: 'minecraft:oak_log' }];
  const frame = portalCells('x').map(cell => ({ ...cell, y: cell.y + 68, z: cell.z + 3 }));
  let y = 69;
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, dimension: OVERWORLD, position: { x: 0.699999988, y, z: 6.699999988 },
          onGround: true, health: 20, gameTime: 85000, timeOfDay: 1000 };
      case 'get_entities':
        return { entities: [{ uuid: 'original', pos: [0.8, y, 6.5], distance: 0.3, health: 12 }] };
      case 'get_inventory': return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
      case 'get_blocks': return { cells: y === 69 ? ground : frame };
      case 'break_block':
        assert.deepEqual(args.pos, canopy);
        cuts.push(args.pos);
        y = 68;
        return { broken: true };
      default: assert.fail('Leave the observed canopy before continuing: ' + name);
    }
  };
  const portal = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), undefined,
    { companionUuid: 'original' });
  assert.deepEqual(cuts, [canopy]);
  assert.equal(portal.lighter, 'minecraft:flint_and_steel');
});

for (const support of ['minecraft:stone', 'minecraft:water', undefined]) {
  test(`ruin scent follows Mushroom only when the observed lead is dry (${support ?? 'unknown'})`, async () => {
    const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
    const stone = z => ({ x: 0, y: -1, z, b: 'minecraft:stone' });
    const trail = Array.from({ length: 19 }, (_, index) => stone(index));
    const dryLead = support === 'minecraft:stone';
    const dog = { uuid: 'original', health: 12, pos: [0.5, 0, dryLead ? 15.5 : 9.5] };
    let position = { x: 0.5, y: 0, z: 4.5 };
    let followed = false;
    let checkedFooting = false;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, dimension: OVERWORLD, position };
        case 'get_entities':
          return { entities: [{ ...dog, distance: followed ? 2 : dog.pos[2] - position.z }] };
        case 'get_inventory': return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
        case 'get_blocks':
          if (args.size[0] === 1) {
            checkedFooting = true;
            return { cells: support ? [{ ...stone(Math.floor(dog.pos[2])), b: support }] : [] };
          }
          return { cells: dryLead && !followed ? trail : portalCells('x') };
        case 'go_to':
          assert.ok(checkedFooting && dryLead);
          assert.ok(args.pos[2] > position.z && args.maxTicks === 24);
          position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
          followed = true;
          return { arrived: true, position: [position.x, position.y, position.z] };
        default: assert.fail(name);
      }
    };
    const result = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), undefined,
      { companionUuid: dog.uuid, readPortalScent: async () => true });
    assert.ok(checkedFooting);
    assert.equal(followed, dryLead);
    assert.equal(result.lighter, 'minecraft:flint_and_steel');
  });
}

test('a well-fed portal scout packs a meal for Mushroom before leaving dry ground', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 19, timeOfDay: 9806, gameTime: 107383,
    dimension: OVERWORLD, position: { x: 0.5, y: 0, z: 4.5 }, threats: [] };
  const dog = { uuid: 'original', health: 12, distance: 2, pos: [1.5, 0, 4.5] };
  const meal = { id: 'minecraft:mutton', count: 1 };
  const drop = { id: 28, item: meal, distance: 3, pos: [3.5, 0, 4.5] };
  const lighter = { id: 'minecraft:flint_and_steel', count: 1 };
  let packed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: packed ? [lighter, meal] : [lighter] };
      case 'get_entities': return { entities: args.type ? [dog] : [drop] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        packed = true;
        return { arrived: true };
      case 'get_blocks':
        assert.ok(packed, 'The player should pack a meal while Mushroom is healthy and nearby');
        return { cells: portalCells('x') };
      default: assert.fail(name);
    }
  };
  const result = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'),
    undefined, { companionUuid: dog.uuid });
  assert.equal(result.lighter, lighter.id);
  assert.ok(packed);
});

test('portal scouting regroups and feeds the original injured dog after an unconfirmed feeding', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const player = { inWorld: true, onGround: true, health: 20, dimension: OVERWORLD,
    position: { x: 0.5, y: 0, z: 4.5 }, threats: [] };
  const dog = { id: 19, uuid: 'original', health: 8, distance: 2, pos: [1.5, 0, 4.5] };
  const meal = { id: 'minecraft:mutton', count: 1 };
  const drop = { id: 28, item: meal, distance: 3, pos: [3.5, 0, 4.5] };
  const lighter = { id: 'minecraft:flint_and_steel', count: 1 };
  let carryingFood = false;
  let aimed = false;
  let autoEat = true;
  let feedAttempts = 0;
  let regrouped = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: aimed ? { id: dog.id } : undefined };
      case 'get_inventory': return carryingFood ? { mainHand: meal, slots: [lighter, meal] } : { slots: [lighter] };
      case 'get_entities': return { entities: args.type ? [dog] : [drop] };
      case 'set_reflexes':
        autoEat = args?.autoEat ?? autoEat;
        return { autoEat };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        assert.ok(args.maxTicks <= 22);
        assert.equal(autoEat, false);
        carryingFood = true;
        return { arrived: true };
      case 'look':
        assert.equal(args.entityId, dog.id);
        aimed = true;
        return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.ok(carryingFood);
        carryingFood = false;
        if (++feedAttempts === 1) return { success: false };
        assert.ok(regrouped);
        dog.health = 12;
        return { success: true };
      case 'get_blocks':
        if (dog.health === 8) {
          assert.equal(feedAttempts, 1);
          assert.deepEqual(args.size, [23, 15, 23]);
          regrouped = true;
          return null;
        }
        return { cells: portalCells('x') };
      default: assert.fail(name);
    }
  };
  const result = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'),
    undefined, { companionUuid: dog.uuid });
  assert.equal(result.lighter, lighter.id);
  assert.equal(autoEat, true);
  assert.equal(feedAttempts, 2);
  assert.equal(dog.health, 12);
});

test('portal scouting takes a different leg after doubling back for Mushroom', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const area = [
    ...Array.from({ length: 8 }, (_, x) => ({ x, y: -1, z: 0, b: 'minecraft:grass_block' })),
    ...[1, 2, 3].map(z => ({ x: 0, y: -1, z, b: 'minecraft:grass_block' })),
  ];
  const start = { x: 0.5, y: 0, z: 0.5 };
  let position = start;
  let separated = false;
  let regrouped = false;
  let foundFrame = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, dimension: OVERWORLD, position };
      case 'get_entities':
        return { entities: [{ uuid: 'original', health: 12, distance: separated ? 30 : 1,
          pos: separated ? [-24, 0, 0.5] : [position.x, 0, position.z] }] };
      case 'get_inventory': return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
      case 'get_blocks': return { cells: foundFrame ? portalCells('x') : area };
      case 'scan_blocks': return { matches: [] };
      case 'go_to': {
        const [x, y, z] = args.pos;
        if (separated) {
          assert.deepEqual(args.pos, [0, 0, 0]);
          separated = false;
          regrouped = true;
        } else if (!regrouped) {
          assert.ok(x > 0 && z === 0);
          separated = true;
        } else {
          assert.ok(x === 0 && z > 0, 'The pair should avoid the leg they just had to abandon');
          foundFrame = true;
        }
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: [position.x, y, position.z] };
      }
      default: assert.fail(name);
    }
  };
  const result = await prepareNetherPortal(action, () => assert.fail('Already carrying flint and steel'),
    undefined, { companionUuid: 'original' });
  assert.equal(result.lighter, 'minecraft:flint_and_steel');
});

test('portal scouting opens the observed shelter door and heads out with Mushroom', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const feet = [1, 64, 0];
  const door = [1, 64, 1];
  const exit = [1, 64, 2];
  const block = ([x, y, z], b = 'minecraft:cobblestone') => ({ x, y, z, b });
  const room = [
    ...[0, 1, 2, 3].map(z => block([1, 63, z])),
    block([1, 66, 0]),
    block(door, 'minecraft:oak_door'), block([1, 65, 1], 'minecraft:oak_door'),
  ];
  let opened = false;
  let outside = false;
  let aimed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const [x, y, z] = outside ? exit : feet;
        return { inWorld: true, onGround: true, health: 20, dimension: OVERWORLD,
          timeOfDay: 400, gameTime: 400, position: { x: x + 0.5, y, z: z + 0.5 },
          crosshair: aimed && { pos: door } };
      }
      case 'get_entities':
        return { entities: [{ uuid: 'original', health: 12, distance: 1.2,
          pos: outside ? [1.5, 64, 1.3] : [1.5, 64, 0.25], sleeping: false, sitting: false }] };
      case 'get_inventory': return { slots: [{ id: 'minecraft:flint_and_steel', count: 1 }] };
      case 'get_blocks': return { cells: outside ? portalCells('x') : room };
      case 'go_to':
        assert.deepEqual(args.pos, exit);
        if (!opened) return { arrived: false, reason: 'closed doorway' };
        outside = true;
        return { arrived: true };
      case 'look':
        assert.deepEqual(args.at, door);
        aimed = true;
        return {};
      case 'interact_block':
        assert.ok(aimed);
        assert.deepEqual(args.pos, door);
        opened = true;
        return { success: true };
      default: assert.fail(`Unexpected ${name}`);
    }
  };
  const result = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'),
    undefined, { companionUuid: 'original' });
  assert.ok(opened && outside);
  assert.equal(result.lighter, 'minecraft:flint_and_steel');
});

test('Nether travel verifies the landing before crossing when the walker overshoots it', async () => {
  const { netherRoundTrip, OVERWORLD } = await import('./expedition-nether.mjs');
  const landing = [3, 63, 28];
  const frame = { axis: 'x', opening: [3, 63, 27], landing, missing: [], lit: true };
  let walked = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, dimension: OVERWORLD,
          position: walked ? { x: 3.54, y: 63, z: 29.22 } : { x: 3.5, y: 63, z: 31.5 } };
      case 'get_entities':
        return { entities: [{ uuid: 'mushroom', health: 12 }] };
      case 'go_to':
        assert.deepEqual(args.pos, landing);
        walked = true;
        return { arrived: true, position: [3.41, 64.12, 28.33], player: { onGround: false } };
      case 'get_blocks':
        return { cells: [{ x: 3, y: 62, z: 28, b: 'minecraft:netherrack' }], stats: { unloadedChunks: 0 } };
      case 'move':
        assert.ok(args.sneak && args.forward);
        return { completed: true };
      default:
        assert.fail('Portal travel was attempted before verifying settled footing');
    }
  };
  await assert.rejects(netherRoundTrip(action, 'mushroom', () => {}, async () => ({ frame })),
    /settle on the dry Nether portal landing/);
});

test('the portal site is ready after the same dog reaches dry ground within six blocks', async () => {
  const { stageNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  const landing = [0, 63, 3];
  const dogPosition = [1.5, 63, 4.5];
  let verifiedDogFooting = 0;
  await stageNetherPortal(async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: OVERWORLD,
        health: 20, position: { x: 0.5, y: 63, z: 3.5 } };
      case 'go_to':
        assert.deepEqual(args.pos, landing);
        return { arrived: true };
      case 'get_entities':
        return { entities: [{ uuid: 'other-dog', health: 12, distance: 1 },
          { uuid: 'original', pos: dogPosition, health: 12, distance: 1.4, sleeping: false, sitting: false }] };
      case 'get_blocks':
        assert.deepEqual(args.center, [1, 63, 4]);
        return { cells: [{ x: 1, y: 62, z: 4, b: ++verifiedDogFooting === 1 ? 'minecraft:water' : 'minecraft:sand' }] };
      default: assert.fail(name);
    }
  }, 'original', landing);
  assert.equal(verifiedDogFooting, 2);
});

test('Nether travel quiets automatic attacks before either crossing', async () => {
  const { netherRoundTrip, NETHER, OVERWORLD } = await import('./expedition-nether.mjs');
  const opening = [0, 0, 0];
  const landing = [0, 0, 3];
  const interior = [0, 1].flatMap(x => [0, 1, 2].map(y => ({ x, y, z: 0, b: 'minecraft:nether_portal' })));
  const frame = { axis: 'x', opening, landing, missing: [], lit: true };
  for (const interrupted of [false, true]) {
    const retreat = new Error('Stopped with Mushroom in the Nether');
    const reflexes = { autoDefend: true, chargeRanged: true };
    let dimension = OVERWORLD;
    let gameTime = 0;
    const settled = { x: 0.5, y: 0, z: 3.5 };
    let position = settled;
    let recoveredFromOvershoot = false;
    let landedAt;
    let worked = false;
    let crossedHome = false;
    let settledAtHome = false;
    let reunionChecks = 0;
    const arrivalScans = new Map();
    const action = async (name, args) => {
      switch (name) {
        case 'observe':
          gameTime += dimension === NETHER && !worked ? 20 : 400;
          return { inWorld: true, onGround: true, health: 20, dimension, gameTime, position };
        case 'get_entities': {
          const distance = settledAtHome && ++reunionChecks === 1 ? 9.83 : 2;
          return { entities: [{ uuid: 'mushroom', health: 12, distance }] };
        }
        case 'move':
          assert.ok(args.sneak && args.forward);
          recoveredFromOvershoot = true;
          position = settled;
          return { completed: true };
        case 'get_blocks': {
          if ((dimension === NETHER || crossedHome) && Number(args.size?.[0]) === 19) {
            const count = arrivalScans.get(dimension) ?? 0;
            arrivalScans.set(dimension, count + 1);
            // The dimension and original dog can appear before destination chunks.
            if (!count) return { cells: [], stats: { unloadedChunks: 0, nonAir: 0 } };
          }
          return { cells: [...portalCells('x'), ...interior] };
        }
        case 'set_reflexes': return { ...Object.assign(reflexes, args) };
        case 'go_to':
          if (String(args.pos) === String(opening)) {
            assert.ok(recoveredFromOvershoot);
            assert.deepEqual(reflexes, { autoDefend: false, chargeRanged: false });
            if (dimension === NETHER) assert.ok(gameTime >= landedAt + 320, 'Wait before using the portal again');
            dimension = dimension === OVERWORLD ? NETHER : OVERWORLD;
            crossedHome = dimension === OVERWORLD;
            if (crossedHome) position = { x: 0.5, y: 0, z: 0.5 };
          } else if (!recoveredFromOvershoot) {
            position = { x: 0.5, y: 0, z: 4.22 };
          } else if (dimension === NETHER) {
            landedAt ??= gameTime;
          } else if (crossedHome) {
            assert.deepEqual([args.pos[0], args.pos[1], Math.abs(args.pos[2])], landing);
            position = { x: 0.5, y: 0, z: args.pos[2] + 0.5 };
            settledAtHome = true;
          }
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    const trip = netherRoundTrip(action, 'mushroom', () => assert.fail('The portal is lit'), async () => ({ frame }),
      OVERWORLD, async () => {
        assert.deepEqual(reflexes, { autoDefend: false, chargeRanged: false });
        // GL6RKj: two ghast shots knocked a waiting player into lava before the cooldown expired.
        assert.ok(gameTime - landedAt < 80, 'Start scouting as soon as the landing is safe');
        worked = true;
        if (interrupted) throw retreat;
      });
    if (interrupted) await assert.rejects(trip, error => error === retreat);
    else await trip;
    assert.equal(dimension, interrupted ? NETHER : OVERWORLD);
    assert.equal(arrivalScans.get(NETHER), 2);
    if (!interrupted) assert.equal(arrivalScans.get(OVERWORLD), 2);
    if (!interrupted) assert.equal(reunionChecks, 2, 'Wait for the original dog within six blocks after the crossing');
    assert.equal(settledAtHome, !interrupted, 'Leave the portal before the caller crafts with the earned rod');
    assert.deepEqual(reflexes, { autoDefend: !interrupted, chargeRanged: !interrupted });
  }
});

test('portal scout follows Mushroom when structure scenting leads ten blocks ahead instead of rejecting the heading', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  let here = [0, 64, 0];
  const floor = [];
  for (let x = -6; x <= 28; x++) {
    for (let z = -6; z <= 6; z++) floor.push({ x, y: 63, z, b: 'minecraft:grass_block' });
  }
  const frame = portalCells('x').map(({ x, y, z, b }) => ({ x: x + 16, y: y + 64, z: z - 3, b }));
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 1000, timeOfDay: 1000,
          dimension: OVERWORLD, position: { x: here[0] + 0.5, y: here[1], z: here[2] + 0.5 }, threats: [] };
      case 'get_entities': {
        const dogX = Math.min(16, here[0] + 10);
        const dist = Math.hypot(dogX - here[0], 0);
        return { entities: [{ id: 7, uuid: 'original', type: 'mushroom_yorkie:mushroom_yorkie',
          pos: [dogX + 0.5, 64, 0.5], distance: dist, health: 12, sitting: false, sleeping: false, recentlyHurt: false }] };
      }
      case 'get_inventory':
        return { slots: [{ id: 'minecraft:flint_and_steel', count: 1, slot: 0 }, { id: 'minecraft:cooked_beef', count: 4, slot: 1 }] };
      case 'get_blocks':
        return { cells: here[0] >= 10 ? [...floor, ...frame] : floor, stats: { unloadedChunks: 0 } };
      case 'scan_blocks':
        return { matches: [] };
      case 'go_to':
        assert.ok(args.pos[0] > here[0], `Expected scout to advance east along Mushroom's scent lead, got ${args.pos} from ${here}`);
        here = args.pos;
        return { arrived: true, position: [here[0] + 0.5, here[1], here[2] + 0.5] };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  const result = await prepareNetherPortal(action, () => assert.fail('Already carrying ignition'), undefined,
    { companionUuid: 'original' });
  assert.ok(here[0] >= 10);
  assert.equal(result.lighter, 'minecraft:flint_and_steel');
});

test('portal scout parks Mushroom on dry ground after repeated terrain regroups and recalls him once a site is found', async () => {
  const { prepareNetherPortal, OVERWORLD } = await import('./expedition-nether.mjs');
  let here = [0, 64, 0];
  let dogPos = [0.5, 59, 0.5];
  let dogSeated = false;
  let separatedCount = 1;
  let parkedCount = 0;
  let recalledCount = 0;
  let selectedSlot = 0;
  const slots = [
    { id: 'minecraft:flint_and_steel', count: 1, slot: 1 },
    { id: 'minecraft:cooked_beef', count: 4, slot: 2 },
  ];
  const floor = [];
  for (let x = -6; x <= 32; x++) {
    for (let z = -6; z <= 6; z++) floor.push({ x, y: 63, z, b: 'minecraft:grass_block' });
  }
  const frame = portalCells('x').map(({ x, y, z, b }) => ({ x: x + 22, y: y + 64, z: z - 3, b }));
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 1500, timeOfDay: 1500,
          dimension: OVERWORLD, position: { x: here[0] + 0.5, y: here[1], z: here[2] + 0.5 }, threats: [] };
      case 'get_entities': {
        const dist = Math.hypot(dogPos[0] - (here[0] + 0.5), dogPos[2] - (here[2] + 0.5));
        return { entities: [{ id: 9, uuid: 'original', type: 'mushroom_yorkie:mushroom_yorkie',
          pos: dogPos, distance: dist, health: 12, sitting: dogSeated, sleeping: false, recentlyHurt: false }] };
      }
      case 'get_inventory':
        return { mainHand: slots.find(s => s.slot === selectedSlot) ?? {}, selectedSlot, slots };
      case 'get_blocks':
        return { cells: here[0] >= 18 ? [...floor, ...frame] : floor, stats: { unloadedChunks: 0 } };
      case 'scan_blocks':
        return { matches: [] };
      case 'go_to':
        if (dogPos[1] < 64) {
          dogPos = [here[0] + 0.5, 64, here[2] + 0.5];
          return { arrived: true, position: [here[0] + 0.5, here[1], here[2] + 0.5] };
        }
        here = args.pos ?? [Math.floor(dogPos[0]), 64, Math.floor(dogPos[2])];
        if (!dogSeated) {
          if (separatedCount < 2) {
            separatedCount++;
            dogPos = [here[0] + 0.5, 59, here[2] + 0.5];
          } else {
            dogPos = [here[0] + 0.5, 64, here[2] + 0.5];
          }
        }
        return { arrived: true, position: [here[0] + 0.5, here[1], here[2] + 0.5] };
      case 'select_slot':
        selectedSlot = args.slot;
        return { mainHand: slots.find(s => s.slot === selectedSlot) ?? {} };
      case 'look':
      case 'stop':
        return {};
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  const result = await prepareNetherPortal(action, () => {}, undefined, {
    companionUuid: 'original',
    chooseRoute: async (_player, candidates) => candidates.find(c => c.pos[0] > here[0]) ?? candidates[0],
    parkCompanion: async () => { dogSeated = true; parkedCount++; return true; },
    recallCompanion: async () => { dogSeated = false; dogPos = [here[0] + 0.5, 64, here[2] + 0.5]; recalledCount++; return true; },
  });
  assert.equal(parkedCount, 1);
  assert.equal(recalledCount, 1);
  assert.equal(dogSeated, false);
  assert.equal(result.lighter, 'minecraft:flint_and_steel');
});

test('portal search with allowClearable mines netherrack and leaves obstructing a ruined frame before lighting', async () => {
  const { findPortalFrame, lightNetherPortal } = await import('./expedition-nether.mjs');
  const cells = [
    ...portalCells('x', [-1, 2]),
    { x: -1, y: 2, z: 0, b: 'minecraft:netherrack' },
    { x: 0, y: 1, z: 0, b: 'minecraft:oak_leaves' },
  ];
  const player = { x: 0.5, y: 0, z: 4.5 };
  assert.equal(findPortalFrame(cells, player, 1), undefined);
  const frame = findPortalFrame(cells, player, 1, { allowClearable: true });
  assert.ok(frame);
  assert.deepEqual(frame.clear, [[-1, 2, 0], [0, 1, 0]]);
  const broken = [];
  const placed = [];
  let lit = false;
  const action = async (name, args) => {
    switch (name) {
      case 'go_to': return { arrived: true };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 0, z: 3.5 },
        crosshair: { pos: broken.length === 0 ? [-1, 2, 0] : [0, 1, 0], block: 'minecraft:netherrack' } };
      case 'get_inventory': return { mainHand: { id: 'minecraft:iron_pickaxe' }, slots: [{ id: 'minecraft:iron_pickaxe', slot: 0 }] };
      case 'look': return {};
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'place_block': placed.push(args.pos); return { blockAtPos: 'minecraft:obsidian' };
      case 'interact_block': lit = true; return {};
      case 'get_blocks': return { cells: lit ? [{ x: 0, y: 0, z: 0, b: 'minecraft:nether_portal' }] : [] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await lightNetherPortal(action, async () => {}, { frame, lighter: 'minecraft:flint_and_steel' });
  assert.deepEqual(broken, [[-1, 2, 0], [0, 1, 0]]);
  assert.deepEqual(placed, [[-1, 2, 0]]);
  assert.equal(lit, true);
});

for (const fault of ['fossil scent', 'spreading lava', 'DyCLQE second flow', 'unloaded bank', 'distant lava', 'SiUUwo lava behind the portal']) {
  test(`portal return checks the original bank after cooldown with ${fault}`, async () => {
    const { NETHER, OVERWORLD, netherRoundTrip } = await import('./expedition-nether.mjs');
    const { createScentFollower } = await import('./expedition-scent-follow.mjs');
    const secondFlow = fault === 'DyCLQE second flow';
    const opening = [12, 38, secondFlow ? -6 : -5];
    const cells = [...portalCells('z'), ...[0, 1].flatMap(z => [0, 1, 2].map(y =>
      ({ x: 0, y, z, b: 'minecraft:nether_portal' })))]
      .map(c => ({ ...c, x: c.x + opening[0], y: c.y + opening[1], z: c.z + opening[2] }));
    let gameTime = 0;
    let dimension = NETHER;
    const landing = [15, 38, opening[2]];
    const refuge = [15, 38, -8];
    let current = landing;
    let landed = false;
    let surveyed = false;
    const dog = { uuid: 'original', health: 12, pos: secondFlow ? [12.5, 39, -9.5] : [15.5, 38, -10.5], sitting: false, sleeping: false };
    const follow = createScentFollower({
      action: async () => ({ entities: [dog] }),
      readNotice: async () => ({ at: gameTime, target: 'minecraft:nether_fossil' }),
      followMoving: () => assert.fail('Fossil scent diverted the portal crossing'),
      report() {}, now: () => gameTime,
    });
    const action = async (name, args) => {
      switch (name) {
        case 'observe': {
          gameTime += 1000;
          const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 200, gameTime, dimension,
            position: { x: current[0] + 0.5, y: current[1], z: current[2] + 0.5 } };
          return fault === 'fossil scent' ? follow(player, dog.uuid) : player;
        }
        case 'get_entities': return { entities: [dog] };
        case 'set_reflexes': return {};
        case 'get_blocks':
          if (!landed) return { cells };
          surveyed = true;
          return { cells: [...cells,
            // SiUUwo: lava one tile beyond the opening is not on the way in.
            { x: fault.startsWith('SiUUwo') ? 11 : 14, y: 38,
              z: fault === 'spreading lava' || secondFlow || fault.startsWith('SiUUwo') ? -5 : -8, b: 'minecraft:lava' },
            ...(secondFlow ? [
              { x: 15, y: 38, z: -2, b: 'minecraft:lava' },
              ...[-6, -7, -8].flatMap(z => [
                { x: 15, y: 37, z, b: 'minecraft:netherrack' },
                { x: 15, y: 38, z, b: 'minecraft:cave_air' },
                { x: 15, y: 39, z, b: 'minecraft:cave_air' },
              ]),
            ] : [])], stats: { unloadedChunks: fault === 'unloaded bank' ? 1 : 0 } };
        case 'go_to':
          if (String(args.pos) === String(opening)) dimension = OVERWORLD;
          else {
            assert.deepEqual(args.pos, landed && secondFlow ? refuge : landing);
            current = args.pos;
            landed = true;
          }
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    const trip = netherRoundTrip(action, dog.uuid, undefined, undefined, NETHER);
    if (fault === 'spreading lava' || secondFlow || fault === 'unloaded bank') {
      await assert.rejects(trip, /return corridor/);
      assert.equal(dimension, NETHER);
      assert.deepEqual(current, secondFlow ? refuge : landing);
    } else {
      await trip;
      assert.equal(dimension, OVERWORLD);
    }
    assert.ok(surveyed);
  });
}

test('qQ30ZI: a walk paused to regroup with Mushroom resumes instead of failing', async () => {
  const { walk } = await import('./expedition-nether.mjs');
  const results = [
    { arrived: false, reason: 'interrupted: regrouped with Mushroom', position: [22, 76, 4] },
    { arrived: true },
  ];
  let calls = 0;
  await walk(async () => results[calls++], [16, 78, 0]);
  assert.equal(calls, 2);
  await assert.rejects(walk(async () => ({ arrived: false, reason: 'lava ahead, stopped' }), [16, 78, 0]));
});

test('R6Q9Bs: a healthy walk hit by a ghast fireball resumes; a hurt one still stops', async () => {
  const { walk } = await import('./expedition-nether.mjs');
  const hit = { arrived: false, reason: 'interrupted: took damage from unknown (fall, projectile or effect) (health 16.0)' };
  const results = [hit, { arrived: true }];
  let gos = 0;
  await walk(async name => name === 'observe' ? { health: 16 } : results[gos++], [0, 74, 0]);
  assert.equal(gos, 2);
  await assert.rejects(walk(async name => name === 'observe' ? { health: 6 } : hit, [0, 74, 0]));
});

test('2SSOV2: wait for the portal behind obsidian when a ghast can shoot the nearest bank', async () => {
  const { findPortalFrame } = await import('./expedition-nether.mjs');
  const player = { x: 2.5, y: 73, z: 22.5 };
  const cells = [
    ...portalCells('x'),
    ...[0, 1].flatMap(x => [0, 1, 2].map(y => ({ x, y, z: 0, b: 'minecraft:nether_portal' }))),
    ...[1, 2, 3].map(z => ({ x: 1, y: -1, z, b: 'minecraft:netherrack' })),
  ].map(c => ({ ...c, x: c.x + 2, y: c.y + 73, z: c.z + 22 }));
  const ghasts = [[-11.2, 74, 4.49]];
  assert.deepEqual(findPortalFrame(cells, player).landing, [2, 73, 19]);
  assert.deepEqual(findPortalFrame(cells, player, 0, { ghasts }).landing, [3, 73, 25]);
  const gap = cells.filter(c => c.x !== 3 || c.z !== 24);
  assert.deepEqual(findPortalFrame(gap, player, 0, { ghasts }).landing, [2, 73, 19]);
});

test('zmi6U0: look again when the first Nether view shows only one bank and wait beyond the lava flow', async () => {
  const { netherRoundTrip, NETHER } = await import('./expedition-nether.mjs');
  const player = { inWorld: true, onGround: true, health: 20, dimension: NETHER, position: { x: 0.5, y: 0, z: 0.5 } };
  const banks = [...portalCells('x'), ...[0, 1].flatMap(x => [0, 1, 2].map(y => ({ x, y, z: 0, b: 'minecraft:nether_portal' })))];
  const stop = new Error('checked the landing');
  for (const side of [-1, 1]) {
    let scans = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return player;
        case 'set_reflexes': return {};
        case 'get_entities': return { entities: [{ uuid: 'original', health: 12, distance: 1 }] };
        case 'get_blocks':
          scans++;
          return scans <= 2
            ? { cells: banks.filter(c => c.z * side >= 0), stats: { unloadedChunks: 0, emptySectionsSkipped: 3 } }
            : { cells: [...banks, { x: 4, y: 2, z: 3 * side, b: 'minecraft:lava' }] };
        case 'go_to':
          assert.deepEqual(args.pos, [0, 0, -3 * side]);
          throw stop;
        default: assert.fail(name);
      }
    };
    await assert.rejects(netherRoundTrip(action, 'original', undefined, undefined, NETHER), stop);
    assert.equal(scans, 3);
  }
});

test('yUu4vB: cross through the other half when lava has cut off the original entrance', async () => {
  const { netherRoundTrip, NETHER, OVERWORLD } = await import('./expedition-nether.mjs');
  for (const spreads of [false, true]) {
    const frame = [...portalCells('x'),
      ...[0, 1].flatMap(x => [0, 1, 2].map(y => ({ x, y, z: 0, b: 'minecraft:nether_portal' }))),
      ...[1, 2, 3].map(z => ({ x: 1, y: -1, z: -z, b: 'minecraft:cobblestone' }))];
    let time = 0;
    let dimension = NETHER;
    let current = [1, 0, 0];
    let checks = 0;
    const moves = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe':
          return { inWorld: true, onGround: true, health: 20, gameTime: time += 400, dimension,
            position: { x: current[0] + 0.5, y: 0, z: current[2] + 0.5 } };
        case 'set_reflexes': return {};
        case 'get_entities': return { entities: [{ uuid: 'original', health: 12, distance: 1 }] };
        case 'get_blocks':
          if (!moves.length) return { cells: frame };
          checks++;
          return { cells: [...frame, { x: 1, y: 0, z: -1, b: 'minecraft:lava' },
            ...(spreads && checks > 1 ? [{ x: 0, y: 0, z: -1, b: 'minecraft:lava' }] : [])] };
        case 'go_to':
          moves.push(current = args.pos);
          if (current[2] === 0) dimension = OVERWORLD;
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    const trip = netherRoundTrip(action, 'original', undefined, undefined, NETHER);
    if (spreads) {
      await assert.rejects(trip, /return corridor/);
      assert.equal(dimension, NETHER);
    } else {
      await trip;
      assert.deepEqual(moves, [[1, 0, -3], [0, 0, -3], [0, 0, 0]]);
      assert.equal(dimension, OVERWORLD);
    }
  }
});

test('a late-lava replay stages its flow only after the portal cooldown has cleared', async () => {
  const { afterPortalCooldown } = await import('./expedition-nether.mjs');
  // 7ytjB0 (#891): landed at tick 7567, so the cooldown ran to 7887. The flow was staged at 7577
  // and the server stopped waiting 240 ticks after 7597, before the player checked the bank.
  let gameTime = 7567;
  let stagedAt;
  const action = async name => {
    assert.equal(name, 'observe');
    return { inWorld: true, gameTime: gameTime += 160 };
  };
  await afterPortalCooldown(action, async () => { stagedAt = gameTime; })({}, 7887);
  assert.equal(stagedAt, 7887);
});

test('the portal cooldown wait holds the bank against a scent lead (DdYuTU)', async () => {
  const { afterPortalCooldown } = await import('./expedition-nether.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  // DdYuTU (#891): a nether fossil scent walked the player from [15,38,-6] to [12,39,-11] during the wait.
  const bank = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:the_nether',
    position: { x: 15.5, y: 38, z: -5.5 }, gameTime: 7887 };
  let followed = 0;
  const follow = createScentFollower({
    readNotice: async () => ({ at: Date.now(), target: 'structure.mushroom_yorkie.nether_fossil' }),
    action: async () => ({ entities: [{ uuid: 'original', health: 12, sitting: false, sleeping: false,
      pos: [13.72, 40, -11.82] }] }),
    followMoving: async () => { followed++; return { player: bank, fallback: false, reason: 'caught up' }; },
    report: () => {},
  });
  const action = async () => follow(bank, 'original');
  await afterPortalCooldown(action, async () => {})({}, 7887);
  assert.equal(followed, 0);
});

test('EWZxWi: a player waiting out the portal cooldown notices lava within five blocks', async () => {
  const { lavaWithin } = await import('./expedition-nether.mjs');
  const here = [8, 76, 14];
  const cells = [{ x: 12, y: 76, z: 16, b: 'minecraft:lava' }, { x: 14, y: 76, z: 15, b: 'minecraft:lava' },
    { x: 8, y: 75, z: 14, b: 'minecraft:cobblestone' }, { x: 8, y: 70, z: 14, b: 'minecraft:lava' }];
  assert.deepEqual(lavaWithin(cells, here), [[12, 76, 16]]);
  assert.deepEqual(lavaWithin(cells, [8, 76, 24]), []);
});

test('5fw9wa: a player waiting at the portal steps out of ghast fire, not only away from lava', async () => {
  const { retreatFromNearbyLava } = await import('./expedition-nether.mjs');
  const player = { position: { x: -9.5, y: 72, z: 7.5 }, onGround: true, health: 5.3 };
  const cells = [];
  for (let x = -16; x <= -4; x++) for (let z = 1; z <= 13; z++) for (const y of [71, 72, 73, 74]) cells.push({ x, y, z, b: y === 71 ? 'minecraft:netherrack' : 'minecraft:air' });
  const run = async fire => {
    const calls = [];
    const all = fire ? [...cells.filter(c => !(c.x === -9 && c.z === 7 && c.y === 72)), { x: -9, y: 72, z: 7, b: 'minecraft:fire' }] : cells;
    const action = async (name, args) => {
      calls.push(name);
      if (name === 'get_blocks') return { cells: all, stats: {} };
      if (name === 'observe') return { inWorld: true, ...player };
      return { arrived: true };
    };
    await retreatFromNearbyLava(action, player).catch(() => {});
    return calls;
  };
  assert.ok(!(await run(false)).includes('go_to'));
  assert.ok((await run(true)).includes('go_to'));
});

test('MPXw2j: the lava retreat steps away on a native survey that omits air cells', async () => {
  const { retreatFromNearbyLava, surveyAir } = await import('./expedition-nether.mjs');
  // Real trial geometry: cobblestone pad at y74 (x -3..4, z -3..5), netherrack walls, lava flooding in from the west.
  const lava = [[-1, 3], [-2, 3], [-3, 3], [-1, 2], [-2, 2], [-3, 2], [-2, 4], [-3, 4], [-1, 1], [0, 1], [0, 2]];
  const cells = [];
  for (let x = -6; x <= 6; x++) for (let z = -3; z <= 9; z++) {
    cells.push({ x, y: 74, z, b: x >= -3 && x <= 4 && z >= -3 && z <= 5 ? 'minecraft:cobblestone' : 'minecraft:netherrack' });
    if (x < -3 || x > 4 || z > 5) cells.push({ x, y: 75, z, b: 'minecraft:netherrack' });
  }
  for (const [x, z] of lava) cells.push({ x, y: 75, z, b: 'minecraft:lava' });
  const survey = { origin: [-6, 71, -3], size: [13, 9, 13], cells, stats: {} };
  assert.ok(surveyAir(survey).has('1,75,3'));
  assert.ok(!surveyAir(survey).has('-1,75,3'));
  const player = { position: { x: 0.5, y: 75, z: 3.5 }, onGround: true, health: 20 };
  const calls = [];
  const action = async (name, args) => {
    calls.push([name, args]);
    if (name === 'get_blocks') return survey;
    if (name === 'observe') return { inWorld: true, ...player };
    return { arrived: true };
  };
  await retreatFromNearbyLava(action, player).catch(() => {});
  assert.ok(calls.some(([name]) => name === 'go_to'), 'walked away from the lava');
});
