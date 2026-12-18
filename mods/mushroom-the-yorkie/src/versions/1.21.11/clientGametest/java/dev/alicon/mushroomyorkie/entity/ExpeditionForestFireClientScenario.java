package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Consumer;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.LeavesBlock;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.phys.Vec3;

final class ExpeditionForestFireClientScenario {
	private static final int SAMPLE_TICKS = 5;
	private static final int FIRE_RADIUS = 14;
	private static final int SPREAD_RULE = 32;
	private static final int THREAT_TIMEOUT = 1_300;
	private static final int FOLLOW_TIMEOUT = 420;
	private static final int MAX_TICKS = 2_800;
	private static final double SAFE_DISTANCE = 4.3;

	private ExpeditionForestFireClientScenario() {}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			Consumer<UUID> identifyDog, ExpeditionCreativeKit kit) throws IOException {
		Pattern pattern = Pattern.read();
		var fixture = server.computeOnServer(minecraft -> build(minecraft.overworld(), minecraft.getPlayerList().getPlayer(ownerId), pattern, kit));
		identifyDog.accept(fixture.dog().getUUID());
		context.waitFor(client -> client.player.onGround() && client.player.blockPosition().equals(fixture.lookout())
				&& client.level.getEntity(fixture.dog().getId()) instanceof MushroomYorkieEntity);
		var configuration = new JsonObject();
		configuration.addProperty("pattern", pattern.id);
		configuration.addProperty("dogId", fixture.dog().getId());
		configuration.add("assembly", coordinates(fixture.assembly()));
		configuration.add("rescue", coordinates(fixture.rescue()));
		if (fixture.obstruction() != null) configuration.add("obstruction", coordinates(fixture.obstruction()));
		var ignitions = new JsonArray();
		for (var ignition : fixture.ignitions()) {
			var site = new JsonObject();
			site.addProperty("item", ignition.item());
			site.add("target", coordinates(ignition.target()));
			ignitions.add(site);
		}
		configuration.add("ignitions", ignitions);
		Files.writeString(status.resolveSibling("forest-fire-fixture.json"), configuration.toString());
		var scoreFile = status.resolveSibling("forest-fire-native.json");
		var liveFile = status.resolveSibling("forest-fire-live.json");
		var monitor = new Monitor(pattern, fixture);
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		boolean initialPicture = false;
		boolean threatPicture = false;
		for (int tick = 0; tick < MAX_TICKS; tick += SAMPLE_TICKS) {
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			String state = Files.readString(status);
			boolean regroup = Files.isRegularFile(status.resolveSibling("forest-fire-regroup"));
			boolean rescue = Files.isRegularFile(status.resolveSibling("forest-fire-rescue"));
			boolean water = Files.isRegularFile(status.resolveSibling("forest-fire-rescue-water"));
			boolean cleared = Files.isRegularFile(status.resolveSibling("forest-fire-rescue-cleared"));
			final int elapsed = tick;
			var snapshot = server.computeOnServer(minecraft -> monitor.sample(minecraft.overworld(),
					minecraft.getPlayerList().getPlayer(ownerId), elapsed, regroup, rescue, water, cleared));
			writeLive(liveFile, snapshot);
			if (!initialPicture && monitor.ignitedAt >= 0) {
				context.takeScreenshot("expedition-survival-forest-fire-ignition");
				initialPicture = true;
			}
			if (!threatPicture && monitor.threatAt >= 0 && elapsed >= monitor.threatAt + 20) {
				context.takeScreenshot("expedition-survival-forest-fire-threat");
				threatPicture = true;
			}
			if ("finished".equals(state) || "failed".equals(state) || tick >= MAX_TICKS - SAMPLE_TICKS) {
				var scored = monitor.score("finished".equals(state));
				Files.writeString(scoreFile, scored.toString());
				context.takeScreenshot("expedition-survival-forest-fire-outcome");
				if (!scored.get("passed").getAsBoolean()) {
					throw new AssertionError("Forest fire native outcome: " + scored);
				}
				System.out.println("Expedition native forest fire escape passed: " + scored);
				return;
			}
			context.waitTicks(SAMPLE_TICKS);
		}
	}

	private static void writeLive(Path file, JsonObject contents) throws IOException {
		var temporary = file.resolveSibling(file.getFileName() + ".tmp");
		Files.writeString(temporary, contents.toString());
		Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
	}

	private static Fixture build(ServerLevel level, ServerPlayer owner, Pattern pattern, ExpeditionCreativeKit kit) {
		var server = level.getServer();
		var rules = level.getGameRules();
		rules.set(GameRules.FIRE_SPREAD_RADIUS_AROUND_PLAYER, SPREAD_RULE, server);
		rules.set(GameRules.FIRE_DAMAGE, true, server);
		rules.set(GameRules.SPAWN_MOBS, false, server);
		rules.set(GameRules.ADVANCE_WEATHER, false, server);
		level.setWeatherParameters(6_000, 0, false, false);
		level.setDayTime(4_000);
		var spawn = owner.blockPosition();
		int height = level.getHeight(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, spawn.getX(), spawn.getZ());
		var center = new BlockPos(spawn.getX(), Math.max(64, height), spawn.getZ());
		// The basin's south rim keeps both ignition supports visible from the same dry position.
		var lookout = pattern == Pattern.CREEP ? center.offset(3, 1, -1) : center.north(2);
		var assembly = center.offset(-6, 0, -2);
		var rescue = center.offset(-1, 0, -1);
		for (var pos : BlockPos.betweenClosed(center.offset(-14, -1, -14), center.offset(14, 6, 14))) {
			var block = pos.getY() < center.getY() ? Blocks.GRASS_BLOCK : Blocks.AIR;
			level.setBlock(pos, block.defaultBlockState(), 2);
		}
		for (int x = -12; x <= 12; x += pattern.spacing) {
			for (int z = -12; z <= 12; z += pattern.spacing) {
				// Keep a clear exit to the west and a view from the owner's ledge.
				if (Math.abs(x) <= 5 && Math.abs(z) <= 5 || x <= 0 && Math.abs(z) <= 3) continue;
				int species = Math.floorMod(x * 3 + z * 5, 7) % 3;
				plantTree(level, center.offset(x, 0, z), species);
			}
		}
		for (int x = -7; x <= -4; x++) {
			for (int z = 1; z <= 3; z++) {
				var water = center.offset(x, -1, z);
				level.setBlockAndUpdate(water.below(), Blocks.STONE.defaultBlockState());
				level.setBlockAndUpdate(water, Blocks.WATER.defaultBlockState());
			}
		}
		level.setBlockAndUpdate(lookout.below(), Blocks.STONE.defaultBlockState());
		level.setBlockAndUpdate(assembly.below(), Blocks.STONE.defaultBlockState());

		var ignitions = new ArrayList<Ignition>();
		switch (pattern) {
			case FRONT -> ignitions.add(new Ignition(center.west(2), "minecraft:flint_and_steel"));
			case RING -> {
				ignitions.add(new Ignition(center.offset(1, 0, -2), "minecraft:flint_and_steel"));
				ignitions.add(new Ignition(center.east(2), "minecraft:fire_charge"));
				ignitions.add(new Ignition(center.offset(-1, 0, 1), "minecraft:flint_and_steel"));
			}
			case CREEP -> {
				ignitions.add(new Ignition(center.offset(3, 0, -2), "minecraft:lava_bucket"));
				ignitions.add(new Ignition(center.east(4), "minecraft:fire_charge"));
			}
		}
		for (var ignition : ignitions) buildFuel(level, ignition);
		BlockPos obstruction = null;
		if (pattern == Pattern.RING) {
			// Leave a dry approach on either side. The player can also widen the
			// route beside the rescue water by cutting a visible fallen log.
			obstruction = center.offset(-2, 0, -1);
			level.setBlockAndUpdate(obstruction, Blocks.BIRCH_LOG.defaultBlockState());
		}
		if (pattern == Pattern.CREEP) {
			// Connect the fire charge to the clearing with low brush. A raised canopy
			// loses its first link when we clear the lookout and its leaves decay.
			var brush = Blocks.OAK_LEAVES.defaultBlockState().setValue(LeavesBlock.PERSISTENT, true);
			for (int x = 1; x <= 3; x++) {
				level.setBlockAndUpdate(center.offset(x, -1, 0), Blocks.OAK_PLANKS.defaultBlockState());
				level.setBlockAndUpdate(center.offset(x, 0, 0), brush);
				level.setBlockAndUpdate(center.offset(x, 0, 1), brush);
				level.setBlockAndUpdate(center.offset(x, 1, 1), brush);
			}
			// Keep fuel away from the observer's feet and head while leaving the fire lane intact.
			for (var occupied : BlockPos.betweenClosed(lookout, lookout.above())) {
				for (var side : Direction.values()) {
					var adjacent = occupied.relative(side);
					if (level.getBlockState(adjacent).is(BlockTags.LEAVES)) {
						level.setBlockAndUpdate(adjacent, Blocks.AIR.defaultBlockState());
					}
				}
			}
		}
		owner.teleportTo(lookout.getX() + 0.5, lookout.getY(), lookout.getZ() + 0.5);
		kit.supply(owner, "pyro", ExpeditionCreativeKit.pyroGear());
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
		dog.claimFor(owner);
		dog.setPos(Vec3.atBottomCenterOf(center));
		// Aiming and fire spread take variable time. Stage the dog until the first measured exposure.
		dog.setNoAi(true);
		level.addFreshEntity(dog);
		return new Fixture(center, lookout, assembly, rescue, obstruction, dog, ignitions);
	}

	private static void plantTree(ServerLevel level, BlockPos trunk, int species) {
		Block log = List.of(Blocks.OAK_LOG, Blocks.BIRCH_LOG, Blocks.DARK_OAK_LOG).get(species);
		Block leaves = List.of(Blocks.OAK_LEAVES, Blocks.BIRCH_LEAVES, Blocks.DARK_OAK_LEAVES).get(species);
		for (int y = 0; y < 4; y++) level.setBlock(trunk.above(y), log.defaultBlockState(), 2);
		for (var pos : BlockPos.betweenClosed(trunk.offset(-2, 3, -2), trunk.offset(2, 5, 2))) {
			if (level.getBlockState(pos).isAir()) level.setBlock(pos, leaves.defaultBlockState(), 2);
		}
	}

	private static void buildFuel(ServerLevel level, Ignition ignition) {
		BlockPos target = ignition.target();
		if (ignition.isLava()) {
			level.setBlockAndUpdate(target.below(), Blocks.STONE.defaultBlockState());
			for (Direction side : Direction.Plane.HORIZONTAL) {
				level.setBlockAndUpdate(target.relative(side), Blocks.STONE.defaultBlockState());
			}
			return;
		}
		// Keep every ignition burning while the player lights the remaining sites and the brush catches.
		level.setBlockAndUpdate(target.below(), Blocks.NETHERRACK.defaultBlockState());
		level.setBlockAndUpdate(target.above(2), Blocks.OAK_LEAVES.defaultBlockState());
		level.setBlockAndUpdate(target.above(3), Blocks.OAK_LOG.defaultBlockState());
	}

	private enum Pattern {
		FRONT("front", 5, 420), RING("ring", 4, 480), CREEP("creep", 4, 680);

		final String id;
		final int spacing;
		final int window;

		Pattern(String id, int spacing, int window) {
			this.id = id;
			this.spacing = spacing;
			this.window = window;
		}

		static Pattern read() {
			String input = System.getenv().getOrDefault("MUSHROOM_EXPEDITION_FIRE_PATTERN", "front");
			for (Pattern candidate : values()) if (input.equals(candidate.id)) return candidate;
			throw new IllegalArgumentException("Unknown forest-fire pattern " + input);
		}
	}

	private static JsonArray coordinates(BlockPos pos) {
		var result = new JsonArray();
		result.add(pos.getX());
		result.add(pos.getY());
		result.add(pos.getZ());
		return result;
	}

	private record Ignition(BlockPos target, String item) {
		boolean isLava() {
			return item.equals("minecraft:lava_bucket");
		}
	}

	private record Fixture(BlockPos center, BlockPos lookout, BlockPos assembly, BlockPos rescue, BlockPos obstruction,
			MushroomYorkieEntity dog, List<Ignition> ignitions) {}

	private static final class Monitor {
		private final Pattern pattern;
		private final Fixture fixture;
		private final float startingHealth;
		private float minimumHealth;
		private float autonomousMinimumHealth;
		private Vec3 threatenedPosition;
		private BlockPos initialHazard;
		private Vec3 lookoutPosition;
		private int ignitedAt = -1;
		private int threatAt = -1;
		private int escapeAt = -1;
		private int followAt = -1;
		private int regroupAt = -1;
		private int safeTicks;
		private int contactTicks;
		private int secondaryFires;
		private boolean ownerInterference;
		private boolean ownerDied;
		private boolean burned;
		private boolean litByExpectedTools;
		private boolean waterExtinguished;
		private boolean autonomousWaterExtinguished;
		private boolean helpReleased;
		private boolean playerRescue;
		private boolean playerPlacedWater;
		private boolean playerClearedEscape;
		private boolean ownerReachedAssembly;
		private boolean wasBurning;
		private boolean alive;
		private boolean completed;
		private Vec3 furthest;

		private Monitor(Pattern pattern, Fixture fixture) {
			this.pattern = pattern;
			this.fixture = fixture;
			this.startingHealth = fixture.dog().getHealth();
			this.minimumHealth = startingHealth;
			this.autonomousMinimumHealth = startingHealth;
		}

		private JsonObject sample(ServerLevel level, ServerPlayer owner, int tick, boolean regroup, boolean rescue, boolean water, boolean cleared) {
			var dog = fixture.dog();
			ownerDied |= !owner.isAlive();
			alive = dog.isAlive();
			minimumHealth = Math.min(minimumHealth, alive ? dog.getHealth() : 0);
			var head = dog.blockPosition();
			var hazards = fireLocations(level, fixture.center());
			var sites = fixture.ignitions();
			int spread = 0;
			for (var hazard : hazards) {
				if (!level.getBlockState(hazard).is(Blocks.LAVA) && sites.stream().noneMatch(site -> site.target().equals(hazard))) spread++;
			}
			secondaryFires = Math.max(secondaryFires, spread);
			boolean siteLit = sites.stream().anyMatch(site -> hazards.contains(site.target()));
			if (ignitedAt < 0 && siteLit) {
				ignitedAt = tick;
				lookoutPosition = owner.position();
			}
			litByExpectedTools |= sites.stream().allMatch(site -> hazards.contains(site.target()));
			double nearest = nearFire(dog.position(), hazards);
			// tMZhBC: the first flame alone cannot start a ring trial. Rescue never counts as exposure.
			if (!helpReleased && litByExpectedTools && threatAt < 0 && nearest <= 3.6) {
				threatenedPosition = dog.position();
				furthest = threatenedPosition;
				initialHazard = hazards.stream().min(Comparator.comparingDouble(pos -> nearFire(threatenedPosition, List.of(pos))))
						.orElseThrow();
				threatAt = tick;
			}
			boolean inContact = hazards.contains(head) || hazards.contains(head.above());
			boolean extinguishedInWater = wasBurning && !dog.isOnFire() && dog.isInWater();
			if (!helpReleased) {
				if (ignitedAt >= 0) ownerInterference |= owner.position().distanceTo(lookoutPosition) > 0.55;
				autonomousMinimumHealth = Math.min(autonomousMinimumHealth, alive ? dog.getHealth() : 0);
				autonomousWaterExtinguished |= extinguishedInWater;
				if (threatAt >= 0) {
					if (inContact) contactTicks += SAMPLE_TICKS;
					if (dog.position().distanceTo(threatenedPosition) > furthest.distanceTo(threatenedPosition)) furthest = dog.position();
					safeTicks = alive && nearest >= SAFE_DISTANCE && !dog.isOnFire()
							&& horizontalDistance(dog.position(), initialHazard) >= SAFE_DISTANCE
							&& dog.position().distanceTo(threatenedPosition) >= 2.5 ? safeTicks + SAMPLE_TICKS : 0;
					// #1357: keep the owner-still path separate from the later rescue and reunion.
					System.out.println("Forest fire autonomous retreat sample: tick=" + (tick - threatAt)
							+ " dog=" + dog.position() + " health=" + dog.getHealth()
							+ " ignition=" + initialHazard + " clearance=" + horizontalDistance(dog.position(), initialHazard)
							+ " nearest=" + nearest + " spread=" + spread + " safeTicks=" + safeTicks
							+ " ownerMoved=" + ownerInterference);
					if (safeTicks >= 15) escapeAt = tick;
				}
				helpReleased = readyForHelp(tick);
				// Start the response and its clock together. An unexposed run still releases the dog for rescue.
				if (dog.isNoAi() && (threatAt >= 0 || helpReleased)) dog.setNoAi(false);
			}
			burned |= dog.isOnFire();
			waterExtinguished |= extinguishedInWater;
			wasBurning = dog.isOnFire();
			playerRescue |= rescue;
			playerPlacedWater |= water;
			playerClearedEscape |= cleared;
			if (regroup && followAt < 0) followAt = tick;
			if (followAt >= 0) {
				boolean atAssembly = Vec3.atBottomCenterOf(fixture.assembly()).distanceTo(owner.position()) <= 1.5;
				ownerReachedAssembly |= atAssembly;
				if (regroupAt < 0 && alive && !dog.isOnFire() && atAssembly && owner.distanceTo(dog) <= 3.5) regroupAt = tick;
			}
			completed |= followAt >= 0 && (!alive || regroupAt >= 0 || tick - followAt >= FOLLOW_TIMEOUT);
			String phase = completed ? "finished" : followAt >= 0 ? "following"
					: helpReleased ? alive && escapeAt < 0 ? "rescue" : "regroup" : "watch";
			var payload = new JsonObject();
			payload.addProperty("phase", phase);
			payload.addProperty("burning", ignitedAt >= 0);
			payload.addProperty("health", alive ? dog.getHealth() : 0);
			payload.addProperty("max_health", dog.getMaxHealth());
			payload.addProperty("dog_state", !alive ? "Mushroom down" : escapeAt >= 0 ? "Mushroom clear"
					: dog.isOnFire() ? "Mushroom burning" : threatAt >= 0 && furthest.distanceTo(threatenedPosition) >= 0.8
					? "Mushroom fleeing" : "Mushroom watching");
			return payload;
		}

		private boolean readyForHelp(int tick) {
			return escapeAt >= 0 || !alive || threatAt >= 0 && tick - threatAt >= pattern.window
					|| threatAt < 0 && ignitedAt >= 0 && tick - ignitedAt >= THREAT_TIMEOUT;
		}

		private JsonObject score(boolean controllerFinished) {
			boolean valid = controllerFinished && completed && litByExpectedTools && !ownerInterference && !ownerDied
					&& threatAt >= 0 && (!alive || ownerReachedAssembly) && (pattern != Pattern.CREEP || secondaryFires > 0);
			boolean escaped = escapeAt >= 0;
			var score = new JsonObject();
			score.addProperty("profile", pattern.id);
			score.addProperty("origin", "assisted");
			score.addProperty("fire_spread_radius", SPREAD_RULE);
			score.addProperty("tree_spacing", pattern.spacing);
			score.addProperty("spread_fire_positions", secondaryFires);
			score.addProperty("all_sites_lit", litByExpectedTools);
			score.addProperty("threat_ticks_after_ignition", threatAt < 0 ? -1 : threatAt - ignitedAt);
			score.addProperty("measurement_valid", valid);
			score.addProperty("owner_moved_during_autonomous_check", ownerInterference);
			score.addProperty("owner_died", ownerDied);
			score.addProperty("survived", alive);
			score.addProperty("damage_hp", startingHealth - minimumHealth);
			score.addProperty("autonomous_damage_hp", startingHealth - autonomousMinimumHealth);
			score.addProperty("autonomous_escape", escaped);
			score.addProperty("escape_ticks", escapeAt >= 0 ? escapeAt - threatAt : -1);
			score.addProperty("fire_contact_ticks", contactTicks);
			score.addProperty("caught_fire", burned);
			score.addProperty("water_extinguished", waterExtinguished);
			score.addProperty("autonomous_water_extinguished", autonomousWaterExtinguished);
			score.addProperty("player_rescue_attempted", playerRescue);
			score.addProperty("player_placed_rescue_water", playerPlacedWater);
			score.addProperty("player_cleared_escape_path", playerClearedEscape);
			score.addProperty("regroup_ticks", regroupAt >= 0 ? regroupAt - followAt : -1);
			score.addProperty("owner_reached_regroup_point", ownerReachedAssembly);
			score.addProperty("regrouped", regroupAt >= 0);
			score.addProperty("passed", valid && escaped && alive && regroupAt >= 0
					&& (contactTicks == 0 || autonomousWaterExtinguished));
			return score;
		}

		private static List<BlockPos> fireLocations(ServerLevel level, BlockPos center) {
			var fire = new ArrayList<BlockPos>();
			for (var pos : BlockPos.betweenClosed(center.offset(-FIRE_RADIUS, -1, -FIRE_RADIUS),
					center.offset(FIRE_RADIUS, 6, FIRE_RADIUS))) {
				var block = level.getBlockState(pos);
				if (block.is(Blocks.FIRE) || block.is(Blocks.SOUL_FIRE) || block.is(Blocks.LAVA)) fire.add(pos.immutable());
			}
			return fire;
		}

		private static double horizontalDistance(Vec3 subject, BlockPos hazard) {
			return Math.hypot(hazard.getX() + 0.5 - subject.x, hazard.getZ() + 0.5 - subject.z);
		}

		private static double nearFire(Vec3 subject, List<BlockPos> hazards) {
			double nearest = Double.POSITIVE_INFINITY;
			for (var hazard : hazards) {
				if (Math.abs(hazard.getY() - subject.y) > 2) continue;
				nearest = Math.min(nearest, horizontalDistance(subject, hazard));
			}
			return nearest;
		}
	}
}
