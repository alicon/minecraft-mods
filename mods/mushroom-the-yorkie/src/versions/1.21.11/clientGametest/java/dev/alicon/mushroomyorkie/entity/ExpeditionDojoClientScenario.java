package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Random;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.Vec3;
import java.util.List;
import java.util.Objects;
import net.minecraft.client.gui.screens.DeathScreen;
import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.monster.Monster;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.phys.AABB;
import net.minecraft.server.MinecraftServer;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.levelgen.Heightmap;

/**
 * Skill dojo (#301): many short, randomized drill tries inside one client launch.
 *
 * <p>For each try the server picks a fresh spot on natural terrain, places a gold marker and moves the
 * player to the start, then writes {@code dojo-arena-N.json}. The controller runs the try and answers
 * with {@code dojo-done-N}. Natural terrain keeps biome variety high without building arenas.
 */
final class ExpeditionDojoClientScenario {
	private static final int TRY_TIMEOUT_TICKS = 2_400;
	private static final int SITE_ATTEMPTS = 40;
	private static final Pattern BATCH = Pattern.compile("dojo-([a-z][a-z-]{1,23})-level-([0-9]+)-tries-([0-9]+)(?:-tune-[0-9]+(?:-[a-z][a-z-]+)?)?");

	private ExpeditionDojoClientScenario() {
	}

	// Only the disposable practice launcher sets this. Each arm gets a fresh client process.
	private static String stress() {
		if ("1".equals(env("MUSHROOM_EXPEDITION_PRIVATE_RUN", "0"))
				|| !"fixed".equals(env("MUSHROOM_DOJO_MODE", "fixed"))) return "";
		return env("MUSHROOM_DOJO_PRACTICE_STRESS", "");
	}

	private static void configurePractice(ClientGameTestContext context) {
		String axis = stress();
		if (axis.isEmpty()) return;
		context.runOnClient(client -> {
			if ("low-fps".equals(axis)) client.options.framerateLimit().set(20);
			if ("distance".equals(axis)) {
				client.options.renderDistance().set(4);
				client.options.simulationDistance().set(5);
			}
			System.out.printf("Dojo practice axis=%s fps=%d render=%d simulation=%d%n", axis,
					client.options.framerateLimit().get(), client.options.renderDistance().get(),
					client.options.simulationDistance().get());
		});
	}

	private static void stall(String axis, int ms) {
		long started = System.nanoTime();
		try {
			Thread.sleep(ms);
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
			throw new IllegalStateException("Practice interrupted", interrupted);
		}
		System.out.printf("Dojo practice %s elapsed_ms=%d%n", axis, (System.nanoTime() - started) / 1_000_000);
	}

	private static void tickSpike(TestServerContext server) {
		if ("tick-spike".equals(stress())) server.runOnServer(minecraft -> stall("tick-spike", 160));
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		configurePractice(context);
		var identity = BATCH.matcher(env("MUSHROOM_EXPEDITION_SEGMENT", ""));
		boolean scopedBatch = identity.matches();
		String drill = env("MUSHROOM_DOJO_DRILL", scopedBatch ? identity.group(1) : "walk");
		if (!drill.matches("[a-z][a-z-]{1,23}")) throw new AssertionError("Unknown dojo drill " + drill);
		int tries = Integer.parseInt(env("MUSHROOM_DOJO_TRIES", scopedBatch ? identity.group(3) : "30"));
		int distance = Integer.parseInt(env("MUSHROOM_DOJO_DISTANCE", "20"));
		long seed = Long.parseLong(env("MUSHROOM_DOJO_SEED", env("MUSHROOM_EXPEDITION_SEED", "301")));
		int radius = Integer.parseInt(env("MUSHROOM_DOJO_RADIUS", "1500"));
		boolean variedStart = "1".equals(env("MUSHROOM_DOJO_VARIETY", "0"))
				&& !"1".equals(env("MUSHROOM_EXPEDITION_PRIVATE_RUN", "0"));
		Path dir = status.getParent();
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.getGameRules().set(GameRules.ADVANCE_TIME, false, minecraft);
			if (variedStart) level.getGameRules().set(GameRules.ADVANCE_WEATHER, false, minecraft);
			level.setDayTime(List.of("survive", "zombie", "skeleton", "creeper", "night-group", "shield", "retreat", "light", "shelter").contains(drill) ? 14_000 : 1_000);
		});
		BlockPos center = server.computeOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId).blockPosition());
		Files.writeString(status, "ready");
		for (int n = 1; n <= tries; n++) {
			// The controller may name the terrain key so two strategies can run on the same arena.
			int key = n;
			Path request = dir.resolve("dojo-request-" + n);
			for (int waited = 0; !Files.exists(request) && waited < 100; waited += 5) {
				if ("finished".equals(Files.readString(status).trim())) {
					System.out.printf("Dojo %s finished after %d tries%n", drill, n - 1);
					return;
				}
				context.waitTicks(5);
			}
			int level = scopedBatch ? Integer.parseInt(identity.group(2)) : 1;
			if (Files.exists(request)) {
				// "key" or "key level": the arena seed and the drill difficulty.
				String[] parts = Files.readString(request).trim().split("\\s+");
				key = Integer.parseInt(parts[0]);
				if (parts.length > 1) level = Math.max(1, Integer.parseInt(parts[1]));
			}
			respawnIfDead(context);
			var random = new Random(seed * 1_000_003L + key);
			int attempt = n;
			int arenaKey = key;
			int drillLevel = level;
			var conditions = variedStart && !List.of("one-block", "first-night", "clutch").contains(drill)
					? ExpeditionDojoStart.draw(seed, arenaKey, drillLevel) : null;
			if (!List.of("walk", "log", "survive").contains(drill)) {
				runScored(context, server, ownerId, status, center, random, attempt, arenaKey, drillLevel, drill, conditions);
				continue;
			}
			String snapshotKey = arenaKey + "|" + drillLevel;
			String arena = server.computeOnServer(minecraft -> {
				// A repeated arena key is the second arm of a pair: put the terrain back exactly first.
				var saved = SNAPSHOTS.get(snapshotKey);
				if (saved != null) saved.restore(minecraft.overworld());
				if (conditions != null) conditions.world(minecraft);
				String placed = switch (drill) {
					case "log" -> placeLogArena(minecraft, ownerId, random, attempt, arenaKey, drillLevel, radius, center);
					case "survive" -> placeSurviveArena(minecraft, ownerId, random, attempt, arenaKey, drillLevel, radius, center,
							conditions == null ? 0 : conditions.mobAdjustment());
					default -> placeWalkArena(minecraft, ownerId, random, attempt, arenaKey, drillLevel, distance, radius, center);
				};
				if (placed == null) return null;
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				resetPlayer(owner);
				var start = startOf(placed);
				int reach = "walk".equals(drill) ? distance + 14 * (drillLevel - 1) + 8 : 24;
				var snapshot = saved != null && saved.start().equals(start) ? saved
						: Snapshot.capture(minecraft.overworld(), start, reach);
				SNAPSHOTS.put(snapshotKey, snapshot);
				String pairedArena = placed.substring(0, placed.length() - 1)
						+ ",\"fingerprint\":\"%016x\",\"restored\":%s,\"save\":\"%s\"}".formatted(snapshot.hash(), saved != null,
								// The Baritone bridge only takes path requests that name this save.
								minecraft.getWorldPath(net.minecraft.world.level.storage.LevelResource.ROOT).toAbsolutePath().normalize()
										.getFileName().toString().replace("\\", "\\\\").replace("\"", "\\\""));
				if (conditions == null) return pairedArena;
				// Walk is an empty kit in practice. Clear any apples left by its previous arm.
				if (drill.equals("walk")) owner.getInventory().clearContent();
				var recipe = JsonParser.parseString(pairedArena).getAsJsonObject();
				var applied = conditions.player(owner, drill);
				applied.addProperty("mob_density", recipe.has("mobs") ? recipe.getAsJsonArray("mobs").size() : 0);
				recipe.add("start_conditions", applied);
				return recipe.toString();
			});
			if (arena == null) {
				System.out.printf("Dojo try %d skipped: no dry site found%n", n);
				Files.writeString(dir.resolve("dojo-done-" + n), "skipped");
				continue;
			}
			context.waitTicks(10);
			Path pending = dir.resolve("dojo-arena-" + n + ".json.tmp");
			Files.writeString(pending, arena);
			Files.move(pending, dir.resolve("dojo-arena-" + n + ".json"), StandardCopyOption.ATOMIC_MOVE);
			Path done = dir.resolve("dojo-done-" + n);
			int waited = 0;
			while (!Files.exists(done)) {
				String state = Files.readString(status).trim();
				if ("failed".equals(state)) throw new AssertionError("The dojo controller failed on try " + n);
				if (waited == 0) tickSpike(server);
				if (waited >= TRY_TIMEOUT_TICKS) throw new AssertionError("The dojo controller did not finish try " + n);
				// Live frames for Multiverse and the watcher (#311).
				ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
				context.waitTicks(5);
				waited += 5;
			}
			if (n % 10 == 1) context.takeScreenshot("dojo-" + drill + "-" + n);
		}
		for (int waited = 0; !"finished".equals(Files.readString(status).trim()); waited += 5) {
			if (waited >= 400) throw new AssertionError("The dojo controller did not close the session");
			context.waitTicks(5);
		}
		System.out.printf("Dojo %s finished %d tries%n", drill, tries);
	}

	private static void runScored(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			BlockPos center, Random random, int attempt, int key, int difficulty, String drill,
			ExpeditionDojoStart conditions) throws IOException {
		int level = Math.min(10, difficulty);
		boolean companion = "1".equals(env("MUSHROOM_DOJO_PARKOUR_DOG", "0"));
		boolean gap = "gap".equals(drill);
		boolean parkour = gap || "parkour".equals(drill);
		JsonObject[] startConditions = {null};
		java.util.function.Consumer<net.minecraft.server.level.ServerPlayer> setStart = owner -> {
			if (conditions != null) startConditions[0] = conditions.player(owner, drill);
		};
		if (conditions != null) server.runOnServer(conditions::world);
		var course = parkour ? server.computeOnServer(minecraft -> {
			var placed = new ExpeditionParkourCourse(minecraft, ownerId, center, random, level, companion, gap);
			setStart.accept(minecraft.getPlayerList().getPlayer(ownerId));
			MushroomInvariantMonitor.beginDojoLayout(minecraft, placed.companion());
			return placed;
		}) : null;
		var lesson = parkour ? null : server.computeOnServer(minecraft -> {
			var placed = new ExpeditionDojoLesson(minecraft.overworld(), minecraft.getPlayerList().getPlayer(ownerId),
						center, random, drill, Math.min(5, level), setStart,
						conditions == null ? 0 : conditions.mobAdjustment(), conditions == null ? "open" : conditions.nearby());
			MushroomInvariantMonitor.beginDojoLayout(minecraft, placed.companion());
			return placed;
		});
		java.util.function.Function<MinecraftServer, com.google.gson.JsonObject> observe = minecraft ->
				parkour ? course.observe(minecraft.overworld(), minecraft.getPlayerList().getPlayer(ownerId)) : lesson.observe();
		try {
			// DIqCbk: the server reset to slot zero while the second arm still held the first arm's slot.
			if (!parkour) context.runOnClient(client -> client.player.getInventory().setSelectedSlot(0));
			context.waitTicks(10);
			server.runOnServer(minecraft -> {
				if (parkour) course.start(minecraft.overworld().getGameTime());
				else lesson.start();
			});
			Path dir = status.getParent();
			Path live = dir.resolve("dojo-" + (parkour ? "parkour" : "lesson") + "-" + attempt + ".json");
			atomicWrite(live, server.computeOnServer(observe::apply).toString());
			var layout = parkour ? course.layout(attempt, key, level)
					: server.computeOnServer(minecraft -> lesson.layout(attempt, key));
			layout.addProperty("drill", drill);
			if (startConditions[0] != null) {
				startConditions[0].addProperty("mob_density", parkour ? 0 : lesson.monsterCount());
				if (!parkour) startConditions[0].addProperty("nearby", conditions.nearby());
				layout.add("start_conditions", startConditions[0]);
			}
			if (!layout.has("biome")) {
				String biome = server.computeOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					return minecraft.overworld().getBiome(owner.blockPosition()).unwrapKey()
							.map(biomeKey -> biomeKey.identifier().toString()).orElse("unknown");
				});
				layout.addProperty("biome", biome);
			}
			atomicWrite(dir.resolve("dojo-arena-" + attempt + ".json"), layout.toString());
			Path done = dir.resolve("dojo-done-" + attempt);
			for (int tick = 0; !Files.exists(done); tick++) {
				if ("failed".equals(Files.readString(status).trim()) || tick > TRY_TIMEOUT_TICKS) {
					throw new AssertionError("The scored dojo controller did not finish try " + attempt);
				}
				if (tick == 0) tickSpike(server);
				if (tick % 5 == 0) ExpeditionCampaignCheckpoint.captureProgress(context, dir);
				context.waitTicks(1);
				var state = server.computeOnServer(observe::apply);
				if (tick % 3 == 0 || state.get("completed").getAsBoolean()) atomicWrite(live, state.toString());
			}
			if (attempt % 10 == 1) context.takeScreenshot("dojo-" + drill + "-" + attempt);
		} finally {
			server.runOnServer(minecraft -> clearScoredLayout(minecraft, course, lesson));
		}
	}

	static void clearScoredLayout(MinecraftServer server, ExpeditionParkourCourse course, ExpeditionDojoLesson lesson) {
		MushroomInvariantMonitor.finishDojoLayout(server, course != null ? course.companion() : lesson.companion());
		if (course != null) course.clear(server.overworld());
		else lesson.clear();
	}

	private static void atomicWrite(Path path, String contents) throws IOException {
		Path pending = path.resolveSibling(path.getFileName() + ".tmp");
		Files.writeString(pending, contents);
		Files.move(pending, path, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
	}

	/** Level 1 is a 20-block walk with up to 12 blocks of climb; each level adds distance and relief. */
	private static String placeWalkArena(MinecraftServer minecraft, UUID ownerId, Random random, int attempt, int arenaKey,
			int difficulty, int baseDistance, int radius, BlockPos spawn) {
		int distance = baseDistance + 14 * (difficulty - 1);
		int maxRise = 12 + 8 * (difficulty - 1);
		var level = minecraft.overworld();
		var owner = minecraft.getPlayerList().getPlayer(ownerId);
		for (int site = 0; site < SITE_ATTEMPTS; site++) {
			int x = spawn.getX() + random.nextInt(-radius, radius + 1);
			int z = spawn.getZ() + random.nextInt(-radius, radius + 1);
			double angle = random.nextDouble() * Math.PI * 2;
			int tx = x + (int) Math.round(Math.cos(angle) * distance);
			int tz = z + (int) Math.round(Math.sin(angle) * distance);
			BlockPos start = dryFeet(level, x, z);
			BlockPos target = dryFeet(level, tx, tz);
			if (start == null || target == null || Math.abs(start.getY() - target.getY()) > maxRise) continue;
			// Higher levels insist on some relief so the walk is not a flat stroll.
			if (difficulty > 1 && Math.abs(start.getY() - target.getY()) < Math.min(maxRise / 3, 8)) continue;
			if (!watchBiome(level, start, arenaKey, site)) continue;
			level.setBlockAndUpdate(target.below(), Blocks.GOLD_BLOCK.defaultBlockState());
			owner.teleportTo(start.getX() + 0.5, start.getY(), start.getZ() + 0.5);
			owner.setHealth(owner.getMaxHealth());
			owner.getFoodData().setFoodLevel(20);
			String biome = level.getBiome(start).unwrapKey().map(key -> key.identifier().toString()).orElse("unknown");
			return ("{\"try\":%d,\"arena\":%d,\"drill\":\"walk\",\"start\":[%d,%d,%d],\"target\":[%d,%d,%d],"
					+ "\"distance\":%d,\"rise\":%d,\"level\":%d,\"biome\":\"%s\"}").formatted(attempt, arenaKey,
					start.getX(), start.getY(), start.getZ(), target.getX(), target.getY(), target.getZ(),
					distance, target.getY() - start.getY(), difficulty, biome);
		}
		return null;
	}

	/** Assisted practice rotates scenery by arena key, with a small search budget and a dry-site fallback. */
	private static boolean watchBiome(net.minecraft.server.level.ServerLevel level, BlockPos pos, int arenaKey, int site) {
		if (site >= 3 || !"1".equals(System.getenv("MUSHROOM_DOJO_VARIETY"))) return true;
		String biome = level.getBiome(pos).unwrapKey().map(key -> key.identifier().getPath()).orElse("");
		return switch (Math.floorMod(arenaKey, 4)) {
			case 0 -> biome.contains("snow") || biome.contains("taiga") || biome.contains("frozen");
			case 1 -> biome.contains("mountain") || biome.contains("peaks") || biome.contains("windswept")
					|| biome.contains("grove");
			case 2 -> biome.contains("savanna") || biome.contains("desert") || biome.contains("badlands")
					|| biome.contains("beach") || biome.contains("swamp");
			default -> biome.contains("forest") || biome.contains("plains") || biome.contains("meadow");
		};
	}

	/** Level 1 starts anywhere; higher levels start farther from the nearest tree. */
	private static String placeLogArena(MinecraftServer minecraft, UUID ownerId, Random random, int attempt, int arenaKey,
			int difficulty, int radius, BlockPos spawn) {
		double minNearest = difficulty <= 1 ? 0 : 8 * (difficulty - 1);
		var level = minecraft.overworld();
		var owner = minecraft.getPlayerList().getPlayer(ownerId);
		for (int site = 0; site < SITE_ATTEMPTS; site++) {
			BlockPos start = dryFeet(level, spawn.getX() + random.nextInt(-radius, radius + 1),
					spawn.getZ() + random.nextInt(-radius, radius + 1));
			if (start == null) continue;
			double nearest = nearestLog(minecraft.overworld(), start);
			if (minNearest > 0 && nearest >= 0 && nearest < minNearest) continue;
			owner.getInventory().clearContent();
			owner.teleportTo(start.getX() + 0.5, start.getY(), start.getZ() + 0.5);
			owner.setHealth(owner.getMaxHealth());
			owner.getFoodData().setFoodLevel(20);
			String biome = level.getBiome(start).unwrapKey().map(key -> key.identifier().toString()).orElse("unknown");
			return ("{\"try\":%d,\"arena\":%d,\"drill\":\"log\",\"start\":[%d,%d,%d],\"nearestLog\":%s,\"level\":%d,\"biome\":\"%s\"}")
					.formatted(attempt, arenaKey, start.getX(), start.getY(), start.getZ(), Math.round(nearest * 10) / 10.0, difficulty, biome);
		}
		return null;
	}

	private static final Pattern START = Pattern.compile("\"start\":\\[(-?\\d+),(-?\\d+),(-?\\d+)\\]");

	/** Recent arenas, so both arms of a pair play the same terrain. Small: arms of a pair run back to back. */
	private static final Map<String, Snapshot> SNAPSHOTS = new LinkedHashMap<>(8, 0.75F, true) {
		@Override
		protected boolean removeEldestEntry(Map.Entry<String, Snapshot> eldest) {
			return size() > 6;
		}
	};

	private static BlockPos startOf(String arena) {
		var match = START.matcher(arena);
		if (!match.find()) throw new AssertionError("Dojo arena without a start: " + arena);
		return new BlockPos(Integer.parseInt(match.group(1)), Integer.parseInt(match.group(2)), Integer.parseInt(match.group(3)));
	}

	/** Clears what a previous try can leave on the player besides inventory, health and food. */
	private static void resetPlayer(net.minecraft.server.level.ServerPlayer owner) {
		owner.clearFire();
		owner.removeAllEffects();
		owner.setDeltaMovement(Vec3.ZERO);
		owner.setAirSupply(owner.getMaxAirSupply());
		owner.setYRot(0);
		owner.setXRot(0);
		owner.resetFallDistance();
	}

	/** Block states around an arena start after setup, restorable for the second arm of a pair. */
	private record Snapshot(BlockPos start, BlockPos min, BlockPos max, BlockState[] states, long hash) {
		static Snapshot capture(net.minecraft.server.level.ServerLevel level, BlockPos start, int reach) {
			var min = start.offset(-reach, -10, -reach);
			var max = start.offset(reach, 20, reach);
			List<BlockState> states = new ArrayList<>();
			long hash = 1125899906842597L ^ start.asLong();
			for (var pos : BlockPos.betweenClosed(min, max)) {
				var state = level.getBlockState(pos);
				states.add(state);
				hash = 31 * hash + Block.getId(state);
			}
			return new Snapshot(start, min, max, states.toArray(BlockState[]::new), hash);
		}

		void restore(net.minecraft.server.level.ServerLevel level) {
			int i = 0;
			for (var pos : BlockPos.betweenClosed(min, max)) {
				var state = states[i++];
				if (level.getBlockState(pos) != state) level.setBlock(pos, state, Block.UPDATE_CLIENTS);
			}
			var box = new AABB(Vec3.atLowerCornerOf(min), Vec3.atLowerCornerOf(max).add(1, 1, 1)).inflate(8);
			for (var item : level.getEntitiesOfClass(ItemEntity.class, box)) item.discard();
			for (var monster : level.getEntitiesOfClass(Monster.class, box)) monster.discard();
		}
	}

	private static void respawnIfDead(ClientGameTestContext context) {
		if (!context.computeOnClient(client -> client.screen instanceof DeathScreen)) return;
		context.waitTicks(21);
		context.clickScreenButton("deathScreen.respawn");
		context.waitFor(client -> client.player != null && client.player.isAlive() && !(client.screen instanceof DeathScreen));
	}

	private static final List<EntityType<? extends Monster>> NIGHT_MOBS =
			List.of(EntityType.ZOMBIE, EntityType.SKELETON, EntityType.SPIDER, EntityType.CREEPER);

	/**
	 * Short night encounter on natural terrain with a nearby hostile, low health and low food.
	 */
	private static String placeSurviveArena(MinecraftServer minecraft, UUID ownerId, Random random, int attempt, int arenaKey,
			int difficulty, int radius, BlockPos spawn, int mobAdjustment) {
		var level = minecraft.overworld();
		var owner = minecraft.getPlayerList().getPlayer(ownerId);
		for (int site = 0; site < SITE_ATTEMPTS; site++) {
			BlockPos start = dryFeet(level, spawn.getX() + random.nextInt(-radius, radius + 1),
					spawn.getZ() + random.nextInt(-radius, radius + 1));
			if (start == null || !watchBiome(level, start, arenaKey, site)) continue;
			for (var old : level.getEntitiesOfClass(Monster.class, new AABB(start).inflate(64))) old.discard();
			int count = Math.clamp(Math.min(5, difficulty + random.nextInt(2)) + mobAdjustment, 1, 6);
			List<String> placed = new ArrayList<>();
			List<Mob> mobs = new ArrayList<>();
			for (int i = 0; i < count; i++) {
				double angle = random.nextDouble() * Math.PI * 2;
				int d = i == 0 ? 2 + random.nextInt(2) : 7 + random.nextInt(5);
				BlockPos at = dryFeet(level, start.getX() + (int) Math.round(Math.cos(angle) * d),
						start.getZ() + (int) Math.round(Math.sin(angle) * d));
				if (at == null || (i == 0 && Math.abs(at.getY() - start.getY()) > 1)) continue;
				var type = i == 0 ? EntityType.ZOMBIE : NIGHT_MOBS.get(random.nextInt(NIGHT_MOBS.size()));
				Mob mob = Objects.requireNonNull(type.create(level, EntitySpawnReason.TRIGGERED));
				if (type == EntityType.SKELETON) mob.setItemSlot(EquipmentSlot.MAINHAND, new ItemStack(Items.BOW));
				mob.setPos(at.getX() + 0.5, at.getY(), at.getZ() + 0.5);
				mob.setPersistenceRequired();
				mobs.add(mob);
				placed.add(EntityType.getKey(type).toString());
			}
			if (mobs.isEmpty() || mobs.getFirst().getType() != EntityType.ZOMBIE) continue;
			owner.getInventory().clearContent();
			owner.getInventory().setSelectedSlot(0);
			owner.getInventory().add(new ItemStack(Items.STONE_SWORD));
			owner.getInventory().add(new ItemStack(Items.COOKED_BEEF, 4));
			owner.teleportTo(start.getX() + 0.5, start.getY(), start.getZ() + 0.5);
			owner.setHealth(Math.max(6, 14 - 2 * (difficulty - 1)));
			owner.getFoodData().setFoodLevel(9 + random.nextInt(4));
			owner.getFoodData().setSaturation(0);
			for (var mob : mobs) {
				level.addFreshEntity(mob);
				mob.setTarget(owner);
			}
			String biome = level.getBiome(start).unwrapKey().map(key -> key.identifier().toString()).orElse("unknown");
			return ("{\"try\":%d,\"arena\":%d,\"drill\":\"survive\",\"start\":[%d,%d,%d],\"mobs\":[%s],\"duration_ticks\":%d,\"level\":%d,\"biome\":\"%s\"}")
					.formatted(attempt, arenaKey, start.getX(), start.getY(), start.getZ(),
							String.join(",", placed.stream().map(id -> "\"" + id + "\"").toList()), 180 + 20 * difficulty, difficulty, biome);
		}
		return null;
	}

	/** Nearest log within 24 blocks (analysis and level gating only; the controller must find it itself), or -1. */
	private static double nearestLog(net.minecraft.server.level.ServerLevel level, BlockPos start) {
		double nearest = -1;
		for (var pos : BlockPos.betweenClosed(start.offset(-24, -8, -24), start.offset(24, 16, 24))) {
			if (!level.getBlockState(pos).is(BlockTags.LOGS)) continue;
			double d = Math.sqrt(pos.distSqr(start));
			if (nearest < 0 || d < nearest) nearest = d;
		}
		return nearest;
	}

	/** The air block above dry, solid, non-leaf ground, or null for water, lava and canopy. */
	private static BlockPos dryFeet(net.minecraft.server.level.ServerLevel level, int x, int z) {
		if ("chunk-load".equals(stress()) && !level.hasChunk(x >> 4, z >> 4)) stall("chunk-load", 100);
		level.getChunk(x >> 4, z >> 4);
		var feet = level.getHeightmapPos(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, new BlockPos(x, 0, z));
		var ground = level.getBlockState(feet.below());
		if (!ground.getFluidState().isEmpty() || ground.is(BlockTags.LEAVES) || !ground.isSolid()) return null;
		if (!level.getBlockState(feet).isAir() || !level.getBlockState(feet.above()).isAir()) return null;
		return feet;
	}

	private static String env(String name, String fallback) {
		String value = System.getenv(name);
		return value == null || value.isBlank() ? fallback : value;
	}
}
