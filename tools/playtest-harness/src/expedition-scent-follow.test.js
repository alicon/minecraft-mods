const assert = require('node:assert/strict');
const test = require('node:test');

const MUSHROOM = 'mushroom_yorkie:mushroom_yorkie';
const owner = (x, extra = {}) => ({ inWorld: true, onGround: true, health: 20,
  dimension: 'minecraft:overworld', timeOfDay: 1_000, position: { x, y: 64, z: 0 }, ...extra });
const dog = x => ({ uuid: 'original', pos: [x, 64, 0], health: 12, sitting: false, sleeping: false });

async function follower({ notices = [9_000, 0], after = owner(3), lead = dog(7) } = {}) {
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const phases = [];
  const poses = [];
  const follow = createScentFollower({
    now: () => 10_000,
    readNotice: async () => notices.shift() ?? 0,
    action: async (name, args) => {
      if (name === 'observe') return after;
      assert.equal(name, 'get_entities');
      assert.equal(args.type, MUSHROOM);
      return { entities: [dog(2), lead].map((entity, index) =>
        index === 0 ? { ...entity, uuid: 'another-dog' } : entity) };
    },
    advance: async (before, target) => { poses.push([before.position.x, target]); },
    report: (phase, evidence) => { assert.equal(phase, 'following_scent'); phases.push(evidence); },
  });
  return { follow, phases, poses };
}

test('follow a current scent prompt toward the original Mushroom and end on its loss', async () => {
  const { follow, phases, poses } = await follower();
  assert.deepEqual(await follow(owner(0), 'original'), owner(3));
  assert.deepEqual(poses, [[0, [7, 64, 0]]]);
  assert.deepEqual(phases.map(({ state }) => state), ['started', 'finished']);
  assert.equal(phases[1].reason, 'scent ended');
  assert.equal(phases[1].progressBlocks, 3);
});

test('the scent follower opens a nearby wall cued by the original Mushroom', async () => {
  const { createScentFollower, isFollowingScent } = await import('./expedition-scent-follow.mjs');
  const wall = [3, 64, 0];
  const block = 'minecraft:stone_bricks';
  const pickaxe = { slot: 0, id: 'minecraft:iron_pickaxe', count: 1, damage: 0, maxDamage: 250 };
  let crosshair;
  let noticedDog = 'someone-elses-dog';
  let now = 10_000;
  let player = owner(0);
  const broken = [];
  const follow = createScentFollower({
    now: () => now,
    readNotice: async () => ({ at: now, target: 'structure.mushroom_yorkie.stronghold_portal_room',
      digWall: true, dog: noticedDog, digSpot: wall }),
    action: async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [{ ...dog(2), distance: Math.abs(2 - player.position.x) }] };
        case 'get_blocks': return { cells: [{ x: 3, y: 64, z: 0, b: block }], stats: { unloadedChunks: 0 } };
        case 'look': crosshair = { pos: args.at, block }; return { crosshair };
        case 'observe': return { ...player, crosshair };
        case 'get_inventory': return { selectedSlot: 0, mainHand: pickaxe, slots: [pickaxe] };
        case 'select_slot': return { mainHand: pickaxe };
        case 'break_block':
          assert.equal(isFollowingScent(), true);
          broken.push(args.pos);
          return { broken: true };
        default: assert.fail(`Unexpected action ${name}`);
      }
    },
    followMoving: async () => {
      player = owner(0);
      return { player, progressBlocks: 7, reason: 'caught up', fallback: false };
    },
    advance: async () => assert.fail('The player is already beside Mushroom'),
    report: () => {},
  });
  await follow(owner(0), 'original');
  assert.deepEqual(broken, []);
  now += 1_500;
  noticedDog = 'original';
  await follow(owner(0), 'original');
  assert.deepEqual(broken, [wall]);
  now += 1_500;
  player = owner(-7);
  await follow(player, 'original');
  assert.deepEqual(broken, [wall, wall], 'A distant cue should be retried immediately after catching up');
});

test('skip stale leads, unsafe travel, and dogs that are sitting', async () => {
  for (const [setup, player] of [
    [{ notices: [0] }, owner(0)],
    [{}, owner(0, { threats: [{ distance: 2 }] })],
    [{}, owner(0, { timeOfDay: 14_000 })],
    [{ lead: { ...dog(7), sitting: true } }, owner(0)],
  ]) {
    const { follow, phases, poses } = await follower(setup);
    assert.equal(await follow(player, 'original'), player);
    assert.deepEqual(phases, []);
    assert.deepEqual(poses, []);
  }
});

test('yield after a blocked walk while keeping this scent phase out of the main route', async () => {
  const { follow, phases, poses } = await follower({ after: owner(0) });
  await follow(owner(0), 'original');
  assert.equal(poses.length, 1);
  assert.equal(phases[1].reason, 'no gain toward Mushroom');
  assert.equal(phases[1].progressBlocks, 0);
});

test('report the active portal room lead and replan when the discovery changes', async () => {
  const target = 'structure.mushroom_yorkie.stronghold_portal_room';
  const { follow, phases } = await follower({ notices: [
    { at: 9000, target }, { at: 9001, target: 'structure.mushroom_yorkie.trial_chambers' },
  ] });
  await follow(owner(0), 'original');
  assert.equal(phases[0].target, target);
  assert.equal(phases[1].target, target);
  assert.equal(phases[1].steps, 1);
  assert.equal(phases[1].progressBlocks, 3);
});

test('a committed route follows scents for its own objective', async () => {
  const { withScentTargets } = await import('./expedition-scent-follow.mjs');
  const portal = 'structure.mushroom_yorkie.stronghold_portal_room';
  for (const target of ['structure.mushroom_yorkie.mineshaft', portal]) {
    const { follow, phases, poses } = await follower({ notices: [{ at: 9000, target }] });
    const result = await withScentTargets([portal], () => follow(owner(0), 'original'));
    assert.equal(poses.length, target === portal ? 1 : 0);
    assert.equal(phases.length, target === portal ? 2 : 0);
    assert.equal(result.position.x, target === portal ? 3 : 0);
  }
});

test('stone quarrying keeps its footing when Mushroom leads to a ruined portal (uAwmim)', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const approach = owner(91.502474, { position: { x: 91.502474, y: 68, z: 137.234737 },
    timeOfDay: 4338, food: 6 });
  const ledge = owner(94.746740, { position: { x: 94.746740, y: 65, z: 110.7 } });
  const lead = { ...dog(94.51), pos: [94.51, 68, 118.21] };
  const pickaxe = { id: 'minecraft:wooden_pickaxe', count: 1, damage: 2, maxDamage: 59, slot: 6 };
  const slots = [pickaxe, { id: 'minecraft:cobblestone', count: 2 },
    { id: 'minecraft:oak_planks', count: 5 }, { id: 'minecraft:stick', count: 1 }];
  let player = approach;
  let now = 10_000;
  const follow = createScentFollower({
    now: () => now,
    readNotice: async () => ({ at: now, target: 'structure.mushroom_yorkie.ruined_portal' }),
    action: async name => {
      assert.equal(name, 'get_entities');
      return { entities: [lead] };
    },
    followMoving: async () => {
      player = ledge;
      return { player, fallback: false, reason: 'caught up', progressBlocks: 26.48 };
    },
    report: () => {},
  });
  const surveyed = new Error('Stone survey reached');
  const action = async (name, args) => {
    if (name === 'get_inventory') return { mainHand: pickaxe, slots };
    if (name === 'observe') return follow(player, 'original');
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, [91, 68, 137], 'Survey stone from the original approach');
      throw surveyed;
    }
    assert.fail(`Unexpected quarry action ${name}`);
  };
  await assert.rejects(earnStoneKit(action, async () => assert.fail('Crafting should follow mining'),
    { table: [68, 67, 202], bed: [69, 67, 201] }), error => error === surveyed);
  now += 2_000;
  assert.equal(await follow(approach, 'original'), ledge, 'The same lead can resume after quarry work');
});

test('at the End portal no scent pulls the player away (cnZRR2)', async () => {
  const { withScentTargets } = await import('./expedition-scent-follow.mjs');
  // cnZRR2: Mushroom 10.8 blocks off smelled a mineshaft and the player followed 22 blocks away from the portal.
  const { follow, phases, poses } = await follower({ notices: [{ at: 9000, target: 'structure.mushroom_yorkie.mineshaft' }],
    lead: dog(10.8) });
  const result = await withScentTargets([], () => follow(owner(0), 'original'));
  assert.equal(result.position.x, 0);
  assert.deepEqual(poses, []);
  assert.deepEqual(phases, []);
});

test('a refreshed notice resumes pursuit only after Mushroom moves on', async () => {
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  let now = 10_000;
  let lead = dog(7);
  const targets = [];
  const follow = createScentFollower({
    now: () => now,
    readNotice: async () => ({ at: now, target: 'village' }),
    action: async () => ({ entities: [lead] }),
    followMoving: async (_uuid, _player, sample) => {
      const [x] = await sample();
      targets.push(x);
      return { player: owner(x - 2), fallback: false, reason: 'caught up', progressBlocks: 5 };
    },
    advance: async () => assert.fail('A completed follow should not fall back to fixed waypoints'),
    report: () => {},
  });
  assert.deepEqual(await follow(owner(0), 'original'), owner(5));
  now += 2_000;
  assert.deepEqual(await follow(owner(0), 'original'), owner(0));
  lead = dog(11);
  now += 2_000;
  assert.deepEqual(await follow(owner(5), 'original'), owner(9));
  assert.deepEqual(targets, [7, 11]);
});

test('a follow that catches up without a step yields to the route for a while', async () => {
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  let now = 10_000;
  let lead = dog(7);
  let follows = 0;
  const follow = createScentFollower({
    now: () => now,
    readNotice: async () => ({ at: now, target: 'village' }),
    action: async () => ({ entities: [lead] }),
    followMoving: async () => { follows++; return { player: owner(0), fallback: false, reason: 'caught up', progressBlocks: 0 }; },
    advance: async () => assert.fail('A completed follow should not fall back to fixed waypoints'),
    report: () => {},
  });
  await follow(owner(0), 'original');
  lead = dog(10);
  now += 2_000;
  await follow(owner(0), 'original');
  assert.equal(follows, 1);
  now += 20_000;
  await follow(owner(0), 'original');
  assert.equal(follows, 2);
});

test('catching up on foot also completes the stationary scent lead', async () => {
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  let now = 10_000;
  let lead = dog(7);
  let position = owner(3.5);
  const phases = [];
  const follow = createScentFollower({
    now: () => now,
    readNotice: async () => ({ at: now, target: 'stronghold_portal_room' }),
    action: async name => name === 'observe' ? position : { entities: [lead] },
    followMoving: async (_uuid, player) => ({ player, fallback: true, reason: 'no gain toward moving target' }),
    advance: async (_before, [x]) => { position = owner(x - 2); },
    report: (_phase, evidence) => phases.push(evidence),
  });

  assert.deepEqual(await follow(owner(3.5), 'original'), owner(5));
  assert.equal(phases[1].reason, 'caught up');
  now += 2_000;
  assert.deepEqual(await follow(owner(3.5), 'original'), owner(3.5));
  assert.equal(phases.length, 2);
  lead = dog(11);
  now += 2_000;
  assert.deepEqual(await follow(owner(5), 'original'), owner(9));
  assert.equal(phases[3].reason, 'caught up');
});

test('with the goal in sight the player follows Mushroom only while he is ahead', async () => {
  const { withWalkHandoff, setWalkHandoffGoal } = await import('./walk-progress.mjs');
  // 02oTYo: pulled back to Mushroom behind the player over and over, 12 minutes from a known portal room.
  for (const [goal, known, follows] of [[[20, 64, 0], true, true], [[-20, 64, 0], true, false], [[-20, 64, 0], false, true]]) {
    const { follow, poses } = await follower();
    await withWalkHandoff(new Set(), async () => {
      setWalkHandoffGoal([goal], { known });
      await follow(owner(0), 'original');
    });
    assert.equal(poses.length, follows ? 1 : 0, `goal ${goal} known ${known}`);
  }
});

test('nBkfZ9: taking stock between objectives cannot lead the player away from the portal', async () => {
  const { pauseBetweenObjectives } = await import('./expedition-idle-controller.mjs');
  const entry = owner(0, { dimension: 'minecraft:the_nether', gameTime: 180 });
  const { follow, phases, poses } = await follower({
    notices: [{ at: 9_000, target: 'structure.mushroom_yorkie.ruined_portal' }],
    lead: dog(9.53),
  });
  const action = async name => {
    assert.equal(name, 'observe');
    return follow(entry, 'original');
  };
  const pauses = [];
  action.idlePulse = async (...args) => pauses.push(args);
  await pauseBetweenObjectives(action);
  assert.deepEqual(poses, []);
  assert.deepEqual(phases, []);
  assert.deepEqual(pauses, [['between-objectives', entry, { leash: 3, due: 202 }]]);
});
