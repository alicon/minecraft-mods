package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.util.profiling.InactiveProfiler;
import net.minecraft.world.entity.ai.goal.GoalSelector;

/** Covers switching from an unfamiliar-animal alert to following the rider. */
public final class MountedAnimalReactionGameTests {
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void excludesOwnersMountFromBarking(GameTestHelper helper) {
		MountedAnimalReactionScenario.excludesOwnersMountFromBarking(helper, new GoalSelector(() -> InactiveProfiler.INSTANCE));
	}
}
