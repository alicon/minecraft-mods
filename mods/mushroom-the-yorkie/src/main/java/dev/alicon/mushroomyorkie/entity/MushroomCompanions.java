package dev.alicon.mushroomyorkie.entity;

import com.mojang.serialization.Codec;
import dev.alicon.mushroomyorkie.MushroomTheYorkie;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.fabricmc.fabric.api.attachment.v1.AttachmentRegistry;
import net.fabricmc.fabric.api.attachment.v1.AttachmentTarget;
import net.fabricmc.fabric.api.attachment.v1.AttachmentType;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerEntityEvents;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.Entity;

/** Tracks living companions across dimension changes and chunk unloads. */
public final class MushroomCompanions {
	private static final AttachmentType<Map<String, String>> OWNERS = AttachmentRegistry.createPersistent(
			MushroomTheYorkie.id("companion_owners"), Codec.unboundedMap(Codec.STRING, Codec.STRING));
	private static final AttachmentType<Map<String, Long>> UNLOADED_STARVATION = AttachmentRegistry.createPersistent(
			MushroomTheYorkie.id("unloaded_companion_starvation"), Codec.unboundedMap(Codec.STRING, Codec.LONG));

	private MushroomCompanions() {
	}

	/** Registers existing companions as their entity data becomes available. */
	public static void register() {
		ServerEntityEvents.ENTITY_LOAD.register((entity, level) -> {
			if (entity instanceof MushroomYorkieEntity yorkie) {
				MushroomNeedDecayHandler.catchUp(yorkie, level, 0);
				updateStarvationDeadline(level, yorkie, null);
				record(level, yorkie);
			}
		});
		ServerLivingEntityEvents.AFTER_DEATH.register((entity, damage) -> {
			if (entity instanceof MushroomYorkieEntity yorkie && yorkie.level() instanceof ServerLevel level) {
				forget(level, yorkie);
			}
		});
		ServerEntityEvents.ENTITY_UNLOAD.register((entity, level) -> {
			if (entity instanceof MushroomYorkieEntity yorkie && yorkie.getRemovalReason() != null) {
				if (yorkie.getRemovalReason().shouldDestroy()) {
					forget(level, yorkie);
				} else if (yorkie.getRemovalReason() == Entity.RemovalReason.UNLOADED_TO_CHUNK) {
					recordUnloaded(level, yorkie);
				}
			}
		});
	}

	/** Returns whether the owner has a living companion recorded in this world. */
	public static boolean hasLivingCompanion(ServerLevel level, UUID owner) {
		AttachmentTarget world = storage(level);
		Map<String, Long> deadlines = world.getAttachedOrElse(UNLOADED_STARVATION, Map.of());
		String ownerId = owner.toString();
		long now = level.getGameTime();
		return world.getAttachedOrElse(OWNERS, Map.of()).entrySet().stream()
				.anyMatch(entry -> entry.getValue().equals(ownerId)
						&& deadlines.getOrDefault(entry.getKey(), Long.MAX_VALUE) > now);
	}

	/** Whether an unloaded companion has passed its recorded starvation deadline. */
	public static boolean starvedWhileUnloaded(ServerLevel level, UUID dog) {
		return storage(level).getAttachedOrElse(UNLOADED_STARVATION, Map.of())
				.getOrDefault(dog.toString(), Long.MAX_VALUE) <= level.getGameTime();
	}

	static void recordUnloaded(ServerLevel level, MushroomYorkieEntity yorkie) {
		if (yorkie.isTame() && yorkie.getHealth() > 0 && !yorkie.isInvulnerable()) {
			updateStarvationDeadline(level, yorkie, MushroomNeedDecayHandler.unloadedStarvationDeadline(yorkie, level));
		}
	}

	private static void updateStarvationDeadline(ServerLevel level, MushroomYorkieEntity yorkie, Long deadline) {
		AttachmentTarget world = storage(level);
		Map<String, Long> deadlines = world.getAttachedOrElse(UNLOADED_STARVATION, Map.of());
		String id = yorkie.getStringUUID();
		if (deadline == null ? !deadlines.containsKey(id) : deadline.equals(deadlines.get(id))) {
			return;
		}
		Map<String, Long> updated = new HashMap<>(deadlines);
		if (deadline == null) {
			updated.remove(id);
		} else {
			updated.put(id, deadline);
		}
		world.setAttached(UNLOADED_STARVATION, Map.copyOf(updated));
	}

	static void record(ServerLevel level, MushroomYorkieEntity yorkie) {
		UUID owner = yorkie.companionOwnerId();
		if (owner == null || !yorkie.isAlive()) {
			return;
		}

		AttachmentTarget world = storage(level);
		Map<String, String> owners = world.getAttachedOrElse(OWNERS, Map.of());
		String dogId = yorkie.getStringUUID();
		String ownerId = owner.toString();
		if (!ownerId.equals(owners.get(dogId))) {
			Map<String, String> updated = new HashMap<>(owners);
			updated.put(dogId, ownerId);
			world.setAttached(OWNERS, Map.copyOf(updated));
		}
	}

	private static void forget(ServerLevel level, MushroomYorkieEntity yorkie) {
		updateStarvationDeadline(level, yorkie, null);
		AttachmentTarget world = storage(level);
		Map<String, String> owners = world.getAttachedOrElse(OWNERS, Map.of());
		String dogId = yorkie.getStringUUID();
		if (owners.containsKey(dogId)) {
			Map<String, String> updated = new HashMap<>(owners);
			updated.remove(dogId);
			world.setAttached(OWNERS, Map.copyOf(updated));
		}
	}

	private static AttachmentTarget storage(ServerLevel level) {
		return (AttachmentTarget) level.getServer().overworld();
	}
}
