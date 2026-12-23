package dev.alicon.mushroomyorkie.entity;

import java.util.Objects;
import java.util.Set;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;

final class OwnerTravelScenario {
	private OwnerTravelScenario() {
	}

	static void staysWithOwnerPastDistantNetherMob(GameTestHelper helper) {
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var server = helper.getLevel().getServer();
		var nether = Objects.requireNonNull(server.getLevel(Level.NETHER));
		var start = new BlockPos(18, 90, 18);
		for (var tile : BlockPos.betweenClosed(start.offset(-1, -1, -1), start.offset(12, 3, 1))) {
			nether.setBlockAndUpdate(tile, tile.getY() < start.getY() ? Blocks.NETHERRACK.defaultBlockState() : Blocks.AIR.defaultBlockState());
		}
		owner.teleportTo(nether, start.getX() + 0.5, start.getY(), start.getZ() + 0.5, Set.of(), 0, 0, false);
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(nether, EntitySpawnReason.TRIGGERED));
		var piglin = Objects.requireNonNull(EntityType.PIGLIN.create(nether, EntitySpawnReason.TRIGGERED));
		var blaze = Objects.requireNonNull(EntityType.BLAZE.create(nether, EntitySpawnReason.TRIGGERED));
		try {
			dog.setPos(owner.getX() + 1, owner.getY(), owner.getZ());
			dog.claimFor(owner);
			piglin.setPos(owner.getX() + 10, owner.getY(), owner.getZ());
			var goal = new HesitantHostileMobGoal(dog);
			helper.assertTrue(!goal.isThreat(piglin), "Mushroom considered pursuing a distant Nether mob away from his owner");
			blaze.setPos(owner.getX() + 3, owner.getY(), owner.getZ());
			helper.assertTrue(!goal.isThreat(blaze), "Mushroom considered charging a nearby mob that was not attacking");
			blaze.setTarget(owner);
			helper.assertTrue(goal.isThreat(blaze), "A visible Nether mob attacking nearby should still trigger defense");
			owner.setPos(owner.getX() - 5, owner.getY(), owner.getZ());
			helper.assertTrue(!goal.isThreat(blaze), "Mushroom kept pursuing the mob after the owner withdrew");
		} finally {
			server.getPlayerList().remove(owner);
		}
		helper.succeed();
	}

	static void waitsForSafeFooting(GameTestHelper helper) {
		var destination = helper.getLevel();
		var server = destination.getServer();
		var end = Objects.requireNonNull(server.getLevel(Level.END));
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var arrival = helper.absolutePos(new BlockPos(8, 5, 8));
		for (var pos : BlockPos.betweenClosed(arrival.offset(-3, -2, -3), arrival.offset(3, 2, 3))) {
			destination.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		var approach = new BlockPos(33, 90, 33);
		end.setBlockAndUpdate(approach.below(), Blocks.END_STONE.defaultBlockState());
		owner.teleportTo(end, approach.getX() + 0.5, approach.getY(), approach.getZ() + 0.5, Set.of(), 0, 0, false);
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(end, EntitySpawnReason.TRIGGERED));
		dog.setPos(owner.position());
		dog.setNoAi(true);
		dog.claimFor(owner);
		end.addFreshEntity(dog);
		var id = dog.getUUID();

		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(end.getEntity(id) == dog, "Mushroom must be loaded in the End"))
				.thenExecute(() -> {
					owner.teleportTo(destination, arrival.getX() + 0.5, arrival.getY(), arrival.getZ() + 0.5,
							Set.of(), 0, 0, false);
					helper.assertTrue(end.getEntity(id) == dog && destination.getEntity(id) == null,
							"Mushroom must wait when the Overworld arrival has no support");
				})
				.thenExecuteAfter(8, () ->
						destination.setBlockAndUpdate(arrival.east().below(), Blocks.OAK_LEAVES.defaultBlockState()))
				.thenExecuteAfter(17, () -> {
					var arrived = destination.getEntity(id);
					try {
						helper.assertTrue(arrived instanceof MushroomYorkieEntity original && original.isAlive()
								&& original.belongsTo(owner) && original.blockPosition().equals(arrival.east())
								&& end.getEntity(id) == null, "The original Mushroom must follow once there is safe footing"
										+ ": owner=" + owner.blockPosition() + ", source=" + end.getEntity(id)
										+ ", removal=" + dog.getRemovalReason() + ", arrived=" + arrived
										+ ", landing=" + MushroomExpeditionFooting.findOwnerTravelLanding(destination, dog, owner.blockPosition()));
					} finally {
						if (arrived != null) arrived.discard();
						dog.discard();
						server.getPlayerList().remove(owner);
					}
				})
				.thenSucceed();
	}
}
