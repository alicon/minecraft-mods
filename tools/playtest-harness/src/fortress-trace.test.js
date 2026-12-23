const assert = require('node:assert/strict');
const test = require('node:test');

for (const obstacle of ['wall', 'ledge']) {
  test(`fortress scout follows a ${obstacle} beyond one survey and resumes east through the gap`, async () => {
    const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
    const landing = [-8, 64, 0];
    const trail = [landing];
    const crossed = new Error('resumed east');
    const action = async (name, args) => {
      const [x, y, z] = trail.at(-1);
      if (name === 'scan_blocks') return { matches: obstacle === 'wall' ? [{ positions: [[23, y, 0]] }] : [] };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
        position: { x: x + 0.5, y, z: z + 0.5 }, gameTime: trail.length * 90 };
      if (name === 'get_entities') return { entities: args.type === 'minecraft:fireball' ? [] :
        [{ uuid: 'original', health: 12, distance: 1, pos: [x, y, z] }] };
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_blocks') {
        const cells = [];
        for (let i = Math.max(-8, x - 8); i <= x + 8; i++) {
          for (let j = Math.max(0, z - 8); j <= z + 8; j++) {
            if (i < -1 && j !== 0 && j !== 8) continue;
            const blocked = i === 1 && j !== 16;
            if (blocked && obstacle === 'ledge') continue;
            for (let h = 63; h <= (blocked ? 66 : 63); h++) cells.push({ x: i, y: h, z: j, b: 'minecraft:netherrack' });
          }
        }
        return { cells };
      }
      assert.equal(name, 'go_to');
      trail.push(args.pos);
      assert.ok(trail.length <= 7, JSON.stringify(trail));
      if (x <= 0 && args.pos[0] > 0) assert.equal(z, 16);
      if (args.pos[0] >= 4) throw crossed;
      return { arrived: true };
    };
    await assert.rejects(scoutNetherFortress(action, 'original', { landing }), e => e === crossed);
  });
}

test('reverse along the same wall at a blind end and ignore a shallow recess', async () => {
  const { fortressTrace } = await import('./fortress-trace.mjs');
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const trace = fortressTrace();
  let here = [0, 64, 0];
  let previous = [-5, 64, 0];
  const visited = [previous];
  for (const expected of [[0, 64, 8], [0, 64, 0], [0, 64, -8], [0, 64, -10], [8, 64, -10]]) {
    const cells = [];
    for (let z = Math.max(-10, here[2] - 8); z <= Math.min(8, here[2] + 8); z++) {
      const width = z === -10 ? 8 : z === 6 ? 1 : 0;
      for (let x = 0; x <= width; x++) cells.push({ x, y: 63, z, b: 'minecraft:netherrack' });
    }
    const next = dryWaypoint(cells, here, visited, undefined, undefined, new Set(), undefined, undefined,
      { selectRoute: trace(previous) });
    assert.deepEqual(next, expected);
    visited.push(here);
    previous = here;
    here = next;
  }
});
