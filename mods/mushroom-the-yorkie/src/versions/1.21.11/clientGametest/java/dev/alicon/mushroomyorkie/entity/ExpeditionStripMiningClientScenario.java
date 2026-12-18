package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Consumer;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

final class ExpeditionStripMiningClientScenario {
	private static final int CAMP_Y = -44;
	private static final int MAX_TICKS = 12_000;

	private ExpeditionStripMiningClientScenario() {}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			Consumer<UUID> identifyDog, ExpeditionCreativeKit kit) throws IOException {
		String profile = System.getenv().getOrDefault("MUSHROOM_EXPEDITION_STRIP_PROFILE", "diamond-level");
		boolean ironRung = switch (profile) {
			case "iron-rung" -> true;
			case "diamond-level" -> false;
			default -> throw new IllegalArgumentException("Unknown strip-mining profile " + profile);
		};
		var fixture = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var level = minecraft.overworld();
			// Light-dependent spawning is measured by the ordinary survival suite.
			// This assisted course isolates digging, lighting, lava, and the return.
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			return build(level, owner, ironRung, kit);
		});
		identifyDog.accept(fixture.dog());
		context.waitFor(client -> client.player.onGround() && client.player.blockPosition().equals(fixture.camp()));
		Files.writeString(status.resolveSibling("strip-mining-fixture.json"),
				"""
				{"camp":[%s],"dog":"%s","targetY":%d,"profile":"%s","workbench":[%s],"obsidian":[%s]}
				""".formatted(fixture.camp().toShortString(), fixture.dog(), fixture.targetY(), profile,
						fixture.workbench().toShortString(), fixture.obsidian().toShortString()));
		var nativeScore = status.resolveSibling("strip-mining-native.json");
		var screenshot = status.resolveSibling("strip-mining-screenshot");
		int minY = CAMP_Y;
		int screenshotCount = 0;
		String lastScreenshot = "";
		long began = System.nanoTime();
		long startTick = server.computeOnServer(minecraft -> minecraft.overworld().getGameTime());
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		for (int tick = 0; tick < MAX_TICKS; tick += 5) {
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			String result = Files.readString(status);
			minY = Math.min(minY, server.computeOnServer(minecraft ->
					minecraft.getPlayerList().getPlayer(ownerId).blockPosition().getY()));
			if (Files.isRegularFile(screenshot)) {
				String request = Files.readString(screenshot);
				if (!request.isBlank() && !request.equals(lastScreenshot)) {
					lastScreenshot = request;
					context.takeScreenshot("expedition-survival-strip-mining-branch-" + ++screenshotCount);
				}
			}
			if ("finished".equals(result) || "failed".equals(result) || tick >= MAX_TICKS - 5) {
				var elapsed = Math.max(1, (System.nanoTime() - began) / 1_000_000_000.0);
				final int depth = minY;
				var score = server.computeOnServer(minecraft -> score(minecraft.overworld(),
						minecraft.getPlayerList().getPlayer(ownerId), fixture, profile, startTick, depth, elapsed));
				Files.writeString(nativeScore, score.toString());
				if (!"finished".equals(result) || !score.get("passed").getAsBoolean()) {
					throw new AssertionError("Strip mining missed its native objective: " + score);
				}
				context.takeScreenshot("expedition-survival-strip-mining-return");
				System.out.println("Expedition native strip mining passed: " + score);
				return;
			}
			context.waitTicks(5);
		}
	}

	private static Fixture build(ServerLevel level, ServerPlayer owner, boolean ironRung, ExpeditionCreativeKit kit) {
		var spawn = owner.blockPosition();
		var camp = new BlockPos(spawn.getX(), CAMP_Y, spawn.getZ());
		int descent = ironRung ? 4 : 10;
		int targetY = CAMP_Y - descent;
		var bottom = camp.east(descent).below(descent);
		var workbench = camp.south(2);
		var chest = camp.north(2);
		var obsidian = camp.west(2);
		var min = camp.offset(-5, -15, -6);
		var max = camp.offset(descent + 12, 5, 6);
		// Disabling spawns leaves earlier cave mobs alive inside the new floor (wA5zFb).
		var course = AABB.encapsulatingFullBlocks(min, max);
		var occupants = level.getEntitiesOfClass(Mob.class, course);
		occupants.forEach(Mob::discard);
		if (!occupants.isEmpty()) System.out.println("Cleared " + occupants.size() + " pre-existing mobs from the assisted strip mine.");
		for (BlockPos pos : BlockPos.betweenClosed(min, max)) {
			level.setBlock(pos, (pos.getY() < -48 ? Blocks.DEEPSLATE : Blocks.STONE).defaultBlockState(), 2);
		}
		for (BlockPos pos : BlockPos.betweenClosed(camp.offset(-3, 0, -3), camp.offset(0, 2, 3))) {
			level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		level.setBlockAndUpdate(workbench, Blocks.CRAFTING_TABLE.defaultBlockState());
		level.setBlockAndUpdate(chest, Blocks.CHEST.defaultBlockState());
		if (!ironRung) level.setBlockAndUpdate(obsidian, Blocks.OBSIDIAN.defaultBlockState());
		for (int branch = 3; branch <= 9; branch += 3) {
			var start = bottom.east(branch);
			int side = branch % 2 == 0 ? 1 : -1;
			var bank = start.offset(0, 1, side * 2);
			if (ironRung) {
				level.setBlockAndUpdate(bank.east(), Blocks.IRON_ORE.defaultBlockState());
				level.setBlockAndUpdate(bank.west(), Blocks.IRON_ORE.defaultBlockState());
				level.setBlockAndUpdate(bank.offset(1, -1, 0), Blocks.IRON_ORE.defaultBlockState());
			} else {
				level.setBlockAndUpdate(bank.east(), Blocks.DEEPSLATE_DIAMOND_ORE.defaultBlockState());
				level.setBlockAndUpdate(bank.offset(1, 0, side), Blocks.DEEPSLATE_DIAMOND_ORE.defaultBlockState());
				level.setBlockAndUpdate(bank.west(), Blocks.DEEPSLATE_REDSTONE_ORE.defaultBlockState());
				level.setBlockAndUpdate(bank.offset(1, -1, 0), Blocks.DEEPSLATE_GOLD_ORE.defaultBlockState());
				level.setBlockAndUpdate(bank.offset(-1, -1, 0), Blocks.DEEPSLATE_LAPIS_ORE.defaultBlockState());
				level.setBlockAndUpdate(bank.above(), Blocks.DEEPSLATE_IRON_ORE.defaultBlockState());
				level.setBlockAndUpdate(bank.offset(0, 0, side), Blocks.DEEPSLATE_COAL_ORE.defaultBlockState());
			}
		}
		var lava = bottom.offset(9, 0, -4);
		level.setBlockAndUpdate(lava, Blocks.LAVA.defaultBlockState());
		level.setBlockAndUpdate(bottom.offset(6, 0, 1), Blocks.GRAVEL.defaultBlockState());
		if (!level.getEntitiesOfClass(Mob.class, course).isEmpty()) {
			throw new AssertionError("A mob remained inside the rebuilt strip mine before adoption");
		}
		owner.teleportTo(camp.getX() + 0.5, camp.getY(), camp.getZ() + 0.5);
		kit.supply(owner, "strip-miner", List.of(new ItemStack(Items.IRON_PICKAXE), new ItemStack(Items.IRON_PICKAXE),
				new ItemStack(Items.IRON_SHOVEL), new ItemStack(Items.WATER_BUCKET), new ItemStack(Items.COBBLESTONE, 16),
				new ItemStack(Items.FURNACE), new ItemStack(Items.OAK_LOG, 4), new ItemStack(Items.OAK_PLANKS, 8),
				new ItemStack(Items.STICK, 12), new ItemStack(Items.COOKED_BEEF, 8)));
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
		dog.claimFor(owner);
		dog.setPos(Vec3.atBottomCenterOf(camp.north()));
		level.addFreshEntity(dog);
		return new Fixture(camp, workbench, chest, obsidian, lava, targetY, dog.getUUID(),
				owner.getStats().getValue(Stats.CUSTOM.get(Stats.DEATHS)), "deep-miner".equals(kit.id()), ExpeditionOreYield.snapshot(owner));
	}

	private static JsonObject score(ServerLevel level, ServerPlayer owner, Fixture fixture, String profile,
			long startTick, int minY, double elapsed) {
		var inventory = owner.getInventory();
		int torches = 0;
		for (BlockPos pos : BlockPos.betweenClosed(fixture.camp().offset(-5, -14, -6),
				fixture.camp().offset(22, 3, 6))) {
			var block = level.getBlockState(pos);
			if (block.is(Blocks.TORCH) || block.is(Blocks.WALL_TORCH)) torches++;
		}
		var counts = ExpeditionOreYield.collected(owner, fixture.initialPickups());
		var rates = new JsonObject();
		boolean craftedPick = !fixture.startedWithDiamondPick() && inventory.countItem(Items.DIAMOND_PICKAXE) > 0;
		boolean diamondPick = inventory.contains(stack -> stack.is(Items.DIAMOND_PICKAXE) && stack.getDamageValue() > 0);
		for (var ore : counts.entrySet()) {
			rates.addProperty(ore.getKey(), Math.round(ore.getValue().getAsInt() * 3_600.0 / elapsed * 10) / 10.0);
		}
		int deaths = owner.getStats().getValue(Stats.CUSTOM.get(Stats.DEATHS)) - fixture.startDeaths();
		boolean returned = owner.isAlive() && !owner.isInWater()
				&& Vec3.atBottomCenterOf(fixture.camp()).distanceTo(owner.position()) <= 2;
		boolean dogSafe = level.getEntity(fixture.dog()) instanceof MushroomYorkieEntity dog
				&& dog.isAlive() && dog.isOwnedBy(owner) && dog.isOrderedToSit()
				&& Vec3.atBottomCenterOf(fixture.camp()).distanceTo(dog.position()) <= 4;
		boolean lavaIntact = level.getBlockState(fixture.lava()).is(Blocks.LAVA);
		boolean chestReady = level.getBlockState(fixture.chest()).is(Blocks.CHEST);
		int obsidian = inventory.countItem(Items.OBSIDIAN);
		boolean earned = "iron-rung".equals(profile) ? counts.get("iron").getAsInt() >= 3
				: diamondPick && obsidian > 0 && counts.get("diamond").getAsInt() >= (fixture.startedWithDiamondPick() ? 2 : 3)
						&& counts.get("redstone").getAsInt() > 0;
		var report = new JsonObject();
		report.addProperty("profile", profile);
		report.addProperty("origin", "assisted");
		report.addProperty("seconds", Math.round(elapsed * 10) / 10.0);
		report.addProperty("game_ticks", level.getGameTime() - startTick);
		report.addProperty("minimum_y", minY);
		report.addProperty("torches_placed", torches);
		report.addProperty("deaths", deaths);
		report.addProperty("returned_to_camp", returned);
		report.addProperty("original_mushroom_safe", dogSafe);
		report.addProperty("chest_at_camp", chestReady);
		report.addProperty("lava_left_intact", lavaIntact);
		report.addProperty("diamond_pick_used", diamondPick);
		report.addProperty("diamond_pick_crafted", craftedPick);
		report.addProperty("obsidian", obsidian);
		report.add("ore_yield", counts);
		report.add("ores_per_hour", rates);
		report.addProperty("passed", earned && deaths == 0 && minY == fixture.targetY()
				&& torches >= 2 && returned && dogSafe && chestReady && lavaIntact);
		return report;
	}

	private record Fixture(BlockPos camp, BlockPos workbench, BlockPos chest, BlockPos obsidian,
			BlockPos lava, int targetY, UUID dog, int startDeaths, boolean startedWithDiamondPick,
			Map<String, Integer> initialPickups) {}
}
