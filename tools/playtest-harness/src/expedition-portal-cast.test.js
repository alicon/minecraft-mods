const assert = require('node:assert/strict');
const test = require('node:test');

for (const layout of ['gated mold', 'water beside the frame', 'previously filled well']) {
  test(`one bucket casts an obsidian cell and recovers the water using ${layout}`, async () => {
    const { castPortalCell } = await import('./expedition-portal-cast.mjs');
    const gated = layout === 'gated mold';
    const resumed = layout === 'previously filled well';
    const target = [2, 64, 0];
    const well = [gated ? 0 : 1, 64, 0];
    const flowing = [3, 64, 4];
    const source = [4, 64, 4];
    const blocks = new Map([[String(flowing), 'minecraft:lava'], [String(source), 'minecraft:lava']]);
    const route = [];
    let aimed;
    let bucket = resumed ? 'minecraft:bucket' : 'minecraft:water_bucket';
    if (resumed) {
      blocks.set(String(well), 'minecraft:water');
      blocks.set(String(target), 'minecraft:water');
    }
    const action = async (name, args) => {
      if (name === 'get_inventory') return { mainHand: { id: bucket }, slots: [{ id: bucket, slot: 0, count: 1 }] };
      if (name === 'select_slot') {
        assert.equal(args.slot, 0);
        return { mainHand: { id: bucket } };
      }
      if (name === 'get_blocks') {
        const b = blocks.get(String(args.center));
        return { cells: b ? [{ b }] : [] };
      }
      if (name === 'look') {
        aimed = args.at;
        return {};
      }
      assert.equal(name, 'use_item');
      if (bucket === 'minecraft:water_bucket') {
        assert.deepEqual(aimed, [well[0], 63, 0]);
        blocks.set(String(well), 'minecraft:water');
        if (!gated) blocks.set(String(target), 'minecraft:water');
        bucket = 'minecraft:bucket';
      } else if (bucket === 'minecraft:lava_bucket') {
        assert.deepEqual(aimed, [target[0], 63, 0]);
        blocks.set(String(target), gated ? 'minecraft:lava' : 'minecraft:obsidian');
        bucket = 'minecraft:bucket';
      } else if (String(aimed) === String(source)) {
        assert.equal(route.at(-1), 'source:4,64,4');
        bucket = 'minecraft:lava_bucket';
      } else if (String(aimed) === String(well)) {
        assert.equal(blocks.get(String(target)), 'minecraft:obsidian');
        bucket = 'minecraft:water_bucket';
      } else {
        assert.deepEqual(aimed, flowing);
      }
      return {};
    };
    const result = await castPortalCell(action, {
      target, well, sources: [flowing, source],
      toWell: () => route.push('well'), toLava: () => route.push('source'), toTarget: () => route.push('target'),
      toSource: pos => route.push(`source:${pos}`),
      openGate: gated ? () => {
        assert.equal(blocks.get(String(target)), 'minecraft:lava');
        blocks.set(String(target), 'minecraft:obsidian');
        route.push('gate');
      } : undefined,
    });
    assert.deepEqual(result, target);
    const activeRoute = ['source', 'source:3,64,4', 'source:4,64,4', 'target', 'well'];
    if (!resumed) activeRoute.unshift('well');
    if (gated) activeRoute.splice(-1, 0, 'gate');
    assert.deepEqual(route, activeRoute);
    assert.equal(bucket, 'minecraft:water_bucket');
  });
}
