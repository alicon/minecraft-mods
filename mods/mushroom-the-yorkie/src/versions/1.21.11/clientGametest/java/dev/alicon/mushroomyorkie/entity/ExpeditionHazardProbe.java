package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Difficulty;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;

/** Disposable basins for verifying tick-driven reflexes with no controller sending moves. */
final class ExpeditionHazardProbe {
	private ExpeditionHazardProbe() {}

	static void run(ClientGameTestContext context, Path status) {
		try (var world = context.worldBuilder().adjustSettings(settings -> {
			settings.setDifficulty(Difficulty.NORMAL);
			settings.setAllowCommands(false);
		}).create()) {
			world.getClientWorld().waitForChunksRender();
			var server = world.getServer();
			var ownerId = context.computeOnClient(client -> client.player.getUUID());
			var origin = server.computeOnServer(mc -> {
				var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
				return owner.blockPosition().atY(170);
			});
			server.runOnServer(mc -> {
				var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
				basin(owner, origin, Blocks.WATER, 6);
				basin(owner, origin.east(7), Blocks.AIR, 1);
				basin(owner, origin.east(14), Blocks.AIR, 1);
				teleport(owner, origin);
				owner.setAirSupply(195);
			});
			context.waitFor(client -> client.player.isUnderWater() && client.player.getAirSupply() < 200);
			float health = context.computeOnClient(client -> client.player.getHealth());
			context.waitFor(client -> client.player.getY() >= origin.getY() + 2);
			if (context.computeOnClient(client -> client.player.getAirSupply()) <= 120) {
				throw new AssertionError("The reflex waited for the old 120-air threshold before ascending");
			}
			context.waitFor(client -> !client.player.isUnderWater() && client.player.getAirSupply() >= 260
					&& client.player.getY() >= origin.getY() + 4);
			if (context.computeOnClient(client -> client.player.getHealth()) != health) {
				throw new AssertionError("The owner took damage before surfacing");
			}
			System.out.println("Native hazard reflex | surfaced from six blocks without drowning");

			startHazard(server, ownerId, origin.east(7), Blocks.LAVA);
			context.waitFor(client -> client.player.isInLava());
			context.waitFor(client -> !client.player.isInLava()
					&& !client.player.blockPosition().equals(origin.east(7)));
			System.out.println("Native hazard reflex | jumped out of lava");

			startHazard(server, ownerId, origin.east(14), Blocks.FIRE);
			context.waitFor(client -> client.player.isOnFire());
			context.waitFor(client -> client.player.isInWater() && !client.player.isOnFire());
			System.out.println("Native hazard reflex | stepped out of fire into water");
			Files.writeString(status, "finished");
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}

	private static void startHazard(TestServerContext server, UUID ownerId, BlockPos target, Block hazard) {
		server.runOnServer(mc -> {
			var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
			owner.clearFire();
			owner.level().setBlockAndUpdate(target, hazard.defaultBlockState());
			if (hazard == Blocks.FIRE) owner.level().setBlockAndUpdate(target.east(), Blocks.WATER.defaultBlockState());
			teleport(owner, target);
		});
	}

	private static void teleport(ServerPlayer owner, BlockPos target) {
		owner.teleportTo(owner.level(), target.getX() + 0.5, target.getY(), target.getZ() + 0.5,
				Set.of(), 0, 0, false);
	}

	private static void basin(ServerPlayer owner, BlockPos center, Block hazard, int depth) {
		var level = owner.level();
		for (var pos : BlockPos.betweenClosed(center.offset(-2, -1, -2), center.offset(2, depth + 2, 2))) {
			boolean bottom = pos.getY() == center.getY() - 1;
			boolean fill = pos.getY() < center.getY() + depth
					&& Math.abs(pos.getX() - center.getX()) <= (depth > 1 ? 1 : 0)
					&& Math.abs(pos.getZ() - center.getZ()) <= (depth > 1 ? 1 : 0);
			boolean wall = depth > 1 && pos.getY() < center.getY() + depth && !fill;
			level.setBlockAndUpdate(pos, (bottom || wall ? Blocks.STONE : fill ? hazard : Blocks.AIR).defaultBlockState());
		}
	}
}
