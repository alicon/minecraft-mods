import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

// A narrow causeway through the cloud, with a drop after the first safe tile.
async function retreat({ dragon, breath = true } = {}) {
  const cloud = { location: { x: 0.5, y: 72.5, z: 0.5 } };
  const dimension = {
    id: "minecraft:the_end",
    getEntities({ type }) {
      if (type === "dog") return [dog];
      if (type === "minecraft:ender_dragon" && dragon) return [dragon];
      return type === "minecraft:area_effect_cloud" && breath ? [cloud] : [];
    },
    getBlock({ x, y, z }) {
      x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
      const floor = y === 71 && x >= 2 && x <= 8 && z === 0;
      const typeId = x === 4 && y === 71 && this.obstacle ? this.obstacle : floor ? "minecraft:end_stone" : "minecraft:air";
      return { typeId, y, location: { x, y, z }, isAir: typeId === "minecraft:air", isLiquid: typeId === "minecraft:lava" };
    },
    getBlockBelow: p => p,
    getBlockFromRay() { return this.wall; },
    playSound() {},
  };
  let update;
  const system = { currentTick: 2, runInterval(fn, every) { update = () => {
    if (++system.currentTick % every === 0) fn();
  }; } };
  const velocity = { x: 0, y: 0, z: 0 };
  const dog = {
    dimension, id: "original", location: { x: 2.5, y: 72, z: 0.5 }, isOnGround: true,
    getComponent: id => id === "minecraft:is_tamed" ? {} : undefined,
    getDynamicProperty() {},
    getProperty(id) { return { flight: "ground", home_goal: this.goal, ordered_sit: this.sitting }[id]; },
    triggerEvent(event) { this.goal = event === "home_camp" ? "camp" : "idle"; },
    getVelocity: () => velocity,
    setRotation() {},
    applyImpulse({ x, y, z }) {
      assert.equal(y, 0);
      velocity.x += x; velocity.z += z;
    },
    step(height = 0) {
      this.location.y = 72 + height;
      this.isOnGround = height === 0;
      update();
      this.location.x += velocity.x;
      this.location.z += velocity.z;
      assert.equal(this.location.z, 0.5);
      return this.location.x;
    },
  };
  const context = createContext({});
  const event = { subscribe() {} };
  const world = {
    afterEvents: { dataDrivenEntityTrigger: event, playerPlaceBlock: event, entityHurt: event },
    getDimension: id => id === "the_end" ? dimension : { getEntities: () => [] },
  };
  const modules = new Map();
  for (const [id, exports] of Object.entries({
    "@minecraft/server": { system, world, GameMode: { Creative: 1, Spectator: 2 }, InvalidEntityError: Error,
      BlockVolume: class {}, LocationInUnloadedChunkError: Error, LocationOutOfWorldBoundariesError: Error },
    "./yorkie.js": { YORKIE: "dog", storage: key => key, FLIGHT_MODE: "flight", WALKING_AFTER_STAY: "wait", BED: "", HOUSE: "" },
    "./ownership.js": { recordedPetOf() {} },
  })) modules.set(id, new SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  }, { context }));
  const scripts = new URL("../../../mods/mushroom-the-yorkie/bedrock/behavior_pack/scripts/", import.meta.url);
  for (const file of ["expedition-camp", "expedition-footing", "home-blocks", "fetch-ground"]) {
    const source = await readFile(new URL(file + ".js", scripts), "utf8");
    modules.set("./" + file + ".js", new SourceTextModule(source, { context }));
  }
  const camp = modules.get("./expedition-camp.js");
  await camp.link(id => modules.get(id));
  await camp.evaluate();
  camp.namespace.installExpeditionCamp();
  return dog;
}

test("a wounded dog clears the breath between hits despite knockback and stops before the drop (#1640)", async () => {
  const dog = await retreat();
  dog.step();
  assert.equal(dog.goal, "camp");
  for (let i = 0; i < 19; i++) dog.step(1.1);
  assert.ok(dog.location.x - 0.5 > 7, "still in the cloud at the next magic hit");
  assert.ok(dog.location.x < 9, "carried over the edge");
  const stopped = dog.location.x;
  assert.equal(dog.step(0.5), stopped);
  for (let i = 0; i < 12; i++) assert.ok(dog.step() < 9, "overshot the safe tile on landing");
});

test("a sprint cannot cross lost footing, lava or a solid wall", async () => {
  for (const obstacle of ["minecraft:air", "minecraft:lava", "wall"]) {
    const dog = await retreat();
    dog.step();
    if (obstacle === "wall") dog.dimension.wall = {};
    else dog.dimension.obstacle = obstacle;
    for (let i = 0; i < 16; i++) assert.ok(dog.step(0.7) < 4, obstacle);
  }
});

test("no sprint while sitting or high above the path", async () => {
  const dog = await retreat();
  dog.sitting = true;
  assert.equal(dog.step(), 2.5);
  dog.sitting = false;
  for (let i = 0; i < 6; i++) assert.equal(dog.step(2.2), 2.5);
});

test("a low dragon head is dangerous before a cloud or the first hit (#1640)", async () => {
  // The body can still be more than seven blocks away on the approach.
  const dragon = {
    location: { x: -5.2, y: 73.8, z: 0.5 },
    getHeadLocation: () => ({ x: 0.5, y: 74.8, z: 0.5 }),
  };
  const dog = await retreat({ dragon, breath: false });
  assert.ok(dog.step() > 2.5);
  assert.equal(dog.goal, "camp");
  for (let i = 0; i < 20; i++) dog.step();
  assert.ok(dog.location.x > 7.5 && dog.location.x < 9);
});

test("a high flight leaves a dog alone and the dragon never blocks escape from breath", async () => {
  const head = { x: 0.5, y: 89, z: 0.5 };
  const dragon = { getHeadLocation: () => head };
  const dog = await retreat({ dragon, breath: false });
  assert.equal(dog.step(), 2.5);
  assert.notEqual(dog.goal, "camp");
  head.y = 74;
  dog.sitting = true;
  for (let i = 0; i < 5; i++) assert.equal(dog.step(), 2.5);

  head.x = 8.5;
  const exposed = await retreat({ dragon });
  for (let i = 0; i < 17; i++) exposed.step();
  assert.ok(exposed.location.x > 7.5);
});
