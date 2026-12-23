package dev.alicon.mushroomyorkie.entity;

import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.network.protocol.game.ServerboundPlayerInputPacket;
import net.minecraft.network.protocol.game.ServerboundPlayerLoadedPacket;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.player.Input;

/** Version-specific registration for water passenger rest controls. */
public final class VehicleWaterRestGameTests {
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 40)
	public void nativeHullFootingUsesTheExactCollisionTop(GameTestHelper helper) {
		BoatHullFootingScenario.observe(helper, EntityType.OAK_BOAT);
	}
	/** A native exit press released before riding runs leaves the owner in the original boat. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 40)
	public void releasedBoatInputKeepsOriginalVehicle(GameTestHelper helper) {
		observeBoatInputOrder(helper, true);
	}

	/** The same native press exits the boat when riding sees Shift held. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 40)
	public void heldBoatInputDismounts(GameTestHelper helper) {
		observeBoatInputOrder(helper, false);
	}

	private static void observeBoatInputOrder(GameTestHelper helper, boolean releaseBeforeRidingTick) {
		BoatInputOrderScenario.observeExit(helper, EntityType.OAK_BOAT, releaseBeforeRidingTick, owner -> {
			new ServerboundPlayerLoadedPacket().handle(owner.connection);
			helper.assertTrue(owner.connection.hasClientLoaded(), "Embedded owner must complete native loading");
			new ServerboundPlayerInputPacket(new Input(false, false, false, false, false, true, false)).handle(owner.connection);
		}, owner -> new ServerboundPlayerInputPacket(Input.EMPTY).handle(owner.connection));
	}

	/** A submerged Mushroom can leave falling water on a safe nearby ledge. */
	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 400)
	public void waterfallSwimmerReachesLedge(GameTestHelper helper) {
		WaterfallEscapeScenario.leaveFallingWater(helper);
	}

	/** A breathing idle input stays exempt even beyond the twenty-tick stall gate. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 200)
	public void pinnedBreathingIdleDoesNotEscape(GameTestHelper helper) {
		WaterEscapeControllerScenarios.breathingIdleDoesNotEscape(helper);
	}

	/** Explicit oscillating position input cannot keep controller ownership forever. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 200)
	public void pinnedOscillationReleasesEscape(GameTestHelper helper) {
		WaterEscapeControllerScenarios.episodeReleasesDespiteOscillatingPositions(helper, EntityType.OAK_BOAT);
	}

	/** Stalled automatic creative flight can hand control to a physical water escape. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void farCreativeBoatBankSwimmerEscapes(GameTestHelper helper) {
		BoatBankEscapeScenarios.farCreativeEscapeBank(helper, EntityType.OAK_BOAT);
	}
	/** Close grounded creative owners still need a safe escape from boat obstructions. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void closeCreativeBoatBankSwimmerEscapes(GameTestHelper helper) {
		BoatBankEscapeScenarios.closeCreativeEscapeBank(helper, EntityType.OAK_BOAT);
	}

	/** A breathing swimmer keeps normal following beneath a low deck. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void surfaceSwimmerFollowsUnderDeck(GameTestHelper helper) {
		SurfaceSwimmingScenarios.followUnderDeck(helper);
	}

	/** A swimmer must get around a floating boat to reach its owner's bank. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void boatBankSwimmerEscapes(GameTestHelper helper) {
		BoatBankEscapeScenarios.escapeBank(helper, EntityType.OAK_BOAT);
	}

	/** The same bank remains reachable when no boat blocks the surface. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void clearBankSwimmerEscapes(GameTestHelper helper) {
		BoatBankEscapeScenarios.escapeBank(helper, null);
	}

	/** The original dog follows a Survival owner up dry steps from open water. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void openWaterSwimmerReachesHighBank(GameTestHelper helper) {
		HighBankSwimmingScenario.reachOwnerOnBank(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void finishOnPierBesideOwner(GameTestHelper helper) {
		HighBankSwimmingScenario.finishOnPier(helper);
	}

	/** An offset swimmer can use the narrow pier to return to a dry Survival owner. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void openWaterSwimmerReachesPier(GameTestHelper helper) {
		HighBankSwimmingScenario.reachOwnerByPier(helper);
	}

	/** The original Mushroom swims across open water to a dry Survival owner without teleporting. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void wideWaterSwimmerReachesFlatBank(GameTestHelper helper) {
		HighBankSwimmingScenario.reachOwnerAcrossOpenWater(helper);
	}

	/** Dry floating boat passengers retain their explicit sit order. */
	@GameTest(maxTicks = 40)
	public void floatingBoatKeepsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.floatingPassengerKeepsSit(helper, EntityType.OAK_BOAT);
	}

	/** Dry floating chest-boat passengers retain their explicit sit order. */
	@GameTest(maxTicks = 40)
	public void floatingChestBoatKeepsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.floatingPassengerKeepsSit(helper, EntityType.OAK_CHEST_BOAT);
	}

	/** A truly submerged minecart passenger still clears sitting. */
	@GameTest(maxTicks = 40)
	public void submergedCartRejectsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.submergedPassengerRejectsSit(helper);
	}

	/** Bubble-column danger still clears rest on a boat. */
	@GameTest(maxTicks = 40)
	public void bubbleBoatRejectsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.bubblePassengerRejectsSit(helper, EntityType.OAK_BOAT);
	}
	/** A genuinely submerged boat still clears sitting while its passenger is wet. */
	@GameTest(maxTicks = 40)
	public void submergedBoatRejectsSit(GameTestHelper helper) {
		VehicleWaterRestScenarios.submergedBoatRejectsSit(helper, EntityType.OAK_BOAT);
	}
}
