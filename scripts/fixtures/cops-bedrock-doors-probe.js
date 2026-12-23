import { BlockVolume, Direction, GameMode, StructureRotation, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const KITS = {
  bank: { origin: { x: 100, y: 211, z: 9 } },
  police_station: { origin: { x: 123, y: 211, z: 9 } },
  fire_station: { origin: { x: 145, y: 211, z: 9 } },
  rotated_police: {
    structure: "police_station", origin: { x: 167, y: 211, z: 9 }, rotation: StructureRotation.Rotate90,
  },
  rotated_fire: {
    structure: "fire_station", origin: { x: 189, y: 211, z: 9 }, rotation: StructureRotation.Rotate180,
  },
};
const DOORS = [
  { name: "bank entrance", kit: "bank", x: 6, z: 0, axis: "z", sign: 1, exterior: true },
  { name: "bank vault", kit: "bank", x: 9, z: 7, axis: "z", sign: 1, exterior: false },
  { name: "police entrance", kit: "police_station", x: 3, z: 0, axis: "z", sign: 1, exterior: true },
  { name: "jail gate", kit: "police_station", x: 5, z: 7, axis: "x", sign: -1, exterior: false },
  { name: "fire entrance", kit: "fire_station", x: 10, z: 0, axis: "z", sign: 1, exterior: true },
  { name: "rotated jail gate", kit: "rotated_police", x: 5, z: 5, axis: "z", sign: -1, exterior: false },
  { name: "rotated fire entrance", kit: "rotated_fire", x: 2, z: 12, axis: "z", sign: -1, exterior: true },
];

function across(door, advance, lateral, height) {
  const cross = door.axis === "z" ? "x" : "z";
  const at = { x: door.x, y: door.y + height, z: door.z };
  at[door.axis] += (door.sign < 0 ? 1 : 0) + advance * door.sign;
  at[cross] += lateral;
  return at;
}

function bodyRays(dimension, door) {
  const direction = { x: 0, y: 0, z: 0, [door.axis]: door.sign };
  return [0.45, 1.35].flatMap(height => [0.35, 0.5, 0.65].map(offset => {
    const hit = dimension.getBlockFromRay(across(door, -0.7, offset, height), direction,
      { maxDistance: 2.1, includePassableBlocks: false });
    return hit?.block?.typeId ?? null;
  }));
}

async function toggleWood(player, dimension, door, opened) {
  player.lookAtBlock(door);
  await system.waitTicks(3);
  const face = door.sign > 0 ? Direction.North : Direction.South;
  player.interactWithBlock(door, face);
  await system.waitTicks(5);
  if (dimension.getBlock(door).permutation.getState("open_bit") !== opened) {
    throw new Error("Player Use did not toggle " + door.name);
  }
  player.stopInteracting();
}

async function walkDoor(player, door, offset = 0.5) {
  const start = across(door, -1.45, offset, door.exterior ? -1 : 0);
  player.teleport(start);
  await system.waitTicks(8);
  const cross = door.axis === "z" ? "x" : "z";
  const end = across(door, 1.4, offset, 0);
  const step = across(door, 0.8, offset, 0)[door.axis];
  for (let ticks = 0; ticks < 90; ticks += 2) {
    const position = player.location;
    if (door.sign * (position[door.axis] - end[door.axis]) >= 0) break;
    const lateral = Math.max(-0.5, Math.min(0.5, (start[cross] - position[cross]) * 4));
    if (door.axis === "z") player.move(lateral, door.sign, 0.6);
    else player.move(door.sign, lateral, 0.6);
    const atStep = door.sign * (position[door.axis] - step) < 0;
    if (door.exterior && atStep && position.y <= door.y + 0.05) player.jump();
    await system.waitTicks(2);
  }
  player.stopMoving();
  const at = player.location;
  return { offset, start, at, crossed: door.sign * (at[door.axis] - end[door.axis]) >= 0 && at.y >= door.y - 0.1 };
}

function doorHalves(dimension, door) {
  return [0, 1].map(height => {
    const block = dimension.getBlock({ x: door.x, y: door.y + height, z: door.z });
    return { type: block.typeId, states: block.permutation.getAllStates() };
  });
}

async function checkDoor(dimension, door, index) {
  const closed = bodyRays(dimension, door);
  const closedHalves = doorHalves(dimension, door);
  const start = across(door, -1.45, 0.5, door.exterior ? -1 : 0);
  const player = spawnSimulatedPlayer({ dimension, ...start }, "KitDoor" + index, GameMode.Survival);
  const support = dimension.getBlock({ ...door, y: door.y - 1 });
  const supportBefore = support.permutation;
  let blockedWalk;
  try {
    if (door.exterior) {
      blockedWalk = await walkDoor(player, door);
      player.teleport(start);
      await system.waitTicks(4);
      await toggleWood(player, dimension, door, true);
    } else {
      // Power the iron door in the copied test kit. Keep its support a full block.
      support.setType("minecraft:redstone_block");
      await system.waitTicks(6);
    }
    const opened = bodyRays(dimension, door);
    const openedHalves = doorHalves(dimension, door);
    const walks = [];
    for (const offset of door.exterior ? [0.35, 0.5, 0.65] : [0.5]) {
      walks.push(await walkDoor(player, door, offset));
    }
    return { name: door.name, closedHalves, openedHalves, closed, opened, blockedWalk, walks };
  } finally {
    if (!door.exterior) support.setPermutation(supportBefore);
    player.disconnect();
  }
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 95, y: 210, z: 3 };
    const to = { x: 206, y: 218, z: 26 };
    await world.tickingAreaManager.createTickingArea("cops_kit_doors", { dimension, from, to });
    dimension.fillBlocks(new BlockVolume(from, { ...to, y: 210 }), "minecraft:stone");
    world.gameRules.doMobSpawning = false;
    for (const [kit, { structure = kit, origin, rotation }] of Object.entries(KITS)) {
      world.structureManager.place("cops_robbers:" + structure, dimension, origin, { rotation, includeEntities: false });
    }
    const failures = [];
    const doors = DOORS.map(spec => {
      const { origin } = KITS[spec.kit];
      return { ...spec, x: origin.x + spec.x, y: origin.y + 1, z: origin.z + spec.z };
    });
    for (const [index, door] of doors.entries()) {
      try {
        const result = await checkDoor(dimension, door, index);
        console.warn("COPS_KIT_DOOR " + JSON.stringify(result));
        const type = door.exterior ? "minecraft:wooden_door" : "minecraft:iron_door";
        const validHalves = (halves, open) => halves.every(({ type: actual, states }, height) =>
          actual === type && states.open_bit === open && states.upper_block_bit === Boolean(height));
        const centerCrosses = result.walks.find(({ offset }) => offset === 0.5)?.crossed;
        const shoulderCrosses = !door.exterior || result.walks.some(({ offset, crossed }) => offset !== 0.5 && crossed);
        if (!validHalves(result.closedHalves, false) || !validHalves(result.openedHalves, true)
            || !result.closed.every(hit => hit === type) || !result.opened.every(hit => hit === null)
            || result.blockedWalk?.crossed || !centerCrosses || !shoulderCrosses) {
          failures.push(door.name);
        }
      } catch (error) {
        failures.push(door.name + " " + error);
      }
    }
    if (failures.length) throw new Error("Kit door collision check failed for " + failures.join(", "));
    console.warn("COPS_DOORS_PASS");
  } catch (error) {
    console.warn("COPS_DOORS_TEST_FAIL " + error + " " + (error.stack ?? ""));
  }
});
