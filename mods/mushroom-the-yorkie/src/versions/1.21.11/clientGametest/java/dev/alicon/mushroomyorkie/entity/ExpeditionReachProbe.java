package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import dev.alicon.mushroomyorkie.block.ModBlocks;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.Set;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.minecraft.core.BlockPos;
import net.minecraft.world.Difficulty;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;

/** Disposable native-client smoke for a blocked shot and a clear firing position. */
final class ExpeditionReachProbe {
	private ExpeditionReachProbe() {}

	static void run(ClientGameTestContext context, Path status) {
		try (var world = context.worldBuilder().adjustSettings(settings -> {
			settings.setDifficulty(Difficulty.NORMAL);
			settings.setAllowCommands(false);
		}).create()) {
			world.getClientWorld().waitForChunksRender();
			var ownerId = context.computeOnClient(client -> client.player.getUUID());
			var fixture = world.getServer().computeOnServer(mc -> {
				var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
				var level = owner.level();
				BlockPos origin = owner.blockPosition().atY(170);
				for (var pos : BlockPos.betweenClosed(origin.offset(-4, -1, -4), origin.offset(4, 3, 10))) {
					level.setBlockAndUpdate(pos, (pos.getY() == origin.getY() - 1 ? Blocks.STONE : Blocks.AIR).defaultBlockState());
				}
				for (int y = 0; y <= 1; y++) {
					level.setBlockAndUpdate(origin.offset(0, y, 1), Blocks.STONE.defaultBlockState());
				}
				level.setBlockAndUpdate(origin.offset(0, 1, 3), Blocks.BARREL.defaultBlockState());
				level.setBlockAndUpdate(origin.offset(1, 0, -1), ModBlocks.CAMP_MAT.defaultBlockState());
				var stand = Objects.requireNonNull(EntityType.ARMOR_STAND.create(level, EntitySpawnReason.COMMAND));
				stand.setPos(origin.getX() + 0.5, origin.getY(), origin.getZ() + 2.55);
				level.addFreshEntity(stand);
				var coveredBlaze = Objects.requireNonNull(EntityType.BLAZE.create(level, EntitySpawnReason.COMMAND));
				coveredBlaze.setNoAi(true);
				coveredBlaze.setPos(origin.getX() + 0.5, origin.getY(), origin.getZ() + 4.5);
				level.addFreshEntity(coveredBlaze);
				var visibleBlaze = Objects.requireNonNull(EntityType.BLAZE.create(level, EntitySpawnReason.COMMAND));
				visibleBlaze.setNoAi(true);
				visibleBlaze.setPos(origin.getX() - 3.5, origin.getY(), origin.getZ() + 0.5);
				level.addFreshEntity(visibleBlaze);
				owner.getInventory().setSelectedSlot(0);
				owner.getInventory().setItem(0, new ItemStack(Items.BOW));
				owner.getInventory().setItem(9, new ItemStack(Items.ARROW, 4));
				owner.getInventory().setItem(1, new ItemStack(Items.DIAMOND_PICKAXE));
				owner.getInventory().setItem(2, new ItemStack(Items.COBBLESTONE, 8));
				owner.teleportTo(level, origin.getX() + 0.5, origin.getY(), origin.getZ() + 0.5,
						Set.of(), 0, 0, false);
				JsonObject doc = new JsonObject();
				doc.addProperty("x", origin.getX());
				doc.addProperty("y", origin.getY());
				doc.addProperty("z", origin.getZ());
				doc.addProperty("entityId", stand.getId());
				doc.addProperty("coveredBlazeId", coveredBlaze.getId());
				doc.addProperty("visibleBlazeId", visibleBlaze.getId());
				return doc;
			});
			context.waitFor(client -> client.player.getBlockY() == fixture.get("y").getAsInt()
					&& client.player.getMainHandItem().is(Items.BOW) && client.player.onGround());
			Files.writeString(status.resolveSibling("reach-probe.json"), fixture.toString());
			Files.writeString(status, "ready");
			boolean closed = false;
			for (int tick = 0; tick < 1200; tick++) {
				if (!closed && Files.exists(status.resolveSibling("reach-probe-close"))) {
					world.getServer().runOnServer(mc -> {
						var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
						owner.level().setBlockAndUpdate(owner.blockPosition().offset(0, 1, -1), Blocks.STONE.defaultBlockState());
					});
					closed = true;
				}
				String state = Files.readString(status);
				if ("failed".equals(state)) throw new AssertionError("The native reachability probe failed");
				if ("finished".equals(state)) {
					System.out.println("Native reachability | blocked shots preserved arrows; a cleared line fired");
					return;
				}
				context.waitTicks(1);
			}
			throw new AssertionError("The native reachability controller did not finish");
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}
}
