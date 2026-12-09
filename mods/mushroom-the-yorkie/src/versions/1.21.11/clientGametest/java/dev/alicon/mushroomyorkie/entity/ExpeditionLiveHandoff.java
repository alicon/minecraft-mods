package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.Blocks;

final class ExpeditionLiveHandoff {
	private ExpeditionLiveHandoff() {
	}

	static String update(TestServerContext server, UUID ownerId, Path path, String previous, boolean hold)
			throws IOException {
		if (!hold && "running".equals(previous)) return previous;
		String state = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			// Vanilla tick freeze keeps ticking the active player, including air and fire.
			boolean safe = hold && owner != null && owner.isAlive() && owner.onGround() && !owner.isPassenger()
					&& !owner.isInWater() && !owner.isInLava() && !owner.isOnFire()
					&& owner.getAirSupply() >= owner.getMaxAirSupply();
			boolean wasFrozen = "frozen".equals(previous);
			if (wasFrozen != safe) minecraft.tickRateManager().setFrozen(safe);
			return safe ? "frozen" : hold ? "unsafe" : "running";
		});
		if (!state.equals(previous)) Files.writeString(path, state);
		return state;
	}

	static void verifySafety(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status) throws IOException {
		Path handoff = status.resolveSibling("live-handoff-safety");
		var dry = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var pool = owner.blockPosition().above(7);
			var landing = pool.east(7);
			for (BlockPos pos : BlockPos.betweenClosed(pool.offset(-1, -1, -1), pool.offset(1, 2, 1))) {
				owner.level().setBlockAndUpdate(pos, (pos.getY() < pool.getY() ? Blocks.STONE : Blocks.WATER).defaultBlockState());
			}
			owner.level().setBlockAndUpdate(landing.below(), Blocks.STONE.defaultBlockState());
			owner.level().setBlockAndUpdate(landing, Blocks.AIR.defaultBlockState());
			owner.level().setBlockAndUpdate(landing.above(), Blocks.AIR.defaultBlockState());
			owner.teleportTo(pool.getX() + 0.5, pool.getY(), pool.getZ() + 0.5);
			return landing;
		});
		context.waitTicks(12);
		if (!server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			return owner.isInWater() && owner.getAirSupply() < owner.getMaxAirSupply();
		})) {
			throw new AssertionError("Expected ordinary Survival air loss before requesting the handoff");
		}
		String state = update(server, ownerId, handoff, "running", true);
		if (!"unsafe".equals(state) || !"unsafe".equals(Files.readString(handoff))) {
			throw new AssertionError("The live handoff accepted a submerged owner");
		}
		server.runOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId)
				.teleportTo(dry.getX() + 0.5, dry.getY(), dry.getZ() + 0.5));
		context.waitTicks(30);
		state = update(server, ownerId, handoff, state, true);
		if (!"frozen".equals(state) || !"frozen".equals(Files.readString(handoff))) {
			throw new AssertionError("The live handoff did not accept the safe shore");
		}
		long clock = server.computeOnServer(minecraft -> minecraft.overworld().getGameTime());
		context.waitTicks(10);
		if (server.computeOnServer(minecraft -> minecraft.overworld().getGameTime()) != clock) {
			throw new AssertionError("The safe handoff did not hold the world clock");
		}
		update(server, ownerId, handoff, state, false);
		Files.writeString(status, "finished");
		System.out.println("Expedition handoff refused a submerged player and held the same player on dry ground");
	}
}
