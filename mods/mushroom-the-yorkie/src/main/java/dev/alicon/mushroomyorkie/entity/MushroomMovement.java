package dev.alicon.mushroomyorkie.entity;

import net.minecraft.world.phys.Vec3;

/** Cancels navigation, queued steering and movement inputs before a new movement intent. */
final class MushroomMovement {
	private MushroomMovement() {
	}

	static void stop(MushroomYorkieEntity yorkie) {
		stop(yorkie, Vec3.ZERO);
	}

	static void stopForStay(MushroomYorkieEntity yorkie) {
		// vV2L2O: braking a stride must take effect before the next tick can carry him off a ledge.
		Vec3 velocity = yorkie.getDeltaMovement();
		stop(yorkie, yorkie.hurtTime > 0 ? velocity : new Vec3(0.0D, velocity.y, 0.0D));
	}

	private static void stop(MushroomYorkieEntity yorkie, Vec3 velocity) {
		yorkie.getNavigation().stop();
		yorkie.getMoveControl().setWantedPosition(yorkie.getX(), yorkie.getY(), yorkie.getZ(), 0.0D);
		yorkie.setDeltaMovement(velocity);
		yorkie.setXxa(0.0F);
		yorkie.setYya(0.0F);
		yorkie.setZza(0.0F);
	}
}
