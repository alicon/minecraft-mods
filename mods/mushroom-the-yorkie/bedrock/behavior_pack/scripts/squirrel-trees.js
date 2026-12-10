import { InvalidEntityError, system, world } from "@minecraft/server";
import { nudgeToward } from "./fetch-ground.js";
import { blockAt, centerOf, distanceSquared, hasSafeExpeditionSupport, nearbyBlocks } from "./home-blocks.js";
import { SQUIRREL } from "./woodland-play.js";
import { storage } from "./yorkie.js";

const POSE = storage("tree_pose");
const SAVED_ROUTE = storage("squirrel_tree_route");
const LOGS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak"]
  .map((wood) => `minecraft:${wood}_log`);
const LEAVES = new Set([...LOGS.map((log) => log.replace(/_log$/, "_leaves")), "minecraft:azalea_leaves",
  "minecraft:azalea_leaves_flowered"]);
const FACES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SEARCH_RANGE = 7;
const MAX_TREE_HEIGHT = 24;
const TREE_SPEED = 0.17;
const REACH = 0.08 ** 2;
const PERCH_CLEARANCE = 0.18;
const routes = new Map();

function clearBody(dimension, feet) {
  // The squirrel's collider is 0.38 wide and 0.48 high.
  return [-0.2, 0.2].every((x) => [-0.2, 0.2].every((z) => [0.01, 0.49].every((y) =>
    blockAt(dimension, { x: feet.x + x, y: feet.y + y, z: feet.z + z })?.isAir)));
}

function chooseTree({ dimension, location }) {
  const trunks = nearbyBlocks(dimension, location, SEARCH_RANGE, LOGS)
    .filter((block) => Math.abs(block.y - location.y) <= 1 && !LOGS.includes(
      blockAt(dimension, { ...block.location, y: block.y - 1 })?.typeId))
    .sort((a, b) => distanceSquared(centerOf(a), location) - distanceSquared(centerOf(b), location));
  for (const trunk of trunks) {
    const base = centerOf(trunk);
    let top = base.y;
    while (top - base.y < MAX_TREE_HEIGHT && LOGS.includes(blockAt(dimension, { ...base, y: top })?.typeId)) {
      top++;
    }
    if (top - base.y < 3 || LOGS.includes(blockAt(dimension, { ...base, y: top })?.typeId)) continue;
    const crown = FACES.some(([x, z]) => LEAVES.has(
      blockAt(dimension, { x: base.x + x, y: top, z: base.z + z })?.typeId));
    const capped = LEAVES.has(blockAt(dimension, { ...base, y: top })?.typeId);
    if (!crown && !capped) continue;
    let perchY = top;
    while (perchY - base.y <= MAX_TREE_HEIGHT && LEAVES.has(
      blockAt(dimension, { ...base, y: perchY })?.typeId)) {
      perchY++;
    }
    if (perchY - base.y > MAX_TREE_HEIGHT) continue;
    const perch = { ...base, y: perchY };
    if (!clearBody(dimension, perch)) continue;
    const faces = FACES.map(([x, z]) => ({ ...base, x: base.x + x, z: base.z + z }))
      .sort((a, b) => distanceSquared(a, location) - distanceSquared(b, location));
    for (const floor of faces) {
      if (!hasSafeExpeditionSupport(dimension, floor)) continue;
      if (Array.from({ length: perch.y - floor.y + 1 }, (_, offset) => floor.y + offset)
        .every((y) => clearBody(dimension, { ...floor, y }))) {
        const edge = { ...perch, y: perch.y + PERCH_CLEARANCE };
        const lip = { ...floor, y: edge.y };
        if (clearBody(dimension, edge) && clearBody(dimension, lip)) return { floor, lip, perch };
      }
    }
  }
}

function setPose(squirrel, phase) {
  if (squirrel.getProperty(POSE) !== phase) squirrel.setProperty(POSE, phase);
}

function glide(squirrel, target) {
  const from = squirrel.location;
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const dz = target.z - from.z;
  const distance = Math.hypot(dx, dy, dz);
  if (distance ** 2 <= REACH) return "reached";
  const scale = Math.min(TREE_SPEED, distance) / distance;
  const motion = { x: dx * scale, y: dy * scale, z: dz * scale };
  const next = { x: from.x + motion.x, y: from.y + motion.y, z: from.z + motion.z };
  if (!clearBody(squirrel.dimension, next)) return "blocked";
  squirrel.clearVelocity();
  squirrel.applyImpulse(motion);
  return "moving";
}

function stop(squirrel, state, tick) {
  if (state.tree) {
    squirrel.clearVelocity();
    squirrel.triggerEvent(storage("release_tree"));
    squirrel.setDynamicProperty(SAVED_ROUTE, undefined);
  }
  setPose(squirrel, "ground");
  routes.set(squirrel.id, { next: tick + 100 });
}

function treeDeadline(tree, tick) {
  return tick + 60 + Math.ceil((tree.lip.y - tree.floor.y + 2) / TREE_SPEED);
}

function descend(squirrel, state, tick) {
  const { floor, lip } = state.tree;
  const besideTrunk = Math.hypot(squirrel.location.x - lip.x, squirrel.location.z - lip.z) <= 0.2;
  state.targets = besideTrunk ? [floor] : [lip, floor];
  state.deadline = treeDeadline(state.tree, tick);
  squirrel.triggerEvent(storage("grip_tree"));
  setPose(squirrel, "descending");
}

function recover(squirrel, state, tick) {
  const { dimension, location } = squirrel;
  const first = Math.floor(location.y);
  if (!state.recovering) {
    for (let y = first; y >= first - MAX_TREE_HEIGHT - 1; y--) {
      const floor = { ...location, y };
      if (!clearBody(dimension, floor)) break;
      if (hasSafeExpeditionSupport(dimension, floor)) {
        state.targets = [floor];
        state.recovering = true;
        state.deadline = tick + 60 + Math.ceil((location.y - y) / TREE_SPEED);
        squirrel.triggerEvent(storage("grip_tree"));
        setPose(squirrel, "descending");
        return;
      }
    }
  }
  stop(squirrel, state, tick);
}

function update(squirrel, tick) {
  let state = routes.get(squirrel.id);
  if (!state) {
    const saved = squirrel.getDynamicProperty(SAVED_ROUTE);
    state = { next: tick };
    routes.set(squirrel.id, state);
    if (typeof saved === "string") {
      state.tree = JSON.parse(saved);
      descend(squirrel, state, tick);
    }
  }
  if (!state.tree) {
    if (!squirrel.isOnGround || squirrel.isInWater || tick < state.next) return;
    state.next = tick + 80;
    const tree = chooseTree(squirrel);
    if (!tree) return;
    state.tree = tree;
    state.deadline = tick + 100;
    state.approaching = true;
  }
  const { floor, lip, perch } = state.tree;
  if (state.approaching) {
    if (tick >= state.deadline) {
      stop(squirrel, state, tick);
    } else if (squirrel.isOnGround && distanceSquared(squirrel.location, floor) <= 0.22 ** 2) {
      squirrel.clearVelocity();
      squirrel.triggerEvent(storage("grip_tree"));
      squirrel.setDynamicProperty(SAVED_ROUTE, JSON.stringify(state.tree));
      state.approaching = false;
      state.targets = [lip, { ...perch, y: lip.y }];
      state.deadline = treeDeadline(state.tree, tick);
      setPose(squirrel, "climbing");
      squirrel.setRotation({ x: 0, y: Math.atan2(lip.x - perch.x, perch.z - lip.z) * 180 / Math.PI });
    } else if (tick % 4 === 0) {
      nudgeToward(squirrel, floor, false);
    }
    return;
  }
  if (!state.targets.length) {
    if (!hasSafeExpeditionSupport(squirrel.dimension, perch)) recover(squirrel, state, tick);
    else if (tick >= state.restUntil) descend(squirrel, state, tick);
    return;
  }
  const movement = glide(squirrel, state.targets[0]);
  if (movement === "blocked" || tick >= state.deadline) {
    recover(squirrel, state, tick);
    return;
  }
  if (movement !== "reached") return;
  squirrel.clearVelocity();
  state.targets.shift();
  if (state.targets.length) return;
  if (squirrel.getProperty(POSE) === "descending") {
    stop(squirrel, state, tick);
  } else {
    squirrel.triggerEvent(storage("perch_in_tree"));
    setPose(squirrel, "perched");
    state.restUntil = tick + 65;
  }
}

export function startSquirrelTrees() {
  system.runInterval(() => {
    const seen = new Set();
    for (const squirrel of world.getDimension("overworld").getEntities({ type: SQUIRREL })) {
      seen.add(squirrel.id);
      try {
        update(squirrel, system.currentTick);
      } catch (error) {
        if (!(error instanceof InvalidEntityError)) throw error;
      }
    }
    for (const id of routes.keys()) {
      if (!seen.has(id)) routes.delete(id);
    }
  });
}
