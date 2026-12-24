export const WALK_GOAL_BLOCKS = 30;
export const TEAM_SHIFT_WINDOW_TICKS = 2400; // 2 minutes at 20 TPS
export const PAWTY_STAR_STEP = 10;
export const PAWTY_DURATION_TICKS = 400; // 20 seconds
export const ZOOMIES_DURATION_TICKS = 100; // 5 seconds
export const CARE_COOLDOWN_TICKS = 100; // 5 seconds per task type per pup
export const DECAY_GRACE_DAYS = 2; // Lose 1 star per Minecraft day after 2 days without caring
export const DAYCARE_RADIUS = 14;
export const NPC_DROPOFF_INTERVAL_TICKS = 1800; // Every ~90 seconds while players are inside Daycare
export const MAX_ACTIVE_DROPOFFS = 2;
export const DAYCARE_OPEN_START_TICK = 0;
export const DAYCARE_DROPOFF_CUTOFF_TICK = 10500;
export const DAYCARE_PICKUP_TICK = 12000;
export const DAYCARE_SUNRISE_RESET_TICK = 23500;
export const DAILY_CARE_LIMITS = {
  bath: 1,
  walk: 3,
  train: 3,
};

export const DAYCARE_REQUIREMENTS = {
  bedsAndHouses: 2,
  bowls: 2,
  pups: 1,
};

export const DAYCARE_RATINGS = [
  { stars: 1, minShifts: 0, perk: "Certified Daycare + NPC Drop-Offs" },
  { stars: 2, minShifts: 8, perk: "Happy Pup Chorus" },
  { stars: 3, minShifts: 20, perk: "VIP Client Invites" },
  { stars: 4, minShifts: 40, perk: "Golden Paw Aura" },
  { stars: 5, minShifts: 75, perk: "Grand Paw-ty on Command" },
];

export const NPC_OWNERS = ["Clara", "Mateo", "Hannah", "Devon", "Priya", "Leo", "Sofia", "Owen"];

export const VIP_CLIENTS = [
  { name: "Mochi", coat: "cream", review: "5/5 Stars! Mochi had the fluffiest bubble bath ever!" },
  { name: "Waffles", coat: "caramel", review: "5/5 Stars! Waffles did zoomies all the way home!" },
  { name: "Biscuit", coat: "apricot", review: "5/5 Stars! Biscuit learned new tricks and wants to come back!" },
  { name: "Pickles", coat: "silver", review: "5/5 Stars! Pickles says this is the coziest daycare in Minecraft!" },
  { name: "Cupcake", coat: "cream", review: "5/5 Stars! Cupcake loved the snacks and nap spots!" },
  { name: "Peanut", coat: "cocoa", review: "5/5 Stars! Peanut gave two tiny paws way up!" },
  { name: "Nugget", coat: "apricot", review: "5/5 Stars! Nugget did not even want to leave!" },
  { name: "Marshmallow", coat: "cream", review: "5/5 Stars! Marshmallow is already excited for tomorrow!" },
];

// 15-rank Dress-to-Impress-style progression (harder, long-term social flex!)
export const RANKS = [
  { minStars: 0, title: "New Helper" },
  { minStars: 5, title: "Pup Greeter" },
  { minStars: 12, title: "Junior Pup Sitter" },
  { minStars: 22, title: "Treat Taster" },
  { minStars: 35, title: "Bubble Bath Pro" },
  { minStars: 52, title: "Fluff Stylist" },
  { minStars: 75, title: "Lead Dog Walker" },
  { minStars: 105, title: "Park Explorer" },
  { minStars: 140, title: "Master Yorkie Trainer" },
  { minStars: 185, title: "Daycare Star" },
  { minStars: 240, title: "VIP Pup Host" },
  { minStars: 305, title: "Top Model Trainer" },
  { minStars: 380, title: "Paw-ty Legend" },
  { minStars: 440, title: "Daycare Icon" },
  { minStars: 500, title: "CEO of Doggy Daycare" },
];

export const PERKS = [
  { id: "bubble_aura", label: "Bubble Aura", requirement: "3 Bubble Baths", check: (s) => s.baths >= 3 },
  { id: "explorer_zoomies", label: "Explorer Zoomies", requirement: "3 Walkies", check: (s) => s.walks >= 3 },
  { id: "disco_dance", label: "Jukebox Disco Dance", requirement: "3 Treat Trainings", check: (s) => s.trains >= 3 },
  { id: "bestie_hearts", label: "Bestie Heart Trail", requirement: "1 Team Shift with a friend", check: (s) => s.teamShifts >= 1 },
];

export const BATH_ITEMS = new Set([
  "minecraft:sponge",
  "minecraft:wet_sponge",
  "minecraft:brush",
  "minecraft:water_bucket",
]);

export const TRICKS = [
  { id: "spin", label: "Spin", minStars: 0 },
  { id: "hop", label: "Happy Hop", minStars: 0 },
  { id: "zoomies", label: "Zoomies", minStars: 5 },
  { id: "disco", label: "Disco Dance", perk: "disco_dance" },
];

export function emptyStats() {
  return { stars: 0, baths: 0, walks: 0, trains: 0, teamShifts: 0, lastCareDay: -1 };
}

export function parseDailyLog(raw, currentDay) {
  const empty = { day: currentDay, bath: 0, walk: 0, train: 0 };
  if (typeof raw !== "string" || !raw) return empty;
  try {
    const parsed = JSON.parse(raw);
    if (parsed.day !== currentDay) return empty;
    return {
      day: currentDay,
      bath: Number.isFinite(parsed.bath) ? Math.max(0, Math.floor(parsed.bath)) : 0,
      walk: Number.isFinite(parsed.walk) ? Math.max(0, Math.floor(parsed.walk)) : 0,
      train: Number.isFinite(parsed.train) ? Math.max(0, Math.floor(parsed.train)) : 0,
    };
  } catch {
    return empty;
  }
}

export function consumeDailyCare(raw, task, currentDay) {
  const log = parseDailyLog(raw, currentDay);
  const limit = DAILY_CARE_LIMITS[task] ?? 1;
  const used = log[task] ?? 0;
  if (used >= limit) {
    return { allowed: false, used, limit, remaining: 0, log };
  }
  const next = { ...log, [task]: used + 1 };
  return { allowed: true, used: used + 1, limit, remaining: limit - (used + 1), log: next };
}

export function parseStats(raw) {
  if (typeof raw !== "string" || !raw) return emptyStats();
  try {
    const parsed = JSON.parse(raw);
    return {
      stars: Number.isFinite(parsed.stars) ? Math.max(0, Math.floor(parsed.stars)) : 0,
      baths: Number.isFinite(parsed.baths) ? Math.max(0, Math.floor(parsed.baths)) : 0,
      walks: Number.isFinite(parsed.walks) ? Math.max(0, Math.floor(parsed.walks)) : 0,
      trains: Number.isFinite(parsed.trains) ? Math.max(0, Math.floor(parsed.trains)) : 0,
      teamShifts: Number.isFinite(parsed.teamShifts) ? Math.max(0, Math.floor(parsed.teamShifts)) : 0,
      lastCareDay: Number.isFinite(parsed.lastCareDay) ? Math.floor(parsed.lastCareDay) : -1,
    };
  } catch {
    return emptyStats();
  }
}

export function applyRankDecay(stats, currentDay) {
  if (!Number.isFinite(currentDay) || stats.lastCareDay < 0 || stats.stars <= 0) {
    return { stats, lostStars: 0, demotedTo: undefined };
  }
  const inactiveDays = currentDay - stats.lastCareDay;
  if (inactiveDays <= DECAY_GRACE_DAYS) {
    return { stats, lostStars: 0, demotedTo: undefined };
  }
  const beforeRank = rankFor(stats.stars).title;
  const decay = inactiveDays - DECAY_GRACE_DAYS;
  const lostStars = Math.min(stats.stars, decay);
  const nextStars = stats.stars - lostStars;
  const afterRank = rankFor(nextStars).title;
  return {
    stats: { ...stats, stars: nextStars, lastCareDay: currentDay - DECAY_GRACE_DAYS },
    lostStars,
    demotedTo: afterRank !== beforeRank ? afterRank : undefined,
  };
}

export function rankFor(stars) {
  let current = RANKS[0];
  let next = RANKS[1];
  let level = 1;
  for (let i = 0; i < RANKS.length; i++) {
    if (stars >= RANKS[i].minStars) {
      current = RANKS[i];
      next = RANKS[i + 1];
      level = i + 1;
    }
  }
  return {
    level,
    maxLevel: RANKS.length,
    title: current.title,
    nextTitle: next?.title,
    starsToNext: next ? Math.max(0, next.minStars - stars) : 0,
  };
}

export function unlockedPerks(stats) {
  return PERKS.filter((perk) => perk.check(stats));
}

export function unlockedTricks(stats) {
  const perkIds = new Set(unlockedPerks(stats).map((perk) => perk.id));
  return TRICKS.filter((trick) => {
    if (trick.perk) return perkIds.has(trick.perk);
    return stats.stars >= (trick.minStars ?? 0);
  });
}

export function isTeamShift(lastCare, playerId, nowTick) {
  if (!lastCare || !lastCare.playerId || lastCare.playerId === playerId) return false;
  return nowTick - lastCare.tick <= TEAM_SHIFT_WINDOW_TICKS;
}

export function applyCareTask(stats, task, { teamShift = false, vipBonus = false, currentDay = /** @type {number | undefined} */ (undefined) } = {}) {
  const beforeRank = rankFor(stats.stars).title;
  const beforePerks = new Set(unlockedPerks(stats).map((p) => p.id));
  const earned = (teamShift ? 2 : 1) + (vipBonus ? 1 : 0);
  const next = {
    ...stats,
    stars: stats.stars + earned,
    baths: stats.baths + (task === "bath" ? 1 : 0),
    walks: stats.walks + (task === "walk" ? 1 : 0),
    trains: stats.trains + (task === "train" ? 1 : 0),
    teamShifts: stats.teamShifts + (teamShift ? 1 : 0),
    lastCareDay: Number.isFinite(currentDay) ? currentDay : stats.lastCareDay,
  };
  const afterRank = rankFor(next.stars).title;
  const newPerks = unlockedPerks(next).filter((p) => !beforePerks.has(p.id));
  return {
    stats: next,
    earned,
    promotedTo: afterRank !== beforeRank ? afterRank : undefined,
    newPerks,
  };
}

export function applyPartnerTeamBonus(stats, currentDay) {
  const beforeRank = rankFor(stats.stars).title;
  const beforePerks = new Set(unlockedPerks(stats).map((p) => p.id));
  const next = {
    ...stats,
    stars: stats.stars + 2,
    teamShifts: stats.teamShifts + 1,
    lastCareDay: Number.isFinite(currentDay) ? currentDay : stats.lastCareDay,
  };
  const afterRank = rankFor(next.stars).title;
  const newPerks = unlockedPerks(next).filter((p) => !beforePerks.has(p.id));
  return {
    stats: next,
    earned: 2,
    promotedTo: afterRank !== beforeRank ? afterRank : undefined,
    newPerks,
  };
}

export function shouldTriggerPawty(previousRealmStars, nextRealmStars) {
  return Math.floor(nextRealmStars / PAWTY_STAR_STEP) > Math.floor(previousRealmStars / PAWTY_STAR_STEP);
}

// Owner-only 1-day temporary caretaker handoff
export function parseCaretaker(raw, currentDay) {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const c = JSON.parse(raw);
    if (!c.ownerId || !c.caretakerId || !Number.isFinite(c.expiresDay)) return undefined;
    if (Number.isFinite(currentDay) && currentDay > c.expiresDay) return undefined;
    return {
      ownerId: c.ownerId,
      ownerName: typeof c.ownerName === "string" ? c.ownerName : "Owner",
      caretakerId: c.caretakerId,
      caretakerName: typeof c.caretakerName === "string" ? c.caretakerName : "Caretaker",
      expiresDay: Math.floor(c.expiresDay),
    };
  } catch {
    return undefined;
  }
}

export function assignCaretaker({ actorId, ownerId, ownerName, caretakerId, caretakerName, currentDay }) {
  if (!ownerId || actorId !== ownerId) {
    return { ok: false, reason: "Only Mushroom's owner can assign a temporary caretaker." };
  }
  if (!caretakerId || caretakerId === ownerId) {
    return { ok: false, reason: "Pick another player to babysit Mushroom." };
  }
  return {
    ok: true,
    record: {
      ownerId,
      ownerName: ownerName ?? "Owner",
      caretakerId,
      caretakerName: caretakerName ?? "Friend",
      expiresDay: Math.floor(currentDay) + 1,
    },
  };
}

export function revokeCaretaker({ actorId, ownerId }) {
  if (!ownerId || actorId !== ownerId) {
    return { ok: false, reason: "Only Mushroom's owner can end a caretaker shift." };
  }
  return { ok: true };
}

export function evaluateDaycareStructure({ bedsAndHouses = 0, bowls = 0, pups = 0 }) {
  const missing = [];
  if (bedsAndHouses < DAYCARE_REQUIREMENTS.bedsAndHouses) {
    const need = DAYCARE_REQUIREMENTS.bedsAndHouses - bedsAndHouses;
    missing.push(`${need} more Doghouse or Dog Bed`);
  }
  if (bowls < DAYCARE_REQUIREMENTS.bowls) {
    const need = DAYCARE_REQUIREMENTS.bowls - bowls;
    missing.push(`${need} more Dog Bowl`);
  }
  if (pups < DAYCARE_REQUIREMENTS.pups) {
    missing.push("at least 1 tamed Mushroom inside");
  }
  return { qualified: missing.length === 0, missing };
}

export function parseDaycareSite(raw) {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const s = JSON.parse(raw);
    if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.z) || typeof s.dimension !== "string") {
      return undefined;
    }
    return {
      x: Math.floor(s.x),
      y: Math.floor(s.y),
      z: Math.floor(s.z),
      dimension: s.dimension,
      ownerName: typeof s.ownerName === "string" ? s.ownerName : "Daycare Team",
      shifts: Number.isFinite(s.shifts) ? Math.max(0, Math.floor(s.shifts)) : 0,
      vipCount: Number.isFinite(s.vipCount) ? Math.max(0, Math.floor(s.vipCount)) : 0,
    };
  } catch {
    return undefined;
  }
}

export function isInsideDaycare(site, dimensionId, location) {
  if (!site || !location || site.dimension !== dimensionId) return false;
  const dist = Math.hypot(location.x - site.x, location.z - site.z);
  return dist <= DAYCARE_RADIUS && Math.abs(location.y - site.y) <= 8;
}

export function daycareRatingFor(shifts) {
  let current = DAYCARE_RATINGS[0];
  let next = DAYCARE_RATINGS[1];
  for (let i = 0; i < DAYCARE_RATINGS.length; i++) {
    if (shifts >= DAYCARE_RATINGS[i].minShifts) {
      current = DAYCARE_RATINGS[i];
      next = DAYCARE_RATINGS[i + 1];
    }
  }
  return {
    stars: current.stars,
    perk: current.perk,
    nextStars: next?.stars,
    nextPerk: next?.perk,
    shiftsToNext: next ? Math.max(0, next.minShifts - shifts) : 0,
  };
}

export function nextVipClient(vipCount) {
  const idx = Math.abs(Math.floor(vipCount));
  const pup = VIP_CLIENTS[idx % VIP_CLIENTS.length];
  const npcName = NPC_OWNERS[idx % NPC_OWNERS.length];
  return { ...pup, npcName };
}

export function pickDropOffCaretaker(playersInside, randomValue = 0) {
  if (!Array.isArray(playersInside) || playersInside.length === 0) return undefined;
  const clamped = Math.max(0, Math.min(0.999999, Number.isFinite(randomValue) ? randomValue : 0));
  return playersInside[Math.floor(clamped * playersInside.length)];
}

export function isDaycareOpenForDropOff(timeOfDay) {
  const t = ((Number(timeOfDay) % 24000) + 24000) % 24000;
  return t >= DAYCARE_OPEN_START_TICK && t < DAYCARE_DROPOFF_CUTOFF_TICK;
}

export function isDaycareClosedForNight(timeOfDay) {
  const t = ((Number(timeOfDay) % 24000) + 24000) % 24000;
  return t >= DAYCARE_PICKUP_TICK && t < DAYCARE_SUNRISE_RESET_TICK;
}

export function canAcceptDropOff({ activeClientCount, maxClients = MAX_ACTIVE_DROPOFFS, timeOfDay }) {
  if (!isDaycareOpenForDropOff(timeOfDay)) {
    return { allowed: false, reason: "closed" };
  }
  if (activeClientCount >= maxClients) {
    return { allowed: false, reason: "full" };
  }
  return { allowed: true };
}

export function shouldPickupClientPup({ timeOfDay, assignedDay, currentDay, nowTick, expiresAt }) {
  if (isDaycareClosedForNight(timeOfDay)) return { pickup: true, reason: "sunset" };
  if (typeof assignedDay === "number" && typeof currentDay === "number" && currentDay > assignedDay) {
    return { pickup: true, reason: "next_day" };
  }
  if (typeof expiresAt === "number" && typeof nowTick === "number" && nowTick >= expiresAt) {
    return { pickup: true, reason: "visit_done" };
  }
  return { pickup: false };
}

export function formatJobCard(playerName, stats, realmStars, leaderboard = [], site = undefined, caretaker = undefined) {
  const rank = rankFor(stats.stars);
  const progress = rank.nextTitle
    ? `${rank.starsToNext} more Paw Star${rank.starsToNext === 1 ? "" : "s"} to ${rank.nextTitle}`
    : "Top Daycare Rank reached! Keep caring daily to hold it!";
  const nextPawty = PAWTY_STAR_STEP - (realmStars % PAWTY_STAR_STEP);
  const lines = [
    `Worker: ${playerName}`,
    `Rank (${rank.level}/${rank.maxLevel}): ${rank.title}`,
    `Paw Stars: ${stats.stars} (${progress})`,
    `Realm Paw-ty Progress: ${realmStars % PAWTY_STAR_STEP}/${PAWTY_STAR_STEP} (${nextPawty} to next Paw-ty!)`,
    "",
    `Shifts Completed: ${stats.baths} Baths · ${stats.walks} Walks · ${stats.trains} Trainings · ${stats.teamShifts} Team Shifts`,
  ];
  if (caretaker) {
    lines.push("", `Temporary Caretaker Active: ${caretaker.caretakerName} is babysitting ${caretaker.ownerName}'s Mushroom (until Day ${caretaker.expiresDay}).`);
  }
  if (site) {
    const rating = daycareRatingFor(site.shifts);
    const nextLine = rating.nextStars
      ? ` (${rating.shiftsToNext} more Daycare shifts to ${rating.nextStars}-Star: ${rating.nextPerk})`
      : " (Max 5-Star Daycare!)";
    lines.push(
      "",
      `Certified Doggy Daycare (${site.x}, ${site.y}, ${site.z}) — ${rating.stars}-Star Rating!`,
      `Daycare Shifts: ${site.shifts}${nextLine}`,
    );
  } else {
    lines.push(
      "",
      "No Certified Doggy Daycare yet! Build a room with 2+ Doghouses/Dog Beds, 2+ Dog Bowls, and Mushroom inside, then tap Certify below.",
    );
  }
  lines.push("", "Earned Perks (unlocked by caring for Mushroom!):");
  for (const perk of PERKS) {
    const done = perk.check(stats);
    lines.push(`${done ? "[UNLOCKED]" : "[LOCKED]"} ${perk.label} — ${perk.requirement}`);
  }
  if (leaderboard.length) {
    lines.push("", "Daycare Leaderboard:");
    for (let i = 0; i < Math.min(5, leaderboard.length); i++) {
      const entry = leaderboard[i];
      const r = rankFor(entry.stars);
      lines.push(`${i + 1}. ${entry.name} — ${entry.stars} Stars (${r.title} · Lv.${r.level})`);
    }
  }
  lines.push(
    "",
    "How to work a shift (per pup each Minecraft day):",
    "- Bubble Bath (1/day): Use a Sponge, Brush, or Water Bucket on Mushroom",
    "- Walkies (3/day): Lead Mushroom on a 30-block walk",
    "- Treat Training (3/day): Crouch + Use a Yorkie Treat on Mushroom",
    "- Team Shift (2x Stars!): Take turns caring for a pup with a friend!",
    "- NPC Drop-Offs: Hang out inside your Certified Daycare and NPCs will drop off their own Mushrooms for you to babysit!",
    "- Keep caring every 2 days so your Paw Stars don't slip!",
  );
  return lines.join("\n");
}
