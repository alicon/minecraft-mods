package dev.alicon.mushroomyorkie;

import dev.alicon.mushroomyorkie.entity.MushroomYorkieEntity;
import java.util.Comparator;
import java.util.Set;
import java.util.UUID;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.level.TicketType;
import net.minecraft.world.entity.RelativeMovement;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.phys.Vec3;

final class MushroomOwnerTravelPlatform {
	private static final TicketType<UUID> FOLLOWING_COMPANION = TicketType.create("mushroom_following_companion",
			Comparator.<UUID>naturalOrder(), MushroomOwnerTravelHandler.LANDING_WAIT_TICKS);

	private MushroomOwnerTravelPlatform() {
	}

	static void keepOriginLoaded(ServerLevel origin, MushroomYorkieEntity dog) {
		origin.getChunkSource().addRegionTicket(FOLLOWING_COMPANION, new ChunkPos(dog.blockPosition()), 2, dog.getUUID());
	}

	static boolean teleportFollowingYorkie(MushroomYorkieEntity yorkie, ServerLevel destination, ServerPlayer player, Vec3 landing) {
		return yorkie.teleportTo(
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
