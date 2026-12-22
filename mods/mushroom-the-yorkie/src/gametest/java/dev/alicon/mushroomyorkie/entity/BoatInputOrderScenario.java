package dev.alicon.mushroomyorkie.entity;

import java.util.function.Consumer;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

/** Native riding can observe a held key only between its press and release. */
final class BoatInputOrderScenario {
	private BoatInputOrderScenario() {
	}

	static void observeExit(GameTestHelper helper, EntityType<?> boatType, boolean releaseBeforeRidingTick,
			Consumer<ServerPlayer> pressShift, Consumer<ServerPlayer> releaseShift) {
		for (int x = 1; x <= 5; x++) {
			for (int z = 1; z <= 5; z++) {
				helper.setBlock(x, 1, z, Blocks.STONE);
				helper.setBlock(x, 2, z, Blocks.WATER);
			}
		}
		var boat = helper.spawn(boatType, 3, 3, 3);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(3.5D, 3.0D, 3.5D)));
		Runnable cleanup = () -> {
			boat.discard();
			helper.getLevel().getServer().getPlayerList().remove(owner);
			owner.discard();
		};
		try {
			helper.assertTrue(owner.startRiding(boat), "Unable to stage the original owner and boat");
		} catch (RuntimeException | Error failure) {
			cleanup.run();
			throw failure;
		}
		helper.startSequence().thenExecuteAfter(4, () -> {
			try {
				helper.assertTrue(owner.getVehicle() == boat && !owner.isShiftKeyDown(), "Fixture must start mounted and neutral");
				pressShift.accept(owner);
				helper.assertTrue(owner.getVehicle() == boat && owner.isShiftKeyDown(),
						"Press must reach the server before native riding acts on it");
				if (releaseBeforeRidingTick) {
					releaseShift.accept(owner);
					helper.assertTrue(!owner.isShiftKeyDown(), "Release must replace the held input in the same server tick");
				}
			} catch (RuntimeException | Error failure) {
				cleanup.run();
				throw failure;
			}
		}).thenExecuteAfter(4, () -> {
			try {
				helper.assertTrue(owner.getVehicle() == (releaseBeforeRidingTick ? boat : null),
						"Native riding must keep the original boat after same-tick release and exit when the press is held");
				if (!releaseBeforeRidingTick) releaseShift.accept(owner);
				helper.assertTrue(!owner.isShiftKeyDown(), "Native Shift input must finish neutral");
			} finally {
				cleanup.run();
			}
		}).thenSucceed();
	}
}
