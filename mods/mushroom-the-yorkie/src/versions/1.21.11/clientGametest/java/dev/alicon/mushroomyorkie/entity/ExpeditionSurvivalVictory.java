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
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.tags.StructureTags;
import net.minecraft.world.Difficulty;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.entity.EntityTypeTest;

final class ExpeditionSurvivalVictory {
	static final int STRONGHOLD_EYES = 20;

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
		return verifyDragonDefeated(server, ownerId, null, dragonId, Level.END);
	}

	static JsonObject verifyHome(TestServerContext server, UUID ownerId, UUID dogId, UUID dragonId) {
		return verifyDragonDefeated(server, ownerId, dogId, dragonId, Level.OVERWORLD);
	}

	private static JsonObject verifyDragonDefeated(TestServerContext server, UUID ownerId, UUID dogId,
			UUID dragonId, net.minecraft.resources.ResourceKey<Level> expectedDimension) {
		return server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var end = minecraft.getLevel(Level.END);
			if (owner == null || !owner.isAlive() || owner.isCreative() || owner.isSpectator()
					|| end == null || !owner.level().dimension().equals(expectedDimension)
					|| dragonId == null || end.getEntity(dragonId) != null
					|| minecraft.getWorldData().getDifficulty() != Difficulty.NORMAL
					|| minecraft.getWorldData().isAllowCommands() || !hasOpenExit(end)) {
				throw new AssertionError("Expected the observed dragon gone and its exit open in Normal Survival");
			}
			if (dogId != null) {
				var dogs = minecraft.overworld().getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class),
						dog -> dog.isAlive() && dog.belongsTo(owner));
				if (dogs.size() != 1 || !dogs.getFirst().getUUID().equals(dogId)) {
					throw new AssertionError("Expected the original living dog back in the Overworld after the dragon fight");
				}
			}
			var evidence = new JsonObject();
			evidence.addProperty("owner", ownerId.toString());
			evidence.addProperty("dragon", dragonId.toString());
			if (dogId != null) evidence.addProperty("dog", dogId.toString());
			evidence.addProperty("seed", minecraft.overworld().getSeed());
			evidence.addProperty("tick", end.getGameTime());
			return evidence;
		});
	}

	static void verifyStrongholdArrival(ServerPlayer owner, MushroomYorkieEntity dog, boolean assistedPostBlaze) {
		var underground = owner.level().findNearestMapStructure(StructureTags.EYE_OF_ENDER_LOCATED, owner.blockPosition(), 16, false);
		var stats = owner.getStats();
		var position = owner.blockPosition();
		boolean atPortal = BlockPos.betweenClosedStream(position.offset(-6, -2, -6), position.offset(6, 2, 6))
				.filter(pos -> owner.level().getBlockState(pos).is(Blocks.END_PORTAL_FRAME)).count() == 12;
		boolean blazeSupplies = assistedPostBlaze || (stats.getValue(Stats.ENTITY_KILLED.get(EntityType.BLAZE)) > 0
				&& stats.getValue(Stats.ITEM_CRAFTED.get(Items.BLAZE_POWDER)) >= STRONGHOLD_EYES);
		if (underground == null || !atPortal || dog.distanceTo(owner) > 16 || !blazeSupplies
				|| stats.getValue(Stats.ITEM_CRAFTED.get(Items.ENDER_EYE)) < STRONGHOLD_EYES
				|| stats.getValue(Stats.ITEM_USED.get(Items.ENDER_EYE)) < 2
				|| owner.getInventory().countItem(Items.ENDER_EYE) < 12
				|| owner.getInventory().countItem(Items.WATER_BUCKET) < 2
				|| owner.getInventory().countItem(Items.BOW) < 1
				|| owner.getInventory().countItem(Items.ARROW) < 96) {
			throw new AssertionError("Expected the original dog, earned Eyes, bow, arrows and two water buckets at the stronghold portal room");
		}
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
