package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;

/** Exercises native deaths on a disposable save without asking the driver to rewind it. */
final class ExpeditionContinuityProbe {
	private ExpeditionContinuityProbe() {}

	static void tick(TestServerContext server, UUID ownerId, UUID dogId, Path report) throws IOException {
		if (!Files.deleteIfExists(report.resolve("continuity-probe-deaths"))) return;
		String result = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var level = owner.level();
			var mushroom = level.getEntity(dogId);
			if (!(mushroom instanceof MushroomYorkieEntity) || !mushroom.isAlive()) {
				throw new AssertionError("The continuity probe needs the original living companion");
			}
			mushroom.kill(level);
			owner.kill(level);
			return "owner_dead=" + !owner.isAlive() + ",companion_dead=" + !mushroom.isAlive();
		});
		Files.writeString(report.resolve("continuity-probe-result"), result);
	}
}
