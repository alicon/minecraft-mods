package dev.alicon.mushroomyorkie.entity;

import com.google.gson.Gson;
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
import net.minecraft.resources.ResourceKey;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.storage.LevelResource;

/** Writes one event per invariant and distinct detail transition, with one consistent save per invariant. */
final class MushroomViolationReport {
	private static final Gson JSON = new Gson();
	private final Path report;
	private final Map<String, String> snapshots = new HashMap<>();
	private final Set<String> observed = new HashSet<>();
	private Set<String> previousSample = Set.of();

	MushroomViolationReport(Path report) {
		this.report = report;
	}

	void finishSample() {
		previousSample = Set.copyOf(observed);
		observed.clear();
	}

	void recordPathCare(UUID original, long tick, ResourceKey<Level> dimension, MushroomYorkieEntity dog,
			boolean following, Float distance, double followLimit, int followGraceTicks) {
		var sample = new JsonObject();
		sample.addProperty("dog", original.toString());
		sample.addProperty("tick", tick);
		sample.addProperty("dimension", dimension.identifier().toString());
		sample.addProperty("following", following);
		sample.addProperty("staying", dog != null && (dog.isOrderedToSit() || dog.isHoldingExpeditionShelter()));
		sample.addProperty("hunger", dog == null ? null : dog.needs.hunger());
		sample.addProperty("needsFood", dog != null && dog.needs.hunger() >= DomesticCarePolicy.FOOD_HUNGER_THRESHOLD);
		sample.addProperty("distance", distance);
		sample.addProperty("followLimit", followLimit);
		sample.addProperty("followGraceTicks", followGraceTicks);
		Path pending = report.resolve(".path-care.pending");
		try {
			Files.writeString(pending, sample.toString());
			Files.move(pending, report.resolve("mushroom-path-care.json"),
					StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
		} catch (IOException failure) {
			System.err.printf("Could not publish the Mushroom path care sample: %s%n", failure.getMessage());
		}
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
