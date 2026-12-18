package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.MoverType;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.SnowLayerBlock;
import net.minecraft.world.phys.Vec3;

import java.util.function.BiConsumer;

final class ExpeditionFootingScenarios {
	private ExpeditionFootingScenarios() {
	}

	static void endReturnOntoCanopy(GameTestHelper helper) {
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 2, 2);
		var owner = helper.absolutePos(new BlockPos(6, 5, 6));
		var landing = owner.east();
		var level = helper.getLevel();
		level.setBlockAndUpdate(landing.below(), Blocks.SPRUCE_LEAVES.defaultBlockState());
		level.setBlockAndUpdate(landing, Blocks.SNOW.defaultBlockState());
		helper.assertTrue(Vec3.atBottomCenterOf(landing).equals(
				MushroomExpeditionFooting.findOwnerTravelLanding(level, dog, owner)),
				"Mushroom needs a portal landing on the snow-dusted spruce canopy");
		helper.succeed();
	}

	static void followsCliffBend(GameTestHelper helper) {
		// Surface heights from the expedition fall, with the ravine floor twelve blocks below the rim.
		int[][] surface = {
			{10, 10, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0},
			{10, 10, 9, 7, 0, 0, 0, 0, 0, 0, 0, 0},
			{10, 10, 9, 8, 0, 0, 0, 0, 0, 0, 0, 0},
			{10, 10, 10, 8, 5, 0, 0, 0, 0, 0, 0, 0},
			{10, 11, 10, 9, 8, 0, 0, 0, 0, 0, 0, 0},
			{10, 11, 10, 9, 8, 7, 0, 0, 0, 0, 0, 0},
			{10, 11, 10, 10, 9, 8, 7, 0, 0, 0, 0, 0},
			{10, 11, 10, 10, 10, 9, 8, 8, 0, 0, 0, 0},
			{10, 11, 11, 10, 10, 10, 10, 9, 8, 7, 7, 7},
			{10, 10, 11, 11, 11, 11, 11, 11, 10, 10, 9, 8},
		};
		for (int z = 0; z < surface.length; z++) {
			for (int x = 0; x < surface[z].length; x++) {
				for (int y = 0; y <= surface[z][x]; y++) {
					helper.setBlock(x + 1, y, z + 1, Blocks.STONE);
				}
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, 9, 4);
		dog.claimFor(owner);
		dog.setHealth(1.0F);
		dog.setPos(helper.absoluteVec(new Vec3(4.98, 9, 4.41)));
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 10, 5.46)));
		// The owner stays on the recorded Survival route; the dog chooses and walks its own path.
		int[] ticks = {20, 34, 54, 76, 96, 115, 129};
		Vec3[] positions = {
			new Vec3(5.70, 9, 5.40), new Vec3(5.52, 9, 6.31), new Vec3(6.71, 8, 6.43),
			new Vec3(6.49, 9, 7.49), new Vec3(7.71, 8, 7.55), new Vec3(7.66, 9, 8.45), new Vec3(8.35, 9, 8.56),
		};
		for (int index = 0; index < ticks.length; index++) {
			Vec3 position = helper.absoluteVec(positions[index]);
			helper.runAfterDelay(ticks[index], () -> owner.setPos(position));
		}
		// The lowest supported shelf has a floor at Y=5. The ravine floor is at Y=0.
		var minimumY = helper.absoluteVec(new Vec3(0, 6, 0)).y;
		Runnable checkFooting = () ->
				helper.assertTrue(dog.isAlive() && dog.getHealth() == 1.0F && dog.getY() >= minimumY,
						"Mushroom lost safe footing at " + dog.position() + ", minimum Y=" + minimumY
								+ ", health=" + dog.getHealth() + ", damage=" + dog.getLastDamageSource());
		helper.startSequence().thenExecuteFor(160, checkFooting)
				.thenExecute(() -> {
					// Connect the lower shelf to the owner's route with two supported steps.
					for (int y = 1; y <= 6; y++) {
						helper.setBlock(6, y, 4, Blocks.STONE);
						helper.setBlock(6, y, 5, Blocks.STONE);
					}
					helper.setBlock(6, 7, 5, Blocks.STONE);
				})
				.thenWaitUntil(() -> {
					checkFooting.run();
					var separation = dog.position().subtract(owner.position());
					helper.assertTrue((separation.horizontalDistanceSqr() <= 4 && Math.abs(separation.y) <= 2)
							|| dog.lastWarnedTrailStep != null,
							"Mushroom neither followed the owner nor warned at the bend; dog=" + dog.position()
									+ ", owner=" + owner.position());
				})
				.thenExecuteFor(25, checkFooting)
				.thenExecute(() -> {
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void rejoinsFromQuarryShelf(GameTestHelper helper) {
		// The recorded north route began two blocks above the dog's grass shelf.
		int[] tops = {9, 9, 9, 8, 6, 4};
		for (int i = 0; i < tops.length; i++) {
			int z = i + 2;
			for (int x = 4; x <= 8; x++) {
				helper.setBlock(x, 0, z, Blocks.STONE);
			}
			for (int y = 1; y <= tops[i]; y++) {
				helper.setBlock(6, y, z, Blocks.DIRT);
			}
			for (int y = 1; y <= (z == 7 ? 7 : 9); y++) {
				helper.setBlock(5, y, z, Blocks.STONE);
			}
		}
		helper.setBlock(6, 4, 7, Blocks.GRASS_BLOCK);
		helper.setBlock(6, 0, 8, Blocks.STONE);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(6.5, 10, 2.5)));
		var shelf = helper.absoluteVec(new Vec3(6.5, 5, 7.95));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 6, 5, 7);
		dog.setPos(shelf);
		dog.claimFor(owner);
		var identity = dog.getUUID();
		float health = dog.getHealth();
		Runnable checkHealth = () -> helper.assertTrue(dog.isAlive() && dog.getHealth() == health,
				"Mushroom fell or took damage at the quarry shelf: " + dog.position());
		helper.startSequence().thenExecuteFor(45, () -> {
					checkHealth.run();
					helper.assertTrue(dog.blockPosition().equals(BlockPos.containing(shelf)),
							"Mushroom left the isolated shelf before it had a safe exit: " + dog.position());
				})
				.thenExecute(() -> {
					// Keep the dog's floor and the west wall. Lower the four steps toward the owner.
					for (int z = 3; z <= 6; z++) {
						int floor = 11 - z;
						for (int y = floor + 1; y <= tops[z - 2]; y++) {
							helper.setBlock(6, y, z, Blocks.AIR);
						}
					}
				})
				.thenWaitUntil(() -> {
					checkHealth.run();
					var firstStep = helper.absolutePos(new BlockPos(6, 6, 6));
					helper.assertTrue(dog.blockPosition().equals(firstStep) && dog.onGround(),
							"Mushroom did not walk onto the first supported step: " + dog.position());
				})
				.thenWaitUntil(() -> {
					checkHealth.run();
					helper.assertTrue(dog.getUUID().equals(identity) && dog.isOwnedBy(owner)
									&& dog.onGround() && dog.distanceToSqr(owner) <= 4,
							"The original Mushroom did not climb to his owner: " + dog.position());
				})
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void keepsPawsClearOfLava(GameTestHelper helper) {
		// JUibPu: the center stayed on cobblestone while the edge of the dog reached flowing lava.
		for (int x = 1; x <= 6; x++) {
			for (int z = 2; z <= 5; z++) {
				helper.setBlock(x, 5, z, Blocks.COBBLESTONE);
			}
		}
		helper.setBlock(4, 6, 3, Blocks.LAVA);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(2.5, 6, 3.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 3, 6, 3);
		dog.claimFor(owner);
		dog.setNoAi(true);
		var start = helper.absoluteVec(new Vec3(3.5, 6, 3.5));
		var edge = helper.absoluteVec(new Vec3(3.96, 6, 3.5));
		helper.startSequence().thenExecute(() -> {
			var beside = helper.absoluteVec(new Vec3(3.5, 6, 2.5));
			dog.setPos(beside);
			dog.setOnGround(true);
			dog.move(MoverType.SELF, start.subtract(beside));
			helper.assertTrue(dog.position().distanceToSqr(start) < 0.001D, "Mushroom could not walk along the bank");
			dog.setPos(start);
			dog.setOnGround(true);
			dog.move(MoverType.SELF, edge.subtract(start));
			helper.assertTrue(dog.blockPosition().equals(BlockPos.containing(start)), "Unexpected step off the bank");
		}).thenExecuteFor(4, () -> helper.assertTrue(!dog.isInLava() && !dog.isOnFire(),
				"Lava touched Mushroom from the adjacent block at " + dog.position()))
				.thenExecute(() -> {
					dog.setPos(edge);
					// The first step away can still leave part of the body in contact.
					var retreat = start.subtract(edge).scale(0.2D);
					dog.move(MoverType.SELF, retreat);
					helper.assertTrue(dog.position().distanceToSqr(edge.add(retreat)) < 0.001D,
							"Mushroom could not back away from lava");
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void landsClearOfLava(GameTestHelper helper) {
		// dfEg8L: a three-block drop onto soul sand put a paw just below the neighboring lava surface.
		helper.setBlock(2, 5, 3, Blocks.SOUL_SAND);
		helper.setBlock(3, 2, 3, Blocks.SOUL_SAND);
		helper.setBlock(4, 2, 3, Blocks.LAVA);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(2.5, 5.875, 3.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 6, 3);
		dog.claimFor(owner);
		dog.setNoAi(true);
		var brink = helper.absoluteVec(new Vec3(3.68, 5.64, 3.5));
		var edge = helper.absoluteVec(new Vec3(3.94, 5.39, 3.5));
		helper.startSequence().thenExecute(() -> {
			dog.setPos(brink);
			dog.setOnGround(false);
			dog.move(MoverType.SELF, edge.subtract(brink));
			helper.assertTrue(dog.position().subtract(brink).horizontalDistanceSqr() < 0.001D,
					"Mushroom stepped over lava while descending to soul sand at " + dog.position());
			helper.setBlock(4, 2, 3, Blocks.STONE);
			dog.setPos(brink);
			dog.setOnGround(false);
			dog.move(MoverType.SELF, edge.subtract(brink));
			helper.assertTrue(dog.position().distanceToSqr(edge) < 0.001D, "Mushroom refused the dry landing");
			dog.discard();
			helper.getLevel().getServer().getPlayerList().remove(owner);
			helper.succeed();
		});
	}

	static void cliffMomentumStopsOnFooting(GameTestHelper helper) {
		for (int x = 1; x <= 7; x++) {
			for (int z = 2; z <= 6; z++) {
				helper.setBlock(x, 0, z, Blocks.STONE);
				if (x <= 2 || z >= 4) {
					helper.setBlock(x, 5, z, Blocks.STONE);
				}
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 1, 6, 3);
		dog.claimFor(owner);
		dog.setHealth(1.0F);
		var identity = dog.getUUID();
		owner.setPos(helper.absoluteVec(new Vec3(6.5, 6, 4.5)));
		var brink = helper.absoluteVec(new Vec3(2.83, 6, 3.5));
		var offEdge = helper.absoluteVec(new Vec3(3.40, 6, 3.5));
		helper.startSequence().thenWaitUntil(() -> helper.assertTrue(
				!dog.getNavigation().isDone(), "Mushroom did not start following the owner"))
				.thenExecute(() -> {
					// Stage the accumulated stride between two path nodes. Let the native movement consume it.
					dog.setPos(brink);
					dog.setOnGround(true);
					dog.move(MoverType.SELF, offEdge.subtract(brink).add(0, -0.08, 0));
					helper.assertTrue(dog.position().distanceToSqr(brink) < 0.04 && dog.lastWarnedTrailStep != null,
							"Mushroom's following stride crossed onto the unsupported column at " + dog.position());
				})
				.thenExecuteAfter(12, () -> {
					helper.assertTrue(dog.isAlive() && dog.getHealth() == 1.0F
							&& dog.getY() >= brink.y - 0.05, "Mushroom fell after braking at the bend");
					helper.setBlock(3, 5, 3, Blocks.STONE);
					helper.setBlock(4, 5, 3, Blocks.STONE);
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.isAlive() && dog.isOwnedBy(owner)
						&& dog.getUUID().equals(identity) && dog.distanceToSqr(owner) <= 4,
						"Mushroom did not rejoin the owner after the bend was widened"))
				.thenExecute(() -> {
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void arrowKnockbackStopsAtLedge(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		// HQOMaV: the third 2.8 HP arrow hit at y=66, with the ravine floor at y=54.
		for (int x = 1; x <= 7; x++) {
			for (int z = 1; z <= 9; z++) {
				helper.setBlock(x, 0, z, Blocks.NETHERRACK);
				if (z <= 5 && x >= 3) {
					helper.setBlock(x, x == 3 ? 11 : 12, z, Blocks.CRIMSON_NYLIUM);
				}
			}
		}
		helper.setBlock(4, 11, 6, Blocks.CRIMSON_NYLIUM);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(5.50, 13, 4.21)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, 13, 4);
		dog.claimFor(owner);
		dog.setHealth(6.4F);
		var start = helper.absoluteVec(new Vec3(4.06, 13, 4.67));
		var piglin = helper.spawn(EntityType.PIGLIN, 5, 13, 1);
		piglin.setNoAi(true);
		piglin.setImmuneToZombification(true);
		piglin.setPos(helper.absoluteVec(new Vec3(5.70, 14, 0.30)));
		helper.startSequence().thenWaitUntil(() -> helper.assertTrue(dog.onGround(), "Mushroom did not reach the ledge"))
				.thenExecute(() -> {
					dog.setPos(start);
					var arrow = helper.spawn(EntityType.ARROW, 4, 13, 4);
					arrow.setOwner(piglin);
					arrow.setPos(start.add(0.15, 0.3, -0.4));
					arrow.setDeltaMovement(-0.36, -0.04, 1.0);
					hurt.accept(dog, level.damageSources().arrow(arrow, piglin));
					arrow.discard();
					helper.assertTrue(Math.abs(dog.getHealth() - 3.6F) < 0.01F,
							"The Piglin arrow did not leave Mushroom at 3.6 HP");
				})
				.thenExecuteAfter(3, () -> helper.assertTrue(dog.position().subtract(start).horizontalDistanceSqr() > 0.01,
						"The arrow did not knock Mushroom back on supported ground"))
				.thenExecuteFor(35, () -> helper.assertTrue(dog.isAlive() && dog.getY() >= start.y - 1.01,
						"Arrow knockback carried Mushroom off the ledge at " + dog.position()))
				.thenExecute(() -> {
					dog.discard();
					piglin.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void meleeKnockbackStopsAboveLava(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		// expedition-survival.RUKT5E: a 5.6 HP Piglin hit at the edge of the y=68 shelf.
		// Keep the surveyed lip and relative positions, with a shorter drop to fit the arena.
		for (int x = 3; x <= 6; x++) {
			for (int z = 9; z <= 11; z++) {
				helper.setBlock(x, 0, z, Blocks.NETHERRACK);
				helper.setBlock(x, 1, z, Blocks.LAVA);
			}
		}
		helper.setBlock(4, 9, 8, Blocks.CRIMSON_NYLIUM);
		helper.setBlock(3, 10, 8, Blocks.NETHERRACK);
		helper.setBlock(3, 10, 9, Blocks.CRIMSON_NYLIUM);
		helper.setBlock(9, 14, 1, Blocks.NETHERRACK);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(9.5, 15, 1.34)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, 10, 8);
		dog.claimFor(owner);
		dog.setHealth(10.4F);
		var start = helper.absoluteVec(new Vec3(4.21, 10, 8.98));
		var piglin = helper.spawn(EntityType.PIGLIN, 4, 10, 8);
		piglin.setNoAi(true);
		piglin.setImmuneToZombification(true);
		helper.startSequence().thenExecute(() -> {
					dog.setPos(start);
					dog.setOnGround(true);
					piglin.setPos(helper.absoluteVec(new Vec3(4.90, 10.08, 8.63)));
					hurt.accept(dog, level.damageSources().mobAttack(piglin));
					piglin.discard();
					helper.assertTrue(Math.abs(dog.getHealth() - 4.8F) < 0.01F,
							"The Piglin hit did not leave Mushroom at 4.8 HP");
					// Replay the displacement between the samples at ticks 2350 and 2357.
					var afterHit = helper.absoluteVec(new Vec3(4.21, 10.42, 9.17));
					dog.move(MoverType.SELF, afterHit.subtract(start));
					helper.assertTrue(dog.position().subtract(start).horizontalDistanceSqr() < 0.01D,
							"Melee knockback crossed the shelf lip at " + dog.position());
				})
				.thenExecuteFor(45, () -> helper.assertTrue(dog.isAlive() && !dog.isInLava() && dog.getY() >= start.y - 0.01D,
						"Melee knockback carried Mushroom off the shelf above lava at " + dog.position()))
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void snowShelfDoesNotCatchAFall(GameTestHelper helper) {
		for (int x = 1; x <= 4; x++) {
			for (int z = 2; z <= 4; z++) {
				helper.setBlock(x, x < 3 ? 5 : 1, z, Blocks.STONE);
				if (x >= 3) {
					helper.setBlock(x, 2, z, Blocks.SNOW.defaultBlockState().setValue(SnowLayerBlock.LAYERS, 7));
				}
			}
		}
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 1, 6, 3);
		dog.claimFor(owner);
		dog.setHealth(1.0F);
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 2.875, 3.5)));
		var brink = helper.absoluteVec(new Vec3(2.83, 6, 3.5));
		var overSnow = helper.absoluteVec(new Vec3(3.45, 6, 3.5));
		helper.startSequence().thenExecute(() -> {
			dog.setPos(brink);
			dog.setOnGround(true);
			dog.move(MoverType.SELF, overSnow.subtract(brink).add(0, -0.08, 0));
			helper.assertTrue(dog.position().subtract(brink).horizontalDistanceSqr() < 0.01
					&& dog.lastWarnedTrailStep != null, "Mushroom mistook thin snow below a drop for a safe landing");
		}).thenExecuteAfter(8, () -> {
			helper.assertTrue(dog.isAlive() && dog.getHealth() == 1.0F && dog.getY() >= brink.y - 0.05,
					"The expedition dog fell from the snowy shelf");
			dog.discard();
			level.getServer().getPlayerList().remove(owner);
			helper.succeed();
		});
	}

	static void staysWithinReachOfOwner(GameTestHelper helper) {
		helper.setBlock(2, 5, 3, Blocks.STONE);
		helper.setBlock(3, 2, 3, Blocks.STONE);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 6, 3);
		dog.claimFor(owner);
		var brink = helper.absoluteVec(new Vec3(2.83, 6, 3.5));
		var side = helper.absoluteVec(new Vec3(3.45, 6, 3.5));
		var step = side.subtract(brink).add(0, -0.08, 0);
		owner.setPos(helper.absoluteVec(new Vec3(1.5, 6, 3.5)));
		dog.setPos(brink);
		dog.setOnGround(true);
		dog.move(MoverType.SELF, step);
		helper.assertTrue(dog.position().subtract(brink).horizontalDistanceSqr() < 0.01,
				"Mushroom left his owner on a ledge he cannot climb back up");

		helper.setBlock(3, 4, 3, Blocks.STONE);
		dog.setOnGround(true);
		dog.move(MoverType.SELF, step);
		helper.assertTrue(dog.position().subtract(side).horizontalDistanceSqr() < 0.01,
				"A healthy Mushroom refused an ordinary step down");

		helper.setBlock(3, 4, 3, Blocks.AIR);
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 3, 3.5)));
		dog.setPos(brink);
		dog.setOnGround(true);
		dog.move(MoverType.SELF, step);
		helper.assertTrue(dog.position().subtract(side).horizontalDistanceSqr() < 0.01,
				"Mushroom refused to descend safely toward his owner");
		dog.discard();
		helper.getLevel().getServer().getPlayerList().remove(owner);
		helper.succeed();
	}

	static void injuredDogAvoidsLowerSideShelf(GameTestHelper helper) {
		for (int x = 1; x <= 4; x++) {
			for (int z = 2; z <= 4; z++) {
				helper.setBlock(x, x <= 2 ? 5 : 4, z, Blocks.STONE);
			}
		}
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 6, 3);
		dog.claimFor(owner);
		dog.setHealth(6.0F);
		owner.setPos(helper.absoluteVec(new Vec3(1.5, 6, 3.5)));
		var brink = helper.absoluteVec(new Vec3(2.83, 6, 3.5));
		var side = helper.absoluteVec(new Vec3(3.45, 6, 3.5));
		helper.startSequence().thenExecute(() -> {
			dog.setPos(brink);
			dog.setOnGround(true);
			dog.hurtFromNeglect(level, 1.0F);
			helper.assertTrue(dog.getHealth() == 5.0F && dog.hurtTime > 0, "The starvation damage did not reach Mushroom");
			dog.move(MoverType.SELF, side.subtract(brink).add(0, -0.08, 0));
			helper.assertTrue(dog.position().subtract(brink).horizontalDistanceSqr() < 0.01
					&& dog.lastWarnedTrailStep != null, "A starvation tick let Mushroom step down off a safe ledge");
		}).thenExecuteAfter(8, () -> {
			helper.assertTrue(dog.isAlive() && dog.getHealth() == 5.0F, "Mushroom was hurt while waiting beside the shelf");
			helper.setBlock(3, 5, 3, Blocks.STONE);
			dog.setPos(brink);
			dog.setOnGround(true);
			dog.move(MoverType.SELF, side.subtract(brink));
			helper.assertTrue(dog.position().distanceToSqr(side) < 0.01, "Mushroom still refused the supported continuation");
			helper.setBlock(3, 5, 3, Blocks.AIR);
			helper.setBlock(3, 4, 3, Blocks.AIR);
			helper.setBlock(3, 2, 3, Blocks.STONE);
			owner.setPos(helper.absoluteVec(new Vec3(4.5, 5, 3.5)));
			dog.setPos(brink);
			dog.setOnGround(true);
			dog.move(MoverType.SELF, side.subtract(brink).add(0, -0.08, 0));
			helper.assertTrue(dog.position().subtract(brink).horizontalDistanceSqr() < 0.01,
					"An injured Mushroom dropped below his close owner to take a shortcut");
			helper.setBlock(3, 4, 3, Blocks.STONE);
			dog.move(MoverType.SELF, side.subtract(brink).add(0, -0.08, 0));
			helper.assertTrue(dog.position().subtract(side).horizontalDistanceSqr() < 0.01,
					"Mushroom did not take a supported step down to his owner's level");
			dog.discard();
			level.getServer().getPlayerList().remove(owner);
			helper.succeed();
		});
	}

	static void airborneStrideBelowOverhang(GameTestHelper helper) {
		for (int x = 1; x <= 7; x++) {
			for (int z = 2; z <= 4; z++) {
				helper.setBlock(x, 0, z, Blocks.STONE);
				if (x <= 2 || x >= 5) {
					helper.setBlock(x, 4, z, Blocks.STONE);
				}
			}
		}
		helper.setBlock(3, 6, 3, Blocks.STONE);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 1, 5, 3);
		dog.claimFor(owner);
		var identity = dog.getUUID();
		float startingHealth = dog.getHealth();
		owner.setPos(helper.absoluteVec(new Vec3(6.5, 5, 3.5)));
		var brink = helper.absoluteVec(new Vec3(2.84, 5.2, 3.5));
		var underOverhang = helper.absoluteVec(new Vec3(3.45, 5.1, 3.5));
		helper.startSequence().thenExecute(() -> {
					// The previous step has already lifted the feet above the bank.
					dog.setPos(brink);
					dog.setOnGround(false);
					dog.move(MoverType.SELF, underOverhang.subtract(brink));
					var horizontalStride = dog.position().subtract(brink).horizontalDistanceSqr();
					helper.assertTrue(horizontalStride < 0.01 && dog.lastWarnedTrailStep != null,
							"Mushroom followed an overhang instead of checking for a landing below his feet");
				})
				.thenExecuteAfter(12, () -> {
					helper.assertTrue(dog.isAlive() && dog.getHealth() == startingHealth && dog.getY() >= brink.y - 0.25,
							"Mushroom fell after braking below the overhang");
					for (int z = 2; z <= 4; z++) {
						helper.setBlock(3, 4, z, Blocks.STONE);
						helper.setBlock(4, 4, z, Blocks.STONE);
					}
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.isAlive() && dog.getUUID().equals(identity)
						&& dog.isOwnedBy(owner) && dog.distanceToSqr(owner) <= 4,
						"The original Mushroom did not rejoin after the ledge was supported, dog=" + dog.position()
								+ ", owner=" + owner.position() + ", warning=" + dog.lastWarnedTrailStep))
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}
}
