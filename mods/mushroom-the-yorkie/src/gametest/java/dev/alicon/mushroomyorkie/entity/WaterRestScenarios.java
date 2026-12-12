package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.block.DoghouseBlock;
import dev.alicon.mushroomyorkie.block.ModBlocks;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.util.Mth;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;

/** Native rest-state guards must protect both ordinary night sleep and callers requesting a nap. */
final class WaterRestScenarios {
	private WaterRestScenarios() {
	}

	static void nearbyPlayerDoesNotPushASeatedDog(GameTestHelper helper) {
		RoomGameTestFixture.build(helper, 4, 4, false);
		var yorkie = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 2, 2);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		try {
			owner.setPos(yorkie.getX() - 0.3D, yorkie.getY(), yorkie.getZ());
			yorkie.claimFor(owner);
			yorkie.setMushroomOrderedToSit(true);
			helper.assertTrue(yorkie.isOrderedToSit(), "Dry stay order was not accepted");
			owner.push(yorkie);
			yorkie.push(owner);
			helper.assertTrue(yorkie.getDeltaMovement().horizontalDistanceSqr() == 0.0D,
					"A passing player displaced Mushroom during a stay");

			yorkie.setMushroomOrderedToSit(false);
			owner.push(yorkie);
			helper.assertTrue(yorkie.getDeltaMovement().horizontalDistanceSqr() > 0.0D,
					"Mushroom should collide normally after the stay is released");
			helper.succeed();
		} finally {
			yorkie.discard();
			helper.getLevel().getServer().getPlayerList().remove(owner);
		}
	}

	static void waterClearsSleepAndRejectsRest(GameTestHelper helper) {
		long priorTime = helper.getLevel().getDayTime();
		RoomGameTestFixture.build(helper, 4, 4, false);
		MushroomYorkieEntity yorkie = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 2, 2);
		yorkie.setNoAi(true);
		var owner = SurvivalGameTestPlayers.create(helper);
		owner.setPos(yorkie.getX() - 1, yorkie.getY(), yorkie.getZ());
		yorkie.claimFor(owner);
		RoomGameTestFixture.whenCovered(helper, yorkie, () -> {
			try {
				helper.getLevel().setDayTime(18000);
				// NoAI fixture motion does not establish landing; the stone floor is directly below.
				yorkie.setOnGround(true);
				helper.assertTrue(MushroomNightBehavior.shouldSleepAtNight(yorkie, helper.getLevel()), "Dry sheltered night fixture could not sleep");
				yorkie.setSleeping(true);
				helper.assertTrue(yorkie.isMushroomSleeping() && yorkie.isInSittingPose(), "Dry sleep control failed");
				yorkie.setSleeping(false);
				yorkie.setOnGround(false);
				helper.assertTrue(!MushroomNightBehavior.shouldSleepAtNight(yorkie, helper.getLevel()), "An airborne pet could start night sleep before landing");
				yorkie.setSleeping(true);
				helper.assertTrue(!yorkie.isMushroomSleeping(), "A nap caller could sleep during a jump");
				yorkie.setOnGround(true);
				yorkie.setSleeping(true);
				var feet = yorkie.blockPosition();
				var originalPosition = yorkie.position();
				var below = feet.below();
				helper.getLevel().setBlockAndUpdate(below, Blocks.WATER.defaultBlockState());
				yorkie.setPos(feet.getX() + 0.1D, feet.getY(), feet.getZ() + 0.5D);
				yorkie.setOnGround(true);
				yorkie.setSleeping(false);
				helper.assertTrue(!MushroomYorkieStateQueries.isWetForSitting(yorkie), "Edge fixture should have dry feet above water");
				helper.assertTrue(!MushroomNightBehavior.shouldSleepAtNight(yorkie, helper.getLevel()), "An edge-supported pet could sleep with his center over water");
				yorkie.setSleeping(true);
				helper.assertTrue(!yorkie.isMushroomSleeping(), "A nap caller could sleep over an unsupported water edge");
				assertSupportedSleep(helper, yorkie, below, ModBlocks.DOG_BED, 0.25D);
				assertSupportedSleep(helper, yorkie, below, Blocks.OAK_SLAB, 0.5D);
				helper.getLevel().setBlockAndUpdate(below.below(), Blocks.STONE.defaultBlockState());
				assertSupportedSleep(helper, yorkie, below, ModBlocks.DOGHOUSE, 0.25D);
				yorkie.setOnGround(false);
				yorkie.setSleeping(true);
				helper.assertTrue(yorkie.isMushroomSleeping(), "Doghouse visual bed anchor was not accepted over its solid floor");
				for (Direction facing : Direction.Plane.HORIZONTAL) {
					helper.getLevel().setBlockAndUpdate(below, ModBlocks.DOGHOUSE.defaultBlockState().setValue(DoghouseBlock.FACING, facing));
					yorkie.setYRot(facing.getOpposite().toYRot());
					yorkie.setDeltaMovement(0.0D, -0.08D, 0.0D);
					yorkie.setSleeping(true);
					helper.assertTrue(Mth.wrapDegrees(yorkie.getYRot() - facing.toYRot()) == 0.0F, "Sleeper faced away from the doghouse doorway");
					helper.assertTrue(yorkie.getDefaultGravity() == 0.0D && yorkie.getDeltaMovement().y == 0.0D,
							"Doghouse gravity or a pending downward movement could make the sleeper bob");
				}
				yorkie.fallDistance = 12.0F;
				yorkie.setSleeping(true);
				helper.assertTrue(yorkie.fallDistance == 0.0F, "Supported doghouse sleep accumulated a lethal synthetic fall");
				yorkie.setSleeping(false);
				yorkie.fallDistance = 12.0F;
				yorkie.setSleeping(true);
				helper.assertTrue(!yorkie.isMushroomSleeping() && yorkie.fallDistance == 12.0F, "An awake airborne pet gained fall protection from a doghouse");
				yorkie.setOnGround(true);
				yorkie.setSleeping(true);
				yorkie.setOnGround(false);
				helper.getLevel().setBlockAndUpdate(below.below(), Blocks.WATER.defaultBlockState());
				helper.assertTrue(yorkie.getDefaultGravity() > 0.0D, "Removing doghouse support failed to restore gravity");
				yorkie.setSleeping(true);
				helper.assertTrue(!yorkie.isMushroomSleeping(), "Unsupported doghouse over water allowed sleep");
				helper.getLevel().setBlockAndUpdate(below.below(), Blocks.STONE.defaultBlockState());
				helper.getLevel().setBlockAndUpdate(below, Blocks.STONE.defaultBlockState());
				yorkie.setPos(originalPosition);
				yorkie.setOnGround(true);
				yorkie.setSleeping(true);
				helper.assertTrue(yorkie.isMushroomSleeping(), "Water-entry control did not restore dry sleep");
				helper.getLevel().setBlockAndUpdate(feet, Blocks.WATER.defaultBlockState());
				helper.assertTrue(MushroomYorkieStateQueries.isWetForSitting(yorkie), "Water fixture did not wet the pet");
				MushroomSittingPose.preventWaterRest(yorkie);
				helper.assertTrue(!yorkie.isMushroomSleeping() && !yorkie.isInSittingPose(), "Entering water retained sleep/rest pose without a sit order");
				helper.assertTrue(!MushroomNightBehavior.shouldSleepAtNight(yorkie, helper.getLevel()) && !new SleepAtNightGoal(yorkie).canUse(),
						"Sheltered water still allowed the night sleep goal");
				yorkie.setSleeping(true);
				helper.assertTrue(!yorkie.isMushroomSleeping(), "A nap caller could reapply sleep while wet");
				yorkie.setMushroomOrderedToSit(true);
				helper.assertTrue(!yorkie.isOrderedToSit() && !yorkie.isInSittingPose(), "Wet sit request was accepted");
				helper.getLevel().setBlockAndUpdate(feet, Blocks.AIR.defaultBlockState());
				helper.assertTrue(MushroomNightBehavior.shouldSleepAtNight(yorkie, helper.getLevel()), "Dry nighttime sleep did not become eligible again");
				yorkie.setSleeping(true);
				helper.assertTrue(yorkie.isMushroomSleeping() && yorkie.isInSittingPose(), "Dry sleep could not resume after leaving water");
				helper.succeed();
			} finally {
				yorkie.discard();
				helper.getLevel().setDayTime(priorTime);
			}
		});
	}

	private static void assertSupportedSleep(GameTestHelper helper, MushroomYorkieEntity yorkie, BlockPos below, Block block, double height) {
		helper.getLevel().setBlockAndUpdate(below, block.defaultBlockState());
		yorkie.setPos(below.getX() + 0.5D, below.getY() + height, below.getZ() + 0.5D);
		yorkie.setOnGround(true);
		yorkie.setSleeping(true);
		helper.assertTrue(yorkie.isMushroomSleeping(), "Dry thin support could not sleep: " + block);
	}
}
