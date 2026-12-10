package dev.alicon.mushroomyorkie.entity;

import java.util.Objects;
import java.util.Set;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;

final class OwnerTravelScenario {
	private OwnerTravelScenario() {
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
