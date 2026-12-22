package dev.alicon.mushroomyorkie.entity;

import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.ai.goal.GoalSelector;

/** Covers switching from an unfamiliar-animal alert to following the rider. */
public final class MountedAnimalReactionGameTests {
	@GameTest
	public void excludesOwnersMountFromBarking(GameTestHelper helper) {
		MountedAnimalReactionScenario.excludesOwnersMountFromBarking(helper, new GoalSelector());
	}
}
