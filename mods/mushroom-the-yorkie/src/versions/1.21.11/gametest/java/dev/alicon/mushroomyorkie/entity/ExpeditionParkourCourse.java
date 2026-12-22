package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.LadderBlock;
import net.minecraft.world.level.block.VineBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.Vec3;

/** Builds and scores the disposable dojo course on the server. */
final class ExpeditionParkourCourse {
	private static final String[] FEATURES = {
			"gap", "slab", "sprint", "ladder", "fence", "ice", "soul-sand", "head-hitter", "corner", "vines", "water-drop"
	};

	private record Station(String kind, Vec3 launch, Vec3 land, Vec3 restart) {
		boolean reached(Vec3 pos, boolean stable) {
			return stable && Math.abs(pos.x - land.x) <= 0.62 && Math.abs(pos.z - land.z) <= 0.62
					&& Math.abs(pos.y - land.y) <= 0.28;
		}
	}

	private final List<Station> stations = new ArrayList<>();
	private final List<BlockPos> blocks = new ArrayList<>();
	private final Vec3 start;
	private final BlockPos origin;
	private final Direction direction;
	private final MushroomYorkieEntity dog;
	private long fingerprint;
	private long started;
	private int cursor;
	private int best;
	private int checkpoint;
	private int falls;
	private int dogCursor;
	private int dogFalls;
	private int dogTeleports;
	private boolean dogDeparted;
	private Vec3 previousDog;

	ExpeditionParkourCourse(MinecraftServer server, UUID ownerId, BlockPos center, Random random, int level, boolean companion) {
		this(server, ownerId, center, random, level, companion, false);
	}

	ExpeditionParkourCourse(MinecraftServer server, UUID ownerId, BlockPos center, Random random, int level, boolean companion, boolean singleGap) {
		var world = server.overworld();
		var owner = server.getPlayerList().getPlayer(ownerId);
		int x = center.getX() + 8;
		int z = center.getZ() + 8;
		origin = new BlockPos(x, 291, z);
		direction = Direction.from2DDataValue(random.nextInt(4));
		start = point(1, 0, 0);
		fingerprint = origin.asLong() ^ direction.ordinal();

		pad(world, -2, 5, -1, 1, 0, Blocks.SMOOTH_QUARTZ.defaultBlockState());
		int along = 5;
		int height = 0;
		int lane = 0;
		int count = singleGap ? 1 : Math.min(6 + level, 15);
		// Every harder feature appears once before any can repeat. Order and gaps remain seed-dependent.
		var features = new ArrayList<>(List.of(FEATURES).subList(0, Math.min(FEATURES.length, level + 2)));
		java.util.Collections.shuffle(features, random);
		for (int index = 0; index < count; index++) {
			String kind = singleGap ? "gap" : features.get(index % features.size());
			int gap = switch (kind) {
				case "ladder", "vines" -> 0;
				case "head-hitter", "slab", "fence", "corner" -> 1;
				case "sprint" -> level >= 7 ? 4 : 2;
				case "water-drop" -> 2;
				default -> 1 + random.nextInt(Math.min(singleGap ? 4 : 3, level));
			};
			int next = along + gap + 1;
			int nextLane = kind.equals("corner") ? lane + (random.nextBoolean() ? 1 : -1) : lane;
			int rise = switch (kind) {
				case "ladder", "vines" -> 3;
				case "water-drop" -> -4;
				default -> 0;
			};
			var launch = point(along, lane, height);
			int landing = next + 1;
			double landingHeight = height + rise;
			pad(world, next, next + 5, Math.min(lane, nextLane) - 1, Math.max(lane, nextLane) + 1,
					height + rise, Blocks.SMOOTH_QUARTZ.defaultBlockState());
			switch (kind) {
				case "ladder", "vines" -> {
					Direction face = direction.getOpposite();
					var climbable = kind.equals("ladder") ? Blocks.LADDER.defaultBlockState().setValue(LadderBlock.FACING, face)
							: Blocks.VINE.defaultBlockState().setValue(VineBlock.getPropertyForFace(direction), true);
					for (int dy = 0; dy < rise; dy++) {
						put(world, next, lane, height + dy, Blocks.SMOOTH_QUARTZ.defaultBlockState());
						put(world, next - 1, lane, height + dy, climbable);
					}
				}
				case "slab" -> {
					put(world, landing, nextLane, height, Blocks.SMOOTH_STONE_SLAB.defaultBlockState());
					landingHeight += 0.5;
				}
				case "fence" -> {
					put(world, landing, nextLane, height - 1, Blocks.OAK_FENCE.defaultBlockState());
					landingHeight += 0.5;
				}
				case "ice", "soul-sand" -> {
					BlockState surface = (kind.equals("ice") ? Blocks.PACKED_ICE : Blocks.SOUL_SAND).defaultBlockState();
					pad(world, along - 3, along, lane - 1, lane + 1, height, surface);
				}
				case "head-hitter" -> put(world, along, lane, height + 2, Blocks.SMOOTH_QUARTZ.defaultBlockState());
				case "corner" -> {
					put(world, next, lane, height, Blocks.SMOOTH_QUARTZ.defaultBlockState());
					put(world, next, lane, height + 1, Blocks.SMOOTH_QUARTZ.defaultBlockState());
				}
				case "water-drop" -> {
					put(world, landing, nextLane, height + rise, Blocks.WATER.defaultBlockState());
					for (Direction side : Direction.Plane.HORIZONTAL) {
						var wall = block(landing, nextLane, height + rise).relative(side);
						place(world, wall, Blocks.GLASS.defaultBlockState());
					}
				}
				default -> { }
			}
			var land = point(landing, nextLane, landingHeight);
			var restart = point(next + 3, nextLane, height + rise);
			if (index % 2 == 1 || index == count - 1) {
				put(world, next + 3, nextLane, height + rise - 1, Blocks.GOLD_BLOCK.defaultBlockState());
			}
			stations.add(new Station(kind, launch, land, restart));
			along = next + 5;
			height += rise;
			lane = nextLane;
		}
		owner.getInventory().clearContent();
		reset(owner, start);
		dog = companion ? ModEntities.MUSHROOM_YORKIE.create(world, EntitySpawnReason.TRIGGERED) : null;
		if (dog != null) {
			dog.claimFor(owner);
			dog.setPos(start.add(0, 0, 0.6));
			world.addFreshEntity(dog);
			previousDog = dog.position();
		}
	}

	void start(long time) {
		started = time;
	}

	JsonObject layout(int attempt, int key, int level) {
		var row = new JsonObject();
		row.addProperty("try", attempt);
		row.addProperty("arena", key);
		row.addProperty("drill", "parkour");
		row.addProperty("level", level);
		row.addProperty("origin", "assisted");
		row.addProperty("fingerprint", "%016x".formatted(fingerprint));
		row.addProperty("dog_variant", dog != null);
		row.add("start", coords(start));
		var route = new JsonArray();
		for (var station : stations) {
			var entry = new JsonObject();
			entry.addProperty("kind", station.kind());
			entry.add("launch", coords(station.launch()));
			entry.add("land", coords(station.land()));
			entry.add("exit", coords(station.restart()));
			route.add(entry);
		}
		row.add("stations", route);
		return row;
	}

	JsonObject observe(ServerLevel world, ServerPlayer owner) {
		if (cursor < stations.size()) {
			if (fell(owner.getY(), cursor) || !owner.isAlive()) {
				falls++;
				cursor = checkpoint;
				reset(owner, checkpoint == 0 ? start : stations.get(checkpoint - 1).restart());
			} else if (stations.get(cursor).reached(owner.position(),
					owner.onGround() || owner.isInWater() && stations.get(cursor).kind().equals("water-drop"))) {
				best = Math.max(best, ++cursor);
				if (cursor % 2 == 0) checkpoint = cursor;
			}
		}
		if (dog != null && dog.isAlive() && dogCursor < stations.size()) {
			// Native follow teleports are observable, but don't complete an obstacle.
			double moved = previousDog.distanceTo(dog.position());
			var station = stations.get(dogCursor);
			if (moved > 3) {
				dogTeleports++;
				dogDeparted = false;
			} else if (fell(dog.getY(), dogCursor)) {
				dogFalls++;
				dog.setPos(dogCursor == 0 ? start : stations.get(dogCursor - 1).restart());
				dog.setDeltaMovement(Vec3.ZERO);
				dog.resetFallDistance();
				dogDeparted = false;
			} else {
				dogDeparted |= dog.position().distanceToSqr(station.launch()) <= 2.25;
				if (dogDeparted && station.reached(dog.position(), dog.onGround()
						|| dog.isInWater() && station.kind().equals("water-drop"))) {
					dogCursor++;
					dogDeparted = false;
				}
			}
			previousDog = dog.position();
		}
		var state = new JsonObject();
		state.addProperty("cursor", cursor);
		state.addProperty("cleared", best);
		state.addProperty("checkpoint", checkpoint);
		state.addProperty("falls", falls);
		state.addProperty("ticks", Math.max(0, world.getGameTime() - started));
		state.addProperty("completed", cursor == stations.size());
		if (dog != null) {
			state.addProperty("dog_uuid", dog.getUUID().toString());
			state.addProperty("dog_distance", dog.distanceTo(owner));
			state.addProperty("dog_cleared", dogCursor);
			state.addProperty("dog_falls", dogFalls);
			state.addProperty("dog_teleports", dogTeleports);
			state.addProperty("dog_alive", dog.isAlive());
			state.addProperty("dog_regrouped", cursor == stations.size() && dog.isAlive() && dog.distanceTo(owner) <= 4);
		}
		return state;
	}

	MushroomYorkieEntity companion() {
		return dog;
	}

	void clear(ServerLevel level) {
		if (dog != null) dog.discard();
		for (BlockPos pos : blocks) level.setBlock(pos, Blocks.AIR.defaultBlockState(), 3);
	}

	private boolean fell(double y, int index) {
		var station = stations.get(index);
		return y < Math.min(station.launch().y, station.land().y) - 6;
	}

	private static void reset(ServerPlayer owner, Vec3 position) {
		owner.teleportTo(position.x, position.y, position.z);
		owner.resetFallDistance();
		owner.setDeltaMovement(Vec3.ZERO);
		owner.setHealth(owner.getMaxHealth());
		owner.getFoodData().setFoodLevel(20);
		owner.getFoodData().setSaturation(5);
	}

	private void pad(ServerLevel world, int start, int end, int left, int right, int feet, BlockState state) {
		for (int along = start; along <= end; along++) {
			for (int lane = left; lane <= right; lane++) put(world, along, lane, feet - 1, state);
		}
	}

	private BlockPos block(int along, int lane, int y) {
		return origin.relative(direction, along).relative(direction.getClockWise(), lane).above(y);
	}

	private Vec3 point(int along, int lane, double y) {
		return Vec3.atBottomCenterOf(block(along, lane, 0)).add(0, y, 0);
	}

	private void put(ServerLevel world, int along, int lane, int y, BlockState state) {
		place(world, block(along, lane, y), state);
	}

	private void place(ServerLevel world, BlockPos pos, BlockState state) {
		world.setBlock(pos, state, 3);
		blocks.add(pos);
		fingerprint = 31 * fingerprint + pos.asLong();
		fingerprint = 31 * fingerprint + net.minecraft.world.level.block.Block.getId(state);
	}

	private static JsonArray coords(Vec3 point) {
		var array = new JsonArray();
		array.add(point.x);
		array.add(point.y);
		array.add(point.z);
		return array;
	}
}
