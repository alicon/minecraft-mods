package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.gamerules.GameRules;

final class ExpeditionRidgeTraversalScenario {
	private static final int LENGTH = 16;
	private static final int HALF_WIDTH = 30;
	private static final int HEIGHT = 13;

	private ExpeditionRidgeTraversalScenario() {}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			AtomicReference<UUID> original, Path status, boolean tunnel) throws IOException {
		if (!tunnel && System.getenv("MUSHROOM_CROSSING_CHECK") != null) {
			ExpeditionCrossingCheck.run(context, server, ownerId, original, status);
			return;
		}
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		int width = tunnel ? HALF_WIDTH : 2;
		BlockPos entrance = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var ridge = owner.blockPosition().above(24);
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.setDayTime(1_000);
			for (var floor : BlockPos.betweenClosed(ridge.offset(-8, -1, -width - 3),
					ridge.offset(LENGTH + 7, -1, width + 3))) {
				level.setBlockAndUpdate(floor, Blocks.STONE.defaultBlockState());
			}
			for (var block : BlockPos.betweenClosed(ridge.offset(0, 0, -width),
					ridge.offset(LENGTH - 1, HEIGHT - 1, width))) {
				level.setBlockAndUpdate(block, Blocks.STONE.defaultBlockState());
			}
			if (tunnel) fillOreSeam(level, ridge);
			var start = ridge.west(4);
			owner.teleportTo(start.getX() + 0.5, start.getY(), start.getZ() + 0.5);
			owner.getInventory().add(new ItemStack(Items.DIAMOND_PICKAXE));
			owner.getInventory().add(new ItemStack(Items.STICK, 8));
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setPos(start.getX() - 1.5, start.getY(), start.getZ() + 0.5);
			if (!level.addFreshEntity(dog)) throw new AssertionError("Could not stage Mushroom at the ridge");
			original.set(dog.getUUID());
			return ridge.immutable();
		});
		context.waitTicks(30);
		BlockPos goal = entrance.east(LENGTH + 4);
		var fixture = new JsonObject();
		fixture.addProperty("dog", original.get().toString());
		fixture.addProperty("ridge", true);
		var coordinates = new JsonArray();
		coordinates.add(goal.getX());
		coordinates.add(goal.getY());
		coordinates.add(goal.getZ());
		fixture.add("goal", coordinates);
		Files.writeString(status.resolveSibling("path-handoff-fixture.json"), fixture.toString());
		Files.writeString(status, "ready");
		for (int tick = 0; tick < 2_400; tick += 5) {
			String state = Files.readString(status).strip();
			if ("failed".equals(state)) throw new AssertionError("The ridge controller stopped before reaching the exit");
			if ("finished".equals(state)) {
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var level = owner.level();
					if (!owner.blockPosition().equals(goal) || owner.getHealth() != owner.getMaxHealth()
							|| !(level.getEntity(original.get()) instanceof MushroomYorkieEntity dog)
							|| dog.getHealth() != dog.getMaxHealth() || dog.distanceTo(owner) > 6) {
						throw new AssertionError("The player and the original Mushroom did not finish the ridge safely");
					}
					if (tunnel) {
						assertTunnel(owner, entrance, original.get());
					} else {
						for (var block : BlockPos.betweenClosed(entrance.offset(0, 0, -width),
								entrance.offset(LENGTH - 1, 1, width))) {
							if (!level.getBlockState(block).is(Blocks.STONE)) {
								throw new AssertionError("The shorter dry detour should leave the ridge intact at " + block);
							}
						}
						System.out.printf("Expedition ridge detour passed: stone intact dog=%s%n", original.get());
					}
				});
				return;
			}
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		throw new AssertionError("The native ridge route exceeded its time allowance");
	}

	private static void fillOreSeam(ServerLevel level, BlockPos ridge) {
		// Keep ore in the direct seam. The controller can still choose the
		// longer dry route or tunnel somewhere else if it estimates a lower cost.
		for (int side : new int[] {-2, -1, 1, 2}) {
			for (var block : BlockPos.betweenClosed(ridge.offset(0, 0, side),
					ridge.offset(LENGTH - 1, 1, side))) {
				level.setBlockAndUpdate(block, Blocks.OBSIDIAN.defaultBlockState());
			}
		}
		for (int step = 0; step < LENGTH; step++) {
			BlockPos seam = ridge.east(step);
			level.setBlockAndUpdate(seam.above(2), Blocks.OBSIDIAN.defaultBlockState());
			level.setBlockAndUpdate(seam.below(), Blocks.OBSIDIAN.defaultBlockState());
		}
		level.setBlockAndUpdate(ridge.east(1), Blocks.COAL_ORE.defaultBlockState());
		level.setBlockAndUpdate(ridge.east(3).above(), Blocks.COAL_ORE.defaultBlockState());
		level.setBlockAndUpdate(ridge.east(5), Blocks.IRON_ORE.defaultBlockState());
	}

	private static void assertTunnel(ServerPlayer owner, BlockPos entrance, UUID dog) {
		var level = owner.level();
		int lit = 0;
		for (int step = 0; step < LENGTH; step++) {
			BlockPos feet = entrance.east(step);
			for (int y = 0; y <= 1; y++) {
				BlockPos space = feet.above(y);
				var state = level.getBlockState(space);
				if (!state.getCollisionShape(level, space).isEmpty()) {
					throw new AssertionError("The direct one-by-two tunnel is incomplete at " + space);
				}
				if (state.is(Blocks.TORCH) || state.is(Blocks.WALL_TORCH)) lit++;
			}
			if (!level.getBlockState(feet.above(2)).is(Blocks.OBSIDIAN)
					|| !level.getBlockState(feet.below()).is(Blocks.OBSIDIAN)) {
				throw new AssertionError("The ridge roof and floor must stay intact");
			}
		}
		int cobble = count(owner, Items.COBBLESTONE);
		int iron = count(owner, Items.RAW_IRON);
		if (lit < 1 || cobble < 1 || iron < 1 || level.getBlockState(entrance.east(1)).is(Blocks.COAL_ORE)) {
			throw new AssertionError("The ridge requires a native torch made with mined coal and collected cobblestone and iron");
		}
		System.out.printf("Expedition ridge traversal passed: torches=%d cobble=%d iron=%d dog=%s%n", lit, cobble, iron, dog);
	}

	private static int count(ServerPlayer owner, Item item) {
		return owner.getInventory().getNonEquipmentItems().stream().filter(stack -> stack.is(item))
				.mapToInt(ItemStack::getCount).sum();
	}
}
