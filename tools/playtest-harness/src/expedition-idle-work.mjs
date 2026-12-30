import { ARCHER, EARLIEST_NATIVE_BEDTIME, FIELD_CAMP_WORK_END, SOFT_VEGETATION, campMiningPick, carriedWoodInPlanks, chopLog, hold, logsUntilCampAxe, isDistantDaylightSpider, mineVisible, observeAfterLanding, selectBreakingTool, settleOnDryStep, spareCookingFuel, spareQuarryRecipe } from './expedition-home.mjs';
import { standingTile } from './expedition-companion-tether.mjs';
import { dryWaypoint, hasDrySupport, pickupNeighbors, withinPickupWidth } from './expedition-navigation.mjs';

// lVKhev: collect loose sticks for tools and torches during safe waits.
const useful = /^minecraft:(?:[a-z_]+_(?:log|sapling)|stick|apple|wheat_seeds|coal|cobblestone|raw_iron|poppy|dandelion|cornflower|azure_bluet|oxeye_daisy|[a-z]+_tulip)$/;
const naturalLog = /^minecraft:(?:oak|spruce|birch|jungle|acacia|dark_oak|pale_oak|mangrove|cherry)_log$/;
const dogType = 'mushroom_yorkie:mushroom_yorkie';
const coords = ({ position }) => [position.x, position.y, position.z];
const range = (first, second) => Math.hypot(...first.map((axis, index) => axis - second[index]));
const tileCenter = ([x, y, z]) => [x + 0.5, y, z + 0.5];
const adjacentStop = 0.3;
const pickupTicks = 18;
// yeypxV: hand-chopping took 62 ticks. Allow the full cut before the wait ends.
const logTicks = 70;
const woodReserve = 12;
const coalReserve = 8;
const stoneReserve = 64;
const coalErrand = { tag: 'coal', ore: 'minecraft:coal_ore', drop: /^minecraft:(?:char)?coal$/, reserve: coalReserve, job: 'mine-coal' };
// UUNiQu: seven minutes staring at the sky with a stone pickaxe, one cobblestone and no tree or coal to take.
// With wood and coal seen to, a waiting player with a pickaxe mines the stone showing near camp.
const stoneErrand = { tag: 'stone', ore: 'minecraft:stone', drop: /^minecraft:cobblestone$/, reserve: stoneReserve, job: 'mine-stone' };
// C5ukyA: three and a half minutes at the bed with no wood, an oak 22 blocks off and the quarry stone 10 away,
// both just past the walking limits. With time to kill a player walks as far for any supply.
const supplyWalk = 32;
const supplyView = [2 * supplyWalk + 1, 11, 2 * supplyWalk + 1];
// 6VjjzM: six minutes at the bed with coal and stone showing in the player's own quarry, 6 and 7 blocks
// below camp and 1 too deep to be seen. Look for ore as far down as a quarry goes.
const oreBelow = 10;
const oreAbove = 4;
const stanceTries = 32;
const groundReach = 4;

// AgC1wm: a window stops the crosshair, but we can still see outside.
const isWindow = block => /^minecraft:(?:[a-z_]+_stained_)?glass(?:_pane)?$/.test(block);
const blocksView = crosshair => crosshair?.type === 'block' && !isWindow(crosshair.block);

// qcLmKM: the crosshair can miss through a narrow gap in the leaves.
// Check the clearest sector at eye level first, then trust the camera.
function surveyHeadings(pose, cells) {
  const step = 55;
  const turns = Array.from({ length: 6 }, (_, i) => (pose.yaw ?? 0) + (i + 1) * step);
  if (!cells) return turns;
  const { x, y, z } = pose.position;
  const obstacles = cells.filter(cell => cell.y === Math.floor(y) + 1 && !isWindow(cell.b))
    .map(cell => Math.atan2(x - cell.x - 0.5, cell.z + 0.5 - z));
  const edge = Math.cos(step * Math.PI / 360);
  const coverage = yaw => obstacles.filter(angle => Math.cos(angle - yaw * Math.PI / 180) >= edge).length;
  return turns.sort((a, b) => coverage(a) - coverage(b));
}

// 4wlzKy: camp work stopped at 17:30 and the player stared at a torch until the bed opened at 18:32.
// A player waiting for bed keeps busy until the bed is usable.
export const IDLE_WORK_THREAT_RANGE = 10;
const MELEE_IDLE_THREAT_RANGE = 8;

export function safeIdleWork(pose) {
  return pose?.inWorld && pose.dimension === 'minecraft:overworld' && pose.onGround && !pose.dead
    && !pose.screen && !pose.inWater && !pose.onFire && !pose.sleeping && pose.health >= 14 && pose.food >= 8
    && pose.timeOfDay >= 0 && pose.timeOfDay % 24_000 < EARLIEST_NATIVE_BEDTIME
    && Number.isFinite(pose.gameTime) && pose.position && coords(pose).every(Number.isFinite)
    && clearOfThreats(pose);
}

// MwHXbC, SQZpes: work past distant hidden mobs and daylight spiders until they get close.
function clearOfThreats(pose) {
  // 2XoPCN: two zombies stood 8.3 and 9.6 blocks away in a cave below the quarry, and the healthy iron-sworded
  // player stopped working and stood 110 s at noon. A walker only worries a player once inside 8 blocks, the
  // reach where autoDefend takes over; ranged mobs and creepers keep the longer range.
  const reach = threat => /:(?:creeper|witch)$/.test(threat.type ?? '') || ARCHER.test(threat.type ?? '')
    ? IDLE_WORK_THREAT_RANGE : MELEE_IDLE_THREAT_RANGE;
  return Array.isArray(pose?.threats) && !pose.threats.some(threat => threat.distance <= reach(threat) && !isDistantDaylightSpider(pose, threat)
      && (threat.lineOfSight !== false || threat.distance <= 7));
}

// g1VoCx: budget each supply walk by distance. At 4.6 ticks per block even a
// straight ten-block leg can outlast 45 ticks, before turns and steps.
const walkTicks = (from, to) => 30 + 8 * Math.ceil(range(from, to));

// DoCzZO: plan camp walks with the canopy intact. A low branch can block a jump
// even when the walker reports only the ledge at its feet.
// ORJ0LN: require surveyed headroom on every leg of a camp errand, including the walk home.
function walkLegs(survey, from, to, plannedRoute) {
  const legs = [];
  for (let here = from, turns = 0; String(here) !== String(to); turns++) {
    // 0OeSns: five minutes at the bed with the quarry just dug 6 blocks away, because the stair back to it
    // turned more than three times. The errand's distance limits the walk; the turns don't.
    // Twelve matches the steps dryWaypoint searches.
    let route;
    const next = turns < 12 && dryWaypoint(survey.cells, here, [], undefined, 'surface', new Set(), undefined,
      [to], { maxDrop: 1, survey, plannedRoute: steps => { route = steps; } });
    if (!next) return;
    plannedRoute?.(route);
    // H0rFGh: keep each surveyed stair when a straight walk could cross the roof above the landing.
    if (next[1] + 2 < here[1] && survey.cells.some(({ x, y, z, b }) =>
      x === next[0] && z === next[2] && y > next[1] + 1 && y < here[1] && hasDrySupport(b))) {
      legs.push(...route.slice(0, route.indexOf(next)));
    }
    legs.push(next);
    here = next;
  }
  return legs;
}

async function plantSapling(action, soil, sapling, due) {
  if (!safeIdleWork(await action('observe'))) return;
  if (!await hold(action, sapling.id, { allowConsumed: true })) return;
  const fresh = await action('observe');
  if (!safeIdleWork(fresh) || fresh.gameTime + 30 >= due) return;
  const pos = [soil.x, soil.y + 1, soil.z];
  const result = await action('place_block', { pos });
  return { job: 'plant-sapling', block: sapling.id, planted: result?.blockAtPos === sapling.id };
}

/** One job inside a known work area. The caller owns the main task and its deadline. */
export async function doIdleWork(action, pose, { activity, anchor, due, tried, leash = 3,
  lookOnly = false, surveyFirst = false, gatherSupplies = true, housePlanks = 0 }) {
  if (!safeIdleWork(pose) || due - pose.gameTime < 12) return;
  const lookAround = async cells => {
    // drMdJj, 7BpYP6: check each blocked view once. A chore can change what we face without moving us.
    const stance = standingTile(coords(pose));
    const view = hit => `look:${stance}:${hit?.pos}`;
    const obstructed = blocksView(pose.crosshair);
    if (tried.has('look') && (!obstructed || tried.has(view(pose.crosshair)))) return;
    tried.add(view(pose.crosshair));
    tried.add('look');
    const yaw = pose.yaw ?? 0;
    // aKFdfA: survey a blocked view at scouting pitch so every turn doesn't stare at the ground.
    const pitch = obstructed ? 4 : pose.pitch;
    // 8hlcjM: when waiting against an obstruction, look for a clear view from the same spot.
    for (const heading of surveyHeadings(pose, obstructed && cells)) {
      await action('look', { yaw: heading, pitch });
      if (!['miss', 'block'].includes(pose.crosshair?.type)) break;
      const facing = await action('observe');
      if (!safeIdleWork(facing) || facing.gameTime + 12 >= due || !blocksView(facing.crosshair)) break;
      tried.add(view(facing.crosshair));
      // IwrBHc: keep the clear view when a waiting survey ends facing a block.
      if (!obstructed) {
        await action('look', { yaw });
        break;
      }
    }
    return { job: 'survey' };
  };
  // 0X2GMv: outside the work radius, survey from here without moving farther away.
  if (lookOnly || range(coords(pose), anchor) > leash) return lookAround();
  if (!gatherSupplies && tried.has('area-clear')) return lookAround();
  const dog = action.idleCompanion?.();
  let companion;
  if (dog) {
    const nearby = await action('get_entities', { type: dogType, radius: 8 });
    companion = nearby?.entities?.find(entity => entity.uuid === dog && entity.health > 8
      && !entity.recentlyHurt && Array.isArray(entity.pos) && range(entity.pos, anchor) <= 5);
    if (!companion) return;
  }
  // 8eW2j8: on a village path, plan the return to the space above the path.
  const origin = standingTile(coords(pose));
  // Nb5aEj: keep the footing scan and include three layers of canopy above reachable logs.
  const [x, y, z] = origin;
  const area = await action('get_blocks', { center: [x, y + 2, z], size: [9, 11, 9], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks) return;
  const direct = (cells, from, to, maxDrop = 1) => String(dryWaypoint(cells, from, [], undefined, 'surface',
    new Set(), undefined, [to], { searchSteps: 3, maxDrop })) === String(to);
  const inBounds = tile => {
    const point = tileCenter(tile);
    return range(point, anchor) <= leash && (!companion || range(point, companion.pos) <= 5);
  };
  // ejZm46: when overhanging an edge, return to a dry step beside it instead of aiming for air.
  // DvaKAP: return beside the starting block when the dry route planner cannot stand on it.
  const home = area.cells.some(c => c.x === x && c.y === y - 1 && c.z === z && hasDrySupport(c.b)) ? origin
    : area.cells.filter(c => Math.abs(c.x - x) + Math.abs(c.z - z) === 1 && hasDrySupport(c.b))
      .map(c => [c.x, c.y + 1, c.z])
      .find(tile => Math.abs(tile[1] - y) <= 1 && inBounds(tile) && direct(area.cells, origin, tile)) ?? origin;
  // onj3Fb: take a one-block step for a pickup when the dry walk works both ways.
  const viable = (tile, cells = area.cells, from = origin) => Math.abs(tile[1] - from[1]) <= 1 && inBounds(tile)
    && direct(cells, from, tile) && (tile[1] === from[1] || direct(cells, tile, from));
  // j7PHVo: count the same dry turn before cutting a log as when collecting its drop.
  const pickupTurn = tile => {
    const [tx, ty, tz] = tile;
    if (tx === origin[0] || tz === origin[2] || Math.abs(ty - origin[1]) > 1 || !inBounds(tile)) return;
    const turns = y => [[tx, y, origin[2]], [origin[0], y, tz]];
    const levelTurn = turns(origin[1]).find(turn => inBounds(turn)
      && direct(area.cells, origin, turn, 0) && viable(tile, area.cells, turn));
    if (levelTurn || ty === origin[1]) return levelTurn;
    // a3g0hC: the reversible step to the pickup spot can come before the turn too.
    return turns(ty).find(turn => viable(turn) && direct(area.cells, turn, tile, 0));
  };
  // JV31RP, a3g0hC: a drop is reachable from one block below it, wherever the walk starts.
  const pickupStances = (tile, pos) => {
    const beside = pickupNeighbors(tile, pos, adjacentStop);
    return [...beside, ...beside.map(([x, y, z]) => [x, y - 1, z])];
  };
  const drops = gatherSupplies && await action('get_entities', { type: 'item', radius: Math.min(6, Math.ceil(leash + 1)) });
  const wanted = (drops?.entities ?? []).filter(item => Array.isArray(item.pos) && useful.test(item.item?.id ?? ''));
  let stock = wanted.length ? await action('get_inventory') : null;
  const wood = stock?.slots?.filter(item => /_(?:log|planks)$/.test(item.id))
    .reduce((sum, item) => sum + item.count, 0) ?? 0;
  const need = item => {
    const id = item.item.id;
    if (pose.food < 14 && id === 'minecraft:apple') return 0;
    if (wood < woodReserve && id.endsWith('_log')) return 0;
    return 1;
  };
  wanted.sort((first, second) => need(first) - need(second)
    || range(first.pos, coords(pose)) - range(second.pos, coords(pose)));
  for (const item of wanted) {
    if (tried.has(item.id)) continue;
    const drop = item.pos.map(Math.floor);
    const [x, y, z] = drop;
    // rfrYDZ: A drop across the camp boundary can still be picked up from within it.
    const nearby = pickupStances(drop, item.pos)
      .sort((a, b) => range(tileCenter(a), item.pos) - range(tileCenter(b), item.pos));
    // y4N8B8: try the same dry turn for every pickup stance, including those beside the drop.
    const stances = [drop, ...nearby];
    let stance = stances.find(tile => viable(tile));
    let corner;
    if (!stance) {
      for (const tile of stances) {
        corner = pickupTurn(tile);
        if (corner) {
          stance = tile;
          break;
        }
      }
    }
    if (!stance) continue;
    const fresh = await action('observe');
    if (!safeIdleWork(fresh) || fresh.gameTime + pickupTicks * (corner ? 2 : 1) >= due) return;
    tried.add(item.id);
    const before = await action('get_inventory');
    if (corner) {
      const step = await action('go_to', { pos: corner, stopDistance: adjacentStop, maxTicks: pickupTicks });
      if (!step?.arrived) return;
      const here = await action('observe');
      if (!safeIdleWork(here) || here.gameTime + pickupTicks >= due
          || String(standingTile(coords(here))) !== String(corner)) return;
    }
    // rAlSVd: For a pickup from an adjacent tile, stop as close to its center as the bridge allows.
    const moved = await action('go_to', { pos: stance, stopDistance: stance === drop ? 0.35 : adjacentStop, maxTicks: pickupTicks });
    const after = await action('get_inventory');
    const count = stock => stock?.slots?.filter(stack => stack.id === item.item.id)
      .reduce((total, stack) => total + stack.count, 0) ?? 0;
    const gathered = Math.max(0, count(after) - count(before));
    // 2zCkPP: allow one fresh approach if the unfinished walk gained a block toward the drop.
    const retry = `retry:${item.id}`;
    if (!gathered && moved?.arrived === false && Array.isArray(moved.position) && !tried.has(retry)
        && range(moved.position, item.pos) + 1 <= range(coords(fresh), item.pos)) {
      tried.add(retry);
      tried.delete(item.id);
    }
    return { job: 'gather', arrived: moved?.arrived === true, item: item.item.id, gathered };
  }
  // 9JGbCu: a watcher can ask us to look first. Resume unfinished work after that look.
  if (surveyFirst && !tried.has('look')) return lookAround(area.cells);
  const eyeDistance = ({ x, y, z }) => range([x + 0.5, y + 0.5, z + 0.5],
    [pose.position.x, pose.position.y + 1.62, pose.position.z]);
  // iTfLsi: use Survival block reach for both logs and grass. The drop still needs a dry route.
  const inReach = (x, y, z) => eyeDistance({ x, y, z }) <= 4.5;
  // 7u0h2l: four minutes at the bed beside a seven-log birch whose leaves start four blocks above its foot.
  // A tall trunk is still a tree: look for the canopy above the top of the trunk, however tall it is.
  // yAPKYO: four minutes beside an eleven-log jungle trunk whose leaves start above the top of the survey.
  // A trunk that climbs out of view is a tree too: nobody's wall is that tall.
  const standingTree = ({ x, y, z, b }, cells = area.cells, ceiling = origin[1] + 7) => {
    if (!naturalLog.test(b) || tried.has(String([x, y, z]))) return false;
    let top = y;
    while (cells.some(log => log.b === b && log.x === x && log.z === z && log.y === top + 1)) top++;
    if (top >= ceiling && top - y >= 5) return true;
    // xlwq5D: follow matching logs across air to find the crown above a half-cut stump.
    const above = cells.filter(c => c.x === x && c.z === z && c.y > top).sort((a, b) => a.y - b.y);
    for (const cell of above) {
      if (cell.b !== b) break;
      top = cell.y;
    }
    return cells.some(leaf => leaf.b.endsWith('_leaves') && Math.abs(leaf.x - x) <= 1
      && Math.abs(leaf.z - z) <= 1 && leaf.y > y && leaf.y <= top + 3);
  };
  // fOqBUe: when a planted sapling becomes a log, the previous tree search is stale.
  for (const { x, y, z, b } of area.cells) {
    if (!naturalLog.test(b)) continue;
    const site = String([x, y, z]);
    if (tried.delete(`planted:${site}`)) {
      tried.delete(site);
      tried.delete('no-tree');
      tried.delete('no-nearby-tree');
    }
  }
  // ls4shL: mushrooms on an unbroken row of logs identify a fallen trunk without a crown.
  const fallenTrunk = ({ x, y, z, b }) => naturalLog.test(b) && !tried.has(String([x, y, z]))
    && area.cells.some(cap => {
      if (cap.y !== y + 1 || (cap.x !== x && cap.z !== z) || !/^minecraft:(red|brown)_mushroom$/.test(cap.b)) return false;
      const dx = Math.sign(cap.x - x), dz = Math.sign(cap.z - z);
      for (let i = 1; i <= Math.abs(cap.x - x) + Math.abs(cap.z - z); i++) {
        if (!area.cells.some(log => log.b === b && log.y === y && log.x === x + i * dx && log.z === z + i * dz)) return false;
      }
      return true;
    });
  // Preserve whole-tree trips when time permits instead of taking just the bottom log.
  const canFellTree = gatherSupplies && activity === 'before-bed' && !dog && pose.gameTime + 600 < due;
  const tree = gatherSupplies && pose.gameTime + logTicks + 10 < due && area.cells.find(log => {
    const { x, y, z, b } = log;
    if (!inReach(x, y, z) || !(standingTree(log) || fallenTrunk(log))) return false;

    // ijfNB1: Only chop during a wait when the drop can land on reachable footing.
    const [startX, , startZ] = origin;
    const raisedGround = y > origin[1] && area.cells.some(c =>
      c.x === x && c.z === z && c.y === origin[1] && hasDrySupport(c.b) && !naturalLog.test(c.b));
    const footY = raisedGround ? origin[1] + 1 : origin[1];
    if (y < footY || area.cells.some(cell => cell.x === x && cell.z === z && cell.y >= footY + 2 && cell.y < y)) {
      return false;
    }
    const landing = [x, footY, z];
    if ((x === startX && z === startZ) || viable(landing, area.cells.filter(cell => cell !== log))) return true;
    // gCZPSI: a supported drop can be collected beside a trunk even when the next log blocks headroom.
    // HPhaAS: a log falling through clear air has the same pickup spot as a ground-level log.
    return !area.cells.some(c => c.x === x && c.z === z && c.y >= footY && c.y < y)
      && area.cells.some(c => c.x === x && c.z === z && c.y === footY - 1 && hasDrySupport(c.b))
      // POP27N, wF5ZOC: use actual pickup reach when already standing beside the drop.
      && pickupStances(landing, tileCenter(landing)).some(tile =>
        (String(tile) === String(origin) && inBounds(tile) && withinPickupWidth(coords(pose), tileCenter(landing)))
        || viable(tile) || (!canFellTree && pickupTurn(tile)));
  });
  // 9RoxBK: clear soft vegetation hiding the log, then check the crosshair again.
  async function aimAtLog(tile) {
    await action('look', { at: tile });
    let aimed = await action('observe');
    // dS3JZv: a step down during the turn changes eye height. Aim again from safe footing.
    if (aimed?.onGround === false) {
      const landed = await observeAfterLanding(action, aimed);
      if (!safeIdleWork(landed) || landed.gameTime + logTicks >= due) return landed;
      await action('look', { at: tile });
      aimed = await action('observe');
    }
    if (safeIdleWork(aimed) && aimed.gameTime + logTicks < due && SOFT_VEGETATION.test(aimed.crosshair?.block)) {
      // ZNJSaU: the walk can end on the canopy. Never clear the block supporting the player.
      const [x, y, z] = standingTile(coords(aimed));
      if (String(aimed.crosshair.pos) === String([x, y - 1, z])) return aimed;
      const cleared = await action('break_block', { pos: aimed.crosshair.pos, maxTicks: 60 });
      // n3NFb7: breaking the obstruction can turn the camera. Aim back at the log once.
      aimed = await action('observe');
      if (!cleared?.broken || !safeIdleWork(aimed) || aimed.gameTime + logTicks >= due
          || String(aimed.crosshair?.pos) === String(tile)) return aimed;
      await action('look', { at: tile });
      return action('observe');
    }
    return aimed;
  }
  // DDVTRN: use an axe or a free hand for camp timber, sparing the tool left in hand.
  if (tree && await selectBreakingTool(action, tree.b)) {
    let tile = [tree.x, tree.y, tree.z];
    const fresh = await action('observe');
    if (!safeIdleWork(fresh)) return;
    let aimed = await aimAtLog(tile);
    // e7fCPg: cut the same trunk's exposed log first when it hides the base.
    const hit = aimed?.crosshair;
    if (hit?.block === tree.b && String(hit.pos) === String([tree.x, tree.y + 1, tree.z])
        && !tried.has(String(hit.pos))) tile = hit.pos;
    tried.add(String(tile));
    // YYeOFH: if another block hides the log, take one dry step beside it and aim again.
    if (safeIdleWork(aimed) && aimed.gameTime + pickupTicks + logTicks < due
        && aimed.crosshair?.type === 'block' && String(aimed.crosshair.pos) !== String(tile)) {
      const side = pickupNeighbors(tile, tileCenter(tile)).find(step =>
        step[1] === origin[1] && range(step, origin) === 1 && range(step, tile) === 1 && viable(step));
      if (side) {
        const moved = await action('go_to', { pos: side, stopDistance: adjacentStop, maxTicks: pickupTicks });
        if (!moved?.arrived) return;
        aimed = await aimAtLog(tile);
      }
    }
    if (safeIdleWork(aimed) && aimed.gameTime + logTicks < due && String(aimed.crosshair?.pos) === String(tile)) {
      const broken = await chopLog(action, tile, logTicks);
      return { job: 'gather-wood', block: tree.b, broken: broken?.broken === true };
    }
  }
  // 4Ol0G3: short of wood with a tree a short walk from the bed, walk over and take it.
  // L6jcG5: seven minutes at the bed with no wood, and the half-chopped starter oak 16 blocks away.
  // Any leafy log we can reach from the ground counts, even where the bottom of the trunk is gone.
  // hHr1jk: a stocked player can still cut nearby timber after other camp work.
  if (canFellTree) {
    // PQKyLg: take iron already within reach before heading out or waiting for bedtime.
    const ironHere = `iron:${origin}`;
    const iron = new Set(['minecraft:iron_ore', 'minecraft:deepslate_iron_ore']);
    if (!tried.has(ironHere) && area.cells.some(cell => iron.has(cell.b) && eyeDistance(cell) <= 4.15)) {
      tried.add(ironHere);
      const inventory = await action('get_inventory');
      if (inventory?.slots && campMiningPick(inventory)) {
        const mined = new Set();
        await mineVisible(action, anchor.map(Math.floor), mined, iron, new Set(['minecraft:raw_iron']),
          new Set(), { guardExposures: true, triedDrops: tried });
        if (mined.size) {
          tried.delete(ironHere);
          return { job: 'mine-iron', mined: mined.size };
        }
      }
    }
    const visit = await findTree();
    if (visit?.short) return fellTree(visit);
    // hlIMKt: five minutes at the bed with coal showing in a ledge 5 blocks away. Go and take it.
    if (!tried.has('coal')) {
      const job = await fetchOre(coalErrand);
      if (job) return job;
    }
    // 6zM2n8: fill the stone reserve before cutting surplus wood.
    if (!tried.has('stone')) {
      const job = await fetchOre(stoneErrand);
      if (job) return job;
    }
    // 5tjz8X, 4ywcBS: only leave for surplus wood with time to walk out and back before dusk.
    if (visit && fitsBeforeDusk(visit)) return fellTree(visit);
  }
  // OYWnRC, rUPOJf: skip supply routes through a blocked step, even when the target changes.
  function outboundLegs(view, stance) {
    if (tried.has(`blocked:${stance}`)) return;
    const legs = walkLegs(view, origin, stance);
    if (legs && !legs.some(leg => tried.has(`blocked:${leg}`))) return legs;
  }
  // A nearby mob covers the adjacent stairs too. Give the last encounter one step of space.
  function clearApproach([x, y, z], here) {
    if (clearOfThreats(here)) return true;
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) {
      for (let k = z - 1; k <= z + 1; k++) tried.add(`blocked:${i},${j},${k}`);
    }
    return false;
  }
  async function fetchOre(errand, backBy = Infinity) {
    const { tag, ore: wanted, job } = errand;
    // vTnOhG: no walk fits in under 200 ticks, so don't stop to search the survey for one.
    if (pose.gameTime + 200 >= backBy) return;
    const half = (oreBelow + oreAbove) / 2;
    const center = [origin[0], origin[1] + oreAbove - half, origin[2]];
    const view = await action('get_blocks', { center, size: [supplyView[0], 2 * half + 1, supplyView[2]], format: 'json' });
    if (!view?.cells || view.stats?.unloadedChunks) return;
    tried.add(tag);
    const blocks = new Map(view.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
    const inView = tile => tile.every((axis, i) => Math.abs(axis - center[i]) <= (i === 1 ? half : supplyWalk));
    const exposed = view.cells.filter(({ x, y, z, b }) => b === wanted
      && [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => {
        const side = [x + dx, y + dy, z + dz];
        return inView(side) && !blocks.has(String(side));
      }));
    if (!exposed.length) return;
    const stock = await action('get_inventory');
    const pickaxe = stock?.slots && campMiningPick(stock);
    const needed = ({ reserve, drop }) => reserve - stock.slots.filter(item => drop.test(item.id))
      .reduce((sum, item) => sum + item.count, 0);
    if (!pickaxe || needed(errand) <= 0) return;
    const stances = exposed.flatMap(({ x, y, z }) => [-2, -1, 0, 1].flatMap(dy =>
      [-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dz => ({ ore: [x, y, z], stance: [x + dx, y + dy, z + dz] })))))
      .filter(({ ore, stance: [x, y, z] }) => hasDrySupport(blocks.get(String([x, y - 1, z])) ?? '')
        && !blocks.has(String([x, y, z])) && !blocks.has(String([x, y + 1, z]))
        && String([x, y - 1, z]) !== String(ore)
        && range(tileCenter([x, y, z]), anchor) <= supplyWalk)
      .sort((a, b) => range(a.stance, a.ore) - range(b.stance, b.ore)
        || range(a.stance, origin) - range(b.stance, origin));
    // Each spot with no way there costs a path search, so try a few dozen.
    const spots = new Map();
    for (const { stance, ore } of stances) {
      const key = String(stance);
      if (!spots.has(key)) spots.set(key, { stance, targets: [] });
      spots.get(key).targets.push(String(ore));
    }
    for (const { stance, targets } of [...spots.values()].slice(0, stanceTries)) {
      const legs = outboundLegs(view, stance);
      if (!legs) continue;
      // HWZq7H: leave every block under the walk home, including stairs between waypoints.
      const protectedGround = new Set();
      const keepFloor = ([x, y, z]) => protectedGround.add(String([x, y - 1, z]));
      keepFloor(stance);
      const returnLegs = walkLegs(view, stance, home, steps => steps.forEach(keepFloor));
      // EDgLeg: skip a mining trip if every target supports the walk home.
      if (!returnLegs || targets.every(key => protectedGround.has(key))) continue;
      // mineFrom stops cutting 200 ticks before the deadline, which covers the walk home.
      const out = legs.reduce((sum, leg, i) => sum + walkTicks(legs[i - 1] ?? origin, leg), 0);
      if (pose.gameTime + out + 200 >= backBy) continue;
      for (const [index, leg] of legs.entries()) {
        const maxTicks = walkTicks(legs[index - 1] ?? origin, leg);
        const step = await action('go_to', { pos: leg, stopDistance: adjacentStop, maxTicks });
        // H0rFGh, jgL8ko: a horizontal arrival can still be on the rim. Land before the next step.
        const high = step?.arrived && step.position?.[1] > leg[1];
        const arrived = high || step?.reason?.startsWith('landed at y ')
          ? await settleOnDryStep(action, leg, undefined, false, 14) : step?.arrived;
        // mzHDHK: turn around at the first dangerous stair, before the paths to different ore split.
        if (!arrived || (index + 1 < legs.length && !clearApproach(leg, await action('observe')))) {
          if (arrived) await walkBack(leg, walkLegs(view, leg, home) ?? [origin, ...legs.slice(0, index)].reverse());
          tried.add(`blocked:${leg}`);
          tried.delete(tag);
          return { job, mined: 0 };
        }
      }
      await hold(action, pickaxe.id);
      let result = await mineFrom(stance, protectedGround, errand);
      // i2Kzwj: if coal is out of reach, take needed stone here before walking home.
      if (!result.mined && errand === coalErrand && !tried.has(`blocked:${stance}`)
          && !tried.has(stoneErrand.tag) && needed(stoneErrand) > 0) {
        const stone = await mineFrom(stance, protectedGround, stoneErrand);
        if (stone.mined) result = stone;
      }
      // SAdMCH: follow the protected route home before a smaller survey loses sight of camp.
      const from = standingTile(coords(await action('observe')));
      if (String(from) !== String(stance)) {
        // GWIIyx: mining ended round a bend from where it started, and walking straight back ran into rock.
        // Survey again and go back out along what you dug.
        const dug = await action('get_blocks', { center, size: [supplyView[0], 2 * half + 1, supplyView[2]], format: 'json' });
        returnLegs.unshift(...(dug?.cells && walkLegs(dug, from, stance)) || [stance]);
      }
      await walkBack(from, returnLegs);
      return result;
    }

    async function walkBack(from, route) {
      for (const pos of route) {
        const step = await action('go_to', { pos, stopDistance: adjacentStop, maxTicks: walkTicks(from, pos) });
        if (!step?.arrived) break;
        from = pos;
      }
    }

    async function mineFrom(stance, protectedGround, material) {
      const { tag, ore: wanted, job } = material;
      const mined = new Set();
      // TlaVkg: stopping after 8 blocks sent the player 23 blocks home between every 8 stone.
      // Take what you walked out for before walking back.
      const cuts = Math.min(needed(material), pickaxe.cuts);
      for (let swing = 0; swing < cuts; swing++) {
        // 8QDA6N: after a pickup, land before deciding whether to keep mining.
        let here = swing === 0 ? await action('observe') : await observeAfterLanding(action);
        // rCnY2Z: finish stepping down onto the quarry floor before judging whether it's safe to mine.
        if (swing === 0 && here?.onGround === false) {
          if (!await settleOnDryStep(action, stance, undefined, false, 14, undefined, { allowNudge: false })) break;
          here = await action('observe');
        }
        // 9QaK4C: a ledge too dangerous to mine is a blocked approach for every supply trip.
        if (!safeIdleWork(here)) {
          if (!swing) {
            clearApproach(stance, here);
            tried.add(`blocked:${stance}`);
            tried.delete(tag);
          }
          break;
        }
        if (here.gameTime + 200 >= due) break;
        // j8Ljz4: walk home instead of stockpiling spare stone in darkness without torch supplies.
        const light = await action.lightAtWaypoint?.();
        if (material === stoneErrand && light === 'unlit') {
          tried.add(tag);
          return { job, mined: mined.size };
        }
        const before = mined.size;
        // J2Zdqf: the stone at [88,64,40] sat under two dirt blocks. The player looked at it, left, and stood by
        // the bed for six minutes. Cut the soil off the stone you walked to.
        const uncovered = await mineVisible(action, anchor.map(Math.floor), mined, new Set([wanted]),
          new Set([wanted === coalErrand.ore ? 'minecraft:coal' : 'minecraft:cobblestone']), protectedGround,
          { triedDrops: tried, lightChecked: true, uncoverShallowStone: wanted === stoneErrand.ore });
        if (mined.size === before && !uncovered) break;
      }
      // Stone is plentiful: keep coming back while the pickaxe is still getting some.
      if (wanted === stoneErrand.ore && mined.size) tried.delete(tag);
      return { job, mined: mined.size };
    }
  }
  function fitsBeforeDusk({ stance }) {
    return pose.timeOfDay + walkTicks(origin, stance) + walkTicks(stance, home) < FIELD_CAMP_WORK_END;
  }
  async function findTree(beyondCamp = false) {
    if (tried.has('no-tree')) return;
    const lacksWood = stock => {
      const carried = stock?.slots?.filter(item => /_(?:log|planks)$/.test(item.id))
        .reduce((sum, item) => sum + item.count, 0) ?? 0;
      return carried < woodReserve || (housePlanks > 0 && carriedWoodInPlanks(stock) < housePlanks);
    };
    let stock;
    if (!beyondCamp && tried.has('no-nearby-tree')) {
      stock = await action('get_inventory');
      if (!lacksWood(stock)) return;
    }
    // UQ2bi8, 7u0h2l: six minutes at the bed, and only trees rooted at camp height counted. Look down a
    // hillside too, and stand on the ground under the trunk, wherever that is.
    // The walk is measured from the bed, so look from there: the only oak was 32 blocks from the bed and
    // 34 from where the player stood.
    const [bedX, , bedZ] = anchor.map(Math.floor);
    const view = await action('get_blocks', { center: [bedX, origin[1] + 1, bedZ],
      size: [supplyView[0] + 2, 15, supplyView[2] + 2], format: 'json' });
    if (!view?.cells || view.stats?.unloadedChunks) return;
    const blocks = new Map(view.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
    // The height to stand at under this log, past any air and leaves. Another log below is not ground.
    const footing = ({ x, y, z }) => {
      let ground = y - 1;
      while (ground > origin[1] - 7 && (blocks.get(String([x, ground, z]))?.endsWith('_leaves') ?? true)) ground--;
      const b = blocks.get(String([x, ground, z])) ?? '';
      return hasDrySupport(b) && !naturalLog.test(b) && !b.endsWith('_leaves') ? ground + 1 : undefined;
    };
    // Zxcb95: prefer the shortest walk per reachable log while gathering around camp.
    const walkPerLog = visit => range(tileCenter(visit.stance), coords(pose)) / visit.targets.length;
    const visits = view.cells.filter(log => standingTree(log, view.cells, origin[1] + 8))
      .map(log => ({ log, foot: footing(log) }))
      .filter(({ log, foot }) => foot !== undefined && log.y - foot <= groundReach)
      .flatMap(({ log, foot }) => [[1, 0], [-1, 0], [0, 1], [0, -1]]
        // tTHCWc: a safe step beside the trunk can be above or below its base.
        .flatMap(([dx, dz]) => [foot, foot - 1, foot + 1]
          .map(y => ({ log, foot, stance: [log.x + dx, y, log.z + dz] }))))
      .filter(({ stance: [x, y, z] }) => hasDrySupport(blocks.get(String([x, y - 1, z])))
        && !hasDrySupport(blocks.get(String([x, y, z]))))
      .filter(({ stance }) => range(tileCenter(stance), anchor) <= supplyWalk)
      .map(visit => ({ ...visit, targets: reachableFrom(view.cells, visit) }))
      .filter(visit => visit.targets.length > 0)
      .sort((a, b) => walkPerLog(a) - walkPerLog(b));
    if (!visits.length) {
      tried.add('no-tree');
      return;
    }
    stock ??= await action('get_inventory');
    const short = lacksWood(stock);
    const roam = short || beyondCamp;
    // odVvWP: leave the camp work area for needed timber and keep optional cuts close to the bed.
    // kwKXAd: count the walk around the trunk. Straight-line distance only bounds it from below.
    let best, bestCost = Infinity;
    for (const visit of visits) {
      if (walkPerLog(visit) >= bestCost) break;
      if (!roam && !inBounds(visit.stance)) continue;
      const legs = outboundLegs(view, visit.stance);
      if (!legs || (!roam && !legs.every(inBounds))) continue;
      const distance = legs.reduce((sum, leg, i) => sum + range(tileCenter(leg),
        i ? tileCenter(legs[i - 1]) : coords(pose)), 0);
      const cost = distance / visit.targets.length;
      if (cost >= bestCost) continue;
      const returning = walkLegs(view, visit.stance, home);
      if (!returning || (!roam && !returning.every(inBounds))) continue;
      best = { ...visit, legs };
      bestCost = cost;
    }
    if (best) return { ...best, view, logLimit: logsUntilCampAxe(stock), short };
    tried.add(roam ? 'no-tree' : 'no-nearby-tree');
  }
  // What shows of this tree from the stance, bottom first.
  function reachableFrom(cells, { log: { x, y, z, b }, stance }) {
    const eye = [stance[0] + 0.5, stance[1] + 1.62, stance[2] + 0.5];
    return cells.filter(c => c.b === b && c.y >= y && Math.abs(c.x - x) <= 2 && Math.abs(c.z - z) <= 2
        && range([c.x + 0.5, c.y + 0.5, c.z + 0.5], eye) <= 4.5)
      .sort((a, c) => a.y - c.y || range([a.x, a.z], [x, z]) - range([c.x, c.z], [x, z]));
  }
  async function fellTree({ log: { x, y, z, b }, foot, legs, view, targets, logLimit }) {
    tried.add(String([x, y, z]));
    if (!await selectBreakingTool(action, b)) return;
    const walked = [origin];
    const walk = async leg => pushThrough(leg, adjacentStop, walkTicks(walked.at(-1), leg));
    const removed = new Set();
    let arrived = true;
    for (const leg of legs) {
      arrived = await walk(leg);
      if (arrived) walked.push(leg);
      if (arrived && leg !== legs.at(-1)) arrived = clearApproach(leg, await action('observe'));
      if (!arrived) {
        tried.add(`blocked:${leg}`);
        break;
      }
    }
    // OL9mIK: finish stepping down before aiming at the trunk from the new footing.
    const landed = arrived && await observeAfterLanding(action);
    if (arrived && clearApproach(walked.at(-1), landed) && safeIdleWork(landed)) {
      const columns = new Map();
      const cuts = targets.map(({ x, y, z }) => [x, y, z]);
      while (cuts.length && removed.size < logLimit) {
        const aimed = await aimAtLog(cuts[0]);
        if (!safeIdleWork(aimed) || aimed.gameTime + logTicks >= due) break;
        // dwgoAb: if another planned log hides this one, cut it first and look again.
        const hit = cuts.findIndex(tile => String(tile) === String(aimed.crosshair?.pos));
        if (hit < 0 || (aimed.crosshair.block && aimed.crosshair.block !== b)) {
          cuts.shift();
          continue;
        }
        const [tile] = cuts.splice(hit, 1);
        tried.add(String(tile));
        if (!(await chopLog(action, tile, logTicks))?.broken) continue;
        removed.add(String(tile));
        columns.set(String([tile[0], tile[2]]), [tile[0], foot, tile[2]]);
      }
      // 4XczcT: a branch can hang over a pit. Take the dry route between pickups too.
      view = { ...view, cells: view.cells.filter(c => c.b !== b || !removed.has(String([c.x, c.y, c.z]))) };
      for (const under of columns.values()) {
        for (const leg of walkLegs(view, walked.at(-1), under) ?? []) {
          if (!await pushThrough(leg, 0.35, pickupTicks)) break;
          walked.push(leg);
        }
      }
    }
    // Head back to where we were waiting.
    for (const leg of walkLegs(view, walked.at(-1).map(Math.floor), home) ?? [home, ...walked.slice(1, -1)].reverse()) {
      if (!await walk(leg)) break;
      walked.push(leg);
    }
    return { job: 'gather-wood', block: b, broken: removed.size > 0, logs: removed.size };
  }
  // A player punches through a low canopy to get to the trunk.
  async function pushThrough(pos, stopDistance, maxTicks) {
    for (let leaves = 0; leaves < 4; leaves++) {
      const walked = await action('go_to', { pos, stopDistance, maxTicks });
      if (walked?.arrived) return true;
      const leaf = /blocked by minecraft:\w+_leaves at (-?\d+),(-?\d+),(-?\d+)/.exec(walked?.reason);
      if (!leaf) return false;
      // lwKQdm: retry the same walk only after clearing the obstruction.
      if (!(await action('break_block', { pos: leaf.slice(1).map(Number), maxTicks: 60 }))?.broken) return false;
    }
    return false;
  }
  // n9KANp, JaYjpO: clear grass that could intercept a camp interaction while waiting for dinner or night.
  if ((activity === 'before-bed' || activity === 'cooking') && !dog && pose.gameTime + 30 < due) {
    // yefqaK: include both halves of the bed as well as the player's stance.
    const bedside = [origin];
    for (const { x, y, z, b } of area.cells) {
      if (/^minecraft:\w+_bed$/.test(b) && range(tileCenter([x, y, z]), anchor) <= 1) bedside.push([x, y, z]);
    }
    const workArea = activity === 'cooking' ? [...bedside, anchor.map(Math.floor)] : bedside;
    // 0VaiJi: grass on a step beside the bed can block the first look at Mushroom at eye level.
    // HtPCO2: clear nearer grass first so it cannot block the next bedside target.
    const plant = area.cells.filter(({ x, y, z, b }) => (/^minecraft:(?:short_grass|tall_grass|fern|large_fern)$/.test(b)
      // ixoIyB: clear leaves directly in our line of sight at eye level during camp waits.
      || (b.endsWith('_leaves') && y === origin[1] + 1 && String(pose.crosshair?.pos) === String([x, y, z])))
      // qnxvQu: use full Survival block reach for vegetation. The crosshair confirms a clear hit.
      && inReach(x, y, z) && workArea.some(([bx, by, bz]) => y >= by && y <= by + 1
        && Math.abs(x - bx) <= 1 && Math.abs(z - bz) <= 1)
      && range(tileCenter([x, y, z]), anchor) <= leash && !tried.has(String([x, y, z])))
      .sort((a, b) => eyeDistance(a) - eyeDistance(b))[0];
    if (plant) return clearPlant(plant);
    async function clearPlant(plant) {
      const tile = [plant.x, plant.y, plant.z];
      tried.add(String(tile));
      await action('look', { at: tile });
      const aimed = await action('observe');
      if (!safeIdleWork(aimed)) return;
      const hit = aimed.crosshair;
      const broken = aimed.gameTime + 8 < due && hit?.block === plant.b && String(hit.pos) === String(tile)
        && await action('break_block', { pos: tile, maxTicks: 8 });
      await action('look', { yaw: pose.yaw, pitch: pose.pitch });
      return { job: plant.b.endsWith('_leaves') ? 'clear-leaves' : 'clear-grass', block: plant.b, broken: broken?.broken === true };
    }
    // eitNrd, JbVexZ: replant during a long camp wait. Placement uses arm's reach without leaving the furnace.
    if ((activity === 'cooking' || bedside.length >= 3) && !tried.has('sapling') && pose.gameTime + 200 < due) {
      // AnBKg4: keep replanting on separate open sites while we have spare saplings.
      const clearOf = workArea.concat(area.cells.filter(cell => cell.b.endsWith('_sapling')
        || cell.b.endsWith('_bed') || cell.b === 'minecraft:crafting_table' || cell.b === 'minecraft:furnace')
        .map(({ x, y, z }) => [x, y, z]));
      // KZK0Qo: plant on reachable ground up to one step above or below our feet.
      const sites = area.cells.filter(({ x, y, z, b }) => Math.abs(y + 1 - origin[1]) <= 1
        && /^minecraft:(?:grass_block|dirt|podzol)$/.test(b)
        && eyeDistance({ x, y, z }) <= 4.5
        && !tried.has(String([x, y + 1, z]))
        && clearOf.every(([bx, , bz]) => Math.hypot(x - bx, z - bz) >= 3))
        .map(soil => ({ soil, above: area.cells.filter(c => c.x === soil.x && c.z === soil.z && c.y > soil.y) }));
      // NBuMOl: prefer bare soil. With a spare sapling, clear a single tuft and resurvey before planting.
      const site = sites.find(s => !s.above.length) ?? sites.find(({ soil, above }) =>
        above.length === 1 && above[0].y === soil.y + 1 && /^minecraft:(?:short_grass|fern)$/.test(above[0].b));
      if (site) {
        const { soil, above: [cover] } = site;
        stock ??= await action('get_inventory');
        // Only trees that can grow from a single sapling.
        const sapling = stock?.slots?.find(stack => /^minecraft:(?:oak|spruce|birch|jungle|acacia|cherry)_sapling$/.test(stack.id));
        if (sapling && cover) {
          const cleared = await clearPlant(cover);
          if (cleared?.broken) tried.delete(String([cover.x, cover.y, cover.z]));
          return cleared;
        }
        // FPyuH2: an empty pack is no planting attempt. A sapling can drop later.
        if (sapling) {
          const tile = String([soil.x, soil.y + 1, soil.z]);
          tried.add(tile);
          const job = await plantSapling(action, soil, sapling, due);
          if (job?.planted) tried.add(`planted:${tile}`);
          // 0bstBl: a failed placement rules out this site only. Try different soil next pulse.
          if (job) return job;
          tried.add('sapling');
        }
      }
    }
    if (activity === 'cooking' && gatherSupplies && !tried.has('cooking-craft')) {
      stock ??= await action('get_inventory');
      const kit = spareQuarryRecipe(stock);
      const recipe = kit ?? spareCookingFuel(stock, pose.timeOfDay + (due - pose.gameTime));
      if (recipe) {
        const fresh = await action('observe');
        if (!safeIdleWork(fresh) || fresh.gameTime + 30 >= due) return;
        const result = await action('craft', recipe);
        if (result?.success) return { job: kit ? 'quarry-kit' : 'camp-fuel', item: recipe.item, crafted: result.crafted };
        tried.add('cooking-craft');
      }
    }
    // M3AqLl: 25 s beside the furnace with two planks and a birch five blocks away. Short of wood, take
    // a tree while dinner cooks if the walk out, a log and the walk back fit before it is ready.
    // vTnOhG: dinner was 46 ticks off, and the player stood 16 seconds at the furnace planning a tree,
    // coal and stone trip that could not fit. Plan a trip only with time for the shortest one.
    if (activity === 'cooking' && gatherSupplies
        && pose.gameTime + 2 * walkTicks(origin, origin) + logTicks + pickupTicks < due) {
      const visit = await findTree();
      if (visit?.short && pose.gameTime + walkTicks(origin, visit.stance) + walkTicks(visit.stance, home)
          + logTicks + pickupTicks < due) return fellTree(visit);
      // Cg8rhX: 25 s watching mutton cook with no cobblestone and the pit's stone six blocks down the
      // stair. The same goes for ore: fetch it if the walk out, some swings and the walk back fit.
      for (const errand of [coalErrand, stoneErrand]) {
        if (tried.has(errand.tag)) continue;
        const job = await fetchOre(errand, due);
        if (job) return job;
      }
    }
  }
  if (!gatherSupplies) tried.add('area-clear');
  // 8Y0Hfh: 14 logs, 8 coal and 64 cobblestone filled every reserve, and the player stood at the bed for four
  // and a half daylight minutes beside a spruce forest. Camp work comes first, but any work beats standing
  // still: with nothing nearer to do, walk to a farther tree if the trip fits before field work ends.
  if (canFellTree) {
    const visit = await findTree(true);
    if (visit && fitsBeforeDusk(visit)) return fellTree(visit);
  }
  // WSjEbF: During a wait, walk only for a specific errand. Survey from here otherwise.
  return lookAround(area.cells);
}
