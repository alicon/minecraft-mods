package dev.alicon.mushroomyorkie.entity;

import net.minecraft.server.level.ServerLevel;

final class MushroomYorkieServerAi {
	private MushroomYorkieServerAi() {
	}

	static void tick(MushroomYorkieEntity yorkie, ServerLevel level) {
		if (yorkie.carry.tick(yorkie, level)) {
			MushroomOwnerContactHandler.tick(yorkie, level);
			MushroomNeedDecayHandler.tick(yorkie, level);
			return;
		}
		MushroomSittingPose.preventWaterRest(yorkie);
		MushroomTrailFollowingGoal.warnOnLead(yorkie, level);
		MushroomFlightController.followFlyingOwner(yorkie);
		if (!yorkie.diveSwim.tick(yorkie, level)) yorkie.waterEscape.tick();
		yorkie.diveTraining.tick(level, yorkie);
		yorkie.creativeRecoveryFlight.tick();
		MushroomOwnerContactHandler.tick(yorkie, level);
		MushroomNightBehavior.tick(yorkie, level);
		yorkie.leaveItTraining.tick(level, yorkie);
		MushroomOwnerPromptHandler.tick(yorkie, level);
		MushroomDarknessPanicHandler.tick(yorkie, level);
		MushroomNeedDecayHandler.tick(yorkie, level);
		MushroomReliefHandler.tick(yorkie, level);
		MushroomBehaviorDebugger.baseline(yorkie, level);
		if (yorkie.scaredRunTicks > 0) {
			yorkie.scaredRunTicks--;
		}
	}
}
