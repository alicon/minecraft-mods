const assert = require('node:assert/strict');
const test = require('node:test');

test('ZCCpr1: the strip miner steps into reach for Stay and returns to the entrance', async () => {
  const { runStripMining } = await import('./expedition-strip-mining.mjs');
  const camp = [-480, -44, 192];
  const closer = [-480, -44, 193];
  const original = { id: 218, uuid: 'original', health: 12, pos: [-481.32, -44, 195.78],
    sleeping: false, recentlyHurt: false };
  const cells = [
    ...[camp, closer].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:stone' })),
    { x: -480, y: -44, z: 194, b: 'minecraft:crafting_table' },
  ];
  let tile = camp;
  let sitting = false;
  let aimed = false;
  const walks = [];
  const readyToMine = new Error('The mine setup continued after Stay');
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities':
        return { entities: [{ ...original, sitting, distance: tile === camp ? 3.68 : 2.92 }] };
      case 'get_inventory':
        if (sitting && tile === camp) throw readyToMine;
        return { selectedSlot: 0, slots: [] };
      case 'look':
        assert.equal(args.entityId, original.id);
        aimed = tile === closer;
        return {};
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, threats: [],
          position: { x: tile[0] + 0.5, y: tile[1], z: tile === camp ? 192.58781789619135 : tile[2] + 0.5 },
          crosshair: aimed ? { id: original.id } : { type: 'miss' } };
      case 'get_blocks': return { cells };
      case 'go_to':
        walks.push(args.pos);
        tile = String(args.pos) === String(closer) ? closer : camp;
        return { arrived: true };
      case 'interact_entity':
        assert.equal(args.entityId, original.id);
        assert.equal(tile, closer);
        assert.ok(aimed);
        sitting = true;
        return { success: true };
      default: assert.fail(name);
    }
  };
  await assert.rejects(runStripMining(action, { camp, dog: original.uuid, targetY: -48, profile: 'iron-rung' },
    async () => {}, async () => {}), error => error === readyToMine);
  assert.deepEqual(walks, [closer, camp]);
  assert.equal(sitting, true);
});
