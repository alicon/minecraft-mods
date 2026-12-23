package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.network.protocol.game.ServerboundPlayerInputPacket;
import net.minecraft.world.entity.EntityType;

/** Version-specific registration for water passenger rest controls. */
public final class VehicleWaterRestGameTests {
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 40)
	public void nativeHullFootingUsesTheExactCollisionTop(GameTestHelper helper) {
		BoatHullFootingScenario.observe(helper, EntityType.BOAT);
	}
	/** A native exit press released before riding runs leaves the owner in the original boat. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 40)
	public void releasedBoatInputKeepsOriginalVehicle(GameTestHelper helper) {
		observeBoatInputOrder(helper, true);
	}

	/** The same native press exits the boat when riding sees Shift held. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 40)
	public void heldBoatInputDismounts(GameTestHelper helper) {
		observeBoatInputOrder(helper, false);
	}

	private static void observeBoatInputOrder(GameTestHelper helper, boolean releaseBeforeRidingTick) {
		BoatInputOrderScenario.observeExit(helper, EntityType.BOAT, releaseBeforeRidingTick,
				owner -> new ServerboundPlayerInputPacket(0, 0, false, true).handle(owner.connection),
				owner -> new ServerboundPlayerInputPacket(0, 0, false, false).handle(owner.connection));
	}

	/** A submerged Mushroom can leave falling water on a safe nearby ledge. */
	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 400)
	public void waterfallSwimmerReachesLedge(GameTestHelper helper) {
		WaterfallEscapeScenario.leaveFallingWater(helper);
	}

	/** A breathing idle input stays exempt even beyond the twenty-tick stall gate. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 200)
	public void pinnedBreathingIdleDoesNotEscape(GameTestHelper helper) {
		WaterEscapeControllerScenarios.breathingIdleDoesNotEscape(helper);
	}

	/** Explicit oscillating position input cannot keep controller ownership forever. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 200)
	public void pinnedOscillationReleasesEscape(GameTestHelper helper) {
		WaterEscapeControllerScenarios.episodeReleasesDespiteOscillatingPositions(helper, EntityType.BOAT);
	}

	/** Stalled automatic creative flight can hand control to a physical water escape. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void farCreativeBoatBankSwimmerEscapes(GameTestHelper helper) {
		BoatBankEscapeScenarios.farCreativeEscapeBank(helper, EntityType.BOAT);
	}
	/** Close grounded creative owners still need a safe escape from boat obstructions. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void closeCreativeBoatBankSwimmerEscapes(GameTestHelper helper) {
		BoatBankEscapeScenarios.closeCreativeEscapeBank(helper, EntityType.BOAT);
	}

	/** A breathing swimmer keeps normal following beneath a low deck. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void surfaceSwimmerFollowsUnderDeck(GameTestHelper helper) {
		SurfaceSwimmingScenarios.followUnderDeck(helper);
	}

	/** A swimmer must get around a floating boat to reach its owner's bank. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void boatBankSwimmerEscapes(GameTestHelper helper) {
		BoatBankEscapeScenarios.escapeBank(helper, EntityType.BOAT);
	}

	/** The same bank remains reachable when no boat blocks the surface. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void clearBankSwimmerEscapes(GameTestHelper helper) {
		BoatBankEscapeScenarios.escapeBank(helper, null);
	}

	/** The original dog follows a Survival owner up dry steps from open water. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void openWaterSwimmerReachesHighBank(GameTestHelper helper) {
		HighBankSwimmingScenario.reachOwnerOnBank(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void finishOnPierBesideOwner(GameTestHelper helper) {
		HighBankSwimmingScenario.finishOnPier(helper);
	}

	/** An offset swimmer can use the narrow pier to return to a dry Survival owner. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void openWaterSwimmerReachesPier(GameTestHelper helper) {
		HighBankSwimmingScenario.reachOwnerByPier(helper);
	}

	/** The original Mushroom swims across open water to a dry Survival owner without teleporting. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void wideWaterSwimmerReachesFlatBank(GameTestHelper helper) {
		HighBankSwimmingScenario.reachOwnerAcrossOpenWater(helper);
	}

	/** Dry floating boat passengers retain their explicit sit order. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 40)
	public void floatingBoatKeepsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.floatingPassengerKeepsSit(helper, EntityType.BOAT);
	}

	/** Dry floating chest-boat passengers retain their explicit sit order. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 40)
	public void floatingChestBoatKeepsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.floatingPassengerKeepsSit(helper, EntityType.CHEST_BOAT);
	}

	/** A truly submerged minecart passenger still clears sitting. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 40)
	public void submergedCartRejectsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.submergedPassengerRejectsSit(helper);
	}

	/** Bubble-column danger still clears rest on a boat. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 40)
	public void bubbleBoatRejectsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.bubblePassengerRejectsSit(helper, EntityType.BOAT);
	}
	/** A genuinely submerged boat still clears sitting while its passenger is wet. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 40)
	public void submergedBoatRejectsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.submergedBoatRejectsSit(helper, EntityType.BOAT);
	}
}
