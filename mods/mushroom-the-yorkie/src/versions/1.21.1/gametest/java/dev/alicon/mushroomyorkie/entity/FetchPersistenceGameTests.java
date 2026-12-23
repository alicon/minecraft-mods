package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTest;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.block.Blocks;

/** Native serialization adapters for the shared carried-toy lifecycle regressions. */
public final class FetchPersistenceGameTests {
	/** Preserve a named toy and return one copy after reload. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void fetchedToySurvivesSaveAndReturns(GameTestHelper helper) {
		FetchPersistenceScenarios.fetchedToySurvivesSaveAndReturns(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Preserve exactly one toy through repeated post-load interruptions. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void stoppedReloadedFetchDoesNotDuplicate(GameTestHelper helper) {
		FetchPersistenceScenarios.stoppedReloadedFetchDoesNotDuplicate(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Return a complete valid stored stack. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void resumedFetchReturnsWholeStoredStack(GameTestHelper helper) {
		FetchPersistenceScenarios.resumedFetchReturnsWholeStoredStack(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Drop the saved possession on environmental death without duplicating it. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void carriedToyDropsOnEnvironmentalDeath(GameTestHelper helper) {
		FetchPersistenceScenarios.carriedToyDropsOnEnvironmentalDeath(helper, yorkie -> roundTrip(helper, yorkie),
				yorkie -> yorkie.hurt(helper.getLevel().damageSources().generic(), 100.0F));
	}

	/** Return a consumed possession even if the owner becomes creative. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void realToySurvivesOwnerBecomingCreative(GameTestHelper helper) {
		FetchModeChangeScenarios.realToySurvivesOwnerBecomingCreative(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Do not return an extra free throw copy when its owner becomes survival. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void creativeCopyDoesNotDuplicateAfterSurvivalSwitch(GameTestHelper helper) {
		FetchModeChangeScenarios.creativeCopyDoesNotDuplicateAfterSurvivalSwitch(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Do not turn an interrupted free throw into a second physical toy. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void creativeCopyDoesNotDuplicateOnInterruption(GameTestHelper helper) {
		FetchModeChangeScenarios.creativeCopyDoesNotDuplicateOnInterruption(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Do not drop an extra free throw copy on death. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void creativeCopyDoesNotDuplicateOnDeath(GameTestHelper helper) {
		FetchModeChangeScenarios.creativeCopyDoesNotDuplicateOnDeath(helper, yorkie -> roundTrip(helper, yorkie),
				yorkie -> yorkie.hurt(helper.getLevel().damageSources().generic(), 100.0F));
	}

	/** A physical survival rethrow must return the inventory item it consumed. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void survivalRethrowReturnsAnInheritedCopy(GameTestHelper helper) {
		FetchModeChangeScenarios.survivalRethrowReturnsAnInheritedCopy(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** A free throw is never a second collectible inventory item, including after mode changes. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void creativeCopyCannotBeCollectedAsInventory(GameTestHelper helper) {
		FetchModeChangeScenarios.creativeCopyCannotBeCollectedAsInventory(helper);
	}

	/** Keep overflow across interruption and reload, then return it when creative inventory has room. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void realToySurvivesFullCreativeInventory(GameTestHelper helper) {
		FetchModeChangeScenarios.realToySurvivesFullCreativeInventory(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Keep overflow across interruption and reload, then return it when creative inventory has room. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void realToySurvivesPartialCreativeInventory(GameTestHelper helper) {
		FetchModeChangeScenarios.realToySurvivesPartialCreativeInventory(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Resume safe ascent after saving a carried toy with its creative owner already landed. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void airborneReturnSurvivesSavedLanding(GameTestHelper helper) {
		FetchFlightScenarios.airborneReturnSurvivesReload(helper, yorkie -> roundTrip(helper, yorkie), true);
	}

	/** Preserve safe return when the owner remains in flight across the same save/load. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void airborneReturnSurvivesFlyingReload(GameTestHelper helper) {
		FetchFlightScenarios.airborneReturnSurvivesReload(helper, yorkie -> roundTrip(helper, yorkie), false);
	}

	/** Reopen damaged and worn-out expedition armor with the original dog and owner. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 20)
	public void expeditionVestSurvivesReload(GameTestHelper helper) {
		ExpeditionVestScenarios.armor(helper, dog -> roundTrip(helper, dog),
				(dog, damage) -> dog.hurt(damage, 4.0F));
	}

	/** A dog can take cover, persist the owner's camp, and wait for recall if the mat disappears. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 180)
	public void expeditionCampSurvivesReload(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatAndRecall(helper, dog -> roundTrip(helper, dog));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 300)
	public void expeditionPracticesMatAndGivesEarlyCue(GameTestHelper helper) {
		ExpeditionCampCueScenario.run(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 60)
	public void expeditionStayBrakesAtCampLedge(GameTestHelper helper) {
		ExpeditionCampCueScenario.movingStayOnLedge(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 260)
	public void expeditionReturnsToCampAfterKnockback(GameTestHelper helper) {
		ExpeditionCampScenarios.returnsToCampAfterKnockback(helper, (dog, damage) -> dog.hurt(damage, 5.0F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 260)
	public void expeditionRetreatsFromHostileWithoutMat(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatsFromHostileWithoutMat(helper, (dog, damage) -> dog.hurt(damage, 3.0F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 180)
	public void expeditionRetreatsTowardOwnerWithoutMat(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatsTowardOwnerWithoutMat(helper, (dog, damage) -> dog.hurt(damage, 3.0F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 180)
	public void expeditionRetreatsWhenOwnerSideIsUnsafe(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatsWhenOwnerSideIsUnsafe(helper, (dog, damage) -> dog.hurt(damage, 3.0F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 180)
	public void expeditionRetreatsOutOfWaterAfterArrow(GameTestHelper helper) {
		ExpeditionArrowRetreatScenario.WATER.run(helper, (dog, damage) -> dog.hurt(damage, 8.0F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 180)
	public void expeditionKeepsMovingFromExposedBankAfterArrow(GameTestHelper helper) {
		ExpeditionArrowRetreatScenario.EXPOSED_BANK.run(helper, (dog, damage) -> dog.hurt(damage, 8.0F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 150)
	public void expeditionTakesCloserDryShelfAfterArrow(GameTestHelper helper) {
		ExpeditionBankRetreatScenario.leavesWaterForCloserDryShelf(helper, (dog, damage) -> dog.hurt(damage, 8.0F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 160)
	public void expeditionWoundedDogRetreatsBeforeDamage(GameTestHelper helper) {
		ExpeditionWoundedCampScenario.run(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 160)
	public void expeditionWoundedDogAvoidsBothZombies(GameTestHelper helper) {
		ExpeditionWoundedCampScenario.avoidsSecondAttacker(helper, (dog, damage) -> dog.hurt(damage, 3.0F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 80)
	public void expeditionDogRetreatsBeforeCreeperBlast(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatsBeforeCreeperBlast(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 120)
	public void expeditionRetreatsFromVisibleCreeperOnLowerSlope(GameTestHelper helper) {
		ExpeditionCreeperSlopeScenario.run(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 120)
	public void expeditionEscapesCreeperFromLedge(GameTestHelper helper) {
		ExpeditionCreeperSlopeScenario.ledge(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 150)
	public void expeditionLeavesDistantArcherWhenOwnerWithdraws(GameTestHelper helper) {
		ExpeditionArcherScenario.returnsToOwnerWhenTheyWithdraw(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena")
	public void expeditionGuardsOwnerWithoutChasingDistantZombie(GameTestHelper helper) {
		ExpeditionCampScenarios.guardsOwnerWithoutChasingDistantZombie(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena")
	public void expeditionLeavesHiddenHostileToOwner(GameTestHelper helper) {
		ExpeditionCampScenarios.leavesHiddenHostileToOwner(helper);
	}

	/** A following dog pauses when both sides of a narrow bridge drop away. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 180)
	public void expeditionCrossesAfterWideningBridge(GameTestHelper helper) {
		ExpeditionCampScenarios.narrowCrossing(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 260)
	public void expeditionFollowsCliffBend(GameTestHelper helper) {
		ExpeditionFootingScenarios.followsCliffBend(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 250)
	public void expeditionRejoinsFromQuarryShelf(GameTestHelper helper) {
		ExpeditionFootingScenarios.rejoinsFromQuarryShelf(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 180)
	public void expeditionKeepsPawsClearOfLava(GameTestHelper helper) {
		ExpeditionFootingScenarios.keepsPawsClearOfLava(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 180)
	public void expeditionBrakesAtCliffBend(GameTestHelper helper) {
		ExpeditionFootingScenarios.cliffMomentumStopsOnFooting(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 80)
	public void expeditionArrowKnockbackStopsAtLedge(GameTestHelper helper) {
		ExpeditionFootingScenarios.arrowKnockbackStopsAtLedge(helper,
				(dog, damage) -> dog.hurt(damage, 2.8F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 80)
	public void expeditionMeleeKnockbackStopsAboveLava(GameTestHelper helper) {
		ExpeditionFootingScenarios.meleeKnockbackStopsAboveLava(helper,
				(dog, damage) -> dog.hurt(damage, 5.6F));
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 180)
	public void expeditionChecksLandingBelowOverhang(GameTestHelper helper) {
		ExpeditionFootingScenarios.airborneStrideBelowOverhang(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena")
	public void endReturnOntoCanopy(GameTestHelper helper) {
		ExpeditionFootingScenarios.endReturnOntoCanopy(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 120)
	public void expeditionChecksSnowCollisionAtDrop(GameTestHelper helper) {
		ExpeditionFootingScenarios.snowShelfDoesNotCatchAFall(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 120)
	public void expeditionInjuredDogAvoidsLowerSideShelf(GameTestHelper helper) {
		ExpeditionFootingScenarios.injuredDogAvoidsLowerSideShelf(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:cliff_arena", timeoutTicks = 180)
	public void expeditionLeavesArmadilloToFollowOwner(GameTestHelper helper) {
		ExpeditionCampScenarios.leavesArmadilloToFollowOwner(helper);
	}

	/** Leave hot footing even before the owner has a camp mat. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 120)
	public void expeditionStepsOffMagmaWithoutMat(GameTestHelper helper) {
		ExpeditionCampScenarios.stepOffMagmaWithoutMat(helper, Blocks.AIR);
	}

	/** Warning at an unsafe crossing preserves a guest's lead and the dog's owner. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 100)
	public void expeditionWarnsWhileGuestHoldsLead(GameTestHelper helper) {
		ExpeditionCampScenarios.borrowedLeadCrossing(helper);
	}

	/** A complete Leave it lesson earns distinct paws on one dog and leaves borrowed leads intact. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 450)
	public void expeditionLeaveItTraining(GameTestHelper helper) {
		LeaveItTrainingScenarios.train(helper, dog -> roundTrip(helper, dog));
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 220)
	public void diveTrainingEarnsAndSavesPaws(GameTestHelper helper) {
		DiveTrainingScenarios.earnAndSave(helper, dog -> roundTrip(helper, dog));
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 220)
	public void diveTrainingAirPocketAndMastery(GameTestHelper helper) {
		DiveTrainingScenarios.airPocketAndMastery(helper);
	}

	/** A grounded Creative owner sees Mushroom walk back from 16 blocks without teleporting. */
	@GameTest(template = "mushroom_yorkie_gametest:arena_32", timeoutTicks = 220)
	public void returnsGraduallyToGroundedCreativeOwner(GameTestHelper helper) {
		ChaseReturnGroundScenarios.returnsGraduallyWithoutJump(helper, true);
	}

	/** A grounded Survival owner sees Mushroom walk back across open ground without teleporting. */
	@GameTest(template = "mushroom_yorkie_gametest:arena_32", timeoutTicks = 220)
	public void returnsGraduallyToGroundedSurvivalOwner(GameTestHelper helper) {
		ChaseReturnGroundScenarios.returnsGraduallyWithoutJump(helper, false);
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 240)
	public void regroupsBeforeTakingAnotherScent(GameTestHelper helper) {
		FireEscapeScenarios.regroupsBeforeTakingAnotherScent(helper);
	}

	/** Mushroom escapes an advancing fire front without contact and regroups when the owner moves clear. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 240)
	public void escapesFlowingLava(GameTestHelper helper) {
		FireEscapeScenarios.escapesFlowingLava(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 240)
	public void escapesFireFrontAndRegroups(GameTestHelper helper) {
		FireEscapeScenarios.escapesFireFrontAndRegroups(helper);
	}

	/** Mushroom finds the open exit out of a three-sided fire ring without fire contact. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 240)
	public void escapesFireRingWithoutContact(GameTestHelper helper) {
		FireEscapeScenarios.escapesFireRingWithoutContact(helper);
	}

	/** A burning Mushroom seeks nearby water to extinguish himself. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 200)
	public void extinguishesInNearbyWaterWhenBurning(GameTestHelper helper) {
		FireEscapeScenarios.extinguishesInNearbyWaterWhenBurning(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 200)
	public void escapesFireOnDryLedgeAfterBlast(GameTestHelper helper) {
		FireEscapeScenarios.escapesFireOnDryLedgeAfterBlast(helper);
	}

	/** An open passage around a dividing wall leads Mushroom without triggering a dig cue. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 240)
	public void scentLeadsThroughOpenCorridorWithoutDigCue(GameTestHelper helper) {
		StructureScentDigCueScenarios.leadsThroughOpenCorridorWithoutDigCue(helper);
	}

	/** A sealed corridor triggers Mushroom's wall dig cue and resumes leading once mined. */
	@GameTest(template = "mushroom_yorkie_gametest:fetch_arena", timeoutTicks = 240)
	public void scentCuesSealedWallAndResumesAfterMining(GameTestHelper helper) {
		StructureScentDigCueScenarios.cuesSealedWallAndResumesAfterMining(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:arena_32", timeoutTicks = 200)
	public void scentRejoinsOwnerWhoLeavesDigCue(GameTestHelper helper) {
		StructureScentDigCueScenarios.rejoinsOwnerWhoLeavesDigCue(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:arena_32", timeoutTicks = 200)
	public void scentYieldsToFollowWhenOwnerIsFar(GameTestHelper helper) {
		StructureScentDigCueScenarios.rejoinsStationaryOwnerAfterLosingScentLead(helper);
	}

	@GameTest(template = "mushroom_yorkie_gametest:arena_32", timeoutTicks = 160)
	public void scentPacesMineshaftLeadForOwner(GameTestHelper helper) {
		StructureScentDigCueScenarios.pacesMineshaftLeadForOwner(helper);
	}

	/** Mushroom leaves the current and rejoins his owner after a scent lead crosses water. */
	@GameTest(template = "mushroom_yorkie_gametest:shallow_current_arena", timeoutTicks = 200)
	public void scentYieldsToFollowInShallowCurrent(GameTestHelper helper) {
		StructureScentDigCueScenarios.rejoinsOwnerFromShallowCurrentDuringScentLead(helper);
	}

	private static MushroomYorkieEntity roundTrip(GameTestHelper helper, MushroomYorkieEntity yorkie) {
		CompoundTag data = yorkie.saveWithoutId(new CompoundTag());
		yorkie.discard();
		MushroomYorkieEntity restored = new MushroomYorkieEntity(ModEntities.MUSHROOM_YORKIE, helper.getLevel());
		restored.load(data);
		helper.getLevel().addFreshEntity(restored);
		return restored;
	}
}
