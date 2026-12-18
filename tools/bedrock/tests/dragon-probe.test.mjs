import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

async function exercise(loss) {
  const stale = { id: "stale", location: { x: 8.5, y: 63, z: 0 } };
  const breath = { id: "breath", location: { ...stale.location } };
  const emitted = [];
  const event = { subscribe() {} };
  const on = {};
  const hook = key => ({ subscribe(fn) { on[key] = fn; } });
  let runProbe;
  let ticks = 0;
  let retreatTick = Infinity;
  let count = 0;
  const owner = {
    id: "originalOwner",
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
      assert.ok(this.isValid, "read the location of a lost dog");
      if (ticks < retreatTick) return this.position;
      return { x: loss === "edge" ? 14.45 : 15.5, y: 63, z: 0 };
    },
    teleport(location) {
      this.position = location;
      retreatTick = ticks + 2;
    },
    getComponent(type) {
      const currentValue = loss === "late-damage" && ticks >= retreatTick + 20 ? 11 : 14;
      return type === "minecraft:tameable" ? { tame: () => true } : { currentValue };
    },
    getProperty() { return "camp"; },
  };
  const end = {
    id: "minecraft:the_end",
    fillBlocks() {},
    spawnEntity(_type, position) {
      count++;
      dog.position = position;
      return dog;
    },
    getEntities({ type }) {
      if (type === "minecraft:ender_dragon") return [{
        location: { x: 0, y: 69, z: 0 },
        getHeadLocation: () => ({ x: loss === "swoop" ? 10.75 : 1, y: 64, z: 0 }),
      }];
      // Replay the native cloud at the close perch position. The observer at
      // the old staging point gets no breath, just as in the failed trial.
      if (ticks < 10 || owner.location.x >= 10) return [stale];
      if (loss === "second-impact" && ticks >= retreatTick + 20) {
        return [stale, breath, { id: "late", location: { x: 15, y: 63, z: 0 } }];
      }
      if (loss === "overlap") return [breath, { id: "nearby", location: { x: 10, y: 63, z: 0 } }];
      return [stale, breath];
    },
  };
  const world = {
    getDimension: name => name === "the_end" ? end : { id: "minecraft:overworld" },
    tickingAreaManager: { async createTickingArea() {} },
    afterEvents: {
      worldLoad: { subscribe(callback) { runProbe = callback; } },
      entitySpawn: event,
      entityHurt: hook("hurt"), entityDie: hook("die"), entityRemove: hook("remove"),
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
      system: {
        get currentTick() { return ticks; },
        async waitTicks(amount) {
          ticks += amount;
          if (loss === "before" && ticks === 10) {
            on.remove?.({ removedEntityId: dog.id });
            dog.isValid = false;
          }
          if (loss === "during" && ticks === retreatTick) {
            const damageSource = { cause: "magic", damagingEntity: { typeId: "minecraft:ender_dragon" } };
            on.hurt?.({ hurtEntity: dog, damage: 3, damageSource });
            on.die?.({ deadEntity: dog, damageSource });
            dog.isValid = false;
          }
        },
      },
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
  assert.equal(count, 1);
  return { reports, breath, dog, owner, elapsed: ticks - retreatTick };
}

test("the retreat probe accepts a fresh perched breath cloud without a fireball", async () => {
  const { reports, breath, dog } = await exercise();
  assert.equal(reports.MUSHROOM_TEST_FAIL, undefined);
  assert.deepEqual(JSON.parse(reports.MUSHROOM_EXPEDITION_DRAGON_CLOUD_OBSERVED), {
    clouds: [[breath.id, breath.location]],
    fireballs: 0,
    impacts: 0,
  });
  assert.equal(JSON.parse(reports.MUSHROOM_EXPEDITION_DRAGON_CLOUD_RETREAT).originalId, dog.id);
});

test("report the original Mushroom's removal while waiting for a cloud", async () => {
  const { reports } = await exercise("before");
  assert.match(reports.MUSHROOM_TEST_FAIL, /Lost original Mushroom before breath/);
  assert.match(reports.MUSHROOM_TEST_FAIL, /"removed":true/);
  assert.doesNotMatch(reports.MUSHROOM_TEST_FAIL, /"death":/);
  assert.equal(reports.MUSHROOM_EXPEDITION_DRAGON_CLOUD_RETREAT, undefined);
});

test("a death during escape keeps the last living observation and damage cause", async () => {
  const { reports } = await exercise("during");
  assert.match(reports.MUSHROOM_TEST_FAIL, /Lost original Mushroom during retreat/);
  const evidence = JSON.parse(reports.MUSHROOM_TEST_FAIL.split("during retreat ")[1].split("\n")[0]);
  assert.equal(evidence.originalId, "original");
  assert.equal(evidence.ownerId, "originalOwner");
  assert.equal(evidence.lastAlive.health, 14);
  assert.equal(evidence.lastAlive.position.x, 10.75);
  assert.equal(evidence.damage.amount, 3);
  assert.deepEqual(evidence.death, { cause: "magic", by: "minecraft:ender_dragon" });
  assert.equal(reports.MUSHROOM_EXPEDITION_DRAGON_CLOUD_RETREAT, undefined);
});

test("a dog parked at the fatal 5.95-block edge never earns a pass", async () => {
  for (const kind of ["edge", "overlap"]) {
    const { reports } = await exercise(kind);
    assert.equal(reports.MUSHROOM_EXPEDITION_DRAGON_CLOUD_RETREAT, undefined);
    assert.match(reports.MUSHROOM_TEST_FAIL, /did not produce a living retreat/);
  }
});

test("a late breath hit restarts the full survival window", async () => {
  const { reports, elapsed } = await exercise("late-damage");
  const result = JSON.parse(reports.MUSHROOM_EXPEDITION_DRAGON_CLOUD_RETREAT);
  assert.ok(elapsed >= 60);
  assert.equal(result.health, 11);
  assert.equal(result.clearTicks, 40);
  assert.equal(result.clearance, 7);
});

test("the cloud fixture avoids placing Mushroom in a swooping head (#2335)", async () => {
  const { reports, breath, dog, owner } = await exercise("swoop");
  const start = JSON.parse(reports.MUSHROOM_NATIVE_DRAGON_DOG_START);
  assert.equal(start.originalId, dog.id);
  assert.equal(start.position.x, breath.location.x - 2.25);
  assert.equal(owner.location.x, breath.location.x + 6.5);
  assert.equal(start.dragons[0].head.x, 10.75);
});

test("a second impact inside the survival window cannot earn a clear retreat", async () => {
  const { reports } = await exercise("second-impact");
  assert.equal(reports.MUSHROOM_EXPEDITION_DRAGON_CLOUD_RETREAT, undefined);
  const reason = reports.MUSHROOM_TEST_FAIL.split("\n")[0];
  const detail = JSON.parse(reason.slice(reason.indexOf("{")));
  assert.equal(detail.originalId, "original");
  assert.equal(detail.goal, "camp");
  assert.equal(detail.clearance, 0.5);
  assert.equal(detail.nearestCloud, "late");
  assert.equal(detail.clearTicks, 0);
  assert.equal(detail.health, 14);
});
