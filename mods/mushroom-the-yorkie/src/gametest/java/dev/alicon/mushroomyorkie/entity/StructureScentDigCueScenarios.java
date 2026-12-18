package dev.alicon.mushroomyorkie.entity;

import java.util.HashSet;
import java.util.Set;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.LiquidBlock;
import net.minecraft.world.level.levelgen.structure.BoundingBox;
import net.minecraft.world.phys.Vec3;

final class StructureScentDigCueScenarios {
	private StructureScentDigCueScenarios() {
	}

	static void leadsThroughOpenCorridorWithoutDigCue(GameTestHelper helper) {
		buildCorridor(helper, false);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(3.5, 1, 3.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, 1, 3);
		dog.claimFor(owner);
		BlockPos portalGoal = helper.absolutePos(new BlockPos(11, 1, 3));
		BoundingBox room = new BoundingBox(portalGoal.getX() - 1, portalGoal.getY(), portalGoal.getZ() - 1,
				portalGoal.getX() + 1, portalGoal.getY() + 2, portalGoal.getZ() + 1);
		dog.structureScentGoal.trackForTest(new StructureScent(StructureScentTarget.STRONGHOLD_PORTAL_ROOM, portalGoal, room));

		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.distanceTo(owner) > 4.5D && dog.getNavigation().isDone(),
						"Mushroom did not stop to wait for his owner in the open corridor: pos=" + dog.position()))
				.thenIdle(10)
				.thenExecute(() -> {
					helper.assertTrue(dog.distanceTo(owner) <= 6.0D && dog.getNavigation().isDone(),
							"Mushroom moved beyond the owner while waiting: distance=" + dog.distanceTo(owner));
					helper.assertTrue(dog.structureScent.digSpot() == null,
							"Mushroom cued through the wall while waiting in an open corridor");
					// The owner follows to the open side of the partition.
					owner.setPos(helper.absoluteVec(new Vec3(6.5, 1, 5.5)));
				})
				.thenWaitUntil(() -> {
					helper.assertTrue(dog.structureScent.digSpot() == null,
							"Mushroom cued through a wall even though an open corridor existed: " + dog.structureScent.digSpot());
					helper.assertTrue(dog.blockPosition().distSqr(portalGoal) <= 9,
							"Mushroom did not lead through the open corridor around the partition: pos=" + dog.position());
				})
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void cuesSealedWallAndResumesAfterMining(GameTestHelper helper) {
		buildCorridor(helper, true);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 1, 3.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 5, 1, 3);
		dog.claimFor(owner);
		BlockPos portalGoal = helper.absolutePos(new BlockPos(11, 1, 3));
		BoundingBox room = new BoundingBox(portalGoal.getX() - 1, portalGoal.getY(), portalGoal.getZ() - 1,
				portalGoal.getX() + 1, portalGoal.getY() + 2, portalGoal.getZ() + 1);
		dog.structureScentGoal.trackForTest(new StructureScent(StructureScentTarget.STRONGHOLD_PORTAL_ROOM, portalGoal, room));
		int expectedWallX = helper.absolutePos(new BlockPos(7, 1, 3)).getX();

		helper.startSequence()
				.thenWaitUntil(() -> {
					BlockPos cued = dog.structureScent.digSpot();
					helper.assertTrue(cued != null && "dig_cue".equals(dog.structureScent.state())
									&& cued.getX() == expectedWallX,
							"Mushroom did not cue the sealing wall: state=" + dog.structureScent.state() + ", digSpot=" + cued);
				})
				.thenExecute(() -> {
					BlockPos cued = dog.structureScent.digSpot();
					level.setBlockAndUpdate(cued, Blocks.AIR.defaultBlockState());
					level.setBlockAndUpdate(cued.above(), Blocks.AIR.defaultBlockState());
					owner.setPos(helper.absoluteVec(new Vec3(6.5, 1, 3.5)));
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.structureScent.digSpot() == null
								&& dog.blockPosition().getX() > expectedWallX,
						"Mushroom did not resume leading through the mined wall: pos=" + dog.position()
								+ ", state=" + dog.structureScent.state()))
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void rejoinsOwnerWhoLeavesDigCue(GameTestHelper helper) {
		var level = helper.getLevel();
		var forcedChunks = keepRouteTicking(helper, new BlockPos(13, 0, 21));
		buildCorridor(helper, true, 21);
		// Keep the nearest possible pawing spot on the reachable face of a thick wall.
		for (int z = 2; z < 21; z++) {
			for (int x = 8; x <= 12; x++) {
				helper.setBlock(x, 1, z, Blocks.STONE_BRICKS);
				helper.setBlock(x, 2, z, Blocks.STONE_BRICKS);
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 1, 3.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 6, 1, 3);
		dog.claimFor(owner);
		var pyramid = helper.absolutePos(new BlockPos(90, 1, 3));
		dog.structureScentGoal.trackForTest(new StructureScent(StructureScentTarget.DESERT_PYRAMID, pyramid));

		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.structureScent.digSpot() != null,
						"No pyramid cue: " + dog.structureScent.state() + " at " + dog.position()))
				.thenExecute(() -> {
					// Leave the wall intact and walk away within normal surface lead range.
					owner.setPos(helper.absoluteVec(new Vec3(5.5, 1, 17.5)));
					helper.assertTrue(dog.distanceTo(owner) > 8 && dog.distanceTo(owner) < 16,
							"The fixture did not reproduce the abandoned dig cue");
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.isAlive() && dog.isOwnedBy(owner)
								&& dog.structureScent.digSpot() == null
								&& dog.distanceToSqr(owner) <= 36,
						"Mushroom did not leave his dig cue and rejoin: distance=" + dog.distanceTo(owner)
								+ ", scent=" + dog.structureScent.state()))
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					owner.discard();
					forcedChunks.forEach(chunk -> level.setChunkForced(chunk.x, chunk.z, false));
					helper.succeed();
				});
	}

	static void rejoinsOwnerWhoTurnsBack(GameTestHelper helper) {
		for (int x = 0; x < 24; x++) {
			for (int z = 0; z < 8; z++) {
				helper.setBlock(x, 0, z, Blocks.STONE);
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(10.5, 1, 4.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 11, 1, 4);
		dog.claimFor(owner);
		var ruins = helper.absolutePos(new BlockPos(-90, 1, 4));
		dog.structureScentGoal.trackForTest(new StructureScent(StructureScentTarget.TRAIL_RUINS, ruins));
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue("leading".equals(dog.structureScent.state()),
						"Mushroom never noticed the ruins"))
				.thenExecute(() -> {
					// A dog running ahead is normal while the owner keeps following.
					dog.setPos(helper.absoluteVec(new Vec3(1.5, 1, 4.5)));
					owner.setPos(helper.absoluteVec(new Vec3(9.5, 1, 4.5)));
				})
				.thenExecuteAfter(5, () -> {
					helper.assertTrue("leading".equals(dog.structureScent.state()), "Mushroom abandoned a willing player");
					// Ki4PEO: the player heads seven blocks back to camp instead.
					owner.setPos(helper.absoluteVec(new Vec3(16.5, 1, 4.5)));
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.distanceTo(owner) <= 3.5,
						"Mushroom kept leading away from camp: " + dog.distanceTo(owner)))
				.thenExecute(() -> {
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void rejoinsStationaryOwnerAfterLosingScentLead(GameTestHelper helper) {
		for (int x = 0; x < 32; x++) {
			for (int z = 0; z < 8; z++) {
				helper.setBlock(x, 0, z, Blocks.SANDSTONE);
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(2.5, 1, 5.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 1, 1, 6);
		dog.claimFor(owner);
		var portal = helper.absolutePos(new BlockPos(-90, 1, 7));
		dog.structureScentGoal.trackForTest(new StructureScent(StructureScentTarget.RUINED_PORTAL, portal));

		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue("leading".equals(dog.structureScent.state()),
						"Mushroom never started the ruined portal scent"))
				.thenExecute(() -> {
					// MJw18E: reproduce the 32.02-block gap on stable footing with the scent already active.
					dog.setPos(helper.absoluteVec(new Vec3(0.25, 1, 7.25)));
					owner.setPos(helper.absoluteVec(new Vec3(31.66, 1, 1.0)));
					helper.assertTrue(Math.abs(dog.distanceTo(owner) - 32.02) < 0.02,
							"The fixture did not reproduce the recorded separation");
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.isAlive() && dog.distanceToSqr(owner) <= 36,
						"Mushroom did not rejoin his stationary owner: distance=" + dog.distanceTo(owner)
								+ ", scent=" + dog.structureScent.state()))
				.thenExecute(() -> {
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void pacesMineshaftLeadForOwner(GameTestHelper helper) {
		for (int x = 0; x < 32; x++) {
			for (int z = 0; z < 8; z++) {
				helper.setBlock(x, 0, z, Blocks.SNOW_BLOCK);
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 1, 3.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 5, 1, 3);
		GameTestSeeds.apply(dog, "mineshaft-lead-pacing");
		dog.claimFor(owner);
		BlockPos target = helper.absolutePos(new BlockPos(27, 1, 3));
		dog.structureScentGoal.trackForTest(new StructureScent(StructureScentTarget.MINESHAFT, target));

		var ownerLeft = new java.util.concurrent.atomic.AtomicBoolean();
		helper.onEachTick(() -> {
			if (!ownerLeft.get()) {
				helper.assertTrue(dog.distanceTo(owner) <= 6.0D,
						"Mushroom left his owner more than six blocks behind: distance=" + dog.distanceTo(owner));
			}
		});
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.distanceTo(owner) > 4.5D,
						"Mushroom did not advance on the mineshaft scent: pos=" + dog.position()))
				.thenIdle(30)
				.thenWaitUntil(() -> helper.assertTrue(dog.getNavigation().isDone(),
						"Mushroom did not stop for his stationary owner: pos=" + dog.position()))
				.thenExecute(() -> owner.setPos(dog.position()))
				.thenWaitUntil(() -> helper.assertTrue(dog.distanceTo(owner) > 2.0D
								&& dog.position().distanceToSqr(Vec3.atCenterOf(target))
								< owner.position().distanceToSqr(Vec3.atCenterOf(target)),
						"Mushroom did not resume toward the mineshaft when his owner caught up: pos=" + dog.position()))
				.thenExecute(() -> {
					ownerLeft.set(true);
					// bxUVJz: the owner left the scent and walked about eleven blocks away.
					owner.setPos(helper.absoluteVec(new Vec3(0.5, 1, 3.5)));
					helper.assertTrue(dog.distanceTo(owner) >= 8.0D, "The owner did not leave the close lead");
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.onGround() && dog.distanceTo(owner) <= 5.0D,
						"Mushroom did not catch up after the owner left: distance=" + dog.distanceTo(owner)))
				.thenExecute(() -> {
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
					owner.discard();
					helper.succeed();
				});
	}

	static void rejoinsOwnerFromShallowCurrentDuringScentLead(GameTestHelper helper) {
		var level = helper.getLevel();
		var forcedChunks = keepRouteTicking(helper, new BlockPos(15, 0, 19));
		for (int x = 0; x < 16; x++) {
			for (int z = 0; z < 20; z++) {
				helper.setBlock(x, 1, z, Blocks.MOSS_BLOCK);
				boolean stream = x >= 7 && x <= 14 && z >= 2 && z <= 4;
				helper.setBlock(x, 2, z, stream
						? Blocks.WATER.defaultBlockState().setValue(LiquidBlock.LEVEL, 14 - x)
						: Blocks.STONE.defaultBlockState());
				helper.setBlock(x, 3, z, z >= 10 ? Blocks.STONE : Blocks.AIR);
				helper.setBlock(x, 4, z, z >= 11 ? Blocks.STONE : Blocks.AIR);
				helper.setBlock(x, 5, z, Blocks.AIR);
				helper.setBlock(x, 6, z, Blocks.AIR);
			}
		}
		helper.setBlock(6, 2, 3, Blocks.AIR);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 3, 7.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 5, 3, 7);
		GameTestSeeds.apply(dog, "shallow-current-scent-lead");
		dog.claimFor(owner);
		dog.structureScentGoal.trackForTest(new StructureScent(StructureScentTarget.MINESHAFT,
				helper.absolutePos(new BlockPos(8, 2, -90))));

		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue("leading".equals(dog.structureScent.state()),
						"Mushroom never started the mineshaft scent"))
				.thenExecute(() -> {
					// qfP8YL: a breathing swimmer at level 7, with the owner 14.01 blocks away on dry ground.
					dog.setPos(helper.absoluteVec(new Vec3(7.228, 2.058, 3.029)));
					owner.setPos(helper.absoluteVec(new Vec3(5.431, 5, 16.604)));
					var water = helper.getLevel().getBlockState(dog.blockPosition());
					helper.assertTrue(water.is(Blocks.WATER) && water.getValue(LiquidBlock.LEVEL) == 7
									&& Math.abs(dog.distanceTo(owner) - 14.01) < 0.01,
							"The fixture did not reproduce the shallow current and owner separation");
					helper.assertTrue(!dog.structureScentGoal.canContinueToUse(),
							"The active scent must yield as soon as Mushroom enters the current");
				})
				.thenWaitUntil(() -> {
					if (dog.isAlive() && dog.isOwnedBy(owner) && !dog.isInWater()
							&& dog.onGround() && dog.distanceToSqr(owner) <= 36) return;
					var navigation = dog.getNavigation();
					var path = navigation.getPath();
					var nextStep = path == null || path.isDone() ? null : path.getNextNode().asBlockPos();
					helper.assertTrue(false, "Mushroom did not return to dry footing near the owner: distance=" + dog.distanceTo(owner)
							+ ", dog=" + dog.position() + ", owner=" + owner.position() + ", dogTick=" + dog.tickCount
							+ ", velocity=" + dog.getDeltaMovement() + ", health=" + dog.getHealth()
							+ ", grounded=" + dog.onGround() + ", wet=" + dog.isInWater() + ", scent=" + dog.structureScent.state()
							+ ", navigationTarget=" + navigation.getTargetPos() + ", nextStep=" + nextStep
							+ ", warnedStep=" + dog.lastWarnedTrailStep);
				})
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					owner.discard();
					forcedChunks.forEach(chunk -> level.setChunkForced(chunk.x, chunk.z, false));
					helper.succeed();
				});
	}

	private static Set<ChunkPos> keepRouteTicking(GameTestHelper helper, BlockPos end) {
		var level = helper.getLevel();
		var firstChunk = new ChunkPos(helper.absolutePos(BlockPos.ZERO));
		var lastChunk = new ChunkPos(helper.absolutePos(end));
		var forcedChunks = new HashSet<ChunkPos>();
		// The route crosses a chunk boundary at some arena origins. Keep the dog ticking throughout the route.
		for (int x = Math.min(firstChunk.x, lastChunk.x); x <= Math.max(firstChunk.x, lastChunk.x); x++) {
			for (int z = Math.min(firstChunk.z, lastChunk.z); z <= Math.max(firstChunk.z, lastChunk.z); z++) {
				if (level.setChunkForced(x, z, true)) forcedChunks.add(new ChunkPos(x, z));
			}
		}
		return forcedChunks;
	}

	private static void buildCorridor(GameTestHelper helper, boolean sealed) {
		buildCorridor(helper, sealed, 7);
	}

	private static void buildCorridor(GameTestHelper helper, boolean sealed, int endZ) {
		for (int x = 1; x <= 13; x++) {
			for (int z = 1; z <= endZ; z++) {
				helper.setBlock(x, 0, z, Blocks.STONE_BRICKS);
				for (int y = 1; y <= 3; y++) {
					boolean perimeter = x == 1 || x == 13 || z == 1 || z == endZ;
					boolean partition = x == 7 && (sealed || z <= 4);
					helper.setBlock(x, y, z, perimeter || partition ? Blocks.STONE_BRICKS : Blocks.AIR);
				}
				helper.setBlock(x, 4, z, Blocks.STONE_BRICKS);
			}
		}
	}
}
