import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

// A Nether arrival with a single stone tile under the owner and magma all around.
async function crossing({ safe = false, sitting = false } = {}) {
  const home = { id: "minecraft:overworld", getBlock: p => block(p, 230), getBlockBelow: p => p };
  const nether = { id: "minecraft:nether", getBlockBelow: p => p, getBlock: p =>
    block(p, 100, safe || Math.floor(p.x) === 8 && Math.floor(p.z) === 8) };
  function block({ x, y, z }, floor, stone = true) {
    return { isAir: y > floor, typeId: y > floor ? "minecraft:air" : stone ? "minecraft:stone" : "minecraft:magma",
      location: { x, y, z }, y };
  }
  const start = { x: 24.5, y: 231, z: 8.5 };
  const arrival = { x: 8.5, y: 101, z: 8.5 };
  const owner = { id: "owner", isValid: true, dimension: home, location: { ...start, z: 7 } };
  const moves = [];
  const dog = {
    id: "original", isValid: true, dimension: home, location: start,
    getProperty: key => ({ ordered_sit: sitting, home_goal: "idle" })[key],
    getComponent: key => ({ "minecraft:health": { currentValue: 20 },
      "minecraft:is_tamed": { tamedToPlayerId: owner.id } })[key],
    tryTeleport(location, { dimension }) {
      moves.push([dimension.id, location.x, location.y, location.z]);
      Object.assign(dog, { dimension, location });
      return true;
    },
  };
  let subscribe;
  const system = {
    currentTick: 510,
    runInterval() {},
    async waitTicks(ticks) {
      system.currentTick += ticks;
      // 1.26.70.3, attempt 10. The owner drifted across the corner while landing.
      if (system.currentTick === 520) owner.location = { x: 9.05883694, y: 101, z: 7.94116354 };
      if (system.currentTick >= 545) owner.location = arrival;
    },
  };
  const world = {
    getAllPlayers: () => [owner], getEntity: () => dog,
    afterEvents: {
      playerDimensionChange: { subscribe(fn) { subscribe = fn; } },
      playerLeave: { subscribe() {} }, worldLoad: { subscribe(fn) { fn(); } },
    },
  };
  const context = createContext();
  const modules = new Map();
  for (const [id, exports] of Object.entries({
    "@minecraft/server": { system, world, BlockVolume: class {}, LocationInUnloadedChunkError: Error,
      LocationOutOfWorldBoundariesError: Error },
    "./yorkie.js": { YORKIE: "dog", storage: key => key, BED: "", HOUSE: "" },
    "./ownership.js": { recordedPetOf: () => dog },
  })) modules.set(id, new SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  }, { context }));
  const scripts = new URL("../../../mods/mushroom-the-yorkie/bedrock/behavior_pack/scripts/", import.meta.url);
  for (const file of ["expedition-travel", "home-blocks"]) {
    const source = await readFile(new URL(file + ".js", scripts), "utf8");
    modules.set("./" + file + ".js", new SourceTextModule(source, { context }));
  }
  const travel = modules.get("./expedition-travel.js");
  await travel.link(id => modules.get(id));
  await travel.evaluate();
  travel.namespace.installExpeditionTravel();
  const event = { fromDimension: home, toDimension: nether, toLocation: arrival, fromLocation: owner.location, player: owner };
  Object.assign(owner, { dimension: nether, location: arrival });
  subscribe(event);
  await new Promise(resolve => setImmediate(resolve));
  return moves;
}

test("a landing retry never spends the owner’s only safe tile on the dog (#1801)", async () => {
  assert.deepEqual(await crossing(), []);
});

test("a following dog can land beside the owner while a seated dog stays home", async () => {
  const [spot] = await crossing({ safe: true });
  assert.equal(spot[0], "minecraft:nether");
  assert.equal(Math.hypot(spot[1] - 8.5, spot[3] - 8.5), 1);
  assert.deepEqual(await crossing({ safe: true, sitting: true }), []);
});
