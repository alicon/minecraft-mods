import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

const url = new URL("../../../scripts/fixtures/mushroom-bedrock-woodland-probe.js", import.meta.url);
const context = createContext();
const fixture = new SourceTextModule(await readFile(url, "utf8") + "\nexport { measurePursuit };", { context });
const imports = {
  "@minecraft/server": { BlockVolume: null, GameMode: null, ItemStack: null, system: null,
    world: { afterEvents: { worldLoad: { subscribe() {} } } } },
  "@minecraft/server-gametest": { spawnSimulatedPlayer: null },
};
await fixture.link(name => {
  const exports = imports[name];
  return new SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  }, { context });
});
await fixture.evaluate();
const { measurePursuit } = fixture.namespace;

const at = (x, z) => ({ x, y: 231, z });
const dogStart = at(45.5, 43.5);
const squirrelStart = at(41.5, 43.5);

test("the native woodland failure sample shows actual pursuit of a sideways-moving squirrel", () => {
  // Bedrock smoke job 154963503067, final active sample at tick 67.
  const dog = at(42.1659, 44.1541);
  const squirrel = at(41.5, 44.6550);
  assert.ok(measurePursuit(dogStart, squirrelStart, dog, squirrel).progress > 0.4);
});

test("a stationary actor or a dog moving away cannot satisfy the pursuit check", () => {
  const dog = at(42.1659, 44.1541);
  const squirrel = at(41.5, 44.6550);
  assert.ok(measurePursuit(dogStart, squirrelStart, dog, squirrelStart).progress <= 0.4);
  assert.ok(measurePursuit(dogStart, squirrelStart, dogStart, squirrel).progress <= 0.4);
  assert.ok(measurePursuit(dogStart, squirrelStart, at(48.5, 43.5), squirrel).progress <= 0.4);
});
