import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

// #1574: use the position recovered from the failing Bedrock dedicated-server archive.
test("reopen loads the saved Yorkie's chunk before looking up its original ID", async () => {
  const position = { x: 17.246, y: 231, z: 6.096 };
  const areas = [];
  let load;
  const id = "-51539607549";
  const world = {
    afterEvents: { worldLoad: { subscribe(fn) { load = fn; } } },
    getDimension: () => ({}),
    getDynamicProperty: key => ({ vest_saved_dog: id, vest_saved_at: position })[key],
    tickingAreaManager: { createTickingArea: async (_, area) => areas.push(area) },
    getEntity(key) {
      assert.equal(key, id);
      assert.ok(areas.some(({ from, to }) => ["x", "z"].every(axis =>
        Math.floor(from[axis] / 16) <= Math.floor(position[axis] / 16)
          && Math.floor(to[axis] / 16) >= Math.floor(position[axis] / 16))),
      "The original dog is outside the active chunks");
      throw new Error("reached original ID lookup");
    },
  };
  const messages = [];
  const context = createContext({ console: { warn: line => messages.push(line) } });
  const code = await readFile(new URL("../../../scripts/fixtures/mushroom-bedrock-expedition-vest.js", import.meta.url), "utf8");
  const fixture = new SourceTextModule(code, { context });
  await fixture.link(name => {
    const exports = name === "@minecraft/server-gametest" ? ["spawnSimulatedPlayer"]
      : ["BlockVolume", "EntityDamageCause", "GameMode", "ItemStack", "system", "world"];
    return new SyntheticModule(exports, function () {
      for (const key of exports) this.setExport(key, key === "world" ? world : {});
    }, { context });
  });
  await fixture.evaluate();
  await load();
  assert.match(messages[0], /reached original ID lookup/);
});
