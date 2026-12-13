package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.entity.ExpeditionEndCrystalClientScenario.GeneratedCamp;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;

final class ExpeditionWaterLanding {
	private ExpeditionWaterLanding() {
	}

	static void verify(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, GeneratedCamp camp, boolean liveView, String fall) throws IOException {
		for (int tick = 0; tick < 200 && !"fall-ready".equals(Files.readString(status)); tick += 5) {
			if ("failed".equals(Files.readString(status))) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		if (!"fall-ready".equals(Files.readString(status))) throw new AssertionError("The bucket reflex was not armed");
		// I2XlLA: a swoop diverted the staged fall 30 blocks from the surveyed landing.
		// Freeze only the dragon during this isolated drill. The duel never enters this method.
		UUID dragonId = server.computeOnServer(minecraft -> {
			var end = minecraft.getLevel(Level.END);
			if (!(end.getEntity(end.getDragonFight().getDragonUUID()) instanceof EnderDragon dragon) || dragon.isNoAi()) {
				throw new AssertionError("Expected an active dragon before the isolated landing drill");
			}
			dragon.setNoAi(true);
			return dragon.getUUID();
		});
		try {
			drop(context, server, ownerId, status, camp, liveView, fall);
		} finally {
			server.runOnServer(minecraft -> {
				if (minecraft.getLevel(Level.END).getEntity(dragonId) instanceof EnderDragon dragon) dragon.setNoAi(false);
			});
		}
	}

	private static void drop(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, GeneratedCamp camp, boolean liveView, String fall) throws IOException {
		int bucketsBefore = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var end = minecraft.getLevel(Level.END);
			var start = camp.start();
			if ("spike".equals(fall)) {
				// LcJcj5: a foot overlaps a 33-block spike. A vertical fall skips its entire reach window.
				for (int y = 0; y < 33; y++) {
					end.setBlockAndUpdate(start.east().above(y), Blocks.OBSIDIAN.defaultBlockState());
				}
				owner.teleportTo(end, start.getX() + 0.813, start.getY() + 275.464, start.getZ() + 0.263, Set.of(), 0, 0, false);
			} else if ("ledge".equals(fall)) {
				// 1GFPhj: the center is over lower ground, but the west edge of the player lands on the lip.
				end.setBlockAndUpdate(start.east().below(), Blocks.AIR.defaultBlockState());
				end.setBlockAndUpdate(start.east().below(2), Blocks.END_STONE.defaultBlockState());
				owner.teleportTo(end, start.getX() + 1.162, start.getY() + 38.838, start.getZ() + 0.353, Set.of(), 0, 0, false);
			} else {
				owner.teleportTo(end, start.getX() + 0.5, start.getY() + 110, start.getZ() + 0.5, Set.of(), 0, 0, false);
			}
			return owner.getInventory().countItem(Items.WATER_BUCKET);
		});
		for (int tick = 0; tick < 300 && !"finished".equals(Files.readString(status)); tick += 5) {
			if ("failed".equals(Files.readString(status))) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		server.runOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var end = minecraft.getLevel(Level.END);
			if (bucketsBefore < 1 || !owner.isAlive() || owner.getHealth() < ("1".equals(fall) ? 15 : owner.getMaxHealth())
					|| owner.getInventory().countItem(Items.WATER_BUCKET) != bucketsBefore - 1
					|| !end.getBlockState(camp.start()).is(Blocks.WATER) || !end.getFluidState(camp.start()).isSource()
					|| !(end.getEntity(camp.dogId()) instanceof MushroomYorkieEntity dog) || !dog.isAlive()
					|| dog.getHealth() < camp.dogHealth()) {
				throw new AssertionError("Expected the native bucket landing to save the player and leave the original dog unharmed");
			}
			System.out.printf("Expedition native water landing passed: health=%.2f dog=%s%n", owner.getHealth(), dog.getUUID());
		});
		if (!"finished".equals(Files.readString(status))) throw new AssertionError("The client did not observe the water landing");
		context.takeScreenshot("expedition-survival-dragon-water-landing");
	}
}
