package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Consumer;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.WallTorchBlock;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.phys.Vec3;

final class ExpeditionCaveClientScenario {
	static final int MAX_TICKS = 24_000;
	private static final int COURSE_BOTTOM = -54;
	private static final int OPEN_RAVINE_STEPS = 15;

	private ExpeditionCaveClientScenario() {}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			Consumer<UUID> identifyDog, ExpeditionCreativeKit kit) throws IOException {
		String profile = System.getenv().getOrDefault("MUSHROOM_EXPEDITION_CAVE_PROFILE", "cave-entrance");
		boolean ravine = switch (profile) {
			case "cave-entrance" -> false;
			case "ravine" -> true;
			default -> throw new IllegalArgumentException("Unknown cave expedition profile " + profile);
		};
		var fixture = server.computeOnServer(minecraft -> build(minecraft.overworld(),
				minecraft.getPlayerList().getPlayer(ownerId), ravine, kit));
		boolean returnCheck = "1".equals(System.getenv("MUSHROOM_CAVE_RETURN_CHECK"));
		var stair = fixture.camp().offset(19, -28, 6);
		if (returnCheck && (ravine || !fixture.route().contains(stair))) {
			throw new IllegalArgumentException("The marked stair check requires the cave entrance route");
		}
		identifyDog.accept(fixture.dog());
		context.waitFor(client -> client.player.onGround() && client.player.blockPosition().equals(fixture.camp()));
		Files.writeString(status.resolveSibling("cave-expedition-fixture.json"),
				"""
				{"camp":[%s],"dog":"%s","targetY":%d}
				""".formatted(fixture.camp().toShortString(), fixture.dog(), returnCheck ? stair.getY() - 6 : fixture.targetY()));
		Path scoreFile = status.resolveSibling("cave-expedition-native.json");
		Path controller = status.resolveSibling("cave-expedition-return.json");
		Path screenshot = status.resolveSibling("cave-expedition-screenshot");
		String lastScreenshot = "";
		int screenshotCount = 0;
		int deepest = fixture.camp().getY();
		long began = System.nanoTime();
		long startTick = server.computeOnServer(minecraft -> minecraft.overworld().getGameTime());
		System.out.printf("Expedition cave fixture ready: profile=%s kit=%s origin=assisted%n", profile, fixture.kit());
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		boolean released = false;
		boolean retreated = false;
		for (int tick = 0; tick < MAX_TICKS; tick += 10) {
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			var result = Files.readString(status);
			deepest = Math.min(deepest, server.computeOnServer(minecraft ->
					minecraft.getPlayerList().getPlayer(ownerId).blockPosition().getY()));
			if (returnCheck && Files.isRegularFile(controller)) {
				var pos = server.computeOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId).blockPosition());
				if (!released && pos.getY() >= stair.getY() - 2 && pos.getY() < stair.getY()) {
					server.runOnServer(minecraft -> {
						var level = minecraft.overworld();
						var creeper = Objects.requireNonNull(EntityType.CREEPER.create(level, EntitySpawnReason.TRIGGERED));
						creeper.setPos(Vec3.atBottomCenterOf(stair));
						creeper.setTarget(minecraft.getPlayerList().getPlayer(ownerId));
						if (!level.addFreshEntity(creeper)) throw new AssertionError("Could not place the return threat");
					});
					released = true;
					System.out.println("Cave return creeper at " + stair.toShortString() + " from " + pos.toShortString());
				} else if (released && !retreated && pos.getY() <= stair.getY() - 3) {
					retreated = true;
					System.out.println("Cave return retreated to " + pos.toShortString());
				}
			}
			if (Files.isRegularFile(screenshot)) {
				String request = Files.readString(screenshot);
				if (!request.isBlank() && !request.equals(lastScreenshot)) {
					lastScreenshot = request;
					context.takeScreenshot("expedition-survival-cave-depth-" + ++screenshotCount);
				}
			}
			if ("finished".equals(result) || "failed".equals(result) || tick >= MAX_TICKS - 10) {
				var turnback = Files.isRegularFile(controller) ? JsonParser.parseString(Files.readString(controller))
						.getAsJsonObject().get("turnback").getAsString() : "unreported";
				final int minY = deepest;
				var seconds = Math.max(1, (System.nanoTime() - began) / 1_000_000_000.0);
				var score = server.computeOnServer(minecraft -> score(minecraft.overworld(),
						minecraft.getPlayerList().getPlayer(ownerId), fixture, profile, minY, startTick, seconds, turnback));
				if (returnCheck) {
					score.addProperty("profile", "marked-stair-return");
					score.addProperty("threat_released", released);
					score.addProperty("retreated", retreated);
					score.addProperty("passed", released && retreated && score.get("deaths").getAsInt() == 0
							&& score.get("returned_to_surface").getAsBoolean() && score.get("original_mushroom_safe").getAsBoolean());
				}
				Files.writeString(scoreFile, score.toString());
				if (!"finished".equals(result) || !score.get("passed").getAsBoolean()) {
					throw new AssertionError("Cave expedition missed its native objective: " + score);
				}
				context.takeScreenshot("expedition-survival-cave-return");
				System.out.println((returnCheck ? "Expedition marked stair recovery passed: "
						: "Expedition native cave round trip passed: ") + score);
				return;
			}
			context.waitTicks(10);
		}
	}

	private static Fixture build(ServerLevel level, ServerPlayer owner, boolean ravine, ExpeditionCreativeKit kit) {
		var spawn = owner.blockPosition();
		int surface = Math.max(owner.blockPosition().getY(),
				level.getHeight(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, spawn.getX(), spawn.getZ()));
		var camp = new BlockPos(spawn.getX(), surface, spawn.getZ());
		var route = route(camp);
		var shell = new LinkedHashSet<BlockPos>();
		for (int i = 4; i < route.size(); i++) {
			var point = route.get(i);
			// LNbFKo: line the open cut up to ground level so a pond cannot drain down the stair.
			int wallHeight = ravine && i < OPEN_RAVINE_STEPS ? Math.max(3, surface - 1 - point.getY()) : 3;
			for (var pos : BlockPos.betweenClosed(point.offset(-2, -2, -2), point.offset(2, wallHeight, 2))) {
				shell.add(pos.immutable());
			}
		}
		for (var pos : shell) {
			level.setBlock(pos, (pos.getY() < 0 ? Blocks.DEEPSLATE : Blocks.STONE).defaultBlockState(), 2);
		}
		for (var pos : BlockPos.betweenClosed(camp.offset(-2, -1, -2), camp.offset(4, -1, 2))) {
			level.setBlockAndUpdate(pos, Blocks.GRASS_BLOCK.defaultBlockState());
		}
		for (var pos : BlockPos.betweenClosed(camp.offset(-2, 0, -2), camp.offset(3, 4, 2))) {
			level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		for (int i = 0; i < route.size(); i++) {
			var point = route.get(i);
			var floor = point.below();
			if (i >= 4) level.setBlockAndUpdate(floor, (point.getY() < 0 ? Blocks.DEEPSLATE : Blocks.STONE).defaultBlockState());
			int headroom = ravine && i < OPEN_RAVINE_STEPS ? Math.max(3, surface + 2 - point.getY()) : 3;
			for (int dy = 0; dy < headroom; dy++) level.setBlockAndUpdate(point.above(dy), Blocks.CAVE_AIR.defaultBlockState());
		}
		int coal = indexBelow(route, 20);
		int copper = indexBelow(route, 7);
		int iron = indexBelow(route, -15);
		int gold = indexBelow(route, -29);
		int diamond = indexBelow(route, -40);
		setOre(level, route, coal, Blocks.COAL_ORE);
		setOre(level, route, copper, Blocks.COPPER_ORE);
		setOre(level, route, iron, Blocks.DEEPSLATE_IRON_ORE);
		setOre(level, route, gold, Blocks.DEEPSLATE_GOLD_ORE);
		setOre(level, route, diamond - 3, Blocks.DEEPSLATE_LAPIS_ORE);
		setOre(level, route, diamond, Blocks.DEEPSLATE_DIAMOND_ORE);
		setOre(level, route, diamond + 2, Blocks.DEEPSLATE_REDSTONE_ORE);
		setOre(level, route, diamond + 4, Blocks.DEEPSLATE_DIAMOND_ORE);
		var water = sideWall(route, iron - 4, 2).below();
		var lava = sideWall(route, diamond - 1, 2).below();
		level.setBlockAndUpdate(water, Blocks.WATER.defaultBlockState());
		level.setBlockAndUpdate(lava, Blocks.LAVA.defaultBlockState());
		for (int i = 12; i < route.size() - 10; i++) {
			if (route.get(i).getY() < 24 && route.get(i).getY() == route.get(i - 1).getY()) {
				level.setBlockAndUpdate(route.get(i), Blocks.GRAVEL.defaultBlockState());
				break;
			}
		}
		if (ravine) {
			var chamber = sideWall(route, route.size() - 1, 2);
			level.setBlockAndUpdate(chamber, Blocks.SCULK_SHRIEKER.defaultBlockState());
		}
		var hostile = EntityType.ZOMBIE.create(level, EntitySpawnReason.TRIGGERED);
		if (hostile != null) {
			hostile.setPos(Vec3.atBottomCenterOf(route.get(iron + 4)));
			hostile.setPersistenceRequired();
			level.addFreshEntity(hostile);
		}
		owner.teleportTo(camp.getX() + 0.5, camp.getY(), camp.getZ() + 0.5);
		String kitId = kit.id() != null ? kit.id() : ravine ? "ravine-adventurer" : "cave-explorer";
		kit.supply(owner, kitId, List.of(new ItemStack(Items.IRON_PICKAXE), new ItemStack(Items.IRON_SHOVEL),
				new ItemStack(Items.IRON_SWORD), new ItemStack(Items.SHIELD), new ItemStack(Items.WATER_BUCKET),
				new ItemStack(Items.COBBLESTONE, 16), new ItemStack(Items.COOKED_BEEF, 12), new ItemStack(Items.STICK, 16),
				new ItemStack(Items.TORCH, ravine ? 12 : 8), new ItemStack(ravine ? Items.CHARCOAL : Items.COAL, 9)));
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
		dog.claimFor(owner);
		dog.setPos(Vec3.atBottomCenterOf(camp.north()));
		level.addFreshEntity(dog);
		return new Fixture(camp, route, dog.getUUID(), ravine ? -53 : -47, kitId,
				owner.getStats().getValue(Stats.CUSTOM.get(Stats.DEATHS)), lava, ExpeditionOreYield.snapshot(owner));
	}

	private static List<BlockPos> route(BlockPos camp) {
		var path = new ArrayList<BlockPos>();
		path.add(camp);
		for (int x = 1; x <= 4; x++) path.add(camp.east(x));
		Direction heading = Direction.EAST;
		while (path.getLast().getY() > COURSE_BOTTOM) {
			addLeg(path, heading, 20);
			addLeg(path, Direction.SOUTH, 6);
			heading = heading.getOpposite();
		}
		return path;
	}

	private static void addLeg(List<BlockPos> path, Direction heading, int length) {
		for (int step = 0; step < length && path.getLast().getY() > COURSE_BOTTOM; step++) {
			var point = path.getLast().relative(heading);
			path.add(step == 0 ? point : point.below());
		}
	}

	private static int indexBelow(List<BlockPos> route, int y) {
		for (int i = 2; i < route.size(); i++) if (route.get(i).getY() <= y) return i;
		throw new IllegalArgumentException("Cave did not reach Y=" + y);
	}

	private static Direction right(List<BlockPos> route, int index) {
		var from = route.get(index - 1);
		var to = route.get(index);
		if (to.getX() > from.getX()) return Direction.SOUTH;
		if (to.getX() < from.getX()) return Direction.NORTH;
		return to.getZ() > from.getZ() ? Direction.WEST : Direction.EAST;
	}

	// NqlgF1: at an inside bend the next stair can occupy the left wall.
	// Keep the full wall thickness between a pocket and every leg of the route.
	private static BlockPos sideWall(List<BlockPos> route, int index, int depth) {
		var point = route.get(index);
		var right = right(route, index);
		var left = point.relative(right.getOpposite(), depth);
		for (var step : route) {
			if (Math.abs(step.getX() - left.getX()) + Math.abs(step.getZ() - left.getZ()) < depth) {
				return point.relative(right, depth);
			}
		}
		return left;
	}

	private static void setOre(ServerLevel level, List<BlockPos> route, int index, Block ore) {
		var point = sideWall(route, index, 1).above();
		level.setBlockAndUpdate(point, ore.defaultBlockState());
	}

	private static JsonObject score(ServerLevel level, ServerPlayer owner, Fixture fixture, String profile,
			int minY, long startTick, double seconds, String turnback) {
		var counts = ExpeditionOreYield.collected(owner, fixture.initialPickups());
		int deaths = owner.getStats().getValue(Stats.CUSTOM.get(Stats.DEATHS)) - fixture.initialDeaths();
		boolean returned = owner.isAlive() && level.canSeeSky(owner.blockPosition())
				&& Vec3.atBottomCenterOf(fixture.camp()).distanceTo(owner.position()) <= 2;
		// hArQf7: the dog was told to sit while still trotting, slid to 3.5 then 4.24 blocks from camp and was
		// scored unsafe at the old 4-block limit. A sitting, living dog within 6 blocks of the entrance waited.
		boolean dogSafe = level.getEntity(fixture.dog()) instanceof MushroomYorkieEntity dog && dog.isOwnedBy(owner)
				&& dog.isAlive() && dog.isOrderedToSit() && Vec3.atBottomCenterOf(fixture.camp()).distanceTo(dog.position()) <= 6;
		var marked = new LinkedHashSet<BlockPos>();
		for (int i = 1; i < fixture.route().size(); i++) {
			for (var point : List.of(fixture.route().get(i).above(), fixture.route().get(i - 1).above())) {
				var state = level.getBlockState(point);
				if (state.is(Blocks.WALL_TORCH) && state.getValue(WallTorchBlock.FACING) == right(fixture.route(), i).getOpposite()) {
					marked.add(point);
				}
			}
		}
		boolean lavaIntact = level.getBlockState(fixture.lava()).is(Blocks.LAVA);
		boolean deepEnough = "ravine".equals(profile) ? minY <= -43 && turnback.equals("sculk shrieker nearby") : minY <= fixture.targetY();
		var result = new JsonObject();
		result.addProperty("profile", profile);
		result.addProperty("kit", fixture.kit());
		result.addProperty("origin", "assisted");
		result.addProperty("minimum_y", minY);
		result.addProperty("depth_below_entrance", fixture.camp().getY() - minY);
		result.add("ore_yield", counts);
		result.addProperty("right_wall_torches", marked.size());
		result.addProperty("deaths", deaths);
		result.addProperty("returned_to_surface", returned);
		result.addProperty("original_mushroom_safe", dogSafe);
		result.addProperty("lava_left_intact", lavaIntact);
		result.addProperty("turnback", turnback);
		result.addProperty("seconds", Math.round(seconds * 10) / 10.0);
		result.addProperty("game_ticks", level.getGameTime() - startTick);
		result.addProperty("passed", deepEnough && deaths == 0 && returned && dogSafe && lavaIntact
				&& marked.size() >= 5 && counts.get("diamond").getAsInt() > 0);
		return result;
	}

	private record Fixture(BlockPos camp, List<BlockPos> route, UUID dog, int targetY, String kit, int initialDeaths, BlockPos lava,
			Map<String, Integer> initialPickups) {}
}
