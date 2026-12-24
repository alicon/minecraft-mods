export const WALK_GOAL_BLOCKS = 30;
export const TEAM_SHIFT_WINDOW_TICKS = 2400; // 2 minutes at 20 TPS
export const PAWTY_STAR_STEP = 10;
export const PAWTY_DURATION_TICKS = 400; // 20 seconds
export const ZOOMIES_DURATION_TICKS = 100; // 5 seconds
export const CARE_COOLDOWN_TICKS = 100; // 5 seconds per task type per pup
export const DAILY_CARE_LIMITS = {
  bath: 1,
  walk: 3,
  train: 3,
};

export const RANKS = [
  { minStars: 0, title: "New Helper" },
  { minStars: 3, title: "Junior Pup Sitter" },
  { minStars: 7, title: "Bubble Bath Pro" },
  { minStars: 12, title: "Lead Dog Walker" },
  { minStars: 20, title: "Master Yorkie Trainer" },
  { minStars: 30, title: "CEO of Doggy Daycare" },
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
  { id: "zoomies", label: "Zoomies", minStars: 3 },
  { id: "disco", label: "Disco Dance", perk: "disco_dance" },
];

export function emptyStats() {
  return { stars: 0, baths: 0, walks: 0, trains: 0, teamShifts: 0 };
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
    };
  } catch {
    return emptyStats();
  }
}

export function rankFor(stars) {
  let current = RANKS[0];
  let next = RANKS[1];
  for (let i = 0; i < RANKS.length; i++) {
    if (stars >= RANKS[i].minStars) {
      current = RANKS[i];
      next = RANKS[i + 1];
    }
  }
  return {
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

export function applyCareTask(stats, task, { teamShift = false } = {}) {
  const beforeRank = rankFor(stats.stars).title;
  const beforePerks = new Set(unlockedPerks(stats).map((p) => p.id));
  const earned = teamShift ? 2 : 1;
  const next = {
    ...stats,
    stars: stats.stars + earned,
    baths: stats.baths + (task === "bath" ? 1 : 0),
    walks: stats.walks + (task === "walk" ? 1 : 0),
    trains: stats.trains + (task === "train" ? 1 : 0),
    teamShifts: stats.teamShifts + (teamShift ? 1 : 0),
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

export function applyPartnerTeamBonus(stats) {
  const beforeRank = rankFor(stats.stars).title;
  const beforePerks = new Set(unlockedPerks(stats).map((p) => p.id));
  const next = {
    ...stats,
    stars: stats.stars + 2,
    teamShifts: stats.teamShifts + 1,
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

export function formatJobCard(playerName, stats, realmStars, leaderboard = []) {
  const rank = rankFor(stats.stars);
  const progress = rank.nextTitle
    ? `${rank.starsToNext} more Paw Star${rank.starsToNext === 1 ? "" : "s"} to ${rank.nextTitle}`
    : "Top Daycare Rank reached!";
  const nextPawty = PAWTY_STAR_STEP - (realmStars % PAWTY_STAR_STEP);
  const lines = [
    `Worker: ${playerName}`,
    `Rank: ${rank.title}`,
    `Paw Stars: ${stats.stars} (${progress})`,
    `Realm Paw-ty Progress: ${realmStars % PAWTY_STAR_STEP}/${PAWTY_STAR_STEP} (${nextPawty} to next Paw-ty!)`,
    "",
    `Shifts Completed: ${stats.baths} Baths · ${stats.walks} Walks · ${stats.trains} Trainings · ${stats.teamShifts} Team Shifts`,
    "",
    "Earned Perks (unlocked by caring for Mushroom!):",
  ];
  for (const perk of PERKS) {
    const done = perk.check(stats);
    lines.push(`${done ? "[UNLOCKED]" : "[LOCKED]"} ${perk.label} — ${perk.requirement}`);
  }
  if (leaderboard.length) {
    lines.push("", "Daycare Leaderboard:");
    for (let i = 0; i < Math.min(5, leaderboard.length); i++) {
      const entry = leaderboard[i];
      lines.push(`${i + 1}. ${entry.name} — ${entry.stars} Stars (${rankFor(entry.stars).title})`);
    }
  }
  lines.push(
    "",
    "How to work a shift (per pup each Minecraft day):",
    "- Bubble Bath (1/day): Use a Sponge, Brush, or Water Bucket on Mushroom",
    "- Walkies (3/day): Lead Mushroom on a 30-block walk",
    "- Treat Training (3/day): Crouch + Use a Yorkie Treat on Mushroom",
    "- Team Shift (2x Stars!): Take turns caring for a pup with a friend!",
  );
  return lines.join("\n");
}
