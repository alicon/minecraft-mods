package dev.alicon.mushroomyorkie.entity;

import java.util.concurrent.CompletableFuture;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.attribute.EnvironmentAttributeSystem;
import net.minecraft.world.attribute.EnvironmentAttributes;
import net.minecraft.world.level.MoonPhase;

/** Version-specific registration of night recovery and outdoor-trip controls. */
public final class NightRecoveryGameTests {
	/** Survival night recovery must not request an unrelated outside trip. */
	@GameTest(maxTicks = 40)
	public void survivalNightRecovery(GameTestHelper helper) {
		NightRecoveryScenarios.recoveryKeepsNightRoutine(helper, false);
	}

	/** Creative night recovery keeps the same routine and physical safety guards. */
	@GameTest(maxTicks = 40)
	public void creativeNightRecovery(GameTestHelper helper) {
		NightRecoveryScenarios.recoveryKeepsNightRoutine(helper, true);
	}

	/** 2IFROE: natural spawning reads the moon phase while the server advances to a new tick. */
	@GameTest(maxTicks = 40)
	public void moonPhaseDuringChunkGeneration(GameTestHelper helper) {
		var attributes = EnvironmentAttributeSystem.builder()
				.addTimeBasedLayer(EnvironmentAttributes.MOON_PHASE,
						(phase, tick) -> (tick & 1) == 0 ? MoonPhase.NEW_MOON : MoonPhase.FULL_MOON)
				.build();
		var first = attributes.getDimensionValue(EnvironmentAttributes.MOON_PHASE);
		attributes.invalidateTickCache();
		helper.assertTrue(attributes.getDimensionValue(EnvironmentAttributes.MOON_PHASE) != first,
				"The next tick must sample its own phase");

		var reader = CompletableFuture.runAsync(() -> {
			for (int i = 0; i < 250_000; i++) {
				if (attributes.getDimensionValue(EnvironmentAttributes.MOON_PHASE) == null) {
					throw new AssertionError("Chunk generation read a null moon phase");
				}
			}
		});
		for (int i = 0; i < 250_000 && !reader.isDone(); i++) {
			attributes.invalidateTickCache();
		}
		reader.join();
		helper.succeed();
	}
}
