import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

test("the retreat probe accepts a fresh perched breath cloud without a fireball", async () => {
  const stale = { id: "stale", location: { x: 8.5, y: 63, z: 0 } };
  const breath = { id: "breath", location: { ...stale.location } };
  const emitted = [];
  const event = { subscribe() {} };
  let runProbe;
  let ticks = 0;
  let retreatTick = Infinity;
  const owner = {
    teleport(location, options) {
      this.location = location;
      if (options?.dimension) this.dimension = options.dimension;
    },
    addEffect() {},
  };
  const dog = {
    id: "original",
    isValid: true,
    get location() {
      return ticks >= retreatTick ? { x: 13.5, y: 63, z: 0 } : this.position;
    },
    teleport(location) {
      this.position = location;
      retreatTick = ticks + 2;
    },
    getComponent(type) {
      return type === "minecraft:tameable" ? { tame: () => true } : { currentValue: 14 };
    },
    getProperty() { return "camp"; },
  };
  const end = {
    id: "minecraft:the_end",
    fillBlocks() {},
    spawnEntity(_type, position) {
      dog.position = position;
      return dog;
    },
    getEntities({ type }) {
      if (type === "minecraft:ender_dragon") return [{ location: { x: 0, y: 69, z: 0 } }];
      // Replay the native cloud at the close perch position. The observer at
      // the old staging point gets no breath, just as in the failed trial.
      return ticks >= 10 && owner.location.x < 10 ? [stale, breath] : [stale];
    },
  };
  const world = {
    getDimension: name => name === "the_end" ? end : { id: "minecraft:overworld" },
    tickingAreaManager: { async createTickingArea() {} },
    afterEvents: {
      worldLoad: { subscribe(callback) { runProbe = callback; } },
      entitySpawn: event,
      projectileHitBlock: event,
      projectileHitEntity: event,
    },
  };
  const context = createContext({ console: { warn: line => emitted.push(line) } });
  const probe = new SourceTextModule(await readFile(new URL(
    "../../../scripts/fixtures/mushroom-bedrock-expedition-dragon.js", import.meta.url,
  ), "utf8"), { context });
  const mocks = {
    "@minecraft/server": {
      BlockVolume: class {},
      GameMode: { Survival: "survival" },
      system: { async waitTicks(amount) { ticks += amount; } },
      world,
    },
    "@minecraft/server-gametest": { spawnSimulatedPlayer: () => owner },
  };
  await probe.link(name => new SyntheticModule(Object.keys(mocks[name]), function () {
    for (const [key, value] of Object.entries(mocks[name])) this.setExport(key, value);
  }, { context }));
  await probe.evaluate();
  await runProbe();

  const reports = Object.fromEntries(emitted.map(line => {
    const space = line.indexOf(" ");
    return [line.slice(0, space), line.slice(space + 1)];
  }));
  assert.equal(reports.MUSHROOM_TEST_FAIL, undefined);
  assert.deepEqual(JSON.parse(reports.MUSHROOM_EXPEDITION_DRAGON_CLOUD_OBSERVED), {
    clouds: [[breath.id, breath.location]],
    fireballs: 0,
    impacts: 0,
  });
  assert.equal(JSON.parse(reports.MUSHROOM_EXPEDITION_DRAGON_CLOUD_RETREAT).originalId, dog.id);
});
