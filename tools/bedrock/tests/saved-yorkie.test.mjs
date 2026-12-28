import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

// #1574: use the position recovered from the failing Bedrock dedicated-server archive.
test("reopen loads the saved Yorkie's chunk before looking up its original ID", async () => {
  const position = { x: 17.246, y: 231, z: 6.096 };
  const areas = [];
  let load;
  const id = "-51539607549";
  const world = {
    afterEvents: { worldLoad: { subscribe(fn) { load = fn; } } },
    getDimension: () => ({}),
    getDynamicProperty: key => ({ vest_saved_dog: id, vest_saved_at: position })[key],
    tickingAreaManager: { createTickingArea: async (_, area) => areas.push(area) },
    getEntity(key) {
      assert.equal(key, id);
      assert.ok(areas.some(({ from, to }) => ["x", "z"].every(axis =>
        Math.floor(from[axis] / 16) <= Math.floor(position[axis] / 16)
          && Math.floor(to[axis] / 16) >= Math.floor(position[axis] / 16))),
      "The original dog is outside the active chunks");
      throw new Error("reached original ID lookup");
    },
  };
  const { messages } = await fixtureModule(world);
  await load();
  assert.match(messages[0], /reached original ID lookup/);
});

// Run 49068423481 saved the same dog at (13.37, 231, 2.16) and later (14.93, 66.17, -0.66).
test("the fenced vest course keeps its actors clear of the earlier adoption dog", async () => {
  let load;
  const blocks = new Map();
  const actors = [];
  const dimension = {
    spawnEntity(type, location) {
      assert.equal(type, "mushroom_yorkie:mushroom_yorkie");
      actors.push(location);
      throw new Error("floor ready");
    },
    fillBlocks({ from, to }, block) {
      for (let x = from.x; x <= to.x; x++) {
        for (let z = from.z; z <= to.z; z++) {
          for (let y = from.y; y <= to.y; y++) blocks.set(String([x, y, z]), block);
        }
      }
    },
  };
  const world = {
    afterEvents: { worldLoad: { subscribe(fn) { load = fn; } } },
    tickingAreaManager: { async createTickingArea() {} },
    getDimension: () => dimension, getDynamicProperty: () => undefined,
    gameRules: {}, setTimeOfDay() {},
  };
  const { messages } = await fixtureModule(world, {}, {
    BlockVolume: class { constructor(from, to) { Object.assign(this, { from, to }); } },
    spawnSimulatedPlayer(location) { actors.push(location); return {}; },
  });
  await load();
  assert.match(messages[0], /floor ready/);
  // #3143. Run 51297040910 saved another owner's Yorkie right in the two players' sightlines.
  const adoptionDog = { x: 8.396845, y: 231, z: 9.027288 };
  assert.equal(blocks.has("8,230,9"), false, "leave the adoption floor alone");
  assert.equal(actors.length, 3);
  for (const { x, y, z } of actors) {
    assert.ok(Math.hypot(x - adoptionDog.x, z - adoptionDog.z) > 16);
    assert.ok(x > 2 && x < 15 && z > 66 && z < 79 && y === 231);
    assert.equal(blocks.get(String([Math.floor(x), y - 1, Math.floor(z)])), "minecraft:stone");
    assert.equal(blocks.has(String([Math.floor(x), y, Math.floor(z)])), false);
  }
  for (let n = 1; n <= 15; n++) {
    for (const edge of [1, 15]) {
      assert.equal(blocks.get(String([n, 231, 64 + edge])), "minecraft:oak_fence");
      assert.equal(blocks.get(String([edge, 231, 64 + n])), "minecraft:oak_fence");
    }
  }
});

async function fixtureModule(world, system = {}, api = {}) {
  const messages = [];
  const context = createContext({ console: { warn: line => messages.push(line) } });
  const code = await readFile(new URL("../../../scripts/fixtures/mushroom-bedrock-expedition-vest.js", import.meta.url), "utf8");
  const fixture = new SourceTextModule(code + "\nexport { use, offerTogether };", { context });
  await fixture.link(name => {
    const exports = name === "@minecraft/server-gametest" ? ["spawnSimulatedPlayer"]
      : ["BlockVolume", "EntityDamageCause", "GameMode", "ItemStack", "system", "world"];
    return new SyntheticModule(exports, function () {
      for (const key of exports) this.setExport(key, ({ world, system, ...api })[key] ?? {});
    }, { context });
  });
  await fixture.evaluate();
  return { messages, use: fixture.namespace.use, offerTogether: fixture.namespace.offerTogether };
}

test("a guest passing in front of both old approaches cannot receive the owner's repair", async () => {
  const dog = { id: "Yorkie", location: { x: 8.48, y: 231, z: 11.02 }, getProperty: () => "padded",
    getComponent: () => ({ tamedToPlayerId: "owner" }) };
  let stack;
  let hits = 0;
  let uses = 0;
  const actor = {
    name: "VestOwner", id: "owner",
    stopInteracting() {},
    getComponent: () => ({ container: { setItem(_, item) { stack = item; }, getItem() { return stack; } } }),
    teleport(location) { this.location = location; },
    lookAtLocation() {},
    getEntitiesFromViewDirection() {
      const { x, z } = this.location;
      if (x < dog.location.x || z < dog.location.z) {
        hits++;
        return [{ entity: { id: "guest", typeId: "minecraft:player" } }, { entity: dog }];
      }
      return [{ entity: dog }];
    },
    interact() {
      assert.equal(this.getEntitiesFromViewDirection()[0].entity.id, dog.id);
      assert.equal(stack.typeId, "minecraft:leather");
      uses++;
      return true;
    },
  };
  const { use } = await fixtureModule({ afterEvents: { worldLoad: { subscribe() {} } } }, { waitTicks() {} });
  await use(actor, dog, { typeId: "minecraft:leather" });
  assert.ok(hits > 0);
  assert.equal(uses, 1);
  actor.getEntitiesFromViewDirection = () => [{ entity: { id: "guest" } }, { entity: dog }];
  await assert.rejects(use(actor, dog, stack), /crosshair missed/);
  assert.equal(uses, 1, "Never interact through a closer player");
});

test("a stale ray after staging the guest cannot fake or skip the blocked vest repair (#1707)", async () => {
  const dog = { id: "dog", location: { x: 8.5, y: 231, z: 9.5 }, getProperty: () => "padded",
    getComponent: () => ({ tamedToPlayerId: "owner" }) };
  let tick = 0;
  let aimTick;
  let staged;
  let placements = 0;
  let bump = false;
  let obstruct = true;
  let emptyAxis = false;
  let uses = 0;
  const guest = {
    id: "guest", typeId: "minecraft:player",
    teleport(location) { this.location = location; staged = tick; placements++; },
  };
  const leather = { typeId: "minecraft:leather" };
  const owner = {
    name: "VestOwner", id: "owner",
    stopInteracting() {},
    getComponent: () => ({ container: { setItem() {}, getItem() { return leather; } } }),
    teleport(location) { this.location = location; },
    lookAtLocation() { aimTick = tick; },
    getEntitiesFromViewDirection() {
      assert.equal(aimTick, tick - 1, "Sample a fresh aim");
      if (bump) {
        guest.location = { ...guest.location, x: guest.location.x + 1 };
        bump = false;
      }
      // #1809 returned no entity even one tick after both players were in position.
      if (tick <= staged + 2) return [];
      if (emptyAxis && this.location.x === dog.location.x) return [];
      if (emptyAxis && this.location.x < dog.location.x && guest.location.x > this.location.x
          && guest.location.x < dog.location.x && guest.location.z === dog.location.z) {
        return [{ entity: guest }, { entity: dog }];
      }
      const blocking = obstruct && guest.location.x === dog.location.x
        && this.location.x === dog.location.x && this.location.z < dog.location.z;
      return blocking ? [{ entity: guest }, { entity: dog }] : [{ entity: dog }];
    },
    interact() {
      assert.equal(this.getEntitiesFromViewDirection()[0].entity.id, dog.id);
      uses++;
      return true;
    },
  };
  const { use, messages } = await fixtureModule({ afterEvents: { worldLoad: { subscribe() {} } } },
    { waitTicks(n) { tick += n; } });
  await use(owner, dog, leather, { obstruction: guest });
  assert.equal(uses, 1);
  assert.ok(messages.some(line => line.startsWith("MUSHROOM_EXPEDITION_VEST_BLOCKED ")));
  assert.equal(placements, 1, "A delayed ray must not restart guest placement");
  bump = true;
  await use(owner, dog, leather, { obstruction: guest });
  assert.equal(uses, 2);
  assert.equal(placements, 3, "One displacement needs just one correction after staging");
  obstruct = false;
  await assert.rejects(use(owner, dog, leather, { obstruction: guest }), /guest did not block.*"first":"dog".*"owner":.*"guest":.*"dog":/);
  assert.ok(tick - staged <= 8, "A missing guest must fail within the aim budget");
  assert.equal(uses, 2, "A missing obstruction must fail the setup before use");
  // #2446 returned an empty ray for the entire first bearing with the guest between owner and dog.
  obstruct = true;
  emptyAxis = true;
  const before = tick;
  await use(owner, dog, leather, { obstruction: guest });
  assert.equal(uses, 3);
  assert.ok(staged - before <= 7, "Restage within the original aim budget");
  assert.equal(messages.filter(line => line.startsWith("MUSHROOM_EXPEDITION_VEST_BLOCKED ")).length, 3);
});

test("a missed vest input can reacquire the same Yorkie without replacing or using the item twice", async () => {
  const dog = { id: "dog", location: { x: 8.5, y: 231, z: 9 }, getProperty: () => "padded",
    getComponent: () => ({ tamedToPlayerId: "owner" }) };
  const scute = { typeId: "minecraft:armadillo_scute", amount: 1 };
  const { use, messages } = await fixtureModule({ afterEvents: { worldLoad: { subscribe() {} } } },
    { waitTicks() {} });
  for (const scenario of ["miss", "rejected on target", "accepted", "item gone", "miss twice"]) {
    let uses = 0;
    let supplies = 0;
    let held;
    let centered;
    const owner = {
      name: "VestOwner", id: "owner",
      stopInteracting() {},
      getComponent: () => ({ container: {
        setItem(_, item) { supplies++; held = item; }, getItem() { return held; },
      } }),
      teleport(location) { this.location = location; },
      lookAtLocation() { centered = true; },
      getEntitiesFromViewDirection() { return centered ? [{ entity: dog }] : []; },
      interact() {
        assert.ok(centered);
        assert.equal(held, scute);
        uses++;
        centered = scenario === "rejected on target";
        if (scenario === "item gone") held = undefined;
        return scenario === "accepted" || (scenario === "miss" && uses === 2);
      },
    };
    const attempt = use(owner, dog, scute);
    if (scenario === "miss twice") await assert.rejects(attempt, /missed the dog/);
    else if (scenario === "item gone") await assert.rejects(attempt, /held item/);
    else await attempt;
    assert.equal(supplies, 1, scenario);
    assert.equal(uses, scenario.startsWith("miss") ? 2 : 1, scenario);
  }
  assert.equal(messages.filter(line => line.startsWith("MUSHROOM_EXPEDITION_VEST_REAIM ")).length, 2);
});

test("the guest steps away before the owner uses the worn vest, even with a clear ray", async () => {
  // #3064. Bedrock saw only the dog in the ray but refused Use with the guest 0.60 blocks away.
  const dog = { id: "dog", location: { x: 4.686, y: 231, z: 64 + 6.364 }, getProperty: () => "none",
    getComponent: () => ({ tamedToPlayerId: "owner" }) };
  const guest = {
    location: { x: 4.316, y: 231, z: 64 + 5.891 },
    teleport(location) { this.location = location; },
  };
  const returned = { typeId: "mushroom_yorkie:plated_vest", amount: 1, damage: 8 };
  let held;
  let uses = 0;
  const owner = {
    name: "VestOwner", id: "owner", stopInteracting() {},
    getComponent: () => ({ container: {
      setItem(_, item) { held = item; }, getItem() { return held; },
    } }),
    teleport(location) { this.location = location; },
    lookAtLocation() {},
    getEntitiesFromViewDirection() { return [{ entity: dog }]; },
    interact() {
      uses++;
      assert.equal(held, returned);
      const { x, y, z } = guest.location;
      assert.ok(x > 2 && x < 15 && z > 66 && z < 79 && y === 231);
      return Math.hypot(x - dog.location.x, z - dog.location.z) > 3;
    },
  };
  const { use, messages } = await fixtureModule({ afterEvents: { worldLoad: { subscribe() {} } } },
    { waitTicks() {} });
  for (const x of [4.686, 12.314]) {
    dog.location.x = x;
    guest.location.x = x - 0.37;
    guest.location.z = 64 + 5.891;
    await use(owner, dog, returned, { bystander: guest });
  }
  assert.equal(uses, 2);
  assert.equal(messages.filter(line => line.startsWith("MUSHROOM_EXPEDITION_VEST_REFUSAL ")).length, 0);
});

test("let both players settle before trusting a clear vest sightline after teleport", async () => {
  const dog = { id: "dog", location: { x: 8, y: 231, z: 9 }, getProperty: () => "none",
    getComponent: () => ({ tamedToPlayerId: "owner" }) };
  const guest = { id: "guest" };
  const returned = { typeId: "mushroom_yorkie:plated_vest", amount: 1 };
  let ticks = 0;
  let uses = 0;
  const actor = {
    name: "VestOwner", id: "owner", stopInteracting() {},
    getComponent: () => ({ container: { setItem() {}, getItem: () => returned } }),
    teleport(location) { this.location = location; ticks = 0; },
    lookAtLocation() {},
    getEntitiesFromViewDirection() {
      // The first tick still shows the dog. The guest moves into the original line on the next tick.
      return [{ entity: this.location.z < dog.location.z && ticks >= 2 ? guest : dog }];
    },
    interact() {
      assert.ok(ticks >= 2);
      assert.equal(this.getEntitiesFromViewDirection()[0].entity.id, dog.id);
      uses++;
      return true;
    },
  };
  const { use } = await fixtureModule({ afterEvents: { worldLoad: { subscribe() {} } } },
    { waitTicks(n) { ticks += n; } });
  await use(actor, dog, returned);
  assert.equal(uses, 1);
  assert.notEqual(actor.location.x, dog.location.x);
});

test("the owner and guest must both see the same moving Yorkie before either vest input", async () => {
  const dog = { id: "dog", location: { x: 8, y: 231, z: 9 } };
  const inputs = [];
  const system = {
    currentTick: 0,
    waitTicks(n) { this.currentTick += n; dog.location.x += n * 0.1; },
  };
  function actor(name) {
    let held;
    let aimed;
    return {
      name, stopInteracting() {},
      getComponent: () => ({ container: { setItem(slot, item) { assert.equal(held, undefined); held = item; } } }),
      teleport(location) { this.location = location; },
      lookAtLocation() { aimed = system.currentTick; },
      getEntitiesFromViewDirection() {
        // A new view takes a tick to register. The guest is in the owner's first line of sight.
        if (aimed !== system.currentTick - 1 || (name === "VestOwner" && this.location.z < 9)) return [];
        return [{ entity: dog }];
      },
      interact() {
        assert.equal(held.typeId, "mushroom_yorkie:padded_vest");
        assert.equal(this.getEntitiesFromViewDirection()[0]?.entity.id, dog.id);
        inputs.push([name, system.currentTick]);
        return true;
      },
    };
  }
  const { offerTogether } = await fixtureModule({ afterEvents: { worldLoad: { subscribe() {} } } },
    system, { ItemStack: class { constructor(typeId) { this.typeId = typeId; } } });
  const owner = actor("VestOwner");
  const guest = actor("VestGuest");
  const { tick } = await offerTogether(owner, guest, dog);
  assert.deepEqual(inputs, [["VestGuest", tick], ["VestOwner", tick]]);
  assert.ok(tick <= 11);
});

test("a returned vest needs a stable sightline when the guest crosses the first angle", async () => {
  const dog = { id: "dog", location: { x: 8.5, y: 231, z: 9 }, getProperty: () => "none",
    getComponent: () => ({ tamedToPlayerId: "owner" }) };
  const guest = { id: "guest" };
  const returned = { typeId: "mushroom_yorkie:plated_vest", amount: 1, damage: 8 };
  let elapsed = 0;
  let offered;
  let supplies = 0;
  let uses = 0;
  let unstable = false;
  const owner = {
    name: "VestOwner", id: "owner", stopInteracting() {},
    getComponent: () => ({ container: {
      setItem(_, item) { supplies++; offered = item; }, getItem: () => offered,
    } }),
    teleport(location) { this.location = location; elapsed = 0; },
    lookAtLocation() {},
    getEntitiesFromViewDirection() {
      if (this.location.z < dog.location.z) return [{ entity: guest }];
      // A changing sightline can just touch the Yorkie for a single tick after turning.
      return elapsed === 2 || (elapsed > 2 && !unstable) ? [{ entity: dog }] : [];
    },
    interact() {
      uses++;
      assert.equal(offered, returned);
      assert.equal(offered.damage, 8);
      assert.ok(elapsed >= 3, "The first clear frame after an empty ray was used too early");
      return true;
    },
  };
  const { use } = await fixtureModule({ afterEvents: { worldLoad: { subscribe() {} } } },
    { waitTicks(ticks) { elapsed += ticks; } });
  await use(owner, dog, returned);
  assert.equal(uses, 1);
  assert.equal(supplies, 1);
  unstable = true;
  await assert.rejects(use(owner, dog, returned), /crosshair missed/);
  assert.equal(uses, 1, "A one-frame hit must not trigger another use");
});
