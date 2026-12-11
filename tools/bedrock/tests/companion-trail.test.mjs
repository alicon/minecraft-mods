import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

test("the retail trail tells the player to wait inside the arena until Mushroom catches up", async () => {
  const point = (x, z) => ({ x, y: 221, z });
  let state = {
    owner: "player", dog: "original", fedHealth: 14, phase: "complete",
    spawn: point(144.5, 232.5),
  };
  let hud;
  let load;
  let observe;
  const dog = {
    id: state.dog,
    location: point(146.5, 235.5),
    removeEffect() {},
    getComponent: type => type === "minecraft:is_tamed"
      ? { tamedToPlayerId: state.owner } : { currentValue: state.fedHealth },
  };
  const player = {
    id: state.owner,
    location: point(144.5, 235.5),
    dimension: { getEntities: () => [dog] },
    getGameMode: () => "survival",
    getComponent: () => ({ container: { getItem() {} } }),
    onScreenDisplay: { setActionBar: label => { hud = label; } },
    sendMessage() {},
  };
  const world = {
    getDynamicProperty: () => JSON.stringify(state),
    setDynamicProperty: (_key, value) => { state = JSON.parse(value); },
    getAllPlayers: () => [player],
    afterEvents: {
      playerPlaceBlock: { subscribe() {} },
      worldLoad: { subscribe: callback => { load = callback; } },
    },
  };
  const context = createContext();
  const probe = new SourceTextModule((await readFile(new URL(
    "../../mushroom-qa/mac-bedrock/companion-trail.js", import.meta.url,
  ), "utf8")).replace("const TRAIL_SEED = -1;", "const TRAIL_SEED = 714187000;"), { context });
  const api = {
    BlockVolume: class {},
    GameMode: { Survival: "survival" },
    ItemStack: class {},
    system: { runInterval: (callback, ticks) => { if (ticks === 4) observe = callback; } },
    world,
  };
  await probe.link(() => new SyntheticModule(Object.keys(api), function () {
    for (const [name, value] of Object.entries(api)) this.setExport(name, value);
  }, { context }));
  await probe.evaluate();
  load();
  await observe();
  assert.equal(hud, "TEST WALK EAST");

  // The failed run kept sending keys to X=158. A short pause before the
  // follow trigger would also leave the dog too close to start following.
  player.location = point(150.75, 235.5);
  await observe();
  assert.equal(hud, "TEST WALK EAST");
  player.location = point(152.5, 235.5);
  await observe();
  assert.equal(hud, "TEST WAIT FOR MUSHROOM");
  assert.equal(state.leg, 0);
  dog.location = point(150.5, 235.5);
  await observe();
  assert.equal(hud, "TEST WALK SOUTH");

  player.location = point(152.5, 241.5);
  await observe();
  assert.equal(hud, "TEST WAIT FOR MUSHROOM");
  assert.equal(state.leg, 1);
  dog.location = point(152.5, 239.5);
  await observe();
  assert.equal(hud, "TEST WALK WEST");

  player.location = point(140.5, 241.5);
  await observe();
  assert.equal(hud, "TEST WAIT FOR MUSHROOM");
  assert.equal(state.leg, 2);
  dog.location = point(142.5, 241.5);
  await observe();
  assert.equal(hud, "TEST TRAIL SETTLING");
});
