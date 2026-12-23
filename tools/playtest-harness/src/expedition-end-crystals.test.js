const assert = require('node:assert/strict');
const test = require('node:test');

test('a cage approach uses a dry column outside the spike and a clear adjacent descent', async () => {
  const { cageApproach } = await import('./expedition-end-cage.mjs');
  const crystal = { pos: [0.5, 85, 0.5] };
  const player = { position: { x: 8.5, y: 64, z: 0.5 } };
  const cells = [-1, 0, 1].map(offset => ({ x: 2, y: 85 + offset, z: 0, b: 'minecraft:iron_bars' }));
  for (let x = 4; x <= 7; x++) cells.push({ x, y: 63, z: 0, b: 'minecraft:end_stone' });
  cells.push({ x: 4, y: 71, z: 0, b: 'minecraft:obsidian' });
  cells.push({ x: 7, y: 69, z: 0, b: 'minecraft:obsidian' });
  const plan = cageApproach(cells, crystal, player);
  assert.deepEqual(plan.base, [5, 64, 0]);
  assert.equal(plan.top, 84);
  assert.deepEqual([plan.dx, plan.dz], [1, 0]);
  assert.equal(plan.bars.length, 9);
  assert.deepEqual(plan.bars.filter(([, , z]) => z === 0), [[2, 84, 0], [2, 85, 0], [2, 86, 0]]);
});

test('ZFlySz: start the climb beside a flooded line and keep a dry descent', async () => {
  const { cageApproach } = await import('./expedition-end-cage.mjs');
  const crystal = { pos: [33.5, 83, -24.5] };
  const player = { position: { x: 34.41, y: 58, z: -39.5 } };
  const cells = [32, 33, 34].map(x => ({ x, y: 83, z: -23, b: 'minecraft:iron_bars' }));
  for (const x of [33, 34]) {
    for (const z of [-21, -20]) cells.push({ x, y: 58, z, b: 'minecraft:end_stone' });
  }
  cells.push({ x: 33, y: 59, z: -21, b: 'minecraft:water' });
  const plan = cageApproach(cells, crystal, player);
  assert.deepEqual(plan?.base, [34, 59, -21]);
  assert.deepEqual([plan.dx, plan.dz], [0, 1]);
  cells.push({ x: 34, y: 70, z: -20, b: 'minecraft:cobblestone' });
  assert.equal(cageApproach(cells, crystal, player), undefined);
});

test('an already open firing window needs no climb kit', async () => {
  const { openCrystalCage } = await import('./expedition-end-cage.mjs');
  const player = { position: { x: 30.5, y: 60, z: 0.5 } };
  const crystal = { pos: [0.5, 80, 0.5] };
  const terrain = Array.from({ length: 32 }, (_, i) => ({
    x: i + 4, y: 59, z: 0, b: 'minecraft:end_stone',
  }));
  const remainingBar = { x: 2, y: 80, z: 1, b: 'minecraft:iron_bars' };
  const action = async (name, args) => {
    assert.equal(name, 'get_blocks', 'the existing opening should be used before checking climb supplies');
    assert.equal(args.format, 'json');
    return { cells: [...terrain, remainingBar], stats: { unloadedChunks: 0 } };
  };
  const firing = await openCrystalCage(action, player, crystal, () => false);
  assert.deepEqual(firing.line, [30, 60, 0]);
  assert.ok(firing.heights.length > 0);
});

test('an interrupted cage attempt gives the other visible cage a turn', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const player = { inWorld: true, dimension: 'minecraft:the_end', position: { x: 0.5, y: 60, z: 0.5 },
    onGround: true, health: 20, food: 20, gameTime: 0 };
  const dog = { uuid: 'original', health: 12, pos: [0.5, 60, 26.5] };
  const crystals = [{ uuid: 'near', pos: [24.5, 83, 0.5] }, { uuid: 'far', pos: [-40.5, 80, 0.5] }];
  const surveys = [];
  const finished = new Error('Observed both alternatives and the retry');
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        player.gameTime += 401;
        return player;
      case 'set_reflexes': return {};
      case 'get_entities': return { entities: ({
        'minecraft:end_crystal': crystals,
        'mushroom_yorkie:mushroom_yorkie': [dog],
      })[args.type] ?? [] };
      case 'get_blocks': {
        const [x, y, z] = args.center;
        if (args.size[0] === 5) return { cells: [{ x: x + 2, y, z, b: 'minecraft:iron_bars' }] };
        assert.equal(args.size[0], 15);
        surveys.push(x);
        if (surveys.length === 3) throw finished;
        return { cells: [] };
      }
      default: assert.fail(`Unexpected cage action ${name}`);
    }
  };
  await assert.rejects(clearGeneratedCrystals(action, dog.uuid, () => {}, { cageOnly: true }), error => error === finished);
  assert.deepEqual(surveys, [24, -41, 24]);
});

test('a full draw crosses the target height between flight ticks', async () => {
  const { bowAim } = await import('./expedition-ballistics.mjs');
  const player = { position: { x: 0.5, y: 60, z: 0.5 } };
  const target = [42.5, 87, 0.5];
  const aim = bowAim(player, target);
  const radians = -aim.pitch * Math.PI / 180;
  const horizontal = 3 * Math.cos(radians);
  const vertical = 3 * Math.sin(radians);
  const travel = (target[0] - player.position.x) / horizontal;
  const ticks = Math.log(1 - 0.01 * travel) / Math.log(0.99);
  const y = player.position.y + 1.52 + vertical * travel - 0.05 * (ticks - travel) / 0.01;
  assert.ok(Math.abs(y - target[1]) < 0.01, `arrow crossed at y=${y}`);
});

test('the archer can reject an arc that crosses a nearer spike', async () => {
  const { clearBowArc } = await import('./expedition-ballistics.mjs');
  const player = { position: { x: 19.5, y: 58, z: 39.5 } };
  const crystal = [-12.5, 84, 39.5];
  const pillar = ([x, y, z]) => x >= 10 && x <= 15 && y < 77 && z >= 37 && z <= 41;
  assert.equal(clearBowArc(player, crystal, pillar), false);
  assert.equal(clearBowArc({ position: { ...player.position, z: 48.5 } }, crystal, pillar), true);
});

test('an overhead shot can reach the exposed crystal above a tall obsidian spike', async () => {
  const { bowAim, clearBowArc } = await import('./expedition-ballistics.mjs');
  const player = { position: { x: 52.5, y: 59, z: 26.5 } };
  const target = [33.5, 96, 24.5];
  const spike = ([x, y, z]) => Math.hypot(x - 33, z - 24) <= 3 && y <= 94;
  const high = bowAim(player, target, 'high');
  assert.equal(clearBowArc(player, target, spike), false);
  assert.ok(high.pitch < bowAim(player, target).pitch);
  assert.equal(clearBowArc(player, target, spike, high), true);
});

test('the End archer leaves crystals within blast range of the original dog intact', async () => {
  const { shootEndCrystal } = await import('./expedition-end-crystals.mjs');
  const player = { dimension: 'minecraft:the_end', position: { x: 0, y: 65, z: 0 }, onGround: true, health: 20 };
  const dog = { uuid: 'original', health: 12, pos: [20, 70, 0] };
  const crystal = { uuid: 'crystal-by-dog', distance: 23, pos: [22, 72, 0] };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_entities' && args.type === 'mushroom_yorkie:mushroom_yorkie') return { entities: [dog] };
    if (name === 'get_entities' && args.type === 'minecraft:end_crystal') return { entities: [crystal] };
    assert.fail(`Unexpected action: ${name}`);
  };
  assert.equal(await shootEndCrystal(action, dog.uuid), null);
});

test('the final crystal shot proceeds beside a measured cloud outside its damage margin', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  // 7Ooh2u: the route accepted this stance but every pre-shot recheck vetoed it.
  const player = { inWorld: true, dimension: 'minecraft:the_end', position: { x: -24.73, y: 58, z: 1.51 },
    health: 20, food: 20, onGround: true, gameTime: 11_180 };
  const cloud = { pos: [-30.5, 58, 1.73], radius: 3.05, distance: 5.92 };
  const dog = { uuid: 'original', health: 12, pos: [49.45, 54, 1.85] };
  const crystal = { id: 68, uuid: 'last-crystal', pos: [-12.5, 98, -39.5] };
  const bow = { id: 'minecraft:bow', count: 1, slot: 0 };
  let shots = 0;
  let aimChecks = 0;
  let checkedDuringFlight = false;
  const reports = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'set_reflexes': return {};
      case 'get_entities':
        if (args.type === 'minecraft:area_effect_cloud') {
          if (shots && args.radius === 14) checkedDuringFlight = true;
          return { entities: [cloud] };
        }
        return { entities: ({
          'minecraft:end_crystal': checkedDuringFlight ? [] : [crystal],
          'mushroom_yorkie:mushroom_yorkie': [dog],
        })[args.type] ?? [] };
      case 'get_blocks': return { cells: [] };
      case 'can_reach':
        assert.ok(++aimChecks <= 2, 'A clear aim should release once without repeating its forecast');
        return { ok: true, aim: { yaw: -164, pitch: -75 }, flightTicks: 77 };
      case 'get_inventory': return { slots: [bow], selectedSlot: 0, mainHand: bow };
      case 'select_slot': return { mainHand: bow };
      case 'look': return {};
      case 'use_item':
        shots++;
        return { completed: true, health: 20 };
      default: assert.fail(name);
    }
  };
  await clearGeneratedCrystals(action, dog.uuid, result => reports.push(result), { tallestOnly: true });
  assert.equal(shots, 1);
  assert.equal(checkedDuringFlight, true);
  assert.equal(reports[0].destroyed, true);
});

test('the crystal run takes a dry route away from an incoming dragon fireball before shooting', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const escape = new Error('Observed a retreat along dry ground');
  const dog = { uuid: 'original', health: 12, pos: [0, 60, 8] };
  const crystal = { uuid: 'distant-crystal', pos: [24, 80, 0] };
  const fireball = { distance: 29.91, pos: [30.41, 60, 0.5] };
  const changes = [];
  let autoDefend = true;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, health: 20, dimension: 'minecraft:the_end', onGround: true,
      position: { x: 0.5, y: 60, z: 0.5 } };
    if (name === 'get_entities') {
      if (args.type === 'minecraft:dragon_fireball') {
        return { entities: args.radius >= fireball.distance ? [fireball] : [] };
      }
      const entities = {
        'mushroom_yorkie:mushroom_yorkie': [dog],
        'minecraft:end_crystal': [crystal],
      };
      return { entities: entities[args.type] ?? [] };
    }
    if (name === 'get_blocks') {
      return { cells: Array.from({ length: 9 }, (_, x) => ({ x: -x, y: 59, z: 0, b: 'minecraft:end_stone' })) };
    }
    if (name === 'set_reflexes') {
      if (args && 'autoDefend' in args) autoDefend = args.autoDefend;
      if (args && 'interruptOnDamage' in args) changes.push(args.interruptOnDamage);
      return { interruptOnDamage: changes.at(-1) ?? true };
    }
    assert.fail(`Unexpected action before retreat: ${name}`);
  };
  action.evade = async (name, args) => {
    if (name !== 'go_to') return action(name, args);
    assert.ok(args.pos[0] < 0);
    assert.equal(autoDefend, false, 'Nearby passive Endermen must not trigger bridge melee');
    assert.deepEqual(changes, [false]);
    throw escape;
  };
  await assert.rejects(clearGeneratedCrystals(action, dog.uuid, () => assert.fail('No crystal should be fired at')),
    error => error === escape);
  assert.deepEqual(changes, [false, true]);
});

test('a fighter moves away from Mushroom’s shelter on observed dry footing', async () => {
  const { moveAwayFromEndCamp } = await import('./expedition-end-crystals.mjs');
  const camp = [0, 60, 0];
  const player = { onGround: true, position: { x: 4.5, y: 60, z: 0.5 } };
  const action = async (name, args) => {
    if (name === 'get_blocks') return {
      cells: Array.from({ length: 18 }, (_, x) => ({ x, y: 59, z: 0, b: 'minecraft:end_stone' })),
    };
    if (name === 'go_to') {
      assert.ok(args.pos[0] > player.position.x && args.pos[1] === 60 && args.pos[2] === 0);
      return { arrived: true, position: [args.pos[0] + 0.5, 60, 0.5] };
    }
    assert.fail(name);
  };
  assert.equal(await moveAwayFromEndCamp(action, player, camp), true);
  const far = { ...player, position: { x: 14.5, y: 60, z: 0.5 } };
  assert.equal(await moveAwayFromEndCamp(() => assert.fail('Already clear of camp'), far, camp), false);
});

test('an End camp detour keeps the fighter out of the cloud just escaped', async () => {
  const { moveAwayFromEndCamp, withinDragonBreath } = await import('./expedition-end-crystals.mjs');
  const player = { onGround: true, position: { x: 11.67195, y: 61, z: 1.53108 } };
  const camp = [20, 61, 3];
  const cloud = { pos: [6.54, 61, 1.51], radius: 3.2266665 };
  const cells = [];
  for (let x = 0; x <= 22; x++) {
    for (let z = -10; z <= 12; z++) cells.push({ x, y: 60, z, b: 'minecraft:end_stone' });
  }
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      assert.equal(withinDragonBreath(cloud, [x + 0.5, y, z + 0.5]), false);
      return { arrived: true, position: [x + 0.5, y, z + 0.5] };
    }
    assert.fail(name);
  };
  assert.equal(await moveAwayFromEndCamp(action, player, camp, [cloud]), true);
});

test('TmaeGS: the fighter wades away from camp when the dry bank has no safe step', async () => {
  const { moveAwayFromEndCamp } = await import('./expedition-end-crystals.mjs');
  const camp = [20, 60, 3];
  const player = { inWorld: true, onGround: true, inWater: false, health: 20,
    position: { x: 16.48, y: 60, z: -3.52 } };
  const breath = { pos: [9.41, 61, -2.68], radius: 5 };
  const fountain = { pos: [0.5, 59, 0.5], radius: 13, halfHeight: Infinity };
  const cells = [15, 16, 17].flatMap(x => [-5, -4, -3].map(z =>
    ({ x, y: 59, z, b: 'minecraft:end_stone' })));
  for (const [x, z] of [[15, -4], [15, -5], [16, -5], [17, -5]]) {
    cells.push({ x, y: 60, z, b: 'minecraft:water' });
  }
  let strokes = 0;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'observe') return player;
    if (name === 'move') {
      assert.ok(args.forward && args.yaw < -170 && args.ticks === 10);
      strokes++;
      return { completed: true, player: { position: [16.5, 60, -4.5] } };
    }
    assert.fail(name);
  };
  assert.equal(await moveAwayFromEndCamp(action, player, camp, [breath, fountain]), true);
  const northBreath = { pos: [16.5, 60, -8.5], radius: 3 };
  assert.equal(await moveAwayFromEndCamp(action, player, camp, [breath, fountain, northBreath]), false);
  cells.find(({ x, y, z }) => x === 16 && y === 59 && z === -5).b = 'minecraft:water';
  assert.equal(await moveAwayFromEndCamp(action, player, camp, [breath, fountain]), false);
  assert.equal(strokes, 1);
});

test('a fighter landing in water beside camp swims away before fighting', async () => {
  const { moveAwayFromEndCamp } = await import('./expedition-end-crystals.mjs');
  const camp = [20, 62, 3];
  const player = { inWater: true, onGround: false, position: { x: 26.05, y: 60, z: 6.15 } };
  const cells = [25, 26, 27].flatMap(x => [
    { x, y: 59, z: 6, b: 'minecraft:end_stone' },
    { x, y: 60, z: 6, b: 'minecraft:water' },
  ]);
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'move') {
      assert.ok(args.yaw < -45 && args.yaw > -135, 'The safe swim goes east, away from camp');
      assert.ok(args.forward);
      assert.equal(args.jump, false);
      return { completed: true };
    }
    assert.fail(name);
  };
  assert.equal(await moveAwayFromEndCamp(action, player, camp), true);
});

test('4izIGO: when healing stalls, move to a new angle before taking another shot', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const dog = { uuid: 'original', health: 12, pos: [0.5, 59, 0.5] };
  const crystal = { uuid: 'exposed', pos: [-20, 84, 32] };
  const floor = Array.from({ length: 23 * 23 }, (_, i) =>
    ({ x: -57 + i % 23, y: 57, z: 16 + Math.floor(i / 23), b: 'minecraft:end_stone' }));
  const route = new Error('Moving on safe ground while recovering');
  const samples = [[5600, 8.67], [5680, 9.67], [5750, 9.67], [5790, 9.67]];
  let gameTime;
  const action = async (name, args) => {
    if (name === 'observe') {
      assert.ok(samples.length, 'waited in the open after health stopped rising');
      const [tick, health] = samples.shift();
      gameTime = tick;
      return { inWorld: true, onGround: true, dimension: 'minecraft:the_end', health, food: 20,
        saturation: 9.536743e-7, position: { x: -45.3, y: 58, z: 27.5 }, gameTime };
    }
    if (name === 'set_reflexes' || name === 'look') return {};
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:cooked_beef', count: 14 }] };
    if (name === 'get_entities') return { entities: {
      'mushroom_yorkie:mushroom_yorkie': [dog], 'minecraft:end_crystal': [crystal],
    }[args.type] ?? [] };
    if (name === 'get_blocks') return { cells: args.size[0] === 5 ? [] : floor };
    if (name === 'go_to') {
      assert.equal(gameTime, 5790, 'finish healing while health is rising');
      assert.ok(floor.some(t => t.x === args.pos[0] && t.z === args.pos[2] && t.y + 1 === args.pos[1]));
      throw route;
    }
    assert.fail(name);
  };
  await assert.rejects(clearGeneratedCrystals(action, dog.uuid, () => {}), error => error === route);
});

test('a crystal detour does not walk back through the cleared camp radius', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:the_end', health: 20, food: 20,
    position: { x: 22.5, y: 60, z: 0.5 }, gameTime: 1 };
  const dog = { uuid: 'original', health: 12, pos: [0.5, 60, 0.5] };
  const crystal = { uuid: 'caged', pos: [16, 80, -18] };
  const routeObserved = new Error('Observed the new firing approach');
  const terrain = [];
  for (let x = 11; x <= 33; x++) {
    for (let z = -5; z <= 5; z++) terrain.push({ x, y: 59, z, b: 'minecraft:end_stone' });
  }
  const action = async (name, args) => {
    if (name === 'set_reflexes') return {};
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: {
      'mushroom_yorkie:mushroom_yorkie': [dog], 'minecraft:end_crystal': [crystal],
    }[args.type] ?? [] };
    if (name === 'get_blocks') return { cells: args.size[0] === 5 ? [{ b: 'minecraft:iron_bars' }] : terrain };
    if (name === 'go_to') {
      assert.ok(Math.hypot(args.pos[0], args.pos[2]) >= 13.25, 'the new shot route led back into camp');
      throw routeObserved;
    }
    assert.fail(name);
  };
  await assert.rejects(clearGeneratedCrystals(action, dog.uuid, () => {}, { campShelter: [0, 60, 0] }),
    error => error === routeObserved);
});

test('a fighter in dragon breath swims toward observed support when the dry route is flooded', async () => {
  const { retreatFromDragonThreat } = await import('./expedition-end-crystals.mjs');
  const player = { inWorld: true, inWater: true, onGround: false,
    position: { x: 10.69, y: 59.8, z: 4.12 } };
  const blocks = [];
  for (let x = 8; x <= 12; x++) {
    blocks.push({ x, y: 58, z: 4, b: 'minecraft:end_stone' },
      { x, y: 59, z: 4, b: 'minecraft:water' });
  }
  const actions = [];
  const action = async (name, args) => {
    if (name === 'set_reflexes') return { interruptOnDamage: args?.interruptOnDamage ?? true };
    if (name === 'get_blocks') return { cells: blocks };
    if (name === 'move') {
      actions.push(args);
      return { completed: true };
    }
    assert.fail(name);
  };
  assert.equal(await retreatFromDragonThreat(action, player, [{ pos: [13.56, 59, 4.7] }]), true);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].forward, true);
  assert.equal(actions[0].jump, false);
  assert.ok(actions[0].yaw > 45 && actions[0].yaw < 135, 'Expected a swim west away from the breath');
});

test('REFuyS: follow a waterfall to the island floor instead of climbing a broken pillar', async () => {
  const { swimOutOfEndRunoff } = await import('./expedition-end-water.mjs');
  const player = { inWater: true, onGround: false, position: { x: -42.51, y: 63.81, z: -7.16 } };
  const stream = Array.from({ length: 7 }, (_, n) => ({ x: -43, y: 60 + n, z: -7, b: 'minecraft:water' }));
  const floor = { x: -43, y: 59, z: -7, b: 'minecraft:end_stone' };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: args.size[0] === 1 ? [floor, ...stream] : stream };
    if (name === 'set_reflexes') return {};
    if (name === 'move') {
      moves.push(args);
      return { completed: true };
    }
    assert.fail(name);
  };
  assert.ok(await swimOutOfEndRunoff(action, player, []));
  assert.ok(moves[0].forward && moves[0].sneak && !moves[0].jump, 'Sink into the stream over solid ground');
  assert.ok(Math.abs(moves[0].yaw) < 2);
  assert.ok(await swimOutOfEndRunoff(action, player, [{ pos: [-42.5, 60, -6.5], radius: 2 }]));
  assert.ok(moves[1].jump && !moves[1].sneak, 'Stay above dragon breath at the bottom');
  stream.shift();
  assert.ok(await swimOutOfEndRunoff(action, player, []));
  assert.ok(moves[2].jump && !moves[2].sneak, 'A gap below the stream is not a safe descent');
});

test('1JmR6p: swim back into a waterfall at the island edge and keep climbing until a bank is visible', async () => {
  const { swimOutOfEndRunoff } = await import('./expedition-end-water.mjs');
  const player = { inWorld: true, onGround: false, inWater: true, position: { x: 78.21, y: 56.32, z: -67.77 } };
  const cells = Array.from({ length: 7 }, (_, n) => ({ x: 77, y: 53 + n, z: -68, b: 'minecraft:water' }));
  const moves = [];
  let interruptOnDamage = true;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'set_reflexes') {
      if (args) interruptOnDamage = args.interruptOnDamage;
      return { interruptOnDamage };
    }
    if (name === 'move') {
      assert.equal(interruptOnDamage, false);
      moves.push(args);
      return { completed: true };
    }
    assert.fail(name);
  };
  const cloud = { pos: [75.3, 56, -67.5], radius: 1.3 };
  assert.equal(await swimOutOfEndRunoff(action, player, [cloud]), false);
  assert.equal(await swimOutOfEndRunoff(action, player, []), true);
  assert.ok(moves[0].forward && moves[0].jump && moves[0].yaw > 60 && moves[0].yaw < 90);
  player.position = { x: 77.5, y: 56.6, z: -67.5 };
  assert.equal(await swimOutOfEndRunoff(action, player, []), true);
  assert.ok(moves[1].jump && !moves[1].forward, 'Stay inside the narrow water column');
  assert.equal(interruptOnDamage, true);
  player.position.x = 79.9;
  assert.equal(await swimOutOfEndRunoff(action, player, []), false);
  assert.equal(moves.length, 2);
});

test('clearing crystals swims out of unsupported runoff before stopping to eat', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  // The player in 4EGbnb drifted south from this spot into the void.
  const player = { inWorld: true, dimension: 'minecraft:the_end', inWater: true, onGround: false,
    position: { x: 16.30, y: 41.61, z: 22.00 }, health: 14.6, food: 20, gameTime: 9000 };
  const cells = [
    { x: 14, y: 41, z: 22, b: 'minecraft:end_stone' },
    { x: 15, y: 41, z: 22, b: 'minecraft:end_stone' },
    { x: 16, y: 41, z: 22, b: 'minecraft:water' },
    { x: 16, y: 40, z: 22, b: 'minecraft:water' },
    { x: 16, y: 39, z: 22, b: 'minecraft:end_stone' },
    { x: 16, y: 40, z: 23, b: 'minecraft:water' },
  ];
  const bankReached = new Error('Started swimming toward the bank');
  const interrupts = [];
  let moved = false;
  const action = async (name, args) => {
    if (name === 'observe') return moved ? {
      ...player, inWater: false, position: { x: 16.30, y: 42.28, z: 22.84 },
    } : player;
    if (name === 'set_reflexes') {
      if (args && 'interruptOnDamage' in args) interrupts.push(args.interruptOnDamage);
      return { interruptOnDamage: interrupts.at(-1) ?? true };
    }
    if (name === 'get_entities') return { entities: {
      'mushroom_yorkie:mushroom_yorkie': [{ uuid: 'original', health: 12 }],
      'minecraft:end_crystal': [{ uuid: 'crystal', pos: [33, 105, 24] }],
      'minecraft:area_effect_cloud': [{ pos: [17.53, 42.31, 19.66], distance: 2.94, radius: 3.49 }],
    }[args.type] ?? [] };
    if (name === 'get_blocks') return { cells };
    assert.fail(`Expected an emergency swim before ${name}`);
  };
  action.evade = async (name, args) => {
    if (name === 'move') {
      assert.equal(args.forward, true);
      assert.ok(args.yaw > 45 && args.yaw < 135, 'Swim west to the dry bank instead of south with the current');
      assert.deepEqual(interrupts, [false]);
      if (!moved) {
        assert.equal(args.jump, true);
        moved = true;
        return { completed: true };
      }
      assert.equal(args.jump, undefined, 'Keep steering after clearing the lip without starting another jump');
      throw bankReached;
    }
    return action(name, args);
  };
  await assert.rejects(clearGeneratedCrystals(action, 'original', () => {}), error => error === bankReached);
  assert.deepEqual(interrupts, [false, true]);
});

test('a fighter stranded on the dry lip of a pool can escape dragon breath through water', async () => {
  const { retreatFromDragonThreat } = await import('./expedition-end-crystals.mjs');
  const player = { inWorld: true, inWater: false, onGround: true, dimension: 'minecraft:the_end',
    position: { x: 10.39, y: 62, z: -0.18 } };
  const clouds = [{ pos: [9.72, 63.18, 1.06], radius: 3 }];
  const cells = [];
  for (let x = 9; x <= 11; x++) {
    for (let z = -2; z <= 0; z++) {
      cells.push({ x, y: 60, z, b: 'minecraft:end_stone' },
        { x, y: 61, z, b: z === 0 && x <= 10 ? 'minecraft:end_stone' : 'minecraft:water' });
    }
  }
  const movement = [];
  const action = async (name, args) => {
    if (name === 'set_reflexes') return { interruptOnDamage: args?.interruptOnDamage ?? true };
    if (name === 'observe') return player;
    if (name === 'get_blocks') return { cells };
    if (name === 'move') {
      movement.push(args);
      return { completed: true };
    }
    assert.fail(name);
  };
  assert.equal(await retreatFromDragonThreat(action, player, clouds), true);
  assert.equal(movement.length, 1);
  assert.ok(movement[0].forward && movement[0].jump);
});

test('a shallow-water retreat stays in the water while leaving dragon breath', async () => {
  const { retreatFromDragonThreat } = await import('./expedition-end-crystals.mjs');
  const player = { inWorld: true, inWater: true, onGround: true, health: 13.29,
    position: { x: 43.919, y: 62, z: 20.714 } };
  const cells = [];
  for (let x = 42; x <= 44; x++) {
    for (let z = 19; z <= 21; z++) {
      cells.push({ x, y: 61, z, b: 'minecraft:end_stone' }, { x, y: 62, z, b: 'minecraft:water' });
    }
  }
  const action = async (name, args) => {
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells };
    if (name === 'move') {
      assert.ok(args.forward && Math.abs(args.yaw) > 130, 'The move escapes the current cloud to the north');
      assert.equal(args.jump, false);
      return { completed: true };
    }
    assert.fail(name);
  };
  assert.equal(await retreatFromDragonThreat(action, player, [
    { pos: [43.85, 62.75, 21.02], radius: 3 },
    { pos: [39.99, 62.75, 26.05], radius: 4.3866653 },
  ]), true);
});

test('hop out when the current stalls a shallow-water retreat from dragon breath', async () => {
  const { retreatFromDragonThreat } = await import('./expedition-end-crystals.mjs');
  // h6lk5g stood in a shallow pool as the cloud grew. Walking north moved less than a tenth of a block.
  const player = { inWorld: true, inWater: true, onGround: true, health: 2.39,
    position: { x: 5.49, y: 61, z: -1.13 } };
  const clouds = [{ pos: [2.1, 61, 3.18], radius: 5.14 }, { pos: [-0.34, 61, -3.49], radius: 4.33 }];
  const cells = [];
  for (let x = 4; x <= 6; x++) {
    for (let z = -3; z <= -1; z++) {
      cells.push({ x, y: 60, z, b: 'minecraft:end_stone' }, { x, y: 61, z, b: 'minecraft:water' });
    }
  }
  const moves = [];
  const action = async (name, args) => {
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells };
    if (name === 'move') {
      assert.ok(args.forward && Math.abs(args.yaw) > 160);
      moves.push(args.jump);
      return { completed: true, player: { position: args.jump ? [5.5, 61.6, -2.15] : [5.5, 61, -1.05] } };
    }
    assert.fail(name);
  };
  assert.equal(await retreatFromDragonThreat(action, player, clouds), true);
  assert.deepEqual(moves, [false, true]);
});

test('hop away from End camp when wading moves within the same water block', async () => {
  const { moveAwayFromEndCamp } = await import('./expedition-end-crystals.mjs');
  // Yw5BXb at 10:18:22 UTC waded west by 0.34 blocks but stayed in [47, 63, 5].
  const player = { inWorld: true, inWater: true, onGround: true,
    position: { x: 47.585553, y: 63, z: 5.539682 } };
  const cells = [[47, 5], [46, 5], [48, 5], [47, 4], [47, 6]].flatMap(([x, z]) => [
    { x, y: 62, z, b: 'minecraft:end_stone' },
    { x, y: 63, z, b: 'minecraft:water' },
  ]);
  const moves = [];
  let wadeLanding = [47.245465, 63, 5.520960];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'move') {
      assert.ok(args.forward && args.yaw > 90 && args.yaw < 95);
      moves.push(args.jump);
      return { completed: true, player: { position: args.jump ? [46.8, 63.6, 5.51] : wadeLanding } };
    }
    assert.fail(name);
  };
  assert.equal(await moveAwayFromEndCamp(action, player, [60, 61, 8]), true);
  assert.deepEqual(moves, [false, true]);
  moves.length = 0;
  wadeLanding = [46.95, 63, 5.52];
  assert.equal(await moveAwayFromEndCamp(action, player, [60, 61, 8]), true);
  assert.deepEqual(moves, [false]);
});

test('a dragon breath retreat considers the larger cloud beyond the first one', async () => {
  const { dragonBreathThreat, retreatFromDragonThreat } = await import('./expedition-end-crystals.mjs');
  const player = { inWorld: true, onGround: true, position: { x: 62.35, y: 59, z: 22.21 } };
  const nearby = { pos: [64.98, 58, 23.5], radius: 3.33, distance: 2.91 };
  const larger = { pos: [54.52, 61, 23.54], radius: 6.19, distance: 8.1 };
  const cells = [];
  for (let x = 51; x <= 73; x++) {
    for (let z = 11; z <= 33; z++) cells.push({ x, y: 58, z, b: 'minecraft:end_stone' });
  }
  let waypoint;
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [nearby, larger] };
    if (name === 'set_reflexes') return {};
    if (name === 'observe') return player;
    if (name === 'get_blocks') return { cells };
    if (name === 'go_to') {
      waypoint = args.pos;
      return { arrived: false };
    }
    assert.fail(name);
  };
  const danger = await dragonBreathThreat(action, undefined, player.position);
  assert.deepEqual(danger, [nearby, larger]);
  await retreatFromDragonThreat(action, player, danger);
  assert.ok(waypoint && waypoint[2] < 22, 'the escape must step sideways out of both clouds');
  assert.ok(Math.hypot(waypoint[0] + 0.5 - larger.pos[0], waypoint[2] + 0.5 - larger.pos[2]) > larger.radius + 1.25,
    'the escape must keep clear of the larger cloud');
});

test('a fighter between two breath clouds takes the dry exit around an obsidian tower', async () => {
  const { retreatFromDragonThreat, withinDragonBreath } = await import('./expedition-end-crystals.mjs');
  const { hazardClearance } = await import('./expedition-navigation.mjs');
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:the_end',
    position: { x: 37.5, y: 62, z: -0.5 } };
  const clouds = [{ pos: [35.06, 62, 4.62], radius: 5.48 }, { pos: [32.55, 62, -4.89], radius: 6.73 }];
  const cells = [];
  for (let x = 26; x <= 48; x++) {
    for (let z = -12; z <= 10; z++) {
      cells.push({ x, y: 61, z, b: 'minecraft:end_stone' });
      if (x >= 38 && x <= 43 && z >= -1 && z <= 2) {
        for (let y = 62; y <= 66; y++) cells.push({ x, y, z, b: 'minecraft:obsidian' });
      }
    }
  }
  const clearance = position => Math.min(...clouds.map(cloud => hazardClearance(cloud, Object.values(position))));
  const initialClearance = clearance(player.position);
  const waypoints = [];
  const action = async (name, args) => {
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells };
    if (name === 'observe') return player;
    if (name === 'go_to') {
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      waypoints.push(player.position);
      return { arrived: true, position: Object.values(player.position) };
    }
    assert.fail(name);
  };
  for (let step = 0; step < 8 && clouds.some(cloud => withinDragonBreath(cloud, Object.values(player.position))); step++) {
    assert.equal(await retreatFromDragonThreat(action, player, clouds), true);
  }
  assert.ok(clearance(waypoints[0]) < initialClearance, 'the tower forces the first step nearer one cloud');
  assert.ok(clearance(player.position) >= 0, 'the route leaves both clouds');
});

test('an Enderman hit interrupts crystal work until the player is protected by water', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const bucket = { id: 'minecraft:water_bucket', slot: 3, count: 1 };
  const apple = { id: 'minecraft:golden_apple', slot: 4, count: 1 };
  const dog = { uuid: 'original', health: 12, pos: [0, 60, 8] };
  const crystal = { uuid: 'distant-crystal', pos: [24, 80, 0] };
  const safe = new Error('Reached the recovery meal');
  const used = [];
  let mainHand;
  let observations = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return {};
      case 'get_entities':
        return { entities: ({
          'mushroom_yorkie:mushroom_yorkie': [dog], 'minecraft:end_crystal': [crystal],
        })[args.type] ?? [] };
      case 'observe':
        return {
          inWorld: true, dimension: 'minecraft:the_end', position: { x: 0.5, y: 60, z: 0.5 }, gameTime: 100,
          health: observations++ === 0 ? 20 : 13,
          onGround: observations > 1, inWater: used.includes(bucket.id),
          threats: [{ id: 816, type: 'minecraft:enderman', distance: 2 }],
        };
      case 'get_inventory': return { slots: [bucket, apple] };
      case 'select_slot':
        mainHand = [bucket, apple].find(item => item.slot === args.slot);
        return { mainHand };
      case 'look': return {};
      case 'use_item':
        used.push(mainHand.id);
        if (mainHand === apple) {
          assert.deepEqual(used, [bucket.id, apple.id]);
          throw safe;
        }
        return { success: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await assert.rejects(clearGeneratedCrystals(action, dog.uuid, () => assert.fail('No crystal work while being hit')),
    error => error === safe);
});

for (const id of ['minecraft:cooked_beef', 'minecraft:baked_potato', 'minecraft:cooked_salmon']) {
  test(`the End archer eats ${id} when too hungry to recover for a cage climb`, async () => {
    const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
    const dog = { uuid: 'original', health: 12, pos: [0, 60, 8] };
    const meal = { id, slot: 4, count: 1 };
    const recovered = new Error('Took the ordinary meal before scouting again');
    const action = async (name, args) => {
      switch (name) {
        case 'set_reflexes': return {};
        case 'get_entities':
          return { entities: ({
            'mushroom_yorkie:mushroom_yorkie': [dog], 'minecraft:end_crystal': [{ uuid: 'tower', pos: [24, 80, 0] }],
          })[args.type] ?? [] };
        case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:the_end',
          position: { x: 0.5, y: 60, z: 0.5 }, health: 14, food: 15, gameTime: 100 };
        case 'get_inventory': return { slots: [meal] };
        case 'look': return {};
        case 'select_slot': assert.equal(args.slot, meal.slot); return { mainHand: meal };
        case 'use_item': throw recovered;
        default: assert.fail(`Unexpected action: ${name}`);
      }
    };
    await assert.rejects(clearGeneratedCrystals(action, dog.uuid, () => assert.fail('No crystal work before eating')),
      error => error === recovered);
  });
}

test('a vanished crystal needs two observations of its nearby loaded spike', async () => {
  const { observeMissingCrystal, readCrystalProgress } = await import('./expedition-end-crystals.mjs');
  const crystal = { uuid: 'incidental', pos: [8.5, 95, 0.5] };
  const anchored = [8, 94, 0];
  const sample = { position: { x: 0.5, y: 60, z: 0.5 }, gameTime: 100 };
  const evidence = new Map();
  let unloaded = true;
  const action = async (name, args) => {
    assert.equal(name, 'get_blocks');
    assert.deepEqual(args.center, anchored);
    return { stats: { unloadedChunks: unloaded ? 1 : 0 }, cells: [{ b: 'minecraft:bedrock' }] };
  };
  assert.equal(await observeMissingCrystal(action, sample, crystal, evidence), false);
  unloaded = false;
  assert.equal(await observeMissingCrystal(action, sample, crystal, evidence), false);
  assert.equal(await observeMissingCrystal(action, { ...sample, gameTime: 114 }, crystal, evidence), false);
  assert.equal(await observeMissingCrystal(action, { ...sample, gameTime: 125 }, crystal, evidence), true);
  const rows = [
    { action: 'observe', observation: { ...sample, dimension: 'minecraft:the_end' } },
    { action: 'get_entities', args: { type: 'minecraft:end_crystal' }, observation: { entities: [crystal] } },
    { action: 'generated_crystal_absence', crystal: crystal.uuid },
  ];
  assert.deepEqual(readCrystalProgress(rows.map(row => JSON.stringify(row)).join('\n') + '\n{unfinished'),
    { seen: [crystal], broken: [crystal.uuid], started: 100 });
});

test('eN8M2h: wade past the flooded bow line to dry ground instead of pacing in the stream', async () => {
  const { descendCrystalPillar } = await import('./expedition-end-cage.mjs');
  const top = { inWorld: true, position: { x: 0.51, y: 75, z: 0.43 } };
  const plan = { base: [0, 60, 0], dx: 1, dz: 0 };
  const bow = [5, 60, 0];
  const water = ([x, , z]) => Math.abs(x) + Math.abs(z) <= 8;
  const cells = [];
  for (let x = -6; x <= 16; x++) {
    for (let z = -8; z <= 8; z++) {
      cells.push({ x, y: 59, z, b: 'minecraft:end_stone' });
      if (water([x, 60, z])) cells.push({ x, y: 60, z, b: x || z ? 'minecraft:water' : 'minecraft:cobblestone' });
    }
  }
  let feet = [1, 60, 0];
  const visits = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { selectedSlot: 1, slots: [{ id: 'minecraft:water_bucket', count: 1, slot: 1 }] };
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:water_bucket' } };
    if (name === 'look' || name === 'move') return {};
    if (name === 'use_item') return { success: true };
    if (name === 'observe') return { inWorld: true, inWater: water(feet), onGround: true,
      position: { x: feet[0] + 0.5, y: 60, z: feet[2] + 0.5 } };
    if (name === 'get_blocks') {
      if (args.size[0] === 1) return { cells: Array.from({ length: 16 }, (_, i) =>
        ({ x: 1, y: 60 + i, z: 0, b: 'minecraft:water' })) };
      return { cells: cells.filter(({ x, z }) => Math.abs(x - feet[0]) <= 6 && Math.abs(z - feet[2]) <= 6) };
    }
    assert.equal(name, 'go_to');
    feet = args.pos;
    visits.push(feet);
    return { arrived: true };
  };
  assert.equal(await descendCrystalPillar(action, top, plan, bow), true, JSON.stringify(visits));
  assert.ok(!water(feet));
  assert.equal(new Set(visits.map(String)).size, visits.length);
});

test('jqHmeP: stop walking to the bow line when a fireball reaches the pillar landing', async () => {
  const { descendCrystalPillar } = await import('./expedition-end-cage.mjs');
  const { dragonBreathThreat } = await import('./expedition-end-crystals.mjs');
  const plan = { base: [-42, 60, -7], dx: 0, dz: -1 };
  const top = { inWorld: true, position: { x: -41.5, y: 67, z: -6.5 } };
  const landing = { inWorld: true, inWater: true, onGround: false, position: { x: -41.5, y: 60.4, z: -7.7 } };
  const impact = { ...landing, position: { x: -41.67, y: 60.3, z: -10.36 } };
  const fireball = { type: 'minecraft:dragon_fireball', pos: [-40.69, 63.64, -8.27], distance: 4.05 };
  let walks = 0, checked = false;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { selectedSlot: 0, slots: [{ id: 'minecraft:water_bucket', count: 1, slot: 0 }] };
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:water_bucket' } };
    if (name === 'look' || name === 'move') return {};
    if (name === 'use_item') return { success: true };
    if (name === 'observe') return walks ? impact : landing;
    if (name === 'get_blocks') {
      if (args.size[0] === 1) return { cells: Array.from({ length: 8 }, (_, i) =>
        ({ x: -42, y: 60 + i, z: -8, b: 'minecraft:water' })) };
      return { cells: [-8, -9, -10, -11, -12].map(z => ({ x: -42, y: 59, z, b: 'minecraft:end_stone' })) };
    }
    if (name === 'get_entities') {
      checked = walks > 0 && args.type === fireball.type;
      return { entities: checked ? [fireball] : [] };
    }
    assert.equal(name, 'go_to');
    assert.equal(walks++, 0, 'give control back to the fighter before another walk through the impact');
    return { arrived: true };
  };
  assert.ok(await descendCrystalPillar(action, top, plan, [-42, 60, -12], () => dragonBreathThreat(action)));
  assert.equal(walks, 1);
  assert.ok(checked);
});

test('a crystal pillar descent checks the full water column and steers against surface drift', async () => {
  const { descendCrystalPillar } = await import('./expedition-end-cage.mjs');
  const plan = { base: [39, 61, -25], dx: 1, dz: 0 };
  const from = { inWorld: true, health: 18, position: { x: 39.46, y: 79, z: -24.5 } };
  const observations = [
    { ...from, position: { x: 39.82, y: 79, z: -24.5 }, inWater: true, onGround: true },
    { ...from, position: { x: 40.86, y: 78, z: -24.5 }, inWater: true, onGround: false },
    { ...from, position: { x: 40.53, y: 70, z: -24.5 }, inWater: true, onGround: false },
    { ...from, position: { x: 40.52, y: 61, z: -24.5 }, inWater: true, onGround: false },
    { ...from, position: { x: 41.52, y: 62, z: -24.5 }, inWater: true, onGround: false },
    { ...from, position: { x: 42.5, y: 61, z: -24.5 }, inWater: false, onGround: true },
  ];
  const moves = [];
  let scannedColumn = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { selectedSlot: 0, slots: [{ id: 'minecraft:water_bucket', count: 1, slot: 0 }] };
      case 'select_slot': return { mainHand: { id: 'minecraft:water_bucket' } };
      case 'look': assert.equal(args.pitch, 90); return {};
      case 'use_item': return { success: true };
      case 'get_blocks':
        if (args.size[0] === 1) {
          assert.deepEqual(args.size, [1, 19, 1]);
          scannedColumn = true;
          return { cells: Array.from({ length: 19 }, (_, i) =>
            ({ x: 40, y: 61 + i, z: -25, b: 'minecraft:water' })) };
        }
        return { cells: [40, 41, 42].map(x => ({ x, y: 59, z: -25, b: 'minecraft:end_stone' })) };
      case 'move': moves.push(args); return { completed: true };
      case 'observe': return observations.shift();
      case 'go_to': return { arrived: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await descendCrystalPillar(action, from, plan, [42, 61, -25]), true);
  assert.ok(scannedColumn);
  assert.equal(observations.length, 0);
  assert.equal(moves[0].yaw, -90);
  assert.equal(moves[1].sneak, false, 'Sneak must release while stepping off the solid rim');
  assert.equal(moves[2].yaw, 90);
  assert.equal(moves[2].sneak, true);
  assert.equal(moves[3].forward, undefined);
  assert.equal(moves[3].sneak, true);
  assert.deepEqual(moves[4], { sneak: true, ticks: 5 });
});

test('KrH4gx: leave the exposed pillar on a growing waterfall during a dragon pass', async () => {
  const { descendCrystalPillar } = await import('./expedition-end-cage.mjs');
  const plan = { base: [-7, 60, -40], dx: 1, dz: 0 };
  const top = { inWorld: true, onGround: true, health: 20, position: { x: -6.49, y: 75, z: -39.57 },
    threats: [{ type: 'minecraft:ender_dragon', distance: 10.8 }] };
  const bucket = { id: 'minecraft:water_bucket', count: 1, slot: 8 };
  const water = depth => Array.from({ length: depth }, (_, i) =>
    ({ x: -6, y: 75 - i, z: -40, b: 'minecraft:water' }));
  const wet = { ...top, inWater: true, threats: [] };
  const stream = { ...wet, onGround: false, position: { x: -5.5, y: 72.4, z: -39.5 } };
  const bank = { ...top, threats: [], position: { x: -5.5, y: 60, z: -39.5 } };
  async function descend(start, scans, poses, remaining = 0) {
    const moves = [];
    const action = async (name, args) => {
      if (name === 'get_inventory') return { selectedSlot: 8, slots: [bucket] };
      if (name === 'select_slot') return { mainHand: bucket };
      if (name === 'look') return {};
      if (name === 'use_item') return { success: true };
      if (name === 'get_blocks') {
        assert.deepEqual(args.size, [1, 16, 1]);
        assert.ok(scans.length, 'step off before the next dragon hit');
        return scans.shift();
      }
      if (name === 'observe') return poses.shift();
      assert.equal(name, 'move');
      if (!moves.length) assert.equal(scans.length, remaining);
      moves.push(args);
      return { completed: true };
    };
    assert.equal(await descendCrystalPillar(action, start, plan, [-2, 60, -40]), true);
    return moves;
  }
  const moves = await descend(top, [{ cells: water(3) }, { cells: water(4) }, { cells: water(4) }],
    [wet, wet, stream, bank, bank], 1);
  assert.equal(moves[0].yaw, -90);
  assert.ok(moves[1].jump && !moves[1].sneak, 'float while catching up with the lower edge');
  for (const [start, view, first] of [
    [{ ...top, threats: [] }, { cells: water(8) }, wet],
    [top, { cells: [...water(4), ...water(7).slice(5)] }, wet],
    [top, { cells: [...water(5), { x: -6, y: 66, z: -40, b: 'minecraft:obsidian' }] }, wet],
    [top, { cells: water(6), stats: { unloadedChunks: 1 } }, wet],
    [top, { cells: water(6) }, { ...wet, inWater: false }],
  ]) {
    const [step] = await descend(start, [{ cells: water(2) }, view, { cells: water(16) }], [wet, first, bank, bank]);
    assert.equal(step.yaw, -90);
  }
});

test('a displaced climber pours below only when solid ground comes within reach', async () => {
  const { catchEndFall } = await import('./expedition-end-cage.mjs');
  const bucket = { id: 'minecraft:water_bucket', slot: 3, count: 1 };
  const airborne = { inWorld: true, health: 18, onGround: false, inWater: false, mainHand: bucket };
  const observations = [
    { ...airborne, crosshair: { type: 'miss' } },
    { ...airborne, crosshair: { type: 'block', block: 'minecraft:obsidian', face: 'east' } },
    { ...airborne, crosshair: { type: 'block', block: 'minecraft:end_stone', face: 'up' } },
    { ...airborne, inWater: true },
  ];
  let pours = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return {};
      case 'look': assert.deepEqual(args, { pitch: 90 }); return {};
      case 'get_inventory': return { slots: [bucket] };
      case 'select_slot': assert.equal(args.slot, bucket.slot); return { mainHand: bucket };
      case 'observe': return observations.shift();
      case 'use_item':
        assert.equal(observations.length, 1);
        pours++;
        return { success: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await catchEndFall(action, airborne), true);
  assert.equal(pours, 1);
  assert.equal(observations.length, 0);
});

test('a displaced climber leaves native landing water in place during the fall', async () => {
  const { catchEndFall } = await import('./expedition-end-cage.mjs');
  const full = { id: 'minecraft:water_bucket', slot: 4 };
  const airborne = { inWorld: true, onGround: false, health: 20 };
  const observations = [
    { ...airborne, mainHand: { id: 'minecraft:bucket', slot: 4 },
      crosshair: { type: 'block', pos: [20, 57, -112], block: 'minecraft:end_stone', face: 'up' } },
    { ...airborne, inWater: true },
  ];
  const action = async name => {
    if (name === 'set_reflexes') return { waterLanding: true };
    if (name === 'get_inventory') return { slots: [full] };
    if (name === 'look') return {};
    if (name === 'select_slot') return { mainHand: full };
    if (name === 'observe') return observations.shift();
    assert.fail(`Landing water must stay in place, got ${name}`);
  };
  assert.equal(await catchEndFall(action, airborne), true);
  assert.equal(observations.length, 0);
});

test('a grounded crystal fighter scoops the landing source before it floods camp (MDL7Os)', async () => {
  const { catchEndFall } = await import('./expedition-end-cage.mjs');
  const bow = { id: 'minecraft:bow', slot: 0 };
  const full = [8, 9, 10, 11].map(slot => ({ id: 'minecraft:water_bucket', slot }));
  const empty = { id: 'minecraft:bucket', slot: 8 };
  const airborne = { inWorld: true, onGround: false, inWater: false, health: 17.75,
    position: { x: 52.595, y: 72.207, z: 7.383 }, gameTime: 1344 };
  const landed = { ...airborne, onGround: true, inWater: true, health: 17.917,
    position: { x: 51.443, y: 60, z: 7.771 }, gameTime: 1353 };
  const source = [51, 60, 7];
  let slots = [bow, ...full];
  let selectedSlot = bow.slot;
  let pitch;
  let scoops = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { waterLanding: true };
      case 'get_inventory': return { slots, selectedSlot };
      case 'observe': slots = [bow, empty, ...full.slice(1)]; return landed;
      case 'select_slot': selectedSlot = args.slot; return { mainHand: slots.find(stack => stack.slot === selectedSlot) };
      case 'look': pitch = args.pitch; return {};
      case 'use_item':
        assert.equal(selectedSlot, empty.slot);
        assert.equal(pitch, 90);
        assert.deepEqual(Object.values(landed.position).map(Math.floor), source);
        scoops++;
        slots = [bow, ...full];
        return { success: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await catchEndFall(action, airborne), true);
  assert.equal(scoops, 1);
  assert.equal(selectedSlot, bow.slot);
});

test('iBEjdX: check the next tick for footing after the native pour, keeping active refuge water', async () => {
  const { catchEndFall } = await import('./expedition-end-cage.mjs');
  const full = { id: 'minecraft:water_bucket', slot: 0 };
  const empty = { id: 'minecraft:bucket', slot: 0 };
  const pick = { id: 'minecraft:diamond_pickaxe', slot: 5 };
  for (const mode of ['grounded', 'drifting', 'pursued']) {
    const falling = { inWorld: true, onGround: false, inWater: false, health: 16.3 };
    const wet = { ...falling, inWater: true, position: { x: 72.26, y: 57.64, z: -31.34 } };
    const ticks = [{ ...falling, events: ['placed water beneath a dangerous fall'] }, wet,
      { ...wet, onGround: mode !== 'drifting', position: { x: 72.3, y: 57, z: -31.41 },
        threats: mode === 'pursued' ? [{ type: 'minecraft:enderman', distance: 3 }] : [] }];
    let scoops = 0, selectedSlot = pick.slot;
    const action = async (name, args) => {
      if (name === 'set_reflexes') return { waterLanding: true };
      if (name === 'observe') return ticks.shift();
      if (name === 'get_inventory') return { slots: [ticks.length === 3 || scoops ? full : empty, pick], selectedSlot };
      if (name === 'select_slot') { selectedSlot = args.slot; return { mainHand: selectedSlot ? pick : empty }; }
      if (name === 'look') { assert.equal(args.pitch, 90); return {}; }
      if (name === 'use_item') { assert.equal(ticks.length, 0); scoops++; return { success: true }; }
      assert.fail(name);
    };
    assert.equal(await catchEndFall(action, falling), true);
    assert.equal(scoops, Number(mode === 'grounded'));
    assert.equal(selectedSlot, pick.slot);
  }
});

test('landing on the client one tick before a lethal server hit is not a recovery', async () => {
  const { catchEndFall } = await import('./expedition-end-cage.mjs');
  const bucket = { id: 'minecraft:water_bucket', slot: 4 };
  const airborne = { inWorld: true, health: 20, onGround: false, inWater: false };
  const observations = [{ ...airborne, onGround: true }, { ...airborne, dead: true, health: 0 }];
  const action = async name => {
    if (name === 'set_reflexes') return {};
    if (name === 'look') return {};
    if (name === 'get_inventory') return { slots: [bucket] };
    if (name === 'select_slot') return { mainHand: bucket };
    if (name === 'observe') return observations.shift();
    assert.fail(name);
  };
  assert.equal(await catchEndFall(action, airborne), false);
});

test('a cleared cage checks the native shot from each candidate height', async () => {
  const { surveyedCrystalShot } = await import('./expedition-end-crystals.mjs');
  const player = { inWorld: true, onGround: true, position: { x: -18.5, y: 57, z: 70.5 } };
  const crystal = { uuid: 'guarded', pos: [-12.5, 83, 39.5] };
  let blocked = false;
  const action = async (name, args) => {
    assert.equal(name, 'can_reach');
    assert.equal(args.item, 'minecraft:bow');
    return blocked ? { status: 'blocked' } : { ok: true, flightTicks: 16 };
  };
  const available = await surveyedCrystalShot(action, player, crystal, [1, 1.5], new Set());
  const next = await surveyedCrystalShot(action, player, crystal, [1, 1.5], new Set([available.key]));
  assert.notEqual(next.key, available.key);
  blocked = true;
  assert.equal(await surveyedCrystalShot(action, player, crystal, [1, 1.5], new Set()), null);
});

test('OCIGbl, SwzT4O: switch to the water descent when a dragon sweeps the pillar', async () => {
  const { dismantleCrystalPillar } = await import('./expedition-end-cage.mjs');
  const pick = 'minecraft:diamond_pickaxe';
  const material = 'minecraft:cobblestone';
  const base = [-40, 59, -25];
  const state = (y, distance) => ({ inWorld: true, onGround: Number.isInteger(y), health: 20,
    position: { x: -39.5, y, z: -24.3 }, mainHand: { id: pick },
    threats: distance ? [{ type: 'minecraft:ender_dragon', distance }] : [] });
  const landing = [state(78.9, 14.5), state(78)];
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'get_blocks': return { cells: [0, 1].map(i => ({ y: args.center[1] - i, b: material })) };
      case 'break_block':
        cuts.push(args.pos);
        return { broken: true, block: material };
      case 'observe': return landing.shift();
      default: assert.fail(name);
    }
  };
  assert.equal(await dismantleCrystalPillar(action, state(79), base, material, pick), false);
  assert.equal(landing.length, 0, 'Finish landing before changing tools');
  assert.deepEqual(cuts, [[-40, 78, -25]]);
  assert.equal(await dismantleCrystalPillar(action, state(61, 12.8), base, material, pick), false);
  assert.equal(cuts.length, 1, 'Do not start another cut under a close dragon');
});

test('the archer removes only his own pillar and stops on the original ground', async () => {
  const { dismantleCrystalPillar } = await import('./expedition-end-cage.mjs');
  const material = 'minecraft:cobblestone';
  const base = [-7, 56, 39];
  const state = y => ({ inWorld: true, onGround: true, health: 20, position: { x: -6.5, y, z: 39.5 } });
  const pickaxe = { id: 'minecraft:diamond_pickaxe', slot: 2 };
  let height = 59;
  let held = material;
  const removed = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [pickaxe] };
      case 'select_slot': assert.equal(args.slot, pickaxe.slot); held = pickaxe.id; return { mainHand: pickaxe };
      case 'get_blocks':
        return { cells: [args.center[1] - 1, args.center[1]].map(y =>
          ({ x: -7, y, z: 39, b: y === 55 ? 'minecraft:end_stone' : material })) };
      case 'look': assert.equal(args.pitch, 90); return {};
      case 'observe': return state(height);
      case 'break_block':
        assert.equal(held, pickaxe.id, 'use the pickaxe even when the climb stopped before opening the cage');
        assert.deepEqual(args.pos, [-7, height - 1, 39]);
        removed.push(height - 1);
        height--;
        return { broken: true, block: material };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await dismantleCrystalPillar(action, state(height), base, material, pickaxe.id), true);
  assert.deepEqual(removed, [58, 57, 56]);
  assert.equal(height, 56);
  assert.equal(await dismantleCrystalPillar(action, state(58), [-8, 56, 39], material), false);
});

test('11wo6s: wait out the Enderman, then reclaim refuge water after drifting downstream', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const dog = { uuid: 'original', health: 12, pos: [0, 60, 8] };
  const crystal = { uuid: 'distant-crystal', pos: [24, 80, 0] };
  const reclaimed = new Error('Reclaimed refuge water before continuing crystal work');
  let slots = [{ id: 'minecraft:water_bucket', slot: 3, count: 1 }];
  let selectedSlot = 0;
  let inWater = false;
  let step = 0;
  const source = [-33, 58, 11];
  let aimedAt;
  let strokes = 0;
  let airborne = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return {};
      case 'get_entities':
        assert.ok(args.type !== 'minecraft:end_crystal' || step < 6, 'refill before resuming crystal work');
        return { entities: ({
          'mushroom_yorkie:mushroom_yorkie': [dog], 'minecraft:end_crystal': [crystal],
        })[args.type] ?? [] };
      case 'observe':
        step++;
        if (step === 1) return { inWorld: true, dimension: 'minecraft:the_end', onGround: false, inWater: false, health: 20, food: 20, gameTime: 100, position: { x: 0.5, y: 60, z: 0.5 }, threats: [] };
        if (step === 2) return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: false, health: 17, food: 20, gameTime: 105, position: { x: 0.5, y: 60, z: 0.5 }, threats: [{ id: 12, type: 'minecraft:enderman', distance: 2 }] };
        if (step === 3) return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: true, health: 20, food: 20, gameTime: 106, position: { x: 0.5, y: 60, z: 0.5 }, threats: [] };
        // fWqv26: the first upstream hop briefly left the water, then landed just out of reach.
        if (airborne) {
          airborne = false;
          return { inWorld: true, onGround: false, inWater: false, position: { x: -32.5, y: 59.01, z: 6.9 } };
        }
        return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater, health: 20, food: 20,
          gameTime: step === 4 ? 300 : step === 5 ? 400 : 490,
          position: { x: -32.5, y: 58, z: [6.73, 7.3, 8.3][strokes] },
          threats: [
            ...(step === 4 ? [{ id: 12, type: 'minecraft:enderman', distance: 4 }] : []),
            { id: 99, type: 'minecraft:enderman', distance: 3 },
          ] };
      case 'get_blocks': return { cells: [{ x: 0, y: 61, z: 0, b: 'minecraft:water' }] };
      case 'get_inventory': return { selectedSlot, slots };
      case 'select_slot': selectedSlot = args.slot; return { mainHand: slots.find(s => s.slot === args.slot) };
      case 'look': aimedAt = args.at; return {};
      case 'scan_blocks':
        assert.equal(args.waterSourcesOnly, true);
        return { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [source] }] };
      case 'move':
        assert.ok(args.forward && args.jump && Math.abs(args.yaw) < 1);
        airborne = ++strokes === 1;
        return {};
      case 'use_item':
        if (!inWater) {
          inWater = true;
          slots = [{ id: 'minecraft:bucket', slot: 3, count: 1 }];
          return { success: true };
        }
        assert.equal(selectedSlot, 3);
        if (!aimedAt) {
          assert.equal(step, 6, 'wait through the quiet period while ignoring the neutral Enderman');
          return { success: false };
        }
        assert.equal(strokes, 2);
        assert.deepEqual(aimedAt, source);
        throw reclaimed;
      default: assert.fail(`Unexpected action before reclaiming water: ${name}`);
    }
  };
  await assert.rejects(clearGeneratedCrystals(action, dog.uuid, () => {}), error => error === reclaimed);
});

test('a pursuer behind the pillar cannot renew the water refuge (0ckNal)', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const views = [
    [316, undefined, undefined, ['took 1.9 damage from minecraft:enderman #61, health 13.7/20']],
    [411, 3, true],
    [584, 3.9, false],
    [592, 2.9, false],
  ];
  const reclaim = new Error('Checking for a bucket after the last visible pursuit');
  const action = async (name, args) => {
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells: [{ x: 0, y: 61, z: 0, b: 'minecraft:water' }] };
    if (name === 'get_entities') return { entities: ({
      'mushroom_yorkie:mushroom_yorkie': [{ uuid: 'original', health: 12, pos: [60.5, 61, 8.5] }],
      'minecraft:end_crystal': [{ uuid: 'spike', pos: [42.5, 101, 0.5] }],
    })[args.type] ?? [] };
    if (name === 'observe') {
      assert.ok(views.length, 'Still waiting after 180 ticks without a visible pursuer');
      const [gameTime, distance, lineOfSight, events] = views.shift();
      return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: true,
        health: 20, food: 20, gameTime, position: { x: 44.3, y: 63, z: 4.3 }, events,
        threats: distance ? [{ id: 61, type: 'minecraft:enderman', distance, lineOfSight }] : [] };
    }
    if (name === 'get_inventory') {
      assert.equal(views.length, 0, 'Stay sheltered through the quiet period');
      throw reclaim;
    }
    assert.fail(`Unexpected action: ${name}`);
  };
  await assert.rejects(clearGeneratedCrystals(action, 'original', () => {}), error => error === reclaim);
});

test('an empty bucket sends an Enderman victim toward shallow water clear of the dog camp', async () => {
  const { endCampHazard, enterEndermanRefuge } = await import('./expedition-end-crystals.mjs');
  const player = { position: { x: 22.95, y: 61, z: -4.84 }, onGround: true, inWater: false };
  const camp = endCampHazard([20, 61, 3], 61);
  // Survey from ToZhOl just after an Enderman interrupted movement at the bank.
  const rows = [
    '##wwwwwwww##', '#wwwwwwwwwww', 'wwwwwwwwwwww', '...wwwwwwwww', '......wwwwww',
    '......wwwwww', '......wwwww#', '......wwww##', '.......ww###', '.......w####',
  ];
  const cells = rows.flatMap((row, index) => [...row].flatMap((tile, column) => {
    const x = column + 19;
    const z = index - 12;
    if (tile === '#') return [];
    const support = { x, y: tile === 'w' ? 59 : 60, z, b: 'minecraft:end_stone' };
    return tile === 'w' ? [support, { x, y: 60, z, b: 'minecraft:water' }] : [support];
  }));
  const look = [];
  let landing = { x: 23.5, y: 60.6, z: -9.5 };
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:bucket', count: 1 }] };
    if (name === 'get_blocks') return { cells };
    if (name === 'look') { look.push(args); return {}; }
    if (name === 'move') {
      assert.ok(look.at(-1).pitch > 0);
      assert.ok(args.yaw < -160 || args.yaw > 160, 'head north out of camp, away from the closer water to the east');
      assert.equal(args.forward, true);
      return { completed: true };
    }
    if (name === 'observe') return { inWorld: true, inWater: true, position: landing };
    assert.fail(name);
  };
  assert.equal(await enterEndermanRefuge(action, player, { camp }), true);
  assert.equal(await enterEndermanRefuge(action, player, {
    camp, clouds: [{ pos: [23.5, 60, -10.5], radius: 5 }],
  }), false);
  assert.equal(look.length, 1);
  landing = { x: 22.5, y: 60.6, z: -8.5 };
  assert.equal(await enterEndermanRefuge(action, player, { camp }), false);
});

test('lkcyfS: step back into the last pool after knockback and keep the landing bucket', async () => {
  const { enterEndermanRefuge } = await import('./expedition-end-crystals.mjs');
  const player = { inWorld: true, onGround: true, position: { x: 13.02, y: 61, z: 20.3 }, threats: [] };
  const cells = [18, 19, 20].flatMap(z => [12, 13].map(x => ({ x, y: 60, z, b: 'minecraft:end_stone' })));
  cells.push({ x: 12, y: 61, z: 18, b: 'minecraft:water' });
  const bucket = { id: 'minecraft:water_bucket', slot: 1 };
  let moved = false, poured = false;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [bucket] };
    if (name === 'get_blocks') return { cells };
    if (name === 'look') return {};
    if (name === 'move') {
      assert.ok(args.forward && Math.abs(args.yaw) > 150);
      moved = true;
      return { completed: true };
    }
    if (name === 'select_slot') return { mainHand: bucket };
    if (name === 'use_item') { poured = true; return { success: true }; }
    if (name === 'observe') return { ...player, inWater: moved || poured };
    assert.fail(name);
  };
  const options = { returning: true };
  assert.ok(await enterEndermanRefuge(action, player, options));
  assert.deepEqual({ moved, poured }, { moved: true, poured: false });
  for (const [threats, clouds] of [
    [[{ type: 'minecraft:enderman', distance: 2 }], []],
    [[], [{ pos: [12.5, 61, 18.5], radius: 1 }]],
  ]) {
    moved = poured = false;
    assert.ok(await enterEndermanRefuge(action, { ...player, threats }, { ...options, clouds }));
    assert.deepEqual({ moved, poured }, { moved: false, poured: true });
  }
});

test('refuge water leaves the spare bucket on the hotbar for a dragon launch', async () => {
  const { enterEndermanRefuge } = await import('./expedition-end-crystals.mjs');
  const water = 'minecraft:water_bucket';
  const items = [{ slot: 1, id: water }, { slot: 12, id: water }];
  let selectedSlot = 1;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: items, selectedSlot };
    if (name === 'select_slot') {
      selectedSlot = args.slot;
      return { mainHand: items.find(item => item.slot === selectedSlot) };
    }
    if (name === 'look') return {};
    if (name === 'use_item') { items[0].id = 'minecraft:bucket'; return { success: true }; }
    if (name === 'observe') return { inWorld: true, inWater: true };
    if (name === 'get_container') return { slots: [{ section: 'player', invSlot: 12, slot: 12, id: water }] };
    if (name === 'click_slot') {
      assert.equal(args.action, 'swap');
      items[1].slot = args.hotbar;
      return {};
    }
    assert.fail(name);
  };
  assert.ok(await enterEndermanRefuge(action, { position: { x: 12, y: 61, z: 18 } }));
  assert.ok(items[1].slot < 9);
  assert.notEqual(selectedSlot, items[1].slot);
});

test('a close swooping dragon triggers retreat during crystal work even at full health (#266)', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const retreated = new Error('Retreated from swooping dragon at 20 HP');
  const dog = { uuid: 'original', health: 12, pos: [0, 60, 20] };
  const crystal = { uuid: 'c1', pos: [24, 80, 0] };
  const dragon = { id: 9, type: 'minecraft:ender_dragon', distance: 11, pos: [11, 63, 0] };
  const action = async (name, args) => {
    if (name === 'set_reflexes') return { interruptOnDamage: true };
    if (name === 'observe') {
      return {
        inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20,
        gameTime: 100, position: { x: 0.5, y: 60, z: 0.5 }, threats: [dragon],
      };
    }
    if (name === 'get_entities') {
      if (args.type === 'mushroom_yorkie:mushroom_yorkie') return { entities: [dog] };
      if (args.type === 'minecraft:end_crystal') return { entities: [crystal] };
      if (args.type === 'minecraft:ender_dragon') return { entities: [dragon] };
      return { entities: [] };
    }
    if (name === 'get_blocks') {
      return { cells: Array.from({ length: 9 }, (_, x) => ({ x: -x, y: 59, z: 0, b: 'minecraft:end_stone' })) };
    }
    if (name === 'go_to') throw retreated;
    assert.fail(`Unexpected action: ${name}`);
  };
  await assert.rejects(
    clearGeneratedCrystals(action, dog.uuid, () => assert.fail('Should retreat before shooting')),
    error => error === retreated,
  );
});

test('a crystal fighter dodges a swoop without crossing lingering dragon breath (1h3Ary)', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const { hazardClearance } = await import('./expedition-navigation.mjs');
  const retreated = new Error('Retreat route selected');
  const dog = { uuid: 'original', health: 12, pos: [61, 57, 8] };
  const dragon = { type: 'minecraft:ender_dragon', distance: 12.83, pos: [-0.85, 68.18, 8.84] };
  const cloud = { pos: [7.9, 61, 15.91], distance: 7.19, radius: 5.566664 };
  const position = { x: 1.2662, y: 60, z: 18.5 };
  const cells = [];
  for (let x = -10; x <= 12; x++) {
    for (let z = 7; z <= 29; z++) cells.push({ x, y: 59, z, b: 'minecraft:end_stone' });
  }
  const entities = {
    'mushroom_yorkie:mushroom_yorkie': [dog],
    'minecraft:end_crystal': [{ uuid: 'remaining', pos: [24, 80, 0] }],
    'minecraft:ender_dragon': [dragon],
    'minecraft:area_effect_cloud': [cloud],
  };
  let waypoint;
  const action = async (name, args) => {
    if (name === 'observe') return {
      inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20,
      gameTime: 1590, position, threats: [dragon],
    };
    if (name === 'get_entities') return { entities: entities[args.type] ?? [] };
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'set_reflexes') return { interruptOnDamage: true };
    if (name === 'go_to') {
      waypoint = args.pos;
      throw retreated;
    }
    assert.fail(`Unexpected action: ${name}`);
  };
  await assert.rejects(clearGeneratedCrystals(action, dog.uuid, () => assert.fail('Expected a retreat')),
    error => error === retreated);
  for (let step = 1; step <= 16; step++) {
    const x = position.x + (waypoint[0] + 0.5 - position.x) * step / 16;
    const z = position.z + (waypoint[2] + 0.5 - position.z) * step / 16;
    assert.ok(hazardClearance(cloud, [x, position.y, z]) >= 0,
      `Retreat to ${waypoint} crosses visible breath`);
  }
});

test('an attacking Enderman triggers sword defense when water refuge fails',
  () => checkEndermanDefense('minecraft:iron_sword'));

test('an attacking Enderman triggers pickaxe defense when water refuge fails',
  () => checkEndermanDefense('minecraft:diamond_pickaxe'));

test('lpQ1S1: defend against the Enderman still hitting through shallow water',
  () => checkEndermanDefense('minecraft:diamond_pickaxe', true));

async function checkEndermanDefense(weaponId, inWater = false) {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const struck = new Error('Defended against pursuing Enderman');
  const dog = { uuid: 'original', health: 12, pos: [0, 60, 20] };
  const crystal = { uuid: 'c1', pos: [24, 80, 0] };
  const enderman = { id: 71, type: 'minecraft:enderman', distance: 2.3, lineOfSight: true, pos: [2.4, 60, 0.5] };
  const weapon = { slot: 0, id: weaponId, count: 1 };
  const food = { slot: 1, id: 'minecraft:cooked_beef', count: 15 };
  const bow = { slot: 2, id: 'minecraft:bow', count: 1 };
  const slots = [weapon, food, bow];
  let hand = food;
  let windUp = 0;
  let obsCount = 0;
  const action = async (name, args) => {
    if (name === 'set_reflexes') return { interruptOnDamage: false };
    if (name === 'observe') {
      assert.ok(++obsCount < 10, 'Still waiting in reach of the attacker');
      return {
        inWorld: true, dimension: 'minecraft:the_end', onGround: true,
        inWater, health: obsCount === 1 ? 20 : 15.330002, food: 20, attackStrength: windUp-- > 0 ? 0.5 : 1, gameTime: obsCount * 20,
        position: { x: 0.5, y: 60, z: 0.5 }, mainHand: hand,
        threats: obsCount === 1 ? [] : [enderman],
        crosshair: { type: 'entity', id: enderman.id },
      };
    }
    if (name === 'get_entities') {
      if (args.type === 'mushroom_yorkie:mushroom_yorkie') return { entities: [dog] };
      if (args.type === 'minecraft:end_crystal') return { entities: [crystal] };
      return { entities: [] };
    }
    if (name === 'get_inventory') return { slots, mainHand: hand, selectedSlot: hand.slot };
    if (name === 'select_slot') {
      hand = slots[args.slot];
      if (hand === weapon) windUp = 1;
      return { mainHand: hand, selectedSlot: hand.slot };
    }
    if (name === 'can_reach') return { error: 'unknown tool: can_reach' };
    if (name === 'use_item') return { completed: false };
    if (name === 'get_blocks') return { cells: [{ x: 0, y: 59, z: 0, b: 'minecraft:end_stone' }], stats: { unloadedChunks: 0 } };
    if (name === 'look') return {};
    if (name === 'go_to') return { arrived: false };
    if (name === 'attack_entity') {
      assert.equal(args.entityId, enderman.id);
      assert.equal(hand, weapon, 'pick an effective carried tool before attacking');
      assert.ok(windUp < 0, 'wait for the equipped weapon to recover');
      throw struck;
    }
    assert.fail(`Unexpected action: ${name}`);
  };
  await assert.rejects(
    clearGeneratedCrystals(action, dog.uuid, () => {}),
    error => error === struck,
  );
}

test('nIt7id: repel a melee pursuer with water and keep escaping the breath cloud', async () => {
  const { retreatFromDragonThreat, endCampHazard } = await import('./expedition-end-crystals.mjs');
  const danger = [{ pos: [-2.6, 61, 9.5], radius: 3.68 }, { pos: [-8.7, 61, 9.5], radius: 5.34 }];
  for (const mode of ['hit', 'neutral', 'behind cover', 'camp', 'empty', 'distant']) {
    const player = { inWorld: true, onGround: true, health: 15.2, inWater: false, dimension: 'minecraft:the_end',
      position: { x: 1.8, y: 61, z: 9.9 }, threats: [{ id: 746, type: 'minecraft:enderman',
        distance: mode === 'distant' ? 16 : 1.1, lineOfSight: mode !== 'behind cover' }] };
    const cells = [];
    for (let x = -10; x <= 12; x++) {
      for (let z = -2; z <= 20; z++) cells.push({ x, y: 60, z, b: 'minecraft:end_stone' });
    }
    const steps = [];
    const bucket = { id: 'minecraft:water_bucket', slot: 7, count: 1 };
    const action = async (name, args) => {
      if (name === 'set_reflexes') return {};
      if (name === 'get_inventory') return { slots: mode === 'empty' ? [] : [bucket] };
      if (name === 'select_slot') return { mainHand: bucket };
      if (name === 'look') return {};
      if (name === 'get_blocks') return { cells };
      if (name === 'observe') return player;
      if (name === 'use_item') {
        cells.push({ x: 1, y: 61, z: 9, b: 'minecraft:water' });
        player.inWater = true;
        steps.push('pour');
        return { success: true };
      }
      if (name === 'move') {
        assert.ok(args.forward && args.yaw < -45 && args.yaw > -135);
        steps.push('wade');
        return { completed: true };
      }
      assert.equal(name, 'go_to');
      steps.push('walk');
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true, position: Object.values(player.position) };
    };
    const camp = endCampHazard(mode === 'camp' ? [3, 60, 9] : [20, 60, 3], 61);
    const attacker = mode === 'neutral' ? undefined : 746;
    await retreatFromDragonThreat(action, player, danger, { camp, attacker });
    assert.deepEqual(steps, mode === 'hit' ? ['pour', 'wade'] : ['walk'], mode);
  }
});

test('kuC1Ms: wade east away from both overlapping breath clouds', async () => {
  const { retreatFromDragonThreat } = await import('./expedition-end-crystals.mjs');
  const player = { inWater: true, onGround: true, health: 13.22,
    position: { x: 26.477565, y: 64, z: 1.196252 } };
  const clouds = [{ pos: [26.48, 64, 1.21], radius: 3 }, { pos: [23.37, 65, 4.36], radius: 4.1866655 }];
  const cells = [];
  for (const [x, z] of [[26, 1], [26, 0], [26, 2], [27, 1], [25, 1]]) {
    cells.push({ x, y: 63, z, b: 'minecraft:end_stone' },
      { x, y: 64, z, b: x === 25 ? 'minecraft:end_stone' : 'minecraft:water' });
  }
  const action = async (name, args) => {
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells };
    assert.equal(name, 'move');
    assert.ok(args.forward && args.yaw > -135 && args.yaw < -45, 'Escape east instead of closing on the older cloud');
    return { completed: true };
  };
  assert.equal(await retreatFromDragonThreat(action, player, clouds), true);
});

test('4uSMzs: wade back inside the pool instead of waiting by the dry edge', async () => {
  const { settleInEndWater } = await import('./expedition-end-crystals.mjs');
  const player = { position: { x: 0.7, y: 61, z: 0.5 }, inWater: true, onGround: true };
  const volume = { cells: [] };
  for (let x = 0; x < 6; x++) {
    for (let z = -3; z <= 3; z++) {
      volume.cells.push({ x, y: 60, z, b: 'minecraft:end_stone' }, { x, y: 61, z, b: 'minecraft:water' });
    }
  }
  const steps = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return volume;
    steps.push([name, args]);
    return { completed: true };
  };
  assert.equal(await settleInEndWater(action, player, []), true);
  assert.deepEqual(steps.map(([name]) => name), ['look', 'move']);
  assert.ok(steps[0][1].pitch >= 45);
  assert.equal(steps[1][1].yaw, -90);
  assert.ok(steps[1][1].forward && !steps[1][1].jump && steps[1][1].ticks <= 10);
  steps.length = 0;
  assert.equal(await settleInEndWater(action, { ...player, position: { x: 2.5, y: 61, z: 0.5 } }, []), false);
  assert.equal(await settleInEndWater(action, player, [{ pos: [4, 61, 0.5], radius: 1.5 }]), false);
  assert.equal(await settleInEndWater(action, { ...player, onGround: false }, []), false);
  assert.equal(await settleInEndWater(action, { ...player, inWater: false }, []), false);
  volume.stats = { unloadedChunks: 1 };
  assert.equal(await settleInEndWater(action, player, []), false);
  volume.stats = {};
  volume.cells = volume.cells.filter(({ x, y }) => x !== 1 || y !== 60);
  assert.equal(await settleInEndWater(action, player, []), false);
  assert.deepEqual(steps, []);
});

test('sbx504: step across a low dragon charge before a long walk to the cage', async () => {
  const { clearGeneratedCrystals } = await import('./expedition-end-crystals.mjs');
  const dodged = new Error('dodged');
  const cells = [];
  for (let x = 22; x <= 44; x++) {
    for (let z = -58; z <= -36; z++) cells.push({ x, y: 57, z, b: 'minecraft:end_stone' });
  }
  const action = async (name, args) => {
    if (name === 'observe') return {
      inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20,
      gameTime: 6188, position: { x: 33.5, y: 58, z: -46.7 }, threats: [],
    };
    if (name === 'get_entities') {
      if (args.type === 'mushroom_yorkie:mushroom_yorkie') return { entities: [{ uuid: 'dog', health: 12, pos: [-18, 62, 24] }] };
      if (args.type === 'minecraft:end_crystal') return { entities: [{ uuid: 'spike', pos: [43, 80, -18] }] };
      if (args.type === 'minecraft:ender_dragon' && args.radius >= 27 && args.max >= 9) {
        return { entities: [{ uuid: 'dragon', distance: 27, pos: [7, 62, -47], parts: [
          { id: 46, name: 'head', center: [13, 61, -47] }, { id: 48, name: 'body', center: [7, 62, -47] },
        ] }] };
      }
      return { entities: [] };
    }
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'set_reflexes') return {};
    if (name === 'go_to') {
      assert.equal(args.pos[0], 33);
      assert.ok(args.pos[2] > -47);
      assert.ok(args.maxTicks <= 18);
      throw dodged;
    }
    assert.fail(name);
  };
  await assert.rejects(clearGeneratedCrystals(action, 'dog', () => assert.fail('started a shot')), e => e === dodged);
});

test('7huNN7: a routine meal yields to dragon combat and lingering breath', async () => {
  const { canPauseForHealingMeal } = await import('./expedition-home.mjs');
  const { dragonBlocksRoutineMeal } = await import('./expedition-end-crystals.mjs');
  const player = { dimension: 'minecraft:the_end', position: { x: -6.65, y: 63, z: -0.5 },
    inWorld: true, onGround: true, health: 9, food: 16, threats: [{ type: 'minecraft:ender_dragon', distance: 8 }] };
  const breath = { type: 'minecraft:area_effect_cloud', pos: [-8.35, 63, 0.6], radius: 5, distance: 2 };
  const noScan = async name => assert.fail(name);
  const scan = (...entities) => async (name, { type }) => {
    assert.equal(name, 'get_entities');
    return { entities: entities.filter(entity => entity.type === type) };
  };
  assert.equal(canPauseForHealingMeal(player), true, 'the ordinary mob check alone misses this cloud');
  assert.equal(await dragonBlocksRoutineMeal(noScan, player), true);
  const unguarded = { ...player, threats: [] };
  assert.equal(await dragonBlocksRoutineMeal(scan(breath), unguarded), true);
  assert.equal(await dragonBlocksRoutineMeal(scan({ type: 'minecraft:dragon_fireball' }), unguarded), true);
  assert.equal(await dragonBlocksRoutineMeal(scan({ ...breath, pos: [4, 63, 0.6], distance: 11 }), unguarded), false);
  assert.equal(await dragonBlocksRoutineMeal(noScan, { ...unguarded, dimension: 'minecraft:overworld' }), false);
});
