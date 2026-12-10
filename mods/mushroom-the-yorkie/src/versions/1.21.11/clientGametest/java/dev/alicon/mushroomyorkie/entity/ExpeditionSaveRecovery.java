package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonPrimitive;
import dev.alicon.mushroomyorkie.item.ModItems;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestSingleplayerContext;
import net.fabricmc.fabric.api.client.gametest.v1.world.TestWorldBuilder;
import net.fabricmc.fabric.api.client.gametest.v1.world.TestWorldSave;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.minecraft.core.BlockPos;
import net.minecraft.resources.ResourceKey;
import net.minecraft.stats.Stats;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.entity.EntityTypeTest;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.storage.LevelResource;

record ExpeditionSaveRecovery(Path source, long seed, UUID owner, UUID dog, JsonObject camp,
		JsonObject ironProgress, JsonObject reunion, JsonObject provision, JsonObject campaign, JsonObject inventory,
		ChunkPos dogChunk, JsonObject continuation, Long lastDogMealAt, ExpeditionBenchmarkStart benchmarkStart,
		boolean generatedPractice) {
	private boolean requiresCompanion() {
		return continuation == null || !continuation.has("companion_optional")
				|| !continuation.get("companion_optional").getAsBoolean();
	}

	static ExpeditionSaveRecovery fromManifest(Path status, String stage) {
		String manifest = System.getenv("MUSHROOM_EXPEDITION_RESTORE_MANIFEST");
		if (manifest == null) return null;
		if (!"adoption".equals(stage) && !"stone".equals(stage) && !"iron".equals(stage) && !"nether".equals(stage) && !"nether-powder".equals(stage)
				&& !"stronghold".equals(stage) && !"assisted".equals(stage) && !"expedition".equals(stage)
				&& !"end-return".equals(stage) && !"reunion".equals(stage) && !"prepared-smelt".equals(stage)
				&& !"prepared-craft".equals(stage) && !"prepared-nether-portal".equals(stage)
				&& !"prepared-iron-vein".equals(stage) && !"prepared-iron-field".equals(stage)
				&& !"prepared-adoption".equals(stage) && !"prepared-starter-gather".equals(stage)
				&& !"prepared-portal-bank".equals(stage) && !"prepared-fortress".equals(stage)
				&& !"prepared-end-kit".equals(stage) && !"prepared-end-portal".equals(stage)
				&& !"prepared-stronghold".equals(stage) && !"prepared-end-arena".equals(stage)
				&& !"prepared-end-camp".equals(stage)) {
			throw new AssertionError("The selected stage does not accept an archived save");
		}
		try {
			var recovery = ExpeditionSaveRecovery.read(Path.of(manifest), status);
			if ("assisted".equals(stage) != (recovery.continuation() != null)
					|| recovery.continuation() != null && recovery.requiresCompanion()
						&& (recovery.dogChunk() == null || recovery.dog() == null)
					|| recovery.campaign() != null && !stage.equals(recovery.campaign().get("stage").getAsString())
					|| recovery.provision() != null && ("end-return".equals(stage) || "reunion".equals(stage))
					|| recovery.campaign() == null && recovery.provision() == null
						&& ("adoption".equals(stage) || "stone".equals(stage))) {
				throw new AssertionError("The expedition archive phase is incompatible with the selected stage");
			}
			return recovery;
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}

	static TestSingleplayerContext openWorld(TestWorldBuilder builder, ExpeditionSaveRecovery recovery) {
		try {
			return recovery == null ? builder.create() : recovery.openCopy(builder, recovery.generatedPractice());
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}

	static ExpeditionSaveRecovery read(Path manifest, Path status) throws IOException {
		var json = JsonParser.parseString(Files.readString(manifest)).getAsJsonObject();
		var source = Path.of(json.get("source").getAsString()).toRealPath();
		var reports = status.getParent().getParent().toRealPath();
		if (!source.startsWith(reports) || !Files.isRegularFile(source.resolve("level.dat"))) {
			throw new IOException("Expected an archived expedition world under " + reports);
		}
		var provision = json.getAsJsonObject("provision");
		var dogPosition = json.getAsJsonArray("dogPosition");
		if (dogPosition != null && dogPosition.size() != 3) throw new IOException("Invalid archived dog position");
		ChunkPos dogChunk = dogPosition == null ? null : new ChunkPos(new BlockPos(
				dogPosition.get(0).getAsInt(), dogPosition.get(1).getAsInt(), dogPosition.get(2).getAsInt()));
		var benchmarkStart = ExpeditionBenchmarkStart.read(json);
		var practice = json.getAsJsonObject("practice");
		boolean generatedPractice = practice != null && new JsonPrimitive("generated").equals(practice.get("kind"));
		boolean noDog = provision != null || benchmarkStart != null && benchmarkStart.beforeAdoption();
		return new ExpeditionSaveRecovery(source, json.get("seed").getAsLong(),
				UUID.fromString(json.get("owner").getAsString()),
				noDog ? null : UUID.fromString(json.get("dog").getAsString()),
				json.getAsJsonObject("camp"), json.getAsJsonObject("ironProgress"), json.getAsJsonObject("reunion"), provision,
				json.getAsJsonObject("campaign"), json.getAsJsonObject("inventory"), dogChunk,
				json.getAsJsonObject("continuation"), json.has("lastDogMealAt") ? json.get("lastDogMealAt").getAsLong() : null,
				benchmarkStart, generatedPractice);
	}

	TestSingleplayerContext openCopy(TestWorldBuilder builder) throws IOException {
		return openCopy(builder, false);
	}

	private TestSingleplayerContext openCopy(TestWorldBuilder builder, boolean holdGeneratedStart) throws IOException {
		TestWorldSave destination;
		try (var empty = builder.create()) {
			destination = empty.getWorldSave();
		}
		var target = destination.getSaveDirectory();
		Files.move(target, target.resolveSibling(target.getFileName() + "-empty"));
		copyWorld(source, target);
		if (holdGeneratedStart || holdCampaignWhileOpening()) {
			Path opening = target.toAbsolutePath().normalize();
			ServerLifecycleEvents.SERVER_STARTED.register(server -> {
				if (server.getWorldPath(LevelResource.ROOT).toAbsolutePath().normalize().equals(opening)) {
					server.tickRateManager().setFrozen(true);
				}
			});
		}
		return destination.open();
	}

	private boolean holdCampaignWhileOpening() {
		return campaign != null && "1".equals(System.getenv("MUSHROOM_EXPEDITION_RECOVER_OWNER"));
	}

	static void copyAvatar(Path from, Path into) throws IOException {
		var file = from.resolve("avatar-personality.json");
		var target = into.resolve(file.getFileName());
		if (Files.isRegularFile(file) && !Files.isSymbolicLink(file)) {
			Files.copy(file, target, StandardCopyOption.REPLACE_EXISTING);
		}
	}

	static void copyWorld(Path source, Path target) throws IOException {
		try (var entries = Files.walk(source)) {
			for (Path entry : entries.toList()) {
				if (Files.isSymbolicLink(entry)) throw new IOException("Symbolic link in expedition archive: " + entry);
				var path = source.relativize(entry);
				if (path.toString().equals("session.lock")) continue;
				var copied = target.resolve(path);
				if (Files.isDirectory(entry)) Files.createDirectories(copied);
				else Files.copy(entry, copied);
			}
		}
	}

	void verifyAndWriteCheckpoint(ClientGameTestContext context, TestSingleplayerContext world, UUID loadedOwner, Path status)
			throws IOException {
		var server = world.getServer();
		var targetDim = continuation != null
				? dimension(requiresCompanion() ? "dog_dimension" : "player_dimension")
				: campaignDimension();
		boolean forced = requiresCompanion() && dogChunk != null && dog != null && server.computeOnServer(minecraft -> {
			var level = minecraft.getLevel(targetDim);
			return level != null && level.getEntity(dog) == null && level.setChunkForced(dogChunk.x, dogChunk.z, true);
		});
		try {
			if (requiresCompanion() && dogChunk != null && dog != null) {
				for (int attempt = 0; attempt < 20
						&& !server.computeOnServer(minecraft -> {
							var level = minecraft.getLevel(targetDim);
							return level != null && level.getEntity(dog) != null;
						}); attempt++) {
					context.waitTicks(3);
				}
			}
			verifyOpenedWorld(world, loadedOwner);
		} finally {
			if (forced) {
				server.runOnServer(minecraft -> {
					var level = minecraft.getLevel(targetDim);
					if (level != null) level.setChunkForced(dogChunk.x, dogChunk.z, false);
				});
			}
		}
		var checkpoint = new JsonObject();
		if (continuation != null) {
			checkpoint.add("continuation", continuation);
			checkpoint.addProperty("seed", Long.toString(seed));
			checkpoint.addProperty("owner", owner.toString());
			checkpoint.addProperty("dog", dog.toString());
		} else if (campaign != null) {
			checkpoint.add("campaign", campaign);
			if (benchmarkStart != null) checkpoint.addProperty("benchmark_start", benchmarkStart.id);
		} else if (provision != null) {
			checkpoint.add("provision", provision);
			if (camp != null) checkpoint.add("camp", camp);
		} else {
			checkpoint.addProperty("dog", dog.toString());
			checkpoint.add("camp", camp);
			if (ironProgress != null) checkpoint.add("ironProgress", ironProgress);
			if (lastDogMealAt != null) checkpoint.addProperty("lastDogMealAt", lastDogMealAt);
		}
		copyAvatar(source, status.getParent());
		Files.writeString(status.resolveSibling("restored-checkpoint.json"), checkpoint.toString());
		if (generatedPractice || holdCampaignWhileOpening()) {
			// The archived world resumes after its original companion has been checked.
			server.runOnServer(minecraft -> minecraft.tickRateManager().setFrozen(false));
		}
	}

	TravelEvidence readTravelEvidence(TestServerContext server, UUID ownerId) {
		String phase = campaign == null ? "" : campaign.get("phase").getAsString();
		if (benchmarkStart != ExpeditionBenchmarkStart.NETHER_ENTRY && !ExpeditionCampaignCheckpoint.POST_NETHER_PHASES.contains(phase)) {
			return new TravelEvidence(false, false, null);
		}
		return server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			if (owner == null) {
				return new TravelEvidence(false, false, null);
			}
			boolean crossedNether = benchmarkStart == ExpeditionBenchmarkStart.NETHER_ENTRY
					? owner.level().dimension() == Level.NETHER
						&& owner.level().getEntity(dog) instanceof MushroomYorkieEntity mushroom
						&& mushroom.isAlive() && mushroom.belongsTo(owner)
					: owner.getStats().getValue(Stats.ENTITY_KILLED.get(EntityType.BLAZE)) > 0;
			boolean crossedEnd = ExpeditionCampaignCheckpoint.END_PHASES.contains(phase)
					&& owner.level().dimension().equals(Level.END);
			var fight = crossedEnd ? owner.level().getDragonFight() : null;
			UUID dragonId = null;
			if (fight != null && owner.level().getEntity(fight.getDragonUUID()) instanceof EnderDragon dragon
					&& dragon.isAlive()) {
				dragonId = dragon.getUUID();
			}
			return new TravelEvidence(crossedNether, crossedEnd, dragonId);
		});
	}

	record TravelEvidence(boolean crossedNether, boolean crossedEnd, UUID dragonId) {
	}

	private ResourceKey<Level> campaignDimension() {
		if (benchmarkStart != null) return benchmarkStart.dimension;
		return campaign != null && ExpeditionCampaignCheckpoint.END_PHASES.contains(campaign.get("phase").getAsString())
				? Level.END : Level.OVERWORLD;
	}

	private void verifyOpenedWorld(TestSingleplayerContext world, UUID loadedOwner) {
		world.getServer().runOnServer(server -> {
			var player = server.getPlayerList().getPlayer(loadedOwner);
			var overworld = server.overworld();
			var expectedDim = continuation != null ? dimension("player_dimension") : campaignDimension();
			var level = server.getLevel(continuation != null && requiresCompanion() ? dimension("dog_dimension") : expectedDim);
			if (!owner.equals(loadedOwner) || player == null || !player.isAlive() || level == null
					|| player.level().dimension() != expectedDim || overworld.getSeed() != seed
					|| !server.getWorldData().getLevelName().equals("Codex Expedition Survival")) {
				throw new AssertionError("The expedition archive reopened with an unexpected world or owner");
			}
			if (continuation != null) {
				var liveInventory = ExpeditionCampaignCheckpoint.inventory(player);
				boolean inventoryMatches = inventory != null
						? liveInventory.equals(inventory)
							|| "1".equals(System.getenv("MUSHROOM_EXPEDITION_ASSISTED_CONTINUOUS"))
								&& matchesAfterWear(inventory, liveInventory)
						: continuation.has("empty_inventory") && continuation.get("empty_inventory").getAsBoolean()
						  && player.getInventory().isEmpty();
				if (!inventoryMatches) {
					throw new AssertionError("The expedition archive reopened with unexpected inventory");
				}
				if (requiresCompanion() && (!(level.getEntity(dog) instanceof MushroomYorkieEntity mushroom)
						|| !mushroom.isAlive() || !mushroom.isTame() || !mushroom.isOwnedBy(player))) {
					throw new AssertionError("The expedition archive reopened without the required original companion");
				}
				return;
			}
			if (campaign != null) {
				if (benchmarkStart != null && benchmarkStart.beforeAdoption()) {
					if (!player.getGameProfile().name().equals(campaign.get("owner").getAsString())
							|| !ExpeditionCampaignCheckpoint.inventory(player).equals(inventory)
							|| !level.getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class),
									dog -> dog.isAlive() && dog.belongsTo(player)).isEmpty()
							|| !overworld.getGameRules().get(GameRules.BLOCK_DROPS)) {
						throw new AssertionError("Expected the exact starter inventory before adopting Mushroom");
					}
					benchmarkStart.verify(player, null);
					return;
				}
				String phase = campaign.get("phase").getAsString();
				if (benchmarkStart == null && !ExpeditionCampaignCheckpoint.PHASES.contains(phase)
						|| !dog.toString().equals(campaign.get("dog").getAsString())
						|| !player.getGameProfile().name().equals(campaign.get("owner").getAsString())
						|| level.getGameTime() < campaign.get("gameTime").getAsLong()
						|| !(level.getEntity(dog) instanceof MushroomYorkieEntity mushroom)
						|| !mushroom.isAlive() || !mushroom.isTame() || !mushroom.isOwnedBy(player)
						|| "portal-site".equals(phase) && (benchmarkStart == null
								|| !benchmarkStart.portalRung() && !benchmarkStart.portalBankRung())
								&& !ExpeditionCampaignCheckpoint.readyAtPortalSite(player, mushroom, campaign)
						|| "nether".equals(phase) && !ExpeditionCampaignCheckpoint.readyForNether(player, mushroom)
						|| !ExpeditionCampaignCheckpoint.inventory(player).equals(inventory)) {
					throw new AssertionError("Expected the campaign phase, original living Mushroom, and exact saved inventory");
				}
				if (benchmarkStart != null) {
					if (!overworld.getGameRules().get(GameRules.BLOCK_DROPS)) {
						throw new AssertionError("Expected normal block drops when the assisted benchmark reopens");
					}
					benchmarkStart.verify(player, mushroom);
					if (generatedPractice && mushroom.isInWall()) {
						var buried = mushroom.blockPosition();
						ExpeditionFixtureFooting.placeBeside(mushroom, player.blockPosition());
						System.out.printf("Placed original fixture dog %s on clear footing: %s -> %s%n",
								dog, buried, mushroom.blockPosition());
					}
					ExpeditionBenchmarkSetup.topUp(player, benchmarkStart);
				}
				return;
			}
			if (provision != null) {
				var inventory = player.getInventory();
				boolean starterKit = camp == null && inventory.countItem(Items.WOODEN_PICKAXE) > 0
						&& inventory.countItem(Items.WOODEN_SWORD) > 0 && inventory.countItem(Items.CRAFTING_TABLE) > 0;
				boolean preparedCamp = camp != null && inventory.countItem(Items.STONE_PICKAXE) > 0
						&& level.getBlockState(position("bed")).is(BlockTags.BEDS)
						&& level.getBlockState(position("table")).is(Blocks.CRAFTING_TABLE);
				if (!(starterKit || preparedCamp) || inventory.countItem(ModItems.FIELD_GUIDE) != 0) {
					throw new AssertionError("Expected an archived starter kit before adopting Mushroom");
				}
				return;
			}
			if (player.getInventory().countItem(Items.STONE_PICKAXE) == 0
					|| player.getInventory().countItem(Items.FURNACE) == 0
					|| player.getInventory().countItem(ModItems.FIELD_GUIDE) == 0
					|| !level.getBlockState(position("bed")).is(BlockTags.BEDS)
					|| !level.getBlockState(position("table")).is(Blocks.CRAFTING_TABLE)
					|| lastDogMealAt != null && (lastDogMealAt < 0 || lastDogMealAt > overworld.getGameTime())
					|| !(level.getEntity(dog) instanceof MushroomYorkieEntity mushroom)
					|| !mushroom.isAlive() || !mushroom.isTame() || !mushroom.isOwnedBy(player)) {
				throw new AssertionError("The archived Survival save did not reopen with its original owner, camp, stone kit, and living Mushroom");
			}
		});
	}

	/** The live client can take damage between loading its saved inventory and the restore check. */
	private static boolean matchesAfterWear(JsonObject expected, JsonObject actual) {
		var before = expected.deepCopy();
		var after = actual.deepCopy();
		var beforeSlots = before.getAsJsonArray("slots");
		var afterSlots = after.getAsJsonArray("slots");
		if (beforeSlots.size() != afterSlots.size()) return false;
		for (int i = 0; i < beforeSlots.size(); i++) {
			var oldStack = beforeSlots.get(i).getAsJsonObject();
			var newStack = afterSlots.get(i).getAsJsonObject();
			int oldWear = stripWear(oldStack);
			int newWear = stripWear(newStack);
			if (newWear < oldWear) return false;
		}
		return before.equals(after);
	}

	private static int stripWear(JsonObject stack) {
		var properties = stack.getAsJsonObject("components");
		if (properties == null) return 0;
		var wear = properties.remove("minecraft:damage");
		if (properties.isEmpty()) stack.remove("components");
		return wear == null ? 0 : wear.getAsInt();
	}

	private ResourceKey<Level> dimension(String field) {
		return switch (continuation.get(field).getAsString()) {
			case "minecraft:overworld" -> Level.OVERWORLD;
			case "minecraft:the_nether" -> Level.NETHER;
			case "minecraft:the_end" -> Level.END;
			default -> throw new IllegalArgumentException("Unknown saved dimension in " + field);
		};
	}

	private BlockPos position(String key) {
		var coordinates = camp.getAsJsonArray(key);
		if (coordinates.size() != 3) throw new IllegalArgumentException("Invalid camp position " + key);
		return new BlockPos(coordinates.get(0).getAsInt(), coordinates.get(1).getAsInt(), coordinates.get(2).getAsInt());
	}
}
