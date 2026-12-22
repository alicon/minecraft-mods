package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.gamerules.GameRules;

final class ExpeditionReflexCoverClientScenario {
	record Fixture(BlockPos owner, BlockPos mine, int skeleton) {}

	private ExpeditionReflexCoverClientScenario() {}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var fixture = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			var origin = owner.blockPosition().above(5);
			for (var p : BlockPos.betweenClosed(origin.offset(-4, -1, -3), origin.offset(4, -1, 3))) {
				level.setBlockAndUpdate(p, Blocks.COBBLESTONE.defaultBlockState());
			}
			for (var p : BlockPos.betweenClosed(origin.offset(-4, 0, -3), origin.offset(4, 3, 3))) {
				level.setBlockAndUpdate(p, Blocks.AIR.defaultBlockState());
			}
			var mine = origin.west(2).above();
			level.setBlockAndUpdate(mine, Blocks.STONE.defaultBlockState());
			for (var wall : BlockPos.betweenClosed(origin.offset(1, 0, -1), origin.offset(1, 2, 1))) {
				level.setBlockAndUpdate(wall, Blocks.COBBLESTONE.defaultBlockState());
			}
			owner.teleportTo(origin.getX() + 0.5, origin.getY(), origin.getZ() + 0.5);
			owner.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(Items.STONE_PICKAXE));
			var skeleton = Objects.requireNonNull(EntityType.SKELETON.create(level, EntitySpawnReason.TRIGGERED));
			skeleton.setNoAi(true);
			skeleton.setInvulnerable(true);
			skeleton.setPos(origin.getX() + 2.4, origin.getY(), origin.getZ() + 0.5);
			level.addFreshEntity(skeleton);
			return new Fixture(origin, mine, skeleton.getId());
		});
		context.waitFor(client -> {
			var skeleton = client.level.getEntity(fixture.skeleton());
			return client.player.blockPosition().equals(fixture.owner())
					&& client.player.getMainHandItem().is(Items.STONE_PICKAXE)
					&& skeleton != null && client.player.isWithinEntityInteractionRange(skeleton, 0)
					&& !client.player.hasLineOfSight(skeleton);
		});
		Files.writeString(status.resolveSibling("reflex-cover-target"),
				"%d %d %d".formatted(fixture.mine().getX(), fixture.mine().getY(), fixture.mine().getZ()));
		Files.writeString(status, "ready");
		await(context, status, "covered-mined");
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			if (!level.isEmptyBlock(fixture.mine())) throw new AssertionError("Expected the player to mine in cover");
			level.setBlockAndUpdate(fixture.mine(), Blocks.STONE.defaultBlockState());
			for (var wall : BlockPos.betweenClosed(fixture.owner().offset(1, 0, -1), fixture.owner().offset(1, 2, 1))) {
				level.setBlockAndUpdate(wall, Blocks.AIR.defaultBlockState());
			}
		});
		context.waitFor(client -> {
			var skeleton = client.level.getEntity(fixture.skeleton());
			return skeleton != null && client.player.hasLineOfSight(skeleton);
		});
		Files.writeString(status, "visible");
		await(context, status, "finished");
		server.runOnServer(minecraft -> {
			if (!minecraft.overworld().getBlockState(fixture.mine()).is(Blocks.STONE)) {
				throw new AssertionError("Defense should interrupt mining for a visible melee threat");
			}
		});
		System.out.println("Reflex visibility fixture verified both covered mining and visible defense");
	}

	static void runCreeperEvade(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status)
			throws IOException {
		var start = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			var origin = owner.blockPosition().above(7);
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			for (var pos : BlockPos.betweenClosed(origin.offset(-14, -5, -4), origin.offset(8, 3, 4))) {
				// This floor is solid in Minecraft. The conservative Rules terrain survey excludes quartz.
				// 1Ckvcr: leave enough ground to escape, but end it before the sprint runs out.
				boolean floor = pos.getY() == origin.getY() - 1 && pos.getX() >= origin.getX() - 5;
				level.setBlockAndUpdate(pos, (floor ? Blocks.QUARTZ_BLOCK : Blocks.AIR).defaultBlockState());
			}
			owner.teleportTo(origin.getX() + 0.5, origin.getY(), origin.getZ() + 0.5);
			owner.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(Items.IRON_SWORD));
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setNoAi(true);
			dog.setPos(origin.getX() - 2.5, origin.getY(), origin.getZ() + 0.5);
			level.addFreshEntity(dog);
			return new CreeperEvadeStart(origin, dog.getUUID());
		});
		context.waitFor(client -> client.player.blockPosition().equals(start.origin()));
		Files.writeString(status.resolveSibling("creeper-evade-dog"), start.dog().toString());
		Files.writeString(status, "ready");
		await(context, status, "creeper-armed");

		var targetId = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var creeper = Objects.requireNonNull(EntityType.CREEPER.create(level, EntitySpawnReason.TRIGGERED));
			var origin = start.origin();
			creeper.setPos(origin.getX() + 3.25, origin.getY(), origin.getZ() + 0.5);
			creeper.setNoAi(true);
			level.addFreshEntity(creeper);
			creeper.ignite();
			return creeper.getUUID();
		});
		for (int tick = 0; tick <= 100; tick += 2) {
			var survived = server.computeOnServer(minecraft -> {
				var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
				if (owner.getY() < start.origin().getY()) {
					throw new AssertionError("The creeper escape ran off the ledge at " + owner.position());
				}
				if (!owner.isAlive() || owner.getHealth() < 18) {
					throw new AssertionError("The player did not preserve the escape from the ignited creeper");
				}
				var creeper = minecraft.overworld().getEntity(targetId);
				return (creeper == null || !creeper.isAlive()) && owner.getX() < start.origin().getX() - 3;
			});
			if (survived && tick >= 44) {
				Files.writeString(status.resolveSibling("creeper-evade-verified"), "survived");
				await(context, status, "finished");
				System.out.println("Expedition native live creeper evade passed");
				return;
			}
			context.waitTicks(2);
		}
		throw new AssertionError("The player did not put distance between itself and the ignited creeper");
	}

	private record CreeperEvadeStart(BlockPos origin, UUID dog) {}

	static void runRanged(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var center = server.computeOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			var level = minecraft.overworld();
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.setDayTime(18_000);
			var origin = owner.blockPosition().above(8);
			for (var pos : BlockPos.betweenClosed(origin.offset(-5, -1, -4), origin.offset(14, 3, 4))) {
				level.setBlockAndUpdate(pos, (pos.getY() < origin.getY() ? Blocks.STONE : Blocks.AIR).defaultBlockState());
			}
			owner.teleportTo(origin.getX() + 0.5, origin.getY(), origin.getZ() + 0.5);
			owner.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(Items.IRON_SWORD));
			return origin;
		});
		context.waitFor(client -> client.player.blockPosition().equals(center)
				&& client.player.getMainHandItem().is(Items.IRON_SWORD));
		Files.writeString(status, "ready");
		await(context, status, "ranged-armed");
		var targetId = server.computeOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			var level = minecraft.overworld();
			var skeleton = Objects.requireNonNull(EntityType.SKELETON.create(level, EntitySpawnReason.TRIGGERED));
			skeleton.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(Items.BOW));
			skeleton.setPos(center.getX() + 9.5, center.getY(), center.getZ() + 0.5);
			if (!level.addFreshEntity(skeleton) || !owner.hasLineOfSight(skeleton)) {
				throw new AssertionError("Could not set up the visible archer");
			}
			skeleton.setTarget(owner);
			return skeleton.getUUID();
		});
		for (int tick = 0; tick <= 200; tick += 2) {
			var result = server.computeOnServer(minecraft -> {
				var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
				var archer = minecraft.overworld().getEntity(targetId);
				if (owner.getHealth() <= 10) throw new AssertionError("The archer reduced player health to ten or less");
				if (archer == null || !archer.isAlive()) return "defeated";
				return owner.hasLineOfSight(archer) ? null : "out-of-sight";
			});
			if (result != null) {
				Files.writeString(status.resolveSibling("ranged-combat-proof"), result + System.lineSeparator());
				await(context, status, "finished");
				System.out.println("Native ranged commitment verified: " + result + " at tick " + tick);
				return;
			}
			context.waitTicks(2);
		}
		throw new AssertionError("The ranged threat still had sight after ten seconds");
	}

	private static void await(ClientGameTestContext context, Path status, String expected) throws IOException {
		for (int elapsed = 0; elapsed < 1_200; elapsed += 2) {
			String state = ExpeditionClientLifecycle.fixtureStatus(context, status);
			if (expected.equals(state)) return;
			if ("failed".equals(state)) throw new AssertionError("The controller failed the visibility fixture");
			context.waitTicks(2);
		}
		throw new AssertionError("Timed out waiting for " + expected);
	}
}
