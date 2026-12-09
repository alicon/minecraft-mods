package dev.alicon.mushroomyorkie;

import dev.alicon.mushroomyorkie.entity.MushroomYorkieEntity;
import java.util.Set;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.RelativeMovement;
import net.minecraft.world.phys.Vec3;

final class MushroomOwnerTravelPlatform {
	private MushroomOwnerTravelPlatform() {
	}

	static void teleportFollowingYorkie(MushroomYorkieEntity yorkie, ServerLevel destination, ServerPlayer player, Vec3 landing) {
		yorkie.teleportTo(
				destination,
				landing.x,
				landing.y,
				landing.z,
				Set.<RelativeMovement>of(),
				player.getYRot(),
				0.0F
		);
	}
}
