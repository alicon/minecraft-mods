import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

// Stop at the first boarding attempt. The real server checks the ride and dismount.
async function startCart(ignoreClick = false) {
  const messages = [];
  let run, tick = 0, sitting = false, boarded = false;
  const clicks = [];
  const owner = {
    id: "owner",
    stopInteracting() {},
    getComponent: () => ({ container: { setItem() {} } }),
    interactWithEntity(target) {
      assert.equal(target, dog);
      clicks.push(tick);
      // BDS can report success during startup without changing the order.
      if (tick >= 20 && !ignoreClick) sitting = !sitting;
      return true;
    },
  };
  const dog = {
    id: "dog",
    getComponent(name) {
      if (name === "minecraft:tameable") return { tame: player => player === owner };
      if (name === "minecraft:is_tamed") return { tamedToPlayerId: owner.id };
    },
    getProperty: key => key === "mushroom_yorkie:ordered_sit" && sitting,
  };
  const dimension = {
    fillBlocks() {},
    getBlock: () => ({ setType() {} }),
    spawnEntity(type) {
      if (type !== "minecraft:minecart") return dog;
      boarded = true;
      throw new Error("stop at cart");
    },
  };
  const world = {
    afterEvents: { worldLoad: { subscribe(fn) { run = fn; } } },
    tickingAreaManager: { createTickingArea() {} },
    gameRules: {}, setTimeOfDay() {}, getDimension: () => dimension,
  };
  const context = createContext({ console: { warn: line => messages.push(line) } });
  const file = new URL("../../../scripts/fixtures/mushroom-bedrock-minecart-probe.js", import.meta.url);
  const probe = new SourceTextModule(await readFile(file, "utf8"), { context });
  const mocks = {
    "@minecraft/server": {
      BlockVolume: class {}, GameMode: {}, ItemStack: class {}, world,
      system: { waitTicks(n) { tick += n; } },
    },
    "@minecraft/server-gametest": { spawnSimulatedPlayer: () => owner },
    "./minecart-exit.js": { dismountMinecartRider() {} },
  };
  await probe.link(name => new SyntheticModule(Object.keys(mocks[name]), function () {
    for (const [key, value] of Object.entries(mocks[name])) this.setExport(key, value);
  }, { context }));
  await probe.evaluate();
  await run();
  assert.equal(clicks.length, 1);
  return { boarded, messages };
}

test("the owner gets one sit input after startup before the cart appears", async () => {
  const { boarded, messages } = await startCart();
  assert.equal(boarded, true, messages.join("\n"));
});

test("an ignored sit input still fails before boarding", async () => {
  const { boarded, messages } = await startCart(true);
  assert.equal(boarded, false);
  assert.match(messages[0], /MUSHROOM_TEST_FAIL.*wrong sit order/);
});
