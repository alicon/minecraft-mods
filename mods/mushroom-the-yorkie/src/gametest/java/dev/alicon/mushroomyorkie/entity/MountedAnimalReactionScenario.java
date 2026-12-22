package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.phys.Vec3;

final class MountedAnimalReactionScenario {
	private MountedAnimalReactionScenario() {
	}

	static void excludesOwnersMountFromBarking(GameTestHelper helper) {
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(2.5, 2, 2.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 3, 2, 2);
		dog.claimFor(owner);
		var horse = helper.spawn(EntityType.HORSE, 5, 2, 2);
		var barking = new BarkAtPeacefulMobsGoal(dog);
		helper.assertTrue(barking.canUse(), "Mushroom did not notice the unfamiliar horse");
		barking.start();
		helper.assertTrue(barking.canContinueToUse(), "Mushroom stopped reacting to the horse before mounting");

		horse.setTamed(true);
		helper.assertTrue(owner.startRiding(horse), "Survival test player could not mount the tamed horse");
		helper.assertTrue(!barking.canContinueToUse(), "Mushroom kept barking at the horse after the owner mounted");
		barking.stop();
		helper.assertTrue(!barking.canUse(), "Mushroom restarted barking at the owner's mount");

		helper.spawn(EntityType.SHEEP, 6, 2, 3);
		helper.assertTrue(barking.canUse(), "Mounting also stopped Mushroom noticing a different animal");
		dog.setMushroomOrderedToSit(true);
		helper.assertTrue(!barking.canUse(), "An unfamiliar animal overrode the owner's sit order");
		helper.succeed();
	}
}
