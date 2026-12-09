package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.serialization.JsonOps;
import dev.alicon.mushroomyorkie.item.ModItems;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.FileSystemException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.client.gametest.v1.screenshot.TestScreenshotOptions;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;

final class ExpeditionCampaignCheckpoint {
	static final Set<String> END_PHASES = Set.of("end-surface", "end-crystals");
	static final Set<String> POST_NETHER_PHASES = Set.of(
			"nether-returned", "gather-eyes", "arm-for-end", "follow-eyes", "descend-stronghold", "cross-end",
			"end-surface", "end-crystals");
	static final Set<String> PHASES = Set.of(
			"stone", "iron", "portal-site", "nether", "nether-returned",
			"gather-eyes", "arm-for-end", "follow-eyes", "descend-stronghold", "cross-end",
			"end-surface", "end-crystals");
	private final String drill = System.getenv("MUSHROOM_EXPEDITION_CHECKPOINT_DRILL");
	private int savedCount;

	static void captureProgress(ClientGameTestContext context, Path report) throws IOException {
		Path request = report.resolve("campaign-progress-view");
		if (!Files.isRegularFile(request)) return;
		Path claimed = report.resolve(".campaign-progress-view");
		try {
			Files.move(request, claimed, StandardCopyOption.ATOMIC_MOVE);
		} catch (FileSystemException unavailable) {
			// Windows can hold a screenshot request open while it is being published.
			// Leave it queued for the next tick so the campaign keeps playing.
			return;
		}
		String label = Files.readString(claimed).strip();
		Files.delete(claimed);
		if (!label.matches("[0-9]{2}-[a-z0-9-]{1,60}")) {
			System.err.println("Skipped campaign progress view with an invalid label");
			return;
		}
		Path screenshots = Files.createDirectories(report.resolve("progress-screenshots"));
		if (!Files.exists(screenshots.resolve(label + ".png"))) {
			context.takeScreenshot(TestScreenshotOptions.of(label).disableCounterPrefix().withDestinationDir(screenshots));
		}
	}

	void service(TestServerContext server, UUID ownerId, UUID dogId, Path source, Path report, String stage)
			throws IOException {
		Path requestFile = report.resolve("campaign-save-request.json");
		if (!Files.isRegularFile(requestFile)) return;
		var request = JsonParser.parseString(Files.readString(requestFile)).getAsJsonObject();
		Files.delete(requestFile);
		String requestId = request.get("id").getAsString();
		var campaign = request.getAsJsonObject("checkpoint");
		String phase = campaign.get("phase").getAsString();
		if (!requestId.matches("[0-9]+-[0-9]+") || !PHASES.contains(phase)
				|| !stage.equals(campaign.get("stage").getAsString())) {
			throw new IOException("Invalid campaign save request");
		}
		Path snapshot = report.resolve("campaign-checkpoint-" + requestId);
		boolean inEnd = END_PHASES.contains(phase);
		var expectedDim = inEnd ? Level.END : Level.OVERWORLD;
		double maxDogDistance = inEnd ? 64.0 : 8.0;
		boolean saved = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			if (dogId == null || owner == null || !owner.isAlive() || owner.getHealth() < 14
					|| owner.isSleeping() || !owner.onGround() || owner.isInWater() || owner.isOnFire()
					|| owner.level().dimension() != expectedDim
					|| !owner.getGameProfile().name().equals(campaign.get("owner").getAsString())
					|| !dogId.toString().equals(campaign.get("dog").getAsString())
					|| !(owner.level().getEntity(dogId) instanceof MushroomYorkieEntity dog)
					|| !dog.isAlive() || !dog.belongsTo(owner) || dog.getHealth() < 9 || dog.isInWater()
					|| dog.isOnFire() || dog.distanceTo(owner) > maxDogDistance
					|| "portal-site".equals(phase) && !readyAtPortalSite(owner, dog, campaign)
					|| "nether".equals(phase) && !readyForNether(owner, dog)
					|| !owner.level().getEntitiesOfClass(Mob.class, owner.getBoundingBox().inflate(12),
						mob -> mob instanceof Enemy && mob.isAlive()).isEmpty()) {
				return false;
			}
			// Flush and copy on the server thread so gameplay cannot interleave with the snapshot.
			try {
				var manifest = new JsonObject();
				manifest.addProperty("source", snapshot.resolve("world").toString());
				manifest.addProperty("seed", Long.toString(owner.level().getSeed()));
				manifest.addProperty("owner", ownerId.toString());
				manifest.addProperty("dog", dogId.toString());
				var dogPosition = new JsonArray();
				dogPosition.add(dog.getBlockX());
				dogPosition.add(dog.getBlockY());
				dogPosition.add(dog.getBlockZ());
				manifest.add("dogPosition", dogPosition);
				campaign.remove("bridgeFingerprint");
				campaign.addProperty("gameTime", owner.level().getGameTime());
				manifest.add("campaign", campaign);
				manifest.add("inventory", inventory(owner));
				if (!minecraft.saveEverything(true, true, true)) {
					throw new IOException("Minecraft did not flush the campaign save");
				}
				Path pending = Files.createTempDirectory(report, ".campaign-checkpoint-");
				ExpeditionSaveRecovery.copyWorld(source, pending.resolve("world"));
				ExpeditionSaveRecovery.copyAvatar(report, pending.resolve("world"));
				if (Files.mismatch(source.resolve("level.dat"), pending.resolve("world/level.dat")) != -1) {
					throw new IOException("The campaign copy does not match the saved world");
				}
				Files.writeString(pending.resolve("restore.json"), manifest.toString());
				Files.move(pending, snapshot, StandardCopyOption.ATOMIC_MOVE);
				return true;
			} catch (IOException failure) {
				throw new UncheckedIOException(failure);
			}
		});
		if (saved) {
			savedCount++;
			System.out.printf("Expedition campaign checkpoint: phase=%s owner=%s dog=%s path=%s%n",
					phase, ownerId, dogId, snapshot);
		}
		Path result = report.resolve("campaign-save-result-" + requestId);
		Path pending = Files.writeString(result.resolveSibling(result.getFileName() + ".tmp"), saved ? "saved" : "unsafe");
		Files.move(pending, result, StandardCopyOption.ATOMIC_MOVE);
		if (saved && "owner-death".equals(drill) && savedCount == 1) {
			server.runOnServer(minecraft -> {
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				if (owner != null && owner.isAlive()) {
					System.out.printf("Expedition campaign drill: controlled player death owner=%s%n", ownerId);
					owner.kill(owner.level());
				}
			});
		}
		if (saved && "1".equals(drill) && savedCount == 2) {
			server.runOnServer(minecraft -> {
				var level = minecraft.overworld();
				var dog = level.getEntity(dogId);
				if (dog instanceof MushroomYorkieEntity mushroom && mushroom.isAlive()) {
					System.out.printf("Expedition campaign drill: controlled companion loss dog=%s%n", dogId);
					mushroom.kill(level);
				}
			});
		}
	}

	static boolean readyForNether(ServerPlayer owner, MushroomYorkieEntity dog) {
		return dog.hasHarness() && dog.hasExpeditionVest() && !dog.isOrderedToSit()
				&& owner.getInventory().contains(stack -> stack.is(ModItems.CAMP_MAT));
	}

	static boolean readyAtPortalSite(ServerPlayer owner, MushroomYorkieEntity dog, JsonObject campaign) {
		var site = campaign.getAsJsonArray("portalSite");
		if (site == null || site.size() != 3 || dog.isOrderedToSit() || !owner.blockPosition().equals(
				new BlockPos(site.get(0).getAsInt(), site.get(1).getAsInt(), site.get(2).getAsInt()))) return false;
		if (owner.getInventory().countItem(Items.WATER_BUCKET) > 0) return true;
		var opening = campaign.getAsJsonArray("earlyPortalOpening");
		if (opening == null || opening.size() != 3) return false;
		var pos = new BlockPos(opening.get(0).getAsInt(), opening.get(1).getAsInt(), opening.get(2).getAsInt());
		return owner.blockPosition().distSqr(pos) <= 16 && owner.level().getBlockState(pos).is(Blocks.NETHER_PORTAL);
	}

	static JsonObject inventory(ServerPlayer owner) {
		var inventory = owner.getInventory();
		var ops = owner.registryAccess().createSerializationContext(JsonOps.INSTANCE);
		var stacks = new JsonArray();
		for (int slot = 0; slot < inventory.getContainerSize(); slot++) {
			stacks.add(ItemStack.OPTIONAL_CODEC.encodeStart(ops, inventory.getItem(slot)).getOrThrow());
		}
		var evidence = new JsonObject();
		evidence.add("slots", stacks);
		evidence.addProperty("selected", inventory.getSelectedSlot());
		return evidence;
	}
}
