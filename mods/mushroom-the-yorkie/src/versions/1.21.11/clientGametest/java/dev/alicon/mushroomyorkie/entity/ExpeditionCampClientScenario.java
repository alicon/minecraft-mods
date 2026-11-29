package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.block.ModBlocks;
import dev.alicon.mushroomyorkie.item.ModItems;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.commands.arguments.EntityAnchorArgument;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.GlobalPos;
import net.minecraft.resources.ResourceKey;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.EntityHitResult;
import net.minecraft.world.phys.Vec3;

final class ExpeditionCampClientScenario {
	private static final BlockPos CAMP = new BlockPos(13, 90, 17);

	private ExpeditionCampClientScenario() {
	}

	static void placeAndMark(ClientGameTestContext context, TestServerContext server, UUID ownerId, UUID dogId) {
		placeAndMark(context, server, ownerId, dogId, Level.OVERWORLD, CAMP);
	}

	static void placeAndMark(ClientGameTestContext context, TestServerContext server, UUID ownerId, UUID dogId,
			ResourceKey<Level> dimension, BlockPos camp) {
		server.runOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId)
				.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(ModItems.CAMP_MAT)));
		context.runOnClient(client -> client.player.lookAt(EntityAnchorArgument.Anchor.EYES, Vec3.atBottomCenterOf(camp)));
		context.waitFor(client -> client.player.getMainHandItem().is(ModItems.CAMP_MAT)
				&& client.hitResult instanceof BlockHitResult hit && hit.getBlockPos().equals(camp.below())
				&& hit.getDirection() == Direction.UP);
		context.getInput().pressKey(options -> options.keyUse);
		context.waitFor(client -> client.player.getMainHandItem().isEmpty() && client.level.getBlockState(camp).is(ModBlocks.CAMP_MAT));
		context.runOnClient(client -> client.player.lookAt(EntityAnchorArgument.Anchor.EYES, Vec3.atBottomCenterOf(camp).add(0, 0.04, 0)));
		context.waitFor(client -> client.hitResult instanceof BlockHitResult hit && hit.getBlockPos().equals(camp));
		context.getInput().pressKey(options -> options.keyUse);
		for (int tick = 0; tick < 20; tick++) {
			if (marked(server, dogId, dimension, GlobalPos.of(dimension, camp))) {
				System.out.println("Expedition camp marked through native Use in " + dimension.identifier());
				context.takeScreenshot("expedition-camp-marked-" + dimension.identifier().getPath());
				return;
			}
			context.waitTick();
		}
		throw new AssertionError("The owner's empty-hand Use did not assign the camp");
	}

	static void practiceMatCue(ClientGameTestContext context, TestServerContext server, UUID ownerId, UUID dogId) {
		var campCenter = Vec3.atBottomCenterOf(CAMP);
		var dogStart = campCenter.add(3, 0, 0);
		var playerStart = campCenter.add(4, 0, 0);
		server.runOnServer(minecraft -> {
			var player = minecraft.getPlayerList().getPlayer(ownerId);
			var dog = (MushroomYorkieEntity) minecraft.overworld().getEntity(dogId);
			player.teleportTo(playerStart.x, playerStart.y, playerStart.z);
			dog.teleportTo(dogStart.x, dogStart.y, dogStart.z);
			player.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(ModItems.FIELD_GUIDE));
		});
		context.waitTicks(4);
		aimAtDog(context, dogId);
		context.waitFor(client -> client.player.getMainHandItem().is(ModItems.FIELD_GUIDE)
				&& client.hitResult instanceof EntityHitResult hit && dogId.equals(hit.getEntity().getUUID()));
		context.getInput().pressKey(options -> options.keyUse);
		for (int tick = 0; tick < 100; tick++) {
			if (server.computeOnServer(minecraft ->
					minecraft.overworld().getEntity(dogId) instanceof MushroomYorkieEntity dog
							&& dog.isAlive() && dog.isHoldingExpeditionShelter() && dog.distanceToSqr(campCenter) <= 0.64
							&& dog.isOwnedBy(minecraft.getPlayerList().getPlayer(ownerId)))) {
				context.takeScreenshot("expedition-owner-cued-mat");
				System.out.println("Expedition original dog reached his mat through native Field Guide Use");
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					owner.teleportTo(campCenter.x + 2.4, campCenter.y, campCenter.z);
					owner.setItemInHand(InteractionHand.MAIN_HAND, ItemStack.EMPTY);
				});
				context.waitTicks(4);
				aimAtDog(context, dogId);
				context.waitFor(client -> client.player.getMainHandItem().isEmpty()
						&& client.hitResult instanceof EntityHitResult hit && dogId.equals(hit.getEntity().getUUID()));
				context.getInput().pressKey(options -> options.keyUse);
				for (int recallTick = 0; recallTick < 20; recallTick++) {
					if (server.computeOnServer(minecraft ->
							minecraft.overworld().getEntity(dogId) instanceof MushroomYorkieEntity dog
									&& dog.isAlive() && !dog.isHoldingExpeditionShelter() && !dog.isOrderedToSit())) {
						return;
					}
					context.waitTick();
				}
				throw new AssertionError("Native empty-hand Use did not recall the same dog after mat practice");
			}
			context.waitTick();
		}
		throw new AssertionError("Native Field Guide Use did not send the original dog to his mat");
	}

	private static void aimAtDog(ClientGameTestContext context, UUID dogId) {
		context.runOnClient(client -> {
			var dog = client.level.getEntity(dogId);
			client.player.lookAt(EntityAnchorArgument.Anchor.EYES, dog.getBoundingBox().getCenter());
		});
	}

	static void assertMarked(TestServerContext server, UUID dogId, GlobalPos marker) {
		if (!marked(server, dogId, Level.OVERWORLD, marker)) {
			throw new AssertionError("The living dog lost its camp marker after rejoining");
		}
	}

	private static boolean marked(TestServerContext server, UUID dogId, ResourceKey<Level> dogDimension, GlobalPos marker) {
		return server.computeOnServer(minecraft -> {
			var dog = (MushroomYorkieEntity) minecraft.getLevel(dogDimension).getEntity(dogId);
			return dog != null && marker.equals(dog.expeditionCamp.anchor())
					&& minecraft.getLevel(marker.dimension()).getBlockState(marker.pos()).is(ModBlocks.CAMP_MAT);
		});
	}
}
