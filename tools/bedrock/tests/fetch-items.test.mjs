import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

const SCRIPTS = new URL("../../../mods/mushroom-the-yorkie/bedrock/behavior_pack/scripts/", import.meta.url);
const BALL = "mushroom_yorkie:yorkie_ball";
const OWNER = "owner";

async function start(clock, mode = "survival") {
  const callbacks = {};
  const event = name => ({ subscribe(callback) { callbacks[name] = callback; } });
  const timers = [];
  const system = {
    get currentTick() { return clock.tick; },
    run(callback) { this.runTimeout(callback, 1); },
    runTimeout(callback, delay) { timers.push({ tick: clock.tick + delay, callback }); },
  };
  const world = {
    getAbsoluteTime: () => clock.absolute,
    beforeEvents: { itemUse: event("use"), entityItemPickup: event("pickup") },
    afterEvents: { entityItemDrop: event("drop"), entityLoad: event("load") },
  };
  class Player {
    id = OWNER;
    isValid = true;
    selectedSlotIndex = 0;
    item = stack();
    dimension = { spawnItem: held => { this.thrown = looseItem(held); return this.thrown; } };
    getHeadLocation() { return { x: 0, y: 2, z: 0 }; }
    getViewDirection() { return { x: 1, y: 0, z: 0 }; }
    getGameMode() { return mode; }
    getComponent() {
      return { container: {
        getItem: () => this.item,
        setItem: (_slot, held) => { this.item = held; },
      } };
    }
  }
  const context = createContext({});
  const stubs = {
    "@minecraft/server": { world, system, GameMode: { Creative: "creative" }, Player },
    "./home-blocks.js": { blockAt: () => ({ isAir: true }) },
  };
  const modules = Object.fromEntries(Object.entries(stubs).map(([path, exports]) => [
    path, new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context }),
  ]));
  for (const file of ["yorkie.js", "fetch-items.js"]) {
    modules["./" + file] = new SourceTextModule(await readFile(new URL(file, SCRIPTS), "utf8"), { context });
  }
  const toy = modules["./fetch-items.js"];
  await toy.link(path => modules[path]);
  await toy.evaluate();
  toy.namespace.installToyEvents();
  const player = new Player();
  return {
    advance(ticks, daylight) {
      for (let i = 0; i < ticks; i++) {
        clock.tick++;
        if (daylight) clock.absolute++;
        for (const timer of timers.filter(timer => timer.tick === clock.tick)) timer.callback();
      }
    },
    use() {
      const use = { source: player, itemStack: player.item, cancel: false };
      callbacks.use(use);
      assert.equal(use.cancel, true);
      this.advance(1, false);
      assert.equal(player.item?.amount, mode === "creative" ? 1 : undefined);
      return player.thrown;
    },
    drop(item) {
      callbacks.drop({ entity: player, items: [item] });
    },
    load(item) {
      callbacks.load({ entity: item });
    },
    assertEligibility(item, eligible, pickupAllowed = eligible) {
      const pickup = { item, cancel: false };
      callbacks.pickup(pickup);
      assert.equal(toy.namespace.availableToy(item), eligible, "dog fetch");
      assert.equal(!pickup.cancel, pickupAllowed, "player pickup");
      assert.equal(item.getDynamicProperty(toy.namespace.THROWER), OWNER);
    },
  };
}

function stack(properties = new Map()) {
  return {
    typeId: BALL,
    amount: 1,
    clone: () => stack(new Map(properties)),
    getDynamicProperty: key => properties.get(key),
    setDynamicProperty: (key, value) => properties.set(key, value),
  };
}

function looseItem(held) {
  const properties = new Map();
  const tags = new Set();
  return {
    id: "ball",
    typeId: "minecraft:item",
    isValid: true,
    getComponent: () => ({ itemStack: held }),
    getDynamicProperty: key => properties.get(key),
    setDynamicProperty: (key, value) => properties.set(key, value),
    addTag: tag => tags.add(tag),
    hasTag: tag => tags.has(tag),
    applyImpulse() {},
    remove() { this.isValid = false; },
  };
}

for (const daylight of [true, false]) {
  test(`a thrown ball unlocks at twelve simulation ticks with daylight ${daylight ? "on" : "off"}`, async () => {
    const game = await start({ tick: 50, absolute: 1000 });
    const item = game.use();
    game.assertEligibility(item, false);
    game.advance(11, daylight);
    game.assertEligibility(item, false);
    game.advance(1, daylight);
    game.assertEligibility(item, true);
  });
}

test("a loose ball saved during grace is eligible after restart with the clock still frozen", async () => {
  const clock = { tick: 50, absolute: 1000 };
  const game = await start(clock);
  const item = game.use();
  game.advance(4, false);
  game.assertEligibility(item, false);

  const restarted = await start({ ...clock });
  restarted.load(item);
  restarted.assertEligibility(item, true);
});

test("a re-marked drop keeps its full grace when the old timer expires", async () => {
  const game = await start({ tick: 50, absolute: 1000 });
  const item = game.use();
  game.advance(5, false);
  game.drop(item);
  game.advance(7, false);
  game.assertEligibility(item, false);
  game.advance(5, false);
  game.assertEligibility(item, true);
});

for (const daylight of [true, false]) {
  test(`a loose practice copy expires after 400 simulation ticks with daylight ${daylight ? "on" : "off"}`, async () => {
    const game = await start({ tick: 50, absolute: 1000 }, "creative");
    const item = game.use();
    game.advance(400, daylight);
    game.assertEligibility(item, true, false);
    assert.equal(item.isValid, true);
    game.advance(1, daylight);
    game.assertEligibility(item, false, false);
    assert.equal(item.isValid, false);
  });
}

test("an old practice copy disappears on load in the next session", async () => {
  const clock = { tick: 50, absolute: 1000 };
  const game = await start(clock, "creative");
  const item = game.use();
  game.advance(12, false);
  game.assertEligibility(item, true, false);

  const restarted = await start({ ...clock }, "creative");
  restarted.load(item);
  assert.equal(item.isValid, false);
});
