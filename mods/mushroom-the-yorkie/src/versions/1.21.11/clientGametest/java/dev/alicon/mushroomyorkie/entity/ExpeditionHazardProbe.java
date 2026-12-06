package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Difficulty;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;

/** Disposable basins for verifying tick-driven reflexes with no controller sending moves. */
final class ExpeditionHazardProbe {
	private ExpeditionHazardProbe() {}

	static void run(ClientGameTestContext context, Path status) {
		try (var world = context.worldBuilder().adjustSettings(settings -> {
			settings.setDifficulty(Difficulty.NORMAL);
			settings.setAllowCommands(false);
		}).create()) {
			world.getClientWorld().waitForChunksRender();
			var server = world.getServer();
			var ownerId = context.computeOnClient(client -> client.player.getUUID());
			var origin = server.computeOnServer(mc -> {
				var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
				return owner.blockPosition().atY(170);
			});
			server.runOnServer(mc -> {
				var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
				basin(owner, origin, Blocks.WATER, 6);
				basin(owner, origin.east(7), Blocks.AIR, 1);
				basin(owner, origin.east(14), Blocks.AIR, 1);
				teleport(owner, origin);
				owner.setAirSupply(195);
			});
			context.waitFor(client -> client.player.isUnderWater() && client.player.getAirSupply() < 200);
			float health = context.computeOnClient(client -> client.player.getHealth());
			context.waitFor(client -> client.player.getY() >= origin.getY() + 2);
			if (context.computeOnClient(client -> client.player.getAirSupply()) <= 120) {
				throw new AssertionError("The reflex waited for the old 120-air threshold before ascending");
			}
			context.waitFor(client -> !client.player.isUnderWater() && client.player.getAirSupply() >= 260
					&& client.player.getY() >= origin.getY() + 4);
			if (context.computeOnClient(client -> client.player.getHealth()) != health) {
				throw new AssertionError("The owner took damage before surfacing");
			}
			System.out.println("Native hazard reflex | surfaced from six blocks without drowning");

			startHazard(server, ownerId, origin.east(7), Blocks.LAVA);
			context.waitFor(client -> client.player.isInLava());
			context.waitFor(client -> !client.player.isInLava()
					&& !client.player.blockPosition().equals(origin.east(7)));
			System.out.println("Native hazard reflex | jumped out of lava");

			startHazard(server, ownerId, origin.east(14), Blocks.FIRE);
			context.waitFor(client -> client.player.isOnFire());
			context.waitFor(client -> client.player.isInWater() && !client.player.isOnFire());
			System.out.println("Native hazard reflex | stepped out of fire into water");
			if ("1".equals(System.getenv("MUSHROOM_EXPEDITION_AMYGDALA_PROBE"))) {
				probePressure(context, server, ownerId, origin.east(21), status.resolveSibling("native-reflexes.jsonl"));
			}
			Files.writeString(status, "finished");
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}

	private static void probePressure(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			BlockPos center, Path trace) throws IOException {
		var weakThreat = prepareThreat(server, ownerId, center, 3);
		context.waitTicks(10);
		server.runOnServer(mc -> mc.getPlayerList().getPlayer(ownerId).setHealth(5));
		context.waitFor(client -> client.player.getHealth() <= 5 && client.player.getX() < center.getX(), 40);
		verifyReflex(trace, "flight", weakThreat);
		System.out.println("Native combat pressure reflex | fled a close threat at low health");
		server.runOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			owner.level().getEntity(weakThreat).discard();
			owner.setHealth(20);
		});
		context.waitTicks(65);
		BlockPos next = center.east(7);
		var threat = prepareThreat(server, ownerId, next, 2);
		context.waitFor(client -> client.level.getEntity(threat) instanceof LivingEntity enemy
				&& client.player.isWithinEntityInteractionRange(enemy, 0) && client.player.hasLineOfSight(enemy), 60);
		server.runOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			var enemy = (LivingEntity) owner.level().getEntity(threat);
			enemy.setHealth(enemy.getMaxHealth());
			enemy.invulnerableTime = 0;
			owner.setHealth(16);
		});
		context.waitTicks(30);
		verifyReflex(trace, "fight", threat);
		if (!server.computeOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			var enemy = owner.level().getEntity(threat);
			return enemy instanceof LivingEntity living && living.getHealth() < living.getMaxHealth();
		})) throw new AssertionError("The native fight did not damage the reachable threat");
		System.out.println("Native combat pressure reflex | fought a reachable threat while healthy");
	}

	private static void verifyReflex(Path trace, String response, int target) throws IOException {
		for (String line : Files.readAllLines(trace)) {
			var row = JsonParser.parseString(line).getAsJsonObject();
			if ("amygdala".equals(row.get("by").getAsString())
					&& response.equals(row.get("action").getAsString()) && row.get("target").getAsInt() == target) return;
		}
		throw new AssertionError("The native amygdala did not record " + response + " for the test threat");
	}

	private static int prepareThreat(TestServerContext server, UUID ownerId, BlockPos center, int distance) {
		return server.computeOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			basin(owner, center, Blocks.AIR, 1);
			for (int x = 3; x <= distance; x++) {
				owner.level().setBlockAndUpdate(center.east(x).below(), Blocks.STONE.defaultBlockState());
			}
			owner.clearFire();
			owner.level().setDayTime(18_000);
			owner.getFoodData().setFoodLevel(16);
			teleport(owner, center);
			var threat = Objects.requireNonNull(EntityType.ZOMBIE.create(owner.level(), EntitySpawnReason.TRIGGERED));
			threat.setNoAi(true);
			threat.setPos(center.getX() + distance + 0.5, center.getY(), center.getZ() + 0.5);
			owner.level().addFreshEntity(threat);
			return threat.getId();
		});
	}

	private static void startHazard(TestServerContext server, UUID ownerId, BlockPos target, Block hazard) {
		server.runOnServer(mc -> {
			var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
			owner.clearFire();
			owner.level().setBlockAndUpdate(target, hazard.defaultBlockState());
			if (hazard == Blocks.FIRE) owner.level().setBlockAndUpdate(target.east(), Blocks.WATER.defaultBlockState());
			teleport(owner, target);
		});
	}

	private static void teleport(ServerPlayer owner, BlockPos target) {
		owner.teleportTo(owner.level(), target.getX() + 0.5, target.getY(), target.getZ() + 0.5,
				Set.of(), 0, 0, false);
	}

	private static void basin(ServerPlayer owner, BlockPos center, Block hazard, int depth) {
		var level = owner.level();
		for (var pos : BlockPos.betweenClosed(center.offset(-2, -1, -2), center.offset(2, depth + 2, 2))) {
			boolean bottom = pos.getY() == center.getY() - 1;
			boolean fill = pos.getY() < center.getY() + depth
					&& Math.abs(pos.getX() - center.getX()) <= (depth > 1 ? 1 : 0)
					&& Math.abs(pos.getZ() - center.getZ()) <= (depth > 1 ? 1 : 0);
			boolean wall = depth > 1 && pos.getY() < center.getY() + depth && !fill;
			level.setBlockAndUpdate(pos, (bottom || wall ? Blocks.STONE : fill ? hazard : Blocks.AIR).defaultBlockState());
		}
	}
}
