package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.item.ModItems;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.stats.Stats;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.DoorBlock;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.level.block.state.properties.DoubleBlockHalf;
import net.minecraft.world.level.entity.EntityTypeTest;
import net.minecraft.world.level.gamerules.GameRules;

final class ExpeditionShelterClientScenario {
	private ExpeditionShelterClientScenario() {
	}

	static void runPreparedAdoption(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			ExpeditionSaveRecovery recovery) throws IOException {
		if (recovery == null || recovery.benchmarkStart() != ExpeditionBenchmarkStart.ADOPT) {
			throw new AssertionError("Adoption requires its prepared pre-adoption save");
		}
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		for (int tick = 0; tick < 4000; tick += 5) {
			String state = Files.readString(status);
			if ("finished".equals(state)) {
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var inventory = owner.getInventory();
					var stats = owner.getStats();
					var dogs = minecraft.overworld().getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class),
							dog -> dog.isAlive() && dog.belongsTo(owner));
					int meals = inventory.countItem(Items.MUTTON) + inventory.countItem(Items.COOKED_MUTTON);
					int eaten = stats.getValue(Stats.ITEM_USED.get(Items.MUTTON))
							+ stats.getValue(Stats.ITEM_USED.get(Items.COOKED_MUTTON));
					if (!owner.isAlive() || dogs.size() != 1 || inventory.countItem(ModItems.FIELD_GUIDE) == 0
							|| meals != 8 || eaten != 0) {
						throw new AssertionError("Expected one adopted Mushroom, his Field Guide, and one meal fed to him");
					}
				});
				context.takeScreenshot("expedition-survival-prepared-adoption");
				System.out.println("Expedition native prepared adoption passed: Mushroom adopted and fed");
				return;
			}
			if ("failed".equals(state)) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		throw new AssertionError("The prepared adoption rung did not finish");
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		BlockPos door = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var entry = owner.blockPosition().above(6);
			for (BlockPos pos : BlockPos.betweenClosed(entry.offset(-6, -1, -3), entry.offset(5, -1, 3))) {
				level.setBlockAndUpdate(pos, Blocks.OAK_PLANKS.defaultBlockState());
			}
			for (BlockPos pos : BlockPos.betweenClosed(entry.offset(-6, 0, -3), entry.offset(5, 4, 3))) {
				level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
			}
			for (int x = 0; x <= 4; x++) {
				for (int z = -2; z <= 2; z++) {
					level.setBlockAndUpdate(entry.offset(x, 3, z), Blocks.OAK_PLANKS.defaultBlockState());
					if (x > 0 && x < 4 && Math.abs(z) < 2 || x == 0 && z == 0) continue;
					for (int y = 0; y < 3; y++) {
						level.setBlockAndUpdate(entry.offset(x, y, z), Blocks.OAK_PLANKS.defaultBlockState());
					}
				}
			}
			var gate = Blocks.OAK_DOOR.defaultBlockState().setValue(DoorBlock.FACING, Direction.EAST);
			level.setBlock(entry, gate.setValue(DoorBlock.HALF, DoubleBlockHalf.LOWER), Block.UPDATE_CLIENTS);
			level.setBlock(entry.above(), gate.setValue(DoorBlock.HALF, DoubleBlockHalf.UPPER), Block.UPDATE_CLIENTS);
			var bed = Blocks.RED_BED.defaultBlockState().setValue(BedBlock.FACING, Direction.EAST);
			level.setBlock(entry.east(2), bed.setValue(BedBlock.PART, BedPart.FOOT), Block.UPDATE_CLIENTS);
			level.setBlock(entry.east(3), bed.setValue(BedBlock.PART, BedPart.HEAD), Block.UPDATE_CLIENTS);
			owner.teleportTo(entry.getX() - 3.5, entry.getY(), entry.getZ() + 0.5);
			level.setDayTime(13_300);
			return entry;
		});
		context.waitFor(client -> client.player.blockPosition().equals(door.west(4))
				&& client.level.getBlockState(door).is(Blocks.OAK_DOOR));
		Files.writeString(status, "ready");
		boolean sleptInside = false;
		for (int tick = 0; tick < 1_000; tick += 5) {
			String result = ExpeditionClientLifecycle.fixtureStatus(context, status);
			sleptInside |= server.computeOnServer(minecraft -> {
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				return owner.isSleeping() && owner.blockPosition().getX() > door.getX()
						&& !minecraft.overworld().getBlockState(door).getValue(DoorBlock.OPEN);
			});
			if ("finished".equals(result)) {
				if (!sleptInside) throw new AssertionError("Expected native sleep inside the closed shelter");
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var dogs = minecraft.overworld().getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class),
							dog -> dog.isAlive() && dog.belongsTo(owner));
					if (owner.isSleeping() || minecraft.overworld().getDayTime() < 24_000 || dogs.size() != 1
							|| !owner.getInventory().contains(stack -> stack.is(ModItems.FIELD_GUIDE))) {
						throw new AssertionError("Expected a living adopted dog and guide after sleeping at the sheltered bed");
					}
					System.out.printf("Expedition sheltered adoption passed: dog=%s owner=%s%n", dogs.getFirst().getUUID(), ownerId);
				});
				context.takeScreenshot("expedition-survival-sheltered-adoption");
				return;
			}
			if ("failed".equals(result)) break;
			context.waitTicks(5);
		}
		throw new AssertionError("The sheltered Java adoption did not finish");
	}

	static void runDugoutNight(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status)
			throws IOException {
		var surface = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			BlockPos center = owner.blockPosition().above(8);
			for (BlockPos pos : BlockPos.betweenClosed(center.offset(-7, -5, -7), center.offset(7, -1, 7))) {
				// A dirt shaft in stone gives the scout a choice of work without opening the roof.
				boolean wall = pos.getY() == center.getY() - 3
						&& (pos.getX() != center.getX() || pos.getZ() != center.getZ());
				level.setBlockAndUpdate(pos, (wall ? Blocks.STONE : Blocks.DIRT).defaultBlockState());
			}
			for (BlockPos pos : BlockPos.betweenClosed(center.offset(-7, 0, -7), center.offset(7, 5, 7))) {
				level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
			}
			owner.teleportTo(center.getX() + 0.5, center.getY(), center.getZ() + 0.5);
			owner.getInventory().setItem(0, new ItemStack(Items.IRON_SHOVEL));
			owner.getInventory().setItem(1, new ItemStack(Items.DIRT, 8));
			owner.getInventory().setItem(2, new ItemStack(Items.WOODEN_PICKAXE));
			level.setDayTime(22_000);
			return center;
		});
		context.waitFor(client -> client.player.blockPosition().equals(surface)
				&& client.level.getBlockState(surface.below()).is(Blocks.DIRT));
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		long closedAt = -1;
		int gathered = 0;
		for (int tick = 0; tick < 3_200; tick += 5) {
			var observed = server.computeOnServer(minecraft -> {
				var level = minecraft.overworld();
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				return new DugoutWitness(level.getDayTime(), owner.blockPosition(), owner.isAlive(),
						owner.onGround(), level.getBlockState(surface.below()).is(Blocks.DIRT),
						owner.getInventory().countItem(Items.COBBLESTONE));
			});
			boolean covered = observed.roofClosed() && observed.position().equals(surface.below(3));
			if (covered && closedAt < 0) closedAt = observed.time();
			if (covered && observed.time() < 24_000) gathered = observed.cobblestone();
			if (closedAt >= 0 && observed.time() < 24_000 && (!covered || !observed.alive())) {
				throw new AssertionError("The dugout opened or the owner left before dawn");
			}
			String result = Files.readString(status);
			if ("finished".equals(result)) {
				if (closedAt < 0 || 24_000 - closedAt < 1_000 || observed.time() < 24_000
						|| observed.position().getY() < surface.getY() || !observed.alive() || !observed.grounded()) {
					throw new AssertionError("Expected a closed dugout through dawn and a safe surface exit");
				}
				if (gathered < 3) throw new AssertionError("Expected stone for a pick before dawn, gathered " + gathered);
				System.out.printf("Expedition native dugout night passed: capTick=%d dawn=24000 exitTick=%d cobblestone=%d%n",
						closedAt, observed.time(), gathered);
				context.takeScreenshot("expedition-survival-dugout-night");
				return;
			}
			if ("failed".equals(result)) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		throw new AssertionError("The native dugout night did not finish");
	}

	private record DugoutWitness(long time, BlockPos position, boolean alive, boolean grounded, boolean roofClosed,
			int cobblestone) {
	}

	static void runFieldSleep(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		if ("1".equals(System.getenv("MUSHROOM_EXPEDITION_ENDERMAN_APPROACH"))) {
			ExpeditionEndermanApproach.run(context, server, ownerId, status);
			return;
		}
		boolean garden = "1".equals(System.getenv("MUSHROOM_EXPEDITION_FIELD_GARDEN"));
		var fixture = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var site = owner.blockPosition().above(6);
			for (BlockPos pos : BlockPos.betweenClosed(site.offset(-4, -1, -4), site.offset(4, -1, 4))) {
				level.setBlockAndUpdate(pos, Blocks.STONE.defaultBlockState());
			}
			for (BlockPos pos : BlockPos.betweenClosed(site.offset(-4, 0, -4), site.offset(4, 3, 4))) {
				level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
			}
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.setDayTime(1_000);
			level.setBlockAndUpdate(site.west(2), Blocks.CRAFTING_TABLE.defaultBlockState());
			owner.teleportTo(site.getX() + 0.5, site.getY(), site.getZ() + 0.5);
			owner.getInventory().add(new ItemStack(Items.WHITE_WOOL, 3));
			owner.getInventory().add(new ItemStack(Items.OAK_PLANKS, 3));
			if (garden) {
				// vwPcrh walked past young potatoes on the bank with an empty pack.
				for (var crop : new BlockPos[]{site.north(2), site.north(2).west()}) {
					level.setBlockAndUpdate(crop.below(), Blocks.FARMLAND.defaultBlockState());
					level.setBlockAndUpdate(crop, Blocks.POTATOES.defaultBlockState());
				}
			} else {
				level.addFreshEntity(new ItemEntity(level, site.getX() + 0.5, site.getY(), site.getZ() + 3.5,
						new ItemStack(Items.PORKCHOP, 2)));
			}
			var dog = ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED);
			dog.claimFor(owner);
			dog.setPos(site.getX() + 3.5, site.getY(), site.getZ() + 0.5);
			level.addFreshEntity(dog);
			return new FieldSleepFixture(site, dog.getUUID());
		});
		context.waitFor(client -> client.player.blockPosition().equals(fixture.site())
				&& client.player.getInventory().contains(stack -> stack.is(Items.WHITE_WOOL)));
		Files.writeString(status.resolveSibling("field-sleep-dog"), fixture.dog().toString());
		Files.writeString(status, "ready");
		boolean advancedToDusk = false;
		boolean sleptOnPlacedBed = false;
		try {
			for (int tick = 0; tick < 1_000; tick += 5) {
				String result = ExpeditionClientLifecycle.fixtureStatus(context, status);
				if (!advancedToDusk && "field-bed-crafted".equals(result)) {
					server.runOnServer(minecraft -> {
						var owner = minecraft.getPlayerList().getPlayer(ownerId);
						if (!owner.getInventory().contains(stack -> stack.is(Items.WHITE_BED))
								|| owner.getStats().getValue(Stats.ITEM_CRAFTED.get(Items.WHITE_BED)) != 1) {
							throw new AssertionError("Expected a spare bed crafted through the native table");
						}
						if (garden) {
							int gathered = owner.getStats().getValue(Stats.ITEM_PICKED_UP.get(Items.POTATO));
							if (owner.getStats().getValue(Stats.BLOCK_MINED.get(Blocks.POTATOES)) != 2
									|| gathered < 2 || owner.getInventory().countItem(Items.POTATO) != gathered) {
								throw new AssertionError("Expected a native harvest and pickup of both young potatoes");
							}
							System.out.printf("Expedition native garden passed: potatoes=%d owner=%s%n", gathered, ownerId);
						} else if (owner.getInventory().countItem(Items.PORKCHOP) != 2
								|| owner.getStats().getValue(Stats.ITEM_PICKED_UP.get(Items.PORKCHOP)) != 2) {
							throw new AssertionError("Expected two field rations picked up through native movement");
						}
						minecraft.overworld().setDayTime(13_300);
					});
					context.waitFor(client -> client.level.getDayTime() % 24_000 >= 13_300);
					Files.writeString(status.resolveSibling("field-bed-clock"), "dusk");
					advancedToDusk = true;
				}
				sleptOnPlacedBed |= server.computeOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					return owner.isSleeping() && owner.getSleepingPos()
							.filter(pos -> pos.closerThan(fixture.site(), 5))
							.filter(pos -> owner.level().getBlockState(pos).is(Blocks.WHITE_BED)).isPresent();
				});
				if ("finished".equals(result)) {
					if (!sleptOnPlacedBed) throw new AssertionError("Expected native sleep on the carried bed after placement");
					server.runOnServer(minecraft -> {
						var owner = minecraft.getPlayerList().getPlayer(ownerId);
						var dogs = minecraft.overworld().getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class),
								dog -> dog.isAlive() && dog.belongsTo(owner));
						if (!owner.isAlive() || owner.isSleeping() || owner.level().getDayTime() < 24_000
								|| owner.getStats().getValue(Stats.ITEM_USED.get(Items.WHITE_BED)) != 1
								|| owner.getInventory().countItem(Items.WHITE_BED) != 1
								|| dogs.size() != 1 || !dogs.getFirst().getUUID().equals(fixture.dog())) {
							throw new AssertionError("Expected dawn with the original living Mushroom and the repacked spare bed");
						}
					});
					context.takeScreenshot("expedition-survival-field-sleep");
					System.out.printf("Expedition native field sleep passed: dog=%s owner=%s%n", fixture.dog(), ownerId);
					return;
				}
				if ("failed".equals(result)) break;
				context.waitTicks(5);
			}
			throw new AssertionError("The native spare-bed sleep did not reach dawn");
		} catch (AssertionError failure) {
			context.takeScreenshot("expedition-survival-field-sleep-failure");
			throw failure;
		}
	}

	private record FieldSleepFixture(BlockPos site, UUID dog) {
	}
}
