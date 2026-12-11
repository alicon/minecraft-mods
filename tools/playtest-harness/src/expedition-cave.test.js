const assert = require('node:assert/strict');
const test = require('node:test');

test('cave expedition steps closer when the entrance stay cue misses', async () => {
  const { runCaveExpedition } = await import('./expedition-cave.mjs');
  const camp = [0, 70, 0];
  const closer = [-1, 70, 0];
  const caveEntrance = [1, 70, 0];
  const dog = { uuid: 'original', id: 172, health: 12, sleeping: false, recentlyHurt: false };
  const sightings = [
    { pos: [-1.59, 70, -0.4], distance: 2.28 },
    { pos: [-2.54, 69.85, 0.46], distance: 3.04 },
    { pos: [-3.1, 69.18, 1], distance: 3.72 },
  ];
  const cells = [[-1, 69, 0], [0, 69, 0], [1, 69, 0], [2, 68, 0], [3, 67, 0]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' }));
  const enteredCave = new Error('Cave traversal reached');
  const walks = [];
  let tile = camp;
  let aims = 0;
  let sitting = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_inventory': return { selectedSlot: 0, slots: [] };
      case 'get_entities': {
        const sighting = sightings[Math.min(aims, sightings.length - 1)];
        return { entities: [{ ...dog, ...sighting, sitting,
          distance: tile === closer ? Math.hypot(2.6, 0.82, 0.5) : sighting.distance }] };
      }
      case 'observe': return {
        position: { x: tile[0] + 0.5, y: tile[1], z: tile[2] + 0.5 },
        inWorld: true, onGround: true, health: 20, threats: [],
        crosshair: tile === closer && aims >= 4 ? { type: 'entity', id: dog.id } : { type: 'miss' },
      };
      case 'look': aims++; return { yaw: 81.39, pitch: 32.31 };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.equal(tile, closer);
        sitting = true;
        return { success: true };
      case 'go_to':
        walks.push(args.pos);
        if (String(args.pos) === String(caveEntrance)) throw enteredCave;
        tile = String(args.pos) === String(closer) ? closer : camp;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const quiet = async () => {};
  await assert.rejects(runCaveExpedition(action, { camp, dog: dog.uuid, targetY: -47 }, quiet, quiet, quiet),
    error => error === enteredCave);
  assert.deepEqual(walks, [closer, camp, caveEntrance]);
  assert.equal(sitting, true);
});
