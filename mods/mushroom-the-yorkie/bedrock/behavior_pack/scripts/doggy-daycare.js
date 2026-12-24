import { InvalidEntityError, Player, system, world } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import {
  BATH_ITEMS, CARE_COOLDOWN_TICKS, PAWTY_DURATION_TICKS, WALK_GOAL_BLOCKS, ZOOMIES_DURATION_TICKS,
  applyCareTask, applyPartnerTeamBonus, consumeDailyCare, formatJobCard, isTeamShift, parseStats,
  shouldTriggerPawty, unlockedPerks, unlockedTricks,
} from "./doggy-daycare-logic.js";
import { YORKIE, storage, waitingForExpeditionSafety } from "./yorkie.js";

const PLAYER_STATS_KEY = storage("daycare_stats");
const REALM_STARS_KEY = storage("daycare_realm_stars");
const PUP_DAILY_KEY = storage("daycare_daily");
const TREAT_ID = storage("yorkie_treat");
const LOOP_INTERVAL = 10;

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
let pawtyUntilTick = 0;

function readPlayerStats(player) {
  return parseStats(player.getDynamicProperty(PLAYER_STATS_KEY));
}

function writePlayerStats(player, stats) {
  player.setDynamicProperty(PLAYER_STATS_KEY, JSON.stringify(stats));
}

function readRealmStars() {
  const value = world.getDynamicProperty(REALM_STARS_KEY);
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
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

  const previous = lastCareByPup.get(pup.id);
  const teamShift = isTeamShift(previous, player.id, now);
  lastCareByPup.set(pup.id, { playerId: player.id, playerName: player.name, tick: now });

  const outcome = applyCareTask(readPlayerStats(player), task, { teamShift });
  writePlayerStats(player, outcome.stats);

  let addedRealmStars = outcome.earned;
  if (teamShift) {
    const partner = world.getAllPlayers().find((p) => p.id === previous.playerId && p.isValid);
    if (partner) {
      const partnerOutcome = applyPartnerTeamBonus(readPlayerStats(partner));
      writePlayerStats(partner, partnerOutcome.stats);
      addedRealmStars += partnerOutcome.earned;
      celebrateUnlocks(partner, partnerOutcome);
    }
    world.sendMessage(
      `[Doggy Daycare] Team Shift! ${player.name} & ${previous.playerName} cared for Mushroom together! (+2 Paw Stars each!)`,
    );
    burstParticles(pup, "minecraft:heart_particle", 8, 0.8);
  } else {
    player.onScreenDisplay.setActionBar(`${label} (+${outcome.earned} Paw Star · ${outcome.stats.stars} total)`);
  }

  celebrateUnlocks(player, outcome);

  const beforeRealm = readRealmStars();
  const afterRealm = beforeRealm + addedRealmStars;
  world.setDynamicProperty(REALM_STARS_KEY, afterRealm);
  if (shouldTriggerPawty(beforeRealm, afterRealm)) {
    pawtyUntilTick = now + PAWTY_DURATION_TICKS;
    world.sendMessage(`[Doggy Daycare] PAW-TY TIME! The Daycare hit ${afterRealm} Paw Stars together! Every pup is celebrating!`);
    for (const p of world.getAllPlayers()) {
      p.dimension.playSound("random.levelup", p.location, { volume: 0.9, pitch: 1.5 });
    }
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

function tickDaycare() {
  const now = system.currentTick;
  const pawtyActive = now < pawtyUntilTick;
  const overworld = world.getDimension("overworld");
  let pups = [];
  try {
    pups = overworld.getEntities({ type: YORKIE });
  } catch {
    return;
  }

  for (const pup of pups) {
    if (!pup.isValid || waitingForExpeditionSafety(pup)) continue;
    const tamed = pup.getComponent("minecraft:is_tamed");
    if (!tamed) continue;

    // 1. Track Walkies while on a lead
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

    // 2. Post-bath / trick zoomies + Paw-ty celebrations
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

    if (pawtyActive) {
      burstParticles(pup, now % 20 === 0 ? "minecraft:note_particle" : "minecraft:heart_particle", 4, 0.8);
      if (now % 20 === 0) {
        try { pup.applyImpulse({ x: 0, y: 0.22, z: 0 }); } catch {}
      }
    }
  }
}

export async function openDaycareCard(player, nearbyPup) {
  const stats = readPlayerStats(player);
  const realmStars = readRealmStars();
  const leaderboard = world.getAllPlayers()
    .filter((p) => p.isValid)
    .map((p) => ({ name: p.name, stars: readPlayerStats(p).stars }))
    .sort((a, b) => b.stars - a.stars);

  const form = new ActionFormData()
    .title("Doggy Daycare Job Card")
    .body(formatJobCard(player.name, stats, realmStars, leaderboard));
  if (nearbyPup) form.button("Show Off a Trick!");
  form.button("Done");

  const response = await form.show(player);
  if (!response.canceled && nearbyPup && response.selection === 0 && nearbyPup.isValid) {
    const trick = performTrick(player, nearbyPup);
    player.onScreenDisplay.setActionBar(`Mushroom showed off: ${trick.label}!`);
  }
}

export function installDoggyDaycare() {
  world.afterEvents.playerInteractWithEntity.subscribe(({ player, target, itemStack }) => {
    if (!player?.isValid || !target?.isValid || target.typeId !== YORKIE) return;
    if (waitingForExpeditionSafety(target)) return;
    if (!target.getComponent("minecraft:is_tamed")) return;
    const itemId = itemStack?.typeId;
    if (!itemId) return;

    if (BATH_ITEMS.has(itemId)) {
      handleBubbleBath(player, target);
    } else if (itemId === TREAT_ID && player.isSneaking) {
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
}
