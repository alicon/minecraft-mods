package dev.alicon.mushroomyorkie;

import dev.alicon.mushroomyorkie.entity.MushroomYorkieEntity;
import java.util.Set;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.level.TicketType;
import net.minecraft.world.entity.Relative;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.phys.Vec3;

final class MushroomOwnerTravelPlatform {
	private static final TicketType FOLLOWING_COMPANION = new TicketType(
			MushroomOwnerTravelHandler.LANDING_WAIT_TICKS, TicketType.FLAG_LOADING | TicketType.FLAG_SIMULATION);

	private MushroomOwnerTravelPlatform() {
	}

	static void keepOriginLoaded(ServerLevel origin, MushroomYorkieEntity dog) {
		origin.getChunkSource().addTicketWithRadius(FOLLOWING_COMPANION, new ChunkPos(dog.blockPosition()), 2);
	}

	static boolean teleportFollowingYorkie(MushroomYorkieEntity yorkie, ServerLevel destination, ServerPlayer player, Vec3 landing) {
		return yorkie.teleportTo(
				destination,
				landing.x,
				landing.y,
				landing.z,
				Set.<Relative>of(),
				player.getYRot(),
				0.0F,
				false
		);
	}
}
