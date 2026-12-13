package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.entity.ExpeditionEndCrystalClientScenario.GeneratedCamp;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;

final class ExpeditionWaterLanding {
	private ExpeditionWaterLanding() {
	}

	static void verify(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, GeneratedCamp camp, boolean liveView, boolean ledge) throws IOException {
		for (int tick = 0; tick < 200 && !"fall-ready".equals(Files.readString(status)); tick += 5) {
			if ("failed".equals(Files.readString(status))) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		if (!"fall-ready".equals(Files.readString(status))) throw new AssertionError("The bucket reflex was not armed");
		int bucketsBefore = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var end = minecraft.getLevel(Level.END);
			var start = camp.start();
			if (ledge) {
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
			if (bucketsBefore < 1 || !owner.isAlive() || owner.getHealth() < (ledge ? owner.getMaxHealth() : 15)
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
