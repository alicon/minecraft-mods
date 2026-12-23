package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.stats.Stats;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.phys.Vec3;

/** Independent server witness for the scripted mailbox requests in a fresh Survival world. */
final class ExpeditionSkillTransferProbe {
	private record Drop(UUID id, Vec3 approach) {
	}

	private ExpeditionSkillTransferProbe() {
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var origin = server.computeOnServer(mc -> mc.getPlayerList().getPlayer(ownerId).position());
		var report = status.getParent();
		var requested = report.resolve("skill-transfer-target.json");
		var requestedDrop = report.resolve("skill-transfer-drop.json");
		Files.writeString(status, "ready", StandardOpenOption.CREATE_NEW);
		for (int tick = 0; tick < 1200; tick += 2) {
			if (Files.isRegularFile(requested)) {
				var json = JsonParser.parseString(Files.readString(requested)).getAsJsonArray();
				BlockPos pos = new BlockPos(json.get(0).getAsInt(), json.get(1).getAsInt(), json.get(2).getAsInt());
				var block = server.computeOnServer(mc -> {
					var owner = mc.getPlayerList().getPlayer(ownerId);
					var state = owner.level().getBlockState(pos);
					var item = state.getBlock().asItem();
					if (origin.distanceTo(pos.getCenter()) > 12 || !state.is(BlockTags.LOGS)
							|| !owner.getInventory().isEmpty() || owner.getStats().getValue(Stats.BLOCK_MINED.get(state.getBlock())) != 0
							|| owner.getStats().getValue(Stats.ITEM_PICKED_UP.get(item)) != 0
							|| !owner.level().getEntitiesOfClass(ItemEntity.class, owner.getBoundingBox().inflate(20),
									drop -> drop.getItem().is(item)).isEmpty()) {
						throw new AssertionError("Expected a nearby natural log and empty starter inventory");
					}
					return state.getBlock();
				});
				var item = block.asItem();
				Files.writeString(report.resolve("native-skill-transfer-target"), "verified");
				Drop seen = null;
				for (int wait = 0; wait < 800; wait += 2) {
					String state = Files.readString(status);
					if ("failed".equals(state)) throw new AssertionError("The skill controller failed before the log pickup");
					if (seen == null && Files.isRegularFile(requestedDrop)) {
						int id = JsonParser.parseString(Files.readString(requestedDrop)).getAsInt();
						seen = server.computeOnServer(mc -> {
							var owner = mc.getPlayerList().getPlayer(ownerId);
							var drops = owner.level().getEntitiesOfClass(ItemEntity.class, owner.getBoundingBox().inflate(10),
									drop -> drop.getItem().is(item));
							if (drops.size() != 1 || drops.getFirst().getId() != id || drops.getFirst().getItem().getCount() != 1
									|| drops.getFirst().distanceToSqr(pos.getCenter()) >= 6.25 || owner.getInventory().countItem(item) != 0
									|| owner.getStats().getValue(Stats.ITEM_PICKED_UP.get(item)) != 0
									|| owner.getStats().getValue(Stats.BLOCK_MINED.get(block)) != 1) {
								throw new AssertionError("Expected the unique new log drop and no carried log before the pickup walk");
							}
							return new Drop(drops.getFirst().getUUID(), owner.position());
						});
						Files.writeString(report.resolve("native-skill-transfer-drop"), "verified");
					}
					if ("finished".equals(state)) {
						var picked = seen;
						server.runOnServer(mc -> {
							var owner = mc.getPlayerList().getPlayer(ownerId);
							if (picked == null || !owner.isAlive() || owner.isCreative() || !owner.onGround() || owner.isInWater()
									|| owner.position().distanceTo(origin) < 1 || owner.position().distanceTo(picked.approach()) < 0.5
									|| owner.level().getBlockState(pos).is(block)
									|| owner.getStats().getValue(Stats.BLOCK_MINED.get(block)) != 1
									|| owner.getStats().getValue(Stats.ITEM_PICKED_UP.get(item)) != 1
									|| owner.getInventory().countItem(item) != 1 || owner.level().getEntity(picked.id()) != null) {
								throw new AssertionError("Expected native walking and pickup of the same cut log");
							}
						});
						context.takeScreenshot("expedition-survival-skill-transfer");
						System.out.println("Native skill transfer verified: walked, mined one natural log and picked it up");
						return;
					}
					context.waitTicks(2);
				}
				throw new AssertionError("The configured skill sequence did not earn a carried log");
			}
			if ("failed".equals(Files.readString(status))) throw new AssertionError("The skill controller found no native route");
			context.waitTicks(2);
		}
		throw new AssertionError("The skill controller did not identify a natural log target");
	}
}
