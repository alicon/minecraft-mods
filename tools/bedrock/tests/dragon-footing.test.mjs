import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

async function footing() {
  const context = createContext({});
  const module = new SourceTextModule(await readFile(new URL(
    "../../../mods/mushroom-the-yorkie/bedrock/behavior_pack/scripts/expedition-footing.js", import.meta.url,
  ), "utf8"), { context });
  const floor = {
    blockAt: () => ({ isAir: true }),
    distanceSquared: (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2,
    hasSafeExpeditionSupport: () => true,
    isExpeditionHazard: () => false,
  };
  await module.link(() => new SyntheticModule(Object.keys(floor), function () {
    for (const [key, value] of Object.entries(floor)) this.setExport(key, value);
  }, { context }));
  await module.evaluate();
  return module.namespace;
}

test("Mushroom keeps moving past the lethal edge of overlapping End clouds (#1640)", async () => {
  const { outsideClouds, findRetreat, canStepTo } = await footing();
  const clouds = [7.5, 6.5].map(x => ({ x, y: 72.5, z: 0.5 }));
  // Last live position before a vanilla Dragon magic death on BDS 1.26.70.3.
  const last = { x: 7.257806777954102, y: 72, z: 6.443234443664551 };
  assert.equal(outsideClouds(clouds, last), false);
  const route = findRetreat({}, last, undefined, clouds);
  assert.ok(route.length);
  let from = last;
  for (const step of route) {
    assert.ok(canStepTo({}, clouds, from, step));
    from = step;
  }
  assert.ok(clouds.every(c => Math.hypot(from.x - c.x, from.z - c.z) > 7));
  assert.equal(canStepTo({}, clouds, from, last), false);
});

test("a dog under the center of the breath can plan all the way to safe ground", async () => {
  const { findRetreat, outsideClouds } = await footing();
  const center = { x: 0.5, y: 72, z: 0.5 };
  const route = findRetreat({}, center, undefined, [center]);
  assert.ok(route.length > 7);
  assert.ok(outsideClouds([center], route.at(-1)));
});
