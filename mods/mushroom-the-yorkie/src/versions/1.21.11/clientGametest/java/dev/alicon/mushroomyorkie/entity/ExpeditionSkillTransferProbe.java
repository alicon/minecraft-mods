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
import net.minecraft.tags.ItemTags;

/** Independent server witness for the two scripted mailbox requests in a fresh Survival world. */
final class ExpeditionSkillTransferProbe {
	private ExpeditionSkillTransferProbe() {
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var origin = server.computeOnServer(mc -> mc.getPlayerList().getPlayer(ownerId).position());
		var report = status.getParent();
		var requested = report.resolve("skill-transfer-target.json");
		Files.writeString(status, "ready", StandardOpenOption.CREATE_NEW);
		for (int tick = 0; tick < 1200; tick += 2) {
			if (Files.isRegularFile(requested)) {
				var json = JsonParser.parseString(Files.readString(requested)).getAsJsonArray();
				BlockPos pos = new BlockPos(json.get(0).getAsInt(), json.get(1).getAsInt(), json.get(2).getAsInt());
				var block = server.computeOnServer(mc -> {
					var owner = mc.getPlayerList().getPlayer(ownerId);
					var state = owner.level().getBlockState(pos);
					if (origin.distanceTo(pos.getCenter()) > 12 || !state.is(BlockTags.LOGS)
							|| !owner.getInventory().isEmpty() || owner.getStats().getValue(Stats.BLOCK_MINED.get(state.getBlock())) != 0) {
						throw new AssertionError("Expected a nearby natural log and empty starter inventory");
					}
					return state.getBlock();
				});
				Files.writeString(report.resolve("native-skill-transfer-target"), "verified");
				for (int wait = 0; wait < 800; wait += 2) {
					String state = Files.readString(status);
					if ("failed".equals(state)) throw new AssertionError("The skill controller failed before the log pickup");
					if ("finished".equals(state)) {
						server.runOnServer(mc -> {
							var owner = mc.getPlayerList().getPlayer(ownerId);
							if (!owner.isAlive() || owner.isCreative() || !owner.onGround() || owner.position().distanceTo(origin) < 1
									|| owner.level().getBlockState(pos).is(block)
									|| owner.getStats().getValue(Stats.BLOCK_MINED.get(block)) != 1
									|| !owner.getInventory().contains(stack -> stack.is(ItemTags.LOGS))) {
								throw new AssertionError("Expected native walking, log removal, mining statistic and carried log");
							}
						});
						context.takeScreenshot("expedition-survival-skill-transfer");
						System.out.println("Native skill transfer verified: walked, mined one natural log and picked it up");
						return;
					}
					context.waitTicks(2);
				}
				throw new AssertionError("The configured skill pair did not earn a carried log");
			}
			if ("failed".equals(Files.readString(status))) throw new AssertionError("The skill controller found no native route");
			context.waitTicks(2);
		}
		throw new AssertionError("The skill controller did not identify a natural log target");
	}
}
