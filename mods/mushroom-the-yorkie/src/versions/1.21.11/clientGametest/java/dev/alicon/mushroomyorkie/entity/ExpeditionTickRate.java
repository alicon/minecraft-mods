package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;

final class ExpeditionTickRate {
	private static final String VARIABLE = "MUSHROOM_EXPEDITION_TICK_RATE";
	private static final int DEFAULT_TPS = 20;

	private ExpeditionTickRate() {
	}

	static void apply(TestServerContext server, Path status) throws IOException {
		int requested = requestedRate();
		int applied = server.computeOnServer(minecraft -> {
			var ticks = minecraft.tickRateManager();
			if (ticks.tickrate() != requested) {
				ticks.setTickRate(requested);
			}
			if (ticks.tickrate() != requested) {
				throw new AssertionError("The integrated server did not apply " + requested + " TPS");
			}
			return (int) ticks.tickrate();
		});
		Files.writeString(status.resolveSibling("playtest.log"), "[" + Instant.now() + "] Tick rate | " + applied + "\n",
				StandardOpenOption.CREATE, StandardOpenOption.APPEND);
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
