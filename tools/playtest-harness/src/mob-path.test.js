const test = require("node:test");
const assert = require("node:assert/strict");
let mobStep, mobLeg;
test.before(async () => { ({ mobStep, mobLeg } = await import("./mob-path.mjs")); });

const here = [1, 16, 2], goal = [4,16,2], pos = [2,16,2];
const sample = { reached: true, nodes: [{ pos: here }, { pos }, { pos: [3,16,2] }, { pos: goal }] };
const step = (node, path = sample) => mobStep({ ...path, nodes: [sample.nodes[0], { pos, ...node }, ...path.nodes.slice(2)] }, here);
test('bounds even a diagonal leg', () => {
  assert.deepEqual(mobLeg(here, goal), goal);
  assert.deepEqual(mobLeg(here, [61,16,82]), [25,16,34]);
});
test('uses one fresh player step or a hand-openable door', () => {
  assert.deepEqual(step({}), { pos });
  assert.deepEqual(step({ passage: 'door', open: false }), { open: pos });
  assert.deepEqual(step({ passage: 'gate', open: true }), { pos });
  for (const passage of ['iron', 'trapdoor']) assert.equal(step({ passage, open: false }), null);
});
test('rejects stale starts, unsupported steps and unsafe nodes', () => {
  assert.equal(mobStep(sample, pos), null);
  assert.equal(step({ pos: goal }), null);
  assert.equal(step({ unsafe: true }), null);
  assert.equal(step({ pos: [1,13,3] }), null);
});

test('changing scout targets cannot replay an edge or reset a stalled partial walk', async () => {
  const { mobRoute } = await import('./mob-path.mjs');
  const route = mobRoute();
  const query = async () => sample;
  assert.equal(await route(query, here, [goal], () => true), null);
  assert.deepEqual(await route(query, here, [goal], () => false), { pos });
  assert.equal(await route(query, here, [[6,16,2]], () => false), null);
  const partial = async () => ({ ...sample, reached: false, partial: true });
  assert.equal(await mobRoute()(partial, here, [[0,16,2]], () => false), null);
  assert.deepEqual(await mobRoute()(partial, here, [[6,16,2]], () => false), { pos });
});

test('default routing is limited to the portal-room segment with an explicit control arm', async () => {
  const { mobPathEnabled } = await import('./mob-path.mjs');
  const portal = { MUSHROOM_EXPEDITION_SEGMENT: 'reach-portal-room' };
  assert.ok(mobPathEnabled(portal));
  assert.ok(!mobPathEnabled({ ...portal, MUSHROOM_MOB_PATH: '0' }));
  assert.ok(!mobPathEnabled({}));
  assert.ok(mobPathEnabled({ MUSHROOM_MOB_PATH: '1' }));
});
