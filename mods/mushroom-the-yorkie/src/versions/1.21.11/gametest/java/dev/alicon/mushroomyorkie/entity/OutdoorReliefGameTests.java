package dev.alicon.mushroomyorkie.entity;

import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;

/** Version-specific registration for the shared outdoor-trip lifecycle regression. */
public final class OutdoorReliefGameTests {
	/** Stay outside until daily relief completes, while respecting an explicit sit order. */
	@GameTest(maxTicks = 40)
	public void outdoorTripWaitsForRelief(GameTestHelper helper) {
		OutdoorReliefScenarios.outdoorTripWaitsForRelief(helper);
	}
	/** Ordinary outdoor need decay must not cancel a trip or its in-progress relief timer. */
	@GameTest(maxTicks = 40)
	public void outdoorTripSurvivesNeedDecay(GameTestHelper helper) {
		OutdoorReliefScenarios.outdoorTripSurvivesNeedDecay(helper);
	}
}
