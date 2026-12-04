package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.projectile.hurtingprojectile.SmallFireball;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

/** Disposable Survival fixture for client reaction timing. */
final class ExpeditionControlsClientProbe {
	private final BlockPos origin;
	private final Path request;

	private ExpeditionControlsClientProbe(BlockPos origin, Path report) {
		this.origin = origin;
		request = report.resolve("controls-probe-fireball");
	}

	static ExpeditionControlsClientProbe prepare(TestServerContext server, UUID ownerId, Path report) {
		BlockPos origin = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var level = owner.level();
			var at = owner.blockPosition();
			for (var p : BlockPos.betweenClosed(at.offset(-1, -1, -5), at.offset(4, -1, 5))) {
				level.setBlockAndUpdate(p, Blocks.COBBLESTONE.defaultBlockState());
			}
			for (var p : BlockPos.betweenClosed(at.offset(-1, 0, -5), at.offset(4, 2, 5))) {
				level.setBlockAndUpdate(p, Blocks.AIR.defaultBlockState());
			}
			level.setBlockAndUpdate(at.offset(3, 0, 1), Blocks.COBBLESTONE.defaultBlockState());
			level.setBlockAndUpdate(at.offset(3, 1, 1), Blocks.COBBLESTONE.defaultBlockState());
			return at;
		});
		return new ExpeditionControlsClientProbe(origin, report);
	}

	void tick(TestServerContext server, UUID ownerId) throws IOException {
		if (!Files.deleteIfExists(request)) return;
		server.runOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			if (!owner.blockPosition().equals(origin) || !owner.onGround()) {
				throw new AssertionError("Fireball probe requires the owner at the starting tile");
			}
			var velocity = new Vec3(0, 0, -0.25);
			var ball = new SmallFireball(owner.level(), owner.getX(), owner.getY() + 1.05, owner.getZ() + 4, Vec3.ZERO);
			ball.setDeltaMovement(velocity);
			owner.level().addFreshEntity(ball);
		});
	}
}
