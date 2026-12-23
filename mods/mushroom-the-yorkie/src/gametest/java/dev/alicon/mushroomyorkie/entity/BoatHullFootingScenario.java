package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.MoverType;
import net.minecraft.world.phys.Vec3;

/** Replay the observed hull-height discrepancy through native entity movement. */
final class BoatHullFootingScenario {
	private static final double OBSERVED_RISE = 0.00003277046911875914;
	private static final double FALL_STEP = 0.0784;
	private static final double TOLERANCE = 0.0000001;

	private BoatHullFootingScenario() {
	}

	static void observe(GameTestHelper helper, EntityType<?> boatType) {
		Entity boat = helper.spawn(boatType, 3, 4, 3);
		ServerPlayer player = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		try {
			player.setNoGravity(false);
			player.setInvulnerable(false);
			double top = boat.getBoundingBox().maxY;
			double aligned = fall(player, boat, top);
			helper.assertTrue(Math.abs(aligned - top) < TOLERANCE && player.onGround(),
					"Aligned feet must remain grounded on the hull");
			double above = fall(player, boat, top + OBSERVED_RISE);
			helper.assertTrue(above >= top - TOLERANCE && above <= top + OBSERVED_RISE + TOLERANCE && player.onGround(),
					"The hull must arrest feet falling from above its upper face");
			double below = fall(player, boat, top - OBSERVED_RISE);
			helper.assertTrue(Math.abs(below - (top - OBSERVED_RISE - FALL_STEP)) < TOLERANCE && !player.onGround(),
					"Feet starting below the hull top must fall through its upper face");
			System.out.printf("Native hull movement observed aligned=%+.8f above=%+.8f below=%+.8f%n",
					aligned - top, above - (top + OBSERVED_RISE), below - (top - OBSERVED_RISE));
		} finally {
			boat.discard();
			helper.getLevel().getServer().getPlayerList().remove(player);
			player.discard();
		}
		helper.succeed();
	}

	private static double fall(ServerPlayer player, Entity boat, double startY) {
		player.setPos(boat.getX(), startY, boat.getZ());
		player.move(MoverType.SELF, new Vec3(0, -FALL_STEP, 0));
		return player.getY();
	}
}
