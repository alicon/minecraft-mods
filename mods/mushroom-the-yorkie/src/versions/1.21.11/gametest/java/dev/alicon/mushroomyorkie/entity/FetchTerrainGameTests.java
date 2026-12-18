package dev.alicon.mushroomyorkie.entity;

import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;

/** Version-specific registration for shared terrain regressions. */
public final class FetchTerrainGameTests {
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 120)
	public void expeditionStaysWithinReachOfOwner(GameTestHelper helper) {
		CampFootingScenario.staysWithinReachOfOwner(helper);
	}

	/** A planned dry shoreline endpoint must be close enough to collect the floating toy. */
	@GameTest
	public void waterEdgePathAllowsPickup(GameTestHelper helper) {
		FetchTerrainScenarios.waterEdgePathAllowsPickup(helper);
	}

	/** The native fetch goal must retrieve the original ball through short grass. */
	@GameTest(maxTicks = 200)
	public void fetchThroughShortGrass(GameTestHelper helper) {
		FetchTerrainScenarios.fetchThroughGrass(helper, false);
	}

	/** The native fetch goal must retrieve the original ball through tall grass. */
	@GameTest(maxTicks = 200)
	public void fetchThroughTallGrass(GameTestHelper helper) {
		FetchTerrainScenarios.fetchThroughGrass(helper, true);
	}

	/** Two players can throw without one dog taking the other player's toy. */
	@GameTest
	public void fetchKeepsEachOwnersToy(GameTestHelper helper) {
		FetchTerrainScenarios.fetchKeepsEachOwnersToy(helper);
	}

	/** The dog needs a safe landing for its whole body when descending a ledge. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 180)
	public void expeditionLandsClearOfLava(GameTestHelper helper) {
		ExpeditionFootingScenarios.landsClearOfLava(helper);
	}

	/** A safe shelter releases the dog when his owner reaches him. */
	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 60)
	public void expeditionRejoinsOwnerInReach(GameTestHelper helper) {
		ExpeditionCampScenarios.rejoinsOwnerInReach(helper);
	}

	/** Leading across open ground yields when the player turns back toward camp. */
	@GameTest(structure = "mushroom_yorkie_gametest:arena_32", maxTicks = 200)
	public void scentYieldsWhenOwnerTurnsBack(GameTestHelper helper) {
		StructureScentDigCueScenarios.rejoinsOwnerWhoTurnsBack(helper);
	}

	/** A wounded dog leaves the exposed ledge and stays behind the slope. */
	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 180)
	public void expeditionStopsWhenArcherLeaves(GameTestHelper helper) {
		ExpeditionArrowRetreatScenario.ARCHER_LEAVES.run(helper, (dog, damage) -> helper.hurt(dog, damage, 8.0F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 80)
	public void expeditionDogBreaksArcherSight(GameTestHelper helper) {
		ExpeditionArcherSlopeScenario.run(helper, (dog, damage) -> helper.hurt(dog, damage, 4.9F));
	}
}
