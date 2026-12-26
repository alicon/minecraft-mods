package dev.alicon.mushroomyorkie.pet;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * Pure gameplay rules for Doggy Daycare — shared 1:1 with the Bedrock edition's
 * {@code doggy-daycare-logic.js} so Java and Bedrock stay completely in sync.
 */
public final class DoggyDaycarePolicy {
	public static final int WALK_GOAL_BLOCKS = 30;
	public static final int TEAM_SHIFT_WINDOW_TICKS = 2400;
	public static final int PAWTY_STAR_STEP = 10;
	public static final int DECAY_GRACE_DAYS = 2;
	public static final int MAX_ACTIVE_DROPOFFS = 2;
	public static final int DAYCARE_OPEN_START_TICK = 0;
	public static final int DAYCARE_DROPOFF_CUTOFF_TICK = 10500;
	public static final int DAYCARE_PICKUP_TICK = 12000;
	public static final int DAYCARE_SUNRISE_RESET_TICK = 23500;

	public static final int DAILY_BATH_LIMIT = 1;
	public static final int DAILY_WALK_LIMIT = 3;
	public static final int DAILY_TRAIN_LIMIT = 3;

	public static final int COAT_MUSHROOM = 0;
	public static final int COAT_CREAM = 1;
	public static final int COAT_CARAMEL = 2;
	public static final int COAT_APRICOT = 3;
	public static final int COAT_SILVER = 4;
	public static final int COAT_COCOA = 5;
	public static final int COAT_COUNT = 6;

	public enum CareTask {
		BATH(DAILY_BATH_LIMIT),
		WALK(DAILY_WALK_LIMIT),
		TRAIN(DAILY_TRAIN_LIMIT);

		private final int dailyLimit;

		CareTask(int dailyLimit) {
			this.dailyLimit = dailyLimit;
		}

		public int dailyLimit() {
			return dailyLimit;
		}
	}

	public record Rank(int level, int maxLevel, String title, String nextTitle, int starsToNext) {}
	public record RankTier(int minStars, String title) {}
	public record VipClient(String name, int coatIndex, String npcName, String review) {}
	public record WorkerStats(int stars, int baths, int walks, int trains, int teamShifts, long lastCareDay) {
		public static WorkerStats empty() {
			return new WorkerStats(0, 0, 0, 0, 0, -1L);
		}
	}
	public record DailyLog(long day, int baths, int walks, int trains) {
		public static DailyLog empty(long day) {
			return new DailyLog(day, 0, 0, 0);
		}
	}
	public record DailyResult(boolean allowed, int used, int limit, DailyLog nextLog) {}
	public record DecayResult(WorkerStats stats, int lostStars, String demotedTo) {}
	public record DropOffDecision(boolean allowed, String reason) {}
	public record PickupDecision(boolean pickup, String reason) {}
	public record CaretakerRecord(String ownerId, String caretakerId, long assignedDay, long expiresDay) {}
	public record StructureCheck(boolean qualified, List<String> missing) {}

	public static final List<RankTier> RANKS = List.of(
			new RankTier(0, "New Helper"),
			new RankTier(5, "Pup Greeter"),
			new RankTier(12, "Junior Pup Sitter"),
			new RankTier(22, "Treat Taster"),
			new RankTier(35, "Bubble Bath Pro"),
			new RankTier(52, "Fluff Stylist"),
			new RankTier(75, "Lead Dog Walker"),
			new RankTier(105, "Park Explorer"),
			new RankTier(140, "Master Yorkie Trainer"),
			new RankTier(185, "Daycare Star"),
			new RankTier(240, "VIP Pup Host"),
			new RankTier(305, "Top Model Trainer"),
			new RankTier(380, "Paw-ty Legend"),
			new RankTier(440, "Daycare Icon"),
			new RankTier(500, "CEO of Doggy Daycare")
	);

	private static final String[] NPC_OWNERS = {"Clara", "Mateo", "Hannah", "Devon", "Priya", "Leo", "Sofia", "Owen"};
	private static final VipClient[] VIP_CLIENTS = {
			new VipClient("Mochi", COAT_CREAM, "Clara", "5/5 Stars! Mochi had the fluffiest bubble bath ever!"),
			new VipClient("Waffles", COAT_CARAMEL, "Mateo", "5/5 Stars! Waffles did zoomies all the way home!"),
			new VipClient("Biscuit", COAT_APRICOT, "Hannah", "5/5 Stars! Biscuit learned new tricks and wants to come back!"),
			new VipClient("Pickles", COAT_SILVER, "Devon", "5/5 Stars! Pickles says this is the coziest daycare in Minecraft!"),
			new VipClient("Cupcake", COAT_CREAM, "Priya", "5/5 Stars! Cupcake loved the snacks and nap spots!"),
			new VipClient("Peanut", COAT_COCOA, "Leo", "5/5 Stars! Peanut gave two tiny paws way up!"),
			new VipClient("Nugget", COAT_APRICOT, "Sofia", "5/5 Stars! Nugget did not even want to leave!"),
			new VipClient("Marshmallow", COAT_CREAM, "Owen", "5/5 Stars! Marshmallow is already excited for tomorrow!")
	};

	private DoggyDaycarePolicy() {}

	public static int clampCoatIndex(int coatIndex) {
		return coatIndex >= 0 && coatIndex < COAT_COUNT ? coatIndex : COAT_MUSHROOM;
	}

	public static String coatTexturePath(int coatIndex) {
		return switch (clampCoatIndex(coatIndex)) {
			case COAT_CREAM -> "textures/entity/mushroom_yorkie_cream.png";
			case COAT_CARAMEL -> "textures/entity/mushroom_yorkie_caramel.png";
			case COAT_APRICOT -> "textures/entity/mushroom_yorkie_apricot.png";
			case COAT_SILVER -> "textures/entity/mushroom_yorkie_silver.png";
			case COAT_COCOA -> "textures/entity/mushroom_yorkie_cocoa.png";
			default -> "textures/entity/mushroom_yorkie.png";
		};
	}

	public static Rank rankFor(int stars) {
		int safeStars = Math.max(0, stars);
		RankTier current = RANKS.getFirst();
		RankTier next = RANKS.get(1);
		int level = 1;
		for (int i = 0; i < RANKS.size(); i++) {
			if (safeStars >= RANKS.get(i).minStars()) {
				current = RANKS.get(i);
				next = i + 1 < RANKS.size() ? RANKS.get(i + 1) : null;
				level = i + 1;
			}
		}
		return new Rank(
				level,
				RANKS.size(),
				current.title(),
				next == null ? null : next.title(),
				next == null ? 0 : Math.max(0, next.minStars() - safeStars)
		);
	}

	public static List<String> unlockedPerks(WorkerStats stats) {
		List<String> perks = new ArrayList<>();
		if (stats.baths() >= 3) perks.add("Bubble Aura");
		if (stats.walks() >= 3) perks.add("Explorer Zoomies");
		if (stats.trains() >= 3) perks.add("Jukebox Disco Dance");
		if (stats.teamShifts() >= 1) perks.add("Bestie Heart Trail");
		return List.copyOf(perks);
	}

	public static WorkerStats applyCareTask(WorkerStats stats, CareTask task, boolean teamShift, long currentDay) {
		int earned = teamShift ? 2 : 1;
		return new WorkerStats(
				stats.stars() + earned,
				stats.baths() + (task == CareTask.BATH ? 1 : 0),
				stats.walks() + (task == CareTask.WALK ? 1 : 0),
				stats.trains() + (task == CareTask.TRAIN ? 1 : 0),
				stats.teamShifts() + (teamShift ? 1 : 0),
				currentDay
		);
	}

	public static DailyResult consumeDailyCare(DailyLog log, CareTask task, long currentDay) {
		DailyLog active = (log == null || log.day() != currentDay) ? DailyLog.empty(currentDay) : log;
		int used = switch (task) {
			case BATH -> active.baths();
			case WALK -> active.walks();
			case TRAIN -> active.trains();
		};
		if (used >= task.dailyLimit()) {
			return new DailyResult(false, used, task.dailyLimit(), active);
		}
		DailyLog next = switch (task) {
			case BATH -> new DailyLog(currentDay, active.baths() + 1, active.walks(), active.trains());
			case WALK -> new DailyLog(currentDay, active.baths(), active.walks() + 1, active.trains());
			case TRAIN -> new DailyLog(currentDay, active.baths(), active.walks(), active.trains() + 1);
		};
		return new DailyResult(true, used + 1, task.dailyLimit(), next);
	}

	public static DecayResult applyRankDecay(WorkerStats stats, long currentDay) {
		if (stats.lastCareDay() < 0 || stats.stars() <= 0) {
			return new DecayResult(stats, 0, null);
		}
		long inactiveDays = currentDay - stats.lastCareDay();
		if (inactiveDays <= DECAY_GRACE_DAYS) {
			return new DecayResult(stats, 0, null);
		}
		String beforeRank = rankFor(stats.stars()).title();
		int lost = (int) Math.min(stats.stars(), inactiveDays - DECAY_GRACE_DAYS);
		int nextStars = stats.stars() - lost;
		String afterRank = rankFor(nextStars).title();
		WorkerStats updated = new WorkerStats(
				nextStars, stats.baths(), stats.walks(), stats.trains(), stats.teamShifts(), currentDay - DECAY_GRACE_DAYS
		);
		return new DecayResult(updated, lost, Objects.equals(beforeRank, afterRank) ? null : afterRank);
	}

	public static boolean shouldTriggerPawty(int beforeStars, int afterStars) {
		return afterStars > beforeStars && (afterStars / PAWTY_STAR_STEP) > (beforeStars / PAWTY_STAR_STEP);
	}

	public static StructureCheck evaluateDaycareStructure(int bedsAndHouses, int bowls, int tamedPups) {
		List<String> missing = new ArrayList<>();
		if (bedsAndHouses < 2) missing.add("at least 2 Doghouses or Dog Beds");
		if (bowls < 2) missing.add("at least 2 Dog Bowls");
		if (tamedPups < 1) missing.add("at least 1 tamed Mushroom inside");
		return new StructureCheck(missing.isEmpty(), List.copyOf(missing));
	}

	public static CaretakerRecord assignCaretaker(String actorId, String ownerId, String caretakerId, long currentDay) {
		if (ownerId == null || !ownerId.equals(actorId) || caretakerId == null || caretakerId.equals(ownerId)) {
			return null;
		}
		return new CaretakerRecord(ownerId, caretakerId, currentDay, currentDay + 1L);
	}

	public static boolean isCaretakerActive(CaretakerRecord record, long currentDay) {
		return record != null && currentDay <= record.expiresDay();
	}

	public static boolean isDaycareOpenForDropOff(long timeOfDay) {
		long t = Math.floorMod(timeOfDay, 24000L);
		return t >= DAYCARE_OPEN_START_TICK && t < DAYCARE_DROPOFF_CUTOFF_TICK;
	}

	public static boolean isDaycareClosedForNight(long timeOfDay) {
		long t = Math.floorMod(timeOfDay, 24000L);
		return t >= DAYCARE_PICKUP_TICK && t < DAYCARE_SUNRISE_RESET_TICK;
	}

	public static DropOffDecision canAcceptDropOff(int activeClientCount, int maxClients, long timeOfDay) {
		if (!isDaycareOpenForDropOff(timeOfDay)) {
			return new DropOffDecision(false, "closed");
		}
		if (activeClientCount >= maxClients) {
			return new DropOffDecision(false, "full");
		}
		return new DropOffDecision(true, null);
	}

	public static PickupDecision shouldPickupClientPup(long timeOfDay, long assignedDay, long currentDay, boolean visitExpired) {
		if (isDaycareClosedForNight(timeOfDay)) {
			return new PickupDecision(true, "sunset");
		}
		if (assignedDay >= 0 && currentDay > assignedDay) {
			return new PickupDecision(true, "next_day");
		}
		if (visitExpired) {
			return new PickupDecision(true, "visit_done");
		}
		return new PickupDecision(false, null);
	}

	public static VipClient nextVipClient(int vipCount) {
		int idx = Math.floorMod(vipCount, VIP_CLIENTS.length);
		VipClient base = VIP_CLIENTS[idx];
		String npc = NPC_OWNERS[Math.floorMod(vipCount, NPC_OWNERS.length)];
		return new VipClient(base.name(), base.coatIndex(), npc, base.review());
	}
}
