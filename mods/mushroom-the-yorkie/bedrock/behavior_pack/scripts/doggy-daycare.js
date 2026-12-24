import { GameMode, InvalidEntityError, Player, system, world } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import { startCarry } from "./carry.js";
import { useVestItem } from "./expedition-vest.js";
import { nearbyBlocks } from "./home-blocks.js";
import {
  BATH_ITEMS, CARE_COOLDOWN_TICKS, MAX_ACTIVE_DROPOFFS, NPC_DROPOFF_INTERVAL_TICKS,
  PAWTY_DURATION_TICKS, VIP_CLIENTS, WALK_GOAL_BLOCKS, ZOOMIES_DURATION_TICKS,
  applyCareTask, applyPartnerTeamBonus, applyRankDecay, assignCaretaker, canAcceptDropOff,
  consumeDailyCare, daycareRatingFor, evaluateDaycareStructure, formatJobCard, isInsideDaycare,
  isTeamShift, nextVipClient, parseCaretaker, parseDaycareSite, parseStats, pickDropOffCaretaker,
  revokeCaretaker, shouldPickupClientPup, shouldTriggerPawty, unlockedPerks, unlockedTricks,
} from "./doggy-daycare-logic.js";
import {
  BED, DAYCARE_CLIENT_PROP, EMPTY_BOWL, FLIGHT_MODE, FOOD_BOWL, HOUSE, WATER_BOWL, YORKIE,
  activeCaretakerId, isDaycareClient, storage, waitingForExpeditionSafety,
} from "./yorkie.js";

const PLAYER_STATS_KEY = storage("daycare_stats");
const REALM_STARS_KEY = storage("daycare_realm_stars");
const DAYCARE_SITE_KEY = storage("daycare_site");
const PUP_DAILY_KEY = storage("daycare_daily");
const PUP_CARETAKER_KEY = storage("daycare_caretaker");
const TREAT_ID = storage("yorkie_treat");
const HARNESS_ID = storage("yorkie_harness");
const EQUIP_HARNESS_EVENT = storage("equip_harness");
const ENTER_CLIENT_EVENT = storage("enter_daycare_client");
const CLIENT_SIT_EVENT = storage("client_sit");
const CLIENT_STAND_EVENT = storage("client_stand");
const COAT_PROP = storage("coat");
const CLIENT_COAT_BY_NAME = new Map(VIP_CLIENTS.map((c) => [c.name, c.coat]));
const VEST_ITEMS = new Set([
  storage("padded_vest"),
  storage("plated_vest"),
  "minecraft:leather",
  "minecraft:armadillo_scute",
  "minecraft:shears",
]);
const FOOD_HEAL_AMOUNTS = new Map([
  ["minecraft:beetroot", 1], ["minecraft:chicken", 1], ["minecraft:cod", 1], ["minecraft:cookie", 1],
  ["minecraft:dried_kelp", 1], ["minecraft:glow_berries", 1], ["minecraft:melon_slice", 1],
  ["minecraft:mutton", 1], ["minecraft:poisonous_potato", 1], ["minecraft:potato", 1],
  ["minecraft:pufferfish", 1], ["minecraft:salmon", 1], ["minecraft:spider_eye", 1],
  ["minecraft:sweet_berries", 1], ["minecraft:tropical_fish", 1],
  ["minecraft:beef", 1.5], ["minecraft:carrot", 1.5], ["minecraft:porkchop", 1.5], ["minecraft:rabbit", 1.5],
  ["minecraft:apple", 2], ["minecraft:chorus_fruit", 2], ["minecraft:enchanted_golden_apple", 2],
  ["minecraft:golden_apple", 2], ["minecraft:rotten_flesh", 2],
  ["minecraft:baked_potato", 2.5], ["minecraft:bread", 2.5], ["minecraft:cooked_cod", 2.5], ["minecraft:cooked_rabbit", 2.5],
  ["minecraft:beetroot_soup", 3], ["minecraft:cooked_chicken", 3], ["minecraft:cooked_mutton", 3],
  ["minecraft:cooked_salmon", 3], ["minecraft:golden_carrot", 3], ["minecraft:honey_bottle", 3],
  ["minecraft:mushroom_stew", 3], ["minecraft:suspicious_stew", 3],
  ["minecraft:cooked_beef", 4], ["minecraft:cooked_porkchop", 4], ["minecraft:pumpkin_pie", 4], ["minecraft:rabbit_stew", 4],
]);
const LOOP_INTERVAL = 10;
const FOLLOW_INTERVAL = 3;
const VIP_VISIT_TICKS = 3600; // 3 minutes
const GRAND_PAWTY_COOLDOWN_TICKS = 1200; // 1 minute

const DAILY_LIMIT_MESSAGES = {
  bath: "Mushroom is already squeaky clean today! Try again tomorrow or care for another pup.",
  walk: "Mushroom's little legs already had 3 walks today! Try again tomorrow.",
  train: "Mushroom already trained 3 tricks today! Practice more tomorrow.",
};

const lastCareByPup = new Map();
const cooldowns = new Map();
const walkTrackers = new Map();
const activeZoomies = new Map();
const trickCursor = new Map();
const activeVips = new Map(); // entityId -> { name, npcName, review, caretakerId, caretakerName, expiresAt, reviewed }
let pawtyUntilTick = 0;
let nextGrandPawtyTick = 0;
let nextNpcDropOffTick = 600;
let lastFullTurnAwayTick = -10000;

function readPlayerStats(player, { applyDecay = true } = {}) {
  const raw = parseStats(player.getDynamicProperty(PLAYER_STATS_KEY));
  if (!applyDecay) return raw;
  const decayed = applyRankDecay(raw, world.getDay());
  if (decayed.lostStars > 0) {
    writePlayerStats(player, decayed.stats);
    const note = decayed.demotedTo
      ? `Mushroom missed you! Your Daycare rank slipped to ${decayed.demotedTo} (-${decayed.lostStars} Paw Stars). Care for him today to climb back up!`
      : `Mushroom missed you! Your Paw Stars slipped by ${decayed.lostStars}. Care for him today to keep your rank!`;
    player.sendMessage(`[Doggy Daycare] ${note}`);
  }
  return decayed.stats;
}

function writePlayerStats(player, stats) {
  player.setDynamicProperty(PLAYER_STATS_KEY, JSON.stringify(stats));
}

function readRealmStars() {
  const value = world.getDynamicProperty(REALM_STARS_KEY);
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function readDaycareSite() {
  return parseDaycareSite(world.getDynamicProperty(DAYCARE_SITE_KEY));
}

function writeDaycareSite(site) {
  world.setDynamicProperty(DAYCARE_SITE_KEY, JSON.stringify(site));
}

function readPupCaretaker(pup) {
  const raw = pup.getDynamicProperty(PUP_CARETAKER_KEY);
  if (typeof raw !== "string" || !raw) return undefined;
  const parsed = parseCaretaker(raw, world.getDay());
  if (!parsed) {
    pup.setDynamicProperty(PUP_CARETAKER_KEY, "");
    try {
      const prev = JSON.parse(raw);
      if (prev?.ownerName && prev?.caretakerName) {
        world.sendMessage(`[Doggy Daycare] ${prev.caretakerName}'s 1-day shift ended — Mushroom is back with ${prev.ownerName}!`);
      }
    } catch {}
  }
  return parsed;
}

function safeParticle(dimension, id, location) {
  try {
    dimension.spawnParticle(id, location);
  } catch {
    // Ignore particle spawn in unloaded chunks or unsupported particle IDs.
  }
}

function burstParticles(pup, particleId, count = 6, height = 0.6) {
  const { x, y, z } = pup.location;
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count;
    const radius = 0.45;
    safeParticle(pup.dimension, particleId, {
      x: x + Math.cos(angle) * radius,
      y: y + height + (i % 2) * 0.2,
      z: z + Math.sin(angle) * radius,
    });
  }
}

function startZoomies(pup, duration = ZOOMIES_DURATION_TICKS, aura = false) {
  activeZoomies.set(pup.id, { until: system.currentTick + duration, aura, phase: 0 });
}

function triggerPawty(message) {
  pawtyUntilTick = system.currentTick + PAWTY_DURATION_TICKS;
  world.sendMessage(message);
  for (const p of world.getAllPlayers()) {
    p.dimension.playSound("random.levelup", p.location, { volume: 0.9, pitch: 1.5 });
  }
}

function celebrateUnlocks(player, outcome) {
  if (outcome.promotedTo) {
    world.sendMessage(`[Doggy Daycare] ${player.name} was promoted to ${outcome.promotedTo}!`);
    player.dimension.playSound("random.levelup", player.location, { volume: 0.8, pitch: 1.2 });
    safeParticle(player.dimension, "minecraft:totem_particle", {
      x: player.location.x, y: player.location.y + 1.2, z: player.location.z,
    });
  }
  for (const perk of outcome.newPerks) {
    world.sendMessage(`[Doggy Daycare] ${player.name} unlocked ${perk.label}!`);
    player.dimension.playSound("note.chime", player.location, { volume: 0.9, pitch: 1.4 });
  }
}

function creditDaycareSite(pup) {
  const site = readDaycareSite();
  if (!site || !isInsideDaycare(site, pup.dimension.id, pup.location)) return;
  const beforeRating = daycareRatingFor(site.shifts).stars;
  const nextSite = { ...site, shifts: site.shifts + 1 };
  writeDaycareSite(nextSite);
  const afterRating = daycareRatingFor(nextSite.shifts);
  if (afterRating.stars > beforeRating) {
    world.sendMessage(
      `[Doggy Daycare] Your Certified Doggy Daycare leveled up to ${afterRating.stars}-Star Rating! Unlocked: ${afterRating.perk}!`,
    );
    for (const p of world.getAllPlayers()) {
      p.dimension.playSound("random.levelup", p.location, { volume: 0.9, pitch: 1.35 });
    }
  }
}

function recordCare(player, pup, task, label) {
  const now = system.currentTick;
  const cdKey = `${pup.id}:${task}`;
  if (now < (cooldowns.get(cdKey) ?? 0)) return false;

  const today = world.getDay();
  const daily = consumeDailyCare(pup.getDynamicProperty(PUP_DAILY_KEY), task, today);
  if (!daily.allowed) {
    cooldowns.set(cdKey, now + CARE_COOLDOWN_TICKS);
    player.onScreenDisplay.setActionBar(DAILY_LIMIT_MESSAGES[task] ?? "Mushroom already did that today!");
    return false;
  }
  pup.setDynamicProperty(PUP_DAILY_KEY, JSON.stringify(daily.log));
  cooldowns.set(cdKey, now + CARE_COOLDOWN_TICKS);

  const vip = activeVips.get(pup.id);
  const vipBonus = Boolean(vip && !vip.reviewed);
  const previous = lastCareByPup.get(pup.id);
  const teamShift = isTeamShift(previous, player.id, now);
  lastCareByPup.set(pup.id, { playerId: player.id, playerName: player.name, tick: now });

  const outcome = applyCareTask(readPlayerStats(player), task, { teamShift, vipBonus, currentDay: today });
  writePlayerStats(player, outcome.stats);

  let addedRealmStars = outcome.earned;
  if (teamShift) {
    const partner = world.getAllPlayers().find((p) => p.id === previous.playerId && p.isValid);
    if (partner) {
      const partnerOutcome = applyPartnerTeamBonus(readPlayerStats(partner), today);
      writePlayerStats(partner, partnerOutcome.stats);
      addedRealmStars += partnerOutcome.earned;
      celebrateUnlocks(partner, partnerOutcome);
    }
    world.sendMessage(
      `[Doggy Daycare] Team Shift! ${player.name} & ${previous.playerName} cared for Mushroom together! (+2 Paw Stars each!)`,
    );
    burstParticles(pup, "minecraft:heart_particle", 8, 0.8);
  } else {
    player.onScreenDisplay.setActionBar(`${label} (+${outcome.earned} Paw Star${outcome.earned === 1 ? "" : "s"} · ${outcome.stats.stars} total)`);
  }

  if (vipBonus && vip) {
    vip.reviewed = true;
    world.sendMessage(`[Doggy Daycare Review from ${vip.npcName}] ${vip.review}`);
    burstParticles(pup, "minecraft:totem_particle", 8, 0.9);
  }

  celebrateUnlocks(player, outcome);
  creditDaycareSite(pup);

  const beforeRealm = readRealmStars();
  const afterRealm = beforeRealm + addedRealmStars;
  world.setDynamicProperty(REALM_STARS_KEY, afterRealm);
  if (shouldTriggerPawty(beforeRealm, afterRealm)) {
    triggerPawty(`[Doggy Daycare] PAW-TY TIME! The Daycare hit ${afterRealm} Paw Stars together! Every pup is celebrating!`);
  }
  return outcome.stats;
}

export function performTrick(player, pup, forcedTrick) {
  const stats = readPlayerStats(player);
  const available = unlockedTricks(stats);
  const idx = (trickCursor.get(player.id) ?? 0) % available.length;
  const trick = forcedTrick ?? available[idx];
  trickCursor.set(player.id, idx + 1);

  const perks = new Set(unlockedPerks(stats).map((p) => p.id));
  if (trick.id === "spin") {
    const rot = pup.getRotation();
    pup.setRotation({ x: rot.x, y: (rot.y + 180) % 360 });
    pup.dimension.playSound("mob.wolf.bark", pup.location, { volume: 0.7, pitch: 1.5 });
    burstParticles(pup, "minecraft:heart_particle", 6, 0.7);
  } else if (trick.id === "hop") {
    try { pup.applyImpulse({ x: 0, y: 0.32, z: 0 }); } catch {}
    pup.dimension.playSound("mob.wolf.bark", pup.location, { volume: 0.7, pitch: 1.65 });
    burstParticles(pup, "minecraft:happy_villager", 6, 0.6);
  } else if (trick.id === "zoomies") {
    const duration = perks.has("explorer_zoomies") ? ZOOMIES_DURATION_TICKS + 40 : ZOOMIES_DURATION_TICKS;
    startZoomies(pup, duration, perks.has("bubble_aura"));
    pup.dimension.playSound("mob.wolf.bark", pup.location, { volume: 0.8, pitch: 1.7 });
  } else if (trick.id === "disco") {
    startZoomies(pup, ZOOMIES_DURATION_TICKS, true);
    pup.dimension.playSound("note.chime", pup.location, { volume: 0.9, pitch: 1.3 });
    burstParticles(pup, "minecraft:note_particle", 8, 0.9);
  }
  return trick;
}

function handleBubbleBath(player, pup) {
  const stats = recordCare(player, pup, "bath", "Bubble Bath! Mushroom did a wet shake & zoomies!");
  if (!stats) {
    pup.dimension.playSound("mob.wolf.bark", pup.location, { volume: 0.5, pitch: 1.4 });
    return;
  }
  pup.dimension.playSound("random.splash", pup.location, { volume: 0.8, pitch: 1.2 });
  burstParticles(pup, "minecraft:water_splash_particle", 10, 0.5);
  burstParticles(pup, "minecraft:heart_particle", 5, 0.9);
  const perks = new Set(unlockedPerks(stats).map((p) => p.id));
  system.runTimeout(() => {
    if (!pup.isValid) return;
    pup.dimension.playSound("mob.wolf.shake", pup.location, { volume: 0.9, pitch: 1.3 });
    burstParticles(pup, "minecraft:water_splash_particle", 8, 0.6);
    startZoomies(pup, perks.has("explorer_zoomies") ? ZOOMIES_DURATION_TICKS + 40 : ZOOMIES_DURATION_TICKS, perks.has("bubble_aura"));
  }, 16);
}

function handleTreatTraining(player, pup) {
  const trick = performTrick(player, pup);
  recordCare(player, pup, "train", `Trick Trained: ${trick.label}!`);
}

function certifyDaycareAt(player) {
  const dim = player.dimension;
  const loc = player.location;
  const bedsAndHouses = nearbyBlocks(dim, loc, 10, [HOUSE, BED]).length;
  const bowls = nearbyBlocks(dim, loc, 10, [EMPTY_BOWL, FOOD_BOWL, WATER_BOWL]).length;
  const pups = dim.getEntities({ type: YORKIE, location: loc, maxDistance: 10 })
    .filter((e) => e.isValid && Boolean(e.getComponent("minecraft:is_tamed"))).length;

  const check = evaluateDaycareStructure({ bedsAndHouses, bowls, pups });
  if (!check.qualified) {
    player.sendMessage(`[Doggy Daycare] Almost ready to certify! Still need: ${check.missing.join(", ")}.`);
    player.dimension.playSound("note.bass", loc, { volume: 0.7, pitch: 0.9 });
    return;
  }
  const existing = readDaycareSite();
  const site = {
    x: Math.floor(loc.x),
    y: Math.floor(loc.y),
    z: Math.floor(loc.z),
    dimension: dim.id,
    ownerName: player.name,
    shifts: existing?.shifts ?? 0,
    vipCount: existing?.vipCount ?? 0,
  };
  writeDaycareSite(site);
  nextNpcDropOffTick = system.currentTick + 400; // First NPC drop-off arrives ~20s after opening!
  world.sendMessage(`[Doggy Daycare] ${player.name} officially certified a Doggy Daycare at (${site.x}, ${site.y}, ${site.z})! Stay inside and NPCs will drop off their Mushrooms for you to babysit!`);
  dim.playSound("random.levelup", loc, { volume: 0.9, pitch: 1.3 });
  safeParticle(dim, "minecraft:totem_particle", { x: loc.x, y: loc.y + 1.2, z: loc.z });
}

function liveClientPups() {
  try {
    return world.getDimension("overworld").getEntities({ type: YORKIE })
      .filter((p) => p.isValid && isDaycareClient(p));
  } catch {
    return [];
  }
}

function spawnNpcDropOff(site, babysitter) {
  if (!babysitter?.isValid) return { ok: false, reason: "invalid" };
  const gate = canAcceptDropOff({
    activeClientCount: liveClientPups().length,
    maxClients: MAX_ACTIVE_DROPOFFS,
    timeOfDay: world.getTimeOfDay(),
  });
  if (!gate.allowed) return { ok: false, reason: gate.reason };
  const vip = nextVipClient(site.vipCount);
  writeDaycareSite({ ...site, vipCount: site.vipCount + 1 });
  const dim = babysitter.dimension;
  const spawnLoc = {
    x: babysitter.location.x + 2,
    y: babysitter.location.y,
    z: babysitter.location.z + 2,
  };
  try {
    const pup = dim.spawnEntity(YORKIE, spawnLoc);
    pup.nameTag = `${vip.name} (${babysitter.name}'s Client)`;
    pup.setDynamicProperty(DAYCARE_CLIENT_PROP, true);
    pup.setDynamicProperty(PUP_CARETAKER_KEY, JSON.stringify({
      ownerId: "npc",
      ownerName: vip.npcName,
      caretakerId: babysitter.id,
      caretakerName: babysitter.name,
      assignedDay: world.getDay(),
      expiresDay: world.getDay() + 1,
    }));
    try {
      pup.triggerEvent(ENTER_CLIENT_EVENT);
      pup.setProperty(COAT_PROP, vip.coat || "cream");
    } catch {}
    let npc;
    try {
      npc = dim.spawnEntity("minecraft:villager_v2", { x: spawnLoc.x + 1, y: spawnLoc.y, z: spawnLoc.z });
      npc.nameTag = `${vip.npcName} (Pet Owner)`;
      const leash = pup.getComponent("minecraft:leashable");
      if (leash) leash.leashTo(npc);
    } catch {
      npc = undefined;
    }

    activeVips.set(pup.id, {
      name: vip.name,
      npcName: vip.npcName,
      review: vip.review,
      caretakerId: babysitter.id,
      caretakerName: babysitter.name,
      expiresAt: system.currentTick + VIP_VISIT_TICKS,
      reviewed: false,
    });

    world.sendMessage(
      `[Doggy Daycare] ${vip.npcName} walked in with ${vip.name} on a lead! "Hi ${babysitter.name}, can you babysit ${vip.name} for me?"`,
    );
    burstParticles(pup, "minecraft:heart_particle", 8, 0.8);
    dim.playSound("mob.wolf.bark", pup.location, { volume: 0.8, pitch: 1.5 });

    // After 4 seconds, the NPC unleashes their Mushroom to the babysitter and heads out for errands.
    if (npc) {
      system.runTimeout(() => {
        try {
          if (pup.isValid) pup.getComponent("minecraft:leashable")?.unleash();
          if (npc.isValid) {
            safeParticle(dim, "minecraft:happy_villager", { x: npc.location.x, y: npc.location.y + 1.5, z: npc.location.z });
            npc.remove();
          }
        } catch {}
      }, 80);
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "error" };
  }
}

function guidePupTowardCaretaker(pup, caretakerPlayer) {
  if (!caretakerPlayer?.isValid || caretakerPlayer.dimension.id !== pup.dimension.id) return;
  if (pup.getProperty(storage("ordered_sit")) || pup.getComponent("minecraft:leashable")?.isLeashed) return;
  const dx = caretakerPlayer.location.x - pup.location.x;
  const dy = caretakerPlayer.location.y - pup.location.y;
  const dz = caretakerPlayer.location.z - pup.location.z;
  const horiz = Math.hypot(dx, dz);
  if (horiz < 2.2 || horiz > 26 || Math.abs(dy) > 5) return;
  const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
  const speed = Math.min(0.32, 0.18 + horiz * 0.015);
  try {
    pup.setRotation({ x: 0, y: yaw });
    pup.applyImpulse({
      x: (dx / horiz) * speed,
      y: dy > 0.4 ? 0.30 : 0.04,
      z: (dz / horiz) * speed,
    });
  } catch {}
}

function tickCaretakerFollow() {
  const players = world.getAllPlayers().filter((p) => p.isValid);
  if (!players.length) return;
  const playerById = new Map(players.map((p) => [p.id, p]));
  let pups = [];
  try {
    pups = world.getDimension("overworld").getEntities({ type: YORKIE });
  } catch {
    return;
  }
  for (const pup of pups) {
    if (!pup.isValid || waitingForExpeditionSafety(pup) || activeZoomies.has(pup.id)) continue;
    if (pup.getProperty(storage("fetch_busy")) || pup.getProperty(storage("fetch_seeking"))) continue;
    if (pup.getProperty(storage("home_goal")) !== "idle" || pup.getProperty(FLIGHT_MODE) !== "ground") continue;
    if (pup.getComponent("minecraft:riding")) continue;
    const vip = activeVips.get(pup.id);
    const caretaker = vip ? { caretakerId: vip.caretakerId } : readPupCaretaker(pup);
    if (caretaker) {
      guidePupTowardCaretaker(pup, playerById.get(caretaker.caretakerId));
    }
  }
}

function readRawCaretakerRecord(pup) {
  try {
    const raw = pup.getDynamicProperty(PUP_CARETAKER_KEY);
    if (typeof raw === "string" && raw) return JSON.parse(raw);
  } catch {}
  return undefined;
}

function pickupClientPup(pup, reason) {
  const vip = activeVips.get(pup.id);
  activeVips.delete(pup.id);
  const record = readRawCaretakerRecord(pup);
  const pupName = vip?.name ?? (pup.nameTag || "Client pup").split(" (")[0];
  const npcName = vip?.npcName ?? record?.ownerName ?? "A pet owner";
  const caretakerName = vip?.caretakerName ?? record?.caretakerName;
  const suffix = reason === "sunset" ? " before nightfall" : "";
  const thanks = caretakerName ? ` Thanks for babysitting, ${caretakerName}!` : " Thanks for babysitting!";
  try {
    pup.getComponent("minecraft:leashable")?.unleash();
    burstParticles(pup, "minecraft:heart_particle", 6, 0.7);
    pup.dimension.playSound("mob.wolf.bark", pup.location, { volume: 0.7, pitch: 1.5 });
    world.sendMessage(`[Doggy Daycare] ${npcName} came back to pick up ${pupName}${suffix}!${thanks}`);
    pup.remove();
  } catch {}
}

function tickDaycare() {
  const now = system.currentTick;
  const timeOfDay = world.getTimeOfDay();
  const currentDay = world.getDay();
  const pawtyActive = now < pawtyUntilTick;
  const site = readDaycareSite();
  const siteRating = site ? daycareRatingFor(site.shifts).stars : 0;
  const players = world.getAllPlayers().filter((p) => p.isValid);

  const overworld = world.getDimension("overworld");
  let pups = [];
  try {
    pups = overworld.getEntities({ type: YORKIE });
  } catch {
    return;
  }

  // 1. Pick up visiting client pups when their visit ends, at sunset before night, or on a new day
  // (Checks ALL live client pups so leftovers from Realm restarts/reloads always get picked up!)
  let activeClientCount = 0;
  for (const pup of pups) {
    if (!pup.isValid || !isDaycareClient(pup)) continue;
    const vip = activeVips.get(pup.id);
    const record = readRawCaretakerRecord(pup);
    const check = shouldPickupClientPup({
      timeOfDay,
      assignedDay: record?.assignedDay,
      currentDay,
      nowTick: now,
      expiresAt: vip?.expiresAt,
    });
    if (check.pickup) {
      pickupClientPup(pup, check.reason);
      continue;
    }
    activeClientCount++;
  }
  // Clean up any stale in-memory entries whose entity unloaded or died
  for (const id of activeVips.keys()) {
    const entity = world.getEntity(id);
    if (!entity?.isValid) activeVips.delete(id);
  }

  // 2. Certified Daycare ambiance + daytime-only NPC drop-offs (max 2 clients; turn away when full!)
  if (site) {
    if (now % 30 === 0) {
      try {
        const dim = world.getDimension(site.dimension);
        const particle = siteRating >= 4 ? "minecraft:totem_particle" : "minecraft:happy_villager";
        safeParticle(dim, particle, { x: site.x + 0.5, y: site.y + 1.4, z: site.z + 0.5 });
      } catch {}
    }
    if (now >= nextNpcDropOffTick) {
      const inside = players.filter((p) => isInsideDaycare(site, p.dimension.id, p.location));
      if (inside.length > 0) {
        const gate = canAcceptDropOff({ activeClientCount, maxClients: MAX_ACTIVE_DROPOFFS, timeOfDay });
        if (gate.allowed) {
          const chosen = pickDropOffCaretaker(inside, Math.random());
          if (chosen && spawnNpcDropOff(site, chosen).ok) {
            nextNpcDropOffTick = now + NPC_DROPOFF_INTERVAL_TICKS;
          }
        } else if (gate.reason === "full") {
          if (now - lastFullTurnAwayTick >= NPC_DROPOFF_INTERVAL_TICKS) {
            lastFullTurnAwayTick = now;
            world.sendMessage(`[Doggy Daycare] Daycare is full (${activeClientCount}/${MAX_ACTIVE_DROPOFFS} client pups)! Turning new drop-offs away until pickup.`);
          }
          nextNpcDropOffTick = now + 600;
        } else {
          // Daycare is closed for the evening/night — check again in 30s
          nextNpcDropOffTick = now + 600;
        }
      } else {
        // Nobody inside right now — check again in 15 seconds without spawning anything.
        nextNpcDropOffTick = now + 300;
      }
    }
  }

  for (const pup of pups) {
    if (!pup.isValid || waitingForExpeditionSafety(pup)) continue;
    const vip = activeVips.get(pup.id);
    const client = isDaycareClient(pup);
    if (client && (!pup.getProperty(storage("wearing_harness")) || pup.getProperty(COAT_PROP) === "mushroom")) {
      try {
        pup.setDynamicProperty(DAYCARE_CLIENT_PROP, true);
        pup.triggerEvent(ENTER_CLIENT_EVENT);
        const clientName = (pup.nameTag || "").split(" (")[0];
        pup.setProperty(COAT_PROP, CLIENT_COAT_BY_NAME.get(clientName) ?? "cream");
      } catch {}
    }
    const tamed = pup.getComponent("minecraft:is_tamed");
    if (!tamed && !vip && !client) continue;

    // 3. Track Walkies while on a lead
    const leash = pup.getComponent("minecraft:leashable");
    const holder = leash?.isLeashed ? leash.leashHolder : undefined;
    if (holder instanceof Player && holder.isValid) {
      const key = `${holder.id}:${pup.id}`;
      const loc = pup.location;
      const tracker = walkTrackers.get(key) ?? { x: loc.x, z: loc.z, dist: 0 };
      const step = Math.hypot(loc.x - tracker.x, loc.z - tracker.z);
      if (step > 0.2 && step < 12) {
        tracker.dist += step;
        tracker.x = loc.x;
        tracker.z = loc.z;
      }
      if (tracker.dist >= WALK_GOAL_BLOCKS) {
        tracker.dist = 0;
        burstParticles(pup, "minecraft:happy_villager", 6, 0.7);
        pup.dimension.playSound("mob.wolf.bark", pup.location, { volume: 0.7, pitch: 1.45 });
        recordCare(holder, pup, "walk", "Walkies Complete! Mushroom loved the walk!");
      }
      walkTrackers.set(key, tracker);
    }

    // 5. Post-bath / trick zoomies + 2★ Happy Pup Chorus + Paw-ty celebrations
    const zoom = activeZoomies.get(pup.id);
    if (zoom && now < zoom.until) {
      zoom.phase += 1;
      const angle = zoom.phase * 1.1;
      try {
        pup.setRotation({ x: 0, y: (angle * 180) / Math.PI });
        pup.applyImpulse({ x: Math.cos(angle) * 0.14, y: zoom.phase % 2 === 0 ? 0.12 : 0, z: Math.sin(angle) * 0.14 });
      } catch {}
      burstParticles(pup, zoom.aura ? "minecraft:water_splash_particle" : "minecraft:happy_villager", 3, 0.5);
    } else if (zoom) {
      activeZoomies.delete(pup.id);
    }

    if (site && siteRating >= 2 && now % 60 === 0 && isInsideDaycare(site, pup.dimension.id, pup.location)) {
      burstParticles(pup, "minecraft:heart_particle", 2, 0.7);
    }

    if (pawtyActive) {
      burstParticles(pup, now % 20 === 0 ? "minecraft:note_particle" : "minecraft:heart_particle", 4, 0.8);
      if (now % 20 === 0) {
        try { pup.applyImpulse({ x: 0, y: 0.22, z: 0 }); } catch {}
      }
    }
  }
}

async function openCaretakerPicker(owner, pup) {
  const tamed = pup.getComponent("minecraft:is_tamed");
  const trueOwner = tamed?.tamedToPlayer;
  if (!trueOwner || trueOwner.id !== owner.id) {
    owner.onScreenDisplay.setActionBar("Only Mushroom's owner can assign a caretaker.");
    return;
  }
  const friends = world.getAllPlayers().filter((p) => p.isValid && p.id !== owner.id);
  if (!friends.length) {
    owner.onScreenDisplay.setActionBar("No other players are online to babysit Mushroom right now.");
    return;
  }
  const form = new ActionFormData()
    .title("Pick a 1-Day Caretaker")
    .body("Choose a friend to babysit Mushroom for 1 Minecraft day! Mushroom will follow them until tomorrow or until you pick him back up.");
  for (const friend of friends) form.button(friend.name);
  form.button("Cancel");
  const res = await form.show(owner);
  if (res.canceled || res.selection >= friends.length) return;
  const chosen = friends[res.selection];
  const assigned = assignCaretaker({
    actorId: owner.id,
    ownerId: trueOwner.id,
    ownerName: owner.name,
    caretakerId: chosen.id,
    caretakerName: chosen.name,
    currentDay: world.getDay(),
  });
  if (!assigned.ok) {
    owner.onScreenDisplay.setActionBar(assigned.reason);
    return;
  }
  pup.setDynamicProperty(PUP_CARETAKER_KEY, JSON.stringify(assigned.record));
  world.sendMessage(`[Doggy Daycare] ${owner.name} left Mushroom with ${chosen.name} for 1 day of Doggy Daycare!`);
  burstParticles(pup, "minecraft:heart_particle", 6, 0.8);
}

export async function openDaycareCard(player, nearbyPup) {
  const stats = readPlayerStats(player);
  const realmStars = readRealmStars();
  const site = readDaycareSite();
  const rating = site ? daycareRatingFor(site.shifts).stars : 0;
  const inside = Boolean(site && isInsideDaycare(site, player.dimension.id, player.location));
  const caretaker = nearbyPup?.isValid ? readPupCaretaker(nearbyPup) : undefined;
  const isOwnerOfPup = Boolean(nearbyPup?.isValid && nearbyPup.getComponent("minecraft:is_tamed")?.tamedToPlayer?.id === player.id);

  const leaderboard = world.getAllPlayers()
    .filter((p) => p.isValid)
    .map((p) => ({ name: p.name, stars: readPlayerStats(p, { applyDecay: false }).stars }))
    .sort((a, b) => b.stars - a.stars);

  const actions = [];
  const form = new ActionFormData()
    .title("Doggy Daycare Job Card")
    .body(formatJobCard(player.name, stats, realmStars, leaderboard, site, caretaker));

  if (nearbyPup) {
    actions.push("trick");
    form.button("Show Off a Trick!");
  }
  if (isOwnerOfPup && !caretaker) {
    actions.push("assign_caretaker");
    form.button("Drop Off Mushroom with a Friend (1 Day)");
  } else if (isOwnerOfPup && caretaker) {
    actions.push("revoke_caretaker");
    form.button(`Pick Up Mushroom from ${caretaker.caretakerName}`);
  }
  actions.push("certify");
  form.button(site ? "Move/Re-Certify Doggy Daycare Here" : "Certify This Building as Doggy Daycare!");
  if (inside && rating >= 3) {
    actions.push("vip");
    form.button("Invite VIP Client Pup Now!");
  }
  if (inside && rating >= 5) {
    actions.push("pawty");
    form.button("Start Grand Paw-ty!");
  }
  actions.push("done");
  form.button("Done");

  const response = await form.show(player);
  if (response.canceled) return;
  const chosen = actions[response.selection];
  if (chosen === "trick" && nearbyPup?.isValid) {
    const trick = performTrick(player, nearbyPup);
    player.onScreenDisplay.setActionBar(`Mushroom showed off: ${trick.label}!`);
  } else if (chosen === "assign_caretaker" && nearbyPup?.isValid) {
    await openCaretakerPicker(player, nearbyPup);
  } else if (chosen === "revoke_caretaker" && nearbyPup?.isValid) {
    const ownerId = nearbyPup.getComponent("minecraft:is_tamed")?.tamedToPlayer?.id;
    const result = revokeCaretaker({ actorId: player.id, ownerId });
    if (result.ok) {
      nearbyPup.setDynamicProperty(PUP_CARETAKER_KEY, "");
      world.sendMessage(`[Doggy Daycare] ${player.name} picked up Mushroom from ${caretaker?.caretakerName ?? "daycare"}!`);
    }
  } else if (chosen === "certify") {
    certifyDaycareAt(player);
  } else if (chosen === "vip" && site) {
    const res = spawnNpcDropOff(site, player);
    if (!res.ok) {
      player.onScreenDisplay.setActionBar(
        res.reason === "closed"
          ? "Daycare is closed for the evening/night! New clients arrive at sunrise."
          : `Daycare is full (${MAX_ACTIVE_DROPOFFS}/${MAX_ACTIVE_DROPOFFS} client pups)! Care for them until pickup.`,
      );
    }
  } else if (chosen === "pawty") {
    if (system.currentTick < nextGrandPawtyTick) {
      player.onScreenDisplay.setActionBar("Grand Paw-ty is recharging — wait a moment!");
    } else {
      nextGrandPawtyTick = system.currentTick + GRAND_PAWTY_COOLDOWN_TICKS;
      triggerPawty(`[Doggy Daycare] ${player.name} started a 5-Star GRAND PAW-TY! Every pup is dancing!`);
    }
  }
}

function feedClientPup(player, pup, healAmount, slot) {
  if (!player.isValid || !pup.isValid) return;
  const health = pup.getComponent("minecraft:health");
  if (health && health.currentValue > 0) {
    health.setCurrentValue(Math.min(health.effectiveMax, health.currentValue + healAmount));
  }
  pup.dimension.playSound("random.eat", pup.location, { volume: 0.45 });
  burstParticles(pup, "minecraft:heart_particle", 4, 0.7);
  if (player.getGameMode() !== GameMode.Creative && typeof slot === "number") {
    const inv = player.getComponent("minecraft:inventory")?.container;
    const stack = inv?.getItem(slot);
    if (stack) {
      if (stack.amount <= 1) inv.setItem(slot, undefined);
      else {
        stack.amount--;
        inv.setItem(slot, stack);
      }
    }
  }
}

export function installDoggyDaycare() {
  // Full interaction parity for visiting NPC client pups & temporarily handed-off pups:
  // Sit/Stand, Pick Up & Carry, Yorkie Treats, Foods, Vests, Harness (Lead works natively via harnessed group).
  world.beforeEvents.playerInteractWithEntity.subscribe((event) => {
    const { player, target, itemStack } = event;
    if (!player?.isValid || !target?.isValid || target.typeId !== YORKIE) return;
    const clientPup = isDaycareClient(target) || activeVips.has(target.id);
    const isTempCaretaker = !clientPup
      && activeCaretakerId(target) === player.id
      && target.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== player.id;
    const itemId = itemStack?.typeId;
    const slot = player.selectedSlotIndex;

    // Bubble bath works identically on both your own Mushroom and visiting client pups (and cancels water bucket spill!)
    if (itemId && BATH_ITEMS.has(itemId) && (target.getComponent("minecraft:is_tamed") || clientPup)) {
      event.cancel = true;
      system.run(() => {
        if (player.isValid && target.isValid) handleBubbleBath(player, target);
      });
      return;
    }

    if (!clientPup && !isTempCaretaker) return;

    if (!itemId) {
      event.cancel = true;
      system.run(() => {
        if (!player.isValid || !target.isValid) return;
        const sitting = Boolean(target.getProperty(storage("ordered_sit")));
        if (sitting && player.isSneaking) {
          startCarry(player, target);
          return;
        }
        if (clientPup) {
          const nextSit = !sitting;
          target.triggerEvent(nextSit ? CLIENT_SIT_EVENT : CLIENT_STAND_EVENT);
          target.dimension.playSound("mob.wolf.bark", target.location, { volume: 0.55, pitch: nextSit ? 1.3 : 1.55 });
          const pupName = (target.nameTag || "Client pup").split(" (")[0];
          player.onScreenDisplay.setActionBar(nextSit ? `${pupName} sat down!` : `${pupName} stood up!`);
        }
      });
      return;
    }

    if (itemId === TREAT_ID) {
      event.cancel = true;
      system.run(() => {
        if (!player.isValid || !target.isValid) return;
        feedClientPup(player, target, 3, slot);
        handleTreatTraining(player, target);
      });
      return;
    }

    if (FOOD_HEAL_AMOUNTS.has(itemId)) {
      event.cancel = true;
      const healAmount = FOOD_HEAL_AMOUNTS.get(itemId);
      system.run(() => feedClientPup(player, target, healAmount, slot));
      return;
    }

    if (VEST_ITEMS.has(itemId)) {
      event.cancel = true;
      system.run(() => {
        if (player.isValid && target.isValid) useVestItem(target, player, itemId, slot);
      });
      return;
    }

    if (itemId === HARNESS_ID) {
      event.cancel = true;
      system.run(() => {
        if (target.isValid && !target.getProperty(storage("wearing_harness"))) {
          target.triggerEvent(EQUIP_HARNESS_EVENT);
        }
      });
    }
  });

  world.afterEvents.playerInteractWithEntity.subscribe(({ player, target, itemStack }) => {
    if (!player?.isValid || !target?.isValid || target.typeId !== YORKIE) return;
    if (waitingForExpeditionSafety(target)) return;
    const isClient = isDaycareClient(target) || activeVips.has(target.id);
    if (!target.getComponent("minecraft:is_tamed") && !isClient) return;
    const itemId = itemStack?.typeId;
    if (!itemId) return;

    if (itemId === TREAT_ID && !isClient && player.isSneaking) {
      handleTreatTraining(player, target);
    }
  });
}

export function startDoggyDaycare() {
  system.runInterval(() => {
    try {
      tickDaycare();
    } catch (error) {
      if (!(error instanceof InvalidEntityError)) console.warn(`Doggy Daycare: ${error}`);
    }
  }, LOOP_INTERVAL);
  system.runInterval(() => {
    try {
      tickCaretakerFollow();
    } catch (error) {
      if (!(error instanceof InvalidEntityError)) console.warn(`Doggy Daycare follow: ${error}`);
    }
  }, FOLLOW_INTERVAL);
}
