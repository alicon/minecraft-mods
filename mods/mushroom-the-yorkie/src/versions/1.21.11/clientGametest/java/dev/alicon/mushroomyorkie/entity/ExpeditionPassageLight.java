package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.level.LightLayer;

/** Lighting a Survival player can see at their current position. */
final class ExpeditionPassageLight {
	private static final Map<MinecraftServer, ExpeditionPassageLight> ACTIVE = new HashMap<>();

	static {
		ServerTickEvents.END_SERVER_TICK.register(server -> {
			var sensor = ACTIVE.get(server);
			if (sensor != null) sensor.sample(server);
		});
		ServerLifecycleEvents.SERVER_STOPPED.register(ACTIVE::remove);
	}

	private final UUID ownerId;
	private final Path output;
	private final Path temporary;
	private String previous = "";
	private boolean writeErrorReported;

	private ExpeditionPassageLight(UUID ownerId, Path report) {
		this.ownerId = ownerId;
		this.output = report.resolve("passage-light.json");
		this.temporary = report.resolve("passage-light.tmp");
	}

	static void install(TestServerContext server, UUID ownerId, Path report) {
		server.runOnServer(minecraft -> ACTIVE.put(minecraft, new ExpeditionPassageLight(ownerId, report)));
	}

	private void sample(MinecraftServer server) {
		if (server.getTickCount() % 5 != 0) return;
		var owner = server.getPlayerList().getPlayer(ownerId);
		if (owner == null || !owner.isAlive()) return;
		var pos = owner.blockPosition();
		var level = owner.level();
		var tile = """
				{"x":%d,"y":%d,"z":%d,"dimension":"%s","under_cover":%b,"block_light":%d,"sky_light":%d}
				""".formatted(pos.getX(), pos.getY(), pos.getZ(), level.dimension().identifier(),
				!level.canSeeSky(pos), level.getBrightness(LightLayer.BLOCK, pos),
				level.getBrightness(LightLayer.SKY, pos));
		if (tile.equals(previous)) return;
		try {
			Files.writeString(temporary, tile);
			Files.move(temporary, output, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
			previous = tile;
		} catch (IOException error) {
			if (!writeErrorReported) {
				writeErrorReported = true;
				System.err.println("Could not publish Survival passage light: " + error.getMessage());
			}
		}
	}
}
