package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.gamerules.GameRules;

final class ExpeditionPathHandoffClientScenario {
	private ExpeditionPathHandoffClientScenario() {}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			AtomicReference<UUID> original, Path status) throws IOException {
		if (!Boolean.getBoolean("playtest.bridge.baritone")) {
			throw new AssertionError("The native handoff needs the opt-in Baritone bridge");
		}
		String preset = System.getenv("MUSHROOM_EXPEDITION_PATH_FIXTURE");
		if ("ridge".equals(preset) || "ridge-detour".equals(preset)) {
			ExpeditionRidgeTraversalScenario.run(context, server, ownerId, original, status, "ridge".equals(preset));
			return;
		}
		Path report = status.getParent();
		BlockPos goal = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var start = owner.blockPosition();
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setMushroomOrderedToSit(true);
			dog.needs.advanceHunger(65);
			dog.setPos(start.getX() + 0.5, start.getY(), start.getZ() - 1.5);
			if (!level.addFreshEntity(dog)) throw new AssertionError("Could not add the original Mushroom");
			original.set(dog.getUUID());
			return start.east(36);
		});
		context.waitTicks(24);
		var fixture = new JsonObject();
		fixture.addProperty("dog", original.get().toString());
		var coordinates = new JsonArray();
		coordinates.add(goal.getX());
		coordinates.add(goal.getY());
		coordinates.add(goal.getZ());
		fixture.add("goal", coordinates);
		Files.writeString(report.resolve("path-handoff-fixture.json"), fixture.toString());
		Files.writeString(status, "ready");
		awaitFile(context, status, "path-care-checked");
		var care = awaitEvent(context, status, "path-care").getAsJsonObject("care");
		if (!care.get("staying").getAsBoolean() || !care.get("needsFood").getAsBoolean()) {
			throw new AssertionError("The long-path gate did not observe the original dog's stay and hunger");
		}
		server.runOnServer(minecraft -> {
			var dog = (MushroomYorkieEntity) minecraft.overworld().getEntity(original.get());
			dog.needs.eatMeal();
			dog.setMushroomOrderedToSit(false);
		});
		context.waitTicks(24);
		Files.writeString(report.resolve("path-follow-ready"), original.get().toString());
		awaitEvent(context, status, "path-started");
		var threat = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var mob = Objects.requireNonNull(EntityType.HUSK.create(level, EntitySpawnReason.TRIGGERED));
			mob.setNoAi(true);
			mob.setPos(owner.getX() + 5.0, owner.getY(), owner.getZ());
			if (!level.addFreshEntity(mob)) throw new AssertionError("Could not add the mid-path hostile");
			return new Threat(mob.getUUID(), level.getGameTime());
		});
		var stopped = awaitEvent(context, status, "path-interrupted");
		var released = stopped.getAsJsonObject("status");
		long delay = released.get("gameTime").getAsLong() - threat.tick();
		if (delay < 0 || delay > 10 || released.get("inputsHeld").getAsBoolean()
				|| !"minecraft:husk".equals(stopped.get("threat").getAsString())) {
			throw new AssertionError("The native threat handoff missed its ten-tick deadline or kept input: " + stopped);
		}
		context.waitTicks(24);
		server.runOnServer(minecraft -> {
			var mob = minecraft.overworld().getEntity(threat.mob());
			if (mob != null) mob.discard();
		});
		var arrived = awaitEvent(context, status, "path-terminal");
		if (!"arrived".equals(arrived.getAsJsonObject("status").get("state").getAsString())
				|| arrived.getAsJsonObject("agent").get("moveTicksLeft").getAsInt() != 0) {
			throw new AssertionError("The resumed path did not release both movement controllers");
		}
		var regrouped = awaitEvent(context, status, "path-regrouped");
		if (!original.get().toString().equals(regrouped.get("dog").getAsString())) {
			throw new AssertionError("Another dog was accepted at the end of the route");
		}
		for (int elapsed = 0; elapsed < 120; elapsed += 2) {
			if ("finished".equals(Files.readString(status).strip())) {
				System.out.printf("Expedition path handoff: cancelled in %d native ticks, resumed and regrouped with %s%n",
						delay, original.get());
				return;
			}
			context.waitTicks(2);
		}
		throw new AssertionError("The controller did not finish the native handoff fixture");
	}

	private record Threat(UUID mob, long tick) {}

	private static JsonObject awaitEvent(ClientGameTestContext context, Path status, String action) throws IOException {
		Path trace = status.resolveSibling("actions.jsonl");
		for (int elapsed = 0; elapsed < 600; elapsed += 2) {
			if (Files.isRegularFile(trace)) {
				for (String line : Files.readAllLines(trace)) {
					if (line.contains("\"action\":\"" + action + "\"") && line.endsWith("}")) {
						return JsonParser.parseString(line).getAsJsonObject();
					}
				}
			}
			checkRunning(status);
			context.waitTicks(2);
		}
		throw new AssertionError("Timed out waiting for " + action);
	}

	private static void awaitFile(ClientGameTestContext context, Path status, String name) throws IOException {
		for (int elapsed = 0; elapsed < 300; elapsed += 2) {
			if (Files.isRegularFile(status.resolveSibling(name))) return;
			checkRunning(status);
			context.waitTicks(2);
		}
		throw new AssertionError("Timed out waiting for " + name);
	}

	private static void checkRunning(Path status) throws IOException {
		if ("failed".equals(Files.readString(status).strip())) throw new AssertionError("The native handoff controller failed");
	}
}
