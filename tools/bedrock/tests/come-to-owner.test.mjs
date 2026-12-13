import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

const SCRIPTS = "../../../mods/mushroom-the-yorkie/bedrock/behavior_pack/scripts/";

// One owner and one dog whose ground may not be loaded yet.
async function world({ sitting = false, leashed = false, loaded = true, goal = "idle", at = 640.5 } = {}) {
  const messages = [], events = [], areas = [], moves = [];
  const dimension = { id: "minecraft:overworld", getEntities: () => [] };
  const saved = { "mushroom_yorkie:owned_yorkie_id": "dog",
    "mushroom_yorkie:owned_yorkie_chunk": "minecraft:overworld|40|-3" };
  const owner = { id: "owner", isValid: true, dimension, location: { x: 0.5, y: 64, z: 0.5 },
    getDynamicProperty: key => saved[key], setDynamicProperty: (key, value) => { saved[key] = value; },
    onScreenDisplay: { setActionBar: message => messages.push(message.translate) } };
  const dog = { id: "dog", isValid: true, dimension, location: { x: at, y: 64, z: 0.5 },
    getProperty: key => ({ "mushroom_yorkie:ordered_sit": sitting, "mushroom_yorkie:home_goal": goal })[key] ?? false,
    getComponent: key => ({ "minecraft:is_tamed": { tamedToPlayerId: "owner" },
      "minecraft:leashable": { isLeashed: leashed } })[key],
    triggerEvent: name => events.push(name),
    tryTeleport: location => { moves.push(location); return true; } };
  let join;
  let present = loaded;
  const subscribe = { subscribe() {} };
  const server = {
    Direction: {}, GameMode: {}, Player: class {},
    system: { runTimeout: run => run(), run() {}, runInterval() {}, waitTicks: async () => {} },
    world: {
      getEntity: () => present ? dog : undefined, getDynamicProperty: () => undefined, getAllPlayers: () => [owner],
      getDimension: () => dimension, getAbsoluteTime: () => 100,
      tickingAreaManager: { hasCapacity: () => true,
        createTickingArea: async (name, area) => { areas.push(area); present = true; },
        removeTickingArea: () => areas.push("removed") },
      beforeEvents: { entityTamed: subscribe, itemUse: subscribe, playerInteractWithBlock: subscribe,
        playerInteractWithEntity: subscribe },
      afterEvents: { entityTamed: subscribe, entityDie: subscribe, entitySpawn: subscribe,
        playerSpawn: { subscribe: run => { join = run; } } },
    },
  };
  const context = createContext({ console });
  const synthetic = exports => new SyntheticModule(Object.keys(exports), function () {
    for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
  }, { context });
  const real = async name => new SourceTextModule(
    await readFile(new URL(SCRIPTS + name, import.meta.url), "utf8"), { context });
  const yorkie = await real("yorkie.js");
  const stubs = {
    "@minecraft/server": synthetic(server),
    "./home-blocks.js": synthetic({ blockAt: () => ({ isAir: true }), distanceSquared: (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2,
      hasDrySupport: () => true }),
    "./stay-walk.js": synthetic({ updateStayWalk: () => {} }),
    "./yorkie.js": yorkie,
  };
  const ownership = await real("ownership.js");
  await ownership.link(specifier => stubs[specifier]);
  await ownership.evaluate();
  ownership.namespace.installOwnershipEvents();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { owner, messages, events, areas, moves, settle,
    join: () => join({ player: owner, initialSpawn: true }),
    call: () => ownership.namespace.comeToOwner(owner, true) };
}

test("joining loads the ground a far dog was left on and brings him", async () => {
  const game = await world({ loaded: false });
  game.join();
  await game.settle();
  assert.equal(game.moves.length, 1);
  assert.equal(game.areas.at(-1), "removed");
  assert.deepEqual(game.messages, ["mushroom.owner.came"]);
});

test("joining leaves a sitting, leashed or camping dog where he is", async () => {
  for (const options of [{ sitting: true }, { leashed: true }, { goal: "camp" }]) {
    const game = await world(options);
    game.join();
    await game.settle();
    assert.equal(game.moves.length, 0, JSON.stringify(options));
  }
});

test("joining leaves a dog that is already close to what he is doing", async () => {
  const game = await world({ at: 9.5 });
  game.join();
  await game.settle();
  assert.equal(game.moves.length, 0);
});

test("calling brings a sitting dog and stands him up, but not a leashed one", async () => {
  const sitting = await world({ sitting: true });
  await sitting.call();
  assert.equal(sitting.moves.length, 1);
  assert.ok(sitting.events.includes("mushroom_yorkie:leave_stay"));
  const leashed = await world({ leashed: true });
  await leashed.call();
  assert.equal(leashed.moves.length, 0);
});
