package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.pet.PetNeeds;
import net.minecraft.server.level.ServerLevel;

final class MushroomNeedDecayHandler {
	private static final int RESTING_HUNGER_INTERVALS = 4;
	private static final int STARVING_DAMAGE_INTERVAL_TICKS = 20 * 30;

	private MushroomNeedDecayHandler() {
	}

	static void tick(MushroomYorkieEntity yorkie, ServerLevel level) {
		catchUp(yorkie, level, 1);
		if (!yorkie.isAlive()) {
			return;
		}
		yorkie.restingForHunger = yorkie.isOrderedToSit() || yorkie.isMushroomSleeping()
				|| MushroomBehaviorProfiles.shouldRestLikeSitting(yorkie, level);
		if (yorkie.tickCount % MushroomYorkieEntity.NEEDS_INTERVAL_TICKS == 0) {
			int interval = hungerInterval(yorkie);
			yorkie.needs.tickNeeds(level.canSeeSky(yorkie.blockPosition()), yorkie.restingForHunger,
					yorkie.tickCount % interval == 0);
		}

		if (yorkie.isTame()
				&& yorkie.needs.isStarving()
				&& yorkie.tickCount % STARVING_DAMAGE_INTERVAL_TICKS == 0) {
			MushroomYorkieSounds.whine(yorkie);
			MushroomOwnerNotice.send(yorkie, "message.mushroom_yorkie.notice_hungry_critical", STARVING_DAMAGE_INTERVAL_TICKS);
			yorkie.hurtFromNeglect(level, 1.0F);
			MushroomBehaviorDebugger.debug(yorkie, "starving", "needs: food bar is empty", true);
		}
	}

	static void catchUp(MushroomYorkieEntity yorkie, ServerLevel level, int liveTicks) {
		long previous = yorkie.lastHungerTick;
		long now = level.getGameTime();
		yorkie.lastHungerTick = now;
		if (!yorkie.isTame() || !yorkie.isAlive() || previous < 0 || now <= previous) {
			return;
		}
		long elapsed = now - previous - liveTicks;
		long untilStarving = ticksUntilStarving(yorkie);
		yorkie.needs.advanceHunger(Math.max(0, elapsed) / hungerInterval(yorkie));
		long damage = (elapsed - untilStarving) / STARVING_DAMAGE_INTERVAL_TICKS;
		if (damage > 0) {
			yorkie.hurtFromNeglect(level, Math.min(damage, yorkie.getMaxHealth()));
		}
	}

	static long unloadedStarvationDeadline(MushroomYorkieEntity yorkie, ServerLevel level) {
		long sample = yorkie.lastHungerTick >= 0 ? yorkie.lastHungerTick : level.getGameTime();
		return sample + ticksUntilStarving(yorkie)
				+ (long) Math.ceil(yorkie.getHealth()) * STARVING_DAMAGE_INTERVAL_TICKS;
	}

	private static long ticksUntilStarving(MushroomYorkieEntity yorkie) {
		return (long) (PetNeeds.MAX_VALUE - yorkie.needs.hunger()) * hungerInterval(yorkie);
	}

	private static int hungerInterval(MushroomYorkieEntity yorkie) {
		return MushroomYorkieEntity.NEEDS_INTERVAL_TICKS * (yorkie.restingForHunger ? RESTING_HUNGER_INTERVALS : 1);
	}
}
