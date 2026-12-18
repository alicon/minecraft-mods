package dev.alicon.mushroomyorkie.entity;

import com.google.gson.Gson;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.StairBlock;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.phys.Vec3;

final class ExpeditionScoutedTrailClientScenario {
	private static final float STARTING_HEALTH = 7;
	private static final Gson JSON = new Gson();
	private static final Set<String> TERRAIN = Set.of("bridge", "steps", "tunnel", "turn");

	private ExpeditionScoutedTrailClientScenario() {
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		String spec = Objects.requireNonNull(System.getenv("MUSHROOM_EXPEDITION_TRAIL"), "A generated trail needs its recorded scenario");
		var plan = JSON.fromJson(spec, Plan.class);
		if (!Set.of("meal", "stay").contains(plan.care()) || plan.route().size() < 3 || plan.route().size() > 7
				|| plan.offset() == null || plan.offset().length != 2
				|| Math.abs(plan.offset()[0]) > 24 || Math.abs(plan.offset()[1]) > 24
				|| plan.route().stream().anyMatch(segment -> !TERRAIN.contains(segment.kind()) || segment.length() < 6
						|| segment.length() > 10 || Math.abs(segment.side()) != 1)) {
			throw new AssertionError("Invalid generated trail");
		}
		var fixture = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var anchor = owner.blockPosition().offset(plan.offset()[0], 0, plan.offset()[1]);
			var start = clearStart(level, anchor, plan.route());
			var end = build(level, start, plan.route());
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.setDayTime(2_000);
			var playerPos = Vec3.atBottomCenterOf(start);
			owner.teleportTo(playerPos.x, playerPos.y, playerPos.z);
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setPos(Vec3.atBottomCenterOf(start.east(2)));
			if ("meal".equals(plan.care())) {
				owner.getInventory().setItem(3, new ItemStack(Items.MUTTON, 2));
				dog.setHealth(STARTING_HEALTH);
			}
			level.addFreshEntity(dog);
			return new Fixture(start, end, dog.getUUID(), dog.getId());
		});
		context.waitFor(client -> client.player.blockPosition().equals(fixture.start()) && client.player.onGround()
				&& client.level.getEntity(fixture.runtimeId()) instanceof MushroomYorkieEntity);
		var data = new Trail(fixture.dog(), plan.care(), coordinates(fixture.start()), coordinates(fixture.start().west(5)),
				fixture.legs().stream().map(leg -> leg.stream().map(ExpeditionScoutedTrailClientScenario::coordinates).toList()).toList());
		Files.writeString(status.resolveSibling("scouted-trail-fixture.json"), JSON.toJson(data));
		Files.writeString(status, "ready", StandardOpenOption.CREATE_NEW);

		boolean stayed = false;
		boolean careConfirmed = false;
		int completed = 0;
		try {
			for (int tick = 0; tick < 2_400; tick += 2) {
				var target = fixture.legs().get(Math.min(completed, fixture.legs().size() - 1)).getLast();
				var progress = server.computeOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					if (!(minecraft.overworld().getEntity(fixture.dog()) instanceof MushroomYorkieEntity dog)
							|| !dog.isOwnedBy(owner) || !dog.isAlive() || !owner.isAlive()) {
						throw new AssertionError("The original Mushroom and owner must survive the trail together");
					}
					boolean dry = !dog.isInWater() && dog.onGround() && !owner.isInWater() && owner.onGround();
					boolean atTarget = owner.blockPosition().equals(target);
					boolean together = dry && owner.distanceTo(dog) <= 6 && Math.abs(owner.getY() - dog.getY()) <= 2;
					boolean held = dry && dog.isOrderedToSit() && owner.distanceTo(dog) >= 5
							&& dog.blockPosition().closerThan(fixture.start().east(2), 3);
					boolean fed = dog.getHealth() > STARTING_HEALTH && owner.getInventory().countItem(Items.MUTTON) == 1;
					return new Progress(held, !dog.isOrderedToSit(), fed, atTarget && together);
				});
				if (!stayed && progress.held()) {
					stayed = true;
					Files.writeString(status.resolveSibling("scouted-trail-stayed"), fixture.dog().toString());
				}
				careConfirmed |= "meal".equals(plan.care()) ? progress.fed() : stayed && progress.released();
				if (careConfirmed && completed < fixture.legs().size() && progress.paired()) {
					completed++;
					Files.writeString(status.resolveSibling("scouted-trail-leg-" + completed), fixture.dog().toString());
				}
				String phase = ExpeditionClientLifecycle.fixtureStatus(context, status);
				if ("finished".equals(phase) && completed == fixture.legs().size()) {
					context.takeScreenshot("expedition-survival-scouted-trail");
					System.out.printf("Expedition native scouted trail passed: dog=%s care=%s checkpoints=%d start=%s%n",
							fixture.dog(), plan.care(), completed, fixture.start());
					return;
				}
				if ("failed".equals(phase)) break;
				context.waitTicks(2);
			}
			throw new AssertionError("Native trail stopped after " + completed + " paired checkpoints, care=" + careConfirmed);
		} catch (AssertionError failure) {
			context.takeScreenshot("expedition-survival-scouted-trail-failure");
			throw failure;
		}
	}

	private static BlockPos clearStart(ServerLevel level, BlockPos anchor, List<Segment> segments) {
		int y = anchor.getY();
		int x = 3;
		int z = 0;
		for (var segment : segments) {
			int endX = x + segment.length();
			int endZ = z + ("turn".equals(segment.kind()) ? 4 * segment.side() : 0);
			for (int dx = x - 6; dx <= endX + 7; dx += 3) {
				for (int dz = Math.min(z, endZ) - 3; dz <= Math.max(z, endZ) + 3; dz += 3) {
					y = Math.max(y, level.getHeight(Heightmap.Types.WORLD_SURFACE, anchor.getX() + dx, anchor.getZ() + dz));
				}
			}
			x = endX;
			z = endZ;
		}
		return anchor.atY(y + 8);
	}

	private static List<List<BlockPos>> build(ServerLevel level, BlockPos start, List<Segment> segments) {
		var legs = new ArrayList<List<BlockPos>>();
		for (BlockPos pos : BlockPos.betweenClosed(start.offset(-6, 0, -3), start.offset(3, 0, 3))) {
			floor(level, pos, Blocks.GRASS_BLOCK);
		}
		var section = start.east(3);
		for (var segment : segments) {
			int shift = "turn".equals(segment.kind()) ? 4 * segment.side() : 0;
			for (int x = 1; x <= segment.length(); x++) {
				int center = x > segment.length() / 2 ? shift : 0;
				int width = "bridge".equals(segment.kind()) ? 1 : 2;
				int from = center - width;
				int to = center + width;
				if (shift != 0 && x == segment.length() / 2) {
					from = Math.min(0, shift) - width;
					to = Math.max(0, shift) + width;
				}
				boolean stepped = "steps".equals(segment.kind());
				int raise = stepped && x > 2 && x < segment.length() - 1 ? 1 : 0;
				for (int z = from; z <= to; z++) {
					BlockPos feet = section.offset(x, raise, z);
					floor(level, feet, "bridge".equals(segment.kind()) ? Blocks.OAK_PLANKS : Blocks.STONE);
					if (stepped && raise > 0) {
						level.setBlockAndUpdate(feet.below(2), Blocks.STONE.defaultBlockState());
					}
					if (stepped && (x == 2 || x == segment.length() - 1)) {
						var facing = x == 2 ? Direction.EAST : Direction.WEST;
						level.setBlockAndUpdate(feet, Blocks.STONE_STAIRS.defaultBlockState().setValue(StairBlock.FACING, facing));
					}
					if ("tunnel".equals(segment.kind())) {
						level.setBlockAndUpdate(feet.above(2), Blocks.DEEPSLATE.defaultBlockState());
						if (z == from || z == to) {
							level.setBlockAndUpdate(feet, Blocks.DEEPSLATE.defaultBlockState());
							level.setBlockAndUpdate(feet.above(), Blocks.DEEPSLATE.defaultBlockState());
						}
					}
				}
			}
			var end = section.offset(segment.length(), 0, shift);
			int bend = segment.length() / 2;
			legs.add(shift == 0 ? List.of(end) : List.of(section.east(bend), section.offset(bend, 0, shift), end));
			section = end;
		}
		for (BlockPos pos : BlockPos.betweenClosed(section.offset(1, 0, -3), section.offset(7, 0, 3))) {
			floor(level, pos, Blocks.GRASS_BLOCK);
		}
		legs.add(List.of(section.east(5)));
		return legs;
	}

	private static void floor(ServerLevel level, BlockPos feet, Block material) {
		level.setBlockAndUpdate(feet.below(), material.defaultBlockState());
		level.setBlockAndUpdate(feet, Blocks.AIR.defaultBlockState());
		level.setBlockAndUpdate(feet.above(), Blocks.AIR.defaultBlockState());
	}

	private static int[] coordinates(BlockPos point) {
		return new int[] { point.getX(), point.getY(), point.getZ() };
	}

	private record Segment(String kind, int length, int side) { }
	private record Plan(String care, int[] offset, List<Segment> route) { }
	private record Fixture(BlockPos start, List<List<BlockPos>> legs, UUID dog, int runtimeId) { }
	private record Trail(UUID dog, String care, int[] start, int[] away, List<List<int[]>> legs) { }
	private record Progress(boolean held, boolean released, boolean fed, boolean paired) { }
}
