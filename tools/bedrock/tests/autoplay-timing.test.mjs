import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

async function feedFor45Seconds(startLogDelayMs) {
  let run, started, finished, reported, now = 0;
  const system = {
    currentTick: 0,
    waitTicks(ticks) {
      this.currentTick += ticks;
      assert.ok(this.currentTick < 1200, "autoplay did not finish");
      now = this.currentTick * 50;
    },
  };
  const context = createContext({
    Date: { now: () => now },
    console: {
      warn(line) {
        // Seed 7338 finished 900 ticks only 44.999 s after the server logged START.
        if (line.startsWith("MUSHROOM_PLAY_START ")) {
          now += startLogDelayMs;
          started = now;
        }
        if (line.startsWith("MUSHROOM_PLAY_PASS ")) {
          finished = now;
          reported = JSON.parse(line.slice("MUSHROOM_PLAY_PASS ".length)).elapsedSeconds;
        }
      },
      error: assert.fail,
    },
  });
  const health = { currentValue: 20, effectiveMax: 20, setCurrentValue(value) { this.currentValue = value; } };
  const dog = {
    isValid: true, teleport() {}, clearVelocity() {},
    getProperty: key => key === "mushroom_yorkie:wearing_harness",
    getComponent: key => key === "minecraft:health" ? health : { tamedToPlayerId: "owner" },
  };
  const owner = {
    id: "owner", stopMoving() {}, teleport() {}, setGameMode() {}, stopInteracting() {}, setItem() {},
    getComponent: () => ({ container: {
      clearAll() {}, size: 1, getItem: () => ({ typeId: "mushroom_yorkie:yorkie_treat", amount: 1 }),
    } }),
    interactWithEntity() {
      health.currentValue = Math.min(20, health.currentValue + 3);
      return true;
    },
  };
  const world = {
    afterEvents: { worldLoad: { subscribe(callback) { run = callback; } } },
    tickingAreaManager: { createTickingArea() {} }, gameRules: {}, setTimeOfDay() {},
    getDimension: () => ({ getEntities: () => [], fillBlocks() {}, spawnEntity: () => dog }),
  };
  const mocks = {
    "@minecraft/server": { BlockVolume: class { getSpan() {} }, GameMode: {}, ItemStack: class {}, system, world },
    "@minecraft/server-gametest": { spawnSimulatedPlayer: () => owner },
  };
  const url = new URL("../../../scripts/fixtures/mushroom-bedrock-autoplay.js", import.meta.url);
  const fixture = new SourceTextModule(await readFile(url, "utf8"), { context });
  await fixture.link(name => new SyntheticModule(Object.keys(mocks[name]), function () {
    for (const [key, value] of Object.entries(mocks[name])) this.setExport(key, value);
  }, { context }));
  await fixture.evaluate();
  fixture.namespace.startAutoplay(45, 7338, "survival-feed");
  await run();
  return { observed: finished - started, reported };
}

test("Survival feeding covers the full server interval when logging START takes a millisecond", async () => {
  const { observed, reported } = await feedFor45Seconds(1);
  assert.ok(observed >= 45000, `server saw only ${observed} ms of play`);
  assert.equal(reported, observed / 1000);
});

test("a full 45 seconds of feeding needs no extra round", async () => {
  assert.deepEqual(await feedFor45Seconds(0), { observed: 45000, reported: 45 });
});
