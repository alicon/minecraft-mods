package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.alicon.mushroomyorkie.item.ModItems;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.FabricClientGameTest;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.client.gametest.v1.world.TestWorldSave;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Difficulty;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.LeavesBlock;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.levelgen.NoiseBasedChunkGenerator;

public final class ExpeditionBenchmarkFixtureClientGameTest implements FabricClientGameTest {
	@Override
	public void runTest(ClientGameTestContext context) {
		if (!Boolean.getBoolean("mushroom.expedition.benchmarkFixtures")) return;
		var root = Path.of(Objects.requireNonNull(System.getenv("MUSHROOM_BENCH_FIXTURE_OUTPUT"))).toAbsolutePath().normalize();
		var seeds = Arrays.stream(Objects.requireNonNull(System.getenv("MUSHROOM_BENCH_FIXTURE_SEEDS")).split(",", -1))
				.map(String::strip).map(Long::parseLong).toList();
		if (Set.copyOf(seeds).size() != seeds.size()) throw new IllegalArgumentException("Benchmark fixture seeds must be distinct");
		boolean previous = context.computeOnClient(client -> client.options.pauseOnLostFocus);
		context.runOnClient(client -> client.options.pauseOnLostFocus = false);
		try {
			String requested = System.getenv("MUSHROOM_BENCH_FIXTURE_START");
			boolean keepGoing = "1".equals(System.getenv("MUSHROOM_BENCH_FIXTURE_CONTINUE"));
			var failures = new ArrayList<Throwable>();
			List<ExpeditionBenchmarkStart> starts = new ArrayList<>();
			if (requested == null) {
				starts.addAll(List.of(ExpeditionBenchmarkStart.NETHER_ENTRY, ExpeditionBenchmarkStart.POST_BLAZE));
			} else {
				for (String name : requested.split(",", -1)) starts.add(ExpeditionBenchmarkStart.named(name.strip()));
			}
			if (Set.copyOf(starts).size() != starts.size()) throw new IllegalArgumentException("Prepared starts must be distinct");
			for (long seed : seeds) {
				for (var start : starts) {
					try {
						create(context, root, seed, start);
					} catch (IOException | RuntimeException | AssertionError failure) {
						if (!keepGoing) throw failure;
						failures.add(new AssertionError("Fixture failed to reopen for " + start.id + " on seed " + seed, failure));
					}
				}
			}
			if (!failures.isEmpty()) {
				var incomplete = new AssertionError(failures.size() + " prepared fixture starts did not verify");
				failures.forEach(incomplete::addSuppressed);
				throw incomplete;
			}
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		} finally {
			context.runOnClient(client -> client.options.pauseOnLostFocus = previous);
		}
	}

	private static void create(ClientGameTestContext context, Path root, long seed, ExpeditionBenchmarkStart start) throws IOException {
		var folder = root.resolve(switch (start) {
			case NETHER_ENTRY -> "S4-blaze";
			case POST_BLAZE -> "S5-eyes";
			default -> start.id;
		});
		var target = folder.resolve("seed-" + seed);
		if (Files.exists(target)) throw new IOException("Fixture source already exists: " + target);
		var builder = context.worldBuilder().setUseConsistentSettings(false).adjustSettings(settings -> {
			settings.setName("Codex Expedition Survival");
			settings.setSeed(Long.toString(seed));
			settings.setDifficulty(Difficulty.NORMAL);
			settings.setAllowCommands(false);
			settings.getGameRules().set(GameRules.RESPAWN_RADIUS, 0, null);
			settings.getGameRules().set(GameRules.BLOCK_DROPS, false, null);
		});
		TestWorldSave save;
		JsonObject manifest;
		try (var world = builder.create()) {
			world.getClientWorld().waitForChunksRender();
			save = world.getWorldSave();
			var ownerId = context.computeOnClient(client -> client.player.getUUID());
			var server = world.getServer();
			var fixture = server.computeOnServer(minecraft -> stage(minecraft, ownerId, start));
			context.waitFor(client -> client.level.dimension() == start.dimension
					&& (start.beforeAdoption() || client.level.getEntity(fixture.runtimeId()) instanceof MushroomYorkieEntity));
			if (start.endArenaRung()) ExpeditionEndCrystalClientScenario.selectPreparedTargets(context, server, ownerId, start);
			// Let the portal and its surrounding chunks settle before restoring normal block drops.
			context.waitTicks(40);
			manifest = server.computeOnServer(minecraft -> {
				minecraft.overworld().getGameRules().set(GameRules.BLOCK_DROPS, true, minecraft);
				var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
				var dog = fixture.dogId() == null ? null : (MushroomYorkieEntity) owner.level().getEntity(fixture.dogId());
				if (owner.level().dimension() != start.dimension || owner.isCreative() || owner.isSpectator()
						|| !start.beforeAdoption() && (dog == null || !dog.isAlive() || !dog.belongsTo(owner))) {
					throw new AssertionError("Expected the assisted owner and original dog at the starting site");
				}
				JsonObject practice = null;
				if ("1".equals(System.getenv("MUSHROOM_BENCH_FIXTURE_PRACTICE"))) {
					practice = varyPracticeStart(owner, seed, start);
				}
				start.verify(owner, dog);
				var result = manifest(seed, start, owner, dog, fixture);
				if (leafObstruction(start)) result.addProperty("fixture_variant", "dojo-leaf-obstruction");
				if (practice != null) result.add("practice", practice);
				return result;
			});
		}
		var pending = Files.createTempDirectory(Files.createDirectories(folder), ".fixture-");
		var closedWorld = pending.resolve("world");
		var closedManifest = pending.resolve("restore.json");
		ExpeditionSaveRecovery.copyWorld(save.getSaveDirectory(), closedWorld);
		if (Files.mismatch(save.getSaveDirectory().resolve("level.dat"), closedWorld.resolve("level.dat")) != -1) {
			throw new IOException("The closed benchmark fixture copy differs from the saved world");
		}
		manifest.addProperty("source", closedWorld.toString());
		Files.writeString(closedManifest, manifest.toString());
		var status = pending.resolve("status");
		var recovery = ExpeditionSaveRecovery.read(closedManifest, status);
		try (var reopened = recovery.openCopy(builder)) {
			reopened.getClientWorld().waitForChunksRender();
			// Score a disposable reopen after fluids have had time to settle.
			if (start.dimension == Level.NETHER) context.waitTicks(200);
			UUID ownerId = context.computeOnClient(client -> client.player.getUUID());
			recovery.verifyAndWriteCheckpoint(context, reopened, ownerId, status);
			if (leafObstruction(start)) {
				reopened.getServer().runOnServer(minecraft -> {
					var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
					verifyLeafObstruction(owner);
				});
			}
		}
		manifest.addProperty("source", target.resolve("world").toString());
		Files.writeString(closedManifest, manifest.toString());
		Files.move(pending, target, StandardCopyOption.ATOMIC_MOVE);
		System.out.printf("Assisted benchmark fixture verified: start=%s seed=%s dog=%s%n", start.id, seed, recovery.dog());
	}

	static void harvest(TestServerContext server, UUID ownerId, Path world, Path status, ExpeditionSaveRecovery recovery) {
		String id = System.getenv("MUSHROOM_BENCH_PRACTICE_NEXT_START");
		if (id == null || "1".equals(System.getenv("MUSHROOM_EXPEDITION_PRIVATE_RUN"))) return;
		Path target = status.resolveSibling("prepared-next");
		try {
			var next = ExpeditionBenchmarkStart.named(id);
			server.runOnServer(minecraft -> {
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				if (owner == null || !owner.isAlive() || owner.level().dimension() != next.dimension) return;
				var dog = recovery.dog() == null
						? owner.level().getEntitiesOfClass(MushroomYorkieEntity.class, owner.getBoundingBox().inflate(12),
								animal -> animal.isAlive() && animal.belongsTo(owner)).stream().findFirst().orElse(null)
						: owner.level().getEntity(recovery.dog()) instanceof MushroomYorkieEntity animal ? animal : null;
				if (dog == null || !dog.isAlive() || !dog.belongsTo(owner)
						|| owner.getInventory().countItem(Items.WHITE_BED) == 0) return;
				try {
					next.verify(owner, dog);
				} catch (AssertionError prerequisites) {
					System.out.println("Practice handoff skipped: " + prerequisites.getMessage());
					return;
				}
				var result = new JsonObject();
				result.addProperty("origin", "assisted");
				result.addProperty("seed", Long.toString(minecraft.overworld().getSeed()));
				result.addProperty("owner", ownerId.toString());
				result.addProperty("dog", dog.getUUID().toString());
				result.add("dogPosition", coordinates(dog.blockPosition()));
				result.addProperty("benchmark_start", next.id);
				var campaign = recovery.campaign().deepCopy();
				campaign.addProperty("dog", dog.getUUID().toString());
				campaign.addProperty("stage", next.stage);
				campaign.addProperty("phase", next.phase);
				campaign.addProperty("gameTime", owner.level().getGameTime());
				recordMilestoneFlags(campaign, next);
				if (next == ExpeditionBenchmarkStart.END_HOME || next == ExpeditionBenchmarkStart.END_SURFACE) {
					var camp = new JsonObject();
					camp.add("shelter", coordinates(dog.blockPosition()));
					camp.add("mat", coordinates(dog.blockPosition().east()));
					campaign.add("endCamp", camp);
				}
				result.add("campaign", campaign);
				result.add("inventory", ExpeditionCampaignCheckpoint.inventory(owner));
				var practice = new JsonObject();
				practice.addProperty("kind", "harvested");
				practice.addProperty("from_rung", recovery.benchmarkStart().id);
				practice.addProperty("biome", owner.level().getBiome(owner.blockPosition()).unwrapKey()
						.map(key -> key.identifier().toString()).orElse("unknown"));
				result.add("practice", practice);
				try {
					if (!minecraft.saveEverything(true, true, true)) return;
					var pending = Files.createTempDirectory(status.getParent(), ".prepared-next-");
					ExpeditionSaveRecovery.copyWorld(world, pending.resolve("world"));
					result.addProperty("source", target.resolve("world").toString());
					Files.writeString(pending.resolve("restore.json"), result.toString());
					Files.move(pending, target, StandardCopyOption.ATOMIC_MOVE);
				} catch (IOException failure) {
					throw new UncheckedIOException(failure);
				}
			});
		} catch (IOException | RuntimeException failure) {
			System.out.println("Practice handoff skipped: " + failure.getMessage());
		}
	}

	private static boolean leafObstruction(ExpeditionBenchmarkStart start) {
		return start == ExpeditionBenchmarkStart.WOOD
				&& "1".equals(System.getenv("MUSHROOM_BENCH_FIXTURE_LEAF_OBSTRUCTION"));
	}

	private static BlockPos prepareLeafRoute(ServerLevel level, BlockPos camp) {
		var direction = seedDirection(level.getSeed());
		var landing = camp.south(2);
		var bed = camp.south(4);
		int trunkDistance = 7 + (int) (level.getSeed() & 1);
		var face = landing.relative(direction, trunkDistance);
		for (var pos : BlockPos.betweenClosed(bed.offset(-8, -3, -8), bed.offset(8, 4, 8))) {
			if (pos.distSqr(bed) <= 81 && level.getBlockState(pos).is(BlockTags.LOGS)) {
				level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
			}
		}
		// Match the dojo canopy: two blocks deep, five across, and three blocks high.
		for (int distance = 0; distance <= trunkDistance + 1; distance++) {
			for (int side = -2; side <= 2; side++) {
				var step = landing.relative(direction, distance).south(side);
				level.setBlockAndUpdate(step.below(), Blocks.STONE.defaultBlockState());
				boolean canopy = distance == trunkDistance - 2 || distance == trunkDistance - 1;
				for (int height = 0; height <= 2; height++) {
					level.setBlockAndUpdate(step.above(height), canopy
							? Blocks.OAK_LEAVES.defaultBlockState().setValue(LeavesBlock.PERSISTENT, true)
							: Blocks.AIR.defaultBlockState());
				}
			}
		}
		return face;
	}

	private static void verifyLeafObstruction(ServerPlayer owner) {
		var level = (ServerLevel) owner.level();
		var direction = seedDirection(level.getSeed());
		var landing = owner.blockPosition();
		int trunkDistance = 7 + (int) (level.getSeed() & 1);
		var target = landing.relative(direction, trunkDistance);
		for (int distance = trunkDistance - 2; distance < trunkDistance; distance++) {
			for (int side = -2; side <= 2; side++) {
				var step = landing.relative(direction, distance).south(side);
				if (!level.getBlockState(step).is(Blocks.OAK_LEAVES)
						|| !level.getBlockState(step.above()).is(Blocks.OAK_LEAVES)
						|| !level.getBlockState(step.above(2)).is(Blocks.OAK_LEAVES)
						|| !level.getBlockState(step.below()).isFaceSturdy(level, step.below(), Direction.UP)) {
					throw new AssertionError("Expected the supported dojo canopy on the gathered-wood route");
				}
			}
		}
		if (!level.getBlockState(target).is(Blocks.OAK_LOG)) {
			throw new AssertionError("Expected the harvestable log beyond the prepared leaf obstruction");
		}
	}

	private static Fixture stage(MinecraftServer server, UUID ownerId, ExpeditionBenchmarkStart start) {
		var owner = Objects.requireNonNull(server.getPlayerList().getPlayer(ownerId));
		var home = server.overworld();
		if (!(home.getChunkSource().getGenerator() instanceof NoiseBasedChunkGenerator)
				|| !server.getWorldData().worldGenOptions().generateStructures()) {
			throw new AssertionError("Expected ordinary Survival terrain with generated structures");
		}
		var camp = findCamp(home, owner.blockPosition());
		home.setDayTime(start == ExpeditionBenchmarkStart.ADOPT ? 13_000 : 24_000);
		prepareCamp(home, camp);
		if (start == ExpeditionBenchmarkStart.BED) {
			home.setBlockAndUpdate(camp.south(4), Blocks.AIR.defaultBlockState());
			home.setBlockAndUpdate(camp.south(5), Blocks.AIR.defaultBlockState());
		}
		if (start == ExpeditionBenchmarkStart.IRON_SMELT) {
			home.setBlockAndUpdate(camp.south(4).east(2), Blocks.FURNACE.defaultBlockState());
		}
		if (start.starterGatherRung()) {
			var face = leafObstruction(start) ? prepareLeafRoute(home, camp)
					: camp.relative(seedDirection(home.getSeed()), 3).south(2);
			if (!leafObstruction(start)) {
				for (var pos : BlockPos.betweenClosed(face.offset(-1, -1, -1), face.offset(1, 3, 1))) {
					home.setBlockAndUpdate(pos, (pos.getY() < camp.getY() ? Blocks.STONE : Blocks.AIR).defaultBlockState());
				}
			}
			if (start == ExpeditionBenchmarkStart.WOOD) {
				for (int y = 0; y < 4; y++) home.setBlockAndUpdate(face.above(y), Blocks.OAK_LOG.defaultBlockState());
				for (var leaves : BlockPos.betweenClosed(face.offset(-1, 3, -1), face.offset(1, 3, 1))) {
					if (!leaves.equals(face.above(3))) home.setBlockAndUpdate(leaves, Blocks.OAK_LEAVES.defaultBlockState());
				}
			} else {
				for (var stone : BlockPos.betweenClosed(face.north(), face.south().above())) {
					home.setBlockAndUpdate(stone, Blocks.STONE.defaultBlockState());
				}
			}
		}
		var level = home;
		var landing = camp.south(2);
		if (start.endCampRung()) {
			var arena = ExpeditionEndEntryClientScenario.prepareEndCamp(server, ownerId, start);
			owner.getInventory().add(new ItemStack(Items.WHITE_BED));
			return new Fixture(camp, arena.dogId(), arena.dogRuntimeId());
		}
		if (start.endArenaRung()) {
			var arena = ExpeditionEndCrystalClientScenario.prepareGeneratedCamp(server, ownerId,
					start == ExpeditionBenchmarkStart.END_CAGED_CRYSTALS, false,
					start == ExpeditionBenchmarkStart.END_DRAGON || start == ExpeditionBenchmarkStart.END_HOME);
			owner.getInventory().add(new ItemStack(Items.WHITE_BED));
			return new Fixture(camp, arena.dogId(), arena.dogRuntimeId());
		}
		if (start == ExpeditionBenchmarkStart.STRONGHOLD_ROOM) {
			var approach = ExpeditionEndEntryClientScenario.prepareGeneratedStronghold(home, owner, false);
			owner.getInventory().add(new ItemStack(Items.WHITE_BED));
			return new Fixture(camp, approach.dogId(), approach.runtimeId());
		}
		if (start == ExpeditionBenchmarkStart.STRONGHOLD_FIND) {
			landing = ExpeditionEyeRouteClientScenario.preparedStrongholdStart(home, camp);
			home.setDayTime(1_000);
		}
		if (start.endPortalRung()) {
			var center = camp.north(11).above(9);
			ExpeditionEndEntryClientScenario.preparePortalRing(home, center, start == ExpeditionBenchmarkStart.END_CROSS);
			landing = center.south(3);
		}
		if (start.portalBankRung()) {
			landing = camp.above(35);
			ExpeditionPortalCastingClientScenario.prepareOpenBankTerrain(home, landing);
			if (start == ExpeditionBenchmarkStart.PORTAL_OBSIDIAN) {
				var chest = landing.west(7);
				home.setBlockAndUpdate(chest, Blocks.CHEST.defaultBlockState());
				var inventory = (net.minecraft.world.level.block.entity.ChestBlockEntity) home.getBlockEntity(chest);
				inventory.setItem(0, new ItemStack(Items.OBSIDIAN, 10));
			}
			home.setDayTime(200);
		}
		if (start.ironVeinRung()) {
			landing = prepareExposedVein(home, camp, start, home.getSeed());
		}
		if (start == ExpeditionBenchmarkStart.RETURN_IRON) {
			landing = camp.north(8);
			for (var pos : BlockPos.betweenClosed(landing.offset(-2, -1, -1), camp.offset(2, 2, 1))) {
				home.setBlockAndUpdate(pos, (pos.getY() < camp.getY() ? Blocks.STONE : Blocks.AIR).defaultBlockState());
			}
		}
		if (start == ExpeditionBenchmarkStart.FILL_BUCKET) {
			home.setBlockAndUpdate(landing.west().below(), Blocks.WATER.defaultBlockState());
		}
		if (start.portalRung()) {
			var opening = camp.north(3);
			ExpeditionPortalClientScenario.preparePortal(home, opening, start == ExpeditionBenchmarkStart.PORTAL_CROSS);
			home.setBlockAndUpdate(opening.west().above(2), Blocks.OBSIDIAN.defaultBlockState());
			if (start == ExpeditionBenchmarkStart.PORTAL_CROSS) {
				var nether = Objects.requireNonNull(server.getLevel(Level.NETHER));
				var column = new BlockPos(Math.floorDiv(opening.getX(), 8), 72, Math.floorDiv(opening.getZ(), 8));
				ExpeditionPortalClientScenario.preparePortal(nether, findNetherPad(nether, column), true);
			}
			landing = camp;
		}
		if (start.dimension == Level.NETHER) {
			level = Objects.requireNonNull(server.getLevel(Level.NETHER));
			var entrance = camp.north(3);
			var linkedColumn = new BlockPos(Math.floorDiv(entrance.getX(), 8), 72, Math.floorDiv(entrance.getZ(), 8));
			var exit = findNetherPad(level, linkedColumn);
			ExpeditionPortalClientScenario.preparePortal(home, entrance, true);
			ExpeditionPortalClientScenario.preparePortal(level, exit, true);
			if (start.fortressRung()) ExpeditionPortalClientScenario.prepareRungFortress(level, exit, start);
			landing = exit.south(3);
		}
		owner.teleportTo(level, landing.getX() + 0.5, landing.getY(), landing.getZ() + 0.5, Set.of(), 0, 0, false);
		equip(owner, start);
		if (start.beforeAdoption()) return new Fixture(camp, null, -1);
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
		dog.claimFor(owner);
		dog.setMushroomOrderedToSit(false);
		dog.setHarness(true);
		dog.setItemSlot(EquipmentSlot.BODY, new ItemStack(ModItems.PADDED_VEST));
		dog.setPos(landing.getX() + 1.5, landing.getY(), landing.getZ() + 0.5);
		if (!level.addFreshEntity(dog)) throw new AssertionError("Could not spawn the original benchmark companion");
		return new Fixture(camp, dog.getUUID(), dog.getId());
	}

	private static BlockPos findCamp(ServerLevel level, BlockPos spawn) {
		for (var column : BlockPos.spiralAround(spawn, 48, Direction.EAST, Direction.SOUTH)) {
			var camp = drySurface(level, column);
			if (camp != null && connectsToTerrain(level, camp, camp.offset(-3, 0, 2), Direction.WEST)
					&& connectsToTerrain(level, camp, camp.offset(4, 0, 2), Direction.EAST)) {
				return camp;
			}
		}
		throw new AssertionError("Expected dry generated terrain with two walkable exits from the benchmark camp");
	}

	private static boolean connectsToTerrain(ServerLevel level, BlockPos camp, BlockPos edge, Direction outward) {
		int height = camp.getY();
		for (int offset = 0; offset < 8; offset++) {
			var feet = drySurface(level, edge.relative(outward, offset));
			if (feet == null || Math.abs(feet.getY() - height) > 1) return false;
			height = feet.getY();
		}
		return true;
	}

	private static BlockPos drySurface(ServerLevel level, BlockPos column) {
		level.getChunk(column);
		var feet = level.getHeightmapPos(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, column);
		return hasDryFooting(level, feet) ? feet : null;
	}

	private static BlockPos findNetherPad(ServerLevel level, BlockPos linkedColumn) {
		// Keep the pad within the return portal's Overworld search radius.
		for (int step = 0; step <= 64; step++) {
			int delta = (step + 1) / 2 * (step % 2 == 0 ? -1 : 1);
			for (var column : BlockPos.spiralAround(linkedColumn.above(delta), 12, Direction.EAST, Direction.SOUTH)) {
				for (var direction : Direction.Plane.HORIZONTAL) {
					int edge = direction.getAxis() == Direction.Axis.Z ? 5 : direction == Direction.EAST ? 4 : 3;
					if (leadsIntoCave(level, column.relative(direction, edge), direction)
							&& ExpeditionPortalClientScenario.hasDryPortalClearance(level, column)) {
						return column.immutable();
					}
				}
			}
		}
		throw new AssertionError("Expected a clear route from the staged Nether portal to the generated cave");
	}

	private static boolean leadsIntoCave(ServerLevel level, BlockPos edge, Direction outward) {
		var position = edge;
		for (int step = 0; step < 8; step++) {
			var next = position.relative(outward);
			level.getChunk(next);
			if (hasDryFooting(level, next)) position = next;
			else if (hasDryFooting(level, next.below())) position = next.below();
			else if (hasDryFooting(level, next.above())) position = next.above();
			else return false;
		}
		return true;
	}

	private static boolean hasDryFooting(ServerLevel level, BlockPos feet) {
		var floor = feet.below();
		var ground = level.getBlockState(floor);
		var feetState = level.getBlockState(feet);
		return ground.isFaceSturdy(level, floor, Direction.UP) && ground.getFluidState().isEmpty() && !ground.is(Blocks.MAGMA_BLOCK)
				&& feetState.getCollisionShape(level, feet).isEmpty() && !feetState.is(Blocks.FIRE) && !feetState.is(Blocks.SOUL_FIRE)
				&& level.getBlockState(feet.above()).getCollisionShape(level, feet.above()).isEmpty()
				&& level.getFluidState(feet).isEmpty() && level.getFluidState(feet.above()).isEmpty();
	}

	private static void prepareCamp(ServerLevel level, BlockPos center) {
		for (var pos : BlockPos.betweenClosed(center.offset(-2, -1, 1), center.offset(3, -1, 5))) {
			level.setBlockAndUpdate(pos, Blocks.COBBLESTONE.defaultBlockState());
		}
		for (var pos : BlockPos.betweenClosed(center.offset(-2, 0, 1), center.offset(3, 2, 5))) {
			level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		var bed = Blocks.RED_BED.defaultBlockState().setValue(BedBlock.FACING, Direction.SOUTH);
		level.setBlockAndUpdate(center.south(4), bed.setValue(BedBlock.PART, BedPart.FOOT));
		level.setBlockAndUpdate(center.south(5), bed.setValue(BedBlock.PART, BedPart.HEAD));
		level.setBlockAndUpdate(center.south(4).east(), Blocks.CRAFTING_TABLE.defaultBlockState());
	}

	private static void equip(ServerPlayer owner, ExpeditionBenchmarkStart start) {
		var inventory = owner.getInventory();
		if (start == ExpeditionBenchmarkStart.STRONGHOLD_FIND) {
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.ENDER_EYE, 12));
			inventory.add(new ItemStack(Items.COOKED_MUTTON, 8));
			inventory.add(new ItemStack(Items.IRON_SWORD));
			return;
		}
		if (start.endPortalRung()) {
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 8));
			if (start == ExpeditionBenchmarkStart.END_ACTIVATE) inventory.add(new ItemStack(Items.ENDER_EYE, 2));
			return;
		}
		if (start == ExpeditionBenchmarkStart.END_KIT) {
			for (var stack : List.of(new ItemStack(Items.ARROW, 64), new ItemStack(Items.ARROW, 20),
					new ItemStack(Items.IRON_SWORD), new ItemStack(Items.WATER_BUCKET), new ItemStack(Items.WATER_BUCKET),
					new ItemStack(Items.WHITE_BED), new ItemStack(Items.COBBLESTONE, 64), new ItemStack(Items.COOKED_BEEF, 16),
					new ItemStack(Items.STRING, 3), new ItemStack(Items.STICK, 6), new ItemStack(Items.FLINT, 3),
					new ItemStack(Items.FEATHER, 3), new ItemStack(Items.ENDER_EYE, 12))) {
				inventory.add(stack);
			}
			return;
		}
		if (start.portalBankRung()) {
			for (int i = 0; i < 3; i++) inventory.add(new ItemStack(Items.COBBLESTONE, 64));
			inventory.add(new ItemStack(Items.WATER_BUCKET));
			inventory.add(new ItemStack(start == ExpeditionBenchmarkStart.PORTAL_SITE ? Items.IRON_PICKAXE : Items.STONE_PICKAXE));
			inventory.add(new ItemStack(Items.FLINT_AND_STEEL));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			inventory.add(new ItemStack(Items.WHITE_BED));
			return;
		}
		if (start.starterGatherRung()) {
			inventory.add(new ItemStack(start == ExpeditionBenchmarkStart.WOOD ? Items.WOODEN_AXE : Items.WOODEN_PICKAXE));
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			return;
		}
		if (start.ironFieldRung()) {
			inventory.add(start == ExpeditionBenchmarkStart.RETURN_IRON ? new ItemStack(Items.RAW_IRON, 3)
					: new ItemStack(Items.BUCKET));
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			inventory.add(new ItemStack(start == ExpeditionBenchmarkStart.RETURN_IRON ? Items.STONE_PICKAXE : Items.IRON_PICKAXE));
			return;
		}
		if (start.ironVeinRung()) {
			inventory.add(new ItemStack(Items.STONE_PICKAXE));
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			return;
		}
		if (start.recipe != null) {
			start.recipe.ingredients().forEach(stack -> inventory.add(stack.copy()));
			if (start == ExpeditionBenchmarkStart.STONE_PICKAXE) inventory.add(new ItemStack(Items.FURNACE));
			if (start != ExpeditionBenchmarkStart.BED) inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			return;
		}
		if (start == ExpeditionBenchmarkStart.ADOPT) {
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.MUTTON, 5));
			inventory.add(new ItemStack(Items.COOKED_MUTTON, 4));
			inventory.add(new ItemStack(Items.STONE_PICKAXE));
			inventory.add(new ItemStack(Items.FURNACE));
			return;
		}
		if (start == ExpeditionBenchmarkStart.IRON_SMELT) {
			inventory.add(new ItemStack(Items.STONE_PICKAXE));
			inventory.add(new ItemStack(Items.RAW_IRON, 3));
			inventory.add(new ItemStack(Items.COAL));
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			return;
		}
		for (var item : List.of(new ItemStack(Items.IRON_PICKAXE), new ItemStack(Items.WOODEN_PICKAXE),
				new ItemStack(Items.SHIELD), new ItemStack(Items.IRON_SWORD), new ItemStack(Items.WATER_BUCKET),
				new ItemStack(Items.BOW), new ItemStack(Items.ARROW, 64), new ItemStack(Items.COBBLESTONE, 64),
				new ItemStack(Items.COOKED_BEEF, 24), new ItemStack(ModItems.FIELD_GUIDE), new ItemStack(ModItems.CAMP_MAT))) {
			inventory.add(item);
		}
		if (start.portalRung() || start == ExpeditionBenchmarkStart.NETHER_RETURN || start.fortressRung()
				|| "1".equals(System.getenv("MUSHROOM_BENCH_FIXTURE_PACK_BED"))) {
			inventory.add(new ItemStack(Items.WHITE_BED));
		}
		if (start == ExpeditionBenchmarkStart.PORTAL_LIGHT) inventory.add(new ItemStack(Items.FLINT_AND_STEEL));
		if (start == ExpeditionBenchmarkStart.NETHER_RETURN) {
			inventory.add(new ItemStack(Items.BLAZE_ROD, ExpeditionSurvivalVictory.STRONGHOLD_EYES / 2));
		}
		if (start == ExpeditionBenchmarkStart.POST_BLAZE) {
			inventory.add(new ItemStack(Items.BLAZE_POWDER, ExpeditionSurvivalVictory.STRONGHOLD_EYES));
			inventory.add(new ItemStack(Items.ENDER_PEARL, 16));
			inventory.add(new ItemStack(Items.ENDER_PEARL, ExpeditionSurvivalVictory.STRONGHOLD_EYES - 16));
			inventory.add(new ItemStack(Items.WATER_BUCKET));
			inventory.add(new ItemStack(Items.ARROW, 32));
		}
	}

	private static BlockPos prepareExposedVein(ServerLevel level, BlockPos camp, ExpeditionBenchmarkStart start, long seed) {
		Direction facing = seedDirection(seed);
		var entrance = camp.north(5);
		for (var pos : BlockPos.betweenClosed(entrance.offset(-5, -1, -2), entrance.offset(5, 3, 2))) {
			level.setBlockAndUpdate(pos, (pos.getY() < entrance.getY() ? Blocks.STONE : Blocks.AIR).defaultBlockState());
		}
		var vein = entrance.relative(facing, 4);
		for (var pos : BlockPos.betweenClosed(vein.north().below(), vein.south().above(2))) {
			level.setBlockAndUpdate(pos, (pos.getY() == entrance.getY() ? Blocks.IRON_ORE : Blocks.STONE).defaultBlockState());
		}
		return start == ExpeditionBenchmarkStart.FIND_IRON ? entrance.relative(facing.getOpposite(), 3)
				: entrance.relative(facing);
	}

	private static Direction seedDirection(long seed) {
		return (seed & 1) == 0 ? Direction.EAST : Direction.WEST;
	}

	private static JsonObject varyPracticeStart(ServerPlayer owner, long seed,
			ExpeditionBenchmarkStart start) {
		var random = new Random(seed ^ start.id.hashCode());
		var level = owner.level();
		var profile = new JsonObject();
		profile.addProperty("kind", "generated");
		profile.addProperty("biome", level.getBiome(owner.blockPosition()).unwrapKey()
				.map(key -> key.identifier().toString()).orElse("unknown"));
		if (level.dimension() == Level.OVERWORLD) {
			long dayTime = start == ExpeditionBenchmarkStart.ADOPT ? 13_000 + random.nextInt(600)
					: 24_000 + random.nextInt(12_001);
			level.setDayTime(dayTime);
			int weather = random.nextInt(4);
			level.setWeatherParameters(weather < 2 ? 6_000 : 0, weather < 2 ? 0 : 6_000, weather >= 2, weather == 3);
			profile.addProperty("time_of_day", dayTime % 24_000);
			profile.addProperty("weather", weather < 2 ? "clear" : weather == 2 ? "rain" : "thunderstorm");
		}
		int spareFood = random.nextInt(4);
		if (spareFood > 0) owner.getInventory().add(new ItemStack(Items.BAKED_POTATO, spareFood));
		profile.addProperty("spare_food", spareFood);
		return profile;
	}

	private static JsonObject manifest(long seed, ExpeditionBenchmarkStart start, ServerPlayer owner,
			MushroomYorkieEntity dog, Fixture fixture) {
		var camp = new JsonObject();
		camp.add("bed", coordinates(fixture.camp().south(4)));
		camp.add("table", coordinates(fixture.camp().south(4).east()));
		var campaign = new JsonObject();
		campaign.addProperty("stage", start.stage);
		campaign.addProperty("phase", start.phase);
		campaign.addProperty("owner", owner.getGameProfile().name());
		if (dog != null) campaign.addProperty("dog", dog.getUUID().toString());
		campaign.addProperty("gameTime", owner.level().getGameTime());
		campaign.add("camp", camp);
		if (start == ExpeditionBenchmarkStart.END_SURFACE || start == ExpeditionBenchmarkStart.END_HOME) {
			var endCamp = new JsonObject();
			endCamp.add("shelter", coordinates(dog.blockPosition()));
			endCamp.add("mat", coordinates(dog.blockPosition().east()));
			campaign.add("endCamp", endCamp);
		}
		recordMilestoneFlags(campaign, start);
		var manifest = new JsonObject();
		manifest.addProperty("seed", Long.toString(seed));
		manifest.addProperty("origin", "assisted");
		manifest.addProperty("benchmark_start", start.id);
		manifest.addProperty("owner", owner.getUUID().toString());
		if (dog != null) {
			manifest.addProperty("dog", dog.getUUID().toString());
			manifest.add("dogPosition", coordinates(dog.blockPosition()));
		}
		manifest.add("campaign", campaign);
		manifest.add("inventory", ExpeditionCampaignCheckpoint.inventory(owner));
		return manifest;
	}

	private static void recordMilestoneFlags(JsonObject campaign, ExpeditionBenchmarkStart start) {
		campaign.remove("firstIronHome");
		campaign.remove("earnedIronPickaxe");
		campaign.remove("hasWaterBucket");
		if (start == ExpeditionBenchmarkStart.IRON_SMELT || start == ExpeditionBenchmarkStart.IRON_PICKAXE) {
			campaign.addProperty("firstIronHome", true);
		}
		if (start == ExpeditionBenchmarkStart.FILL_BUCKET || start == ExpeditionBenchmarkStart.PORTAL_SITE) {
			campaign.addProperty("earnedIronPickaxe", true);
		}
		if (start == ExpeditionBenchmarkStart.PORTAL_SITE) campaign.addProperty("hasWaterBucket", true);
	}

	private static JsonArray coordinates(BlockPos position) {
		var result = new JsonArray();
		result.add(position.getX());
		result.add(position.getY());
		result.add(position.getZ());
		return result;
	}

	private record Fixture(BlockPos camp, UUID dogId, int runtimeId) {
	}
}
