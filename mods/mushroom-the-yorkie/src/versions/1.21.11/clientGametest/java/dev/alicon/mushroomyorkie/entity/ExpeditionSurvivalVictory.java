package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.Difficulty;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;

final class ExpeditionSurvivalVictory {
	private ExpeditionSurvivalVictory() {
	}

	static boolean hasOpenExit(ServerLevel end) {
		var fight = end.getDragonFight();
		if (fight == null) return false;
		var data = fight.saveData();
		return data.dragonKilled() && data.exitPortalLocation().filter(exit ->
				BlockPos.betweenClosedStream(exit.offset(-3, 0, -3), exit.offset(3, 1, 3))
						.anyMatch(pos -> end.getBlockState(pos).is(Blocks.END_PORTAL))).isPresent();
	}

	static JsonObject verify(TestServerContext server, UUID ownerId, UUID dragonId) {
		return server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var end = minecraft.getLevel(Level.END);
			if (owner == null || !owner.isAlive() || owner.isCreative() || owner.isSpectator()
					|| end == null || owner.level() != end || dragonId == null || end.getEntity(dragonId) != null
					|| minecraft.getWorldData().getDifficulty() != Difficulty.NORMAL
					|| minecraft.getWorldData().isAllowCommands() || !hasOpenExit(end)) {
				throw new AssertionError("Expected the observed dragon gone and its exit open in Normal Survival");
			}
			var evidence = new JsonObject();
			evidence.addProperty("owner", ownerId.toString());
			evidence.addProperty("dragon", dragonId.toString());
			evidence.addProperty("seed", minecraft.overworld().getSeed());
			evidence.addProperty("tick", end.getGameTime());
			return evidence;
		});
	}

	static void archive(Path save, Path report, JsonObject evidence, Path restoredFrom) throws IOException {
		var pending = Files.createTempDirectory(report, ".winning-world-");
		ExpeditionSaveRecovery.copyWorld(save, pending.resolve("world"));
		if (Files.mismatch(save.resolve("level.dat"), pending.resolve("world/level.dat")) != -1) {
			throw new IOException("The winning save copy differs from the reopened world");
		}
		evidence.addProperty("origin", restoredFrom == null ? "fresh" : "restored");
		if (restoredFrom != null) evidence.addProperty("restoredFrom", restoredFrom.toString());
		Files.writeString(pending.resolve("victory.json"), evidence.toString());
		Files.move(pending, report.resolve("winning-world"), StandardCopyOption.ATOMIC_MOVE);
	}
}
