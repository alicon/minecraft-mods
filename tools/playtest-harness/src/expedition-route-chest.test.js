const assert = require('node:assert/strict');
const test = require('node:test');

function onRoute({ chest = [2, 21, 0], container = 'minecraft:chest', threat } = {}) {
  const [x, y, z] = chest;
  const cells = Array.from({ length: x + 1 }, (_, index) =>
    ({ x: index, y: y - 1, z, b: 'minecraft:stone_bricks' }));
  cells.push({ x, y, z, b: container });
  let position = { x: 0.5, y, z: 0.5 };
  let aim;
  const actions = [];
  const transferred = [];
  const player = () => ({ position, inWorld: true, onGround: true, health: 20,
    threats: threat ? [{ distance: threat }] : [], crosshair: aim && { block: container, pos: aim } });
  const action = async (name, args) => {
    actions.push(name);
    if (name === 'look') { aim = args.at; return {}; }
    if (name === 'observe') return player();
    if (name === 'interact_block') return { screenOpened: 'ContainerScreen' };
    if (name === 'get_container') return { slots: [
      { id: 'minecraft:iron_pickaxe', section: 'player' },
      ...['bread', 'ender_pearl', 'diamond_pickaxe', 'stone_pickaxe', 'rotten_flesh', 'stick'].map(id =>
        ({ id: `minecraft:${id}`, section: 'container' })),
    ] };
    if (name === 'transfer_items') {
      assert.equal(args.to, 'player');
      transferred.push(args.item);
      return { moved: 1 };
    }
    if (name === 'go_to') {
      const [tx, ty, tz] = args.pos;
      position = { x: tx + 0.5, y: ty, z: tz + 0.5 };
      return { arrived: true };
    }
    if (name === 'stop') {
      assert.equal(args.closeScreen, true);
      return {};
    }
    assert.fail(name);
  };
  return { action, player, cells, transferred, actions };
}

test('a walking route takes useful chest loot once and closes the screen', async () => {
  const { lootRouteChest } = await import('./expedition-home.mjs');
  const { action, player, cells, transferred, actions } = onRoute();
  const checked = new Set();
  const result = await lootRouteChest(action, player(), cells, checked, 'stronghold');
  assert.deepEqual(result.chest, [2, 21, 0]);
  assert.deepEqual(transferred, ['bread', 'ender_pearl', 'diamond_pickaxe', 'rotten_flesh'].map(id => `minecraft:${id}`));
  assert.deepEqual(result.items, transferred.map(item => ({ item, count: 1 })));
  assert.equal(actions.at(-1), 'stop');
  assert.equal(await lootRouteChest(action, player(), cells, checked, 'stronghold'), null);
  assert.equal(actions.filter(name => name === 'interact_block').length, 1);
});

test('the same route can approach a nearby barrel and skips it when threatened', async () => {
  const { lootRouteChest } = await import('./expedition-home.mjs');
  const setup = { chest: [5, 21, 0], container: 'minecraft:barrel' };
  const safe = onRoute(setup);
  const result = await lootRouteChest(safe.action, safe.player(), safe.cells, new Set(), 'stronghold');
  assert.deepEqual(result.chest, setup.chest);
  assert.equal(result.moved, true);
  assert.equal(safe.actions[0], 'go_to');
  const unsafe = onRoute({ ...setup, threat: 8 });
  assert.equal(await lootRouteChest(unsafe.action, unsafe.player(), unsafe.cells, new Set(), 'stronghold'), null);
  assert.deepEqual(unsafe.actions, []);
});
