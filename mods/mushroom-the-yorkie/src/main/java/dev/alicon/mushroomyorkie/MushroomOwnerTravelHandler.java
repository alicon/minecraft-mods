package dev.alicon.mushroomyorkie;

import dev.alicon.mushroomyorkie.entity.MushroomExpeditionFooting;
import dev.alicon.mushroomyorkie.entity.MushroomYorkieEntity;
import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.fabricmc.fabric.api.entity.event.v1.ServerEntityWorldChangeEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.level.entity.EntityTypeTest;

final class MushroomOwnerTravelHandler {
	private static final int LANDING_RETRY_TICKS = 5;
	static final int LANDING_WAIT_TICKS = 80;
	private static final Map<MinecraftServer, List<PendingTravel>> PENDING = new IdentityHashMap<>();

	private record PendingTravel(ServerPlayer owner, ServerLevel origin, ServerLevel destination,
			UUID dogId, int expiresAt) {
	}

	private MushroomOwnerTravelHandler() {
	}

	static void register() {
		ServerEntityWorldChangeEvents.AFTER_PLAYER_CHANGE_WORLD.register(MushroomOwnerTravelHandler::afterPlayerChangeWorld);
		ServerTickEvents.END_SERVER_TICK.register(MushroomOwnerTravelHandler::retryLandings);
		ServerLifecycleEvents.SERVER_STOPPED.register(PENDING::remove);
	}

	private static void afterPlayerChangeWorld(ServerPlayer player, ServerLevel origin, ServerLevel destination) {
		var server = origin.getServer();
		var pending = PENDING.get(server);
		if (pending != null) {
			pending.removeIf(travel -> travel.owner().getUUID().equals(player.getUUID()));
		}
		for (MushroomYorkieEntity yorkie : followingYorkies(player, origin)) {
			if (!transfer(yorkie, destination, player)) {
				// The owner's destination can still be streaming in when the world-change event fires.
				// Keep the original dog loaded while the departing player no longer holds his chunk.
				MushroomOwnerTravelPlatform.keepOriginLoaded(origin, yorkie);
				PENDING.computeIfAbsent(server, ignored -> new ArrayList<>())
						.add(new PendingTravel(player, origin, destination, yorkie.getUUID(),
								server.getTickCount() + LANDING_WAIT_TICKS));
			}
		}
	}

	private static void retryLandings(MinecraftServer server) {
		var pending = PENDING.get(server);
		if (pending == null || server.getTickCount() % LANDING_RETRY_TICKS != 0) return;
		pending.removeIf(travel -> resolved(server, travel));
		if (pending.isEmpty()) PENDING.remove(server);
	}

	private static boolean resolved(MinecraftServer server, PendingTravel travel) {
		var owner = travel.owner();
		if (server.getTickCount() >= travel.expiresAt() || !owner.isAlive() || owner.level() != travel.destination()
				|| server.getPlayerList().getPlayer(owner.getUUID()) != owner
				|| travel.destination().getEntity(travel.dogId()) != null) return true;
		if (!(travel.origin().getEntity(travel.dogId()) instanceof MushroomYorkieEntity dog)) return false;
		return !following(dog, owner) || transfer(dog, travel.destination(), owner);
	}

	private static boolean transfer(MushroomYorkieEntity dog, ServerLevel destination, ServerPlayer owner) {
		var landing = MushroomExpeditionFooting.findOwnerTravelLanding(destination, dog, owner.blockPosition());
		if (landing == null) return false;
		// The destination entity inherits this timer and can walk clear of the portal.
		dog.setPortalCooldown();
		return MushroomOwnerTravelPlatform.teleportFollowingYorkie(dog, destination, owner, landing);
	}

	private static List<? extends MushroomYorkieEntity> followingYorkies(ServerPlayer player, ServerLevel origin) {
		return origin.getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class), dog -> following(dog, player));
	}

	private static boolean following(MushroomYorkieEntity dog, ServerPlayer player) {
		// Vanilla's level-local owner lookup no longer resolves the owner in the origin.
		return !dog.isHoldingExpeditionShelter()
				&& MushroomOwnerTravelPolicy.shouldFollow(dog.isAlive(), dog.belongsTo(player), dog.isOrderedToSit());
	}
}
