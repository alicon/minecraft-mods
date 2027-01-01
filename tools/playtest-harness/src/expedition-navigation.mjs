const CARDINAL = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const GOLDEN_ANGLE = 2.399963229728653;
let explorationState = null;

function hashUnit(seedStr, a, b, c) {
  let h = 2166136261;
  const s = `${seedStr}:${a}:${b}:${c}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

export function configureExploration(config) {
  if (!config) {
    explorationState = null;
    return;
  }
  const seed = String(config.seed ?? '1');
  const attempt = Math.max(0, Number(config.attempt ?? 0));
  const baseAngle = (hashUnit(seed, attempt, 0, 0) + 1) * Math.PI;
  const failedZones = Array.isArray(config.failedZones)
    ? config.failedZones.filter(z => Array.isArray(z) && z.length >= 3 && z.every(Number.isFinite))
    : [];
  explorationState = { seed, attempt, baseAngle, failedZones, calls: 0 };
}

export function createScoutingBearing() {
  let sector = 0;
  let origin;
  let farthest = 0;
  let stagnant = 0;

  // qQP8M2: at (-68,366) the next compass heading pointed 137 degrees, straight back at the shore
  // corner walked at (-93,389). A new direction must not lead back over ground already walked.
  const leadsBack = (here, trail, heading) => trail.some(([x, , z]) => {
    const range = Math.hypot(x - here[0], z - here[2]);
    return range > 16 && range <= 48
      && ((x - here[0]) * Math.cos(heading) + (z - here[2]) * Math.sin(heading)) / range > Math.SQRT1_2;
  });

  function turn(here, trail = []) {
    let next = sector + 1;
    while (next <= sector + 8 && leadsBack(here, trail, next * GOLDEN_ANGLE)) next++;
    sector = next > sector + 8 ? sector + 1 : next;
    origin = here;
    farthest = 0;
    stagnant = 0;
  }

  return {
    get sector() { return sector; },
    get stagnant() { return stagnant; },
    turn,
    observe(here, trail) {
      origin ??= here;
      const range = Math.hypot(here[0] - origin[0], here[2] - origin[2]);
      if (range >= farthest + 4) {
        farthest = range;
        stagnant = 0;
      } else if (++stagnant >= 14) {
        turn(here, trail);
        return true;
      }
      return false;
    },
  };
}

export function isFreshTimberBank(bank, trail, scanRadius, target) {
  // Znjyqd, gHx3Kj: avoid earlier timber searches, counting nearby steps on this shore as one search.
  const departure = trail.at(-1);
  return trail.every(stop => {
    const earlierSearch = !target && distance(stop, departure) > scanRadius;
    return distance(bank, stop) >= (earlierSearch ? scanRadius : 8);
  });
}

function failedZonePenalty([tx, , tz], radius = 76, weight = 16) {
  if (!explorationState?.failedZones.length) return 0;
  let penalty = 0;
  for (const [fx, , fz] of explorationState.failedZones) {
    const d = Math.hypot(tx - fx, tz - fz);
    if (d < 28) penalty += weight * (1 - d / 28) + 6;
    else if (d < radius) penalty += 8 * (1 - (d - 28) / (radius - 28));
  }
  return penalty;
}

function stallSpotPenalty([tx, , tz]) {
  if (!explorationState?.failedZones.length) return 0;
  return explorationState.failedZones.some(([fx, , fz]) => Math.hypot(tx - fx, tz - fz) <= 1.5) ? 12 : 0;
}
export const GROUND_COVER = /^minecraft:(?:short_grass|tall_grass|fern|large_fern|dead_bush|short_dry_grass|tall_dry_grass|bush|wildflowers|leaf_litter|pink_petals|dandelion|poppy|cornflower|oxeye_daisy|azure_bluet|allium|blue_orchid|lily_of_the_valley|[a-z_]+_tulip|torchflower|snow)$/;
export const TALL_COVER = /^minecraft:(?:tall_grass|large_fern|tall_dry_grass|rose_bush|lilac|peony|sunflower)$/;
const ICE = /:(?:ice|packed_ice|blue_ice)$/;
const SAND = /^minecraft:(?:red_)?sand$/;
const HEADROOM = /:(?:air|cave_air|void_air|short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|leaf_litter|wildflowers|\w+_button|torch|wall_torch)$/;
// Flowers have no collision, but wither roses and berry bushes can hurt a traveller.
// zSMEjN: small mushrooms don't block a walk, even when the survey still shows one above a cut log.
const WALKABLE_COVER = /:(?:\w+_carpet|vine|glow_lichen|bush|(?:brown|red)_mushroom|short_dry_grass|tall_dry_grass|allium|azure_bluet|blue_orchid|cornflower|lily_of_the_valley|oxeye_daisy|(?:white|red|orange|pink)_tulip|rose_bush|lilac|peony|sunflower|pink_petals|torchflower)$/;
// zm0774: Full moss blocks support a player just like dirt.
// i6NrHr: a calcite peak (S1-stone) had no walkable footing, so the scout stood still for 80s.
const SUPPORT = /:(?:grass_block|(?:pale_)?moss_block|dirt|dirt_path|mud|(?:muddy_)?mangrove_roots|coarse_dirt|rooted_dirt|podzol|mycelium|clay|pumpkin|melon|hay_block|stone|smooth_stone|(?:polished_)?(?:granite|andesite|diorite)|deepslate|tuff|calcite|dripstone_block|(?:deepslate_)?(?:coal|iron|copper|gold|redstone|lapis|diamond|emerald)_ore|(?:mossy_)?cobblestone|cobbled_deepslate|(?:mossy_|cracked_)?stone_bricks|end_stone|end_stone_bricks|obsidian|bedrock|netherrack|nether_(?:quartz|gold)_ore|(?:(?:chiseled_)?polished_|gilded_)?blackstone|(?:cracked_)?polished_blackstone_bricks|basalt|smooth_basalt|soul_soil|soul_sand|crimson_nylium|warped_nylium|nether_bricks|(?:(?:cut|smooth|chiseled)_)?(?:red_)?sandstone|(?:[a-z_]+_)?terracotta|(?:red_)?sand|gravel|snow_block|ice|packed_ice|blue_ice|\w+_(?:leaves|log|wood|planks|wool))$/;
const LEAVES = /_leaves$/;
// q9GUsh: giant mushroom caps and stems are solid canopy a player can cut down through.
const GIANT_MUSHROOM = /^minecraft:(?:(?:red|brown)_mushroom_block|mushroom_stem)$/;
const TABLE_COVER = /:(?:short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|leaf_litter|wildflowers|\w+_leaves)$/;
const QUARRY_BLOCK = /^minecraft:(?:grass_block|dirt|coarse_dirt|podzol|stone|andesite|diorite|granite|deepslate|smooth_basalt|(?:deepslate_)?(?:coal|copper|iron)_ore)$/;
// KnN2xq: a plant in the water still floods an exposed stair.
export function isQuarryHazard(id) {
  return isWaterColumnBlock(id) || /^minecraft:(?:lava|powder_snow|.*sand|gravel)$/.test(id ?? '');
}
export const SCOUTING_ROCK = /^minecraft:(?:stone|andesite|diorite|granite|deepslate)$/;
const SHELTER_BLOCK = /^minecraft:(?:dirt|mud|grass_block|stone|cobblestone|granite|diorite|andesite|deepslate|end_stone|end_stone_bricks|obsidian|netherrack|blackstone|nether_bricks|snow_block)$/;
export const TERRACOTTA_OR_SANDSTONE = /^minecraft:(?:(?:[a-z_]+_)?terracotta|(?:red_)?sandstone)$/;
export const MAX_WALK_SEGMENT = 10;
export const SWIM_TICKS_PER_BLOCK = 8;
export const WALK_TICKS_PER_BLOCK = 5;
export const SHORE_DEPTH = 6;
const IRON_ORE = /^minecraft:(?:deepslate_)?iron_ore$/;
export const DOORWAY_OBSTRUCTION = /^minecraft:(?:\w+_door|iron_bars)$/;
export const STRONGHOLD_MASONRY = /^minecraft:(?:(?:cracked_|mossy_|chiseled_)?stone_bricks|(?:mossy_)?stone_brick_stairs)$/;
// A stronghold can open directly into a trial chamber. Only ordinary full
// building blocks are footing or tunnel material, never a grate, bulb or vault.
export const CHAMBER_MASONRY = /^minecraft:(?:(?:chiseled_|polished_)?tuff|(?:chiseled_)?tuff_bricks|(?:waxed_)?(?:copper_block|(?:exposed_|weathered_|oxidized_)(?:cut_|chiseled_)?copper|(?:cut_|chiseled_)copper))$/;
const PARTIAL_SUPPORT = /^minecraft:[a-z0-9_]+_(?:stairs|slab)$/;
const INFESTED_STONE_BRICKS = /^minecraft:infested_(?:(?:mossy_|cracked_|chiseled_)?stone_bricks)$/;

const air = block => !block || /:(?:air|cave_air|void_air)$/.test(block);

export function gap(id) {
  return id === undefined || HEADROOM.test(id) || WALKABLE_COVER.test(id);
}

// KlNBjC: Java expands the player box one block on each horizontal axis.
// Include both half-widths and leave room to stop short of the tile center.
export function withinPickupWidth([x, , z], pos, stopDistance = 0) {
  const reach = 1 + 0.3 + 0.125 - stopDistance;
  return Math.abs(x - pos[0]) < reach && Math.abs(z - pos[2]) < reach;
}

export function pickupNeighbors([x, y, z], pos, stopDistance = 0.3) {
  return [x - 1, x, x + 1].flatMap(px => [z - 1, z, z + 1].map(pz => [px, y, pz]))
    .filter(([px, , pz]) => (px !== x || pz !== z) && withinPickupWidth([px + 0.5, y, pz + 0.5], pos, stopDistance));
}

// qLNhxH: Keep the whole 0.6-block-wide stance supported while harvesting.
export function overlapsFootprint({ x, z }, blockX, blockZ, width = 0.6) {
  const reach = (1 + width) / 2;
  return Math.abs(blockX + 0.5 - x) < reach && Math.abs(blockZ + 0.5 - z) < reach;
}

export function hasDrySupport(id) {
  return SUPPORT.test(id ?? '') || CHAMBER_MASONRY.test(id ?? '') || GIANT_MUSHROOM.test(id);
}

export function hasStrongholdSupport(id) {
  return hasDrySupport(id) || id === 'minecraft:spawner' || PARTIAL_SUPPORT.test(id ?? '') || INFESTED_STONE_BRICKS.test(id ?? '');
}

export function isWaterColumnBlock(id) {
  return /:(?:water|bubble_column|kelp(?:_plant)?|(?:tall_)?seagrass)$/.test(id ?? '');
}

// kMaSi6, eNqjJA: before leaving dry ground, look for a walk beyond the opposite waterline.
function inland(at, [x, y, z]) {
  return !CARDINAL.some(([dx, dz]) => isWaterColumnBlock(at(x + dx, y - 1, z + dz)));
}

export const SWIM_WARNING_DISTANCE = 7;

export function waterExitWaypoint(cells, [x, y, z], ceiling,
  { fromShore = false, requireContinuation = fromShore, toward, bank, acceptBank, skipEdge, hazards = [], wetFooting, seekAir = false } = {}) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = (a, b, c) => blocks.get(`${a},${b},${c}`);
  let surface = fromShore ? y - 1 : [y, y - 1, y + 1].find(height => isWaterColumnBlock(at(x, height, z)));
  surface ??= wetFooting;
  if (surface === undefined) return null;
  while (surface < ceiling && isWaterColumnBlock(at(x, surface + 1, z))) surface++;
  const departure = at(x, surface + 1, z);
  // A lily pad can be the starting perch above surveyed water (yM1T6w).
  const floatingPerch = departure === 'minecraft:lily_pad' && gap(at(x, surface + 2, z));
  if (surface + 2 > ceiling) return null;
  if (!gap(departure) && !floatingPerch) {
    // JZIjom: a swimmer pressed against a ceiling can take a single stroke into daylight.
    // 5ka7JK: a one-block pocket is a ceiling too, and the open column beside it can stand higher than the roof.
    if (seekAir && !fromShore) {
      for (const [dx, dz] of CARDINAL) {
        const tx = x + dx;
        const tz = z + dz;
        if (skipEdge?.(x, z, tx, tz)) continue;
        let top = y;
        while (top <= ceiling && isWaterColumnBlock(at(tx, top, tz))) top++;
        if (top > surface && gap(at(tx, top, tz)) && gap(at(tx, top + 1, tz))) {
          return { surface, waypoint: [tx, tz], seekAir: true };
        }
      }
    }
    return null;
  }

  const visited = new Set([`${x},${z}`]);
  const queue = [{ tile: [x, z], path: [] }];
  // iw39gi: don't swim back into reach of a pursuer, even for the nearest bank.
  const clearance = (x, z) => hazards.length
    ? Math.min(...hazards.map(([hx, , hz]) => Math.hypot(x + 0.5 - hx, z + 0.5 - hz))) : Infinity;
  let best = clearance(x, z);
  const retreat = best <= SWIM_WARNING_DISTANCE;
  // LPKPuS: finish centering on the chosen bank when our feet still touch water behind us.
  if (!retreat && wetFooting === surface && bank?.[0] === x && bank[1] === surface + 1 && bank[2] === z
      && gap(at(x, surface + 2, z)) && !skipEdge?.(x, z, x, z)) {
    return { surface, waypoint: [x, z], bank };
  }
  let escape;
  // 45hoC7: compare every landing with one dry walk from this shore.
  const crossings = [];
  const directedBanks = [];
  let isolatedBank;
  let stepUp;
  let rim;
  let upstream;
  let highest = surface;
  for (const { tile: [px, pz], path } of queue) {
    for (const [dx, dz] of CARDINAL) {
      const tx = px + dx;
      const tz = pz + dz;
      const key = `${tx},${tz}`;
      if (visited.has(key) || skipEdge?.(px, pz, tx, tz)) continue;
      // a3q9Oj: the first step off shore needs standing headroom before the player sinks into the water.
      if (fromShore && !path.length && !gap(at(tx, surface + 2, tz))) continue;
      const distanceToMob = clearance(tx, tz);
      if (distanceToMob < SWIM_WARNING_DISTANCE && distanceToMob < clearance(px, pz)) continue;
      visited.add(key);
      const next = [...path, [tx, tz]];
      const support = at(tx, surface, tz);
      // eKD94r: step onto snow at the waterline only when solid ground supports it.
      let floorY = support === 'minecraft:snow' ? surface - 1 : surface;
      let headroomY = surface;
      // yRyNDI: a swimmer in a cave pool can step down onto a dry floor one or two blocks under the waterline.
      if (!fromShore && !hasDrySupport(at(tx, floorY, tz)) && gap(at(tx, floorY, tz))) {
        for (let drop = 1; drop <= 2; drop++) {
          if (!gap(at(tx, floorY - drop + 1, tz))) break;
          if (hasDrySupport(at(tx, floorY - drop, tz))) { floorY -= drop; headroomY = floorY; break; }
        }
      }
      // MAYIwf: a swimmer in a pit whose rim stands one block over the waterline jumps up onto it, as a player
      // does. The trial hopped in place for 60s because only waterline-level floors counted as an exit.
      if (!fromShore && !rim && !acceptBank && !toward && !bank && isWaterColumnBlock(support)
          && hasDrySupport(at(tx, surface + 1, tz)) && !at(tx, surface + 1, tz).endsWith('_leaves')
          && gap(at(tx, surface + 2, tz)) && gap(at(tx, surface + 3, tz))
          && dryWaypoint(cells, [tx, surface + 2, tz], [], undefined, 'surface')) rim = [tx, tz];
      const floor = at(tx, floorY, tz);
      if ((!fromShore || path.length) && hasDrySupport(floor) && !floor.endsWith('_leaves')
          && gap(at(tx, headroomY + 1, tz)) && gap(at(tx, headroomY + 2, tz))) {
        // Recheck the route on the next swim pulse instead of cutting a corner.
        const [firstX, firstZ] = next[0];
        const turn = next.findIndex(([a, b], i) => a !== x + (i + 1) * (firstX - x) || b !== z + (i + 1) * (firstZ - z));
        const [wx, wz] = next[Math.min(3, (turn < 0 ? next.length : turn) - 1)];
        const waypoint = [wx, wz];
        const landing = [tx, floorY + 1, tz];
        if (retreat) return { surface, waypoint };
        if (bank) {
          if (String(landing) === String(bank) && dryWaypoint(cells, landing, [], undefined, 'surface')) {
            return { surface, waypoint, bank };
          }
        } else if (toward) {
          const remaining = distance(toward, landing);
          const departureDistance = distance(toward, [x, y, z]);
          // rh786f: rank the scout's eligible banks toward its target instead of taking the first exit.
          if (acceptBank ? acceptBank(landing, fromShore ? departureDistance : undefined) : departureDistance - remaining >= 3) {
            directedBanks.push({ landing, waypoint, score: remaining + next.length * 0.4 });
          }
        } else if (acceptBank) {
          if (!acceptBank(landing)) continue;
          if (fromShore) crossings.push({ landing, waypoint, length: next.length });
          else if (dryWaypoint(cells, landing, [], undefined, 'surface')) return { surface, waypoint, bank: landing };
        } else {
          if (dryWaypoint(cells, landing, [], undefined, 'surface')) return { surface, waypoint };
          isolatedBank ??= waypoint;
        }
      }
      // rDLDSC: standing on a pit floor with wet feet, the ground can sit one block above us. A player jumps up onto it.
      if (wetFooting === surface && !path.length && !stepUp && hasDrySupport(at(tx, surface + 1, tz))
          && gap(at(tx, surface + 2, tz)) && gap(at(tx, surface + 3, tz))) stepUp = [tx, tz];
      // 7avQtN, G10nL3: without a level exit, climb the highest adjacent flow with surveyed air above it.
      if (!path.length && !fromShore && !acceptBank && !retreat && isWaterColumnBlock(support)) {
        let top = surface;
        while (top < ceiling && isWaterColumnBlock(at(tx, top + 1, tz))) top++;
        if (top > highest && top + 2 <= ceiling && gap(at(tx, top + 1, tz)) && gap(at(tx, top + 2, tz))) {
          highest = top;
          upstream = [tx, tz];
        }
      }
      if (isWaterColumnBlock(support) && gap(at(tx, surface + 1, tz))) {
        queue.push({ tile: [tx, tz], path: next });
        if (retreat && !path.length && distanceToMob > best) {
          best = distanceToMob;
          escape = [tx, tz];
        }
      }
    }
  }
  if (crossings.length) {
    // utLUeg, 1R6tIr, 45Kjiv: skip an exploration swim if the bank is a short walk or as quick on foot.
    const walkBudget = length => Math.max(MAX_WALK_SEGMENT, Math.floor(length * SWIM_TICKS_PER_BLOCK / WALK_TICKS_PER_BLOCK));
    const walks = new Map();
    dryWaypoint(cells, [x, y, z], [], undefined, 'surface', undefined, undefined, undefined, {
      searchSteps: walkBudget(crossings.at(-1).length),
      acceptEndpoint: (tile, path) => {
        walks.set(String(tile), path.length);
        return false;
      },
    });
    for (const { landing, waypoint, length } of crossings) {
      if (walks.get(String(landing)) <= walkBudget(length)) continue;
      // Wi7ss9, A9tnqS: before leaving shore, check for a walk inland into the open.
      if (dryWaypoint(cells, landing, [], undefined, 'surface', undefined, undefined, undefined, {
        avoidOverheadCover: true, minimumRange: 3, acceptEndpoint: tile => inland(at, tile),
      })) return { surface, waypoint, bank: landing };
    }
  }
  if (escape) return { surface, waypoint: escape };
  if (toward || bank) {
    directedBanks.sort((first, second) => first.score - second.score);
    // sRIwvg: before leaving shore for a distant target, prefer a bank with room to walk inland.
    // A tiny island still works for a target in reach, a swimmer or the only way across.
    const walkable = range => directedBanks.find(({ landing }) =>
      dryWaypoint(cells, landing, [], undefined, 'surface', undefined, undefined, undefined,
        { minimumRange: distance(toward, landing) > range ? range : 0 }));
    const exit = (fromShore && walkable(3)) || walkable(0);
    return exit ? { surface, waypoint: exit.waypoint, bank: exit.landing } : { surface, waypoint: null };
  }
  const waypoint = requireContinuation ? null : isolatedBank ?? stepUp ?? upstream ?? null;
  // MAYIwf: the rim is a last resort, after the caller's own cut-a-step options.
  return rim && !waypoint ? { surface, waypoint, rim } : { surface, waypoint };
}

// 4XczcT: when boxed in, cut one dirt lip only if it exposes a solid step with headroom.
// DFvId7: a player in a well-like pocket (stone walls one block above the waterline) digs the stone too.
export function waterlineStep(cells, [x, , z], surface, skipEdge) {
  return cells.find(({ x: a, y, z: b, b: block }) => {
    if (y !== surface + 1 || Math.abs(a - x) + Math.abs(b - z) !== 1
        || !/^minecraft:(dirt|grass_block|stone|cobblestone|andesite|diorite|granite|gravel|sand)$/.test(block) || skipEdge(x, z, a, b)) return false;
    const at = height => cells.find(t => t.x === a && t.y === height && t.z === b)?.b;
    return hasDrySupport(at(surface)) && gap(at(y + 1));
  });
}

// 7avQtN: stranded in a flooded tree, step onto a branch with room to walk on.
export function waterlineBranch(cells, [x, , z], surface, skipEdge) {
  let blocked;
  for (const leaf of cells) {
    const { x: a, y, z: b } = leaf;
    if (y !== surface || Math.abs(a - x) + Math.abs(b - z) !== 1 || !LEAVES.test(leaf.b)
        || skipEdge(x, z, a, b)) continue;
    const at = h => cells.find(t => t.x === a && t.y === h && t.z === b);
    const low = at(y + 1);
    if (!gap(at(y + 2)?.b) || (!gap(low?.b) && !LEAVES.test(low.b))) continue;
    const headroom = LEAVES.test(low?.b) ? low : undefined;
    const landing = [a, y + 1, b];
    if (isolatesLeaf(cells, [a, y, b], landing)
        || !dryWaypoint(headroom ? cells.filter(t => t !== headroom) : cells, landing, [])) continue;
    if (!headroom) return { waypoint: [a, b], surface };
    blocked ??= headroom;
  }
  if (blocked) return { clear: blocked };
}

// bYGnM8: the scout paced seven dry tiles of a river terrace for 96 seconds, with shallow water on the way off.
// A player walled into a small patch of dry ground wades out. Water may step down the slope; keep the head above it.
export function wadeExit(cells, start, searched = []) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = (x, y, z) => blocks.get(`${x},${y},${z}`);
  const dry = ([x, y, z]) => hasDrySupport(at(x, y - 1, z)) && gap(at(x, y, z)) && gap(at(x, y + 1, z));
  const wet = ([x, y, z]) => isWaterColumnBlock(at(x, y, z)) && gap(at(x, y + 1, z))
    && (hasDrySupport(at(x, y - 1, z)) || isWaterColumnBlock(at(x, y - 1, z)));
  const lava = ([x, y, z]) => [[0, 0], ...CARDINAL].some(([dx, dz]) => [-1, 0, 1]
    .some(dy => at(x + dx, y + dy, z + dz) === 'minecraft:lava'));
  const search = (from, open, found) => {
    const queue = [{ tile: from, path: [] }];
    const seen = new Set([String(from)]);
    for (const { tile: [x, y, z], path } of queue) {
      for (const [dx, dz] of CARDINAL) {
        for (const ny of [y + 1, y, y - 1, y - 2, y - 3]) {
          const next = [x + dx, ny, z + dz];
          if (seen.has(String(next)) || !open(next) || lava(next)) continue;
          if (ny > y && !gap(at(x, y + 2, z))) continue;
          // The body has to fit through the whole drop.
          let clear = true;
          for (let above = ny + 2; above <= y + 1; above++) clear &&= gap(at(next[0], above, next[2]));
          if (!clear) continue;
          seen.add(String(next));
          const route = [...path, next];
          if (found(next)) return route;
          queue.push({ tile: next, path: route });
        }
      }
    }
  };
  const roomy = (from, explore = false) => search(from, dry, tile =>
    Math.hypot(tile[0] - from[0], tile[2] - from[2]) >= 8 && (!explore || inland(at, tile)));
  // HYJuiB: a long bank can still lead back to the same ground. Take a short crossing to a fresh bank.
  const longBank = roomy(start);
  if (longBank && !searched.length) return;
  const patch = new Set([String(start)]);
  search(start, dry, tile => { patch.add(String(tile)); return false; });
  const route = search(start, tile => dry(tile) || wet(tile), tile => dry(tile) && !patch.has(String(tile))
    && (!longBank || searched.every(([x, , z]) => Math.hypot(x - tile[0], z - tile[2]) >= 3)) && roomy(tile, Boolean(longBank)));
  if (!longBank || route?.length <= MAX_WALK_SEGMENT) return route;
}

export function shoreDropEntries(cells, [x, y, z]) {
  const entries = [];
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  for (const [dx, dz] of CARDINAL) {
    const tx = x + dx;
    const tz = z + dz;
    const at = height => blocks.get(String([tx, height, tz]));
    if (!gap(at(y + 1)) || !gap(at(y)) || !gap(at(y - 1))) continue;
    // The water surface is at the top of its block. Allow a drop of up to three blocks.
    for (let surface = y - 2; surface >= y - 4; surface--) {
      if (gap(at(surface))) continue;
      // qVj8Ut: a one-block step down can land in ankle-deep water over a sound floor.
      const floor = at(surface - 1);
      if (isWaterColumnBlock(at(surface))
          && (isWaterColumnBlock(floor) || (surface === y - 2 && hasDrySupport(floor)))) {
        entries.push([tx, surface, tz]);
      }
      break;
    }
  }
  return entries;
}

// U8zUT9: a continuous trunk gives a stranded scout one solid step at a time down to the ground.
export function adjacentCanopyExit(cells, [x, y, z], rejected) {
  const at = (tx, ty, tz) => cells.find(c => c.x === tx && c.y === ty && c.z === tz)?.b;
  const branch = id => /_(?:log|leaves)$/.test(id ?? '');
  if (!branch(at(x, y - 1, z))) return;
  for (const [dx, dz] of CARDINAL) {
    const tx = x + dx;
    const tz = z + dz;
    const clear = [y + 1, y].filter(h => !gap(at(tx, h, tz)));
    const landing = [tx, y, tz];
    let base = y - 1;
    if (/_log$/.test(at(tx, base, tz) ?? '')) {
      while (/_log$/.test(at(tx, base, tz) ?? '')) base--;
      if (!clear.every(h => branch(at(tx, h, tz)))) continue;
    } else {
      // OXWvEg: look through the leaves for a short drop with a dry path onward.
      if (!clear.length || !clear.every(h => LEAVES.test(at(tx, h, tz)))) continue;
      while (base >= y - 3 && gap(at(tx, base, tz))) base--;
      if (base === y - 1) continue;
      landing[1] = base + 1;
    }
    const floor = at(tx, base, tz);
    if (rejected.has(String(landing)) || !hasDrySupport(floor) || branch(floor)) continue;
    if (cells.some(c => c.y > base && c.y <= y + 2 && Math.abs(c.x - tx) + Math.abs(c.z - tz) <= 1
        && isQuarryHazard(c.b))) continue;
    if (landing[1] < y && !dryWaypoint(cells, landing, [], undefined, 'surface', rejected, undefined, undefined,
      { maxDrop: 3, minimumRange: 3, searchSteps: 6, explorationSector: 0 })) continue;
    return { landing, clear: clear.map(h => [tx, h, tz]) };
  }
}

// NjIPTc: a mangrove's exposed roots are part of the tree. Muddy roots are ground.
export const canopyBlock = id => id === 'minecraft:mangrove_roots' || GIANT_MUSHROOM.test(id) || /_(?:leaves|log)$/.test(id ?? '');

// krrCjK: an entire clump can decay together. Natural leaves need wood within six face-to-face steps.
const WOOD = /_(?:log|wood)$/;
function attachedLeaf(block, x, y, z) {
  const seen = new Set([String([x, y, z])]);
  const queue = [[x, y, z, 0]];
  for (const [a, h, b, distance] of queue) {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const next = [a + dx, h + dy, b + dz];
      const id = block(...next);
      if (WOOD.test(id)) return true;
      if (distance < 5 && LEAVES.test(id) && !seen.has(String(next))) {
        seen.add(String(next));
        queue.push([...next, distance + 1]);
      }
    }
  }
  return false;
}

// gDp1bm, kzZJ0B: a leaf can decay under us if a cut removes its last connection to the tree.
export function isolatesLeaf(cells, [x, y, z], [cx, cy, cz]) {
  if (!cells.some(cell => cell.x === x && cell.y === y && cell.z === z && LEAVES.test(cell.b))) return false;
  const links = cells.filter(cell => Math.abs(cell.x - x) + Math.abs(cell.y - y) + Math.abs(cell.z - z) === 1
    && /_(?:leaves|log|wood)$/.test(cell.b));
  if (links.length === 1 && links[0].x === cx && links[0].y === cy && links[0].z === cz) return true;
  // qfYjRm: a whole branch can hinge on a log several leaves away.
  const blocks = new Map(cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  const block = (...pos) => blocks.get(String(pos));
  if (!attachedLeaf(block, x, y, z)) return false;
  blocks.delete(String([cx, cy, cz]));
  return !attachedLeaf(block, x, y, z);
}

export function canopyLanding(cells, [x, y, z], health,
  { starterRecovery = false, openStep = false, shallowWater = false } = {}) {
  const blocks = cells.filter(cell => cell.x === x && cell.z === z);
  const support = blocks.find(cell => cell.y === y - 1);
  // T8jpuU: a mangrove crown 11 blocks over a swamp had a vine hanging under the leaf. A player cuts the leaf,
  // slides down the vine (no fall damage on a climbable) and judges the drop from the vine's end.
  if (canopyBlock(support?.b) && blocks.some(cell => cell.y === y - 2 && cell.b === 'minecraft:vine')) {
    let bottom = y - 2;
    while (blocks.some(cell => cell.y === bottom - 1 && cell.b === 'minecraft:vine')) bottom--;
    // The scout hangs at the vine's last block, so stand it on a stand-in support one block below.
    const landing = canopyLanding([...cells, { x, y: bottom - 1, z, b: 'minecraft:mangrove_roots' }],
      [x, bottom, z], health, { shallowWater: true });
    if (landing) return landing;
  }
  const bamboo = support?.b === 'minecraft:bamboo';
  if (!bamboo && !canopyBlock(support?.b)
      && !(openStep && !support && blocks.some(cell => cell.y === y - 2 && canopyBlock(cell.b)))) return null;
  // 76OYeb: look through collision-free ground cover to the floor beneath it.
  const firstBelow = blocks.filter(cell => cell.y < y - 1 && !gap(cell.b))
    .sort((first, second) => second.y - first.y)[0];
  // Snow layers can cover a solid landing. Measure the drop to that floor
  // because the block scan does not include the number of snow layers.
  const floor = firstBelow?.b === 'minecraft:snow'
    ? blocks.find(cell => cell.y === firstBelow.y - 1) : firstBelow;
  // A stranded scout can cut the top of a bamboo stalk and land on the next intact segment.
  const nextSegment = bamboo && floor?.b === support.b && floor.y === y - 2;
  // r3t6bG: a short fall into a shallow pond is as safe as a fall onto grass, and the bank is a swim away.
  const pond = shallowWater && floor?.b === 'minecraft:water'
    && blocks.some(cell => cell.y < floor.y && cell.y >= floor.y - 2 && hasDrySupport(cell.b));
  if (!floor || (!hasDrySupport(floor.b) && !nextSegment && !pond)) return null;
  if (support && LEAVES.test(floor.b) && isolatesLeaf(cells, [x, floor.y, z], [x, y - 1, z])) return null;
  const landingY = floor.y + 1;
  // r67aTY: keep our footing instead of cutting into a shaft with no headroom to step out.
  if (CARDINAL.every(([dx, dz]) => cells.some(cell => cell.y === landingY + 1
      && cell.x === x + dx && cell.z === z + dz && !gap(cell.b)))) return null;
  // KCaryl: keep the support if cutting it could let adjacent fluid into the drop.
  if (cells.some(cell => cell.y >= landingY && cell.y < y
      && Math.abs(cell.x - x) + Math.abs(cell.z - z) === 1
      && (isWaterColumnBlock(cell.b) || cell.b === 'minecraft:lava'))) return null;
  const drop = y - landingY;
  // Leave an isolated spawn canopy only after checking the drop to real ground.
  const strandedAtFullHealth = starterRecovery && health >= 20 && !canopyBlock(floor.b);
  const limit = strandedAtFullHealth ? 6 : health >= 18 ? 4 : 3;
  return drop <= limit ? [x, landingY, z] : null;
}

export function hasPlacedBed(cells, [x, y, z], item) {
  return cells.some(cell => cell.x === x && cell.y === y && cell.z === z && cell.b === item)
    && cells.some(cell => cell.y === y && cell.b === item && Math.abs(cell.x - x) + Math.abs(cell.z - z) === 1);
}

function buildingSpots(cells, player, bed, fitsAir, allowAdjacent) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const fits = (x, y, z) => fitsAir(blocks.get(`${x},${y},${z}`))
    && hasDrySupport(blocks.get(`${x},${y - 1},${z}`));
  const fitsBed = (x, y, z) => fits(x, y, z) && fitsAir(blocks.get(`${x},${y + 1},${z}`));
  const spots = [];
  const playerX = Math.floor(player.x);
  const playerY = Math.floor(player.y);
  const playerZ = Math.floor(player.z);
  for (const y of [playerY, playerY + 1, playerY - 1]) {
    for (let x = playerX - 3; x <= playerX + 3; x++) {
      for (let z = playerZ - 3; z <= playerZ + 3; z++) {
        const dx = x + 0.5 - player.x;
        const dz = z + 0.5 - player.z;
        const reach = Math.hypot(dx, dz);
        // A full block must clear the player's 0.6-block-wide collision box on one axis.
        const clearOfPlayer = Math.abs(dx) >= 0.8 || Math.abs(dz) >= 0.8;
        if ((reach < 1.1 && (!allowAdjacent || !clearOfPlayer)) || reach > 3.6 || !fits(x, y, z)) continue;
        // The native placement tool looks at the supporting block's top face.
        // Vanilla extends the head of the bed away from the player.
        const head = Math.abs(dx) > Math.abs(dz)
          ? [x + Math.sign(dx), y, z] : [x, y, z + Math.sign(dz)];
        let adjacent = [];
        if (bed) {
          if (!fitsBed(x, y, z) || !fitsBed(...head)) continue;
          // Native placement can use a different body facing from the click.
          // Open, supported ground tolerates more than one orientation.
          adjacent = CARDINAL.map(([ox, oz]) => [x + ox, y, z + oz]).filter(pos => fitsBed(...pos));
        }
        spots.push({ pos: [x, y, z], head, adjacent, score: reach + Math.abs(y - playerY) });
      }
    }
  }
  return spots.sort((a, b) => b.adjacent.length - a.adjacent.length || a.score - b.score);
}

export function nearbyBuildingSpots(cells, player, bed, allowAdjacent = false) {
  return buildingSpots(cells, player, bed, air, allowAdjacent).map(({ pos }) => pos);
}

// PdQqNC: when ordinary table spots fail, cut a notch in a neighboring trunk above solid support.
// 4v2j8Z: a player standing in a one-wide dug shaft cuts the same notch in the stone or terracotta wall.
export function workbenchNotches(cells, player) {
  return buildingSpots(cells, player, false, id => /_log$/.test(id) || quarryBlock(id), true)
    .filter(({ pos: [x, y, z] }) => y >= Math.floor(player.y)
      && Math.abs(x - Math.floor(player.x)) + Math.abs(z - Math.floor(player.z)) === 1)
    .map(({ pos }) => ({ pos, clear: [pos], maxTicks: 100 }));
}

// 8e8izj: a player left on the last log of a stump in a lake sets the table into the water against that
// log's side, since water yields to placed blocks. Only cells beside a dry-support block qualify.
export function waterSideSpots(cells, player) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const px = Math.floor(player.x);
  const py = Math.floor(player.y);
  const pz = Math.floor(player.z);
  const spots = [];
  for (let x = px - 2; x <= px + 2; x++) {
    for (let z = pz - 2; z <= pz + 2; z++) {
      const y = py - 1;
      if (blocks.get(`${x},${y},${z}`) !== 'minecraft:water' || !air(blocks.get(`${x},${y + 1},${z}`))) continue;
      if (!CARDINAL.some(([dx, dz]) => hasDrySupport(blocks.get(`${x + dx},${y},${z + dz}`)))) continue;
      const reach = Math.hypot(x + 0.5 - player.x, z + 0.5 - player.z);
      if (reach <= 3.6) spots.push({ pos: [x, y, z], reach });
    }
  }
  return spots.sort((a, b) => a.reach - b.reach).map(({ pos }) => ({ pos, clear: [] }));
}

export function buildingSpotsWithGroundCover(cells, player, bed, allowAdjacent = false) {
  const coverType = bed ? HEADROOM : TABLE_COVER;
  const soft = id => !air(id) && (id === 'minecraft:snow' || coverType.test(id));
  // Zr3rFi: on a hillside a player digs a notch into the dirt or stone for the bed instead of giving up.
  const diggable = id => bed && !air(id) && !soft(id) && quarryBlock(id);
  const clearable = id => soft(id) || diggable(id);
  const cover = new Set(cells.filter(({ b }) => clearable(b)).map(({ x, y, z }) => `${x},${y},${z}`));
  const dug = new Set(cells.filter(({ b }) => diggable(b)).map(({ x, y, z }) => `${x},${y},${z}`));
  return buildingSpots(cells, player, bed, id => air(id) || clearable(id), allowAdjacent).flatMap(({ pos, head, adjacent }) => {
    const space = bed ? [pos, head, ...adjacent].flatMap(([x, y, z]) => [[x, y, z], [x, y + 1, z]]) : [pos];
    const covered = new Map(space.filter(point => cover.has(point.join(','))).map(point => [point.join(','), point]));
    // Only the bed's own two cells are dug; spare orientations stay untouched.
    const own = new Set([pos, head].flatMap(([x, y, z]) => [[x, y, z], [x, y + 1, z]]).map(point => point.join(',')));
    for (const key of [...covered.keys()]) if (dug.has(key) && !own.has(key)) covered.delete(key);
    return covered.size ? [{ pos, clear: [...covered.values()] }] : [];
  }).sort((a, b) => a.clear.length - b.clear.length);
}

export function exitObstruction(cells, [x, y, z], destination, { toward, rejectedSteps } = {}) {
  const block = new Map(cells.map(cell => [`${cell.x},${cell.y},${cell.z}`, cell.b]));
  const removable = id => LEAVES.test(id) || id === 'minecraft:bamboo' || destination && id === 'minecraft:crafting_table';
  for (const [dx, dz] of CARDINAL) {
    const tx = x + dx;
    const tz = z + dz;
    if (toward && distance(toward, [tx, y, tz]) >= distance(toward, [x, y, z])) continue;
    if (rejectedSteps?.has(dryStepKey([x, y, z], [tx, y, tz]))) continue;
    for (const ty of [y, y + 1, y - 1]) {
      if (!hasDrySupport(block.get(`${tx},${ty - 1},${tz}`))) continue;
      const slots = Array.from({ length: Math.max(y, ty) + 2 - ty }, (_, i) => [tx, ty + i, tz]);
      // 40vmkl: a step up needs clear headroom over takeoff as well as the landing.
      if (ty > y) slots.unshift([x, ty + 1, z]);
      const ids = slots.map(pos => block.get(pos.join(',')));
      if (!ids.every(id => gap(id) || removable(id))) continue;
      const obstruction = ids.findIndex(removable);
      if (obstruction < 0) continue;
      // V41YWM: if the level opening severs this branch, try stepping over it.
      if (slots[obstruction][1] >= y && LEAVES.test(ids[obstruction])
          && isolatesLeaf(cells, [x, y - 1, z], slots[obstruction])) continue;
      if (ids[obstruction] === 'minecraft:crafting_table'
          && distance(destination, [tx, ty, tz]) >= distance(destination, [x, y, z])) continue;
      return slots[obstruction];
    }
  }
  return null;
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[2] - b[2]);
}

// MVDePC, SDGcuZ, 2OPDPl: a wall that seals a shaft also protects the passage out.
function isShelterBlock(id) {
  return SHELTER_BLOCK.test(id) || TERRACOTTA_OR_SANDSTONE.test(id);
}

export function nearestCover(cells, start, { maxDrop = 2 } = {}) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = (x, y, z) => blocks.get(`${x},${y},${z}`);
  const solid = (x, y, z) => isShelterBlock(at(x, y, z) ?? '');
  const candidates = [];
  for (const { x, y, z, b } of cells) {
    const feetY = y + 1;
    if (!isShelterBlock(b) || feetY < start[1] - maxDrop || feetY > start[1] + 2
        || !gap(at(x, feetY, z)) || !gap(at(x, feetY + 1, z))) continue;
    const lowRoof = solid(x, feetY + 2, z);
    // A quarry staircase needs extra headroom for jumps, but can still provide cover.
    if (!lowRoof && (!gap(at(x, feetY + 2, z)) || !solid(x, feetY + 3, z))) continue;
    const walls = CARDINAL.filter(([dx, dz]) => solid(x + dx, feetY, z + dz) && solid(x + dx, feetY + 1, z + dz)
      && (lowRoof || solid(x + dx, feetY + 2, z + dz)));
    if (walls.length < 2 || walls.length === 4) continue;
    const pos = [x, feetY, z];
    candidates.push({ pos, travel: distance(start, pos) + Math.abs(feetY - start[1]) });
  }
  return candidates.sort((a, b) => a.travel - b.travel)[0]?.pos ?? null;
}

// MCBDRk: dry mud holds the roof and can be dug by hand. Roots can be waterlogged.
function dugoutBlock(id) {
  return id === 'minecraft:mud' || quarryBlock(id);
}

// j6UpN2, syBHZc: sand or gravel in a wall stays put when the block under it stays solid.
function supportedWall(block, x, y, z) {
  return /^minecraft:(?:sand|red_sand|gravel)$/.test(block([x, y, z])) && isShelterBlock(block([x, y - 1, z]));
}

export function planEmergencyDugout(cells, [x, y, z], acceptExit, { allowSand = false, sealed = false } = {}) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const block = pos => blocks.get(String(pos));
  // ahncgQ: follow sand down to a solid base. Unknown ground, gaps and liquids stop the column.
  const sand = id => allowSand && SAND.test(id);
  const supported = ([bx, by, bz]) => {
    while (sand(block([bx, by, bz]))) by--;
    return isShelterBlock(block([bx, by, bz]));
  };
  const canClear = id => dugoutBlock(id) || id === 'minecraft:snow_block' || id === 'minecraft:snow' || sand(id);
  const wallStaysSolid = (wx, wy, wz) => supported([wx, wy, wz]) || supportedWall(block, wx, wy, wz);
  const dig = [1, 2, 3].map(depth => [x, y - depth, z]);
  const shaft = sealed
    ? (isShelterBlock(block(dig[0])) || block(dig[0])?.endsWith('_planks')) && dig.slice(1).every(pos => gap(block(pos)))
    : dig.every(pos => canClear(block(pos)));
  if (!shaft
      || !supported([x, y - 4, z])
      || !CARDINAL.every(([dx, dz]) => dig.every(([, height]) => wallStaysSolid(x + dx, height, z + dz)))) return null;

  const opened = new Set(dig.map(String));
  const exposedNeighbors = [[0, 0, 0], [0, 1, 0], ...CARDINAL.map(([dx, dz]) => [dx, 0, dz])];
  const exposesHazard = ([bx, by, bz], cleared = []) => exposedNeighbors.some(([ox, oy, oz]) => {
    const pos = [bx + ox, by + oy, bz + oz];
    const id = block(pos);
    if (!sand(id)) return isQuarryHazard(id);
    return oy ? !cleared.some(cut => String(cut) === String(pos)) : !supported(pos);
  });
  // iB3Rv7: clear our ceiling first. Only dig top down in a column with falling sand.
  const orderCuts = (clear, [lx, , lz]) => {
    const forward = ([bx, , bz]) => bx === lx && bz === lz;
    if (clear.some(pos => forward(pos) && sand(block(pos)))) {
      clear.sort((a, b) => Number(forward(a)) - Number(forward(b)) || b[1] - a[1]);
    }
  };
  let coveredExit;
  for (const [dx, dz] of CARDINAL) {
    const exit = [];
    let previous = [x, y - 3, z];
    for (let step = 1; step <= 3; step++) {
      const landing = [x + dx * step, y - 3 + step, z + dz * step];
      const [lx, ly, lz] = landing;
      // The ceiling above the player can hide the upper block of the next stair.
      const footprint = [[lx, ly - 1, lz], [previous[0], ly + 1, previous[2]], landing, [lx, ly + 1, lz]];
      // k7v0Rh: leave room to jump from the last stair onto the surrounding ground.
      if (step === 3) footprint.push([lx, ly + 2, lz]);
      if (!supported(footprint[0])
          || footprint.slice(1).some(pos => !opened.has(String(pos)) && !gap(block(pos)) && !canClear(block(pos)))) break;
      const clear = footprint.slice(1).filter(pos => !opened.has(String(pos)) && !gap(block(pos)));
      orderCuts(clear, landing);
      if (clear.some((pos, index) => exposesHazard(pos, clear.slice(0, index)))) break;
      exit.push({ landing, clear });
      previous = landing;
    }
    if (exit.length !== 3) continue;
    // dgdmdl: when every way off the stair is walled in, cut one more step onto the surface.
    const [tx, , tz] = previous;
    const rim = CARDINAL.filter(([sx, sz]) => sx !== -dx || sz !== -dz)
      .map(([sx, sz]) => [tx + sx, y + 1, tz + sz]);
    if (rim.every(([rx, ry, rz]) => isShelterBlock(block([rx, ry - 1, rz])) && isShelterBlock(block([rx, ry, rz])))) {
      // iYADkA: open the whole doorway, including the head block, before walking back down.
      const step = rim.flatMap(landing => {
        const [rx, ry, rz] = landing;
        if (!gap(block([rx, ry + 2, rz]))) return [];
        const clear = [landing, [rx, ry + 1, rz]].filter(pos => !gap(block(pos)));
        orderCuts(clear, landing);
        if (clear.some((pos, index) => !canClear(block(pos)) || exposesHazard(pos, clear.slice(0, index)))) return [];
        return [{ landing, clear }];
      }).sort((a, b) => a.clear.length - b.clear.length)[0];
      if (step) exit.push(step);
    }
    if (acceptExit && !acceptExit(exit)) continue;
    const plan = { dig, floor: [x, y - 3, z], cap: dig[0], exit };
    const [exitX, exitY, exitZ] = exit.at(-1).landing;
    // A stair at the starting height can still end underneath a hillside.
    if ([2, 3, 4].every(height => gap(block([exitX, exitY + height, exitZ])))) return plan;
    coveredExit ??= plan;
  }
  return coveredExit ?? null;
}

// Wi7ss9: a one-block recess is safe if every face except the one we see stays solid.
export function dugoutStone(cells, { floor: [x, y, z], exit }) {
  const blocks = new Map(cells.map(c => [String([c.x, c.y, c.z]), c.b]));
  const targets = [];
  for (const [dx, dz] of CARDINAL) {
    const tx = x + dx, tz = z + dz;
    if (exit.some(({ landing }) => landing[0] === tx && landing[2] === tz)) continue;
    for (const h of [y, y + 1]) {
      const pos = [tx, h, tz];
      if (blocks.get(String(pos)) !== 'minecraft:stone') continue;
      const shell = [[tx, h - 1, tz], [tx, h + 1, tz], [tx + dx, h, tz + dz],
        [tx + dz, h, tz - dx], [tx - dz, h, tz + dx]];
      if (shell.every(tile => isShelterBlock(blocks.get(String(tile))))) {
        targets.push(pos);
        break;
      }
    }
  }
  return targets;
}

// lcm5E0: the player sat out a ten-minute night in a dirt dugout with stone one block under the floor
// (y72 floor, stone at y70). A player digs one stair down to the stone and keeps the lid shut. The new
// column must be sealed on every face, and the old floor becomes the first step back out.
export function planShelterStep(cells, plan) {
  const blocks = new Map(cells.map(c => [String([c.x, c.y, c.z]), c.b]));
  const block = (x, y, z) => blocks.get(String([x, y, z]));
  const solid = (x, y, z) => isShelterBlock(block(x, y, z))
    || supportedWall(pos => blocks.get(String(pos)), x, y, z);
  const [x, y, z] = plan.floor;
  for (const [dx, dz] of CARDINAL) {
    const tx = x + dx, tz = z + dz;
    if (plan.exit.some(({ landing }) => landing[0] === tx && landing[2] === tz)) continue;
    const column = [y + 1, y, y - 1];
    const sealed = solid(x, y - 1, z) && solid(tx, y - 2, tz) && solid(tx, y + 2, tz)
      && column.every(h => (block(tx, h, tz) === undefined || dugoutBlock(block(tx, h, tz)))
        && solid(tx + dx, h, tz + dz) && solid(tx + dz, h, tz - dx) && solid(tx - dz, h, tz + dx));
    if (!sealed || block(tx, y - 1, tz) === undefined) continue;
    return { ...plan, floor: [tx, y - 1, tz], exit: [{ landing: plan.floor, clear: [] }, ...plan.exit],
      clear: column.filter(h => block(tx, h, tz) !== undefined).map(h => [tx, h, tz]) };
  }
  return null;
}

// z3Du5E: a guarded lid stays shut. Only tunnel through solid ground to another verified stair.
export function planCoveredExit(cells, [x, startY, z], hazards, passagesDug = 0) {
  // B1p6LD: if a mob follows us to the new shaft, try one more surveyed passage.
  if (passagesDug >= 2) return null;
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const block = pos => blocks.get(String(pos));
  const solid = (x, y, z) => isShelterBlock(block([x, y, z]));
  const wall = (x, y, z) => solid(x, y, z) || supportedWall(block, x, y, z);
  // joB9Ti: keep guards above the tunnel, but ignore a cave beyond threat range under two solid layers.
  const clear = ([x, y, z]) => hazards.every(([tx, ty, tz]) => Math.hypot(x + 0.5 - tx, z + 0.5 - tz) > 7
    || (y - ty > 16 && solid(x, y - 1, z) && solid(x, y - 2, z)));
  // MgbwrA: if the hillside falls away, take one step down to stay under a solid roof.
  for (const y of [startY, startY - 1]) {
    // 5tnyGn: look for the shortest covered passage, including a turn around the guarded opening.
    const queue = [{ tile: [x, startY, z], passage: [] }];
    const seen = new Set([`${x},${z}`]);
    for (const { tile: [px, py, pz], passage } of queue) {
      // Keep the entire stair and its outside wall inside this 25-block survey.
      if (passage.length >= 8) break;
      for (const [dx, dz] of CARDINAL) {
        const tx = px + dx, tz = pz + dz;
        const key = `${tx},${tz}`;
        const head = py + 1;
        const cut = head === y + 1 ? [y, y + 1] : [y, y + 1, head];
        if (seen.has(key) || !solid(tx, y - 1, tz) || !solid(tx, head + 1, tz)
            || !cut.every(h => dugoutBlock(blocks.get(String([tx, h, tz])))
              && wall(tx + dz, h, tz - dx) && wall(tx - dz, h, tz + dx)
              && wall(tx + dx, h, tz + dz))) continue;
        const tile = [tx, y, tz];
        const path = [...passage, tile];
        seen.add(key);
        queue.push({ tile, passage: path });
        // At a drop the first cut has three blocks of headroom. Its top cannot be our lid.
        if (y < startY && (!passage.length || !gap(blocks.get(String([tx, y + 3, tz]))))) continue;
        if (!clear(tile)) continue;
        const plan = planEmergencyDugout(cells, [tx, y + 3, tz], exit =>
          exit.every(({ landing }) => clear(landing) && !passage.some(([ax, , az]) =>
            ax === landing[0] && az === landing[2])));
        if (plan) return { ...plan, passage: path, passagesDug: passagesDug + 1 };
      }
    }
  }
  return null;
}

export function quarryBlock(id, masonry = false) {
  return QUARRY_BLOCK.test(id ?? '') || TERRACOTTA_OR_SANDSTONE.test(id) || (masonry && STRONGHOLD_MASONRY.test(id ?? ''));
}

export function quarryStep(cells, [x, y, z], bed, walked,
  { toward, rejected, protectedGround, masonry = false, level = false, waterBypass = false, preferIron = false,
    wantedBlocks, bedRing = 2 } = {}) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = pos => blocks.get(String(pos));
  // JQGrfb: sand beside a cut stays put when its own column rests on solid ground.
  const sand = id => id === 'minecraft:sand' || id === 'minecraft:red_sand';
  const floorY = cells.reduce((low, cell) => Math.min(low, cell.y), Infinity);
  const supportedSand = ([sx, sy, sz]) => {
    if (masonry || level || !wantedBlocks || !sand(at([sx, sy, sz]))) return false;
    while (sand(at([sx, sy, sz]))) sy--;
    // nIhBpL: a desert's sand ran below the bottom of the survey, so the walk down ended on "nothing" and no stair
    // was ever dug (70 hops, zero breaks, no cobblestone). Natural sand that is still standing is resting on
    // something; a column that leaves the surveyed volume is as firm as one that ends on rock.
    return quarryBlock(at([sx, sy, sz])) || sy < floorY;
  };
  const candidates = [];
  const drops = level ? [0] : masonry ? [1, 2, 3] : [1];
  for (const [dx, dz] of CARDINAL) {
    const tx = x + dx;
    const tz = z + dz;
    if ((bed && Math.max(Math.abs(tx - bed[0]), Math.abs(tz - bed[2])) <= bedRing)
        || walked.some(([px, , pz]) => px === tx && pz === tz)) continue;
    for (const drop of drops) {
      const landing = [tx, y - drop, tz];
      // DCJr9v: in a desert the sand is many blocks deep and nothing at hand counts as a floor, so the bot
      // paced 70 hops and never dug. A sand floor whose column rests on rock is as firm as dirt; step down onto it.
      if (rejected?.has(String(landing))
          || !(quarryBlock(at([tx, y - drop - 1, tz]), masonry) || supportedSand([tx, y - drop - 1, tz]))) continue;
      // The native walk can carry the player past its landing while airborne.
      const ahead = at([tx + dx, landing[1] - 1, tz + dz]);
      if (!masonry && drop && !hasDrySupport(ahead)
          && [ahead, at([tx + dx, landing[1] - 2, tz + dz])].some(isQuarryHazard)) continue;
      // A head-height plant may already leave enough room to move.
      const height = Array.from({ length: drop + 2 }, (_, index) => y + 1 - index);
      const clear = height.map(by => [tx, by, tz]).filter(pos =>
        at(pos) && (!gap(at(pos)) || !masonry && pos[1] !== y + 1));
      if (clear.some(pos => protectedGround?.has(String(pos)))) continue;
      // Y33Oac: dig through dirt paths like dirt, but keep the full-block footing check below the cut.
      // jVCGcu: a snow layer breaks by hand like grass. Snowy plateau cuts were all rejected for it, so no stair was dug.
      if (!clear.every(pos => gap(at(pos)) || at(pos) === 'minecraft:dirt_path' || at(pos) === 'minecraft:snow'
          || quarryBlock(at(pos), masonry)
          || supportedSand(pos))) continue;
      const exposed = [[tx, y + 2, tz], ...CARDINAL.flatMap(([sx, sz]) =>
        height.map(by => [tx + sx, by, tz + sz]))];
      if (exposed.some(pos => isQuarryHazard(at(pos)) && (pos[1] === y + 2 || !supportedSand(pos)))) continue;
      if (explorationState && !masonry && !level && failedZonePenalty(landing, 14, 1) > 0) continue;
      candidates.push({ landing, clear });
      break;
    }
  }
  const here = [x, y, z];
  const vein = !toward && preferIron && candidates.length && cells
    .filter(cell => /^minecraft:(?:deepslate_)?iron_ore$/.test(cell.b) && Math.abs(cell.y - y) <= 3)
    .map(cell => [cell.x, cell.y, cell.z])
    .filter(pos => !protectedGround?.has(String(pos)))
    .sort((a, b) => distance(a, here) - distance(b, here))
    .find(ore => candidates.some(step => distance(step.landing, ore) < distance(here, ore)));
  const destination = toward ?? (vein || undefined);
  const headingAngle = explorationState ? explorationState.baseAngle + explorationState.attempt * GOLDEN_ANGLE : 0;
  // MuNF5T: When quarrying for supplies, prefer safe cuts that yield the material we need.
  const usefulCuts = ({ clear }) => wantedBlocks ? clear.filter(pos => wantedBlocks.has(at(pos))).length : 0;
  const direct = candidates.sort((a, b) => (destination ? distance(a.landing, destination) - distance(b.landing, destination) : 0)
    || usefulCuts(b) - usefulCuts(a)
    || b.clear.length - a.clear.length
    || (explorationState
      ? ((b.landing[0] - x) * Math.cos(headingAngle) + (b.landing[2] - z) * Math.sin(headingAngle))
        - ((a.landing[0] - x) * Math.cos(headingAngle) + (a.landing[2] - z) * Math.sin(headingAngle))
      : 0)
    || (bed ? distance(b.landing, bed) - distance(a.landing, bed) : 0))[0] ?? null;
  if (direct || !waterBypass || level || walked.some(([, height]) => height === y)) return direct;
  const water = cells.find(cell => isWaterColumnBlock(cell.b) && cell.y >= y - 1 && cell.y <= y + 1
    && Math.abs(cell.x - x) + Math.abs(cell.z - z) <= 3);
  if (!water) return null;

  // Turn at this level only if the observed ground already shows a dry next stair.
  const skipped = new Set(rejected);
  const inland = [2 * x - water.x, y, 2 * z - water.z];
  for (let turn = 0; turn < CARDINAL.length; turn++) {
    const side = quarryStep(cells, here, bed, walked, { toward: inland, rejected: skipped, protectedGround, level: true });
    if (!side) break;
    const opened = new Set(side.clear.map(String));
    const afterCut = cells.filter(cell => !opened.has(`${cell.x},${cell.y},${cell.z}`));
    if (quarryStep(afterCut, side.landing, bed, [...walked, here], { rejected, protectedGround })) return side;
    skipped.add(String(side.landing));
  }
  return null;
}

export function quarryLandingIsClear(cells, [x, y, z], masonry = false, { walking = false } = {}) {
  const at = (a, b, c) => cells.find(cell => cell.x === a && cell.y === b && cell.z === c)?.b;
  // SdO7vp: without a cut, a gravel or sand bank stays put if we can see its solid base.
  const stable = (a, b, c) => walking && supportedLooseBlock(at, a, b, c);
  // qcNzF0: walking leaves the two walls between a diagonal water pocket and the stair intact.
  const behindCorner = cell => walking && isWaterColumnBlock(cell.b) && cell.y <= y
    && cell.x !== x && cell.z !== z
    && quarryBlock(at(cell.x + Math.sign(x - cell.x), cell.y, cell.z))
    && quarryBlock(at(cell.x, cell.y, cell.z + Math.sign(z - cell.z)));
  // dNPPDw: a snow layer can cover a solid step. It cannot support the player.
  const feet = at(x, y, z);
  return (quarryBlock(at(x, y - 1, z), masonry) || stable(x, y - 1, z))
    && (gap(feet) || feet === 'minecraft:snow') && gap(at(x, y + 1, z))
    && !cells.some(cell => cell.y >= y - 1 && isQuarryHazard(cell.b)
      && !stable(cell.x, cell.y, cell.z) && !behindCorner(cell));
}

export function quarrySurfaceLandings(cells, minimumY, surveyedCeiling) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  return cells.filter(({ x, y, z, b }) => y + 1 >= minimumY && y + 4 <= surveyedCeiling
      && hasDrySupport(b) && !/_(?:leaves|log)$/.test(b)
      && [1, 2, 3, 4].every(height => gap(blocks.get(String([x, y + height, z])))))
    .map(({ x, y, z }) => [x, y + 1, z]);
}

// From a tile back, shave just enough off the lip to split a fall into
// two safe drops. Prove the walk out on the far side before touching dirt.
export function scoutingDescent(cells, [x, y, z], toward, rejected = new Set()) {
  const blocks = new Map(cells.map(c => [String([c.x, c.y, c.z]), c.b]));
  const at = (x, y, z) => blocks.get(String([x, y, z]));
  for (const [dx, dz] of CARDINAL) {
    const stand = [x - dx, y, z - dz];
    if (!hasDrySupport(at(stand[0], y - 1, stand[2])) || !gap(at(stand[0], y + 1, stand[2]))) continue;
    const floor = at(stand[0], y, stand[2]);
    if (!gap(floor) && floor !== 'minecraft:snow') continue;
    if (cells.some(c => Math.abs(c.x - x) + Math.abs(c.z - z) <= 1 && c.y >= y - 3
        && isQuarryHazard(c.b))) continue;
    for (const depth of [1, 2]) {
      const step = [x, y - depth, z];
      const landing = [x + dx, y - depth - 3, z + dz];
      if (rejected.has(String(step)) || !quarryBlock(at(x, step[1] - 1, z))
          || !hasDrySupport(at(landing[0], landing[1] - 1, landing[2]))
          || distance(landing, toward) >= distance([x, y, z], toward)) continue;
      const clear = [];
      if (at(x, y, z) === 'minecraft:snow') clear.push([x, y, z]);
      for (let h = y - 1; h >= step[1]; h--) clear.push([x, h, z]);
      if (!clear.every(pos => at(...pos) === 'minecraft:snow' || quarryBlock(at(...pos)))) continue;
      const dug = cells.filter(c => !clear.some(([a, b, d]) => c.x === a && c.y === b && c.z === d));
      let path;
      dryWaypoint(dug, stand, [], undefined, 'surface', new Set(), undefined, [landing],
        { maxDrop: 3, plannedRoute: route => { path = route; } });
      if (path?.length === 2 && String(path[0]) === String(step)
          && dryWaypoint(dug, landing, [], undefined, 'surface', new Set(), undefined, undefined,
            { minimumRange: 3, searchSteps: 6, explorationSector: 0 })) return { stand, step, landing, clear };
    }
  }
}

const LOOSE_GROUND = /^minecraft:(?:sand|red_sand|gravel)$/;

function solidBase(at, x, y, z) {
  while (LOOSE_GROUND.test(at(x, y, z))) y--;
  return hasDrySupport(at(x, y, z));
}

// Sand and gravel beside an ascent stay put if we leave their supporting column intact.
function supportedLooseBlock(at, x, y, z) {
  return LOOSE_GROUND.test(at(x, y, z)) && solidBase(at, x, y - 1, z);
}

export function uphillScoutingStep(cells, [x, y, z], toward, rejected = new Set(),
  { allowCeiling = false, allowHandRock = false, canopyStep = false, protectedGround, approachSurvey, levelApproach = false } = {}) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = (a, b, c) => blocks.get(`${a},${b},${c}`);
  // j8n7rA: solid terracotta can support a scouting stair and be cut for headroom like stone.
  const foothold = block => quarryBlock(block) || block === 'minecraft:snow_block';
  // zPG1IK: clear leaves in the headroom of a surveyed stair out of the hollow.
  const removable = block => LEAVES.test(block) || block === 'minecraft:dirt_path' || block === 'minecraft:snow'
    || foothold(block) && (!allowHandRock || !block.endsWith('_ore'));
  // ksZ1it: sand beside a cut stays put when we can see the base of the entire column.
  const exposed = (cx, cz, heights, removedTop = -Infinity) => [[0, 0], ...CARDINAL].some(([dx, dz]) => heights.some(height => {
    if (!dx && !dz && height <= removedTop) return false;
    const block = at(cx + dx, height, cz + dz);
    if (!isQuarryHazard(block)) return false;
    return (!dx && !dz) || !supportedLooseBlock(at, cx + dx, height, cz + dz);
  }));
  const overhead = at(x, y + 2, z);
  const ceiling = gap(overhead) ? [] : [[x, y + 2, z]];
  // lzFZZl: leaves over the takeoff block can stop a jump just like leaves over the landing.
  const canClearOverhead = LEAVES.test(overhead) || (allowCeiling && removable(overhead));
  if (ceiling.length && (!canClearOverhead || protectedGround?.has(String(ceiling[0]))
      || exposed(x, z, [y + 2, y + 3]))) return null;
  const candidates = [];
  for (const [dx, dz] of CARDINAL) {
    const tx = x + dx;
    const tz = z + dz;
    const landing = [tx, y + 1, tz];
    // 1ZTCSA: we only dig above the step. Any stable walking surface can support it.
    // gv68pq: leaves still need a verified canopy crossing.
    const support = at(tx, y, tz);
    if (rejected.has(String(landing)) || !hasDrySupport(support) || (!canopyStep && LEAVES.test(support))) continue;
    const clear = [y + 2, y + 1].filter(height => !gap(at(tx, height, tz)));
    // nyYWdZ, 6J8Ij5: skim only the top of a bank whose support we can see all the way down.
    const skim = clear.length === 1 && clear[0] === y + 1 && (foothold(support) || LOOSE_GROUND.test(support))
      && supportedLooseBlock(at, tx, y + 1, tz);
    if (!skim && isQuarryHazard(support)) continue;
    if ((!clear.length && !ceiling.length) || (!skim && !clear.every(height => removable(at(tx, height, tz))))) continue;
    if (clear.some(height => protectedGround?.has(String([tx, height, tz])))) continue;
    if (exposed(tx, tz, [y, y + 1, y + 2, y + 3], skim ? y + 1 : undefined)) continue;
    candidates.push({ landing, clear: [...ceiling, ...clear.map(height => [tx, height, tz])] });
  }
  // K78JEA: a low overhang can hide the first stair around a corner.
  if (!candidates.length && (levelApproach || approachSurvey && !approachSurvey.stats?.unloadedChunks)) {
    for (const [dx, dz] of CARDINAL) {
      const tx = x + dx;
      const tz = z + dz;
      const landing = [tx, y, tz];
      const snow = levelApproach && at(tx, y + 2, tz) === 'minecraft:snow';
      if (rejected.has(String(landing)) || !hasDrySupport(at(tx, y - 1, tz)) || !gap(at(tx, y, tz))
          || !/^minecraft:(?:dirt|grass_block)$/.test(at(tx, y + 1, tz))
          || (!snow && !gap(at(tx, y + 2, tz)))
          || exposed(tx, tz, [y, y + 1, y + 2])) continue;
      const clear = [[tx, y + 1, tz]];
      if (snow) clear.unshift([tx, y + 2, tz]);
      // esdiWH: a verified escape can start with a level cut under a dirt lip before climbing.
      if (levelApproach) {
        if (!clear.some(pos => protectedGround?.has(String(pos)))) candidates.push({ landing, clear });
        continue;
      }
      const opened = approachSurvey.cells.filter(b => b.x !== tx || b.y !== y + 1 || b.z !== tz);
      const stair = uphillScoutingStep(opened, landing, toward, rejected);
      if (!stair) continue;
      const cuts = new Set(stair.clear.map(String));
      const beyond = opened.filter(b => !cuts.has(String([b.x, b.y, b.z])));
      if (dryWaypoint(beyond, stair.landing, [], toward, 'elevation', new Set(), undefined, undefined, {
        survey: approachSurvey, minimumRange: 3,
        acceptEndpoint: tile => tile[1] > y + 1 && distance(tile, toward) < distance(landing, toward),
      })) return { landing, clear, stair: stair.landing };
    }
  }
  return candidates.sort((a, b) => distance(a.landing, toward) - distance(b.landing, toward)
    || a.clear.length - b.clear.length)[0] ?? null;
}

// 45LCyh: spawned on a one-block gravel pillar 19 blocks above the sea, the scout observed for 63s without one move:
// every side was a drop past the three-block limit. A player digs down the pillar they stand on, one block at a time.
// Returns the soft block under the feet when no neighbour offers a step within three blocks down or one up.
export function pillarSummitDig(cells, [x, y, z]) {
  const at = (cx, cy, cz) => cells.find(cell => cell.x === cx && cell.y === cy && cell.z === cz)?.b;
  const soft = /^minecraft:(?:grass_block|dirt|coarse_dirt|sand|red_sand|gravel|clay|snow_block|stone|cobblestone)$/;
  if (!soft.test(at(x, y - 1, z) ?? '')) return null;
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    if (!dx && !dz) continue;
    for (let cy = y - 3; cy <= y + 1; cy++) {
      const block = at(x + dx, cy, z + dz);
      if (block && !/water$/.test(block)) return null;
    }
  }
  if (cells.some(cell => cell.x === x && cell.z === z && cell.y < y && /lava$/.test(cell.b))) return null;
  return [x, y - 1, z];
}

// tosm09: save the long bare-handed stone cuts if the dirt in hand reaches a way out.
export function scoutingPillarExit(survey, [x, y, z], dirt, loose = 0) {
  if (!survey?.cells || survey.stats?.unloadedChunks || !survey.origin || !survey.size) return;
  const { cells } = survey;
  const ceiling = survey.origin[1] + survey.size[1] - 1;
  const at = (a, b, c) => cells.find(cell => cell.x === a && cell.y === b && cell.z === c)?.b;
  // mEXjGQ: only count loose blocks when their support is visible all the way to solid ground.
  const blocks = dirt + (loose && solidBase(at, x, y - 1, z) ? loose : 0);
  const heights = cells.filter(c => Math.abs(c.x - x) + Math.abs(c.z - z) === 1
    && c.y > y && c.y <= y + blocks && c.y + 2 <= ceiling && hasDrySupport(c.b))
    .map(c => c.y);
  let softExit;
  for (const top of [...new Set(heights)].sort((a, b) => a - b)) {
    const column = cells.filter(c => c.x === x && c.z === z && c.y >= y && c.y <= top + 2 && !air(c.b));
    const [clear] = column;
    if (clear && (column.length > 1 || clear.y < y + 2 || clear.y > y + 3
        || !/^minecraft:(?:dirt|grass_block)$/.test(clear.b))) continue;
    if (cells.some(c => Math.abs(c.x - x) + Math.abs(c.z - z) <= 1 && c.y >= y && c.y <= top + 3
        && isQuarryHazard(c.b)
        && ((c.x === x && c.z === z) || !supportedLooseBlock(at, c.x, c.y, c.z)))) continue;
    const terrain = cells.filter(c => c !== clear);
    const wayOff = ground => {
      let path;
      dryWaypoint(ground, [x, top, z], [], undefined, 'uphill', undefined, undefined, undefined, {
        survey, minimumRange: 3, avoidCanopy: true, plannedRoute: route => { path = route; },
      });
      return path;
    };
    const route = wayOff(terrain);
    // Save the dirt if we can already jump onto the first step.
    if (route && route[0][1] > y + 1) return { top, landing: route[0], clear };
    // YAGtOp: a safe shelf can be one soft step below the path. Prefer a walk if we can reach one.
    if (softExit) continue;
    for (const cut of terrain) {
      if (Math.abs(cut.x - x) + Math.abs(cut.z - z) !== 2 || cut.y < top + 1 || cut.y > top + 3
          || !/^minecraft:(?:dirt|grass_block)$/.test(cut.b)) continue;
      const [landing, step] = wayOff(terrain.filter(c => c !== cut)) ?? [];
      if (!step || step[1] + 2 > ceiling) continue;
      const climb = uphillScoutingStep(terrain, landing, step);
      if (String(climb?.landing) === String(step) && climb.clear.length === 1
          && String(climb.clear[0]) === String([cut.x, cut.y, cut.z])) {
        softExit = { top, landing, clear, step, cut };
        break;
      }
    }
  }
  return softExit;
}

// JrLDoV: when the walls hold water back, leave them intact. Borrow dirt from
// a shallow stair in the floor and walk back up to a checked pillar exit.
export function pillarDirtSteps(survey, start, dirt) {
  const [x, y, z] = start;
  const exit = scoutingPillarExit(survey, start, dirt + 3);
  if (!exit || exit.top <= y + dirt || dryWaypoint(survey.cells, start, [], undefined, 'surface',
    undefined, undefined, undefined, { survey, minimumRange: 5 })) return;
  const blocks = new Map(survey.cells.map(c => [String([c.x, c.y, c.z]), c.b]));
  const at = (a, h, b) => blocks.get(String([a, h, b]));
  const earth = b => /^minecraft:(?:dirt|grass_block)$/.test(b);
  const solid = b => SCOUTING_ROCK.test(b) || earth(b);
  const dry = (a, h, b) => !CARDINAL.some(([dx, dz]) => isQuarryHazard(at(a + dx, h, b + dz)));
  for (const [dx, dz] of CARDINAL) {
    const step = [x + dx, y - 1, z + dz];
    const bottom = [x + 2 * dx, y - 2, z + 2 * dz];
    if (![step, bottom].every(([a, h, b]) => gap(at(a, y, b)) && gap(at(a, y + 1, b))
        && solid(at(a, y - 1, b)) && solid(at(a, h - 1, b))
        && dry(a, y - 1, b) && dry(a, h, b))) continue;
    const [a, h, b] = bottom;
    if (!earth(at(a, h, b))) continue;
    const cuts = [step, [a, h + 1, b], bottom];
    // Stand in the bottom step to reach the last blocks without deepening the stair.
    const needed = exit.top - y - dirt - cuts.filter(pos => earth(at(...pos))).length;
    const sides = [1, -1].map(n => [a + n * dz, h, b + n * dx])
      .filter(([tx, , tz]) => earth(at(tx, h, tz)) && dry(tx, h, tz)
        && solid(at(tx, h - 1, tz)) && solid(at(tx, h + 1, tz)));
    if (sides.length >= needed) {
      cuts.push(...sides.slice(0, Math.max(0, needed)));
      return { step, bottom, cuts: cuts.map(pos => ({ pos, block: at(...pos) })) };
    }
  }
}

export function exposedPillarDirt(survey, start, dirt) {
  const [sx, y, sz] = start;
  if (scoutingPillarExit(survey, start, dirt + 1)?.top !== y + dirt + 1) return;

  const blocks = new Map(survey.cells.map(c => [String([c.x, c.y, c.z]), c.b]));
  const at = (x, h, z) => blocks.get(String([x, h, z]));
  const approaches = new Map();
  for (const { x, y: height, z, b } of survey.cells) {
    if (!/^minecraft:(?:dirt|grass_block)$/.test(b) || height < y || height > y + 1
        || Math.abs(x - sx) + Math.abs(z - sz) > 6 || !hasDrySupport(at(x, y - 1, z))
        || !gap(at(x, height === y ? y + 1 : y, z)) || isQuarryHazard(at(x, y + 2, z))
        || CARDINAL.some(([dx, dz]) => isQuarryHazard(at(x + dx, y, z + dz))
          || isQuarryHazard(at(x + dx, y + 1, z + dz)))) continue;
    for (const [dx, dz] of CARDINAL) {
      const stand = [x + dx, y, z + dz];
      const [a, , c] = stand;
      const key = String(stand);
      if (hasDrySupport(at(a, y - 1, c)) && gap(at(a, y, c)) && gap(at(a, y + 1, c)) && !approaches.has(key)) {
        approaches.set(key, { stand, pickup: [x, y, z], block: [x, height, z], kind: b });
      }
    }
  }
  const nearby = approaches.get(String(start));
  if (nearby) return { ...nearby, route: [] };
  if (!approaches.size) return;
  let route;
  dryWaypoint(survey.cells, start, [], undefined, 'surface', new Set(), undefined,
    [...approaches.values()].map(({ stand }) => stand), { survey, maxDrop: 1, longDryRoute: true,
      plannedRoute: steps => { route = steps; } });
  const source = route && approaches.get(String(route.at(-1)));
  if (source && route.length <= 5 && route.every(tile => tile[1] === y)) return { ...source, route };
}

export function scoutingStairExit(cells, start, rejected, protectedDog,
  { survey, onlyIfTrapped = false, protectedGround, allowHandRock = false, searched = [], canopyHealth = 14, onCanopyExit, onWalkExit } = {}) {
  const reachesGround = tile => {
    // The fallback must end at a descent the scout can take at its current health.
    const landing = canopyLanding(cells, tile, canopyHealth);
    if (!landing) return false;
    const [x, y, z] = landing;
    return cells.some(block => block.x === x && block.y === y - 1 && block.z === z
      && hasDrySupport(block.b) && !/_(?:leaves|log)$/.test(block.b));
  };
  const targets = cells.filter(({ x, y, z, b }) => hasDrySupport(b)
    // LJxxgh: look for a way off the ledge before a shorter, level walk can hide the bank.
    && (!onWalkExit || y + 1 !== start[1])
    && Math.hypot(x - start[0], z - start[2]) >= 6 && Math.abs(y + 1 - start[1]) <= 7
    && searched.every(([sx, , sz]) => Math.hypot(x - sx, z - sz) >= 3))
    .map(({ x, y, z }) => [x, y + 1, z]);
  const destinations = onCanopyExit ? targets.filter(reachesGround) : targets;
  if (!destinations.length) return;
  const queue = [{ cells, pos: start, steps: [] }];
  // 0iXPTo: when walking out of a loop, a block beside the old trail still counts as searched.
  const trail = onWalkExit ? searched.flatMap(([x, y, z]) =>
    [[x, y, z], ...CARDINAL.map(([dx, dz]) => [x + dx, y, z + dz])]) : [];
  const routeOut = (terrain, from, plannedRoute, onReach) => dryWaypoint(terrain, from, trail, undefined,
    onCanopyExit ? undefined : 'surface', new Set(), undefined,
    // The new stair can itself be six blocks out. Prove a route beyond the landing.
    destinations.filter(([x, y, z]) => x !== from[0] || y !== from[1] || z !== from[2]),
    { longDryRoute: true, survey, plannedRoute, onReach, preferFreshRoute: true,
      // A walked escape can descend one landing at a time. Check the way onward from each drop.
      maxDrop: onWalkExit ? 3 : 1, checkDropExit: Boolean(onWalkExit) });
  // vbGFAL: if the only way up starts across the hollow, walk to the foot of those stairs.
  const approach = route => {
    // Reserve most of the search for proving the climb, even on a broad floor.
    if (queue.length < 32) queue.push({ cells, pos: route.at(-1), steps: [], approach: route });
  };
  // KLJ7bi: a scout breaking a loop can take the route that proved no digging was needed.
  if (onlyIfTrapped && routeOut(cells, start, onWalkExit, onWalkExit && approach)) return onWalkExit ? [] : undefined;
  const dogTile = protectedDog?.map(Math.floor);
  for (const [surveyed, entry] of queue.entries()) {
    if (surveyed >= 128) break;
    if (entry.steps.length && routeOut(entry.cells, entry.pos, onCanopyExit)) return entry.steps;
    if (entry.steps.length >= 5) continue;
    const excluded = new Set(rejected);
    for (let option = 0; option < 4; option++) {
      const step = uphillScoutingStep(entry.cells, entry.pos, start, excluded,
        { allowCeiling: true, levelApproach: true, protectedGround, allowHandRock, canopyStep: Boolean(onCanopyExit) });
      if (!step) break;
      excluded.add(String(step.landing));
      if (dogTile && step.clear.some(([x, y, z]) =>
        x === dogTile[0] && z === dogTile[2] && Math.abs(y - dogTile[1]) <= 1)) continue;
      const removed = new Set(step.clear.map(String));
      queue.push({ cells: entry.cells.filter(({ x, y, z }) => !removed.has(`${x},${y},${z}`)),
        pos: step.landing, steps: [...entry.steps, entry.approach ? { ...step, approach: entry.approach } : step] });
    }
  }
}

export function powderSnowExit(cells, start, { toward, survey } = {}) {
  if (toward && (!survey?.size || !survey.origin || survey.stats?.unloadedChunks)) return [];
  const limit = toward ? Math.floor(survey.size[0] / 2) : 5;
  const top = toward ? survey.origin[1] + survey.size[1] - 1 : Infinity;
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const powder = pos => blocks.get(String(pos)) === 'minecraft:powder_snow';
  const snow = pos => powder(pos) || blocks.get(String(pos)) === 'minecraft:snow';
  const open = pos => gap(blocks.get(String(pos)));
  const queue = [{ feet: start, steps: [] }];
  const seen = new Set([String(start)]);
  for (const { feet: [x, y, z], steps } of queue) {
    if (steps.length && [y, y + 1].every(height => !powder([x, height, z]))) {
      if (!toward) return steps;
      // rIkZC6: only cross a drift to a closer bank with a dry trail beyond it.
      const landing = [x, y, z];
      const remaining = distance(landing, toward);
      if (y < start[1] && remaining < distance(start, toward) && steps.some(step => step.clear.some(powder))
          && dryWaypoint(cells, landing, [], toward, 'surface', new Set(), undefined, undefined, {
            survey, minimumRange: 3, acceptEndpoint: tile => distance(tile, toward) < remaining,
          })) return steps;
    }
    if (steps.length >= limit) continue;
    for (const [dx, dz] of CARDINAL) {
      const tx = x + dx;
      const tz = z + dz;
      for (const height of [y, y + 1, y - 1, y - 2, y - 3]) {
        const landing = [tx, height, tz];
        if (seen.has(String(landing)) || !hasDrySupport(blocks.get(String([tx, height - 1, tz])))) continue;
        // Leave a clear body column throughout a drop. A jump also needs headroom above this stance.
        const column = [];
        if (height > y) column.push([x, y + 2, z]);
        for (let clearY = Math.max(y, height) + 1; clearY >= height; clearY--) column.push([tx, clearY, tz]);
        if (!column.every(pos => pos[1] <= top && (open(pos) || snow(pos)))) continue;
        seen.add(String(landing));
        queue.push({ feet: landing, steps: [...steps, { landing, clear: column.filter(snow) }] });
      }
    }
  }
  // EgLFrJ: the drift can end against a dirt bank. Cut only a complete stair to open air.
  if (!toward) {
    const [x, y, z] = start;
    const soft = pos => snow(pos) || /^minecraft:(?:dirt|grass_block|snow_block)$/.test(blocks.get(String(pos)));
    const safe = ([x, y, z]) => {
      const above = blocks.get(String([x, y + 1, z]));
      if (isQuarryHazard(above) && above !== 'minecraft:powder_snow') return false;
      return CARDINAL.every(([dx, dz]) => {
        const beside = blocks.get(String([x + dx, y, z + dz]));
        return !isWaterColumnBlock(beside) && beside !== 'minecraft:lava';
      });
    };
    for (const [dx, dz] of CARDINAL) {
      const stairs = [];
      for (let rise = 1; rise <= limit; rise++) {
        const tx = x + dx * rise, ty = y + rise, tz = z + dz * rise;
        if (!hasDrySupport(blocks.get(String([tx, ty - 1, tz])))) break;
        const landing = [tx, ty, tz];
        const head = [tx, ty + 1, tz];
        const clear = [[tx - dx, ty + 1, tz - dz], landing, head].filter(pos => !open(pos) || snow(pos));
        if (!clear.every(pos => soft(pos) && safe(pos))) break;
        stairs.push({ landing, clear });
        if ((open(landing) || blocks.get(String(landing)) === 'minecraft:snow') && open(head)) return stairs;
      }
    }
  }
  return [];
}

export function hasOpenTerrace(cells, [x, y, z]) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = (x, y, z) => blocks.get(`${x},${y},${z}`);
  const tree = block => /_(?:leaves|log)$/.test(block);
  let exits = 0;
  for (const [dx, dz] of CARDINAL) {
    const tx = x + dx;
    const tz = z + dz;
    const open = [y, y + 1].some(height => hasDrySupport(at(tx, height - 1, tz)) && !tree(at(tx, height - 1, tz))
      && gap(at(tx, height, tz)) && gap(at(tx, height + 1, tz))
      && (height === y || gap(at(x, y + 2, z)))
      && [2, 3, 4].every(dy => gap(at(tx, height + dy, tz)) || tree(at(tx, height + dy, tz))));
    if (open && ++exits >= 2) return true;
  }
  return false;
}

export function missingQuarryExitSupport(cells, [x, y, z]) {
  const blocks = new Map(cells.map(cell => [`${cell.x},${cell.y},${cell.z}`, cell.b]));
  const at = (dx, height, dz) => blocks.get(`${dx},${height},${dz}`);
  if (![y - 1, y, y + 1].every(height => air(at(x, height, z)))) return null;
  const foundation = [y - 2, y - 3].find(height => hasDrySupport(at(x, height, z)));
  if (foundation === undefined || !air(at(x, foundation + 1, z))) return null;
  const stances = CARDINAL.flatMap(([dx, dz]) => [y - 1, y].filter(height =>
    hasDrySupport(at(x + dx, height - 1, z + dz))
      && air(at(x + dx, height, z + dz)) && air(at(x + dx, height + 1, z + dz)))
    .map(height => [x + dx, height, z + dz]));
  if (!stances.length) return null;
  const blocksToPlace = Array.from({ length: y - foundation - 1 }, (_, index) => [x, foundation + 1 + index, z]);
  return { stances, blocksToPlace };
}

export function straightWalkLength(start, route, splitAtHeightChange = true) {
  if (!route.length) return 0;
  const dx = route[0][0] - start[0];
  const dz = route[0][2] - start[2];
  const straight = route.findIndex((step, index) =>
    step[0] !== start[0] + (index + 1) * dx || step[2] !== start[2] + (index + 1) * dz
    || (splitAtHeightChange && step[1] !== start[1]));
  return straight < 0 ? route.length : Math.max(1, straight);
}

// A straight walk also searches the tiles between stops. Estimate the height on slopes.
export function* walkedBetween([x, y, z], [endX, endY, endZ]) {
  const dx = endX - x;
  const dz = endZ - z;
  const length = Math.abs(dx) + Math.abs(dz);
  if ((dx && dz) || length > MAX_WALK_SEGMENT) return;
  for (let n = 1; n < length; n++) {
    yield [x + n * Math.sign(dx), Math.round(y + (endY - y) * n / length), z + n * Math.sign(dz)];
  }
}

export function dryStepKey(from, to) {
  const dx = Math.sign(to[0] - from[0]);
  const dz = Math.sign(to[2] - from[2]);
  return `${from.join(',')}>${from[0] + dx},${from[2] + dz}`;
}

export function seesAnyBlock(targets, block, [x, y, z], maxRange = Infinity) {
  const eye = [x + 0.5, y + 1.62, z + 0.5];
  return targets.some(target => {
    const delta = target.map((coordinate, axis) => coordinate + 0.5 - eye[axis]);
    const range = Math.hypot(...delta);
    if (range > maxRange) return false;
    const samples = Math.ceil(range * 6);
    for (let step = 1; step < samples; step++) {
      const tile = eye.map((coordinate, axis) => Math.floor(coordinate + delta[axis] * step / samples));
      if (tile.every((coordinate, axis) => coordinate === target[axis])) return true;
      if (!gap(block(...tile))) return false;
    }
    return true;
  });
}

export function clearWalkingLine(block, start, target, [fromX, fromZ], hazardMargins, overheadCover) {
  const [x, y, z] = target;
  const dx = x + 0.5 - fromX;
  const dz = z + 0.5 - fromZ;
  const length = Math.hypot(dx, dz);
  if (length > MAX_WALK_SEGMENT || Math.abs(start[1] - y) > 0) return false;
  const samples = Math.ceil(6 * length);
  // The extra tenth of a block covers the space between samples for the
  // 0.6-block-wide player, including the outside edges at diagonal corners.
  const sweptRadius = 0.4;
  for (let sample = 0; sample <= samples; sample++) {
    const fraction = samples === 0 ? 0 : sample / samples;
    const px = fromX + fraction * dx;
    const pz = fromZ + fraction * dz;
    for (let bx = Math.floor(px - sweptRadius); bx <= Math.floor(px + sweptRadius); bx++) {
      for (let bz = Math.floor(pz - sweptRadius); bz <= Math.floor(pz + sweptRadius); bz++) {
        const footing = block(bx, y - 1, bz);
        if (hazardMargins.size && hazardMargins.has(`${bx},${y},${bz}`)) return false;
        // aEEUwJ: walk across ordinary snow as on a straight step, allowing for its height.
        const feet = block(bx, y, bz);
        if (!hasDrySupport(footing) || /_(?:leaves|log)$/.test(footing) || overheadCover?.(bx, y, bz)
            || !gap(block(bx, y + 1, bz))
            || (feet === 'minecraft:snow' ? !gap(block(bx, y + 2, bz)) : !gap(feet))) return false;
      }
    }
  }
  return true;
}

// Each edge fits a standing player through two adjacent columns, including the lift for a step up.
// Use the native movement controller for the resulting straight segment.
export function hazardClearance(hazard, point) {
  const [x, y, z] = hazard.pos ?? hazard;
  if (!Number.isFinite(hazard.radius)) return distance([x, y, z], point);
  const horizontal = Math.hypot(point[0] - x, point[2] - z) - hazard.radius - 1.25;
  const vertical = Math.abs(point[1] - y) - (hazard.halfHeight ?? 2.25);
  return vertical >= 0 ? Math.max(vertical, horizontal) : horizontal;
}

export function saferHazardStep(hazards, from, to) {
  // c2jDcV: a mob on another floor can look closer than the one chasing us.
  // Count only the vertical gap beyond a standing player's two blocks of space.
  const separation = point => hazards.map(hazard => {
    const clearance = hazardClearance(hazard, point);
    if (!Array.isArray(hazard)) return clearance;
    const gap = Math.abs(hazard[1] - point[1]) - 2;
    return gap > 0 ? Math.hypot(clearance, gap) : clearance;
  });
  const previous = separation(from);
  const next = separation(to);
  return Math.min(...next) > Math.min(...previous)
    && next.every((clearance, index) => clearance >= 0 || previous[index] < 0);
}

export function dryWaypoint(cells, start, visited, destination, preferredGround, rejectedSteps = new Set(), avoid, exactTargets,
    { allowTwoBlockDrop = false, maxDrop = allowTwoBlockDrop ? 2 : 1, avoidOverheadCover = false, avoidCanopy = false,
      stayNear, longDryRoute = false, preferInland = false, checkBranches = false,
      preferPasture = false, waterHorizon, explorationSector, survey, hazardsUseBlockCenters = false,
      stayOutsideHazards = false, smoothFrom, recenter = false,
      searchSteps = 12, minimumRange = 0, plannedRoute, onReach, acceptEndpoint, scoreEndpoint, knownAir, strongholdFrontier,
      preferFreshRoute = false, escapeHazards = false, minimumHazardClearance = 0, checkDropExit = false, requireStoneFace = false } = {}) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const block = (x, y, z) => blocks.get(`${x},${y},${z}`);
  // ybCGpa, Z9Fg4t: Leave a clear column beside fire and lava in case they spread.
  // Cactus needs the same clearance for the player's width and movement drift.
  const hazardMargins = new Set();
  let surveyedLava = false;
  const roofs = new Map();
  for (const { x, y, z, b } of cells) {
    // vsPvA1: a seven-block-high cave is still indoors. Use the whole surveyed column.
    if (avoidOverheadCover && !/_(?:log|leaves)$/.test(b) && hasDrySupport(b)) {
      const column = `${x},${z}`;
      if (y > (roofs.get(column) ?? -Infinity)) roofs.set(column, y);
    }
    if (!/^minecraft:(?:cactus|fire|soul_fire|lava)$/.test(b)) continue;
    // A flame we're already in must not fence off all four exits. Other hazards keep their margins.
    if ((b === 'minecraft:fire' || b === 'minecraft:soul_fire')
        && x === start[0] && z === start[2] && (y === start[1] || y === start[1] + 1)) continue;
    surveyedLava ||= b === 'minecraft:lava';
    for (const [dx, dz] of CARDINAL) {
      hazardMargins.add(`${x + dx},${y},${z + dz}`);
      hazardMargins.add(`${x + dx},${y - 1},${z + dz}`);
    }
  }
  const openGrass = (x, y, z) => block(x, y - 1, z) === 'minecraft:grass_block'
    && [0, 1, 2, 3].every(dy => gap(block(x, y + dy, z)));
  const fix = strongholdFrontier?.surfaceFix;
  const surfaceFix = Array.isArray(fix) && Number.isFinite(fix[0]) && Number.isFinite(fix[2]) ? fix : undefined;
  const horizontalToFix = ([x, , z]) => Math.hypot(x - surfaceFix[0], z - surfaceFix[2]);
  const startToFix = surfaceFix ? horizontalToFix(start) : 0;
  const frontierScore = ([x, y, z]) => {
    let open = 0;
    let lit = false;
    for (const [dx, dz] of [[0, 0], ...CARDINAL]) {
      const px = x + dx;
      const pz = z + dz;
      if ((dx || dz) && hasStrongholdSupport(block(px, y - 1, pz))
          && gap(block(px, y, pz)) && gap(block(px, y + 1, pz))) open++;
      lit ||= [0, 1].some(height => /:(?:torch|wall_torch|lantern)$/.test(block(px, y + height, pz) ?? ''));
    }
    // The Eye fix is the stronghold, not the room. Favor its bearing gently
    // while rewarding fresh corridors even after reaching the estimated site.
    const bearing = startToFix > 4 ? 0.65 * (startToFix - horizontalToFix([x, y, z])) : 0;
    return bearing + 0.7 * open + 0.15 * Number(lit);
  };
  const surveyTop = survey?.origin && survey?.size ? survey.origin[1] + survey.size[1] - 1 : Infinity;
  const grassInSurvey = preferredGround === 'grass' && cells.some(({ b }) => b === 'minecraft:grass_block');
  const scoreShoreRisk = Boolean(preferInland && !exactTargets);
  const seekingTimber = preferredGround === 'timber' && !destination && !exactTargets;
  const horizonWaters = new Map();
  if (scoreShoreRisk) {
    for (const [wx, wy, wz] of waterHorizon ?? []) {
      if (wy >= start[1] - SHORE_DEPTH && wy <= start[1]) horizonWaters.set(`${wx},${wz}`, [wx, wz]);
    }
  }
  const distanceToHorizon = (x, z) => {
    let nearest = Infinity;
    for (const [wx, wz] of horizonWaters.values()) nearest = Math.min(nearest, Math.hypot(x - wx, z - wz));
    return nearest;
  };
  const startNearest = distanceToHorizon(start[0], start[2]);
  const horizonRisk = (tx, ty, tz) => {
    if (horizonWaters.size < 6) return 0;
    const nearest = distanceToHorizon(tx, tz);
    const closing = Math.max(0, startNearest - nearest);
    const descent = Math.max(0, start[1] - ty);
    return nearest < 24 ? (24 - nearest) * 0.25 + closing * 0.45 + descent * 0.6 : closing * 0.2;
  };
  const surfaceWater = new Map();
  if (scoreShoreRisk || seekingTimber || stayNear?.avoidWaterShortcut) {
    for (const { x, y, z, b } of cells) {
      if (!isWaterColumnBlock(b) || !gap(block(x, y + 1, z))) continue;
      const key = `${x},${z}`;
      surfaceWater.set(key, Math.max(y, surfaceWater.get(key) ?? -Infinity));
    }
  }
  const crossesWater = ([x, y, z]) => {
    const [dogX, dogY, dogZ] = stayNear.pos;
    const waterAt = (px, pz) => surfaceWater.get(`${Math.floor(px)},${Math.floor(pz)}`);
    // Leave an already swimming dog to the regroup controller. This check
    // prevents a dog on land from being drawn across water by a scouting step.
    if (waterAt(dogX, dogZ) >= Math.floor(dogY) - 1) return false;
    const dx = x + 0.5 - dogX;
    const dz = z + 0.5 - dogZ;
    const samples = Math.ceil(4 * Math.hypot(dx, dz));
    for (let index = 1; index < samples; index++) {
      const fraction = index / samples;
      const surface = waterAt(dogX + dx * fraction, dogZ + dz * fraction);
      const height = dogY + (y - dogY) * fraction;
      if (surface >= height - 3 && surface <= height) return true;
    }
    return false;
  };
  const shoreRisk = (x, y, z) => {
    let risk = 0;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        const water = surfaceWater.get(`${x + dx},${z + dz}`);
        if (water === undefined || water < y - SHORE_DEPTH || water > y) continue;
        risk = Math.max(risk, 4 - Math.hypot(dx, dz));
      }
    }
    return risk;
  };
  const hazards = Array.isArray(avoid?.[0]) || avoid?.[0]?.pos ? avoid : avoid ? [avoid] : [];
  const hazardPoint = ([x, y, z]) => hazardsUseBlockCenters ? [x + 0.5, y, z + 0.5] : [x, y, z];
  const previous = !destination && !exactTargets && visited.findLast(([x, , z]) => x !== start[0] || z !== start[2]);
  // zvVFAH: a timber route that starts by retracing the last walk earns no outward bonus.
  const backStep = preferredGround === 'timber' && previous && dryStepKey(start, previous);
  const approach = preferredGround === 'grass' && previous
    ? new Set([previous, ...walkedBetween(previous, start)].map(([x, , z]) => `${x},${z}`)) : null;
  // 0ef55E: a distant route is replanned after the first straight leg. Lead with the stronger bearing.
  let heading = CARDINAL;
  const startRange = destination ? distance(start, destination) : 0;
  const distant = startRange > searchSteps;
  // nb61ym: count height toward a lower goal when the route checks each steep drop for a way out.
  const checkedDescent = checkDropExit && destination?.[1] < start[1];
  const heightWeight = preferredGround === 'surface' && !checkedDescent ? 0
    : ['elevation', 'uphill'].includes(preferredGround) ? 5 : 1.25;
  if (distant && !exactTargets && !hazards.length) {
    const along = ([dx, dz]) => (destination[0] - start[0]) * dx + (destination[2] - start[2]) * dz;
    heading = [...CARDINAL].sort((a, b) => along(b) - along(a));
  } else if (previous && preferPasture && !hazards.length) {
    // fR2Iq7: on tied scouting paths, keep walking forward before taking a sidestep.
    const forward = ([dx, dz]) => Math.max(0, dx * (start[0] - previous[0]) + dz * (start[2] - previous[2]));
    heading = [...CARDINAL].sort((a, b) => forward(b) - forward(a));
  }
  const walkDirections = pos => {
    const [x, y, z] = pos;
    // Centering only moves within the blocks already supporting our feet.
    if (recenter) return exactTargets.map(([tx, , tz]) => [tx - x, tz - z]);
    // OIeBPs: on equally short scouting routes, turn onto new ground before retracing the last walk.
    if (pos === start && previous && !hazards.length) {
      const back = dryStepKey(start, previous);
      const retraces = ([dx, dz]) => dryStepKey(start, [x + dx, y, z + dz]) === back;
      return [...heading].sort((a, b) => Number(retraces(a)) - Number(retraces(b)));
    }
    if (!hazards.length || stayOutsideHazards || escapeHazards) return heading;
    // 2HXOT5: equal-length routes share a destination, but we walk only the first straight leg.
    // Explore the direction that opens the most space from the nearest threat first.
    const clearance = ([dx, dz]) => {
      const point = hazardPoint([x + dx, y, z + dz]);
      return Math.min(...hazards.map(hazard => hazardClearance(hazard, point)));
    };
    return [...CARDINAL].sort((a, b) => clearance(b) - clearance(a));
  };
  const clearOfHazards = position => hazards.every(hazard =>
    hazardClearance(hazard, hazardPoint(position)) >= minimumHazardClearance);
  const safeHazardStep = (from, to) => {
    if (stayOutsideHazards) return clearOfHazards(to);
    if (escapeHazards) {
      // Inside overlapping clouds, a wall can force a brief detour. Never enter a new cloud or return to one just left.
      return hazards.every(hazard => hazardClearance(hazard, hazardPoint(to)) >= 0
        || hazardClearance(hazard, hazardPoint(from)) < 0);
    }
    return saferHazardStep(hazards, hazardPoint(from), hazardPoint(to));
  };
  const rock = id => /:(?:stone|andesite|diorite|granite|deepslate|tuff)$/.test(id ?? '');
  const hasOverheadCover = (x, y, z) => roofs.get(`${x},${z}`) >= y + 2;
  const ores = preferredGround === 'iron'
    ? cells.filter(cell => IRON_ORE.test(cell.b)).map(({ x, y, z }) => [x, y, z]) : [];
  const visits = new Map();
  let lowestScoutedY = start[1];
  let highestScoutedY = start[1];
  // lhl5ln: after descending a ridge, only a new high point earns the climb bonus.
  const ridge = preferredGround === 'elevation' && destination?.[1] > start[1]
    ? Math.min(destination[1], Math.max(...visited.slice(-8).map(([, y]) => y))) : start[1];
  const crossed = [];
  let rejoined = false;
  const visit = key => visits.set(key, (visits.get(key) ?? 0) + 1);
  for (const [i, [x, y, z]] of visited.entries()) {
    visit(`${x},${z}`);
    if ((preferredGround === 'downhill' || preferredGround === 'timber')
        && Math.hypot(x - start[0], z - start[2]) <= searchSteps) {
      lowestScoutedY = Math.min(lowestScoutedY, y);
      highestScoutedY = Math.max(highestScoutedY, y);
    }
    if (!i || !previous) continue;
    const dx = x - visited[i - 1][0];
    for (const tile of walkedBetween(visited[i - 1], visited[i])) {
      const [tx, , tz] = tile;
      crossed.push(tile);
      // yLE40r: count the trail when a scout would cross it from the side.
      // Walking back along the same ridge can still be the best route out.
      if (preferPasture) visit(`${tx},${tz},${dx ? 'z' : 'x'}`);
      if (tx === start[0] && tz === start[2] && (dx ? previous[2] !== tz : previous[0] !== tx)) {
        rejoined = true;
      }
    }
  }
  // w2P5cE: when scouting crosses an old walk from the side, count the whole trail as searched.
  if (rejoined) crossed.forEach(([x, , z]) => visit(`${x},${z}`));
  const trail = [...visited, ...crossed];
  // sRcOuP, U0uS1b, 6wGARq: carry the same trail over the ridge when scouting for open ground.
  // XHGu0y: a deliberate change of bearing can require retracing the climbable shelf.
  const scouting = preferredGround === 'grass' || preferredGround === 'timber'
    || (preferredGround === 'downhill' && !explorationSector);
  const earlier = preferPasture && scouting && !destination && !exactTargets
    ? visited.filter(([x, , z]) => Math.hypot(x - start[0], z - start[2]) >= searchSteps) : [];
  const trailGap = (x, z) => Math.min(2 * searchSteps, ...earlier.map(([tx, , tz]) => Math.hypot(x - tx, z - tz)));
  // MHPKkM: sheep show from much farther off than one walk reaches, so ten minutes of
  // fresh footing inside the same 180 x 140 patch found none. Keep heading out of it.
  // rSsg6w: trees do too. A treeless desert scout kept turning back between its own sweeps.
  const searchedCentre = earlier.length
    ? [0, 2].map(axis => visited.reduce((total, tile) => total + tile[axis], 0) / visited.length) : null;
  const fromCentre = (x, z) => searchedCentre ? Math.hypot(x - searchedCentre[0], z - searchedCentre[1]) : 0;
  // ufx4Gn: off the grass, stop rewarding distance once clear of the old trail. Let the terrain decide.
  const reachLimit = preferredGround === 'grass' ? 2 * searchSteps : trailGap(start[0], start[2]);
  const queue = [{ pos: start, path: [], repeatCost: 0, shoreCost: 0, zoneCost: 0 }];
  const seen = new Set([start.join(',')]);
  const targets = exactTargets && new Set(exactTargets.map(String));
  if (targets?.has(String(start))) return null;
  // V1hZtx: a scout already under cover can follow dry steps beneath it to an open endpoint.
  // 6mDedM: after pacing under the same opening, pass under a roof to reach a fresh one.
  const leavingCover = avoidOverheadCover && !destination && !targets
    && (hasOverheadCover(...start) || preferPasture && visits.get(`${start[0]},${start[2]}`) > 2);
  // sYld6J: Honor a scout's turn even when the run has no campaign exploration settings.
  const openExplore = Boolean((explorationState || explorationSector > 0) && !destination && !targets);
  const diversifyTargets = Boolean(targets && ((strongholdFrontier || preferFreshRoute) && visited.length
    || explorationState && (explorationState.failedZones?.length || explorationState.attempt > 0)));
  const bestRouteCosts = new Map();
  const sectorTurn = openExplore ? (explorationSector === undefined
    ? Math.floor(explorationState.calls++ / 24) * 1.15 : explorationSector * GOLDEN_ANGLE) : 0;
  const exploreAngle = (explorationState?.baseAngle ?? 0) + (explorationState?.attempt ?? 0) * GOLDEN_ANGLE + sectorTurn;
  let best = [];
  let bestScore = -Infinity;
  let bestTrailGap = 0;
  let firstTargetLength = Infinity;
  const drops = [-1, -2, -3, -4].slice(0, maxDrop);
  const dropExits = new Map();
  const hasDropExit = step => {
    const key = String(step);
    if (!dropExits.has(key)) {
      // VLJ50Q: a supported landing can still strand the scout beneath a ridge.
      let first;
      const onward = dryWaypoint(cells, step, [], undefined, 'surface', rejectedSteps, avoid, undefined,
        { survey, hazardsUseBlockCenters, maxDrop: maxDrop === 3 ? 3 : 1, minimumRange: 3, searchSteps: 6, explorationSector: 0,
          plannedRoute: route => { first = route[0]; } });
      // jrQ5yO: if the first step out is another drop, check it as we will on arrival.
      // Each such step is at least two blocks lower, so the survey bounds the chain.
      dropExits.set(key, Boolean(onward) && (first[1] >= step[1] - 1 || hasDropExit(first)));
    }
    return dropExits.get(key);
  };
  const solidFooting = avoidCanopy || ['surface', 'elevation', 'uphill', 'cave', 'iron', 'downhill', 'timber'].includes(preferredGround);
  // l99GP1: when already on a branch, cross it to reach solid ground on the way back uphill.
  // 34R5ir: a way off a leaf landing can cross live branches, but must end on solid ground.
  const [sx, sy, sz] = start;
  // bTZaL7: a player already standing on a branch keeps crossing branches toward exact stances too.
  // The quarry stair's top sat on a canopy 7 blocks from the workbench; with leaves off-limits the walk
  // went back down the stair 24 times and the run failed.
  const onBranch = LEAVES.test(block(sx, sy - 1, sz)) && attachedLeaf(block, sx, sy - 1, sz);
  const crossCanopy = preferredGround === 'surface' && !avoidCanopy && !escapeHazards
    && (targets ? onBranch : destination ? destination[1] >= sy : onBranch);
  search: for (const { pos, path, repeatCost, shoreCost, zoneCost, routeCost } of queue) {
    if (routeCost > bestRouteCosts.get(String(pos))) continue;
    if (path.length >= (targets ? (longDryRoute ? 96 : 48) : searchSteps)) continue;
    if (diversifyTargets && path.length > firstTargetLength + 16) continue;
    const [x, y, z] = pos;
    const heights = recenter ? [y] : [y, y + 1, ...drops.map(drop => y + drop)];
    for (const [dx, dz] of walkDirections(pos)) {
      const tx = x + dx;
      const tz = z + dz;
      for (const ty of heights) {
        const step = [tx, ty, tz];
        const key = step.join(',');
        const support = block(tx, ty - 1, tz);
        const feet = block(tx, ty, tz);
        // Slabs and stairs are footing wherever they are, not only in strongholds.
        const supported = hasStrongholdSupport(support);
        // xdxkdl: step down onto a live branch when solid ground is directly underneath.
        const lowLeaf = !avoidCanopy && checkDropExit && ty < y && LEAVES.test(support)
          && hasDrySupport(block(tx, ty - 2, tz)) && !canopyBlock(block(tx, ty - 2, tz))
          && attachedLeaf(block, tx, ty - 1, tz);
        const branch = solidFooting && !lowLeaf && /_(?:leaves|log)$/.test(support);
        if (seen.has(key) || hazardMargins.has(key) || rejectedSteps.has(dryStepKey(pos, step)) || !supported
            || (knownAir && (!knownAir.has(key) || !knownAir.has(String([tx, ty + 1, tz]))
              || ty > y && !knownAir.has(String([x, ty + 1, z]))
              || ty < y && !knownAir.has(String([tx, y + 1, tz]))))
            || Math.max(ty, y) + 1 > surveyTop
            || (stayNear && (Math.abs(ty - stayNear.pos[1]) > 4
              || distance([tx + 0.5, ty, tz + 0.5], stayNear.pos) > stayNear.distance))
            || (stayNear?.avoidWaterShortcut && surfaceWater.size > 0 && crossesWater(step))
            || (preferredGround === 'uphill' && ty < y)
            || (branch && (!crossCanopy || !LEAVES.test(block(x, y - 1, z))))
            || (hazards.length && !safeHazardStep(pos, step))
            || (!gap(feet) && feet !== 'minecraft:snow') || !gap(block(tx, ty + 1, tz))
            || (ty > y && !gap(block(x, ty + 1, z)))
            || (ty < y && !gap(block(tx, y + 1, tz)))
            || (ty <= y - 2 && !gap(block(tx, y, tz)))
            || (ty === y - 3 && (!gap(block(tx, y - 1, tz))
              || knownAir && (!knownAir.has(String([tx, y, tz])) || !knownAir.has(String([tx, y - 1, tz])))))) continue;
        // VoCE8T: level leaves touch. A higher or lower branch needs its own link to wood.
        if (LEAVES.test(support)) {
          const from = block(x, y - 1, z);
          const changingBranch = checkBranches && ty !== y && LEAVES.test(from);
          if ((WOOD.test(from) || changingBranch || (branch && !destination)) && !attachedLeaf(block, tx, ty - 1, tz)) continue;
        }
        if (checkDropExit && ty <= y - 2 && !hasDropExit(step)) continue;
        const covered = avoidOverheadCover && hasOverheadCover(tx, ty, tz);
        if (covered && !leavingCover) continue;
        const route = [...path, step];
        if (escapeHazards && clearOfHazards(step)) {
          best = route;
          break search;
        }
        const visitsHere = visits.get(`${tx},${tz}`) ?? (preferPasture ? visits.get(`${tx},${tz},${dx ? 'x' : 'z'}`) : 0);
        const routeRepeatCost = repeatCost + Math.min(12, visitsHere ?? 0);
        const risk = scoreShoreRisk && surfaceWater.size ? shoreRisk(tx, ty, tz) : 0;
        const routeShoreCost = shoreCost + risk;
        const routeZoneCost = Math.max(zoneCost, explorationState ? failedZonePenalty(step) + stallSpotPenalty(step) : 0);
        let cost;
        if (diversifyTargets) {
          const [firstX, , firstZ] = route[0];
          const attemptJitter = explorationState?.attempt > 0
            ? hashUnit(explorationState.seed, explorationState.attempt, firstX, firstZ) * 1.5 : 0;
          cost = route.length * 0.5 + routeZoneCost * 3 + routeRepeatCost * 1.5 + routeShoreCost * 2 - attemptJitter;
          // A safer route may reach the same junction after the direct route.
          if (cost >= (bestRouteCosts.get(key) ?? Infinity)) continue;
          bestRouteCosts.set(key, cost);
        } else if (!targets?.has(key)) {
          seen.add(key);
        }
        if (!targets?.has(key)) {
          onReach?.(route);
          queue.push({ pos: step, path: route, repeatCost: routeRepeatCost, shoreCost: routeShoreCost,
            zoneCost: routeZoneCost, routeCost: cost });
        }
        if (targets) {
          if (targets.has(key)) {
            if (!diversifyTargets) {
              best = route;
              break search;
            }
            firstTargetLength = Math.min(firstTargetLength, route.length);
            const targetScore = -cost;
            if (targetScore > bestScore) {
              best = route;
              bestScore = targetScore;
            }
          }
          continue;
        }
        if (branch || covered || escapeHazards || (minimumRange && Math.hypot(tx - start[0], tz - start[2]) < minimumRange)) continue;
        // zEoKyP: a searched gap in the roof is no exit. Let the scout keep exploring under cover.
        if (leavingCover && preferPasture && visitsHere) continue;
        if (acceptEndpoint && !acceptEndpoint(step, route)) continue;
        if (scoreEndpoint) {
          const score = scoreEndpoint(step, route, block);
          if (score > bestScore) {
            bestScore = score;
            best = route;
          }
          continue;
        }
        // ofBqWW: Take the shortest dry approach to an exposed stone face before scouting more ground.
        if (preferredGround === 'stone' && !destination && !survey?.stats?.unloadedChunks
            && !visits.has(`${tx},${tz}`) && CARDINAL.some(([ox, oz]) =>
              block(tx + ox, ty, tz + oz) === 'minecraft:stone'
              || block(tx + ox, ty + 1, tz + oz) === 'minecraft:stone')) {
          best = route;
          break search;
        }
        if (requireStoneFace) continue;
        const pasture = preferredGround === 'grass'
          ? [[0, 0], ...CARDINAL].filter(([ox, oz]) => openGrass(tx + ox, ty, tz + oz)).length : 0;
        // Favor grass with room in both directions before descending. In IKqYX4 the lower route ended on a ledge.
        const widePasture = (preferPasture || (distant && !preferredGround)) && openGrass(tx, ty, tz)
          && (openGrass(tx - 1, ty, tz) || openGrass(tx + 1, ty, tz))
          && (openGrass(tx, ty, tz - 1) || openGrass(tx, ty, tz + 1));
        // rPSzMy, 1nV0dh: count the ground between stops when exploring freely or checking pasture.
        const searched = !preferredGround || pasture || widePasture ? trail : visited;
        const fresh = Math.min(12, ...searched.map(tile => distance(tile, step)));
        // HXaKpC, 8lFNgu: fade pasture appeal faster near the trail so familiar grass doesn't pull us back.
        const pastureBonus = widePasture ? 24 * Math.min(1, fresh / searchSteps) ** 2 : 0;
        const gapFromTrail = earlier.length ? trailGap(tx, tz) : 0;
        const reach = earlier.length ? Math.min(reachLimit, gapFromTrail) - searchSteps : 0;
        // NEgeNS: reward outward timber scouting without penalizing a fresh detour back along the bank.
        const radialGain = fromCentre(tx, tz) - fromCentre(start[0], start[2]);
        const retracing = backStep && dryStepKey(start, route[0]) === backStep;
        const outward = preferredGround === 'timber' ? (retracing ? 0 : Math.max(0, radialGain)) : radialGain;
        let progress = reach + outward;
        // 6omImc, T7w5yc: walking farther across ice or sand doesn't bring a sheep scout closer to pasture.
        // Ig1Ocs, WuCdTw: a sandbar adds no timber range, but keep the full walk along the shore.
        // 6xLGDs: with no grass anywhere in view, sand or ice is the way out, so keep leaving searched ground.
        if ((preferredGround === 'grass' && grassInSurvey && (ICE.test(support) || SAND.test(support)))
            || (seekingTimber && surfaceWater.size && shoreRisk(tx, ty, tz))) progress = Math.min(0, progress);
        // dBRLLv: steps back along the approach don't earn distance toward new pasture.
        if (approach && progress > 0) {
          const overlap = route.filter(([x, , z]) => approach.has(`${x},${z}`)).length;
          progress = Math.max(0, progress - overlap);
        }
        const exposedRock = preferredGround === 'stone' ? [[0, 0], ...CARDINAL].filter(([ox, oz]) => {
          const px = tx + ox;
          const pz = tz + oz;
          return rock(block(px, ty - 1, pz))
            && gap(block(px, ty, pz)) && gap(block(px, ty + 1, pz));
        }).length : 0;
        const cave = ['cave', 'iron'].includes(preferredGround) ? CARDINAL.filter(([ox, oz]) =>
          rock(block(tx + ox, ty, tz + oz)) || rock(block(tx + ox, ty + 1, tz + oz))).length
          + Number(rock(block(tx, ty - 1, tz))) + Number(rock(block(tx, ty + 2, tz))) : 0;
        const masonry = preferredGround === 'stronghold' && !strongholdFrontier ? CARDINAL.filter(([ox, oz]) =>
          STRONGHOLD_MASONRY.test(block(tx + ox, ty, tz + oz) ?? ''))
          .length + Number(STRONGHOLD_MASONRY.test(support)) : 0;
        const exploreBonus = openExplore ? (() => {
          const rDist = Math.max(1, distance(start, step));
          const align = ((tx - start[0]) * Math.cos(exploreAngle) + (tz - start[2]) * Math.sin(exploreAngle)) / rDist;
          const jitter = explorationState ? hashUnit(explorationState.seed, explorationState.attempt, tx, tz) * 0.45 : 0;
          return align * 2.2 + jitter - failedZonePenalty(step);
        })() : 0;
        const climbHeight = ridge > start[1] ? Math.max(ridge, ty) : ty;
        // BJXoTM: while approaching a distant target, losing a block of
        // horizontal ground costs as much as gaining a block of height is worth.
        const range = destination ? distance(destination, step) : 0;
        const retreat = preferredGround === 'elevation' && distant ? Math.max(0, range - startRange) : 0;
        const score = (destination
          ? -2 * range - 3 * retreat - heightWeight * Math.abs(destination[1] - climbHeight)
            - route.length * 0.25 + fresh * 0.1
            // bPQHPG: on a plain walk, footing below the goal gets us no closer. Stepping down toward
            // a sheep at Y=65 led from Y=68 to Y=29 underground and cost five minutes.
            // D9VF9w: a broad grassy slope that closes the gap to a distant goal is still an overland route.
            - (preferredGround || hazards.length || (widePasture && range < startRange)
              ? 0 : 2 * Math.max(0, destination[1] - ty))
            - routeZoneCost * 0.35 - (explorationState ? failedZonePenalty(step) : 0)
            + (explorationState?.attempt > 0
              ? (hashUnit(explorationState.seed, explorationState.attempt, tx, tz) - 0.5) * 1.6 : 0)
          : fresh + 0.3 * distance(start, step) - route.length * 0.12 + (fresh ? pasture * 0.65 : 0) + pastureBonus + progress
            + exposedRock * 0.9 + cave * 1.8 + masonry * 1.4
            // vkKJV5, rO2mL4: favor the new ground a descent reaches. Extra depth can lead straight into a ravine.
            + (preferredGround === 'downhill' && ty < lowestScoutedY ? fresh : 0)
            // SiTyjx: a second climb to the same lookout offers no better view of the woods.
            + (preferredGround === 'timber' && ty > highestScoutedY ? 2 * Math.min(4, ty - start[1]) : 0)
            // 1vS2Qv: when scouting for unseen trees, prefer a route we can walk back up.
            - (preferredGround === 'timber' && route.some((tile, i) =>
              (i ? route[i - 1] : start)[1] - tile[1] > 1) ? searchSteps : 0)
            + (seesAnyBlock(ores, block, step, 4.15) ? 35 : 0)
            + exploreBonus) - routeRepeatCost * 1.5 - 2 * risk - routeShoreCost - horizonRisk(tx, ty, tz)
          + (strongholdFrontier ? frontierScore(step) : 0);
        // 9VfwyN: when two walks tie, take the one farther from the old trail.
        if (score > bestScore || (score === bestScore && gapFromTrail > bestTrailGap)) {
          bestTrailGap = gapFromTrail;
          best = route;
          bestScore = score;
        }
      }
    }
  }
  const [first] = best;
  if (!first) return null;
  plannedRoute?.(best);
  const dx = first[0] - start[0];
  const dz = first[2] - start[2];
  // EmdTmu: keep separate endpoints for elevation changes around lava, so the
  // native walker cannot shortcut a surveyed descent and climb as one segment.
  // k1gA0n: take a checked steep descent separately so the walker can verify the landing.
  const splitAtHeightChange = longDryRoute || surveyedLava || (maxDrop === 3 && checkDropExit
    && best.some((step, i) => (i ? best[i - 1] : start)[1] - step[1] > 1));
  if (splitAtHeightChange && first[1] !== start[1]) return first;
  const length = straightWalkLength(start, best, splitAtHeightChange);
  const end = Math.min(MAX_WALK_SEGMENT, length) - 1;
  const next = best[end];
  // 64c0UR: back away under fire, but leave one block for knockback before a surveyed cliff.
  if (end > 0 && hazards.length && survey?.origin && survey.size && !survey.stats?.unloadedChunks
      && saferHazardStep(hazards, hazardPoint(start), hazardPoint(next))) {
    const [x, y, z] = next;
    const beyond = [x + dx, y - 4, z + dz];
    if (beyond.every((v, i) => v >= survey.origin[i] && v < survey.origin[i] + survey.size[i])
        && ![0, 1, 2, 3, 4].some(drop => hasDrySupport(block(x + dx, y - drop, z + dz)))) return best[end - 1];
  }
  if (smoothFrom && !hazards.length && !stayNear && !targets && !rejectedSteps.size && !explorationState?.failedZones.length) {
    const firstHeightChange = best.findIndex(step => step[1] !== start[1]);
    const levelEnd = firstHeightChange < 0 ? best.length : firstHeightChange;
    const overheadCover = avoidOverheadCover ? hasOverheadCover : undefined;
    for (let index = levelEnd - 1; index >= length; index--) {
      const target = best[index];
      const [x, y, z] = target;
      if (!destination && ICE.test(block(x, y - 1, z))) continue;
      if (distance(start, target) > distance(start, next)
          && clearWalkingLine(block, start, target, smoothFrom, hazardMargins, overheadCover)) return target;
    }
  }
  // 67Nps1: leave one block to slide before turning on ice with open water straight ahead.
  if (length > 1 && length <= MAX_WALK_SEGMENT && length < best.length) {
    const [x, y, z] = next;
    if (ICE.test(block(x, y - 1, z))
        && isWaterColumnBlock(block(x + dx, y - 1, z + dz))) return best[length - 2];
  }
  return next;
}

// Until the ring is observable, give the walk meter a real surveyed stance
// to advance toward. Routes may reuse junctions but must end on new ground.
export function planStrongholdScout(cells, here, visited, rejected, tried, target, { frame, surfaceFix } = {}) {
  if (target && String(target) !== String(here)) {
    const step = dryWaypoint(cells, here, visited, undefined, 'stronghold', rejected, undefined, [target],
      { strongholdFrontier: {} });
    return { target, step };
  }
  const seen = new Set(visited.map(String));
  let next;
  const step = dryWaypoint(cells, here, visited, frame, 'stronghold', rejected, undefined, undefined, {
    strongholdFrontier: { surfaceFix },
    acceptEndpoint: tile => !tried.has(String(tile)) && !seen.has(String(tile)),
    plannedRoute: path => { next = path.at(-1); },
  });
  return { target: next, step };
}

// ef2obI: bearing from a swimmer to the last dry block it stood on; undefined when already there.
export function timberSwimBackYaw(from, [x, , z] = []) {
  if (!from || !Number.isFinite(x) || !Number.isFinite(z)) return undefined;
  const dx = x + 0.5 - from.x;
  const dz = z + 0.5 - from.z;
  return Math.hypot(dx, dz) < 2 ? undefined : Math.atan2(-dx, dz) * 180 / Math.PI;
}
