package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.ai.goal.GoalSelector;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class MountedAnimalReactionScenario {
	private MountedAnimalReactionScenario() {
	}

	static void excludesOwnersMountFromBarking(GameTestHelper helper, GoalSelector goals) {
		for (var pos : BlockPos.betweenClosed(new BlockPos(0, 1, 0), new BlockPos(8, 1, 6))) {
			helper.setBlock(pos, Blocks.GRASS_BLOCK);
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(2.5, 2, 2.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 3, 2, 2);
		dog.claimFor(owner);
		dog.setOnGround(true);
		var horse = helper.spawn(EntityType.HORSE, 6, 2, 2);
		var barking = new BarkAtPeacefulMobsGoal(dog);
		goals.addGoal(0, barking);
		var wrapped = goals.getAvailableGoals().iterator().next();
		goals.tick();
		helper.assertTrue(wrapped.isRunning() && barking.isChasing(horse), "Mushroom did not notice the unfamiliar horse");
		helper.assertTrue(!dog.getNavigation().isDone(), "Mushroom did not start navigating toward the unfamiliar horse");

		horse.setTamed(true);
		helper.assertTrue(owner.startRiding(horse), "Survival test player could not mount the tamed horse");
		goals.tickRunningGoals(false);
		helper.assertTrue(wrapped.isRunning(), "The running-goal pass unexpectedly cleaned up the wrapper");
		helper.assertTrue(!barking.pursuedOwnersMount(horse), "A pursuit command targeted the owner's mount");
		helper.assertTrue(!barking.isChasing(horse) && dog.getNavigation().isDone(),
				"The running-goal pass did not stop pursuing the owner's mount");
		goals.tick();
		helper.assertTrue(!wrapped.isRunning(), "Mushroom restarted barking at the owner's mount");

		var sheep = helper.spawn(EntityType.SHEEP, 6, 2, 3);
		goals.tick();
		helper.assertTrue(wrapped.isRunning() && barking.isChasing(sheep),
				"Mounting also stopped Mushroom noticing a different animal");
		dog.setMushroomOrderedToSit(true);
		goals.tick();
		helper.assertTrue(!wrapped.isRunning(), "An unfamiliar animal overrode the owner's sit order");
		helper.succeed();
	}
}
