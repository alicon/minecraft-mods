package dev.alicon.mushroomyorkie.entity;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.storage.LevelResource;

/** Writes one event per invariant and distinct detail transition, with one consistent save per invariant. */
final class MushroomViolationReport {
	private static final Gson JSON = new Gson();
	private final Path report;
	private final boolean companionViewEnabled = !"0".equals(System.getenv("MUSHROOM_EXPEDITION_HUD_DEBUG"));
	private final boolean endCampTraceEnabled = "1".equals(System.getenv("MUSHROOM_EXPEDITION_END_CAMP_TRACE"));
	private final Map<String, String> snapshots = new HashMap<>();
	private final Set<String> observed = new HashSet<>();
	private Set<String> previousSample = Set.of();
	private String lastCompanionView;

	MushroomViolationReport(Path report) {
		this.report = report;
	}

	void finishSample() {
		previousSample = Set.copyOf(observed);
		observed.clear();
	}

	void companionView(String status, ServerPlayer owner, MushroomYorkieEntity dog) {
		if (!companionViewEnabled) return;
		var view = new JsonObject();
		view.addProperty("status", status);
		if (dog != null) {
			boolean sameDimension = dog.level().dimension().equals(owner.level().dimension());
			view.addProperty("health", dog.getHealth());
			view.addProperty("sameDimension", sameDimension);
			if (sameDimension) view.addProperty("distance", Math.round(dog.distanceTo(owner)));
			view.addProperty("sitting", dog.isOrderedToSit());
			view.addProperty("recentlyHurt", dog.hurtTime > 0);
		}
		String payload = view + "\n";
		if (payload.equals(lastCompanionView)) return;
		Path pending = report.resolve(".companion-view.pending");
		try {
			Files.writeString(pending, payload);
			Files.move(pending, report.resolve("companion-view.json"), StandardCopyOption.ATOMIC_MOVE,
					StandardCopyOption.REPLACE_EXISTING);
			lastCompanionView = payload;
		} catch (IOException failure) {
			System.err.printf("Mushroom companion view failed: %s%n", failure.getMessage());
		}
	}

	void endCampSample(long tick, ServerPlayer owner, UUID original, MushroomYorkieEntity dog) {
		if (!endCampTraceEnabled || owner.level().dimension() != Level.END) return;
		var end = owner.level();
		var sample = new JsonObject();
		sample.addProperty("tick", tick);
		sample.addProperty("dog_uuid", original.toString());
		sample.add("owner_pos", position(owner));
		boolean dogPresent = dog != null && dog.level() == end;
		sample.addProperty("dog_present", dogPresent);
		if (dogPresent) {
			sample.add("dog_pos", position(dog));
			sample.addProperty("dog_health", dog.getHealth());
			sample.addProperty("dog_sitting", dog.isOrderedToSit());
		}
		var fight = end.getDragonFight();
		if (fight != null && fight.getDragonUUID() != null
				&& end.getEntity(fight.getDragonUUID()) instanceof EnderDragon dragon && dragon.isAlive()) {
			var parts = new JsonArray();
			for (var part : dragon.getSubEntities()) parts.add(position(part));
			sample.add("dragon_parts", parts);
		}
		append("end-camp-timeline.jsonl", sample);
	}

	void record(MinecraftServer server, String id, String detail, UUID original, MushroomYorkieEntity dog,
			ServerPlayer owner, Map<String, ?> thresholds) {
		String key = id + "\n" + detail;
		if (!observed.add(key) || previousSample.contains(key)) return;
		long tick = server.overworld().getGameTime();
		String snapshot = snapshots.computeIfAbsent(id, ignored -> snapshot(server, id, tick));
		var event = new JsonObject();
		event.addProperty("tick", tick);
		event.addProperty("id", id);
		event.addProperty("detail", detail);
		event.addProperty("dog_uuid", original.toString());
		event.add("dog_pos", dog == null ? JsonNull.INSTANCE : position(dog));
		event.add("owner_pos", owner == null ? JsonNull.INSTANCE : position(owner));
		event.addProperty("dimension", owner == null ? null : owner.level().dimension().identifier().toString());
		event.addProperty("dog_dimension", dog == null ? null : dog.level().dimension().identifier().toString());
		event.addProperty("snapshot", snapshot);
		event.add("thresholds", JSON.toJsonTree(thresholds));
		append("mushroom-violations.jsonl", event);
	}

	void recordPlayer(MinecraftServer server, String id, String detail, ServerPlayer owner, Map<String, ?> thresholds) {
		if (!observed.add(id) || previousSample.contains(id)) return;
		var event = new JsonObject();
		event.addProperty("subject", "player");
		event.addProperty("tick", server.overworld().getGameTime());
		event.addProperty("id", id);
		event.addProperty("detail", detail);
		event.add("dog_uuid", JsonNull.INSTANCE);
		event.add("dog_pos", JsonNull.INSTANCE);
		event.add("dog_dimension", JsonNull.INSTANCE);
		event.add("owner_pos", position(owner));
		event.addProperty("dimension", owner.level().dimension().identifier().toString());
		event.add("snapshot", JsonNull.INSTANCE);
		event.add("thresholds", JSON.toJsonTree(thresholds));
		append("mushroom-violations.jsonl", event);
	}

	boolean recordDeath(MinecraftServer server, MushroomYorkieEntity dog, DamageSource source) {
		var event = new JsonObject();
		event.addProperty("tick", server.overworld().getGameTime());
		event.addProperty("dog_uuid", dog.getUUID().toString());
		event.addProperty("dimension", dog.level().dimension().identifier().toString());
		event.add("dog_pos", position(dog));
		event.addProperty("source", source.getMsgId());
		event.addProperty("cause", source.getLocalizedDeathMessage(dog).getString());
		return append("mushroom-deaths.jsonl", event);
	}

	void recordCompanionDamage(MinecraftServer server, MushroomYorkieEntity dog, ServerPlayer owner,
			DamageSource source, float baseDamage, float damage) {
		var event = new JsonObject();
		event.addProperty("tick", server.overworld().getGameTime());
		event.addProperty("dog_uuid", dog.getUUID().toString());
		event.addProperty("dimension", dog.level().dimension().identifier().toString());
		event.addProperty("source", source.getMsgId());
		event.addProperty("attacker", entityType(source.getEntity()));
		event.addProperty("direct_entity", entityType(source.getDirectEntity()));
		event.addProperty("base_damage", baseDamage);
		event.addProperty("damage", damage);
		event.addProperty("health_after", dog.getHealth());
		event.add("dog_pos", position(dog));
		event.addProperty("dog_air", dog.getAirSupply());
		event.addProperty("dog_fall_distance", dog.fallDistance);
		event.addProperty("dog_in_water", dog.isInWater());
		event.addProperty("dog_underwater", dog.isUnderWater());
		event.addProperty("dog_grounded", dog.onGround());
		event.addProperty("dog_vehicle", entityType(dog.getVehicle()));
		if (owner != null && owner.level() == dog.level()) {
			event.add("owner_pos", position(owner));
			event.addProperty("owner_vehicle", entityType(owner.getVehicle()));
			if (owner.getVehicle() != null) event.add("owner_vehicle_pos", position(owner.getVehicle()));
		}
		append("mushroom-damage.jsonl", event);
	}

	private static String entityType(Entity entity) {
		return entity == null ? null : entity.getType().builtInRegistryHolder().key().identifier().toString();
	}

	void recordCombatDamage(float dealt, float fromMobs) {
		var event = new JsonObject();
		event.addProperty("damage_dealt", dealt);
		event.addProperty("damage_taken_from_mobs", fromMobs);
		append("combat-damage.jsonl", event);
	}

	private boolean append(String file, JsonObject event) {
		try {
			Files.writeString(report.resolve(file), event + "\n", StandardOpenOption.CREATE, StandardOpenOption.APPEND);
			return true;
		} catch (IOException failure) {
			System.err.printf("Mushroom report failed for %s: %s%n", file, failure.getMessage());
			return false;
		}
	}

	private String snapshot(MinecraftServer server, String id, long tick) {
		try {
			Path destination = Files.createDirectories(report.resolve("violation-snapshots")).resolve(id + "-" + tick);
			Path pending = Files.createTempDirectory(destination.getParent(), ".snapshot-");
			Path source = server.getWorldPath(LevelResource.ROOT);
			// As with campaign checkpoints, flush and copy on the server thread.
			// No simulation tick or region writer can interleave with the copy.
			if (!server.saveEverything(true, true, true)) throw new IOException("Minecraft did not flush the violation save");
			ExpeditionSaveRecovery.copyWorld(source, pending);
			if (Files.mismatch(source.resolve("level.dat"), pending.resolve("level.dat")) != -1) {
				throw new IOException("The violation copy does not match the saved world");
			}
			Files.move(pending, destination, StandardCopyOption.ATOMIC_MOVE);
			return report.relativize(destination).toString().replace(File.separatorChar, '/');
		} catch (IOException failure) {
			System.err.printf("Mushroom violation snapshot failed for %s: %s%n", id, failure.getMessage());
			return null;
		}
	}

	private static JsonElement position(Entity entity) {
		return JSON.toJsonTree(new double[] {entity.getX(), entity.getY(), entity.getZ()});
	}
}
