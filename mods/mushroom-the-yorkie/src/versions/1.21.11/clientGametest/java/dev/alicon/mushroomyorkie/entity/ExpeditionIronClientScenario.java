package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.function.BiPredicate;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.tags.ItemTags;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

final class ExpeditionIronClientScenario {
	private ExpeditionIronClientScenario() {
	}

	static void runPreparedGather(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || !start.starterGatherRung()) {
			throw new AssertionError("Gathering requires its closed prepared save");
		}
		awaitPreparedGoal(context, server, ownerId, status, recovery, 2200,
				"Expedition native prepared gathering passed: " + start.id, (owner, dog) -> {
			var inventory = owner.getInventory();
			if (start != ExpeditionBenchmarkStart.WOOD) {
				return inventory.countItem(Items.COBBLESTONE) >= 3
						&& owner.getStats().getValue(Stats.BLOCK_MINED.get(Blocks.STONE)) >= 3;
			}
			int logs = 0;
			for (int slot = 0; slot < inventory.getContainerSize(); slot++) {
				var stack = inventory.getItem(slot);
				if (stack.is(ItemTags.LOGS)) logs += stack.getCount();
			}
			return logs >= 3;
		});
	}

	static void runPreparedField(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || !start.ironFieldRung()) {
			throw new AssertionError("The iron field rung requires its closed prepared save");
		}
		var savedBed = recovery.campaign().getAsJsonObject("camp").getAsJsonArray("bed");
		var bed = Vec3.atBottomCenterOf(new BlockPos(savedBed.get(0).getAsInt(), savedBed.get(1).getAsInt(), savedBed.get(2).getAsInt()));
		awaitPreparedGoal(context, server, ownerId, status, recovery, 2200,
				"Expedition native prepared iron field passed: " + start.id, (owner, dog) ->
					start == ExpeditionBenchmarkStart.RETURN_IRON
						? owner.getInventory().countItem(Items.RAW_IRON) == 3
							&& owner.position().distanceTo(bed) <= 3.5 && dog.position().distanceTo(bed) <= 6
						: owner.getInventory().countItem(Items.WATER_BUCKET) == 1
							&& owner.getInventory().countItem(Items.BUCKET) == 0);
	}

	static void runPreparedVein(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || !start.ironVeinRung()) {
			throw new AssertionError("The iron vein rung requires its closed prepared save");
		}
		awaitPreparedGoal(context, server, ownerId, status, recovery, 2200,
				"Expedition native prepared iron vein passed: " + start.id, (owner, dog) -> {
			int mined = owner.getStats().getValue(Stats.BLOCK_MINED.get(Blocks.IRON_ORE));
			return start == ExpeditionBenchmarkStart.FIND_IRON
					? mined == 0 && owner.pick(4.15, 1.0F, false) instanceof BlockHitResult hit
						&& hit.getType() == HitResult.Type.BLOCK && owner.level().getBlockState(hit.getBlockPos()).is(Blocks.IRON_ORE)
					: mined >= 3 && owner.getInventory().countItem(Items.RAW_IRON) == 3;
		});
	}

	static void runPreparedCraft(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || start.recipe == null) {
			throw new AssertionError("The crafting rung requires its closed prepared recipe save");
		}
		var recipe = start.recipe;
		var request = new JsonObject();
		request.addProperty("item", recipe.resultId());
		request.addProperty("count", recipe.count());
		if (recipe.table()) request.add("table", recovery.campaign().getAsJsonObject("camp").get("table"));
		Files.writeString(status.resolveSibling("prepared-recipe.json"), request.toString());
		awaitPreparedGoal(context, server, ownerId, status, recovery, 1200,
				"Expedition native prepared crafting passed: " + start.id, (owner, dog) ->
					owner.getInventory().countItem(recipe.result()) == recipe.count() && start.crafted(owner) == recipe.count());
	}

	static void runPreparedSmelt(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery) throws IOException {
		var table = recovery.campaign().getAsJsonObject("camp").getAsJsonArray("table");
		var furnace = new BlockPos(table.get(0).getAsInt() + 1, table.get(1).getAsInt(), table.get(2).getAsInt());
		context.waitFor(client -> client.level.getBlockState(furnace).is(Blocks.FURNACE)
				&& client.player.getInventory().countItem(Items.RAW_IRON) == 3
				&& client.player.getInventory().countItem(Items.WHITE_BED) == 1);
		Files.writeString(status.resolveSibling("prepared-smelt-furnace.json"), "[" + furnace.toShortString() + "]");
		awaitPreparedGoal(context, server, ownerId, status, recovery, 2200,
				"Expedition native prepared iron smelt passed: three ingots", (owner, dog) ->
					owner.level().getBlockState(furnace).is(Blocks.FURNACE)
						&& owner.getInventory().countItem(Items.IRON_INGOT) == 3
						&& owner.getInventory().countItem(Items.RAW_IRON) == 0);
	}

	private static void awaitPreparedGoal(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery, int maxTicks, String proof,
			BiPredicate<ServerPlayer, MushroomYorkieEntity> passes) throws IOException {
		var label = recovery.benchmarkStart().id;
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		for (int tick = 0; tick < maxTicks; tick += 5) {
			String state = Files.readString(status);
			if ("finished".equals(state)) {
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var animal = recovery.dog() == null ? null : owner.level().getEntity(recovery.dog());
					var dog = animal instanceof MushroomYorkieEntity mushroom ? mushroom : null;
					if (!owner.isAlive() || !recovery.benchmarkStart().beforeAdoption()
								&& (dog == null || !dog.isAlive() || !dog.isOwnedBy(owner))
							|| !passes.test(owner, dog)) {
						throw new AssertionError("Expected the " + label + " goal and the same living Mushroom");
					}
				});
				context.takeScreenshot("expedition-survival-" + label);
				System.out.println(proof);
				return;
			}
			if ("failed".equals(state)) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		throw new AssertionError("The prepared rung did not finish: " + label);
	}

	static void runCareReturn(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var fixture = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var entrance = owner.blockPosition().above(16);
			var bed = entrance.west(9);
			var step = entrance.east().below();
			var landing = entrance.east(2).below(2);
			for (BlockPos pos : BlockPos.betweenClosed(entrance.offset(-12, -3, -4), entrance.offset(7, 3, 4))) {
				int ground = entrance.getY() - 1 - Math.clamp(pos.getX() - entrance.getX(), 0, 2);
				level.setBlockAndUpdate(pos, (pos.getY() <= ground ? Blocks.STONE : Blocks.AIR).defaultBlockState());
			}
			var state = Blocks.RED_BED.defaultBlockState().setValue(BedBlock.FACING, Direction.WEST);
			level.setBlockAndUpdate(bed, state.setValue(BedBlock.PART, BedPart.FOOT));
			level.setBlockAndUpdate(bed.west(), state.setValue(BedBlock.PART, BedPart.HEAD));
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.setDayTime(2_000);
			var playerPos = Vec3.atBottomCenterOf(landing);
			owner.teleportTo(playerPos.x, playerPos.y, playerPos.z);
			owner.getInventory().add(new ItemStack(Items.STONE_PICKAXE));
			owner.getInventory().add(new ItemStack(Items.COOKED_MUTTON));
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setHealth(7);
			dog.setNoAi(true);
			dog.setPos(Vec3.atBottomCenterOf(landing.south(2)));
			level.addFreshEntity(dog);
			return new CareFixture(bed, entrance, step, landing, dog.getUUID(), dog.getId());
		});
		context.waitFor(client -> client.player.onGround() && client.player.blockPosition().equals(fixture.landing())
				&& client.player.getInventory().contains(stack -> stack.is(Items.COOKED_MUTTON))
				&& client.level.getEntity(fixture.runtimeId()) instanceof MushroomYorkieEntity);
		Files.writeString(status.resolveSibling("quarry-care-fixture"),
				"{\"dog\":\"%s\",\"bed\":[%s],\"stairs\":[[%s],[%s]],\"landing\":[%s]}".formatted(fixture.dog(),
						fixture.bed().toShortString(), fixture.entrance().toShortString(),
						fixture.step().toShortString(), fixture.landing().toShortString()));
		Files.writeString(status, "ready");
		try {
			for (int tick = 0; tick < 1_200; tick += 2) {
				boolean finished = "finished".equals(Files.readString(status));
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					if (!(minecraft.overworld().getEntity(fixture.dog()) instanceof MushroomYorkieEntity dog)
							|| !dog.isAlive() || !dog.isOwnedBy(owner)) throw new AssertionError("The original quarry dog is missing");
					boolean fed = dog.getHealth() > 7 && !owner.getInventory().contains(stack -> stack.is(Items.COOKED_MUTTON));
					if (fed && dog.isNoAi()) dog.setNoAi(false);
					if (finished && (!fed || !owner.isAlive() || owner.distanceTo(dog) > 6
							|| Vec3.atBottomCenterOf(fixture.bed()).distanceTo(owner.position()) > 4.5)) {
						throw new AssertionError("Expected the meal to heal the original dog and both to reach the bed");
					}
				});
				if (finished) {
					context.takeScreenshot("expedition-survival-quarry-care");
					System.out.printf("Expedition native quarry care passed: fed original dog=%s and returned to bed%n", fixture.dog());
					return;
				}
				if ("failed".equals(Files.readString(status))) break;
				context.waitTicks(2);
			}
			throw new AssertionError("The native quarry care return did not finish");
		} catch (AssertionError failure) {
			context.takeScreenshot("expedition-survival-quarry-care-failure");
			throw failure;
		}
	}

	static void runWakeReturn(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		boolean midAscent = "1".equals(System.getenv("MUSHROOM_EXPEDITION_QUARRY_WAKE_MID_ASCENT"));
		int depth = midAscent ? 10 : 3;
		var fixture = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var entrance = owner.blockPosition().above(16);
			var landing = entrance.east(depth).below(depth);
			int shelterStart = midAscent ? 4 : 3;
			int eastWall = depth + 5;
			for (BlockPos pos : BlockPos.betweenClosed(entrance.offset(-6, -depth - 1, -4), entrance.offset(eastWall, 4, 4))) {
				int east = pos.getX() - entrance.getX();
				int ground = entrance.getY() - 1 - Math.clamp(east, 0, depth);
				boolean shelter = east >= shelterStart && (east == eastWall || Math.abs(pos.getZ() - entrance.getZ()) == 4
						|| pos.getY() == ground + 4);
				level.setBlockAndUpdate(pos, (pos.getY() <= ground || shelter ? Blocks.STONE : Blocks.AIR).defaultBlockState());
			}
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.setDayTime(15_000);
			var playerPos = Vec3.atBottomCenterOf(landing);
			owner.teleportTo(playerPos.x, playerPos.y, playerPos.z);
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			var dogStart = midAscent ? entrance.east(4).below(4).south() : landing.east(2);
			dog.setPos(Vec3.atBottomCenterOf(dogStart));
			level.addFreshEntity(dog);
			return new WakeFixture(entrance, landing, dog.getUUID(), dog.getId());
		});
		context.waitFor(client -> client.player.onGround() && client.player.blockPosition().equals(fixture.landing())
				&& client.level.getEntity(fixture.runtimeId()) instanceof MushroomYorkieEntity dog && dog.isCurledUpSleeping());
		var entrance = fixture.entrance();
		String stairs = IntStream.range(0, depth)
				.mapToObj(i -> "[" + entrance.east(i).below(i).toShortString() + "]").collect(Collectors.joining(","));
		if (midAscent && !server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var dog = (MushroomYorkieEntity) minecraft.overworld().getEntity(fixture.dog());
			return dog != null && dog.distanceTo(owner) > 8 && dog.isCurledUpSleeping();
		})) {
			throw new AssertionError("The mid-ascent dog must start asleep outside the wake search at the bottom");
		}
		Files.writeString(status.resolveSibling("quarry-wake-fixture"),
				"{\"dog\":\"%s\",\"stairs\":[%s]}".formatted(fixture.dog(), stairs));
		Files.writeString(status, "ready");
		for (int tick = 0; tick < 600; tick += 2) {
			String result = Files.readString(status);
			if ("finished".equals(result)) {
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					if (!(minecraft.overworld().getEntity(fixture.dog()) instanceof MushroomYorkieEntity dog)
							|| !dog.isAlive() || !dog.isOwnedBy(owner) || dog.isOrderedToSit()
							|| dog.isCurledUpSleeping() || dog.nightWakeTicks <= 0 || !owner.isAlive()
							|| Math.min(owner.getY(), dog.getY()) < entrance.getY() || owner.distanceTo(dog) > 6) {
						throw new AssertionError("Expected the native wake cue to bring the original dog above the quarry");
					}
				});
				context.takeScreenshot("expedition-survival-quarry-wake");
				System.out.printf("Expedition native quarry wake passed: original dog=%s climbed out alive%n", fixture.dog());
				return;
			}
			if ("failed".equals(result)) break;
			context.waitTicks(2);
		}
		context.takeScreenshot("expedition-survival-quarry-wake-failure");
		throw new AssertionError("The native quarry wake did not finish");
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		boolean copperStair = "1".equals(System.getenv("MUSHROOM_EXPEDITION_QUARRY_COPPER"));
		var fixture = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var start = owner.blockPosition().above(12);
			for (BlockPos pos : BlockPos.betweenClosed(start.offset(-5, -1, -4), start.offset(0, -1, 4))) {
				level.setBlockAndUpdate(pos, Blocks.STONE.defaultBlockState());
			}
			for (BlockPos pos : BlockPos.betweenClosed(start.offset(-5, 0, -4), start.offset(4, 3, 4))) {
				level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
			}
			for (BlockPos pos : BlockPos.betweenClosed(start.east().below(2), start.east().above())) {
				level.setBlockAndUpdate(pos, Blocks.STONE.defaultBlockState());
			}
			level.setBlockAndUpdate(start.east().above(), Blocks.LEAF_LITTER.defaultBlockState());
			// The pocket is beside the stair. The lookahead beyond the stair
			// sees open air, so the controller must stay over the checked floor.
			for (BlockPos pos : BlockPos.betweenClosed(start.offset(1, -2, -4), start.offset(6, -2, 5))) {
				if (!(pos.getZ() == start.getZ() && pos.getX() >= start.getX() + 2)) {
					level.setBlockAndUpdate(pos, Blocks.STONE.defaultBlockState());
				}
			}
			var copper = copperStair ? List.of(start.east(), start.east().below()) : List.<BlockPos>of();
			for (BlockPos pos : copper) level.setBlockAndUpdate(pos, Blocks.COPPER_ORE.defaultBlockState());
			// Keep the ore away from the open edge so a random drop cannot bounce into the void.
			var ores = List.of(start.offset(1, -1, 2), start.offset(1, 0, 2), start.offset(1, 1, 2),
					start.offset(2, -1, 2), start.offset(2, 0, 2), start.offset(3, -1, 2), start.offset(3, 0, 2));
			for (BlockPos ore : ores) level.setBlockAndUpdate(ore, Blocks.IRON_ORE.defaultBlockState());
			level.setDayTime(1_000);
			owner.teleportTo(start.getX() + 0.69, start.getY(), start.getZ() + 0.5);
			owner.getInventory().add(new ItemStack(Items.STONE_PICKAXE));
			owner.getInventory().add(new ItemStack(Items.FURNACE));
			owner.getInventory().add(new ItemStack(Items.OAK_PLANKS, 16));
			owner.getInventory().add(new ItemStack(Items.STICK, 2));
			owner.getInventory().add(new ItemStack(Items.COAL, 2));
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setPos(Vec3.atBottomCenterOf(start.west(3)));
			dog.setMushroomOrderedToSit(true);
			level.addFreshEntity(dog);
			return new Fixture(start, ores, copper, dog.getUUID(), dog.getId());
		});
		context.waitFor(client -> client.player.blockPosition().equals(fixture.start())
				&& client.player.getInventory().contains(stack -> stack.is(Items.STONE_PICKAXE))
				&& client.level.getEntity(fixture.runtimeId()) instanceof MushroomYorkieEntity);
		var bed = fixture.start().west(5);
		Files.writeString(status.resolveSibling("quarry-iron-fixture"),
				"{\"dog\":\"%s\",\"bed\":[%d,%d,%d]}".formatted(fixture.dogId(), bed.getX(), bed.getY(), bed.getZ()));
		Files.writeString(status, "ready");
		boolean descended = false;
		for (int tick = 0; tick < 3_600; tick += 5) {
			String result = Files.readString(status);
			descended |= server.computeOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId).getY() < fixture.start().getY());
			if ("finished".equals(result)) {
				if (!descended) throw new AssertionError("The native player never descended below camp");
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var inventory = owner.getInventory();
					var level = minecraft.overworld();
					var dog = (MushroomYorkieEntity) level.getEntity(fixture.dogId());
					if (!owner.isAlive() || owner.getY() < fixture.start().getY()
							|| !inventory.contains(stack -> stack.is(Items.IRON_PICKAXE))
							|| !inventory.contains(stack -> stack.is(Items.BUCKET))
							|| !owner.getOffhandItem().is(Items.SHIELD)
							|| !fixture.ores().stream().allMatch(pos -> level.getBlockState(pos).isAir())
							|| !fixture.copper().stream().allMatch(pos -> level.getBlockState(pos).isAir())
							|| dog == null || !dog.isAlive() || !dog.isOwnedBy(owner)
							|| !dog.isOrderedToSit() || !dog.blockPosition().equals(fixture.start().west(3))) {
						throw new AssertionError("Expected all iron earned and the owner and original dog safe at camp");
					}
				});
				context.takeScreenshot("expedition-survival-quarry-iron");
				System.out.println("Expedition native quarry iron passed: grounded descent, seven mined and smelted ore, original dog at camp");
				return;
			}
			if ("failed".equals(result)) break;
			context.waitTicks(5);
		}
		throw new AssertionError("The controller did not complete the native quarry iron replay");
	}

	private record Fixture(BlockPos start, List<BlockPos> ores, List<BlockPos> copper, UUID dogId, int runtimeId) {
	}

	private record WakeFixture(BlockPos entrance, BlockPos landing, UUID dog, int runtimeId) {
	}

	private record CareFixture(BlockPos bed, BlockPos entrance, BlockPos step, BlockPos landing, UUID dog, int runtimeId) {
	}
}
