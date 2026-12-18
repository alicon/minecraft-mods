package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.block.ModBlocks;
import dev.alicon.mushroomyorkie.pet.PetNeeds;
import net.minecraft.gametest.framework.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.block.Blocks;

/** Emergency bowl care must coexist with sleep, sit orders, and the daily meal limit. */
public final class DomesticCareGameTests {
	/** A tamed dog at critical hunger can die while its owner is away. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void starvationContinuesWithoutOwnerNearby(GameTestHelper helper) {
		StarvationScenarios.ownerAway(helper);
	}

	/** Tracks expiration while the chunk is unloaded and applies missed starvation on reload. */
	@GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 780)
	public void unloadedStarvationExpiresOwnership(GameTestHelper helper) {
		StarvationScenarios.unloaded(helper);
	}

	/** Both editions exercise the same feeding and inventory examples. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void feedsTreatsAcrossEditions(GameTestHelper helper) {
		TreatScenarios.feed(helper);
	}

	/** An owner can feed normal food, and guest food does not change the dog. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void feedsNormalFood(GameTestHelper helper) {
		PlayerFoodScenarios.feed(helper, false);
	}

	/** A healing meal brings Mushroom back to his owner before the next adventure. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void regroupsAfterHealingMeal(GameTestHelper helper) {
		PlayerFoodScenarios.regroupsAfterHealingMeal(helper);
	}

	/** A bite from the owner must keep the lead attached. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void feedsNormalFoodWhileLeashed(GameTestHelper helper) {
		PlayerFoodScenarios.feed(helper, true);
	}

	/** A second player can borrow a harnessed dog's lead while both dogs keep their owners. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void daycareGuestsShareLeads(GameTestHelper helper) {
		DaycareScenarios.shareLeads(helper);
	}

	/** A sleeping, starving pet may eat; it cannot ignore sitting or eat a second daily meal. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void urgentMealWakesSleepingPet(GameTestHelper helper) {
		MushroomYorkieEntity yorkie = helper.spawn(ModEntities.MUSHROOM_YORKIE, 3, 2, 3);
		yorkie.setNoAi(true);
		var owner = helper.makeMockServerPlayerInLevel();
		owner.setPos(yorkie.getX() - 2, yorkie.getY(), yorkie.getZ());
		yorkie.claimFor(owner);
		yorkie.needs = new PetNeeds(100, 10, 80, 80);
		helper.setBlock(3, 1, 3, Blocks.STONE);
		yorkie.setOnGround(true);
		yorkie.setSleeping(true);
		helper.assertTrue(yorkie.isMushroomSleeping(), "Urgent meal fixture did not start asleep");
		helper.setBlock(4, 2, 3, ModBlocks.DOG_FOOD_BOWL);
		DomesticCareGoal urgent = new DomesticCareGoal(yorkie, true);
		yorkie.setMushroomOrderedToSit(true);
		helper.assertTrue(!urgent.canUse(), "Urgent feeding ignored the explicit sit order");
		yorkie.setMushroomOrderedToSit(false);
		helper.assertTrue(urgent.canUse(), "Starving sleeping pet did not accept an available meal");
		urgent.start();
		urgent.tick();
		helper.assertTrue(!yorkie.isMushroomSleeping(), "Urgent meal did not wake the pet");
		helper.assertTrue(yorkie.needs.hunger() < 100, "Urgent meal did not feed the pet");
		urgent.stop();
		yorkie.needs = new PetNeeds(100, 10, 80, 80);
		helper.setBlock(4, 2, 3, ModBlocks.DOG_FOOD_BOWL);
		helper.assertTrue(!new DomesticCareGoal(yorkie, true).canUse(), "Urgent care bypassed the daily meal limit");
		helper.succeed();
	}
}
