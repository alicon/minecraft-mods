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
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.gamerules.GameRules;

final class ExpeditionCrossingCheck {
	private ExpeditionCrossingCheck() {}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			AtomicReference<UUID> original, Path status) throws IOException {
		boolean sail = "boat".equals(System.getenv("MUSHROOM_CROSSING_CHECK"));
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		int span = sail ? 16 : 7;
		var origin = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var start = owner.blockPosition().above(24);
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.setDayTime(1_000);
			for (var p : BlockPos.betweenClosed(start.offset(-6, -3, -8), start.offset(span + 7, -1, 8))) {
				level.setBlockAndUpdate(p, Blocks.STONE.defaultBlockState());
			}
			for (var p : BlockPos.betweenClosed(start.offset(1, -2, -7), start.offset(span, -1, 7))) {
				level.setBlockAndUpdate(p, Blocks.WATER.defaultBlockState());
			}
			owner.teleportTo(start.getX() + 0.5, start.getY(), start.getZ() + 0.5);
			if (sail) {
				owner.getInventory().add(new ItemStack(Items.OAK_PLANKS, 5));
				owner.getInventory().add(new ItemStack(Items.CRAFTING_TABLE));
			}
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setPos(start.getX() - 1.5, start.getY(), start.getZ() + 0.5);
			if (!level.addFreshEntity(dog)) throw new AssertionError("Could not stage Mushroom");
			original.set(dog.getUUID());
			return start;
		});
		context.waitTicks(30);
		var fixture = new JsonObject();
		fixture.addProperty("dog", original.get().toString());
		var coordinates = new JsonArray();
		coordinates.add(origin.getX() + span + 4);
		coordinates.add(origin.getY());
		coordinates.add(origin.getZ());
		fixture.add("goal", coordinates);
		Files.writeString(status.resolveSibling("crossing.json"), fixture.toString());
		Files.writeString(status, "ready");
		boolean crew = false;
		for (int tick = 0; tick < 2400; tick += 2) {
			ExpeditionBoatView.sample(context, status);
			String state = Files.readString(status).strip();
			if ("failed".equals(state)) throw new AssertionError("Crossing controller stopped");
			boolean together = server.computeOnServer(minecraft -> {
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				var dog = minecraft.overworld().getEntity(original.get());
				if (!(dog instanceof MushroomYorkieEntity pet) || pet.getHealth() != pet.getMaxHealth()
						|| owner.getHealth() != owner.getMaxHealth()) throw new AssertionError("Unsafe crossing");
				if ("finished".equals(state) && (owner.isPassenger() || dog.isPassenger() || owner.isInWater()
						|| dog.isInWater() || dog.distanceTo(owner) > 6 || dog.blockPosition().getX() <= origin.getX() + span
						|| owner.blockPosition().getX() <= origin.getX() + span
						|| sail && !owner.getInventory().contains(stack -> stack.is(Items.OAK_BOAT)))) {
					throw new AssertionError("Missing crew or boat on dry land");
				}
				return owner.isPassenger() && owner.getVehicle() == dog.getVehicle()
						&& owner.getVehicle().getControllingPassenger() == owner;
			});
			crew |= together;
			if ("finished".equals(state)) {
				if (sail != crew) throw new AssertionError("Unexpected passenger evidence");
				System.out.printf("Expedition crossing passed: crew=%s dog=%s%n", crew, original.get());
				return;
			}
			if (liveView && tick % 10 == 0) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(2);
		}
		throw new AssertionError("Crossing timed out");
	}
}
