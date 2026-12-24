import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

const SCRIPTS = new URL("../../../mods/mushroom-the-yorkie/bedrock/behavior_pack/scripts/", import.meta.url);

// Run the pack's care interval with one dry, unobstructed mattress.
async function night(type) {
  let update;
  const system = { currentTick: 0, runInterval: callback => { update = callback; } };
  const air = { isAir: true };
  const floor = { x: 0, y: 63, z: 0, location: { x: 0, y: 63, z: 0 } };
  const dimension = {
    id: "minecraft:overworld", heightRange: { min: -64, max: 320 },
    getEntities: query => query.families ? [] : [dog],
    getBlocks: () => ({ getBlockLocationIterator: () => [block.location] }),
    getBlock: ({ x, y, z }) => {
      if (Math.floor(x) !== 0 || Math.floor(z) !== 0) return air;
      return y === 63 ? floor : y === 64 ? block : air;
    },
    getBlockBelow: () => floor,
  };
  const block = { x: 0, y: 64, z: 0, location: { x: 0, y: 64, z: 0 }, dimension,
    typeId: "mushroom_yorkie:" + type, permutation: { getState: () => "north" } };
  const goals = [];
  const dog = {
    id: "dog", isValid: true, dimension, location: { x: 1.11, y: 65, z: 1.11 }, isOnGround: false,
    getComponent: name => name === "minecraft:is_tamed" ? {} : undefined,
    getProperty: name => ({ "mushroom_yorkie:flight_mode": "ground",
      "mushroom_yorkie:home_goal": goals.at(-1) ?? "idle" })[name],
    getAllBlocksStandingOn: () => [],
    triggerEvent: name => goals.push(name.split("home_")[1]),
    tryTeleport(location, options) {
      assert.ok(this.isOnGround && options.checkForBlocks);
      this.location = location;
      return true;
    },
  };
  const world = { getDay: () => 1, getTimeOfDay: () => 14500,
    getDimension: name => name === "overworld" ? dimension : { getEntities: () => [] } };
  const context = createContext({});
  const server = { system, world, BlockVolume: class {}, InvalidEntityError: class {},
    LocationInUnloadedChunkError: class {}, LocationOutOfWorldBoundariesError: class {} };
  const modules = { "@minecraft/server": new SyntheticModule(Object.keys(server), function () {
    for (const [key, value] of Object.entries(server)) this.setExport(key, value);
  }, { context }) };
  for (const name of ["yorkie.js", "home-blocks.js", "domestic-care.js"]) {
    modules["./" + name] = new SourceTextModule(await readFile(new URL(name, SCRIPTS), "utf8"), { context });
  }
  const care = modules["./domestic-care.js"];
  await care.link(name => modules[name]);
  await care.evaluate();
  care.namespace.startDomesticCare();
  return { dog, block, goals, tick() { system.currentTick += 10; update(); } };
}

for (const [type, goal, height] of [["dog_bed", "bed", 3 / 16], ["doghouse", "house", 2 / 16]]) {
  test(`Mushroom lands on the ${type} corner and curls up without walking off`, async () => {
    const { dog, block, goals, tick } = await night(type);
    tick();
    assert.deepEqual(goals, [], "still airborne");
    dog.isOnGround = true;
    dog.location.y = 64 + height;
    dog.getAllBlocksStandingOn = () => [block];
    tick();
    assert.deepEqual(goals, ["sleep"]);
    assert.deepEqual({ ...dog.location }, { x: 0.5, y: 64 + height, z: 0.5 });
  });

  test(`Mushroom walks from the adjacent floor to the ${type}`, async () => {
    const { dog, goals, tick } = await night(type);
    dog.isOnGround = true;
    // BDS can report the lower floor while the paws are still sliding off the lip.
    dog.location = { x: 1.22, y: 64 + height, z: 1.22 };
    dog.getAllBlocksStandingOn = () => [{ x: 1, y: 63, z: 1 }];
    tick();
    assert.deepEqual(goals, [], "still above the floor");
    dog.location.y = 64;
    tick();
    assert.deepEqual(goals, [goal]);
    assert.equal(dog.location.y, 64);
  });
}
