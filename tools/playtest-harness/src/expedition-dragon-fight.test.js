const assert = require('node:assert/strict');
const test = require('node:test');

test('the native exit fountain is identified by its bedrock column and rim', async () => {
  const { findEndFountain } = await import('./expedition-dragon-fight.mjs');
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 63, z]));
  assert.deepEqual(findEndFountain([[45, 89, 0], [0, 65, 0], ...rim, [0, 63, 0], [0, 64, 0]]), [0, 63, 0]);
  assert.equal(findEndFountain([[45, 89, 0], ...rim]), null);
});

test('a perched dragon strike uses the native head on the crosshair at full cooldown', async () => {
  const { strikePerchedDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = 'minecraft:diamond_sword';
  const player = { position: { x: 0.5, y: 65, z: 0.5 }, mainHand: { id: sword }, attackStrength: 1 };
  const dragon = { perched: true, parts: [{ id: 342, name: 'head', inReach: true, center: [0.5, 66.62, 3.5] }] };
  const strikes = [];
  let crosshair = { type: 'entity', id: 343 };
  let cooldown = 1;
  const action = async (name, args) => {
    if (name === 'look') {
      assert.ok(Number.isFinite(args.yaw) && Number.isFinite(args.pitch));
      return args;
    }
    if (name === 'observe') return { ...player, onGround: true, crosshair, attackStrength: cooldown };
    if (name === 'attack_entity') {
      strikes.push(args.entityId);
      return { attackStrength: 1 };
    }
    assert.fail(name);
  };
  assert.equal(await strikePerchedDragon(action, player, { ...dragon, perched: false }, sword), null);
  assert.equal(await strikePerchedDragon(action, player, dragon, sword), null);
  crosshair = { type: 'entity', id: 342 };
  cooldown = 0.4;
  assert.equal(await strikePerchedDragon(action, player, dragon, sword), null);
  cooldown = 1;
  assert.equal((await strikePerchedDragon(action, player, dragon, sword)).attackStrength, 1);
  assert.deepEqual(strikes, [342]);
});

test('a visible edge can expose the head when the neck blocks a center strike', async () => {
  const { strikePerchedDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = 'minecraft:diamond_sword';
  const player = { position: { x: 5.54, y: 61, z: 8.2 }, mainHand: { id: sword }, attackStrength: 1 };
  const dragon = { perched: true, parts: [{ id: 326, name: 'head', inReach: true, center: [3.59, 63.61, 5.65] }] };
  let looks = 0;
  const action = async (name, args) => {
    if (name === 'look') return ++looks;
    if (name === 'observe') return { ...player, onGround: true, crosshair: { type: 'entity', id: looks > 1 ? 326 : 327 } };
    if (name === 'attack_entity') {
      assert.equal(args.entityId, 326);
      return { attackStrength: 1 };
    }
    assert.fail(name);
  };
  assert.ok(await strikePerchedDragon(action, player, dragon, sword));
  assert.equal(looks, 2);
});

test('a clear strike at the neck is used when the head has no sightline', async () => {
  const { strikePerchedDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = 'minecraft:diamond_sword';
  const player = { position: { x: 4.5, y: 62, z: -1.5 }, mainHand: { id: sword }, attackStrength: 1 };
  const head = { id: 84, name: 'head', inReach: true, center: [5.31, 63.35, -4.28] };
  const neck = { id: 85, name: 'neck', inReach: true, center: [4.69, 64.35, -3.49] };
  const dragon = { perched: true, parts: [head, neck] };
  const action = async (name, args) => {
    if (name === 'look') return {};
    if (name === 'observe') return { ...player, onGround: true, crosshair: { type: 'entity', id: neck.id } };
    if (name === 'attack_entity') {
      assert.equal(args.entityId, neck.id);
      return { attackStrength: 1 };
    }
    assert.fail(name);
  };
  assert.ok(await strikePerchedDragon(action, player, dragon, sword));
});

test('a still-visible breath cloud blocks a walk back in from safe ground', async () => {
  const { breathBlocksWalk } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: -13.67, y: 61, z: -0.48 } };
  const cloud = { pos: [-7.17, 61, 4.42] };
  assert.equal(breathBlocksWalk(player, [-7, 61, -1], [cloud]), true);
  assert.equal(breathBlocksWalk(player, [-14, 61, -8], [cloud]), false);
  assert.equal(breathBlocksWalk(player, [-7, 61, -1], [{ pos: [-7.17, 82, 4.42] }]), false);
});

test('native breath size leaves room for an approach outside the growing cloud', async () => {
  const { breathBlocksWalk } = await import('./expedition-dragon-fight.mjs');
  const { dragonBreathThreat } = await import('./expedition-end-crystals.mjs');
  const player = { position: { x: -7, y: 61, z: -3 } };
  const cloud = { id: 1007, distance: 5, pos: [-7, 61, 2], radius: 2.5 };
  const clear = async (name, args) => {
    assert.equal(name, 'get_entities');
    assert.equal(args.type, 'minecraft:dragon_fireball');
    return { entities: [] };
  };
  assert.equal(await dragonBreathThreat(clear, [cloud], player.position), null);
  assert.equal(breathBlocksWalk(player, [-3, 61, -3], [cloud]), false);
  assert.equal(breathBlocksWalk(player, [-7, 61, 0], [cloud]), true);
  assert.deepEqual(await dragonBreathThreat(clear, [cloud], { x: -7, y: 61, z: 0 }), [cloud]);
});

test('a recent breath cloud keeps the pilot from immediately returning to the same perch approach', async () => {
  const { breathBlocksWalk, fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20,
    pitch: 50, position: { x: -18.63, y: 61, z: 2.48 } };
  const cloud = { id: 1686, distance: 9.42, pos: [-9.21, 61, 2.48] };
  const sword = { id: 'minecraft:iron_sword', slot: 0 };
  const dragon = { uuid: 'original', health: 170.5, perched: true,
    parts: [{ name: 'head', center: [-7.8, 62.4, 2.2], inReach: false }] };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const ground = Array.from({ length: 24 }, (_, x) => Array.from({ length: 25 }, (_, z) =>
    ({ x: x - 30, y: 60, z: z - 12, b: 'minecraft:end_stone' }))).flat();
  const resumed = new Error('Returned after the breath cleared');
  const sightings = [100, 100, 112, 220];
  let tick;
  const walk = [];
  const action = async (name, args) => {
    if (name === 'observe') {
      tick = sightings.shift();
      assert.ok(tick, 'The pilot should resume its approach after the cooldown');
      return { ...player, gameTime: tick };
    }
    if (name === 'get_inventory') return { slots: [sword] };
    if (name === 'select_slot') return { mainHand: sword };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
    if (name === 'get_entities') return { entities: ({
      'minecraft:ender_dragon': [dragon],
      'minecraft:area_effect_cloud': tick === 100 ? [cloud] : [],
    })[args.type] ?? [] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'go_to') {
      walk.push({ tick, blocked: breathBlocksWalk(player, args.pos, [cloud]) });
      if (tick === 220) throw resumed;
      return { arrived: false, position: Object.values(player.position) };
    }
    assert.fail(`Unexpected action ${name}`);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { shootWhileFlying: true }), error => error === resumed);
  assert.ok(walk.every(step => step.tick >= 220 || !step.blocked), 'Reentered the recent breath cloud too early');
  assert.deepEqual(walk.at(-1), { tick: 220, blocked: true });
});

test('a bow shot leads a moving dragon through the remaining draw and arrow flight', async () => {
  const { bowAim, movingBowAim } = await import('./expedition-ballistics.mjs');
  const player = { position: { x: 0, y: 60, z: 0 } };
  const previous = { pos: [0, 70, 30], tick: 96 };
  const current = { pos: [4, 70, 30], tick: 100 };
  const stationary = bowAim(player, current.pos);
  const prompt = movingBowAim(player, previous, current, 2);
  const delayed = movingBowAim(player, previous, current, 10);
  assert.ok(prompt.aim.yaw < stationary.yaw);
  assert.ok(delayed.aim.yaw < prompt.aim.yaw);
  assert.ok(delayed.flightTicks > prompt.flightTicks);
  assert.equal(movingBowAim(player, previous, { ...current, tick: 112 }, 2), null);
});

test('flying dragon aim leads the exposed head and falls back to the body when turned away', async () => {
  const { leadDragonShot } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: 0, y: 60, z: 0 } };
  const frame = (tick, x, headZ) => ({ tick, dragon: { parts: [
    { name: 'head', center: [x, 68, headZ] },
    { name: 'body', center: [x, 69, 28] },
  ] } });
  const head = leadDragonShot(player, frame(100, -2, 21), frame(104, 0, 21), 5);
  const body = leadDragonShot(player, frame(100, -2, 35), frame(104, 0, 35), 5);
  assert.equal(head.part, 'head');
  assert.equal(body.part, 'body');
  assert.ok(head.flightTicks < body.flightTicks);
  assert.equal(leadDragonShot(player, frame(90, -2, 21), frame(104, 0, 21), 5), null);
});

test('an airborne dragon shot uses the observed lead on a bridge without can_reach', async () => {
  const { leadDragonShot, shootFlyingDragon } = await import('./expedition-dragon-fight.mjs');
  const { bowAim } = await import('./expedition-ballistics.mjs');
  const bow = { id: 'minecraft:bow', count: 1, slot: 0 };
  const player = { gameTime: 104, position: { x: 0, y: 60, z: 0 }, mainHand: bow };
  const dragonAt = x => ({ id: 38, uuid: 'original', perched: false, health: 190.5, parts: [
    { name: 'head', center: [x, 68, 21] }, { name: 'body', center: [x, 69, 28] },
  ] });
  const previous = { tick: 100, dragon: dragonAt(-1) };
  const dragon = dragonAt(0);
  const lead = leadDragonShot(player, previous, { tick: player.gameTime, dragon }, 32);
  let releases = 0;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [bow], mainHand: bow, selectedSlot: 0 };
    if (name === 'select_slot') return { selectedSlot: 0, mainHand: bow };
    if (name === 'can_reach') return { error: 'unknown tool: can_reach' };
    if (name === 'observe') return player;
    if (name === 'look') {
      assert.deepEqual(args, bowAim(player, lead.target));
      return args;
    }
    if (name === 'use_item') {
      assert.deepEqual(args, { ticks: 32 });
      releases++;
      return { completed: true };
    }
    assert.fail(name);
  };
  assert.equal((await shootFlyingDragon(action, player, dragon, previous))?.part, lead.part);
  assert.equal(releases, 1);
});

test('a low incoming dragon sweep calls for a sidestep toward the island', async () => {
  const { dragonSweepDodge } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: -18.5, y: 59, z: 31.63 } };
  const fountain = [0, 59, 0];
  const frame = (tick, center, perched = false) => ({ tick,
    dragon: { uuid: 'original', perched, parts: [{ name: 'head', id: 27, center }] } });
  const prev = frame(17_958, [-1.12, 64.05, 16.94]);
  const danger = frame(17_979, [-10.71, 63.64, 26.02]);
  const dodge = dragonSweepDodge(player, prev, danger, fountain);
  assert.ok(dodge.ticks < 18);
  assert.ok(Math.hypot(dodge.target[0], dodge.target[2]) < Math.hypot(-18.5, 31.63));
  assert.equal(dragonSweepDodge(player, prev, frame(17_979, [-10.71, 63.64, 26.02], true), fountain), null);
  assert.equal(dragonSweepDodge(player, danger, frame(17_991, [-2, 63, 19]), fountain), null);
  assert.equal(dragonSweepDodge(player, frame(17_958, [-1.12, 78.05, 16.94]),
    frame(17_979, [-10.71, 77.64, 26.02]), fountain), null);
});

test('a low dragon facing us after a long action is still a threat until we see its movement', async () => {
  const { dragonSweepDodge } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: 15.85, y: 60, z: -15.99 } };
  const frame = (tick, head, body, perched = false) => ({ tick, dragon: { uuid: 'original', perched,
    parts: [{ name: 'head', id: 1, center: head }, { name: 'body', id: 2, center: body }] } });
  const previous = frame(3952, [-7.65, 65.26, 0.73], [-1.73, 66.08, 1.76]);
  const charge = frame(3986, [-0.76, 64.17, -9.51], [-6.46, 65.19, -7.63]);
  const dodge = (current, prior = previous) => dragonSweepDodge(player, prior, current, [0, 59, 0]);
  const plan = dodge(charge);
  assert.deepEqual(plan.target, [18, 60, -9]);
  assert.ok(plan.distance > 17 && plan.distance < 18);
  assert.equal(dodge(frame(3986, [-6, 64, -8], [0, 65, -10])), null, 'facing away');
  assert.equal(dodge(frame(3986, [0, 75, -10], [-6, 76, -8])), null, 'above');
  assert.equal(dodge(frame(3986, [0, 64, -10], [-6, 65, -8], true)), null, 'perched');
  assert.equal(dodge(frame(3986, [0, 64, -10], [0, 65, -4])), null, 'passing to the side');
  assert.equal(dodge(charge, frame(3981, [3, 64, -11], [-3, 65, -9])), null, 'measured motion away');
});

test('KFOxos: sidestep before the next observation costs the dodge window', async () => {
  const { dragonSweepDodge } = await import('./expedition-dragon-fight.mjs');
  const player = { onGround: true, position: { x: 15.016, y: 62, z: 31.771 } };
  const frame = (tick, center) => ({ tick, dragon: { uuid: 'original', perched: false,
    parts: [{ name: 'head', id: 17, center }] } });
  const previous = frame(14688, [-6.61, 64.81, 16.3]);
  const current = frame(14696, [-2.08, 64.77, 19.98]);
  const dodge = dragonSweepDodge(player, previous, current, [0, 59, 0]);
  assert.deepEqual(dodge?.target, [15, 62, 25]);
});

test('5aflzo: take the stronger sideways leg of a ground dodge first', async () => {
  const { dragonSweepDodge } = await import('./expedition-dragon-fight.mjs');
  const player = { onGround: true, position: { x: 3.556, y: 61, z: 20.5 } };
  const current = { tick: 11007, dragon: { uuid: 'original', perched: false, parts: [
    { name: 'head', id: 44, center: [-2.54, 63.92, 15.15] },
    { name: 'body', id: 46, center: [-7.05, 64.93, 11.19] },
  ] } };
  const dodge = dragonSweepDodge(player, undefined, current, [0, 59, 0]);
  assert.deepEqual(dodge.target, [3, 61, 14]);
});

test('DPvlQT: the ground sidestep itself must lead toward the island', async () => {
  const { dragonSweepDodge } = await import('./expedition-dragon-fight.mjs');
  const player = { onGround: true, position: { x: -16.604, y: 60, z: 60.5 } };
  const frame = (tick, center) => ({ tick, dragon: { uuid: 'original', perched: false,
    parts: [{ name: 'head', id: 32, center }] } });
  const previous = frame(6032, [-2.72, 64.92, 31.65]);
  const current = frame(6047, [-9.36, 64.75, 44.67]);
  const dodge = pose => dragonSweepDodge(pose, previous, current, [0, 60, 0]);
  assert.deepEqual(dodge(player).target, [-10, 60, 60]);
  assert.deepEqual(dodge({ ...player, inWater: true }).target, [-24, 60, 56]);
});

test('y5nYbd: wade sideways before stopping to eat in the path of a charge', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: true,
    position: { x: 15.85, y: 60, z: -15.99 }, health: 17.8, food: 17, gameTime: 3986 };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const water = [15, 16].flatMap(x => [-16, -15].flatMap(z => [
    { x, y: 59, z, b: 'minecraft:end_stone' }, { x, y: 60, z, b: 'minecraft:water' },
  ]));
  const moved = new Error('stepped clear');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:iron_sword', slot: 0 },
      { id: 'minecraft:cooked_beef', slot: 4, count: 8 }] };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:ender_dragon' ? [
      { uuid: 'dragon', perched: false, health: 168, parts: [
        { name: 'head', id: 1, center: [-0.76, 64.17, -9.51] },
        { name: 'body', id: 2, center: [-6.46, 65.19, -7.63] },
      ] },
    ] : [] };
    if (name === 'get_blocks') return { cells: water };
    if (name === 'move') {
      assert.ok(args.forward && Math.abs(args.yaw) < 20, 'leave the flight path toward the island');
      assert.ok(args.ticks <= 10);
      throw moved;
    }
    assert.fail(`Unexpected ${name} before getting out of the way`);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { shootWhileFlying: true, campShelter: [20, 60, 3] }),
    error => error === moved);
});

test('an interrupted bow draw leaves the last arrow available for a later pass', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const bow = { id: 'minecraft:bow', slot: 1 };
  const slots = [{ id: 'minecraft:iron_sword', slot: 0 }, bow, { id: 'minecraft:arrow', count: 1, slot: 9 }];
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true,
    mainHand: bow, health: 20, food: 20, pitch: 50, position: { x: 13.5, y: 61, z: 0.5 } };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const retried = new Error('Drew the bow on the next reachable pass');
  let clockReads = 0;
  let draws = 0;
  const action = async (name, args) => {
    if (name === 'observe') {
      assert.ok(++clockReads <= 6, 'The pilot stopped using a bow while it still had an arrow');
      return { ...player, gameTime: clockReads * 80 };
    }
    if (name === 'get_inventory') return { slots };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
    if (name === 'get_entities') {
      return { entities: args.type === 'minecraft:ender_dragon' ? [
        { id: 52, uuid: 'dragon', perched: false, health: 200, distance: 20,
          parts: [{ id: 56, name: 'head', center: [33, 66, 0] }] },
      ] : [] };
    }
    if (name === 'look') return args;
    if (name === 'select_slot') return { mainHand: bow };
    if (name === 'can_reach') {
      assert.equal(args.entityId, 52);
      return { status: 'ok', ok: true };
    }
    if (name === 'use_item') {
      assert.equal(args.ticks, 32);
      if (++draws === 1) return { completed: false };
      throw retried;
    }
    assert.fail(name);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { shootWhileFlying: true }), error => error === retried);
});

test('the pilot steps out from the fountain before drawing on the airborne dragon', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const bow = { id: 'minecraft:bow', slot: 1 };
  const slots = [{ id: 'minecraft:diamond_sword', slot: 0 }, bow, { id: 'minecraft:arrow', count: 10, slot: 9 }];
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true,
    mainHand: bow, health: 20, food: 20, pitch: 50, gameTime: 200, position: { x: 1.683, y: 61, z: -2.652 } };
  const dragon = { uuid: 'original', health: 114.75, perched: false, distance: 21,
    parts: [{ id: 56, name: 'head', center: [1.7, 78, -15] }] };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const ground = Array.from({ length: 19 }, (_, x) => Array.from({ length: 24 }, (_, z) =>
    ({ x: x - 6, y: 60, z: z - 16, b: 'minecraft:end_stone' }))).flat();
  const retreated = new Error('Walked to the outside of the fountain');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:ender_dragon' ? [dragon] : [] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'look') return args;
    if (name === 'go_to') {
      assert.ok(Math.hypot(args.pos[0], args.pos[2]) > Math.hypot(player.position.x - 0.5, player.position.z - 0.5),
        'The exit should lead outward from the fountain');
      throw retreated;
    }
    assert.fail(`Unexpected ${name} while still beside the fountain`);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { shootWhileFlying: true }), error => error === retreated);
});

test('a current cannot carry the resting player back into the last breath cloud', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  // 7Upjpx: the cloud cleared for one breath cycle while the water flowed east.
  const cloud = { id: 2153, pos: [-5.44, 62, 6.02], radius: 5, distance: 6.18 };
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: true,
    health: 13, food: 20, position: { x: -11.728, y: 62, z: 7.102 }, gameTime: 15158 };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const cells = [-12, -11, -10].flatMap(x => [
    { x, y: 61, z: 7, b: 'minecraft:end_stone' }, { x, y: 62, z: 6, b: 'minecraft:water' },
  ]);
  let seen = 0;
  const moved = new Error('Swam away from the last breath');
  const action = async (name, args) => {
    if (name === 'observe') {
      if (++seen === 1) return player;
      if (seen === 2) return { ...player, events: ['damage from minecraft:enderman #2056'] };
      assert.equal(seen, 3, 'Waited for the current to carry us back under the dragon');
      return { ...player, position: { x: -10.963, y: 62, z: 7.106 }, gameTime: 15169 };
    }
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:diamond_sword', slot: 0 }] };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:area_effect_cloud' && seen === 2 ? [cloud] : [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'set_reflexes') return {};
    if (name === 'move') {
      assert.equal(seen, 3);
      assert.ok(args.forward && args.yaw > 45 && args.yaw < 135, 'Swim west, away from the cloud');
      throw moved;
    }
    assert.fail(name);
  };
  await assert.rejects(fightEndDragon(action, () => {}), error => error === moved);
});

test('a real Enderman hit interrupts the duel for a water refuge', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = { id: 'minecraft:diamond_sword', slot: 0 };
  const bucket = { id: 'minecraft:water_bucket', slot: 4 };
  const position = { x: -15.25, y: 61, z: -8.11 };
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true,
    position, health: 20, food: 20, gameTime: 18_798 };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const protectedByWater = new Error('Water was confirmed before moving or attacking');
  let observations = 0;
  let poured = false;
  const action = async (name, args) => {
    if (name === 'observe') {
      if (observations++ === 0) return player;
      return { ...player, health: 15.3, inWater: poured,
        events: ['took 1.9 damage from minecraft:enderman #1100, health 15.3/20'],
        threats: [{ id: 1100, type: 'minecraft:enderman', distance: 1.6 }] };
    }
    if (name === 'get_inventory') return { slots: [sword, bucket] };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'select_slot') { assert.equal(args.slot, bucket.slot); return { mainHand: bucket }; }
    if (name === 'look') { assert.equal(args.pitch, 90); return {}; }
    if (name === 'use_item') { poured = true; return { success: true }; }
    assert.fail(name);
  };
  await assert.rejects(fightEndDragon(action, (kind, evidence) => {
    if (kind === 'enderman_refuge') {
      assert.ok(poured);
      assert.equal(evidence.attacker, 1100);
      throw protectedByWater;
    }
  }), error => error === protectedByWater);
});

test('an Enderman hit interrupts the camp detour when no water refuge is available', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = { id: 'minecraft:diamond_sword', slot: 0 };
  const attacker = { id: 1435, type: 'minecraft:enderman', distance: 2.5 };
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true,
    position: { x: 23.7, y: 61, z: -5.25 }, health: 8, food: 20, gameTime: 19_000,
    mainHand: sword, attackStrength: 1 };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const ground = Array.from({ length: 17 }, (_, x) => Array.from({ length: 9 }, (_, z) =>
    ({ x: x + 15, y: 60, z: z - 9, b: 'minecraft:end_stone' }))).flat();
  const defended = new Error('Defended against the pursuer before walking away from camp');
  let started = false;
  const action = async (name, args) => {
    if (name === 'observe') {
      if (!started) { started = true; return player; }
      return { ...player, health: 4.5, threats: [attacker], crosshair: { id: attacker.id },
        events: ['took damage from minecraft:enderman #1435'] };
    }
    if (name === 'get_inventory') return { slots: [sword] };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'look') return {};
    if (name === 'attack_entity') {
      assert.equal(args.entityId, attacker.id);
      throw defended;
    }
    assert.fail(`Unexpected ${name} before addressing the pursuer`);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { campShelter: [12, 61, -5] }),
    error => error === defended);
});

test('a player with the head already in reach uses a clear perch while arrows remain', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = { id: 'minecraft:diamond_sword', slot: 0 };
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 16.7, food: 20,
    gameTime: 200, position: { x: -6.5, y: 61, z: 2.5 }, attackStrength: 1, mainHand: sword,
    crosshair: { type: 'entity', id: 42 } };
  const dragon = { uuid: 'original', health: 200, perched: true,
    parts: [{ name: 'head', id: 42, center: [-5.49, 64.28, 2.2], inReach: true }] };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const struck = new Error('Native head strike reported');
  let observations = 0;
  let healthAfterAttack = dragon.health;
  const action = async (name, args) => {
    if (name === 'observe') {
      assert.ok(observations++ < 3, 'Waited through a clear perch with the head in reach');
      return player;
    }
    if (name === 'get_inventory') return { slots: [sword, { id: 'minecraft:bow', slot: 1 },
      { id: 'minecraft:arrow', slot: 2, count: 40 }] };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:ender_dragon'
      ? [{ ...dragon, health: healthAfterAttack }] : [] };
    if (name === 'look') return {};
    if (name === 'attack_entity') {
      assert.equal(args.entityId, 42);
      healthAfterAttack -= 5;
      return { attackStrength: 1 };
    }
    assert.fail(`Unexpected action ${name} before using the clear perch`);
  };
  await assert.rejects(fightEndDragon(action, (kind, evidence) => {
    if (kind === 'strike') {
      assert.equal(evidence.before, 200);
      assert.equal(evidence.after, 195);
      throw struck;
    }
  }, {}, { shootWhileFlying: true }), error => error === struck);
});

test('a dragon launch keeps checking until a water landing is in reach', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const state = { inWorld: true, dimension: 'minecraft:the_end', onGround: true,
    health: 20, food: 20, position: { x: 7.2, y: 61, z: 16.5 } };
  const bucket = { id: 'minecraft:water_bucket', slot: 4 };
  const sword = { id: 'minecraft:diamond_sword', slot: 1 };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  let observations = 0;
  let poured = false;
  const events = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        observations++;
        if (observations === 1) return state;
        if (observations < 60) return { ...state, onGround: false,
          position: { ...state.position, y: observations < 10 ? 154 : 100 } };
        if (observations === 60) return { ...state, onGround: false, mainHand: bucket,
          crosshair: { type: 'block', block: 'minecraft:end_stone', face: 'up' } };
        return { ...state, inWater: poured, health: poured ? 20 : 0 };
      }
      case 'set_reflexes': return {};
      case 'look': assert.equal(args.pitch, 90); return {};
      case 'get_inventory': return { slots: [sword, bucket] };
      case 'select_slot': assert.equal(args.slot, bucket.slot); return { mainHand: bucket };
      case 'use_item': assert.equal(observations, 60); poured = true; return { success: true };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks':
        return { matches: args.blocks[0] === 'bedrock'
          ? [{ name: 'minecraft:bedrock', positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }]
          : [{ name: 'minecraft:end_portal', positions: [[0, 59, 1]] }] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await fightEndDragon(action, (event, detail) => events.push({ event, ...detail }), { dragon: 'original', hits: 1 });
  assert.ok(poured);
  assert.deepEqual(events.map(event => event.event), ['fountain', 'fall_recovery', 'victory']);
  assert.equal(events[1].landed, true);
});

test('the reserve bucket stays available when carried food uses the working hotbar slot', async () => {
  const { keepLandingBucketOnHotbar } = await import('./expedition-dragon-fight.mjs');
  const bucket = { id: 'minecraft:water_bucket', slot: 10 };
  const stock = { selectedSlot: 4, slots: [...Array.from({ length: 9 }, (_, slot) =>
    ({ id: slot === 3 ? 'minecraft:bucket' : 'minecraft:end_stone', slot })), bucket] };
  const actions = [];
  const action = async (name, args) => {
    if (name === 'select_slot') {
      actions.push(args.slot);
      stock.selectedSlot = args.slot;
      return { mainHand: { id: actions.length === 2 ? bucket.id : 'minecraft:end_stone' } };
    }
    if (name === 'get_inventory') return { ...stock };
    if (name === 'get_container') return { slots: [{ section: 'player', invSlot: 10, slot: 10 }] };
    if (name === 'click_slot') {
      assert.deepEqual(args, { slot: 10, action: 'swap', hotbar: 3 });
      return {};
    }
    assert.fail(name);
  };
  await keepLandingBucketOnHotbar(action, { ...stock });
  assert.deepEqual(actions, [3, 3, 4]);
});

test('End water search prioritizes reachable sources and skips rejected positions', async () => {
  const { chooseEndWater } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: -14.5, y: 62, z: 0.5 } };
  const fountain = [0, 59, 0];
  const nearby = [-16, 62, 0];
  const elevated = [-16, 67, 0];
  const insideRim = [-9, 62, 0];
  const farther = [-28, 63, 0];
  const scan = { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [farther, elevated, insideRim, nearby] }] };
  assert.deepEqual(chooseEndWater(scan, player, fountain, new Set()), nearby);
  assert.deepEqual(chooseEndWater(scan, player, fountain, new Set([String(nearby)])), farther);
  assert.deepEqual(chooseEndWater({ ...scan, waterSourcesOnly: undefined }, player, fountain, new Set()), farther);
});

test('an empty bucket can use clear water already in reach beside the fountain', async () => {
  const { chooseEndWater } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: -1.4, y: 61, z: 5.5 } };
  const fountain = [0, 59, 0];
  const close = [-1, 61, 6];
  const distant = [5, 60, 5];
  const scan = { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [distant, close] }] };
  const options = { allowReachableInner: true, clouds: [] };
  assert.deepEqual(chooseEndWater(scan, player, fountain, new Set(), options), close);
  assert.equal(chooseEndWater(scan, player, fountain, new Set()), undefined);
  assert.equal(chooseEndWater(scan, player, fountain, new Set(), { ...options, clouds: [{ pos: [-1.5, 61, 13] }] }),
    undefined);
});

test('a clear inner source can rearm a stranded player while the dragon is at range', async () => {
  const { chooseEndWater } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: -19.5, y: 61, z: -12.606 } };
  const fountain = [0, 59, 0];
  const source = [-8, 61, -3];
  const scan = { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [source] }] };
  assert.equal(chooseEndWater(scan, player, fountain, new Set(), { allowReachableInner: true }), undefined);
  assert.deepEqual(chooseEndWater(scan, player, fountain, new Set(), { allowClearInnerApproach: true }), source);
  assert.equal(chooseEndWater(scan, player, fountain, new Set(), { allowClearInnerApproach: true,
    clouds: [{ pos: [-14, 61, -8], radius: 4 }] }), undefined);
  const outer = [7, 61, 17];
  scan.matches[0].positions.push(outer);
  assert.deepEqual(chooseEndWater(scan, player, fountain, new Set(), { allowClearInnerApproach: true }), outer);
});

test('an unarmed pilot backs out of a clear perch to rearm after spending the last bucket', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = { id: 'minecraft:iron_sword', slot: 0 };
  const stance = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20,
    gameTime: 400, position: { x: -7.5, y: 61, z: 2.5 }, mainHand: sword, attackStrength: 1,
    crosshair: { id: 42 } };
  const dragon = { uuid: 'original', health: 200, perched: true,
    parts: [{ name: 'head', id: 42, center: [-5.49, 63.6, 2.2], inReach: true }] };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const rearming = new Error('Retreated away from the fountain');
  const ground = Array.from({ length: 30 }, (_, i) => Array.from({ length: 21 }, (_, j) =>
    ({ x: i - 32, y: 60, z: j - 7, b: 'minecraft:end_stone' }))).flat();
  const action = async (name, args) => {
    if (name === 'observe') return stance;
    if (name === 'get_inventory') return { slots: [sword, { id: 'minecraft:bucket', slot: 1, count: 2 }] };
    if (name === 'scan_blocks') return { waterSourcesOnly: true, matches: args.blocks[0] === 'bedrock'
      ? [{ name: 'minecraft:bedrock', positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] : [] };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:ender_dragon' ? [dragon] : [] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'look') return {};
    if (name === 'go_to') {
      assert.ok(args.pos[0] < -7, 'The route should increase distance from the fountain');
      throw rearming;
    }
    if (name === 'attack_entity') assert.fail('Took a melee opening with no full landing bucket');
    assert.fail(name);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { nativeWaterLanding: true, shootWhileFlying: true }),
    error => error === rearming);
});

test('a neutral Enderman beside the water route does not send the player back to the fountain', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = { id: 'minecraft:diamond_sword', slot: 0 };
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20,
    gameTime: 300, position: { x: -12.44, y: 61, z: 10.5 }, threats: [], mainHand: sword };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const ground = Array.from({ length: 34 }, (_, i) => Array.from({ length: 21 }, (_, z) =>
    ({ x: i - 36, y: 60, z, b: 'minecraft:end_stone' }))).flat();
  const continued = new Error('Continued toward the water past the neutral Enderman');
  let walks = 0;
  const action = async (name, args) => {
    if (name === 'observe') return walks ? { ...player, gameTime: 337, position: { x: -20.07, y: 61, z: 10.5 },
      threats: [{ id: 36, type: 'minecraft:enderman', distance: 1.7, health: 34 }] } : player;
    if (name === 'get_inventory') return { slots: [sword, { id: 'minecraft:bucket', slot: 1 }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'scan_blocks') return { matches: args.blocks[0] === 'bedrock'
      ? [{ name: 'minecraft:bedrock', positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }]
      : [{ name: 'minecraft:water', positions: [[-28, 61, 10]] }], waterSourcesOnly: true };
    if (name === 'go_to') {
      if (!walks++) {
        assert.ok(args.pos[0] < -12);
        return { arrived: true, position: args.pos };
      }
      assert.ok(args.pos[0] < -20, `Turned back toward the fountain at ${args.pos}`);
      throw continued;
    }
    assert.fail(`Unexpected action ${name}`);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { shootWhileFlying: true, nativeWaterLanding: true }),
    error => error === continued);
});

test('the next water approach preserves the distance already made from Mushroom’s camp', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20,
    gameTime: 300, position: { x: 22.5, y: 61, z: 0.5 } };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const ground = Array.from({ length: 23 }, (_, i) => Array.from({ length: 9 }, (_, j) =>
    ({ x: i + 11, y: 60, z: j - 4, b: 'minecraft:end_stone' }))).flat();
  const pathObserved = new Error('Approached the water while staying outside camp');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:diamond_sword', slot: 0 },
      { id: 'minecraft:bucket', slot: 1 }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'scan_blocks') return { matches: args.blocks[0] === 'bedrock'
      ? [{ name: 'minecraft:bedrock', positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }]
      : [{ name: 'minecraft:water', positions: [[10, 61, 0]] }], waterSourcesOnly: true };
    if (name === 'go_to') {
      assert.ok(args.pos[0] < 22, 'Expected progress toward the water');
      assert.ok(Math.hypot(args.pos[0], args.pos[2]) >= 13.25, 'The water route led back into camp');
      throw pathObserved;
    }
    assert.fail(`Unexpected ${name}`);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { nativeWaterLanding: true, campShelter: [0, 61, 0] }),
    error => error === pathObserved);
});

test('the archer chooses a firing position on the side of the fountain clear of camp', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const camp = [20, 62, 3];
  let player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20,
    gameTime: 300, position: { x: 5.5, y: 62, z: 0.5 } };
  const start = { ...player, position: { x: 18.5, y: 62, z: 1.5 } };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const ground = Array.from({ length: 23 }, (_, x) => Array.from({ length: 23 }, (_, z) =>
    ({ x: x - 6, y: 61, z: z - 11, b: 'minecraft:end_stone' }))).flat();
  const pathObserved = new Error('Approached a firing position away from camp');
  let observedStart = false;
  const action = async (name, args) => {
    if (name === 'observe') {
      if (observedStart) return player;
      observedStart = true;
      return start;
    }
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:diamond_sword', slot: 0 },
      { id: 'minecraft:bow', slot: 1 }, { id: 'minecraft:arrow', slot: 2, count: 32 }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'scan_blocks') return { matches: [
      { name: 'minecraft:bedrock', positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] },
    ] };
    if (name === 'go_to') {
      assert.equal(args.maxTicks, 44);
      const [x, y, z] = args.pos;
      assert.ok(Math.hypot(x - camp[0], z - camp[2]) >= 13.25, `The route entered camp at ${args.pos}`);
      if (z < 0) throw pathObserved;
      const position = [x + 0.5, y, z + 0.5];
      player = { ...player, position: { x: position[0], y, z: position[2] } };
      return { arrived: true, position };
    }
    assert.fail(`Unexpected ${name}`);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { shootWhileFlying: true, campShelter: camp }),
    error => error === pathObserved);
});

test('the first dry camp exit keeps the bow fighter outside the fountain', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const camp = [20, 60, 3];
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20,
    gameTime: 300, position: { x: 18.5, y: 60, z: 0.5 } };
  const ground = Array.from({ length: 23 }, (_, x) => Array.from({ length: 23 }, (_, z) =>
    ({ x: x + 7, y: 59, z: z - 11, b: 'minecraft:end_stone' }))).flat();
  const firstStep = new Error('Started leaving camp');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:diamond_sword', slot: 0 },
      { id: 'minecraft:bow', slot: 1 }, { id: 'minecraft:arrow', slot: 2, count: 32 }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'scan_blocks') return { matches: [
      { name: 'minecraft:bedrock', positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] },
    ] };
    if (name === 'go_to') {
      const [x, , z] = args.pos;
      assert.ok(Math.hypot(x, z) >= 13, `The route entered the fountain at ${args.pos}`);
      assert.ok(Math.hypot(x - camp[0], z - camp[2]) > Math.hypot(2, 3), 'Moved away from Mushroom');
      throw firstStep;
    }
    assert.fail(`Unexpected ${name}`);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { shootWhileFlying: true, campShelter: camp }),
    error => error === firstStep);
});

test('leaving an Enderman refuge keeps the full bucket out of the working slot', async () => {
  const { refillEndBucket } = await import('./expedition-dragon-fight.mjs');
  const full = { id: 'minecraft:water_bucket', slot: 1 };
  const empty = { id: 'minecraft:bucket', slot: 9 };
  const inventory = { selectedSlot: full.slot, slots: [full, empty] };
  const actions = [];
  assert.equal(await refillEndBucket(async (name, args) => { actions.push([name, args]); }, inventory), false);
  assert.deepEqual(actions, [['select_slot', { slot: 2 }]]);
});

test('dgrMYJ: circle the breath to striking distance instead of waiting outside it for a whole perch', async () => {
  const { perchApproach, breathBlocksWalk } = await import('./expedition-dragon-fight.mjs');
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const head = { center: [4.02, 64.13, 5.78] };
  const fountain = [0, 59, 0];
  const clouds = [{ pos: [6.3, 61, 7.1], radius: 5 }];
  const ground = [];
  for (let x = -12; x <= 19; x++) for (let z = -12; z <= 25; z++) {
    ground.push({ x, y: 60, z, b: 'minecraft:end_stone' });
  }
  let at = [7, 61, 13];
  const visited = [];
  for (let i = 0; i < 12 && Math.hypot(at[0], at[2]) > 3.5; i++) {
    const [x, y, z] = at;
    const player = { position: { x: x + 0.5, y, z: z + 0.5 } };
    const { target, waiting } = perchApproach(player, head, fountain, clouds, [19, 63, 3]);
    assert.ok(target && !waiting, 'the dragon is reachable on the other side');
    visited.push(at);
    at = dryWaypoint(ground, at, visited, target, 'elevation', new Set(), clouds, undefined, {
      hazardsUseBlockCenters: true, stayOutsideHazards: true,
    });
    assert.ok(at);
    assert.equal(breathBlocksWalk(player, at, clouds), false, 'each stride stays clear');
  }
  assert.ok(Math.hypot(at[0], at[2]) <= 3.5, JSON.stringify(visited));
});

test('a blocked perch approach lets the player stage on a safe flank', async () => {
  const { breathBlocksWalk, perchApproach } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: 22.557, y: 58, z: -7.5 } };
  const head = { center: [1.68, 63.39, -5.13] };
  const fountain = [0, 59, 0];
  const clouds = [{ pos: [2.06, 60, -0.52] }];
  assert.deepEqual(perchApproach(player, head, fountain, []), { target: [1, 61, -7], waiting: false });
  const flank = perchApproach(player, head, fountain, clouds);
  assert.ok(flank.waiting && flank.target);
  assert.equal(breathBlocksWalk(player, flank.target, clouds), false);
  const [x, y, z] = flank.target;
  const staged = { position: { x: x + 0.5, y, z: z + 0.5 } };
  assert.deepEqual(perchApproach(staged, head, fountain, clouds), { target: null, waiting: true });
});

test('reclaiming End water aims at the reachable source after the current drifts the player downstream', async () => {
  const { refillEndBucket } = await import('./expedition-dragon-fight.mjs');
  const sword = { id: 'minecraft:diamond_sword', slot: 0 };
  const empty = { id: 'minecraft:bucket', slot: 1 };
  const source = [36, 60, -6];
  const distant = [35, 60, -5];
  let player = { inWorld: true, inWater: true, position: { x: 38.64, y: 59, z: -9.59 } };
  let selectedSlot = 0;
  let slots = [sword, empty];
  let aim;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { selectedSlot, slots };
      case 'select_slot':
        selectedSlot = args.slot;
        return { mainHand: slots.find(stack => stack.slot === selectedSlot) };
      case 'scan_blocks':
        assert.equal(args.waterSourcesOnly, true);
        return { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [source, distant] }] };
      case 'move':
        assert.equal(args.forward, true);
        assert.ok(args.yaw > 0 && args.yaw < 45, 'swim back upstream');
        player = { ...player, position: { x: 38.05, y: 60, z: -8.3 } };
        return { completed: true };
      case 'look':
        aim = args;
        return {};
      case 'use_item':
        if (aim.pitch === 90) return { success: false, result: 'Fail' };
        assert.deepEqual(aim.at, source);
        slots = [sword, { id: 'minecraft:water_bucket', slot: 1 }];
        return { success: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await refillEndBucket(action, { selectedSlot, slots }), true);
  assert.equal(selectedSlot, sword.slot);
});

test('Xdg9Q2: regain footing on the pillar before scooping the landing water', async () => {
  const { refillEndBucket } = await import('./expedition-end-water.mjs');
  const source = [-14, 85, -43];
  const edge = { x: -14.17168, y: 85, z: -42.81132 };
  const pillar = { x: -13.5, y: 85, z: -42.5 };
  for (const landing of [pillar, edge]) {
    const bucket = { id: 'minecraft:bucket', slot: 0 };
    const stock = { selectedSlot: 6, slots: [bucket] };
    let position = edge;
    let strokes = 0;
    let scoops = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return stock;
        case 'select_slot': return { mainHand: bucket };
        case 'look': return args;
        case 'observe': return { inWorld: true, onGround: true, inWater: true, position, pitch: 90,
          crosshair: position === edge ? { type: 'miss' } : { type: 'block', pos: [-14, 84, -43] } };
        case 'scan_blocks': return { waterSourcesOnly: true,
          matches: [{ name: 'minecraft:water', positions: [source] }] };
        case 'get_blocks': return { cells: [{ x: -14, y: 84, z: -43, b: 'minecraft:obsidian' }] };
        case 'move':
          assert.ok(args.forward && args.yaw < -60 && args.yaw > -70);
          strokes++;
          position = landing;
          return { completed: true };
        case 'use_item':
          if (++scoops === 1) return { success: false };
          assert.equal(position, pillar, 'the current still has the player over empty space');
          stock.slots = [{ ...bucket, id: 'minecraft:water_bucket' }];
          return { success: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await refillEndBucket(action, stock), landing === pillar);
    assert.equal(strokes, 1);
    assert.equal(scoops, landing === pillar ? 2 : 1);
  }
});

test('an upstream hop that makes no progress gives control back to the fighter', async () => {
  const { refillEndBucket } = await import('./expedition-end-water.mjs');
  const bucket = { id: 'minecraft:bucket', slot: 0, count: 1 };
  const stock = { mainHand: bucket, selectedSlot: 0, slots: [bucket] };
  let hops = 0;
  const action = async name => {
    switch (name) {
      case 'get_inventory': return stock;
      case 'select_slot': return { mainHand: bucket };
      case 'observe': return { inWorld: true, inWater: true, position: { x: 0.5, y: 58, z: 0.5 } };
      case 'scan_blocks': return { waterSourcesOnly: true,
        matches: [{ name: 'minecraft:water', positions: [[0, 58, 5]] }] };
      case 'look': return {};
      case 'use_item': return { success: false };
      case 'move': hops++; return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await refillEndBucket(action, stock), false);
  assert.equal(hops, 1);
});

test('a fighter in the flooded fountain swims to dry footing before staging', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  // ufnkMA was stuck in the bedrock lip at full health after the Enderman left.
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: true, health: 20, food: 20,
    gameTime: 600, position: { x: 1.3, y: 60, z: 0.599 } };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const cells = [];
  for (let x = 1; x <= 4; x++) {
    cells.push({ x, y: 59, z: 0, b: 'minecraft:end_stone' },
      { x, y: 60, z: 0, b: x < 3 ? 'minecraft:water' : 'minecraft:bedrock' });
  }
  const leftRefuge = new Error('Swam out of the fountain');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'scan_blocks') return { matches: [
      { name: 'minecraft:bedrock', positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] },
    ] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') {
      assert.deepEqual(args.size, [13, 7, 13]);
      return { cells };
    }
    if (name === 'move') {
      assert.ok(args.forward && args.jump && args.yaw < -80 && args.yaw > -100);
      throw leftRefuge;
    }
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:diamond_sword', slot: 0 }] };
    if (name === 'look') return {};
    assert.fail(name);
  };
  await assert.rejects(fightEndDragon(action, () => {}), error => error === leftRefuge);
});

test('a water landing scoops its spent bucket back up even when a reserve bucket remains', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = { id: 'minecraft:diamond_sword', slot: 0 };
  const empty = { id: 'minecraft:bucket', slot: 2 };
  const reserve = { id: 'minecraft:water_bucket', slot: 5 };
  let slots = [sword, { id: 'minecraft:water_bucket', slot: 2 }, reserve];
  let selectedSlot = 0;
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  let step = 0;
  let scooped = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        step++;
        if (step === 1) return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 20, gameTime: 100, position: { x: 14.5, y: 61, z: 0.5 } };
        if (step === 2) {
          slots = [sword, empty, reserve];
          return { inWorld: true, dimension: 'minecraft:the_end', onGround: false, inWater: false, health: 20, food: 20, gameTime: 110, position: { x: 14.5, y: 74, z: 0.5 } };
        }
        return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: !scooped, health: 20, food: 20, gameTime: 130 + step, position: { x: 14.5, y: 61, z: 0.5 } };
      case 'get_inventory': return { selectedSlot, slots };
      case 'select_slot': selectedSlot = args.slot; return { mainHand: slots.find(s => s.slot === args.slot) };
      case 'look': return {};
      case 'use_item':
        assert.equal(selectedSlot, empty.slot);
        scooped = true;
        slots = [sword, { id: 'minecraft:water_bucket', slot: 2 }, reserve];
        return { success: true };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks':
        return { matches: args.blocks[0] === 'bedrock'
          ? [{ name: 'minecraft:bedrock', positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }]
          : [{ name: 'minecraft:end_portal', positions: [[0, 59, 1]] }] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await fightEndDragon(action, () => {}, { dragon: 'original', hits: 1 }, { nativeWaterLanding: true });
  assert.equal(scooped, true, 'Expected the spent MLG bucket to reclaim the landing water immediately');
  assert.notEqual(selectedSlot, 2, 'Keep full buckets out of the working slot after scooping');
});

test('leaving an Enderman refuge reclaims the water despite a reserve bucket and a neutral Enderman nearby', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = { id: 'minecraft:diamond_sword', slot: 0 };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  let selectedSlot = 0;
  let slots = [sword, { id: 'minecraft:water_bucket', slot: 1 }, { id: 'minecraft:water_bucket', slot: 4 }];
  let inWater = false;
  let step = 0;
  let reclaimed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        step++;
        if (step === 1) return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: false, health: 20, food: 20, gameTime: 100, position: { x: 8.5, y: 61, z: 0.5 }, threats: [] };
        if (step === 2) return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: false, health: 17, food: 20, gameTime: 105, position: { x: 8.5, y: 61, z: 0.5 }, events: ['damage from minecraft:enderman #77'], threats: [{ id: 77, type: 'minecraft:enderman', distance: 2 }] };
        if (step === 3) return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater: true, health: 20, food: 20, gameTime: 106, position: { x: 8.5, y: 61, z: 0.5 }, threats: [] };
        return { inWorld: true, dimension: 'minecraft:the_end', onGround: true, inWater, health: 20, food: 20, gameTime: 300 + step, position: { x: 8.5, y: 61, z: 0.5 }, threats: [{ id: 99, type: 'minecraft:enderman', distance: 4 }] };
      case 'get_inventory': return { selectedSlot, slots };
      case 'select_slot': selectedSlot = args.slot; return { mainHand: slots.find(s => s.slot === args.slot) };
      case 'look': return {};
      case 'use_item':
        if (!inWater) {
          inWater = true;
          slots = [sword, { id: 'minecraft:bucket', slot: 1 }, { id: 'minecraft:water_bucket', slot: 4 }];
        } else {
          reclaimed = true;
          inWater = false;
          slots = [sword, { id: 'minecraft:water_bucket', slot: 1 }, { id: 'minecraft:water_bucket', slot: 4 }];
        }
        return { success: true };
      case 'get_entities':
        return { entities: args.type === 'minecraft:ender_dragon' && step < 5
          ? [{ uuid: 'original', health: 10, perched: false, distance: 35, parts: [{ name: 'head', id: 1, center: [0, 75, 0] }] }] : [] };
      case 'scan_blocks':
        return { matches: args.blocks[0] === 'bedrock'
          ? [{ name: 'minecraft:bedrock', positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }]
          : step >= 5 ? [{ name: 'minecraft:end_portal', positions: [[0, 59, 1]] }] : [] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await fightEndDragon(action, () => {}, { dragon: 'original', hits: 1 }, { nativeWaterLanding: true });
  assert.equal(reclaimed, true, 'Expected refuge water to be scooped back up after refugeUntil');
});

test('planEndWaterWell selects a contained 2x2 End stone basin outside the fountain swoop zone', async () => {
  const { planEndWaterWell } = await import('./expedition-dragon-fight.mjs');
  const cells = [];
  for (let x = 18; x <= 26; x++) {
    for (let z = -4; z <= 4; z++) {
      cells.push({ x, y: 59, z, b: 'minecraft:end_stone' });
      cells.push({ x, y: 60, z, b: 'minecraft:end_stone' });
    }
  }
  const area = { origin: [18, 58, -4], size: [9, 6, 9], cells, stats: { unloadedChunks: 0 } };
  const plan = planEndWaterWell(area, [22, 61, 0], [0, 59, 0]);
  assert.ok(plan);
  assert.equal(plan.basin.length, 4);
  assert.equal(plan.diagonals.length, 2);
  assert.ok(plan.basin.every(([x, y, z]) => y === 60 && Math.hypot(x, z) >= 20));
});

test('returning home leaves an already-following Mushroom standing', async () => {
  const { recallEndCompanion } = await import('./expedition-dragon-fight.mjs');
  const dog = { id: 76, uuid: 'original', pos: [2, 63, 1], distance: 1, health: 12, sitting: false, sleeping: false };
  const action = async name => {
    if (name === 'get_entities') return { entities: [dog] };
    if (name === 'observe') return { inWorld: true, health: 20, position: { x: 1, y: 63, z: 1 } };
    assert.fail('Unexpected action on a following dog: ' + name);
  };
  const events = [];
  await recallEndCompanion(action, dog.uuid, dog.pos, async kind => events.push(kind));
  assert.deepEqual(events, ['camp_returned', 'recalled']);
});

test('dragonReadyFlanks rejects camp-overlapping flanks regardless of slope height (#814)', async () => {
  const { dragonReadyFlanks } = await import('./expedition-dragon-fight.mjs');
  const fountain = [0, 60, 0];
  const camp = [21, 61, 3];
  const startOnHill = { position: { x: 21.5, y: 65, z: 3.5 } };
  const flanks = dragonReadyFlanks(fountain, startOnHill, 13, camp);
  assert.ok(flanks.length >= 4);
  for (const [x, , z] of flanks) {
    assert.ok(Math.hypot(x + 0.5 - 21.5, z + 0.5 - 3.5) >= 14,
      `Flank ${[x, z]} overlaps End camp clearance`);
  }
});

test('taizQ9: a fighter recovering without refuge checks the approaching Enderman before stepping away', async t => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const enderman = { id: 1977, type: 'minecraft:enderman', pos: [34.76, 59.77, -8.73],
    distance: 7.8, hostile: true, lineOfSight: true };
  const sword = { id: 'minecraft:diamond_sword', slot: 6 };
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, food: 20, health: 0.383,
    position: { x: 36.91, y: 59, z: -16.19 }, gameTime: 15855, threats: [enderman], mainHand: sword };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const stock = { slots: [sword, { id: 'minecraft:bucket', slot: 0 }, { id: 'minecraft:cooked_beef', slot: 3, count: 8 }] };
  const floor = [34, 35, 36, 37, 38, 39].flatMap(x => [-19, -18, -17, -16, -15].map(z =>
    ({ x, y: 58, z, b: 'minecraft:end_stone' })));
  const distance = (x, z) => Math.hypot(x - enderman.pos[0], z - enderman.pos[2]);
  const retreat = new Error('Took a surveyed recovery step');
  const waited = new Error('Waited for another observation');
  for (const [name, threat, nearby, cells, expected] of [
    ['visible and hostile', enderman, enderman, floor, retreat],
    ['unknown visibility', { ...enderman, lineOfSight: undefined }, enderman, floor, waited],
    ['different hostile', enderman, { ...enderman, id: 2033 }, floor, waited],
    ['out of range', enderman, { ...enderman, distance: 10 }, floor, waited],
    ['no longer hostile', enderman, { ...enderman, hostile: false }, floor, waited],
    ['no verified footing', enderman, enderman, [], waited],
  ]) await t.test(name, async () => {
    let observations = 0;
    const action = async (name, args) => {
      if (name === 'observe') {
        if (++observations > 2) throw waited;
        return { ...player, threats: [threat] };
      }
      if (name === 'get_inventory') return stock;
      if (name === 'get_entities') return { entities: args.type === enderman.type ? [nearby] : [] };
      if (name === 'get_blocks') return { cells };
      if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
        positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
      if (name === 'go_to') {
        assert.equal(args.maxTicks, 18);
        assert.ok(distance(args.pos[0] + 0.5, args.pos[2] + 0.5) > distance(player.position.x, player.position.z));
        throw retreat;
      }
      assert.fail(name);
    };
    await assert.rejects(fightEndDragon(action, () => {}, {}, { nativeWaterLanding: true, shootWhileFlying: true }),
      error => error === expected);
  });
});

test('isDragonDescendingToPerch detects an inbound descending dragon (#454)', async () => {
  const { isDragonDescendingToPerch } = await import('./expedition-dragon-fight.mjs');
  const fountain = [0, 60, 0];
  const frame = (tick, center, perched = false) => ({
    tick,
    dragon: { uuid: 'd1', perched, parts: [{ name: 'head', center }] },
  });
  assert.equal(isDragonDescendingToPerch(frame(100, [20, 76, 0]), frame(110, [14, 72, 0]), fountain), true);
  assert.equal(isDragonDescendingToPerch(frame(100, [14, 72, 0]), frame(110, [20, 76, 0]), fountain), false);
  assert.equal(isDragonDescendingToPerch(frame(100, [20, 76, 0]), frame(110, [14, 72, 0], true), fountain), false);
  assert.equal(isDragonDescendingToPerch(frame(100, [40, 76, 0]), frame(110, [34, 72, 0]), fountain), false);
});

test('a fighter near the fountain shoots an outer-orbit dragon instead of idling (#823)', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const bow = { id: 'minecraft:bow', slot: 1 };
  const slots = [{ id: 'minecraft:iron_sword', slot: 0 }, bow, { id: 'minecraft:arrow', count: 16, slot: 9 }];
  const player = {
    inWorld: true, dimension: 'minecraft:the_end', onGround: true,
    mainHand: bow, health: 20, food: 20, pitch: 50, position: { x: 8.5, y: 62, z: 0.5 },
  };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 60, z]));
  const shotTaken = new Error('Took outer-orbit bow shot');
  let ticks = 0;
  const action = async (name, args) => {
    if (name === 'observe') return { ...player, gameTime: ++ticks * 20 };
    if (name === 'get_inventory') return { slots, mainHand: bow, selectedSlot: 1 };
    if (name === 'select_slot') return { mainHand: bow, selectedSlot: 1 };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 60, 0], [0, 61, 0], [0, 62, 0], ...rim] }] };
    if (name === 'get_entities') {
      if (args.type === 'minecraft:ender_dragon') {
        return { entities: [{ id: 1, uuid: 'd1', perched: false, health: 200, distance: 64,
          parts: [{ name: 'head', center: [64, 74, 0] }, { name: 'body', center: [66, 75, 0] }] }] };
      }
      return { entities: [] };
    }
    if (name === 'can_reach') return { error: 'unknown tool: can_reach' };
    if (name === 'look') return {};
    if (name === 'use_item') throw shotTaken;
    assert.fail(`Unexpected action: ${name}`);
  };
  await assert.rejects(
    fightEndDragon(action, () => {}, {}, { shootWhileFlying: true }),
    error => error === shotTaken,
  );
});

test('Y7KxBN: eat the baked potatoes in the pack once the hotbar meals are gone', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 11,
    food: 17, gameTime: 18_794, position: { x: 11.5, y: 61, z: 13.5 } };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const potatoes = { id: 'minecraft:baked_potato', count: 2, slot: 15 };
  const sword = { id: 'minecraft:diamond_sword', slot: 4, count: 1 };
  let moved = false;
  const eating = new Error('using the spare food');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [sword, potatoes], selectedSlot: 4 };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:bedrock',
      positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_container') return { slots: [{ section: 'player', slot: 15, invSlot: 15 }] };
    if (name === 'look') return {};
    if (name === 'click_slot') {
      assert.deepEqual(args, { slot: 15, action: 'swap', hotbar: 0 });
      moved = true;
      return {};
    }
    if (name === 'select_slot') {
      assert.ok(moved);
      assert.equal(args.slot, 0);
      return { mainHand: potatoes };
    }
    if (name === 'use_item') {
      assert.equal(args.ticks, 36);
      throw eating;
    }
    assert.fail(name);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { shootWhileFlying: true }), error => error === eating);
});

test('dgsx39 stays at bow range after two missed refills with arrows left', async () => {
  const { fightEndDragon } = await import('./expedition-dragon-fight.mjs');
  const sword = { id: 'minecraft:diamond_sword', slot: 6 };
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 18,
    position: { x: 0.5, y: 61, z: 10.5 }, gameTime: 9167, mainHand: sword, pitch: 26 };
  const slots = [sword, { id: 'minecraft:bucket', slot: 0, count: 2 },
    { id: 'minecraft:bow', slot: 7 }, { id: 'minecraft:arrow', slot: 2, count: 4 }];
  const dragon = { uuid: 'original', health: 112, perched: true,
    parts: [{ name: 'head', id: 101, center: [0.5, 63, 3.5] }] };
  const rim = [-1, 0, 1].flatMap(x => [-1, 0, 1].filter(z => x || z).map(z => [x, 59, z]));
  const cells = Array.from({ length: 23 }, (_, i) => Array.from({ length: 23 }, (_, j) =>
    ({ x: i - 11, y: 60, z: j - 1, b: 'minecraft:end_stone' }))).flat();
  let scans = 0;
  const done = new Error('Moved to bow range');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:ender_dragon' ? [dragon] : [] };
    if (name === 'scan_blocks') {
      if (args.blocks[0] === 'bedrock') return { matches: [{ name: 'minecraft:bedrock',
        positions: [[0, 59, 0], [0, 60, 0], [0, 61, 0], ...rim] }] };
      scans++;
      return { waterSourcesOnly: true, matches: [] };
    }
    if (name === 'get_blocks') return { cells };
    if (name === 'look') return {};
    if (name === 'go_to') {
      if (scans === 1) { player.gameTime += 80; return {}; }
      assert.equal(scans, 2);
      assert.ok(args.pos[2] > 10, 'Closed on the perch with empty buckets');
      throw done;
    }
    assert.fail(name);
  };
  await assert.rejects(fightEndDragon(action, () => {}, {}, { nativeWaterLanding: true, shootWhileFlying: true }),
    error => error === done);
});

test('zXCNd2: climb the dry side of the fountain before jumping over its bedrock lip', async () => {
  const { recallAndExitEnd } = await import('./expedition-dragon-fight.mjs');
  const player = { inWorld: true, dimension: 'minecraft:the_end', onGround: true, health: 20, food: 18,
    position: { x: 4.72, y: 60, z: 2.5 }, threats: [] };
  const dog = { uuid: 'original', distance: 1, pos: [5, 60, 2], health: 12, sitting: false };
  const cells = [[4, 59, 2], [4, 59, 1], [4, 60, 0], [4, 60, -1], [4, 61, -2], [3, 61, -2]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:end_stone' }));
  for (const z of [-1, 0, 1]) cells.push({ x: 3, y: 62, z, b: 'minecraft:bedrock' });
  const steps = [];
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: [dog] };
    if (name === 'get_blocks') return { cells };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [4, 62, -2]);
      steps.push('climb');
      player.position = { x: 4.5, y: 62, z: -1.5 };
      dog.pos = [4, 62, -2];
      return { arrived: true, position: Object.values(player.position) };
    }
    if (name === 'move') {
      assert.equal(player.position.y, 62, 'Do not jump into the side of the fountain');
      assert.ok(args.forward && args.jump && args.yaw > 0 && args.yaw < 90);
      steps.push('jump');
      player.dimension = 'minecraft:overworld';
      return { completed: true };
    }
    assert.fail(name);
  };
  await recallAndExitEnd(action, dog.uuid, dog.pos, [[2, 62, 1], [2, 62, -1]], () => {});
  assert.deepEqual(steps, ['climb', 'jump']);
});

test('rJWdwl: take the original dog a spare meal during safe flight time and verify health', async () => {
  const { createEndCampCare } = await import('./expedition-dragon-fight.mjs');
  const player = { inWorld: true, dimension: 'minecraft:the_end', position: { x: 5.5, y: 63, z: 1.5 },
    onGround: true, food: 20, health: 20, gameTime: 5330, threats: [], pitch: 0 };
  const dragon = { pos: [40, 76, 1], distance: 37, perched: false };
  const dog = { id: 7, uuid: 'original', pos: [7.3, 63, 2.4], distance: 2.1, health: 2 };
  const events = [];
  let meat = 8;
  let target = 7;
  let healed = true;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { id: target } };
      case 'get_entities':
        assert.equal(args.type, 'mushroom_yorkie:mushroom_yorkie');
        return { entities: [{ ...dog, uuid: 'not-ours', id: 4 }, { ...dog }] };
      case 'get_inventory': {
        const stack = { slot: 2, id: 'minecraft:cooked_beef', count: meat };
        return { slots: [stack], mainHand: stack };
      }
      case 'look': return { yaw: 0, pitch: 0 };
      case 'interact_entity':
        assert.equal(args.entityId, 7);
        meat--;
        if (healed) dog.health += 4;
        return { success: true };
      default: throw new Error(name);
    }
  };
  const care = createEndCampCare(action, 'original', [7, 63, 1], async (...event) => events.push(event));
  assert.equal(await care(player, dragon, []), true);
  assert.equal(meat, 7);
  assert.equal(dog.health, 6);
  assert.deepEqual(events, [['companion_meal', { before: 2, after: 6 }]]);
  player.gameTime += 500;
  assert.equal(await care(player, dragon, []), false);
  assert.equal(meat, 7);
  dog.health = 2;
  target = 4;
  player.gameTime += 500;
  await care(player, dragon, []);
  assert.equal(meat, 7, 'never spend a meal on another target');
  target = 7;
  healed = false;
  player.gameTime += 500;
  await care(player, dragon, []);
  assert.equal(events.length, 1, 'a consumed portion alone is not proof of care');
  await care(player, dragon, []);
  assert.equal(meat, 6, 'do not spend a second portion immediately');
});

test('End camp care yields to live threats and stays away from a healthy or missing dog', async () => {
  const { createEndCampCare } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: 2.3, y: 64, z: -15.8 }, onGround: true,
    gameTime: 5330, health: 20, food: 20, threats: [] };
  const dragon = { pos: [30, 76, -25], distance: 32, perched: false };
  const camp = [7, 63, 1];
  const reject = async name => assert.fail(name);
  for (const args of [
    [player, { ...dragon, perched: true }, []],
    [player, { ...dragon, distance: 14 }, []],
    [player, { ...dragon, pos: [7, 74, 2] }, []],
    [{ ...player, health: 6 }, dragon, []],
    [{ ...player, inWater: true }, dragon, []],
    [{ ...player, threats: [{ distance: 4 }] }, dragon, []],
    [player, dragon, [{ pos: [7, 63, 1], radius: 5 }]],
  ]) assert.equal(await createEndCampCare(reject, 'original', camp, reject)(...args), false);
  for (const dog of [{ uuid: 'other', health: 2 }, { uuid: 'original', health: 0 }, { uuid: 'original', health: 12 }]) {
    const action = async name => {
      assert.equal(name, 'get_entities');
      return { entities: [{ ...dog, pos: [7, 63, 2], distance: 18.9 }] };
    };
    assert.equal(await createEndCampCare(action, 'original', camp, reject)(player, dragon, []), false);
  }
});

test('rJWdwl: return on surveyed dry stone only while flight leaves time to feed', async () => {
  const { createEndCampCare } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: -4.5, y: 63, z: 1.6 }, onGround: true, health: 20, gameTime: 5722 };
  const dragon = { distance: 40, pos: [-33, 88, -2], perched: false };
  const shelter = [7, 63, 1];
  const dog = { uuid: 'original', pos: [7.3, 63, 2.4], distance: 11.9, health: 2 };
  const cells = [];
  for (let x = -16; x <= 6; x++) for (let z = -10; z <= 12; z++) {
    cells.push({ x, y: 62, z, b: 'minecraft:end_stone' });
  }
  let count = 8;
  let volume = { cells };
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [dog] };
      case 'get_inventory': return { slots: [{ id: 'minecraft:cooked_beef', count }] };
      case 'get_blocks': return volume;
      case 'go_to': moves.push(args); return { arrived: true };
      default: throw new Error(name);
    }
  };
  const rescue = createEndCampCare(action, 'original', shelter, assert.fail);
  assert.equal(await rescue(player, dragon, []), true);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].maxTicks, 35);
  assert.ok(moves[0].pos[0] > -5 && moves[0].pos[0] < 6);
  assert.equal(await rescue(player, { ...dragon, distance: 12 }, []), false);
  count = 1;
  assert.equal(await rescue(player, dragon, []), false);
  player.gameTime += 100;
  count = 8;
  volume = { cells, stats: { unloadedChunks: 1 } };
  assert.equal(await rescue(player, dragon, []), false);
  player.gameTime += 100;
  volume = { cells: [] };
  assert.equal(await rescue(player, dragon, []), false);
  assert.equal(moves.length, 1);
});

test('DfpJqy: at a 3.18-block crosshair miss walk around the low wall before offering a meal', async () => {
  const { createEndCampCare } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: 5.5, y: 63, z: 0.63 }, onGround: true, health: 20, gameTime: 15145 };
  const dragon = { distance: 32, pos: [29, 80, -12], perched: false };
  const dog = { uuid: 'original', pos: [6.08, 63, 3.75], distance: 3.18, health: 2 };
  const cells = [];
  for (let x = -5; x <= 16; x++) for (let z = -11; z <= 11; z++) {
    cells.push({ x, y: 62, z, b: 'minecraft:end_stone' });
  }
  for (const [x, z] of [[6, 0], [7, 0], [5, 1], [8, 1], [6, 2], [8, 2], [7, 3]]) {
    cells.push({ x, y: 63, z, b: 'minecraft:cobblestone' });
  }
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [dog] };
      case 'get_inventory': return { slots: [{ id: 'minecraft:cooked_beef', count: 11 }] };
      case 'get_blocks': return { cells };
      case 'go_to': moves.push(args.pos); return { arrived: true };
      default: throw new Error('Premature interaction: ' + name);
    }
  };
  const care = createEndCampCare(action, 'original', [7, 63, 1], assert.fail);
  assert.equal(await care(player, dragon, []), true);
  assert.equal(moves.length, 1);
  assert.ok(moves[0][0] <= 5 && moves[0][2] >= 0, 'stay outside the occupied block');
  assert.equal(await care(player, dragon, [{ pos: [5.5, 63, 1.5], radius: 3 }]), false);
  assert.equal(moves.length, 1, 'check the flight path again before taking the next step');
});

test('DfpJqy: refresh a partial walk with real progress and allow more than four short turns', async () => {
  const { createEndCampCare } = await import('./expedition-dragon-fight.mjs');
  const player = { position: { x: -4.5, y: 63, z: 1.5 }, onGround: true, health: 20, gameTime: 9249 };
  const dragon = { distance: 40, pos: [-27, 85, -20], perched: false };
  const dog = { uuid: 'original', pos: [7.3, 63, 2.4], distance: 11.83, health: 2 };
  const cells = [];
  for (let x = -16; x <= 14; x++) for (let z = -10; z <= 12; z++) {
    cells.push({ x, y: 62, z, b: 'minecraft:end_stone' });
  }
  let walks = 0;
  let progress = true;
  const action = async name => {
    switch (name) {
      case 'get_entities': return { entities: [dog] };
      case 'get_inventory': return { slots: [{ id: 'minecraft:cooked_beef', count: 4 }] };
      case 'get_blocks': return { cells };
      case 'go_to':
        walks++;
        if (progress) player.position.x += 1;
        return { arrived: false, position: [player.position.x, 63, 1.5] };
      default: throw new Error(name);
    }
  };
  const care = createEndCampCare(action, 'original', [7, 63, 1], assert.fail);
  for (let i = 0; i < 6; i++) {
    player.gameTime += 20;
    dog.distance = Math.hypot(player.position.x - dog.pos[0], 0.9);
    if (i === 5) progress = false;
    assert.equal(await care(player, dragon, []), true);
  }
  assert.equal(walks, 6);
  player.gameTime += 20;
  assert.equal(await care(player, dragon, []), false, 'a stalled walk still backs off');
});
