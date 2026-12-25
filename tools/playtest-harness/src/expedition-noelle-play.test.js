const assert = require('node:assert/strict');
const test = require('node:test');

const load = () => import('./expedition-noelle-play.mjs');
const UUID = '11111111-2222-3333-4444-555555555555';

function world({ follows = true, leavesStay = false } = {}) {
  const state = { player: [0, 64, 0], dog: [2, 64, 0], sitting: false, walks: [] };
  const action = async (name, args) => {
    if (name === 'observe') {
      const [x, y, z] = state.player;
      return { inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y, z: z + 0.5 } };
    }
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'set_reflexes') {
      Object.assign(state.reflexes ??= { autoDefend: true, chargeRanged: true }, args);
      return state.reflexes;
    }
    if (name === 'get_blocks') {
      const [cx, y, cz] = args.center;
      const cells = [];
      for (let x = cx - 22; x <= cx + 25; x++) {
        for (let z = cz - 3; z <= cz + 3; z++) cells.push({ x, y: y - 1, z, b: 'minecraft:grass_block' });
      }
      return { cells, stats: { unloadedChunks: 0 } };
    }
    if (name === 'go_to') {
      state.walks.push(args.pos);
      state.player = args.pos;
      if (!state.sitting && follows) state.dog = [args.pos[0] + 2, args.pos[1], args.pos[2]];
      if (state.sitting && leavesStay) state.dog = [state.dog[0] + 5, state.dog[1], state.dog[2]];
      return { arrived: true };
    }
    if (name === 'get_entities' && args.type === 'minecraft:sheep') {
      return { entities: [{ uuid: 'cupcake', name: 'Cupcake', pos: [-4.5, 64, -3.5] }] };
    }
    if (name === 'get_entities') {
      const distance = Math.hypot(...state.dog.map((v, i) => v - state.player[i]));
      return { entities: [{ uuid: UUID, pos: state.dog, distance, sitting: state.sitting }] };
    }
    throw new Error(`unexpected ${name}`);
  };
  const helpers = {
    pet: async () => { state.sitting = !state.sitting; state.pets = (state.pets ?? 0) + 1; return true; },
    stay: async () => { state.sitting = true; return true; },
    feed: async () => { state.feeds = (state.feeds ?? 0) + 1; return true; },
    wait: async () => {},
    rand: () => 0.3,
  };
  return { state, action, helpers };
}

test('every Noelle profile ends with Mushroom following to the next spot', async () => {
  const { playLikeNoelle, NOELLE_PROFILES } = await load();
  for (const profile of NOELLE_PROFILES) {
    const { state, action, helpers } = world();
    assert.equal(await playLikeNoelle(action, UUID, [0, 64, 0], profile, helpers), true, profile);
    assert.equal(state.sitting, false, `${profile} leaves Mushroom standing`);
  }
});

test('3paEV7: stop charging archers before the first zigzag leg, so play never leaves the grass for a skeleton', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [-432, 75, 144];
  state.player = home;
  state.dog = [-431, 75, 141];
  const charging = [];
  await playLikeNoelle((name, args) => {
    if (name === 'go_to') charging.push(state.reflexes?.chargeRanged ?? true);
    return action(name, args);
  }, UUID, home, 'zigzag-run', helpers);
  assert.ok(charging.length >= 6);
  assert.ok(charging.every(on => on === false));
  assert.equal(state.reflexes.autoDefend, true, 'still hits back at whatever reaches the player');
});

test('command spam presses ten times and stands Mushroom back up', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  await playLikeNoelle(action, UUID, [0, 64, 0], 'command-spam', helpers);
  assert.equal(state.pets, 10);
});

test('a missed sit cue in rising water brings both back to dry ground before retrying', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  const home = [0.5, 53, 0.5];
  const swimmer = [1.25, 54.17, 1.08];
  let sweptIntoWater = false;
  let regrouped = false;
  const pet = helpers.pet;
  helpers.pet = async () => {
    if (regrouped) return pet();
    state.player = [1.7043, 53, 0.2867];
    state.dog = swimmer;
    sweptIntoWater = true;
    return false;
  };
  helpers.regroup = async (position, options) => {
    assert.deepEqual(position, swimmer);
    assert.deepEqual(options, { waitForBank: true });
    sweptIntoWater = false;
    regrouped = true;
    state.player = [0, 53, 0];
    state.dog = [1.06, 53, 0.99];
    return true;
  };
  const live = async (name, args) => {
    if (name === 'observe' && sweptIntoWater) {
      const [x, y, z] = state.player;
      return { inWorld: true, onGround: true, inWater: true, health: 20, position: { x, y, z } };
    }
    return action(name, args);
  };

  await playLikeNoelle(live, UUID, home, 'command-spam', helpers);
  assert.equal(regrouped, true);
  assert.equal(state.pets, 10);
});

test('command spam gets back within reach after a missed cue before moving on', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [-543.5, 86, 112.5];
  state.player = home;
  state.dog = [-541.5, 86, 113.56];
  const pet = helpers.pet;
  const presses = [];
  const progress = [];
  action.reportObjectiveProgress = (profile, count) => progress.push([profile, count]);
  helpers.pet = async options => {
    presses.push(options);
    if (presses.length === 1) {
      state.dog = [-543.24, 86, 121.44];
      return false;
    }
    const gap = Math.hypot(...state.dog.map((axis, i) => axis - state.player[i]));
    if (gap > 4.2) {
      if (options.inPlace) return false;
      state.player = [-543.5, 86, 119.5];
    }
    return pet();
  };
  await playLikeNoelle(action, UUID, home, 'command-spam', helpers);
  assert.deepEqual(presses.slice(0, 3).map(press => press.inPlace), [false, false, true]);
  assert.ok(presses.every(press => press.confirmSitChange));
  assert.deepEqual(progress, Array.from({ length: 10 }, (_, i) => ['command-spam', i + 1]));
  assert.equal(state.sitting, false);
});

test('the pet marathon approaches Mushroom, and retries only unconfirmed pats', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const events = [];
  const presses = [];
  action.reportObjectiveProgress = (...event) => events.push(event);
  const pet = helpers.pet;
  helpers.pet = async (options) => {
    presses.push(options);
    return presses.length === 3 ? false : pet();
  };
  await playLikeNoelle(action, UUID, [0, 64, 0], 'pet-marathon', helpers);
  assert.deepEqual(presses.slice(0, 5).map(press => press.inPlace), [false, true, true, false, true]);
  assert.ok(presses.every(press => press.confirmSitChange));
  assert.deepEqual(events, Array.from({ length: 20 }, (_, i) => ['pet-marathon', i + 1]));
  assert.equal(state.sitting, false);
});

test('the pet marathon fails before walking on when Mushroom accepts zero pats', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const events = [];
  action.reportObjectiveProgress = (...event) => events.push(event);
  let presses = 0;
  helpers.pet = async () => { presses++; return false; };
  await assert.rejects(playLikeNoelle(action, UUID, [0, 64, 0], 'pet-marathon', helpers), /0 of 20 pats/);
  assert.equal(presses, 5);
  assert.deepEqual(events, []);
  assert.deepEqual(state.walks, []);
});

test('uIpLvJ: the pet marathon resumes at the sixth pat after the zombie clears', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  state.player = [0, 87, 0];
  state.dog = [1, 87, -0.31];
  const progress = [];
  const distances = [2.5, 3.4, 3.7, 3.9, 4];
  let blocked = false;
  let sample = 0;
  const skill = async (name, args) => {
    const result = await action(name, args);
    if (name !== 'observe' || !blocked) return result;
    const distance = distances[sample++];
    if (distance === undefined) blocked = false;
    return { ...result, threats: blocked
      ? [{ id: 407, type: 'minecraft:zombie', distance, lineOfSight: true }]
      : [] };
  };
  skill.reportObjectiveProgress = (profile, count) => progress.push(count);
  const pet = helpers.pet;
  let interrupted = false;
  let attemptedDuringCombat = 0;
  helpers.pet = async options => {
    if (!interrupted && state.pets === 5) {
      interrupted = blocked = true;
      return false;
    }
    if (blocked) { attemptedDuringCombat++; return false; }
    if (state.pets === 5) assert.equal(options.inPlace, false, 'approach Mushroom again after the interruption');
    return pet();
  };
  assert.equal(await playLikeNoelle(skill, UUID, [0, 87, 0], 'pet-marathon', helpers), true);
  assert.equal(sample, distances.length + 1);
  assert.equal(attemptedDuringCombat, 0);
  assert.deepEqual(progress, Array.from({ length: 20 }, (_, i) => i + 1));
});

test('a fresh mineshaft scent cannot take the player away from planned pats', async () => {
  const { playLikeNoelle } = await load();
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const { action, state, helpers } = world();
  state.player = [16, 78, -48];
  state.dog = [18, 78, -48];
  // v1qUI1 began here and chased a lead away before Mushroom accepted a single pat.
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 1037,
    position: { x: 16.5, y: 78, z: -47.5 } };
  let detours = 0;
  const follow = createScentFollower({
    now: () => 10_000,
    readNotice: async () => ({ at: 9_900, target: 'structure.mushroom_yorkie.mineshaft' }),
    action: async () => ({ entities: [{ uuid: UUID, health: 12, pos: [20.83, 78, -45.17],
      sitting: false, sleeping: false }] }),
    followMoving: async () => { detours++; return { player, fallback: false }; },
    report: () => {},
  });
  const pet = helpers.pet;
  helpers.pet = async () => {
    await follow(player, UUID);
    return pet();
  };
  await playLikeNoelle(action, UUID, [16, 78, -48], 'pet-marathon', helpers);
  assert.equal(detours, 0);
  assert.equal(state.pets, 20);
});

test('stay-wander walks 40 blocks out and fails when Mushroom leaves his stay spot', async () => {
  const { playLikeNoelle } = await load();
  const ok = world();
  await playLikeNoelle(ok.action, UUID, [0, 64, 0], 'stay-wander', ok.helpers);
  assert.ok(ok.state.walks.some(([x]) => x >= 40));
  const bad = world({ leavesStay: true });
  await assert.rejects(playLikeNoelle(bad.action, UUID, [0, 64, 0], 'stay-wander', bad.helpers), /left his stay spot/);
});

test('yFyz3P: stay-wander walks back to the seat along the dry route it took out', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [0, 44, 0];
  const seat = [0.50, 44, -0.12];
  const dry = new Set(Array.from({ length: 8 }, (_, z) => `0,44,${-z}`));
  for (let z = -2; z >= -6; z--) dry.add(`-1,44,${z}`);
  for (let x = 1; x <= 10; x++) {
    const y = x >= 4 && x <= 8 ? 46 : x === 3 || x === 9 ? 45 : 44;
    dry.add(`${x},${y},-7`);
  }
  for (let x = 10; x <= 40; x++) dry.add(`${x},44,-8`);
  const cells = [...dry].map(tile => {
    const [x, y, z] = tile.split(',').map(Number);
    return { x, y: y - 1, z, b: 'minecraft:grass_block' };
  });
  cells.push(...[[13, 44, 7], [27, 44, -7], [40, 44, 7], [0, 47, -3]].map(([x, y, z]) => (
    { x, y, z, b: 'minecraft:water' }
  )));
  state.player = home;
  state.dog = seat;
  let descended = false;
  let aboveLanding = false;
  const play = async (name, args) => {
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'observe' && aboveLanding) {
      return { inWorld: true, onGround: true, health: 20, position: { x: 9.3, y: 46, z: -6.5 } };
    }
    if (name === 'move' && aboveLanding) {
      aboveLanding = false;
      descended = true;
      return;
    }
    if (name === 'go_to' && args.pos[0] === 0 && state.player[0] === 0
        && Math.min(args.pos[2], state.player[2]) <= -3 && Math.max(args.pos[2], state.player[2]) >= -3) {
      return { arrived: false, reason: 'interrupted: swimming up for air' };
    }
    if (name === 'go_to' && state.sitting && !dry.has(String(args.pos))) {
      state.player = args.pos[0] === 13 ? [14.19, 63.07, 6.82] : [10.79, 63, 5.46];
      return { arrived: false, position: state.player, reason: 'drop of more than 3 blocks ahead, stopped' };
    }
    if (name === 'go_to' && state.sitting && String(args.pos) === String(home) && Math.floor(state.player[1]) === 63) {
      return { arrived: false, position: state.player, reason: 'drop of more than 3 blocks ahead, stopped' };
    }
    if (name === 'go_to' && !state.sitting && !dry.has(String(args.pos))) {
      state.player = [12.57, 45.95, 7.27];
      return { arrived: true, position: state.player };
    }
    if (name === 'get_entities' && Math.hypot(...state.dog.map((axis, i) => axis - state.player[i])) > args.radius) {
      return { entities: [] };
    }
    const result = await action(name, args);
    if (name === 'go_to' && !state.sitting && String(args.pos) === '9,45,-7') {
      aboveLanding = true;
      return { arrived: false, position: [9.3, 46, -6.5], reason: 'landed at y 46 on top of 9,45,-7 instead of in it' };
    }
    return result;
  };
  const pet = helpers.pet;
  let excursion;
  helpers.pet = async options => {
    excursion = [...state.walks];
    return pet(options);
  };
  await playLikeNoelle(play, UUID, home, 'stay-wander', helpers);
  const outward = [home, ...excursion.slice(0, excursion.length / 2)];
  assert.ok(Math.hypot(outward.at(-1)[0], outward.at(-1)[2]) >= 40);
  assert.deepEqual(excursion.slice(excursion.length / 2), outward.slice(0, -1).reverse());
  assert.ok(outward.some(([x, , z], i) => i > 0
    && Math.hypot(x - outward[i - 1][0], z - outward[i - 1][2]) > 1));
  assert.ok(state.walks.every(step => dry.has(String(step))));
  assert.ok(state.walks.length > excursion.length);
  assert.equal(descended, true);
  assert.equal(state.sitting, false);
});

test('0igC8q: closing the gap after a missed stay cue lets Noelle retry it once', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const position = [-1.86, 118, -2.53];
  state.player = [0, 118, 0];
  state.dog = position;
  let cueCount = 0;
  const approached = [];
  helpers.stay = async () => { cueCount++; return false; };
  const pet = helpers.pet;
  helpers.pet = async options => {
    assert.equal(cueCount, 1);
    assert.deepEqual(options, { inPlace: false, confirmSitChange: true });
    approached.push({ pos: state.dog, sitting: state.sitting });
    state.player = state.dog;
    return pet();
  };
  const withVitals = async (name, args) => {
    const result = await action(name, args);
    if (name === 'get_entities') {
      for (const dog of result.entities) Object.assign(dog, { health: 12, sleeping: false });
    }
    return result;
  };
  assert.equal(await playLikeNoelle(withVitals, UUID, [0, 118, 0], 'stay-wander', helpers), true);
  assert.deepEqual(approached, [{ pos: position, sitting: false }, { pos: position, sitting: true }]);
  assert.equal(cueCount, 1);
});

test('Noelle counts only confirmed meals and pats before running off together', async () => {
  const { playLikeNoelle } = await load();
  for (const missed of ['feed', 'pet', 'follow', undefined]) {
    const { state, action, helpers } = world();
    const progress = [];
    action.reportObjectiveProgress = (activity, finished) => progress.push([activity, finished]);
    const { pet, feed } = helpers;
    helpers.feed = async () => !(missed === 'feed' && state.feeds === 1) && feed();
    helpers.pet = async options => {
      assert.equal(options.confirmSitChange, true);
      const cue = state.sitting ? 'follow' : 'pet';
      if (state.feeds === 2 && missed === cue) return false;
      return pet(options);
    };
    const play = playLikeNoelle(action, UUID, [0, 64, 0], 'feed-spam', helpers);
    if (missed) {
      await assert.rejects(play, /round 2/);
      assert.deepEqual(progress, [['feed-spam', 1]]);
      assert.equal(state.walks.length, 0);
    } else {
      assert.equal(await play, true);
      assert.equal(state.feeds, 3);
      assert.equal(state.pets, 6);
      assert.deepEqual(progress, [1, 2, 3].map(count => ['feed-spam', count]));
      assert.equal(state.sitting, false);
    }
  }
});

test('a pat blocked by another animal is retried from a clear spot (ycdLRx)', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  const { pet } = helpers;
  const tried = [];
  helpers.pet = async options => {
    tried.push(options.inPlace);
    if (options.inPlace && !state.sitting && state.feeds === 2 && tried.filter(Boolean).length) return false;
    return pet(options);
  };
  assert.equal(await playLikeNoelle(action, UUID, [0, 64, 0], 'feed-spam', helpers), true);
  assert.ok(tried.includes(false));
});

test('a follow cue blocked by a sheep is called again after a beat (l1DCNn)', async () => {
  const { playLikeNoelle } = await load();
  const { action, helpers } = world();
  const { pet } = helpers;
  let calls = 0;
  helpers.pet = async options => {
    if (options.confirmSitChange && !options.inPlace && ++calls < 3) return false;
    return pet(options);
  };
  assert.equal(await playLikeNoelle(action, UUID, [0, 64, 0], 'stay-wander', helpers), true);
  assert.ok(calls >= 3);
});

test('every single cue gets the same patience: clear spot, a beat, and asking again', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  const { pet } = helpers;
  let blocked = 0;
  // The sheep stays in the way for the in-place pat and the first clear-spot try, then wanders off.
  helpers.pet = async options => {
    if (!state.sitting && state.feeds === 1 && blocked < 2) { blocked++; return false; }
    return pet(options);
  };
  assert.equal(await playLikeNoelle(action, UUID, [0, 64, 0], 'feed-spam', helpers), true);
  assert.equal(blocked, 2);
});

test('a Mushroom who does not follow fails the run', async () => {
  const { playLikeNoelle } = await load();
  const { action, helpers } = world({ follows: false });
  await assert.rejects(playLikeNoelle(action, UUID, [0, 64, 0], 'feed-spam', helpers), /did not follow/);
});

test('1nSRTb: resume the interrupted pond waypoint after the ranged threat clears', async () => {
  const { playLikeNoelle } = await load();
  const home = [0, 76, 0];
  const approach = [16, 76, 0];
  const pillager = { id: 426, type: 'minecraft:pillager', distance: 12, health: 24, lineOfSight: true };
  for (const clears of [true, false]) {
    const { action, state, helpers } = world();
    state.player = home;
    state.dog = [-2.21, 76, -2.55];
    const attempts = [];
    let combat = false;
    let samples = 0;
    const skill = async (name, args) => {
      if (name === 'go_to') {
        attempts.push(args.pos);
        if (attempts.length === 1) {
          combat = true;
          state.player = [8.16, 76, 0.5];
          return { arrived: false, reason: 'interrupted: committed to minecraft:pillager', ticks: 30,
            position: state.player, player: { threats: [pillager] } };
        }
        assert.equal(combat, false, 'movement must wait until the pillager is out of sight');
      }
      if (name === 'observe' && combat) {
        assert.deepEqual(attempts, [approach]);
        if (clears && ++samples === 2) combat = false;
        return { ...await action(name, args), threats: [{ ...pillager, lineOfSight: combat }] };
      }
      return action(name, args);
    };
    if (clears) {
      assert.equal(await playLikeNoelle(skill, UUID, home, 'pond-swim', helpers), true);
      assert.deepEqual(attempts.slice(0, 3), [approach, approach, [21, 76, 0]]);
    } else {
      await assert.rejects(playLikeNoelle(skill, UUID, home, 'pond-swim', helpers), /could not reach the far bank/);
      assert.deepEqual(attempts, [approach]);
    }
  }
});

test('g3SaAD: after a hit in the pond, keep swimming away from the archer', async () => {
  const { playLikeNoelle } = await load();
  const home = [-224, 98, -176];
  const center = [-203, 98, -176];
  const shooter = { id: 526, type: 'minecraft:pillager', distance: 10.2, lineOfSight: true };
  for (const mode of ['away', 'toward', 'crossfire', 'dry', 'hidden', 'lost', 'hit again']) {
    const { action, state, helpers } = world();
    state.player = home;
    let attempts = 0;
    const skill = async (name, args) => {
      if (name === 'go_to' && args.pos[0] === center[0] && state.walks.some(([x]) => x === -196)) {
        assert.deepEqual(args.pos, center);
        if (++attempts === 1 || mode === 'hit again') {
          assert.ok(attempts <= 2, 'no endless retries under fire');
          return { arrived: false, reason: 'interrupted: took damage from unknown (fall, projectile or effect) (health 15.0)' };
        }
      }
      if (attempts === 1 && name === 'observe') {
        return { inWorld: true, inWater: mode !== 'dry', health: 15, position: { x: -200.05, y: 97.58, z: -175.38 },
          threats: mode === 'crossfire' ? [shooter, { ...shooter, id: 527 }] : [{ ...shooter, lineOfSight: mode !== 'hidden' }] };
      }
      if (attempts === 1 && name === 'get_entities' && !args.type) {
        const behind = [-189.95, 98, -177.95];
        const ahead = [-210, 98, -176];
        return { entities: [{ id: 526, pos: mode === 'toward' ? ahead : mode === 'lost' ? null : behind },
          { id: 527, pos: ahead }] };
      }
      return action(name, args);
    };
    const play = playLikeNoelle(skill, UUID, home, 'pond-swim', helpers);
    if (mode === 'away') {
      assert.equal(await play, true);
      assert.deepEqual(state.walks.slice(3, 6), [center, [-209, 98, -176], home]);
    } else {
      await assert.rejects(play, /could not return to the home bank/);
    }
    assert.equal(attempts, ['away', 'hit again'].includes(mode) ? 2 : 1, mode);
  }
});

test('Me3EDC: finish the swim after repeated defense without restarting the wait budget', async () => {
  const { playLikeNoelle } = await load();
  const home = [-48, 135, 64];
  const crossings = [[-22.79, 135, 64.65], [-26.34, 134.57, 65.92]];
  for (const clears of [true, false]) {
    const { action, helpers, state } = world();
    state.player = home;
    let interruptions = 0;
    let checks = 0;
    const swim = async (name, args) => {
      if (name === 'go_to' && args.pos[0] === -27 && state.walks.some(([x]) => x === -20)) {
        if (interruptions < crossings.length) {
          state.player = crossings[interruptions++];
          return { arrived: false, reason: 'interrupted: committed to minecraft:witch', position: state.player };
        }
        assert.ok(clears, 'stay in defense while the witch can see Noelle');
      }
      if (name === 'observe' && interruptions && state.player[0] > -27) {
        checks++;
        const visible = interruptions > 1 && (!clears || checks < 3);
        return { ...await action(name, args), inWater: true,
          threats: [{ type: 'minecraft:witch', id: 180, lineOfSight: visible }] };
      }
      return action(name, args);
    };
    const play = playLikeNoelle(swim, UUID, home, 'pond-swim', helpers);
    if (clears) assert.equal(await play, true);
    else await assert.rejects(play, /could not return to the home bank/);
    assert.equal(interruptions, 2);
    assert.equal(checks, clears ? 3 : 30);
  }
});

test('a companion who stops closing the gap is regrouped before retrying the same play destination', async () => {
  const { playLikeNoelle } = await load();
  const home = [0, 71, 0];
  const destination = [12, 71, -6];
  const stationary = [12.8, 71, -13.93];
  const traces = [
    [[stationary, 8.78], [stationary, 8.61], [stationary, 8.61]],
    [[[12.39, 71, -20.09], 14.1], [[12.39, 71, -20.09], 14.1], [[12.39, 71, -20.09], 14.1]],
  ];
  for (const trace of traces) {
    const { action, state, helpers } = world();
    state.player = home;
    state.dog = [2, home[1], 0];
    const visits = [];
    const regroups = [];
    let samples = 0;
    helpers.regroup = async position => {
      regroups.push({ position, samples });
      state.player = position;
      return { uuid: UUID, distance: 1.61 };
    };
    const skill = async (name, args) => {
      if (name === 'get_entities' && args.type === 'minecraft:sheep') {
        return { entities: [{ uuid: 'cupcake', name: 'Cupcake', pos: [-4.5, home[1], -3.5] }] };
      }
      if (name === 'go_to' && String(args.pos) === String(destination)) visits.push(args.pos);
      if (name === 'get_entities' && visits.length === 1) {
        const [pos, distance] = trace[Math.min(samples++, trace.length - 1)];
        return { entities: [{ uuid: UUID, pos, distance, health: 12, sitting: false, sleeping: false }] };
      }
      return action(name, args);
    };
    assert.equal(await playLikeNoelle(skill, UUID, home, 'sheep-chase', helpers), true);
    assert.deepEqual(regroups, [{ position: trace.at(-1)[0], samples: 3 }]);
    assert.deepEqual(visits, [destination, destination]);
    assert.deepEqual(state.player, destination);
  }
});

test('739cGU: the chase follows the original Cupcake as she moves and counts successful legs', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [240, 80, 512];
  state.player = home;
  state.dog = [242, 80, 512];
  const route = [];
  const events = [];
  let sightings = 0;
  helpers.log = line => route.push(line);
  const walks = [];
  const looks = [];
  const skill = async (name, args) => {
    if (name === 'get_entities' && args.type === 'minecraft:sheep') {
      const pos = sightings++ === 0 ? [235.5, 80, 508.5] : [243.17, 80, 512.5];
      const sheep = { id: 256, uuid: 'cupcake', name: 'Cupcake', pos, health: 8, lineOfSight: sightings !== 4 };
      return { entities: sightings === 1 ? [sheep] : [
        { id: 257, uuid: 'another-sheep', name: 'Cupcake', pos: [100, 80, 100] }, sheep,
      ] };
    }
    if (name === 'look') {
      looks.push([sightings, args.entityId]);
      return {};
    }
    if (name === 'go_to') {
      walks.push(args.pos);
      if (walks.length === 2) return { arrived: false };
    }
    return action(name, args);
  };
  skill.reportObjectiveProgress = (...event) => events.push(event);
  assert.equal(await playLikeNoelle(skill, UUID, home, 'sheep-chase', helpers), true);
  assert.deepEqual(walks.slice(0, 2), [[238, 80, 508], [245, 80, 515]]);
  assert.equal(sightings, 7);
  assert.deepEqual(looks, [1, 2, 3, 5, 6, 7].map(turn => [turn, 256]));
  assert.deepEqual(events, Array.from({ length: 6 }, (_, i) => ['sheep-chase', i + 1]));
  assert.match(route.join('\n'), /6 of 7/);
});

test('zQjiut: run sideways to keep Cupcake in view on clear ground, but walk around a gap', async () => {
  const { playLikeNoelle, circlePoints } = await load();
  const { state, action, helpers } = world();
  state.player = [6, 64, 0];
  const legs = circlePoints([0, 64, 0], 3, 6, 1);
  const movements = [];
  const scored = [];
  let turn = -1;
  let yaw;
  const play = async (name, args) => {
    if (name === 'get_entities' && args.type === 'minecraft:sheep') {
      turn++;
      return { entities: [{ id: 238, uuid: 'cupcake', name: 'Cupcake', pos: [0.5, 64, 0.5], health: 8 }] };
    }
    if (name === 'look') {
      yaw = args.yaw ?? Math.atan2(state.player[0], -state.player[2]) * 180 / Math.PI;
      return { yaw, pitch: 18 };
    }
    if (name === 'observe') return { ...await action(name, args), yaw, pitch: 18 };
    if (name === 'get_blocks') {
      const cells = [];
      for (let x = -8; x <= 8; x++) for (let z = -8; z <= 8; z++) {
        if (turn !== 2 || x !== 0 || z !== 3) cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
      }
      return { cells, stats: { unloadedChunks: 0 } };
    }
    if (name === 'move') {
      const [x, , z] = state.player;
      const heading = (args.yaw ?? yaw) * Math.PI / 180;
      const sideways = Number(!!args.left) - Number(!!args.right);
      const distance = sideways * args.ticks * 0.215;
      assert.equal(Math.abs(sideways), 1);
      assert.ok(!args.forward && !args.back && !args.jump);
      assert.ok((x * Math.sin(heading) - z * Math.cos(heading)) / Math.hypot(x, z) > 0.65, JSON.stringify({x, z, yaw, turn}));
      movements.push(turn);
      // One interrupted input does not complete a leg. The normal walker has to finish it.
      if (turn !== 4) state.player = [x + distance * Math.cos(heading), 64, z + distance * Math.sin(heading)];
      return {};
    }
    return action(name, args);
  };
  play.reportObjectiveProgress = (_, n) => {
    const [x, , z] = state.player;
    assert.ok(Math.hypot(legs[n - 1][0] - x, legs[n - 1][2] - z) <= 1);
    scored.push(n);
  };
  assert.equal(await playLikeNoelle(play, UUID, [0, 64, 0], 'sheep-chase', helpers), true);
  assert.deepEqual(scored, [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(movements, [1, 3, 4, 5, 6]);
  assert.deepEqual(state.walks.slice(0, 3), [legs[0], legs[2], legs[4]]);
});

test('the sheep chase fails if Cupcake was never seen or no chase waypoint was reached', async () => {
  const { playLikeNoelle } = await load();
  const { action, helpers } = world();
  const lostSheep = (name, args) => args?.type === 'minecraft:sheep' ? undefined : action(name, args);
  const blockedPath = (name, args) => name === 'go_to' ? { arrived: false } : action(name, args);
  await assert.rejects(playLikeNoelle(lostSheep, UUID, [0, 64, 0], 'sheep-chase', helpers), /no waypoint/);
  await assert.rejects(playLikeNoelle(blockedPath, UUID, [0, 64, 0], 'sheep-chase', helpers), /no waypoint/);
});

test('jp2E3O: do not chase Cupcake over the edge or count a turn above empty air', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  const home = [0, 74, -240];
  state.player = home;
  state.dog = [2, 74, -240];
  const scored = [];
  const play = async (name, args) => {
    if (name === 'get_entities' && args.type === 'minecraft:sheep') {
      return { entities: [{ uuid: 'cupcake', name: 'Cupcake', pos: [-12.64, 74, -254.75] }] };
    }
    if (name === 'get_blocks') {
      const result = await action(name, args);
      result.cells = result.cells.filter(c => c.z >= -256);
      return result;
    }
    if (name === 'go_to') assert.ok(args.pos[2] >= -256, 'ran off the edge at ' + args.pos);
    return action(name, args);
  };
  play.reportObjectiveProgress = (_, n) => scored.push(n);
  assert.equal(await playLikeNoelle(play, UUID, home, 'sheep-chase', helpers), true);
  assert.deepEqual(scored, [1, 2, 3, 4, 5]);
});

test('an elevated chase waypoint outside the survey does not send Noelle off the ledge', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  state.player = [458, 87, 33];
  state.dog = [458, 87, 33];
  const scored = [];
  const skill = async (name, args) => {
    if (name === 'get_entities' && args.type === 'minecraft:sheep') {
      return { entities: [{ uuid: 'cupcake', name: 'Cupcake', pos: [442, 89, 43] }] };
    }
    if (name === 'get_blocks') return { cells: [{ x: 458, y: 86, z: 33, b: 'minecraft:jungle_leaves' }],
      origin: [450, 83, 25], size: [17, 9, 17], stats: { unloadedChunks: 0 } };
    return action(name, args);
  };
  skill.reportObjectiveProgress = (...event) => scored.push(event);
  await assert.rejects(playLikeNoelle(skill, UUID, [448, 89, 48], 'sheep-chase', helpers), /no waypoint/);
  assert.deepEqual(state.walks, []);
  assert.deepEqual(scored, []);
});

test('3mKdyW: let the retreat finish together instead of walking back into the patrol', async () => {
  const { playLikeNoelle } = await load();
  const { action, helpers, state } = world();
  let walks = 0, checks = 0, follows = 0;
  const skill = async (name, args) => {
    if (name === 'go_to') {
      assert.equal(++walks, 1);
      return { arrived: false, reason: 'interrupted: retreating from a nearby threat' };
    }
    if (walks && name === 'observe') {
      checks++;
      state.player = [-checks, 64, 0];
      state.dog = [2 - checks, 64, 0];
      const threats = checks === 4 ? [{ type: 'minecraft:pillager', lineOfSight: true, distance: 15.9 }] : [];
      return { ...await action(name, args), health: 8, threats };
    }
    if (walks && name === 'get_entities') {
      assert.ok(checks >= 6);
      follows++;
    }
    return action(name, args);
  };
  assert.ok(await playLikeNoelle(skill, UUID, [0, 64, 0], 'pet-marathon', helpers));
  assert.equal(state.pets, 20);
  assert.equal(follows, 2);
});

test('3mKdyW: a retreat cannot stand in for safety, movement, or Mushroom following', async () => {
  const { playLikeNoelle } = await load();
  for (const blocked of ['patrol', 'stationary', 'alone']) {
    const { action, helpers, state } = world();
    let fleeing = false;
    const skill = async (name, args) => {
      if (name === 'go_to') {
        fleeing = true;
        if (blocked !== 'stationary') state.player = [-12, 64, 0];
        if (blocked !== 'alone') state.dog = state.player;
        return { arrived: false, reason: 'interrupted: retreating from a nearby threat' };
      }
      if (fleeing && name === 'observe') {
        const threats = blocked === 'patrol' ? [{ type: 'minecraft:pillager', distance: 10, lineOfSight: true }] : [];
        return { ...await action(name, args), threats };
      }
      return action(name, args);
    };
    await assert.rejects(playLikeNoelle(skill, UUID, [0, 64, 0], 'pet-marathon', helpers),
      blocked === 'alone' ? /did not follow/ : /get clear of danger/);
  }
});

test('3mKdyW: getting away from danger does not complete a fixed circle waypoint', async () => {
  const { playLikeNoelle } = await load();
  const { action, helpers, state } = world();
  const skill = async (name, args) => {
    if (name !== 'go_to') return action(name, args);
    state.player[0] -= 4;
    return { arrived: false, reason: 'interrupted: retreating from a nearby threat' };
  };
  await assert.rejects(playLikeNoelle(skill, UUID, [0, 64, 0], 'circle-run', helpers), /Reached no circle waypoint/);
});

test('a blocked next play spot uses a surveyed dry route with Mushroom', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const destination = [12, 64, -6];
  const cells = [];
  for (let x = 0; x <= 6; x++) {
    for (let z = -2; z <= 2; z++) cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
  }
  let surveys = 0;
  const skill = async (name, args) => {
    if (name === 'go_to' && String(args.pos) === String(destination)) {
      return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped' };
    }
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: state.player[0] + 0.5, y: state.player[1], z: state.player[2] + 0.5 } };
    if (name === 'get_blocks') {
      surveys++;
      return { cells, stats: { unloadedChunks: 0 } };
    }
    return action(name, args);
  };
  assert.equal(await playLikeNoelle(skill, UUID, [0, 64, 0], 'feed-spam', helpers), true);
  assert.equal(surveys, 1);
  assert.ok(state.walks.every(([x, y, z]) => x >= 0 && x <= 6 && y === 64 && Math.abs(z) <= 2));
  assert.ok(Math.hypot(state.player[0], state.player[2]) >= 3);
  assert.ok(Math.hypot(...state.dog.map((v, i) => v - state.player[i])) <= 8);
});

for (const startY of [86, 87]) test(`Noelle surveys steps from Y=${startY} to a higher play spot`, async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  state.player = [457, startY, 30];
  state.dog = [457.68, startY, 30.62];
  const home = [448, 88, 48];
  helpers.rand = () => 0.7;
  const footing = [[457, startY - 1, 30], [458, 86, 30], [458, 86, 31],
    ...[32, 33, 34, 35, 36].map(z => [458, 87, z])];
  const moves = [];
  const skill = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: state.player[0] + 0.5, y: state.player[1], z: state.player[2] + 0.5 } };
    if (name === 'get_blocks') return { cells: footing.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' })),
      stats: { unloadedChunks: 0 } };
    if (name === 'go_to') {
      assert.ok(footing.some(([x, y, z]) => String(args.pos) === String([x, y + 1, z])),
        'A blind walk would try the uphill destination instead of its surveyed stairs');
      moves.push(args.pos);
    }
    return action(name, args);
  };
  assert.equal(await playLikeNoelle(skill, UUID, home, 'feed-spam', helpers), true);
  assert.deepEqual(moves.slice(0, 3), [[458, 87, 30], [458, 87, 31], [458, 88, 32]]);
  assert.equal(state.player[1], 88);
});

test('look back at the original Mushroom while waiting for him to cross the pond (CyjDYH)', async () => {
  const { cameAlong } = await load();
  const crossing = [
    { id: 1, distance: 12, lineOfSight: false },
    { id: 2, distance: 6, pos: [21, 63, 0] },
    { id: 2, distance: 4, pos: [23, 63, 0] },
    { id: 2, distance: 2, pos: [26, 64, 0] },
  ];
  const looks = [];
  const action = async (name, args) => {
    if (name === 'look') {
      looks.push(args.entityId);
      return null; // A missed glance cannot confirm arrival.
    }
    assert.equal(name, 'get_entities');
    return { entities: [{ uuid: 'another', id: 8, health: 12, distance: 1, pos: [28, 64, 0] },
      { uuid: UUID, health: 12, ...crossing.shift() }] };
  };
  assert.ok(await cameAlong(action, UUID, {
    seconds: 4, wait: async () => {}, atDestination: ([x]) => x >= 25,
  }));
  assert.deepEqual(looks, [2, 2, 2]);
  assert.equal(crossing.length, 0);
});

test('pond-swim crosses the pond and hide and seek zigzags away', async () => {
  const { playLikeNoelle } = await load();
  const pond = world();
  await playLikeNoelle(pond.action, UUID, [0, 64, 0], 'pond-swim', pond.helpers);
  assert.ok(pond.state.walks.some(([x]) => x === 21));
  const zig = world();
  await playLikeNoelle(zig.action, UUID, [0, 64, 0], 'zigzag-run', zig.helpers);
  assert.deepEqual(zig.state.walks, [
    [5, 64, 7], [10, 64, -7], [15, 64, 7], [20, 64, -7], [25, 64, 7], [30, 64, -7], [0, 64, 0],
    [12, 64, -6],
  ]);
});

test('zfafzV: wait for Mushroom to find Noelle before running home from hide and seek', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const gaps = [9.9, 8.81, 7.79, 3.8, 5, 3.9, 2];
  const play = async (name, args) => {
    if (state.walks.length === 6) {
      if (name === 'get_entities' && args.type === 'mushroom_yorkie:mushroom_yorkie' && gaps.length) {
        return { entities: [{ uuid: UUID, distance: gaps.shift(), health: 12 }] };
      }
      if (name === 'go_to') assert.deepEqual(gaps, [], 'Let Mushroom close the gap and stay close');
    }
    return action(name, args);
  };
  assert.ok(await playLikeNoelle(play, UUID, [0, 64, 0], 'zigzag-run', helpers));
  assert.deepEqual(state.walks[6], [0, 64, 0]);
});

test('j79KVE: call Mushroom back with food when he circles away from the finish', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const food = { id: 'minecraft:mutton', count: 6, slot: 3 };
  const gaps = [11.91, 10.53, 6.33, 10.39, 10.39];
  let shown = 0;
  let close = 0;
  const play = async (name, args) => {
    if (state.walks.length === 6) {
      if (name === 'get_entities') {
        const distance = shown ? 3 : gaps.shift() ?? 10.39;
        if (shown) close++;
        return { entities: [{ uuid: UUID, pos: [30 + distance, 64, -7], distance, health: 12 }] };
      }
      if (name === 'get_inventory') return { slots: [food], selectedSlot: shown ? food.slot : 0, mainHand: shown ? food : undefined };
      if (name === 'select_slot') {
        assert.equal(args.slot, food.slot);
        assert.equal(gaps.length, 0, 'give Mushroom a chance to come back on his own');
        shown++;
        return { mainHand: food, selectedSlot: food.slot, slots: [food] };
      }
      if (name === 'go_to') assert.equal(close, 2, 'wait for two close sightings before going home');
    }
    return action(name, args);
  };
  assert.ok(await playLikeNoelle(play, UUID, [0, 64, 0], 'zigzag-run', helpers));
  assert.equal(shown, 1);
});

test('RDu2v1: meet Mushroom at the water’s edge before running all the way home', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [-32, 78, -80];
  let returning = false;
  let caughtUp = false;
  helpers.wait = async () => {
    if (!returning || caughtUp) return;
    assert.ok(state.player[0] < -14 && state.player[0] > -20, 'wait on dry ground close to the pond');
    state.dog = [-15.2, 78, -80];
    caughtUp = true;
  };
  const play = async (name, args) => {
    if (name === 'go_to' && args.pos[0] === home[0]) {
      assert.ok(caughtUp, 'do not leave the dog on the other side of the pond');
    }
    const result = await action(name, args);
    if (name === 'go_to' && args.pos[0] === -4) returning = true;
    if (returning && !caughtUp) state.dog = [-4.92, 78, -76.78];
    return result;
  };
  assert.equal(await playLikeNoelle(play, UUID, home, 'pond-swim', helpers), true);
  assert.ok(caughtUp);
  assert.deepEqual(state.walks.at(-2), home);
});

test('hgCp9C: Noelle waits for Mushroom to reach each bank before walking on', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  let reachedFarBank = false;
  let reachedHomeBank = false;
  const play = async (name, args) => {
    if (name !== 'go_to') return action(name, args);
    const x = args.pos[0];
    if (x === 0) assert.equal(reachedFarBank, true, 'wait on the far bank before returning');
    if (x === 12) assert.equal(reachedHomeBank, true, 'wait on the home bank before leaving');
    const result = await action(name, args);
    if (x === 28) state.dog = [24.89, 64, -6.11];
    if (x === 0) state.dog = [18.5, 64, 0];
    return result;
  };
  helpers.wait = async () => {
    if (state.player[0] === 28) {
      reachedFarBank = true;
      state.dog = [25.5, 64, -6.11];
    }
    if (state.player[0] === 0) {
      reachedHomeBank = true;
      state.dog = [7, 64, 0];
    }
  };
  assert.equal(await playLikeNoelle(play, UUID, [0, 64, 0], 'pond-swim', helpers), true);
});

const pondStalls = [
  { trial: 'h8toUP', scentStop: [78.18, 71.12, 174.18], gaps: [13.9, 13.86, 13.86],
    meeting: [77, 71, 170], bankVisits: 1 },
  { trial: 'G0xlOQ', scentStop: [71.29, 71.18, 173.51], gaps: [13.73, 13.81, 13.81],
    meeting: [71, 71, 171], bankVisits: 2 },
];

test('UPEBNu: Noelle recalls Mushroom from the dry bank before walking back', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [-32, 87, 0];
  const farBank = [-4, 87, 0];
  const stalled = [-9.61, 87, -8.56];
  const food = { id: 'minecraft:mutton', count: 6, slot: 3 };
  const inventory = () => ({ slots: [food], selectedSlot: slot, mainHand: slot === food.slot ? food : undefined });
  let slot = 0;
  let recalled = false;
  helpers.regroup = async () => assert.fail('Mushroom can be recalled before leaving the bank');
  helpers.wait = async () => {
    if (String(state.player) === String(farBank)) {
      if (slot !== food.slot) return;
      state.dog = [-6, 87, 0];
      recalled = true;
    }
  };
  const play = async (name, args) => {
    if (name === 'get_inventory') return inventory();
    if (name === 'select_slot') {
      slot = args.slot;
      return inventory();
    }
    const result = await action(name, args);
    if (name === 'go_to' && String(args.pos) === String(farBank) && !recalled) state.dog = stalled;
    if (name === 'get_entities') result.entities[0].health = 12;
    return result;
  };
  assert.equal(await playLikeNoelle(play, UUID, home, 'pond-swim', helpers), true);
  assert.equal(recalled, true);
});

for (const stall of pondStalls) test(`${stall.trial}: Noelle leads stalled Mushroom away with food`, async () => {
  const { scentStop, gaps, meeting, bankVisits } = stall;
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [48, 71, 160];
  const center = [69, 71, 160];
  const farBank = [76, 71, 160];
  const food = { id: 'minecraft:mutton', count: 6, slot: 3 };
  const meetings = [];
  let samples = 0;
  let visits = 0;
  let slot = 0;
  const inventory = () => ({ slots: [food], selectedSlot: slot, mainHand: slot === food.slot ? food : undefined });
  helpers.regroup = async position => {
    meetings.push(position);
    assert.ok(samples >= gaps.length);
    state.player = meeting;
    return true;
  };
  const play = async (name, args) => {
    if (name === 'get_inventory') return inventory();
    if (name === 'select_slot') {
      slot = args.slot;
      return inventory();
    }
    if (name === 'get_entities' && visits === 1 && !meetings.length) {
      const distance = gaps[Math.min(samples++, gaps.length - 1)];
      return { entities: [{ uuid: UUID, pos: scentStop, distance, health: 12, sitting: false, sleeping: false }] };
    }
    if (name === 'go_to' && meetings.length) {
      assert.deepEqual(meetings, [scentStop]);
      assert.equal(slot, food.slot, 'show Mushroom the mutton before walking away');
      if (args.pos[0] === home[0]) {
        assert.deepEqual(state.walks.at(-2), center, 'the swim back still goes through the pond');
        assert.deepEqual(state.player, [63, 71, 160], 'meet on the dry bank first');
      }
    }
    const result = await action(name, args);
    if (name === 'go_to' && args.pos[0] === farBank[0] && ++visits === 1) state.dog = scentStop;
    if (name === 'observe') result.health = 20;
    return result;
  };
  assert.equal(await playLikeNoelle(play, UUID, home, 'pond-swim', helpers), true);
  assert.equal(visits, bankVisits);
});

test('pond-swim stops at a crossing waypoint the player could not reach', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const blocked = (name, args) => {
    if (name === 'go_to' && args.pos[0] === 21) return { arrived: false, reason: 'no route' };
    return action(name, args);
  };
  await assert.rejects(playLikeNoelle(blocked, UUID, [0, 64, 0], 'pond-swim', helpers),
    /Noelle could not reach the far bank/);
  assert.deepEqual(state.walks, [[16, 64, 0]]);
});

test('hide and seek cannot pass after skipping an unfinished zigzag leg', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const attempted = [];
  const blockedSecondLeg = (name, args) => {
    if (name === 'go_to') {
      attempted.push(args.pos);
      if (attempted.length === 2) return { arrived: false, reason: 'timed out' };
    }
    return action(name, args);
  };
  await assert.rejects(playLikeNoelle(blockedSecondLeg, UUID, [0, 64, 0], 'zigzag-run', helpers), /zigzag leg 2/);
  assert.deepEqual(attempted, [[5, 64, 7], [10, 64, -7]]);
  assert.deepEqual(state.player, [5, 64, 7]);
});

test('bOHZbS: landing at spawn preserves the start of both laps', async () => {
  const { circlePoints, playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [0, 134, 0];
  state.player = home;
  state.dog = [2, 134, 0];
  let airborne = true;
  const play = async (name, args) => {
    const result = await action(name, args);
    if (name === 'observe' && airborne) {
      result.onGround = false;
      airborne = false;
    }
    return result;
  };
  await playLikeNoelle(play, UUID, home, 'circle-run', helpers);
  assert.deepEqual(state.walks.slice(0, 17), circlePoints(home));
});

test('WGZK6d, pwiM9x: watch the original Mushroom at each turn and wait together at both lap finishes', async () => {
  const { circlePoints, playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [0, 64, 0];
  const laps = circlePoints(home);
  const looks = [];
  const play = async (name, args) => {
    if (name === 'look') {
      assert.deepEqual(args, { entityId: 21 });
      looks.push(state.walks.length);
      return;
    }
    const result = await action(name, args);
    if (name === 'get_entities' && result.entities[0]?.uuid === UUID) {
      Object.assign(result.entities[0], { id: 21, health: 12, lineOfSight: true });
      result.entities.unshift({ uuid: 'another-dog', id: 11, distance: 1, health: 12 });
    }
    return result;
  };
  assert.equal(await playLikeNoelle(play, UUID, home, 'circle-run', helpers), true);
  assert.deepEqual(state.walks.slice(0, laps.length), laps);
  assert.deepEqual(looks.filter(steps => steps <= laps.length), [
    ...laps.slice(0, 9).map((_, turn) => turn), 9, 9,
    ...laps.slice(9).map((_, turn) => turn + 9), 17, 17,
  ]);
});

test('circle run records only waypoints reached on its planned laps', async () => {
  const { circlePoints, playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const events = [];
  let walks = 0;
  const skill = async (name, args) => {
    if (name === 'go_to') {
      walks++;
      if (walks === 3) return { arrived: false };
      if (walks === 5) return { arrived: false, reason: 'interrupted: regrouped with Mushroom',
        position: state.player };
    }
    return action(name, args);
  };
  skill.reportObjectiveProgress = (...event) => events.push(event);
  const home = [0, 64, 0];
  await playLikeNoelle(skill, UUID, home, 'circle-run', helpers);
  assert.equal(walks, circlePoints(home).length + 2);
  assert.deepEqual(state.walks[3], circlePoints(home)[4]);
  assert.deepEqual(events, Array.from({ length: circlePoints(home).length - 1 }, (_, i) => ['circle-run', i + 1]));
});

test('running across the middle and back cannot stand in for circling Mushroom', async () => {
  const { circlePoints, playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [0, 64, 0];
  const turns = circlePoints(home);
  let index = 0;
  const diameters = async (name, args) => {
    if (name === 'go_to' && index < turns.length && turns[index++][2] !== home[2]) return { arrived: false };
    return action(name, args);
  };
  await assert.rejects(playLikeNoelle(diameters, UUID, home, 'circle-run', helpers), /two laps/);
  assert.deepEqual(state.walks.at(-1), [12, 64, -6]);
});

test('UEvWpT: after regrouping below the laps, leave by the surveyed play route without awarding two laps', async () => {
  const { circlePoints, playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const home = [64, 71, 48];
  state.player = home;
  const laps = circlePoints(home);
  const reunion = [92, 67, 71];
  const dog = [91.78, 67, 71.87];
  const corridor = Array.from({ length: 8 }, (_, i) => [91, 67, 71 - i]);
  const cells = [reunion, ...corridor].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:grass_block' }));
  cells.push(...[66, 67, 68].map(z => ({ x: 91, y: 69, z, b: 'minecraft:spruce_leaves' })));
  const scored = [];
  let attempts = 0;
  const play = async (name, args) => {
    if (name === 'get_blocks' && attempts >= 4) {
      assert.deepEqual(args.center, reunion);
      return { cells, stats: { unloadedChunks: 0 } };
    }
    if (name === 'go_to') {
      const attempt = attempts++;
      if (attempt < 4) assert.deepEqual(args.pos, laps[attempt]);
      if (attempt === 3) {
        state.player = reunion;
        state.dog = dog;
        return { arrived: false, reason: 'interrupted: regrouped with Mushroom', position: [92.26, 67, 71.38] };
      }
      if (attempt > 3) assert.deepEqual(args.pos, corridor[attempt - 4], 'Follow the dry corridor out of the spruce');
    }
    return action(name, args);
  };
  play.reportObjectiveProgress = (...event) => scored.push(event);
  await assert.rejects(playLikeNoelle(play, UUID, home, 'circle-run', helpers), /two laps/);
  assert.deepEqual(state.player, corridor.at(-1));
  assert.deepEqual(scored, [1, 2, 3].map(count => ['circle-run', count]));
});

test('FPTQqh: the next play spot opens the gap from a visible creeper', async () => {
  const { circlePoints, playLikeNoelle } = await load();
  const { state, action, helpers } = world({ follows: false });
  const home = [448, 97, 640];
  const next = [460, 97, 634];
  const player = [454.25, 97, 640.07];
  const creeper = { id: 357, type: 'minecraft:creeper', pos: [461.53, 97, 641.53],
    distance: 7.58, lineOfSight: true };
  const laps = circlePoints(home);
  state.player = home;
  state.dog = [448.35, 97, 639.37];
  const cells = [];
  for (let x = 446; x <= 462; x++) {
    for (let z = 632; z <= 648; z++) cells.push({ x, y: 96, z, b: 'minecraft:grass_block' });
  }
  const handoff = [];
  let lapSteps = 0;
  const play = async (name, args) => {
    if (name === 'observe' && lapSteps === laps.length && handoff.length === 0) {
      const [x, y, z] = player;
      return { inWorld: true, onGround: true, position: { x, y, z }, threats: [creeper] };
    }
    if (name === 'get_entities' && args.type === creeper.type) return { entities: [creeper] };
    if (name === 'get_blocks' && lapSteps === laps.length) return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'go_to') {
      if (lapSteps < laps.length) {
        assert.deepEqual(args.pos, laps[lapSteps++]);
        return action(name, args);
      }
      assert.notDeepEqual(args.pos, next, 'Do not walk toward the creeper and trigger the flee reflex at four blocks');
      const [x, y, z] = args.pos;
      handoff.push([x + 0.5, y, z + 0.5]);
    }
    return action(name, args);
  };
  assert.equal(await playLikeNoelle(play, UUID, home, 'circle-run', helpers), true);
  assert.ok(handoff.length >= 3);
  const gap = pos => Math.hypot(...pos.map((axis, i) => axis - creeper.pos[i]));
  assert.ok(handoff.every((pos, i) => gap(pos) > gap(i ? handoff[i - 1] : player)));
});

test('Noelle waits for two close readings with Mushroom after the last lap', async () => {
  const { playLikeNoelle } = await load();
  const { action, helpers } = world();
  const destination = [12, 64, -6];
  const gaps = [9.2, 7.92, 9.2, 6, 3.5];
  let atDestination = false;
  let samples = 0;
  const observed = async (name, args) => {
    if (name === 'go_to') atDestination = String(args.pos) === String(destination);
    if (name === 'get_entities' && atDestination) {
      const distance = gaps[samples++];
      assert.ok(Number.isFinite(distance), 'The two close samples should complete the run');
      return { entities: [{ uuid: UUID, distance, health: 12 }] };
    }
    return action(name, args);
  };
  assert.equal(await playLikeNoelle(observed, UUID, [0, 64, 0], 'circle-run', helpers), true);
  assert.equal(samples, gaps.length);
});

test('Noelle meets Mushroom when retrying the last spot still separates them', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const next = [12, 64, -6];
  const meeting = [12, 64, 3];
  const regroups = [];
  let visits = 0;
  let reunited = false;
  helpers.regroup = async position => {
    regroups.push(position);
    reunited = visits === 2;
    state.player = meeting;
    return true;
  };
  const observed = async (name, args) => {
    if (name === 'go_to' && String(args.pos) === String(next)) visits++;
    if (name === 'get_entities' && visits) {
      return { entities: [{ uuid: UUID, pos: meeting, distance: reunited ? 1.2 : 9.3,
        health: 12, sitting: false, sleeping: false }] };
    }
    return action(name, args);
  };
  assert.equal(await playLikeNoelle(observed, UUID, [0, 64, 0], 'circle-run', helpers), true);
  assert.equal(visits, 2);
  assert.deepEqual(regroups, [meeting, meeting]);
  assert.deepEqual(state.player, meeting);
});

test('Hcad3d: after going back for Mushroom, show him food before retrying the next spot', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const start = [0, 72, 37];
  const next = [12, 72, 43];
  const scentWait = [1.41, 72, 40.54];
  const caughtUp = [5.79, 72, 41.81];
  const mutton = { id: 'minecraft:mutton', count: 6, slot: 3 };
  const events = [];
  const gaps = [14.08, 10.97, 10.97, 10.97];
  let visits = 0;
  let slot = 0;
  state.player = start;
  helpers.rand = () => 0.75;
  helpers.regroup = async position => {
    assert.deepEqual(position, scentWait);
    state.player = caughtUp;
    events.push('regrouped');
    return true;
  };
  const inventory = () => ({ slots: [mutton], selectedSlot: slot, mainHand: slot === 3 ? mutton : undefined });
  const replay = async (name, args) => {
    if (name === 'get_inventory') return inventory();
    if (name === 'select_slot') {
      slot = args.slot;
      events.push('showed mutton');
      return inventory();
    }
    if (name === 'go_to' && String(args.pos) === String(next)) {
      visits++;
      events.push('walked to next spot');
      if (visits === 2) assert.equal(slot, 3, 'Mushroom should see the food before the player walks away again');
    }
    if (name === 'get_entities' && visits === 1) {
      return { entities: [{ uuid: UUID, pos: scentWait, distance: gaps.shift(), health: 12,
        sitting: false, sleeping: false }] };
    }
    return action(name, args);
  };
  assert.equal(await playLikeNoelle(replay, UUID, start, 'zigzag-run', helpers), true);
  assert.deepEqual(events, ['walked to next spot', 'regrouped', 'showed mutton', 'walked to next spot']);
});

test('circle points loop back to where they started', async () => {
  const { circlePoints } = await load();
  const points = circlePoints([0, 64, 0], 6, 8, 2);
  assert.equal(points.length, 17);
  assert.deepEqual(points[0], points.at(-1));
});

test('lULsPY: stay on the sunny play trail when a spider is eight blocks below', async () => {
  const { playLikeNoelle } = await load();
  for (const [timeOfDay, height, turn] of [[1202, 56, false], [14_000, 56, true], [1202, 64, true]]) {
    const { state, action, helpers } = world();
    const spider = { id: 398, type: 'minecraft:spider', pos: [17.5, height, 0.5], hostile: true };
    const scout = async (name, args) => {
      if (name === 'get_entities' && !args.type) return { entities: [spider] };
      const answer = await action(name, args);
      if (name === 'observe' && state.player[0] === 8 && state.sitting) {
        return { ...answer, dimension: 'minecraft:overworld', timeOfDay,
          threats: [{ id: spider.id, type: spider.type, lineOfSight: true, distance: Math.hypot(9, 64 - height) }] };
      }
      return answer;
    };
    await playLikeNoelle(scout, UUID, [0, 64, 0], 'stay-wander', helpers);
    assert.ok(state.walks.some(([x]) => turn ? x <= -40 : x >= 40));
    assert.equal(state.sitting, false);
  }
});

test('VKzIBm: when the next leg leads straight at a visible hostile, backtrack and take a different dry trail', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  const scout = async (name, args) => {
    const answer = await action(name, args);
    if (name === 'observe' && state.player[0] >= 8 && state.sitting) {
      return { ...answer, threats: [{ id: 637, type: 'minecraft:zombie', lineOfSight: true, distance: 11 }] };
    }
    if (name === 'get_entities' && !args.type) {
      return { entities: [{ id: 637, pos: [19, 64, 0], type: 'minecraft:zombie', hostile: true }] };
    }
    return answer;
  };
  await playLikeNoelle(scout, UUID, [0, 64, 0], 'stay-wander', helpers);
  assert.ok(state.walks.every(([x]) => x < 16), 'continued toward the hostile');
  assert.ok(state.walks.some(([x]) => x <= -40), 'never completed a safe 40-block outing');
  assert.equal(state.sitting, false);
});

test('PVyQiP: a sand bank has a reversible one-block staircase away from the mob corridor', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  let dug = false;
  const scout = async (name, args) => {
    if (name === 'break_block') {
      assert.deepEqual(args.pos, [0, 65, -15]);
      assert.deepEqual(state.player, [0, 64, -14]);
      dug = true;
      return { broken: true };
    }
    if (name === 'get_blocks') {
      const cells = [];
      for (let x = 0; x <= 44; x++) cells.push({ x, y: 63, z: 0, b: 'minecraft:grass_block' });
      for (let z = -1; z >= -44; z--) {
        cells.push({ x: 0, y: z > -15 ? 63 : 65, z, b: 'minecraft:sand' });
        if (z === -15) cells.push({ x: 0, y: 64, z, b: 'minecraft:sand' });
      }
      return { cells, stats: { unloadedChunks: 0 } };
    }
    if (name === 'get_entities' && !args.type) return { entities: [{ id: 18, pos: [19, 64, 0] }] };
    const answer = await action(name, args);
    if (name === 'observe' && state.player[0] >= 8 && state.sitting) {
      return { ...answer, threats: [{ id: 18, lineOfSight: true, distance: 11 }] };
    }
    return answer;
  };
  await playLikeNoelle(scout, UUID, [0, 64, 0], 'stay-wander', helpers);
  assert.ok(dug);
  assert.ok(state.walks.some(([, , z]) => z <= -40));
  assert.equal(state.sitting, false);
});

test('vh2f19: scout before leaving camp, stay out of the overhang and leave wet sand alone', async () => {
  const { playLikeNoelle } = await load();
  for (const wet of [false, true]) {
    const { state, action, helpers } = world();
    const cells = [{ x: 22, y: 68, z: 0, b: 'minecraft:stone' }];
    for (let x = 0; x <= 44; x++) cells.push({ x, y: 63, z: 0, b: 'minecraft:grass_block' });
    for (let z = 0; z >= -44; z--) {
      cells.push({ x: 1, y: z > -15 ? 63 : 65, z, b: 'minecraft:sand' });
      if (z === -15) cells.push({ x: 1, y: 64, z, b: 'minecraft:sand' });
    }
    let digs = 0;
    const scout = async (name, args) => {
      if (name === 'get_blocks') {
        const water = { x: 2, y: 65, z: -15, b: 'minecraft:water' };
        return { cells: wet && args.size[0] === 3 ? [...cells, water] : cells, stats: { unloadedChunks: 0 } };
      }
      if (name === 'break_block') {
        assert.deepEqual(args.pos, [1, 65, -15]);
        digs++;
        return { broken: true };
      }
      return action(name, args);
    };
    const outing = playLikeNoelle(scout, UUID, [0, 64, 0], 'stay-wander', helpers);
    if (wet) await assert.rejects(outing, /safe step/);
    else {
      await outing;
      assert.equal(state.sitting, false);
      assert.ok(state.walks.some(([, , z]) => z <= -40));
    }
    assert.equal(digs, wet ? 0 : 1);
    assert.ok(state.walks.every(([x]) => x <= 1));
  }
});

test('TmBlIL: after backing away mid-outing, return to Mushroom before taking another dry trail', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  let backedAway = false;
  const scout = async (name, args) => {
    if (name === 'go_to' && args.pos[0] === 24) {
      assert.equal(backedAway, false);
      backedAway = true;
      state.player = [10, 64, 0];
      return { arrived: false, reason: 'backed away from a creeper' };
    }
    return action(name, args);
  };
  const reunited = [];
  const pet = async () => {
    reunited.push(state.player);
    return helpers.pet();
  };
  assert.equal(await playLikeNoelle(scout, UUID, [0, 64, 0], 'stay-wander', { ...helpers, pet }), true);
  assert.ok(backedAway);
  assert.deepEqual(state.walks.slice(0, 5).map(([x]) => x), [8, 16, 8, 0, -8]);
  assert.ok(state.walks.some(([x]) => x <= -40));
  assert.deepEqual(reunited, [[0, 64, 0]]);
  assert.equal(state.sitting, false);
  assert.ok(state.player[0] <= -12 && state.dog[0] < 0);
});

test('a failed step still fails, and a second dangerous trail ends the outing', async () => {
  const { playLikeNoelle } = await load();
  for (const [reason, expected] of [['blocked', /next step on the way out/],
    ['backed away from a creeper', /danger on the alternate trail/]]) {
    const { state, action, helpers } = world();
    const scout = async (name, args) => {
      if (name === 'go_to' && Math.abs(args.pos[0]) === 24) {
        state.player = [Math.sign(args.pos[0]) * 10, 64, 0];
        return { arrived: false, reason };
      }
      return action(name, args);
    };
    await assert.rejects(playLikeNoelle(scout, UUID, [0, 64, 0], 'stay-wander', helpers), expected);
    assert.equal(state.sitting, true);
  }
});

test('a retreat on the first step still measures the outing from the stay spot', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  const scout = async (name, args) => {
    if (name === 'go_to' && args.pos[0] === 8) {
      state.player = [-6, 64, 0];
      return { arrived: false, reason: 'backed away from a creeper' };
    }
    return action(name, args);
  };
  await playLikeNoelle(scout, UUID, [0, 64, 0], 'stay-wander', helpers);
  assert.deepEqual(state.walks[0], [0, 64, 0]);
  assert.equal(Math.min(...state.walks.map(([x]) => x)), -40);
});

test('day out keeps one dog through the chase, swim, long Stay, games and pats', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const reunions = [];
  action.reportObjectiveProgress = (profile, count) => {
    if (profile === 'day-out') reunions.push([count, state.player, state.sitting]);
  };
  const home = [0, 64, 0];
  assert.equal(await playLikeNoelle(action, UUID, home, 'day-out', helpers), true);
  assert.deepEqual(reunions, Array.from({ length: 6 }, (_, i) => [i + 1, home, false]));
  assert.ok(state.walks.some(([x]) => x < -5));
  assert.ok(state.walks.some(([x]) => x === 28));
  assert.ok(state.walks.some(([x]) => x >= 40));
  assert.equal(state.pets, 21);
});

test('dI3ASU: go back for a stalled dog once and still require two close samples at home', async () => {
  const { playLikeNoelle } = await load();
  for (const followsHome of [true, false]) {
    const { action, helpers, state } = world();
    const home = [0, 64, 0];
    const waiting = [7.09, 64, 0];
    let games = 0;
    let returning = false;
    let rescues = 0;
    let confirmations = 0;
    const play = async (name, args) => {
      const response = await action(name, args);
      if (games === 1 && name === 'go_to' && state.player[0] === 12) returning = true;
      if (returning && name === 'go_to' && String(state.player) === String(home)
          && (!rescues || !followsHome)) state.dog = waiting;
      if (name === 'get_entities' && response.entities[0]?.uuid === UUID) {
        response.entities[0].health = 12;
        if (returning && rescues && String(state.player) === String(home)
            && response.entities[0].distance <= 6) confirmations++;
      }
      return response;
    };
    helpers.regroup = async position => {
      assert.deepEqual(position, waiting);
      assert.deepEqual(state.player, home);
      rescues++;
      state.player = [7, 64, 0];
      return true;
    };
    play.reportObjectiveProgress = (profile, count) => {
      if (profile !== 'day-out') return;
      if (count === 2) {
        assert.deepEqual(state.player, home);
        assert.ok(confirmations >= 2);
        returning = false;
      }
      games = count;
    };
    const outing = playLikeNoelle(play, UUID, home, 'day-out', helpers);
    if (followsHome) assert.equal(await outing, true);
    else await assert.rejects(outing, /home together after pond-swim/);
    assert.equal(games, followsHome ? 6 : 1);
    assert.equal(rescues, 1);
  }
});

test('day out stops before the swim if a different dog comes home from the chase', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  let left = false;
  let replaced = false;
  const swap = async (name, args) => {
    const result = await action(name, args);
    if (name === 'go_to') {
      if (state.player[0] === 12) left = true;
      if (left && state.player[0] === 0) replaced = true;
    }
    if (replaced && name === 'get_entities') result.entities[0].uuid = 'another-dog';
    return result;
  };
  await assert.rejects(playLikeNoelle(swap, UUID, [0, 64, 0], 'day-out', helpers), /home.*sheep-chase/);
  assert.equal(replaced, true);
  assert.ok(state.walks.every(([x]) => x < 18));
});

test('day out cannot count a running game with no reachable circle points', async () => {
  const { playLikeNoelle, circlePoints } = await load();
  const { action, state, helpers } = world();
  const home = [0, 64, 0];
  const circle = new Set(circlePoints(home).map(String));
  let games = 0;
  const blocked = async (name, args) => {
    if (games === 3 && name === 'go_to' && circle.has(String(args.pos))) return { arrived: false };
    return action(name, args);
  };
  blocked.reportObjectiveProgress = (profile, count) => {
    if (profile === 'day-out') games = count;
  };
  await assert.rejects(playLikeNoelle(blocked, UUID, home, 'day-out', helpers), /no circle waypoint/);
  assert.equal(games, 3);
  assert.equal(state.pets, 1);
});

function meadowScenario() {
  return require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../mods/mushroom-the-yorkie/src/'
    + 'versions/1.21.11/clientGametest/java/dev/alicon/mushroomyorkie/entity/ExpeditionNoellePlayClientScenario.java'), 'utf8');
}

test('xFI2t8: Noelle can walk 40 blocks away from a pillager on the meadow and come back for Mushroom', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  const source = meadowScenario();
  const radius = Number(source.match(/int radius = (\d+);/)?.[1]);
  assert.ok(radius >= 40, 'the meadow must fit a full walk away from home');
  assert.match(source, /meadowMin = start\.offset\(-radius, 0, -radius\)/);
  assert.match(source, /meadowMax = start\.offset\(radius, 0, radius\)/);
  const play = async (name, args) => {
    if (name === 'get_blocks') {
      const [cx, , cz] = args.center;
      const [rx, , rz] = args.size.map(n => Math.floor(n / 2));
      const cells = [];
      for (let x = Math.max(-radius, cx - rx); x <= Math.min(radius, cx + rx); x++) {
        for (let z = Math.max(-radius, cz - rz); z <= Math.min(radius, cz + rz); z++) {
          const pond = x >= 18 && x <= 24 && Math.abs(z) <= 3;
          cells.push({ x, y: 63, z, b: pond ? 'minecraft:water' : 'minecraft:grass_block' });
        }
      }
      return { cells, stats: { unloadedChunks: 0 } };
    }
    if (name === 'get_entities' && !args.type) return { entities: [{ id: 411, pos: [11.47, 64, -1.5] }] };
    const answer = await action(name, args);
    if (name === 'observe' && state.sitting) {
      const distance = Math.hypot(11.47 - answer.position.x, -1.5 - answer.position.z);
      return { ...answer, threats: [{ id: 411, type: 'minecraft:pillager', lineOfSight: true, distance }] };
    }
    return answer;
  };
  await playLikeNoelle(play, UUID, [0, 64, 0], 'stay-wander', helpers);
  const out = state.walks.findIndex(([x]) => x <= -40);
  assert.ok(out >= 0);
  assert.ok(state.walks.slice(0, out).every(([x]) => x <= 0));
  assert.ok(state.walks.slice(out).some(([x, , z]) => x === 0 && z === 0));
  assert.equal(state.sitting, false);
});

test('the meadow pond holds its water (uTgeqi)', () => {
  const source = meadowScenario();
  // Replay the fixture's fills in order. Heights are relative to home, so the one meadow layer is y=-1.
  const fills = [...source.matchAll(
    /betweenClosed\(home\.offset\(([-\d, ]+)\), home\.offset\(([-\d, ]+)\)\)\) \{\s*level\.setBlockAndUpdate\(pos, Blocks\.(\w+)/g)];
  const blocks = new Map();
  for (const [, from, to, block] of fills) {
    const [a, b] = [from, to].map(text => text.split(',').map(Number));
    for (let x = a[0]; x <= b[0]; x++) {
      for (let y = a[1]; y <= b[1]; y++) {
        for (let z = a[2]; z <= b[2]; z++) blocks.set(`${x},${y},${z}`, block);
      }
    }
  }
  const water = [...blocks].filter(([, block]) => block === 'WATER').map(([key]) => key.split(',').map(Number));
  assert.equal(water.length, 7 * 7 * 2);
  for (const [x, y, z] of water) {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
      const key = `${x + dx},${y + dy},${z + dz}`;
      assert.ok(blocks.has(key) || y + dy === -1, `water at ${x},${y},${z} leaks to ${key}`);
    }
  }
});

test('jLwUdU: resume the walk home after backing away from a creeper at the pond', async () => {
  const { playLikeNoelle } = await load();
  const home = [68, 108, 35];
  const { action, helpers, state } = world();
  state.player = home;
  let backed = 0;
  const swim = async (name, args) => {
    if (name === 'go_to' && args.pos[0] === 68 && state.walks.some(([x]) => x >= 76) && !backed) {
      backed++;
      return { arrived: false, reason: 'backed away from a creeper', position: state.player };
    }
    return action(name, args);
  };
  assert.equal(await playLikeNoelle(swim, UUID, home, 'pond-swim', helpers), true);
  assert.equal(backed, 1);
});

test('GPbxiS: walk into feeding reach when Mushroom stays 8.27 blocks away', async () => {
  const { playLikeNoelle } = await load();
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const { state, action, helpers } = world();
  state.player = [32, 70, 48];
  const dog = { id: 278, uuid: UUID, health: 12, distance: 8.27, pos: [35.23, 70, 56.31] };
  const meat = { id: 'minecraft:mutton', count: 6, slot: 3 };
  const offer = async (name, args) => {
    if (name === 'get_inventory') return { mainHand: meat, slots: [meat] };
    if (name === 'get_entities') return { entities: [dog] };
    if (name === 'go_to') {
      assert.equal(args.entityId, dog.id);
      state.player = [35, 70, 54];
      state.dog = dog.pos;
      dog.distance = 1.83;
      return { arrived: true, ticks: 32 };
    }
    if (name === 'observe') return { ...await action(name), crosshair: dog.distance < 3 ? { id: dog.id } : { type: 'miss' } };
    if (name === 'look') return {};
    if (name === 'interact_entity') {
      assert.equal(args.entityId, dog.id);
      meat.count--;
      return { success: true };
    }
    return action(name, args);
  };
  helpers.feed = (...args) => feedAdoptedDog(offer, ...args);
  await playLikeNoelle(action, UUID, state.player, 'feed-spam', helpers);
  assert.equal(meat.count, 3);
});

test('tpfUBw: walk around a visible archer only with a wide dry path on the same side of camp', async () => {
  const { playLikeNoelle } = await load();
  for (const width of [15, 8]) {
    const { state, action, helpers } = world();
    const archer = { id: 293, type: 'minecraft:skeleton', pos: [32.5, 57, 5.5] };
    const cells = [];
    for (let x = -14; x <= 47; x++) {
      for (let z = -width; z <= 12; z++) cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
    }
    const clearance = ([x, , z]) => Math.hypot(x - 32, z - 5);
    const scout = async (name, args) => {
      if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
      if (name === 'get_entities' && !args.type) return { entities: [archer] };
      const answer = await action(name, args);
      if (name === 'observe' && state.sitting) {
        const distance = Math.hypot(clearance(state.player), 7);
        return { ...answer, threats: [{ ...archer, lineOfSight: true, distance }] };
      }
      return answer;
    };
    const outing = playLikeNoelle(scout, UUID, [0, 64, 0], 'stay-wander', helpers);
    if (width === 8) {
      await assert.rejects(outing, /dry 40-block route/);
      assert.ok(state.walks.every(([x]) => x <= 24));
    } else {
      await outing;
      const home = state.walks.findIndex(([x, , z]) => x === 0 && z === 0);
      assert.ok(home > 0);
      const detour = state.walks.slice(home + 1);
      assert.ok(detour.some(([x, , z]) => Math.hypot(x, z) >= 40));
      assert.ok(detour.every(pos => clearance(pos) >= 16));
      assert.equal(state.sitting, false);
    }
  }
});

test('persona receipts can replay the games and exits for one dog', async () => {
  const { playLikeNoelle } = await load();
  const { playStyle } = await import('./expedition-persona.mjs');
  async function outing(seed) {
    const { action, helpers } = world();
    const { rand } = playStyle({ MUSHROOM_NOELLE_PERSONA:'explorer', MUSHROOM_NOELLE_NOISE_SEED:seed });
    const itinerary = [];
    await playLikeNoelle(action, UUID, [0,64,0], 'day-out', {
      ...helpers, rand, onGames: games => itinerary.push(games), onExit: (game,pos) => itinerary.push({game,pos}),
    });
    assert.equal(itinerary[0].length, 6);
    assert.ok(itinerary.length > 1);
    return itinerary;
  }
  assert.deepEqual(await outing('470'), await outing('470'));
  assert.notDeepEqual((await outing('470'))[0], (await outing('1000'))[0]);
});
