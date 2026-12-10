const assert = require('node:assert/strict');
const test = require('node:test');

const load = () => import('./expedition-noelle-play.mjs');
const UUID = '11111111-2222-3333-4444-555555555555';

function world({ follows = true, leavesStay = false } = {}) {
  const state = { player: [0, 64, 0], dog: [2, 64, 0], sitting: false, walks: [] };
  const action = async (name, args) => {
    if (name === 'go_to') {
      state.walks.push(args.pos);
      state.player = args.pos;
      if (!state.sitting && follows) state.dog = [args.pos[0] + 2, args.pos[1], args.pos[2]];
      if (state.sitting && leavesStay) state.dog = [state.dog[0] + 5, state.dog[1], state.dog[2]];
      return { arrived: true };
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

test('command spam presses ten times and stands Mushroom back up', async () => {
  const { playLikeNoelle } = await load();
  const { state, action, helpers } = world();
  await playLikeNoelle(action, UUID, [0, 64, 0], 'command-spam', helpers);
  assert.equal(state.pets, 10);
});

test('the pet marathon reports only accepted interactions toward its objective', async () => {
  const { playLikeNoelle } = await load();
  const { action, state, helpers } = world();
  const events = [];
  action.reportObjectiveProgress = (...event) => events.push(event);
  const pet = helpers.pet;
  let presses = 0;
  helpers.pet = async () => ++presses === 3 ? false : pet();
  await playLikeNoelle(action, UUID, [0, 64, 0], 'pet-marathon', helpers);
  assert.deepEqual(events, Array.from({ length: 19 }, (_, i) => ['pet-marathon', i + 1]));
  assert.equal(state.sitting, false);
});

test('stay-wander walks 40 blocks out and fails when Mushroom leaves his stay spot', async () => {
  const { playLikeNoelle } = await load();
  const ok = world();
  await playLikeNoelle(ok.action, UUID, [0, 64, 0], 'stay-wander', ok.helpers);
  assert.ok(ok.state.walks.some(([x]) => x >= 40));
  const bad = world({ leavesStay: true });
  await assert.rejects(playLikeNoelle(bad.action, UUID, [0, 64, 0], 'stay-wander', bad.helpers), /left his stay spot/);
});

test('a Mushroom who does not follow fails the run', async () => {
  const { playLikeNoelle } = await load();
  const { action, helpers } = world({ follows: false });
  await assert.rejects(playLikeNoelle(action, UUID, [0, 64, 0], 'feed-spam', helpers), /did not follow/);
});

test('pond-swim crosses the pond and hide and seek zigzags away', async () => {
  const { playLikeNoelle } = await load();
  const pond = world();
  await playLikeNoelle(pond.action, UUID, [0, 64, 0], 'pond-swim', pond.helpers);
  assert.ok(pond.state.walks.some(([x]) => x === 21));
  const zig = world();
  await playLikeNoelle(zig.action, UUID, [0, 64, 0], 'zigzag-run', zig.helpers);
  assert.ok(zig.state.walks.some(([, , z]) => z === 7) && zig.state.walks.some(([, , z]) => z === -7));
});

test('circle points loop back to where they started', async () => {
  const { circlePoints } = await load();
  const points = circlePoints([0, 64, 0], 6, 8, 2);
  assert.equal(points.length, 17);
  assert.deepEqual(points[0], points.at(-1));
});
