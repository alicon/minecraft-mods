package dev.alicon.mushroomyorkie.entity;

import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.LiquidBlock;
import net.minecraft.world.phys.Vec3;

final class FireEscapeScenarios {
	private FireEscapeScenarios() {
	}

	static void escapesFlowingLava(GameTestHelper helper) {
		// A new flow crossed the Nether bank in ten ticks while the owner waited by the portal.
		buildClearing(helper);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var center = new BlockPos(10, 1, 10);
		owner.setPos(helper.absoluteVec(Vec3.atBottomCenterOf(center.north())));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 10, 1, 10);
		dog.claimFor(owner);
		float initial = dog.getHealth();
		var front = center.west(2);
		helper.setBlock(front.west(), Blocks.LAVA);
		helper.setBlock(front, Blocks.LAVA.defaultBlockState().setValue(LiquidBlock.LEVEL, 1));
		helper.startSequence().thenExecuteAfter(16, () -> {
			helper.assertTrue(horizontalDistance(dog.position(), helper.absolutePos(front)) >= 4.0D,
					"Mushroom waited in the path of flowing lava at " + dog.position());
			helper.assertTrue(dog.getHealth() == initial && !dog.isOnFire(), "Lava reached Mushroom before he escaped");
			dog.discard();
			helper.getLevel().getServer().getPlayerList().remove(owner);
			helper.succeed();
		});
	}

	static void escapesFireFrontAndRegroups(GameTestHelper helper) {
		buildClearing(helper);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		BlockPos center = new BlockPos(10, 1, 10);
		BlockPos lookout = center.north(2);
		BlockPos assembly = center.offset(-6, 0, -2);
		BlockPos firePos = center.west(2);
		helper.setBlock(firePos.below(), Blocks.NETHERRACK);
		helper.setBlock(firePos, Blocks.FIRE);
		owner.setPos(helper.absoluteVec(Vec3.atBottomCenterOf(lookout)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, center.getX(), center.getY(), center.getZ());
		dog.claimFor(owner);
		float startHealth = dog.getHealth();
		BlockPos absFire = helper.absolutePos(firePos);

		helper.startSequence()
				.thenWaitUntil(() -> {
					helper.assertTrue(dog.isAlive() && !dog.isOnFire() && dog.getHealth() == startHealth,
							"Mushroom was harmed by the fire front: health=" + dog.getHealth());
					helper.assertTrue(horizontalDistance(dog.position(), absFire) >= 4.3D,
							"Mushroom stayed too close to the fire front: pos=" + dog.position() + ", fire=" + absFire);
				})
				.thenExecuteAfter(15, () -> {
					helper.assertTrue(horizontalDistance(dog.position(), absFire) >= 4.3D && !dog.isOnFire(),
							"Mushroom walked back into the fire while owner stayed at lookout");
					// A growing fire can advance another block while the owner is still on lookout.
					BlockPos next = firePos.east();
					helper.setBlock(next.below(), Blocks.NETHERRACK);
					helper.setBlock(next, Blocks.FIRE);
					helper.assertTrue(horizontalDistance(dog.position(), helper.absolutePos(next)) >= 5.0D,
							"Mushroom stopped without room for the next block to catch fire: " + dog.position());
					owner.setPos(helper.absoluteVec(Vec3.atBottomCenterOf(assembly)));
					// A new trail appears in the opposite direction just as the owner reaches safety.
					dog.structureScentGoal.trackForTest(new StructureScent(StructureScentTarget.RUINED_PORTAL,
							helper.absolutePos(center.east(100))));
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.distanceTo(owner) <= 3.5D && !dog.isOnFire(),
						"Mushroom did not resume following after fire danger passed: dog=" + dog.position()
								+ ", owner=" + owner.position()))
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void regroupsBeforeTakingAnotherScent(GameTestHelper helper) {
		buildClearing(helper);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 10, 1, 10);
		dog.claimFor(owner);
		dog.setNoAi(true);
		var goal = dog.structureScentGoal;
		var trail = new StructureScent(StructureScentTarget.RUINED_PORTAL,
				helper.absolutePos(new BlockPos(110, 1, 10)));
		// NITMW6: the owner crosses Mushroom's path on the way out of the fire.
		goal.rejoinBeforeLeading();
		owner.setPos(dog.position().add(1, 0, 0));
		goal.trackForTest(trail);
		helper.assertTrue(!goal.canUse(), "Mushroom took a new scent as his owner walked past");
		helper.startSequence()
				.thenExecuteAfter(6, () -> {
					owner.setPos(dog.position().add(6, 0, 0));
					goal.trackForTest(trail);
					helper.assertTrue(!goal.canUse(), "Mushroom left his owner behind after the crossing");
				})
				.thenExecuteAfter(20, () -> {
					owner.setPos(dog.position().add(1, 0, 0));
					goal.trackForTest(trail);
					helper.assertTrue(!goal.canUse(), "Time apart counted toward regrouping");
				})
				.thenExecuteAfter(20, () -> {
					goal.trackForTest(trail);
					helper.assertTrue(goal.canUse(), "Mushroom never resumed leading after regrouping");
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void escapesFireRingWithoutContact(GameTestHelper helper) {
		buildClearing(helper);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		BlockPos center = new BlockPos(10, 1, 10);
		BlockPos lookout = center.north(2);
		List<BlockPos> fires = List.of(center.offset(1, 0, -2), center.east(2), center.offset(-1, 0, 1));
		for (BlockPos fire : fires) {
			helper.setBlock(fire.below(), Blocks.NETHERRACK);
			helper.setBlock(fire, Blocks.FIRE);
		}
		owner.setPos(helper.absoluteVec(Vec3.atBottomCenterOf(lookout)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, center.getX(), center.getY(), center.getZ());
		dog.claimFor(owner);
		float startHealth = dog.getHealth();
		List<BlockPos> absFires = fires.stream().map(helper::absolutePos).toList();

		helper.startSequence()
				.thenWaitUntil(() -> {
					helper.assertTrue(dog.isAlive() && !dog.isOnFire() && dog.getHealth() == startHealth,
							"Mushroom took fire contact in the fire ring: health=" + dog.getHealth());
					double nearest = absFires.stream()
							.mapToDouble(fire -> horizontalDistance(dog.position(), fire)).min().orElse(0.0D);
					helper.assertTrue(nearest >= 4.3D,
							"Mushroom stayed inside the fire ring: pos=" + dog.position() + ", nearest=" + nearest);
				})
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void extinguishesInNearbyWaterWhenBurning(GameTestHelper helper) {
		buildClearing(helper);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		BlockPos center = new BlockPos(10, 1, 10);
		for (int x = 5; x <= 7; x++) {
			for (int z = 9; z <= 11; z++) {
				helper.setBlock(x, 0, z, Blocks.WATER);
			}
		}
		owner.setPos(helper.absoluteVec(Vec3.atBottomCenterOf(center.east(3))));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, center.getX(), center.getY(), center.getZ());
		dog.claimFor(owner);
		dog.igniteForSeconds(8.0F);

		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.isAlive() && !dog.isOnFire() && dog.isInWater(),
						"Burning Mushroom did not enter nearby water to extinguish: pos=" + dog.position()
								+ ", burning=" + dog.isOnFire() + ", inWater=" + dog.isInWater()))
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void escapesFireOnDryLedgeAfterBlast(GameTestHelper helper) {
		// expedition-survival.QeSXaX: replay the second blast's 6.25 HP, fractional positions, and ledge.
		// The fire stands in for the blast aftermath and stays lit for the full survival check.
		for (int x = 5; x <= 17; x++) {
			for (int z = 4; z <= 13; z++) {
				helper.setBlock(x, 0, z, Blocks.COBBLESTONE);
				helper.setBlock(x, 1, z, x <= 12 ? Blocks.COBBLESTONE : Blocks.AIR);
			}
		}
		BlockPos fire = new BlockPos(9, 2, 9);
		helper.setBlock(fire.below(), Blocks.NETHERRACK);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(13.7338D, 1.0D, 9.3D)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 9, 2, 9);
		dog.claimFor(owner);
		dog.setPos(helper.absoluteVec(new Vec3(9.30349D, 2.0D, 9.33229D)));
		dog.setHealth(6.25F);
		BlockPos absFire = helper.absolutePos(fire);

		helper.startSequence()
				.thenExecute(() -> helper.setBlock(fire, Blocks.FIRE))
				.thenExecuteAfter(70, () -> helper.assertTrue(dog.isAlive()
						&& horizontalDistance(dog.position(), absFire) >= 1.6D,
						"Mushroom did not escape the blast fire before the recorded death tick: pos="
								+ dog.position() + ", health=" + dog.getHealth()))
				.thenExecuteAfter(110, () -> {
					helper.assertTrue(level.getBlockState(absFire).is(Blocks.FIRE), "The blast fire went out during the test");
					helper.assertTrue(dog.isAlive() && !dog.isOnFire(), "Mushroom burned after leaving the blast fire");
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	private static void buildClearing(GameTestHelper helper) {
		for (int x = 1; x <= 19; x++) {
			for (int z = 1; z <= 19; z++) {
				helper.setBlock(x, 0, z, Blocks.GRASS_BLOCK);
				for (int y = 1; y <= 4; y++) {
					helper.setBlock(x, y, z, Blocks.AIR);
				}
			}
		}
	}

	private static double horizontalDistance(Vec3 pos, BlockPos block) {
		return Math.hypot(block.getX() + 0.5D - pos.x, block.getZ() + 0.5D - pos.z);
	}
}
