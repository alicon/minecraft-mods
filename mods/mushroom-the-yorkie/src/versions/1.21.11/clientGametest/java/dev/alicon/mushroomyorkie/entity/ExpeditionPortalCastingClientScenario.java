package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonParser;
import dev.alicon.mushroomyorkie.block.ModBlocks;
import dev.alicon.mushroomyorkie.item.ModItems;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.client.gametest.v1.world.TestWorldBuilder;
import net.fabricmc.fabric.api.client.gametest.v1.world.TestWorldSave;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.Difficulty;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ExpeditionPortalCastingClientScenario {
	private static final List<BlockPos> FRAME = List.of(
			new BlockPos(0, 0, 0), new BlockPos(0, 0, 1),
			new BlockPos(0, 1, -1), new BlockPos(0, 1, 2),
			new BlockPos(0, 2, -1), new BlockPos(0, 2, 2),
			new BlockPos(0, 3, -1), new BlockPos(0, 3, 2),
			new BlockPos(0, 4, 0), new BlockPos(0, 4, 1));

	private ExpeditionPortalCastingClientScenario() {
	}

	static void prepareOpenBankTerrain(ServerLevel level, BlockPos origin) {
		for (var tile : BlockPos.betweenClosed(origin.offset(-14, -2, -14), origin.offset(14, -1, 14))) {
			int dx = tile.getX() - origin.getX();
			int dz = tile.getZ() - origin.getZ();
			boolean source = tile.getY() == origin.getY() - 1 && dx >= 6 && dx <= 10 && dz >= -3 && dz <= 2;
			level.setBlockAndUpdate(tile, source ? Blocks.LAVA.defaultBlockState() : Blocks.STONE.defaultBlockState());
		}
	}

	static void runPreparedBank(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || !start.portalBankRung()) {
			throw new AssertionError("The lava bank rung needs its closed prepared save");
		}
		ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		await(context, status, "finished", 24_000);
		if (start == ExpeditionBenchmarkStart.PORTAL_OBSIDIAN) {
			server.runOnServer(minecraft -> {
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				if (!owner.isAlive() || owner.getInventory().countItem(Items.OBSIDIAN) < 10
						|| !(owner.level().getEntity(recovery.dog()) instanceof MushroomYorkieEntity dog)
						|| !dog.isAlive() || !dog.belongsTo(owner)) {
					throw new AssertionError("Expected enough obsidian for a portal and the original living Mushroom");
				}
			});
			context.takeScreenshot("expedition-survival-" + start.id);
			System.out.println("Expedition native prepared lava bank passed: " + start.id);
			return;
		}
		var witness = JsonParser.parseString(Files.readString(status.resolveSibling("prepared-bank-goal.json"))).getAsJsonObject();
		var xyz = witness.getAsJsonArray("position");
		var position = new BlockPos(xyz.get(0).getAsInt(), xyz.get(1).getAsInt(), xyz.get(2).getAsInt());
		server.runOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var level = minecraft.overworld();
			if (!owner.isAlive() || owner.level() != level || owner.blockPosition().distSqr(position) > 150
					|| level.getBlockState(position).is(Blocks.NETHER_PORTAL)
					|| owner.getInventory().countItem(Items.WATER_BUCKET) != 1
					|| !(level.getEntity(recovery.dog()) instanceof MushroomYorkieEntity dog)
					|| !dog.isAlive() || !dog.belongsTo(owner)) {
				throw new AssertionError("Expected the selected bank foothold, sole water bucket, and living Mushroom in the Overworld");
			}
			if (start == ExpeditionBenchmarkStart.PORTAL_SITE) {
				if (!level.getBlockState(position).isAir() || !level.getBlockState(position.above()).isAir()
						|| !level.getBlockState(position.below()).is(Blocks.STONE)) {
					throw new AssertionError("Expected empty room and dry footing at the selected portal site");
				}
			} else {
				Direction across = switch (witness.get("axis").getAsString()) {
					case "x" -> Direction.EAST;
					case "z" -> Direction.SOUTH;
					default -> throw new AssertionError("Invalid cast portal orientation");
				};
				var bottom = position.below();
				boolean complete = false;
				for (var anchor : List.of(bottom, bottom.relative(across.getOpposite()))) {
					complete |= FRAME.stream().allMatch(cell -> level.getBlockState(
							anchor.relative(across, cell.getZ()).above(cell.getY())).is(Blocks.OBSIDIAN));
				}
				if (!complete) throw new AssertionError("Expected the complete unlit ten-block frame cast at the bank");
			}
		});
		context.takeScreenshot("expedition-survival-" + start.id);
		System.out.println("Expedition native prepared lava bank passed: " + start.id);
	}

	static void run(ClientGameTestContext ctx, TestServerContext server, UUID ownerId, Path status) throws IOException {
		if ("1".equals(System.getenv("MUSHROOM_EXPEDITION_OPEN_BANK"))) {
			runOpenBank(ctx, server, ownerId, status, false, dog -> {});
			return;
		}
		var base = server.computeOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			owner.getInventory().add(new ItemStack(Items.WATER_BUCKET));
			owner.getInventory().add(new ItemStack(Items.IRON_PICKAXE));
			owner.getInventory().add(new ItemStack(Items.FLINT_AND_STEEL));
			return owner.blockPosition().above(16).immutable();
		});
		Set<BlockPos> cast = new HashSet<>();
		Set<BlockPos> temporary = new HashSet<>();
		for (int index = 0; index < FRAME.size(); index++) {
			var target = base.offset(FRAME.get(index));
			var mold = target.west(2);
			var stance = mold.north().above();
			server.runOnServer(minecraft -> {
				var level = minecraft.overworld();
				var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
				clearForm(level, temporary, cast);
				for (var floor : BlockPos.betweenClosed(mold.offset(-2, -1, -3), mold.offset(6, -1, 3))) {
					addForm(level, floor, temporary, cast);
				}
				for (var pos : BlockPos.betweenClosed(mold.offset(-2, 0, -3), mold.offset(6, 0, 3))) {
					int x = pos.getX() - mold.getX();
					if (pos.getZ() != mold.getZ() || (x != 0 && x != 2 && x != 4)) {
						addForm(level, pos, temporary, cast);
					}
				}
				level.setBlockAndUpdate(mold.east(4), Blocks.LAVA.defaultBlockState());
				temporary.add(mold.east(4));
				temporary.add(mold);
				temporary.add(target);
				owner.teleportTo(stance.getX() + 0.5, stance.getY(), stance.getZ() + 0.5);
			});
			ctx.waitFor(client -> client.player.blockPosition().equals(stance));
			Files.writeString(status.resolveSibling("casting-cell-" + index), line(mold));
			if (index == 0) Files.writeString(status, "ready");
			await(ctx, status, "cast-confirmed-" + index, 1200);
			server.runOnServer(minecraft -> {
				var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
				var level = minecraft.overworld();
				if (!level.getBlockState(target).is(Blocks.OBSIDIAN)
						|| level.getBlockState(mold.east(4)).is(Blocks.LAVA)
						|| owner.getInventory().countItem(Items.WATER_BUCKET) != 1
						|| owner.getInventory().countItem(Items.LAVA_BUCKET) != 0
						|| owner.getHealth() != owner.getMaxHealth() || owner.isCreative()) {
					throw new AssertionError("Expected an obsidian block cast from the reserved source and reuse of the single bucket");
				}
			});
			cast.add(target);
		}
		var opening = base.above();
		var approach = opening.west(3);
		var dogId = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			clearForm(level, temporary, cast);
			for (var support : BlockPos.betweenClosed(base.offset(-5, 0, -2), base.offset(3, 0, 3))) {
				if (!cast.contains(support)) level.setBlockAndUpdate(support, Blocks.STONE.defaultBlockState());
			}
			for (var pos : BlockPos.betweenClosed(opening.offset(-4, 0, 0), opening.offset(0, 2, 1))) {
				if (!cast.contains(pos)) level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
			}
			owner.teleportTo(approach.getX() + 0.5, approach.getY(), approach.getZ() + 0.5);
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setPos(approach.getX() + 0.5, approach.getY(), approach.getZ() + 1.5);
			level.addFreshEntity(dog);
			return dog.getUUID();
		});
		ctx.waitFor(client -> client.player.blockPosition().equals(approach));
		Files.writeString(status.resolveSibling("casting-companion"), dogId.toString());
		Files.writeString(status.resolveSibling("casting-final-opening"), line(opening));
		await(ctx, status, "cast-frame-lit", 600);
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			if (cast.size() != FRAME.size() || !cast.stream().allMatch(pos -> level.getBlockState(pos).is(Blocks.OBSIDIAN))
					|| !level.getBlockState(opening).is(Blocks.NETHER_PORTAL)) {
				throw new AssertionError("Expected the full native cast frame and its lit portal");
			}
		});
		ctx.takeScreenshot("expedition-survival-cast-portal-lit");
		Files.writeString(status.resolveSibling("cast-approved-crossing"), "true");
		await(ctx, status, "finished", 1000);
		server.runOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			if (!owner.level().dimension().equals(Level.NETHER) || !owner.isAlive() || owner.isCreative()
					|| owner.getInventory().countItem(Items.WATER_BUCKET) != 1
					|| !(owner.level().getEntity(dogId) instanceof MushroomYorkieEntity dog)
					|| !dog.isAlive() || !dog.belongsTo(owner)) {
				throw new AssertionError("Expected the Survival player, bucket and original living dog in the Nether");
			}
		});
		ctx.takeScreenshot("expedition-survival-cast-portal-nether");
		System.out.println("Native ten-block single-bucket frame and paired Nether crossing passed");
	}

	static boolean runRoundTripIfRequested(String stage, ClientGameTestContext context, TestWorldBuilder builder,
			Path status, AtomicReference<UUID> originalDog) {
		if (!"portal-cast".equals(stage) || !"1".equals(System.getenv("MUSHROOM_EXPEDITION_CAST_ROUND_TRIP"))) return false;
		try {
			runRoundTrip(context, builder, status, originalDog);
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
		return true;
	}

	private static void runRoundTrip(ClientGameTestContext ctx, TestWorldBuilder builder, Path status,
			AtomicReference<UUID> originalDog) throws IOException {
		if (!"1".equals(System.getenv("MUSHROOM_EXPEDITION_OPEN_BANK"))) {
			throw new AssertionError("The cast round trip requires the open-bank fixture");
		}
		TestWorldSave save;
		UUID ownerId;
		OpenBankStart start;
		var lavaReplay = new AtomicReference<ExpeditionPortalReturnLava>();
		try (var world = builder.create()) {
			world.getClientWorld().waitForChunksRender();
			save = world.getWorldSave();
			ownerId = ctx.computeOnClient(client -> client.player.getUUID());
			var server = world.getServer();
			MushroomInvariantMonitor.install(server, ownerId, originalDog::get, status.getParent());
			server.runOnServer(minecraft -> {
				var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
				if (owner.isCreative() || owner.isSpectator() || !owner.getInventory().isEmpty()
						|| minecraft.getWorldData().getDifficulty() != Difficulty.NORMAL
						|| minecraft.getWorldData().isAllowCommands()) {
					throw new AssertionError("Expected an empty Normal Survival player with commands disabled");
				}
				System.out.printf("Expedition Survival ready: seed=%s world=%s owner=%s%n",
						minecraft.overworld().getSeed(), minecraft.getWorldData().getLevelName(), ownerId);
			});
			ExpeditionTickRate.apply(server, status);
			start = runOpenBank(ctx, server, ownerId, status, true, originalDog::set, lavaReplay::set);
		}
		try (var reopened = save.open()) {
			reopened.getClientWorld().waitForChunksRender();
			// NT8scO: rendering can finish while the same dog is walking back (6.57 to
			// 5.94 blocks in two ticks). Allow one second to regroup after a reload.
			for (int tick = 0; tick < 20; tick++) {
				if (reopened.getServer().computeOnServer(minecraft -> {
					var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
					return owner.level().getEntity(start.dogId()) instanceof MushroomYorkieEntity dog
							&& dog.distanceToSqr(owner) <= 36;
				})) break;
				ctx.waitTicks(1);
			}
			verifyOpenBankArrival(reopened.getServer(), ownerId, start, Level.OVERWORLD, true);
			if (lavaReplay.get() != null) lavaReplay.get().verifyReunion(reopened.getServer());
			System.out.printf("Native cast portal round trip reopened: dog=%s owner=%s%n", start.dogId(), ownerId);
		}
	}

	private static OpenBankStart runOpenBank(ClientGameTestContext ctx, TestServerContext server, UUID ownerId,
			Path status, boolean roundTrip, Consumer<UUID> watchCompanion) throws IOException {
		return runOpenBank(ctx, server, ownerId, status, roundTrip, watchCompanion, ignored -> {});
	}

	private static OpenBankStart runOpenBank(ClientGameTestContext ctx, TestServerContext server, UUID ownerId,
			Path status, boolean roundTrip, Consumer<UUID> watchCompanion,
			Consumer<ExpeditionPortalReturnLava> verifyOnReopen) throws IOException {
		boolean matStay = "1".equals(System.getenv("MUSHROOM_EXPEDITION_MAT_STAY"));
		boolean cleanup = "1".equals(System.getenv("MUSHROOM_EXPEDITION_CAST_CLEANUP"));
		if (roundTrip && (matStay || cleanup)) {
			throw new AssertionError("Select a fresh open-bank cast for the round trip");
		}
		var station = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			var origin = owner.blockPosition().above(35).immutable();
			prepareOpenBankTerrain(level, origin);
			for (int i = 0; i < 3; i++) owner.getInventory().add(new ItemStack(Items.COBBLESTONE, 64));
			owner.getInventory().add(new ItemStack(Items.WATER_BUCKET));
			owner.getInventory().add(new ItemStack(Items.STONE_PICKAXE));
			owner.getInventory().add(new ItemStack(Items.FLINT));
			owner.getInventory().add(new ItemStack(Items.IRON_INGOT));
			if (matStay) {
				level.setBlockAndUpdate(origin.offset(-2, 0, 2), ModBlocks.CAMP_MAT.defaultBlockState());
				owner.getInventory().add(new ItemStack(ModItems.FIELD_GUIDE));
				owner.getInventory().add(new ItemStack(Items.COOKED_BEEF, 2));
			}
			if (cleanup) {
				for (var cell : FRAME) {
					level.setBlockAndUpdate(origin.offset(0, cell.getY(), -cell.getZ()), Blocks.OBSIDIAN.defaultBlockState());
				}
				for (int column = 0; column < 2; column++) {
					for (int height = 0; height <= 4; height++) {
						level.setBlockAndUpdate(origin.offset(1, height, -column), Blocks.DIRT.defaultBlockState());
						if (height > 0 && height < 4) {
							level.setBlockAndUpdate(origin.offset(0, height, -column), Blocks.DIRT.defaultBlockState());
						}
					}
				}
			}
			level.setDayTime(200);
			var start = cleanup ? origin.offset(1, 0, 7) : origin;
			owner.teleportTo(start.getX() + 0.5, start.getY(), start.getZ() + 0.5);
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			if (roundTrip) {
				dog.setHarness(true);
				dog.setItemSlot(EquipmentSlot.BODY, new ItemStack(ModItems.PADDED_VEST));
			}
			dog.setPos(start.getX() + 1.5, start.getY(), start.getZ() + 0.5);
			level.addFreshEntity(dog);
			return new OpenBankStart(origin, dog.getUUID());
		});
		var origin = station.origin();
		var dogId = station.dogId();
		watchCompanion.accept(dogId);
		var start = cleanup ? origin.offset(1, 0, 7) : origin;
		ctx.waitFor(client -> client.player.blockPosition().equals(start));
		Files.writeString(status.resolveSibling("casting-companion"), dogId.toString());
		if (matStay) {
			Files.writeString(status.resolveSibling("camp-stay-mat"), line(origin.offset(-2, 0, 2)));
		}
		if (cleanup) Files.writeString(status.resolveSibling("cast-cleanup-origin"), line(origin));
		Files.writeString(status, "ready");
		if (matStay) {
			verifyMatStay(ctx, server, ownerId, status, origin, dogId);
			return station;
		}
		if (roundTrip) {
			await(ctx, status, "cast-nether-arrived", 24_000);
			verifyOpenBankArrival(server, ownerId, station, Level.NETHER, true);
			String mode = System.getenv("MUSHROOM_EXPEDITION_CAST_RETURN_LAVA");
			var lava = mode == null ? null : new ExpeditionPortalReturnLava(ownerId, dogId);
			if (lava != null) lava.stage(ctx, server);
			Files.writeString(status.resolveSibling("native-cast-nether-arrived"), dogId.toString());
			if ("refusal".equals(mode) || "retreat".equals(mode)) {
				lava.verifyRefusal(ctx, server, status, "retreat".equals(mode));
				verifyOnReopen.accept(lava);
			} else if ("force-crossing".equals(mode)) {
				await(ctx, status, "cast-lava-crossed", 600);
				lava.rejectForcedCrossing(server, status);
			}
		}
		await(ctx, status, "finished", roundTrip ? 4_000 : 24_000);
		verifyOpenBankArrival(server, ownerId, station, roundTrip ? Level.OVERWORLD : Level.NETHER, roundTrip);
		if (roundTrip) {
			System.out.printf("Native cast portal round trip passed: dog=%s owner=%s%n", dogId, ownerId);
		} else {
			System.out.println("NATIVE_DRY_BANK_PORTAL_PASS");
			System.out.println("NATIVE_STONE_PICKAXE_PORTAL_PASS");
		}
		ctx.takeScreenshot("expedition-survival-dry-bank-cast");
		return station;
	}

	private static void verifyOpenBankArrival(TestServerContext server, UUID ownerId, OpenBankStart station,
			ResourceKey<Level> dimension, boolean equipped) {
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			var origin = station.origin();
			int obsidian = 0;
			int portal = 0;
			for (var tile : BlockPos.betweenClosed(origin.offset(-14, 0, -14), origin.offset(14, 5, 14))) {
				if (level.getBlockState(tile).is(Blocks.OBSIDIAN)) obsidian++;
				if (level.getBlockState(tile).is(Blocks.NETHER_PORTAL)) portal++;
			}
			var inventory = owner.getInventory();
			boolean usedStonePickaxe = inventory.contains(stack -> stack.is(Items.STONE_PICKAXE) && stack.getDamageValue() > 0);
			if (obsidian != FRAME.size() || portal != 6 || inventory.countItem(Items.WATER_BUCKET) != 1
					|| !usedStonePickaxe || inventory.countItem(Items.IRON_PICKAXE) != 0
					|| owner.getHealth() < 14 || owner.isCreative() || !owner.level().dimension().equals(dimension)
					|| !(owner.level().getEntity(station.dogId()) instanceof MushroomYorkieEntity dog)
					|| dog.getHealth() < 9 || !dog.belongsTo(owner)
					|| (equipped && (!dog.hasHarness() || !dog.hasExpeditionVest() || dog.isOrderedToSit()
							|| dog.distanceToSqr(owner) > 36))) {
				throw new AssertionError("Expected the cast portal, conserved water bucket, and original dog in "
						+ dimension.identifier() + ". Obsidian blocks: " + obsidian + ", portal blocks: " + portal);
			}
		});
	}

	private record OpenBankStart(BlockPos origin, UUID dogId) {}

	private static void verifyMatStay(ClientGameTestContext ctx, TestServerContext server, UUID ownerId,
			Path status, BlockPos origin, UUID dogId) throws IOException {
		await(ctx, status, "mat-stay-parked", 1200);
		server.runOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			if (!(owner.level().getEntity(dogId) instanceof MushroomYorkieEntity dog) || !dog.belongsTo(owner)
					|| !dog.isOrderedToSit() || dog.isMushroomSleeping() || dog.getHealth() < 9
				|| dog.distanceToSqr(Vec3.atBottomCenterOf(origin.offset(-2, 0, 2))) > 1.6 * 1.6
					|| dog.distanceToSqr(owner) < 36) {
				throw new AssertionError("The original Mushroom did not stay on the marked mat while the owner was away");
			}
		});
		Files.writeString(status.resolveSibling("native-mat-stay"), dogId.toString());
		await(ctx, status, "finished", 800);
		server.runOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			if (!(owner.level().getEntity(dogId) instanceof MushroomYorkieEntity dog) || !dog.belongsTo(owner)
					|| dog.isOrderedToSit() || dog.getHealth() < 9 || dog.distanceToSqr(owner) > 25) {
				throw new AssertionError("The original Mushroom did not rejoin the owner after retracing the mat route");
			}
		});
		System.out.println("NATIVE_DRY_BANK_MAT_STAY_AND_RECALL_PASS");
	}

	private static void addForm(ServerLevel level, BlockPos pos, Set<BlockPos> temporary, Set<BlockPos> cast) {
		if (cast.contains(pos)) return;
		level.setBlockAndUpdate(pos, Blocks.STONE.defaultBlockState());
		temporary.add(pos.immutable());
	}

	private static void clearForm(ServerLevel level, Set<BlockPos> temporary, Set<BlockPos> cast) {
		for (var pos : temporary) {
			if (!cast.contains(pos)) level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		temporary.clear();
	}

	private static void await(ClientGameTestContext ctx, Path status, String wanted, int limit) throws IOException {
		Path report = status.getParent();
		boolean liveView = Files.isRegularFile(report.resolve("live-view-enabled"));
		for (int ticks = 0; ticks < limit; ticks += 4) {
			String result = Files.readString(status);
			if (wanted.equals(result)) return;
			if ("failed".equals(result)) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(ctx, report);
			ctx.waitTicks(4);
		}
		ctx.takeScreenshot("expedition-survival-cast-portal-failure");
		throw new AssertionError("Native casting controller did not reach " + wanted);
	}

	private static String line(BlockPos pos) {
		return pos.getX() + "," + pos.getY() + "," + pos.getZ();
	}
}
