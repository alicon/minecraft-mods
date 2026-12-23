import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

// Default to a narrow causeway with a drop after the first safe tile.
// An arena uses the 17x17 dry floor from the real Dragon smoke test.
async function retreat({ dragon, breath = true, arena, owner, creeper } = {}) {
  if (dragon) dragon.getVelocity ??= () => ({ x: 0, y: 0, z: 0 });
  const cloud = { location: arena?.cloud ?? { x: 0.5, y: 72.5, z: 0.5 } };
  const dimension = {
    id: "minecraft:the_end",
    getEntities({ type }) {
      if (type === "dog") return [dog];
      if (type === "minecraft:ender_dragon" && dragon) return [dragon];
      if (type === "minecraft:creeper" && creeper) return creeper();
      return type === "minecraft:area_effect_cloud" && (typeof breath === "function" ? breath() : breath) ? [cloud] : [];
    },
    getBlock({ x, y, z }) {
      x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
      const floor = arena?.floor ? arena.floor(x, y, z) : arena
        ? y === Math.floor(arena.cloud.y) - 1 && Math.abs(x - Math.floor(arena.cloud.x)) <= 8
          && Math.abs(z - Math.floor(arena.cloud.z)) <= 8
        : y === 71 && x >= 2 && x <= 8 && z === 0;
      if (arena?.mat && !arena.removedMat && x === arena.mat.x && y === arena.mat.y && z === arena.mat.z) {
        return { typeId: "mushroom_yorkie:camp_mat", y, location: { x, y, z } };
      }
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
    dimension, id: "original", location: arena?.start ?? { x: 2.5, y: 72, z: 0.5 }, isOnGround: true,
    getComponent: id => id === "minecraft:is_tamed" ? { tamedToPlayer: owner } : undefined,
    getDynamicProperty(id) {
      if (id === "expedition_camp" && arena?.mat) return JSON.stringify({ ...arena.mat, dimension: dimension.id });
    },
    getProperty(id) { return { flight: "ground", home_goal: this.goal, ordered_sit: this.sitting }[id]; },
    triggerEvent(event) { this.goal = event === "home_camp" ? "camp" : "idle"; },
    getVelocity: () => velocity,
    setRotation() {},
    getHeadLocation() { return { ...this.location, y: this.location.y + 0.5 }; },
    applyImpulse({ x, y, z }) {
      assert.equal(y, 0);
      velocity.x += x; velocity.z += z;
    },
    step(height = 0) {
      this.location.y = (arena ? Math.floor(arena.cloud.y) : 72) + height;
      this.isOnGround = height === 0;
      update();
      this.location.x += velocity.x;
      this.location.z += velocity.z;
      if (!arena) assert.equal(this.location.z, 0.5);
      return this.location.x;
    },
  };
  if (owner) owner.dimension = dimension;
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
  // The body can still be outside its warning range on the approach.
  const dragon = {
    location: { x: -11.2, y: 73.8, z: 0.5 },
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
  const dragon = { location: { x: 8.5, y: 88, z: 0.5 }, getHeadLocation: () => head };
  const dog = await retreat({ dragon, breath: false });
  assert.equal(dog.step(), 2.5);
  assert.notEqual(dog.goal, "camp");
  head.y = 74;
  dragon.location.y = 73;
  dog.sitting = true;
  for (let i = 0; i < 5; i++) assert.equal(dog.step(), 2.5);

  head.x = 8.5;
  const exposed = await retreat({ dragon });
  for (let i = 0; i < 17; i++) exposed.step();
  assert.ok(exposed.location.x > 7.5);
});

// #3025 public Linux control. The dog observations precede these direct
// Dragon hits by two ticks. Neither head was within the seven-block warning.
const lowSweep = [
  {
    dog: { x: 10.313695907592773, y: 72, z: 0.4214583933353424 },
    body: { x: 12.038999557495117, y: 73.85689544677734, z: 9.530488014221191 },
    head: { x: 15.778106689453125, y: 74.85689544677734, z: 5.244845390319824 },
  },
  {
    dog: { x: 10.021028518676758, y: 72.87518310546875, z: -1.1237294673919678 },
    body: { x: 17.178848266601562, y: 72.15853118896484, z: 3.564161777496338 },
    head: { x: 19.883731842041016, y: 73.15853118896484, z: -1.4389629364013672 },
  },
];
const horizontalDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

for (const [index, pose] of lowSweep.entries()) {
  test(`a low sweep triggers escape before the distant head at hit ${index + 1} (#3025)`, async () => {
    const cloud = { x: 10.5, y: 72.5, z: 0.5 };
    const dragon = { location: pose.body, getHeadLocation: () => pose.head };
    const dog = await retreat({ dragon, breath: false, arena: { cloud, start: { ...pose.dog } } });
    assert.ok(horizontalDistance(pose.dog, pose.head) > 7);
    dog.step(pose.dog.y - 72);
    assert.equal(dog.goal, "camp");
    assert.ok(horizontalDistance(dog.location, pose.body) > horizontalDistance(pose.dog, pose.body));
    for (let i = 0; i < 16; i++) dog.step();
    assert.ok(horizontalDistance(dog.location, pose.body) > 10);
  });
}

test("the dog can clear the low body from underneath on a one-sided dry route (#3025)", async () => {
  const head = { x: -6.5, y: 74, z: 0.5 };
  const dragon = { location: { x: 0.5, y: 73, z: 0.5 }, getHeadLocation: () => head };
  const start = { x: 0.5, y: 72, z: 0.5 };
  const floor = (x, y, z) => y === 71 && z === 0 && x >= 0 && x <= 12;
  const dog = await retreat({ dragon, breath: false, arena: { cloud: start, start: { ...start }, floor } });
  dog.sitting = true;
  assert.equal(dog.step(), start.x);
  assert.notEqual(dog.goal, "camp");
  dog.sitting = false;
  for (let tick = 0; tick < 32; tick++) {
    if (tick >= 3) {
      head.x -= 0.25;
      dragon.location.x -= 0.05;
    }
    dog.step();
    assert.ok(floor(Math.floor(dog.location.x), 71, Math.floor(dog.location.z)), "left dry footing");
  }
  assert.ok(dog.location.x > 8.5, "stopped at the breath search limit");
  assert.ok(horizontalDistance(dog.location, dragon.location) > 10);
});

test("the dog resumes normal goals with its owner when the low body leaves (#3025)", async () => {
  const head = { x: -7.5, y: 88, z: 0.5 };
  const dragon = { location: { x: -6.5, y: 73, z: 0.5 }, getHeadLocation: () => head };
  const owner = {
    getGameMode: () => 0,
    getComponent: () => ({ currentValue: 20 }),
    onScreenDisplay: { setActionBar() {} },
    location: { x: 2.5, y: 72, z: 0.5 },
  };
  const dog = await retreat({ dragon, breath: false, owner });
  // The body warning does not require a low head or a previous hit.
  assert.ok(dog.step() > 2.5);
  assert.equal(dog.goal, "camp");
  dragon.location.y = 87;
  for (let i = 0; i < 3; i++) dog.step();
  assert.equal(dog.goal, "idle");
  const stoppedAt = dog.location.x;
  assert.equal(dog.step(), stoppedAt);
});

test("a real cloud still has seven blocks of clearance (#3025)", async () => {
  const cloud = { x: 0.5, y: 72.5, z: 0.5 };
  const start = { x: 7.7, y: 72, z: 0.5 };
  const dog = await retreat({ arena: { cloud, start } });
  assert.equal(dog.step(), 7.7);
  assert.notEqual(dog.goal, "camp");
});

function boundedWarning() {
  // The original dog braked here during an observed low pass on Linux BDS.
  // Both markers were low, with no complete outward route on the built pad.
  const start = { x: 6.512453079223633, y: 72, z: -2.07277774810791 };
  const body = { x: 12.179911613464355, y: 75.22663116455078, z: 1.860443115234375 };
  const head = { x: 9.62079906463623, y: 76.22663116455078, z: -3.2187891006469727 };
  const dragon = { location: body, getHeadLocation: () => head };
  const floor = (x, y, z) => y === 71 && x >= 4 && x <= 19 && z >= -7 && z <= 7;
  return { start, body, head, dragon, floor };
}

test("a low sweep on a bounded pad still permits a dry step away (#3033)", async () => {
  const { start, body, head, dragon, floor } = boundedWarning();
  const dog = await retreat({ dragon, breath: false, arena: { cloud: start, start: { ...start }, floor } });
  assert.ok(dog.step() < start.x, "stalled despite a dry outward step");
  for (const mark of [body, head]) {
    assert.ok(horizontalDistance(dog.location, mark) > horizontalDistance(start, mark));
  }
  for (let tick = 0; tick < 9; tick++) {
    dog.step();
    assert.ok(floor(Math.floor(dog.location.x), 71, Math.floor(dog.location.z)), "left the dry pad");
  }
  assert.ok(dog.location.x < 5.2, "paused on the first waypoint until the periodic replan");
});

test("a body warning leaves the breath rule intact when no dry exit exists (#3033)", async () => {
  const cloud = { x: 2.5, y: 72.5, z: 0.5 };
  const start = { x: 3.5, y: 72, z: 0.5 };
  const body = { x: 1.5, y: 73, z: 0.5 };
  const dragon = { location: body, getHeadLocation: () => ({ x: -4.2, y: 74, z: 0.5 }) };
  const floor = (x, y, z) => y === 71 && x >= 2 && x <= 5 && z === 0;
  const dog = await retreat({ dragon, arena: { cloud, start, floor } });
  for (let tick = 0; tick < 18; tick++) assert.equal(dog.step(), 3.5);
  assert.equal(dog.goal, "camp");
});

test("a rising Dragon clears the obsolete outward step (#3033)", async () => {
  const { start, body, head, dragon, floor } = boundedWarning();
  const dog = await retreat({ dragon, breath: false, arena: { cloud: start, start: { ...start }, floor } });
  const first = dog.step();
  assert.ok(first < start.x);
  body.y = 90;
  head.y = 91;
  for (let i = 0; i < 5; i++) assert.equal(dog.step(), first, "followed an obsolete low-body step under high flight");
});

test("new breath replaces a partial route that points into the cloud (#3033)", async () => {
  const { start, dragon, floor } = boundedWarning();
  const cloud = { x: 4.8, y: 72.5, z: -2.0 };
  let present = false;
  const dog = await retreat({ dragon, breath: () => present, arena: { cloud, start: { ...start }, floor } });
  assert.ok(dog.step() < start.x);
  present = true;
  const initial = horizontalDistance(dog.location, cloud);
  dog.step();
  assert.ok(horizontalDistance(dog.location, cloud) > initial, "did not immediately flee the new cloud");
});

test("step across an incoming Dragon's path instead of racing it to the edge (#3033)", async () => {
  // Two body samples ten ticks apart from the fatal pass in job 158443444418.
  const start = { x: 10.60455, y: 72, z: 1.5 };
  const body = { x: 17.89925, y: 70.19135, z: 0.56239 };
  const head = { x: 12.21176, y: 71.19135, z: 0.55057 };
  const velocity = { x: (10.70284 - body.x) / 10, y: 0, z: (1.34653 - body.z) / 10 };
  const floor = (x, y, z) => y === 71 && x >= 4 && x <= 19 && z >= -7 && z <= 7;
  const dragon = { location: body, getHeadLocation: () => head, getVelocity: () => velocity };
  const dog = await retreat({ dragon, breath: false, arena: { cloud: start, start: { ...start }, floor } });
  for (let tick = 0; tick < 10; tick++) {
    dog.step();
    for (const point of [body, head]) {
      point.x += velocity.x;
      point.z += velocity.z;
    }
  }
  assert.ok(dog.location.z > start.z + 3, JSON.stringify(dog.location));
  assert.ok(floor(Math.floor(dog.location.x), 71, Math.floor(dog.location.z)));
});

test("a passing Dragon cannot steer the dog off a narrow causeway (#3033)", async () => {
  const start = { x: 10.5, y: 72, z: 1.5 };
  const dragon = {
    location: { x: 17.9, y: 70, z: 0.5 },
    getHeadLocation: () => ({ x: 12.2, y: 71, z: 0.5 }),
    getVelocity: () => ({ x: -0.72, y: 0, z: 0 }),
  };
  const floor = (x, y, z) => y === 71 && x >= 4 && x <= 19 && z === 1;
  const dog = await retreat({ dragon, breath: false, arena: { cloud: start, start: { ...start }, floor } });
  dog.step();
  assert.equal(dog.location.z, start.z);
  assert.ok(dog.location.x < start.x);
});

test("an incoming low body warns before reaching the static collision buffer (#3033)", async () => {
  // Body and head at the first hit of bounded run 6, with the last live dog
  // sample two ticks before it. Model one scan of prior movement using the
  // measured horizontal speed from observed run 4, reflected toward the dog.
  const start = { x: 10.195699691772461, y: 72, z: 1.5 };
  const body = { x: 1.1253886222839355, y: 73.8853988647461, z: 2.3928720951080322 };
  const head = { x: 0.7758400440216064, y: 74.8853988647461, z: 8.069620132446289 };
  const speed = { x: 0.7637310028076172, y: 0, z: -0.12743473052978516 };
  const floor = (x, y, z) => y === 71 && x >= 4 && x <= 19 && z >= -7 && z <= 7;
  for (const [direction, height, shouldFlee] of [[1, 0, true], [-1, 0, false], [1, 16, false]]) {
    const prior = point => ({ x: point.x - 3 * speed.x, y: point.y + height, z: point.z - 3 * speed.z });
    const location = prior(body);
    const dragon = {
      location, getHeadLocation: () => prior(head),
      getVelocity: () => ({ x: direction * speed.x, y: 0, z: direction * speed.z }),
    };
    const dog = await retreat({ dragon, breath: false, arena: { cloud: start, start: { ...start }, floor } });
    assert.ok(horizontalDistance(start, location) > 10);
    assert.ok(horizontalDistance(start, prior(head)) > 7);
    dog.step();
    if (shouldFlee) {
      assert.equal(dog.goal, "camp");
      assert.ok(horizontalDistance(dog.location, body) > horizontalDistance(start, body));
    } else {
      assert.notEqual(dog.goal, "camp");
      assert.deepEqual(dog.location, start);
    }
  }
});

function padEdgeOwnerRetreat() {
  // The dog waited at this dry edge for 300 ticks before the fatal pass in
  // moving-body run 5. The owner was still alive, across the arena.
  const start = { x: 4.153724670410156, y: 72, z: -1.7407550811767578 };
  const body = { x: 9.396621704101562, y: 72.49031829833984, z: -3.766662120819092 };
  const head = { x: 13.19534683227539, y: 73.49031829833984, z: 0.46622610092163086 };
  const dragon = { location: body, getHeadLocation: () => head };
  const floor = (x, y, z) => y === 71 && x >= 4 && x <= 19 && z >= -7 && z <= 7;
  const owner = {
    getGameMode: () => 0,
    getComponent: () => ({ currentValue: 20 }),
    onScreenDisplay: { setActionBar() {} },
    location: { x: 7.630026817321777, y: 72, z: 7.251923561096191 },
  };
  return { start, body, head, dragon, floor, owner };
}

test("after a low pass the dog can rejoin its distant owner (#3033)", async () => {
  const { start, body, head, dragon, floor, owner } = padEdgeOwnerRetreat();
  const dog = await retreat({ dragon, breath: false, owner, arena: { cloud: start, start: { ...start }, floor } });
  dog.step();
  assert.equal(dog.goal, "camp");
  body.y = 90;
  head.y = 91;
  for (let tick = 0; tick < 20; tick++) dog.step();
  assert.ok(horizontalDistance(dog.location, owner.location) > 4);
  assert.equal(dog.goal, "idle", "remained in camp with a safe owner across the pad");
});

for (const lastingOrder of ["breath", "creeper", "marked mat", "moved mat"]) {
  test(`a temporary dodge preserves retreat after ${lastingOrder} (#3033)`, async () => {
    const { start, body, head, dragon, floor, owner } = padEdgeOwnerRetreat();
    let hazard = false;
    const cloud = { x: 5.5, y: 72.5, z: -0.5 };
    const mat = lastingOrder.endsWith("mat") ? { x: 4, y: 72, z: 1 } : undefined;
    const creeper = { id: "creeper", location: { x: 6.5, y: 72, z: -1.5 },
      getHeadLocation: () => ({ x: 6.5, y: 72.5, z: -1.5 }), getComponent: () => ({ currentValue: 20 }) };
    const dog = await retreat({
      dragon, owner, breath: () => hazard && lastingOrder === "breath",
      creeper: () => hazard && lastingOrder === "creeper" ? [creeper] : [],
      arena: { cloud, start: { ...start }, floor, mat, removedMat: lastingOrder === "moved mat" },
    });
    dog.step();
    assert.equal(dog.goal, "camp");
    hazard = true;
    for (let tick = 0; tick < 3; tick++) dog.step();
    hazard = false;
    body.y = 90;
    head.y = 91;
    for (let tick = 0; tick < 25; tick++) dog.step();
    assert.equal(dog.goal, "camp");
  });
}

// #3025: the first magic hit came after 24 stationary ticks. The next one
// killed the original dog just 0.23 blocks from that entry on a dry 17x17 pad.
for (const [pose, dx, dz, cloudX = 7.5, cloudZ = -2.5] of [
  ["entry", 0, 2.25],
  ["a fractional cloud center", 0, 2.25, 7.9, -2.4],
  ["the first hit", 7.729894638061523 - 7.5, -0.20973117649555206 + 2.5],
]) {
  test(`a dog off the block center flees from every breath direction at ${pose} (#3025)`, async () => {
    const cloud = { x: cloudX, y: 73.5, z: cloudZ };
    for (const [x, z] of [[dx, dz], [dz, -dx], [-dx, -dz], [-dz, dx]]) {
      const start = { x: cloud.x + x, y: 73, z: cloud.z + z };
      const dog = await retreat({ arena: { cloud, start } });
      let distance = Math.hypot(x, z);
      for (let tick = 0; tick < 20; tick++) {
        dog.step();
        const next = Math.hypot(dog.location.x - cloud.x, dog.location.z - cloud.z);
        if (distance <= 7) assert.ok(next > distance, `stalled at ${x},${z} on tick ${tick}`);
        distance = next;
      }
      assert.ok(distance > 7, "still exposed to the next magic hit");
    }
  });
}

test("the last tenth of a block still matters at the assigned camp mat (#3025)", async () => {
  const cloud = { x: 7.5, y: 73.5, z: -2.5 };
  const start = { x: 8.5, y: 73, z: 4.4 };
  const mat = { x: 8, y: 73, z: 4 };
  const dog = await retreat({ arena: { cloud, start, mat } });
  dog.step();
  assert.ok(Math.hypot(dog.location.x - cloud.x, dog.location.z - cloud.z) > 7);
  assert.equal(dog.location.z, 4.5);
});
