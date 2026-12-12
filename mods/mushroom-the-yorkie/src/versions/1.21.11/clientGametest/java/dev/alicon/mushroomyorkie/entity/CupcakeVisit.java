package dev.alicon.mushroomyorkie.entity;

import java.util.Objects;
import java.util.Properties;
import java.util.UUID;

import dev.alicon.mushroomyorkie.item.ModItems;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestDedicatedServerContext;
import net.fabricmc.fabric.impl.client.gametest.context.TestDedicatedServerContextImpl;
import net.fabricmc.fabric.impl.client.gametest.util.DedicatedServerImplUtil;
import net.minecraft.commands.arguments.EntityAnchorArgument;
import net.minecraft.core.BlockPos;
import net.minecraft.network.chat.Component;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.level.block.Blocks;

/** Extra opt-in leg of the disposable two-client walk. Only the fixture directs the sheep. */
record CupcakeVisit(UUID owner, UUID guest, UUID dog, UUID sheep, int crossings) {
	static CupcakeVisit chase(ClientGameTestContext context, TestDedicatedServerContext server,
			UUID owner, UUID guest, MushroomYorkieEntity dog) {
		var start = server.computeOnServer(mc -> mc.getPlayerList().getPlayer(guest).blockPosition());
		var sheep = server.computeOnServer(mc -> {
			var level = mc.overworld();
			for (int x = 5; x <= 7; x++) {
				for (int z = -4; z <= 4; z++) {
					level.setBlockAndUpdate(start.offset(x, -1, z), Blocks.WATER.defaultBlockState());
				}
			}
			var friend = Objects.requireNonNull(EntityType.SHEEP.create(level, EntitySpawnReason.TRIGGERED));
			friend.setCustomName(Component.literal("Cupcake"));
			friend.setPos(start.getX() + 3.5, start.getY(), start.getZ() + 1.5);
			level.addFreshEntity(friend);
			return friend;
		});
		context.waitFor(client -> client.level.getEntity(sheep.getId()) != null);
		int crossings = 0;
		for (int lap = 0; lap < 4; lap++) {
			int direction = lap % 2 == 0 ? 1 : -1;
			BlockPos target = start.offset(direction == 1 ? 14 : -2, 0, 1);
			context.runOnClient(client -> {
				client.player.setYRot(direction == 1 ? -90 : 90);
				client.player.setXRot(12);
			});
			boolean splashed = false;
			boolean reached = false;
			for (int step = 0; step < 75; step++) {
				var progress = server.computeOnServer(mc -> {
					var walker = mc.getPlayerList().getPlayer(guest);
					if (!sheep.isAlive() || !dog.isAlive() || !dog.isOwnedBy(mc.getPlayerList().getPlayer(owner))
							|| dog.getLeashHolder() != walker || !walker.isAlive()) {
						throw new AssertionError("Cupcake chase lost a player, pet or the guest lead");
					}
					if (sheep.distanceToSqr(target.getCenter()) > 2) {
						sheep.getNavigation().moveTo(target.getX() + 0.5, target.getY(), target.getZ() + 0.5, 1.1);
					}
					return new Progress(walker.getX(), sheep.getX(), dog.getX(), walker.isInWater());
				});
				if (progress.wet() && !splashed) {
					splashed = true;
					var look = server.computeOnServer(mc -> sheep.getBoundingBox().getCenter());
					context.runOnClient(client -> client.player.lookAt(EntityAnchorArgument.Anchor.EYES, look));
					context.waitTicks(3);
					context.takeScreenshot("cupcake-splash-" + lap);
					context.runOnClient(client -> {
						client.player.setYRot(direction == 1 ? -90 : 90);
						client.player.setXRot(12);
					});
				}
				double edge = start.getX() + (direction == 1 ? 10 : 2);
				boolean past = direction * (progress.player() - edge) > 0;
				if (past && direction * (progress.sheep() - edge) > 0 && direction * (progress.dog() - edge) > -3) {
					reached = true;
					break;
				}
				if (!past && direction * (progress.sheep() - progress.player()) > 0.5) {
					var input = context.getInput();
					input.holdKey(options -> options.keyUp);
					if (progress.wet()) input.holdKey(options -> options.keyJump);
					try {
						context.waitTicks(5);
					} finally {
						input.releaseKey(options -> options.keyUp);
						if (progress.wet()) input.releaseKey(options -> options.keyJump);
					}
				} else {
					context.waitTicks(4);
				}
			}
			if (!reached || !splashed) throw new AssertionError("Cupcake chase missed the crossing on leg " + lap);
			crossings++;
			System.out.printf("Cupcake water crossing %d dog=%s sheep=%s%n", crossings, dog.getUUID(), sheep.getUUID());
		}
		lookAtDog(context, dog.getUUID(), "cupcake-reunion");
		return new CupcakeVisit(owner, guest, dog.getUUID(), sheep.getUUID(), crossings);
	}

	private static void lookAtDog(ClientGameTestContext context, UUID dog, String label) {
		context.waitFor(client -> {
			for (var entity : client.level.entitiesForRendering()) {
				if (entity.getUUID().equals(dog) && entity.isAlive() && client.player.hasLineOfSight(entity)) {
					client.player.lookAt(EntityAnchorArgument.Anchor.EYES, entity.getBoundingBox().getCenter());
					return true;
				}
			}
			return false;
		}, 200);
		context.waitTicks(4);
		context.takeScreenshot(label);
	}

	private record Progress(double player, double sheep, double dog, boolean wet) {}

	void reopen(ClientGameTestContext context, Properties settings) {
		// Fabric's createServer deletes the previous world. Start the same local server on its existing save.
		try (var server = new TestDedicatedServerContextImpl(context, DedicatedServerImplUtil.start(context, settings));
				var connection = server.connect()) {
			connection.getClientWorld().waitForChunksRender();
			server.runOnServer(mc -> {
				var level = mc.overworld();
				var friend = level.getEntity(sheep);
				if (!(level.getEntity(dog) instanceof MushroomYorkieEntity yorkie)
						|| !yorkie.isAlive() || !owner.equals(yorkie.companionOwnerId()) || !yorkie.hasHarness()
						|| !yorkie.getItemBySlot(EquipmentSlot.BODY).is(ModItems.PADDED_VEST)
						|| friend == null || !friend.isAlive() || friend.getType() != EntityType.SHEEP
						|| !"Cupcake".equals(friend.getName().getString())
						|| mc.getPlayerList().getPlayer(guest) == null) {
					throw new AssertionError("Reopening the chase changed the original dog, guest, owner or Cupcake");
				}
			});
			lookAtDog(context, dog, "cupcake-reopened");
			System.out.printf("Cupcake chase reopened: dog=%s owner=%s guest=%s sheep=%s crossings=%d%n",
					dog, owner, guest, sheep, crossings);
		}
	}
}
