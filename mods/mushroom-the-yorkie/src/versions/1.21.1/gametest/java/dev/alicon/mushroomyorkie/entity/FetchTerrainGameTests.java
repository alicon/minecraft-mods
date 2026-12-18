package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;

/** Version-specific registration for shared terrain regressions. */
public final class FetchTerrainGameTests {
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 120)
	public void expeditionStaysWithinReachOfOwner(GameTestHelper helper) {
		CampFootingScenario.staysWithinReachOfOwner(helper);
	}

	/** A planned dry shoreline endpoint must be close enough to collect the floating toy. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void waterEdgePathAllowsPickup(GameTestHelper helper) {
		FetchTerrainScenarios.waterEdgePathAllowsPickup(helper);
	}

	/** The native fetch goal must retrieve the original ball through short grass. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 200)
	public void fetchThroughShortGrass(GameTestHelper helper) {
		FetchTerrainScenarios.fetchThroughGrass(helper, false);
	}

	/** The native fetch goal must retrieve the original ball through tall grass. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 200)
	public void fetchThroughTallGrass(GameTestHelper helper) {
		FetchTerrainScenarios.fetchThroughGrass(helper, true);
	}

	/** Two players can throw without one dog taking the other player's toy. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void fetchKeepsEachOwnersToy(GameTestHelper helper) {
		FetchTerrainScenarios.fetchKeepsEachOwnersToy(helper);
	}

	/** The dog needs a safe landing for its whole body when descending a ledge. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 180)
	public void expeditionLandsClearOfLava(GameTestHelper helper) {
		ExpeditionFootingScenarios.landsClearOfLava(helper);
	}

	/** A safe shelter releases the dog when his owner reaches him. */
	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 60)
	public void expeditionRejoinsOwnerInReach(GameTestHelper helper) {
		ExpeditionCampScenarios.rejoinsOwnerInReach(helper);
	}

	/** Leading across open ground yields when the player turns back toward camp. */
	@GameTest(template = "mushroom_yorkie_gametest:arena_32", timeoutTicks = 200)
	public void scentYieldsWhenOwnerTurnsBack(GameTestHelper helper) {
		StructureScentDigCueScenarios.rejoinsOwnerWhoTurnsBack(helper);
	}

	/** A wounded dog leaves the exposed ledge and stays behind the slope. */
	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 180)
	public void expeditionStopsWhenArcherLeaves(GameTestHelper helper) {
		ExpeditionArrowRetreatScenario.ARCHER_LEAVES.run(helper, (dog, damage) -> dog.hurt(damage, 8.0F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 80)
	public void expeditionDogBreaksArcherSight(GameTestHelper helper) {
		ExpeditionArcherSlopeScenario.run(helper, (dog, damage) -> dog.hurt(damage, 4.9F));
	}
}
