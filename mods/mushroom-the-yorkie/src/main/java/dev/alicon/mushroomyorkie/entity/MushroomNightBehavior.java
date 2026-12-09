package dev.alicon.mushroomyorkie.entity;

import net.minecraft.server.level.ServerLevel;

final class MushroomNightBehavior {
	private static final int NIGHT_START = 13_000;
	private static final int NIGHT_END = 23_000;

	private MushroomNightBehavior() {
	}

	static void tick(MushroomYorkieEntity yorkie, ServerLevel level) {
		boolean sleepingAtNight = shouldSleepAtNight(yorkie, level);
		if (!sleepingAtNight && !MushroomBehaviorProfiles.keepsCreativeBuilderFocus(yorkie, level)) {
			yorkie.setSleeping(false);
			if (!isNight(level)) {
				yorkie.nightWakeTicks = 0;
			}
			return;
		}

		if (yorkie.nightWakeTicks > 0) {
			yorkie.nightWakeTicks--;
			yorkie.setSleeping(false);
		}
	}

	static boolean shouldSleepAtNight(MushroomYorkieEntity yorkie, ServerLevel level) {
		return MushroomYorkieStateQueries.canSleep(yorkie) && hasNightRestPriority(yorkie, level);
	}

	// Water or a jump delays safe sleep, but must not replace the night routine with an outside request.
	private static boolean hasNightRestPriority(MushroomYorkieEntity yorkie, ServerLevel level) {
		return yorkie.isTame()
				&& !MushroomYorkieStateQueries.ownerIsCreativeFlying(yorkie)
				&& isNight(level)
				&& ownerSettled(yorkie)
				&& (isInside(level, yorkie) || MushroomDomesticLocator.findNearestDoghouse(level, yorkie.blockPosition()) != null);
	}

	// A dog curls up where its owner is, not behind them: underground counts as "inside", and QyCLoe's Mushroom fell
	// asleep in a stronghold corridor 35 blocks from the portal room while his owner walked on, and the run timed out
	// shuttling between them. With the owner more than 10 blocks off in the same world, he follows instead.
	private static boolean ownerSettled(MushroomYorkieEntity yorkie) {
		var owner = yorkie.getOwner();
		return owner == null || owner.level() != yorkie.level() || yorkie.distanceToSqr(owner) <= 10.0 * 10.0;
	}

	static boolean shouldAskToGoOutside(MushroomYorkieEntity yorkie, ServerLevel level) {
		return shouldSeekOutdoorRelief(yorkie, level) && isInside(level, yorkie);
	}

	// An active outdoor trip keeps the same cancellation rules after crossing the doorway.
	static boolean shouldSeekOutdoorRelief(MushroomYorkieEntity yorkie, ServerLevel level) {
		return yorkie.isTame()
				&& !yorkie.isOrderedToSit()
				&& !MushroomYorkieStateQueries.ownerIsCreativeFlying(yorkie)
				&& yorkie.relief.shouldAskToday(currentDay(level), yorkie.needs.shouldWarnPotty())
				&& !hasNightRestPriority(yorkie, level);
	}

	static long currentDay(ServerLevel level) {
		return level.getDayTime() / 24_000L;
	}

	private static boolean isNight(ServerLevel level) {
		return isNight(level.dimensionType().hasSkyLight(), level.dimensionType().hasFixedTime(), level.getDayTime());
	}

	static boolean isNight(boolean hasSkyLight, boolean hasFixedTime, long dayTime) {
		if (!hasSkyLight || hasFixedTime) {
			return false;
		}

		dayTime = Math.floorMod(dayTime, 24_000L);
		return dayTime >= NIGHT_START && dayTime <= NIGHT_END;
	}

	private static boolean isInside(ServerLevel level, MushroomYorkieEntity yorkie) {
		return MushroomShelterDetector.isSheltered(level, yorkie.blockPosition());
	}
}
