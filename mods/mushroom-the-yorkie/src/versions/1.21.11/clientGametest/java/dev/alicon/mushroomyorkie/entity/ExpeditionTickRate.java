package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.minecraft.server.MinecraftServer;

final class ExpeditionTickRate {
	private static final String VARIABLE = "MUSHROOM_EXPEDITION_TICK_RATE";
	private static final int DEFAULT_TPS = 20;
	private static final int CADENCE_WINDOW_TICKS = 200;
	private static final Map<MinecraftServer, Cadence> ACTIVE_CADENCE = new HashMap<>();

	static {
		ServerTickEvents.END_SERVER_TICK.register(ExpeditionTickRate::observeCadence);
		ServerLifecycleEvents.SERVER_STOPPED.register(ACTIVE_CADENCE::remove);
	}

	private record Cadence(Path log, int requested, long startingTick, long startingNanos) {
	}

	private ExpeditionTickRate() {
	}

	static void apply(TestServerContext server, Path status) throws IOException {
		int requested = requestedRate();
		Path playtestLog = status.resolveSibling("playtest.log");
		int applied = server.computeOnServer(minecraft -> {
			var ticks = minecraft.tickRateManager();
			if (ticks.tickrate() != requested) {
				ticks.setTickRate(requested);
			}
			if (ticks.tickrate() != requested) {
				throw new AssertionError("The integrated server did not apply " + requested + " TPS");
			}
			ACTIVE_CADENCE.put(minecraft, new Cadence(playtestLog, requested, minecraft.overworld().getGameTime(), System.nanoTime()));
			return (int) ticks.tickrate();
		});
		Files.writeString(playtestLog, "[" + Instant.now() + "] Tick rate | " + applied + "\n",
				StandardOpenOption.CREATE, StandardOpenOption.APPEND);
	}

	private static void observeCadence(MinecraftServer server) {
		var sample = ACTIVE_CADENCE.get(server);
		if (sample == null) return;
		long ticks = server.overworld().getGameTime() - sample.startingTick();
		if (ticks < CADENCE_WINDOW_TICKS) return;
		ACTIVE_CADENCE.remove(server);
		long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - sample.startingNanos());
		try {
			Files.writeString(sample.log(), "[" + Instant.now() + "] Tick cadence | requested_tps=" + sample.requested()
					+ " game_ticks=" + ticks + " elapsed_ms=" + elapsedMs + "\n", StandardOpenOption.CREATE, StandardOpenOption.APPEND);
		} catch (IOException failure) {
			System.err.printf("Could not write expedition tick cadence: %s%n", failure.getMessage());
		}
	}

	private static int requestedRate() {
		String setting = System.getenv(VARIABLE);
		if (setting == null) return DEFAULT_TPS;
		try {
			int value = Integer.parseInt(setting);
			if (value >= 1 && value <= 1_000) return value;
		} catch (NumberFormatException ignored) {
			// Use the same diagnostic for malformed and out-of-range values.
		}
		throw new IllegalArgumentException(VARIABLE + " must be an integer from 1 to 1000 TPS");
	}
}
