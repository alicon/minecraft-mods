package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonParser;
import dev.alicon.mushroomyorkie.item.ModItems;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.NetherPortalBlock;
import net.minecraft.world.level.block.entity.ChestBlockEntity;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

final class ExpeditionPortalClientScenario {
	private static final int DISTANT_FORTRESS_OFFSET = 40;

	private ExpeditionPortalClientScenario() {
	}

	static void prepareRungFortress(ServerLevel nether, BlockPos exit, ExpeditionBenchmarkStart start) {
		boolean scout = start == ExpeditionBenchmarkStart.FORTRESS_SCOUT;
		if (scout) prepareFortressAccess(nether, exit);
		prepareFortressRoom(nether, scout ? exit.south(DISTANT_FORTRESS_OFFSET) : exit);
	}

	static void runPreparedFortress(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || !start.fortressRung()) {
			throw new AssertionError("The fortress rung needs its closed prepared save");
		}
		boolean hunt = start == ExpeditionBenchmarkStart.FORTRESS_HUNT;
		var landing = server.computeOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId).blockPosition());
		var opening = landing.north(3);
		var fixture = new Fixture(opening, landing, null, opening.south(13), recovery.dog(), -1, null);
		List<UUID> blazes = new ArrayList<>();
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		for (int tick = 0; tick < 12_000; tick += 5) {
			String state = Files.readString(status);
			if ("finished".equals(state)) {
				BlockPos witness = null;
				if (!hunt) {
					var xyz = JsonParser.parseString(Files.readString(status.resolveSibling("fortress-found.json"))).getAsJsonArray();
					witness = new BlockPos(xyz.get(0).getAsInt(), xyz.get(1).getAsInt(), xyz.get(2).getAsInt());
				}
				var target = witness;
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var level = owner.level();
					boolean goal = hunt ? owner.getInventory().countItem(Items.BLAZE_ROD) > 0
							&& owner.getStats().getValue(Stats.ENTITY_KILLED.get(EntityType.BLAZE)) > 0
							: owner.blockPosition().distSqr(target) <= 21 * 21
								&& (level.getBlockState(target).is(Blocks.NETHER_BRICKS)
									|| level.getBlockState(target).is(Blocks.NETHER_BRICK_FENCE));
					if (!goal || !owner.isAlive() || level.dimension() != Level.NETHER
							|| !validDog(owner, level.getEntity(recovery.dog()), true)) {
						throw new AssertionError("Expected the fortress goal with the same living equipped Mushroom");
					}
				});
				context.takeScreenshot("expedition-survival-" + start.id);
				System.out.println("Expedition native prepared fortress passed: " + start.id);
				return;
			}
			if ("failed".equals(state)) break;
			if (hunt) stageBlaze(server, ownerId, fixture, blazes);
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		throw new AssertionError("The prepared fortress rung did not finish");
	}

	static void runPreparedRung(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || !start.portalRung() && start != ExpeditionBenchmarkStart.NETHER_RETURN) {
			throw new AssertionError("The Nether portal rung requires its closed prepared save");
		}
		boolean cross = start == ExpeditionBenchmarkStart.PORTAL_CROSS;
		var opening = server.computeOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId).blockPosition().north(3));
		Files.writeString(status.resolveSibling("portal-companion"), recovery.dog().toString());
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		for (int tick = 0; tick < 1600; tick += 5) {
			String state = Files.readString(status);
			if ("finished".equals(state)) {
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var level = owner.level();
					boolean goal = start == ExpeditionBenchmarkStart.NETHER_RETURN
							? level.dimension() == Level.OVERWORLD
								&& owner.getInventory().countItem(Items.BLAZE_ROD) >= ExpeditionSurvivalVictory.STRONGHOLD_EYES / 2
							: cross ? level.dimension() == Level.NETHER
							: level.dimension() == Level.OVERWORLD
								&& level.getBlockState(opening).is(Blocks.NETHER_PORTAL)
								&& level.getEntity(recovery.dog()) instanceof MushroomYorkieEntity dog
								&& ExpeditionCampaignCheckpoint.readyForNether(owner, dog)
								&& owner.getStats().getValue(Stats.ITEM_USED.get(Items.FLINT_AND_STEEL)) > 0;
					if (!goal || !owner.isAlive() || !validDog(owner, level.getEntity(recovery.dog()), true)) {
						throw new AssertionError("Expected the portal goal and the same living equipped Mushroom");
					}
				});
				ExpeditionClientLifecycle.captureGoal(context, cross ? Level.NETHER : Level.OVERWORLD, start.id);
				System.out.println("Expedition native prepared Nether portal passed: " + start.id);
				return;
			}
			if ("failed".equals(state)) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		throw new AssertionError("The prepared Nether portal rung did not finish");
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status, boolean blazeHunt,
			boolean distantFortress, AtomicReference<UUID> watchedDog) throws IOException {
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		boolean prebuilt = !blazeHunt && "prebuilt".equals(System.getenv("MUSHROOM_EXPEDITION_PORTAL_LADDER"));
		int fortressOffset = distantFortress ? DISTANT_FORTRESS_OFFSET : 0;
		var fixture = server.computeOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			var home = minecraft.overworld();
			var nether = Objects.requireNonNull(minecraft.getLevel(Level.NETHER));
			var origin = owner.blockPosition().above(6);
			var destination = new BlockPos(Math.floorDiv(origin.getX(), 8), origin.getY(), Math.floorDiv(origin.getZ(), 8));
			preparePortal(home, origin, false);
			preparePortal(nether, destination, true);
			var ignition = prebuilt ? Items.FLINT_AND_STEEL : Items.IRON_INGOT;
			UUID neutralPiglin = null;
			owner.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(ignition));
			if (prebuilt) {
				home.setBlockAndUpdate(origin.west().above(2), Blocks.OBSIDIAN.defaultBlockState());
				owner.getInventory().add(new ItemStack(Items.COOKED_BEEF, 2));
			}
			if (blazeHunt) {
				if (distantFortress) {
					prepareFortressAccess(nether, destination);
					var piglin = Objects.requireNonNull(EntityType.ZOMBIFIED_PIGLIN.create(nether, EntitySpawnReason.TRIGGERED));
					var neutralPosition = destination.east(2).south(9);
					piglin.setPos(neutralPosition.getX() + 0.5, neutralPosition.getY(), neutralPosition.getZ() + 0.5);
					piglin.setNoAi(true);
					piglin.setPersistenceRequired();
					nether.addFreshEntity(piglin);
					neutralPiglin = piglin.getUUID();
				}
				prepareFortressRoom(nether, destination.south(fortressOffset));
				owner.getInventory().add(new ItemStack(Items.IRON_SWORD));
				owner.getInventory().add(new ItemStack(Items.BOW));
				owner.getInventory().add(new ItemStack(Items.ARROW, 24));
				owner.getInventory().add(new ItemStack(Items.COOKED_BEEF, 8));
				owner.getInventory().add(new ItemStack(ModItems.CAMP_MAT));
				owner.setItemSlot(EquipmentSlot.CHEST, new ItemStack(Items.IRON_CHESTPLATE));
				owner.setItemSlot(EquipmentSlot.LEGS, new ItemStack(Items.IRON_LEGGINGS));
			}
			var landing = origin.south(3);
			var chestPos = landing.east(2);
			if (!prebuilt) {
				home.setBlockAndUpdate(chestPos, Blocks.CHEST.defaultBlockState());
				var chest = (ChestBlockEntity) Objects.requireNonNull(home.getBlockEntity(chestPos));
				chest.setItem(0, new ItemStack(Items.OBSIDIAN));
				chest.setItem(1, new ItemStack(Items.FLINT));
				chest.setItem(2, new ItemStack(Items.COBBLESTONE));
			}
			owner.teleportTo(landing.getX() + 0.5, landing.getY(), landing.getZ() + 0.5);
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(home, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			if (prebuilt) {
				dog.setHarness(true);
				dog.setItemSlot(EquipmentSlot.BODY, new ItemStack(ModItems.PADDED_VEST));
			}
			dog.setPos(landing.getX() + 1.5, landing.getY(), landing.getZ() + 0.5);
			home.addFreshEntity(dog);
			return new Fixture(origin, landing, chestPos, destination.south(fortressOffset + 13), dog.getUUID(), dog.getId(), neutralPiglin);
		});
		context.waitFor(client -> client.player.blockPosition().equals(fixture.landing())
				&& client.player.getMainHandItem().is(prebuilt ? Items.FLINT_AND_STEEL : Items.IRON_INGOT)
				&& client.level.getEntity(fixture.runtimeId()) instanceof MushroomYorkieEntity);
		if (prebuilt) {
			verifyPrebuiltStart(server, ownerId, fixture);
			watchedDog.set(fixture.dogId());
		}
		var companionDeath = new AtomicReference<String>();
		var unprovokedAttack = new AtomicReference<String>();
		var sawNeutralPiglin = new AtomicBoolean();
		ServerLivingEntityEvents.AFTER_DEATH.register((entity, source) -> {
			if (entity.getUUID().equals(fixture.dogId())) {
				companionDeath.set(source.getLocalizedDeathMessage(entity).getString() + " at " + entity.blockPosition());
			}
		});
		if (fixture.neutralPiglin() != null) {
			ServerLivingEntityEvents.AFTER_DAMAGE.register((entity, source, baseDamage, damage, blocked) -> {
				var attacker = source.getEntity();
				if (entity.getUUID().equals(fixture.neutralPiglin()) && attacker != null
						&& (attacker.getUUID().equals(fixture.dogId()) || attacker.getUUID().equals(ownerId))) {
					unprovokedAttack.compareAndSet(null, attacker.getName().getString());
				}
			});
		}
		Files.writeString(status.resolveSibling("portal-companion"), fixture.dogId().toString());
		Files.writeString(status, "ready");
		boolean togetherInNether = false;
		boolean enclosedReturn = false;
		var blazes = new ArrayList<UUID>();
		for (int tick = 0; tick < (blazeHunt ? 6_000 : 1_600); tick += 5) {
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			if (companionDeath.get() != null) {
				throw new AssertionError("The original Nether companion died: " + companionDeath.get());
			}
			if (unprovokedAttack.get() != null) {
				throw new AssertionError(unprovokedAttack.get() + " attacked the unprovoked zombified piglin");
			}
			String result = Files.readString(status);
			togetherInNether |= server.computeOnServer(minecraft -> {
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				return owner.level().dimension().equals(Level.NETHER)
						&& validDog(owner, owner.level().getEntity(fixture.dogId()), prebuilt);
			});
			if (!blazeHunt && !prebuilt && togetherInNether && !enclosedReturn) {
				server.runOnServer(minecraft -> {
					var home = minecraft.overworld();
					for (var wall : BlockPos.betweenClosed(fixture.origin().offset(-1, 0, 1), fixture.origin().offset(2, 2, 1))) {
						home.setBlockAndUpdate(wall, Blocks.STONE.defaultBlockState());
					}
				});
				enclosedReturn = true;
			}
			if (blazeHunt && togetherInNether) {
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var neutralPosition = fixture.blazeRoom().north(DISTANT_FORTRESS_OFFSET + 4).east(2);
					if (fixture.neutralPiglin() != null && owner.level().dimension().equals(Level.NETHER)
							&& owner.blockPosition().closerThan(neutralPosition, 16)) {
						var nether = minecraft.getLevel(Level.NETHER);
						if (nether.getEntity(fixture.neutralPiglin()) instanceof LivingEntity piglin && piglin.isAlive()) {
							sawNeutralPiglin.set(true);
						}
					}
					if (owner.level().dimension().equals(Level.NETHER)
							&& minecraft.overworld().getEntity(fixture.dogId()) instanceof MushroomYorkieEntity dog
							&& dog.isOrderedToSit()) {
						throw new AssertionError("Mushroom crossed back to the Overworld while seated at " + dog.blockPosition());
					}
				});
				stageBlaze(server, ownerId, fixture, blazes);
			}
			if ("finished".equals(result)) {
				if (!togetherInNether) throw new AssertionError("The original dog never reached the Nether with its owner");
				if (distantFortress && !sawNeutralPiglin.get()) {
					throw new AssertionError("The distant fortress route did not exercise the unprovoked zombified piglin encounter");
				}
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var home = minecraft.overworld();
					boolean usedIgniter = owner.getInventory().contains(stack -> stack.is(Items.FLINT_AND_STEEL) && stack.isDamaged());
					boolean earnedSupplies = prebuilt ? owner.getStats().getValue(Stats.ITEM_USED.get(Items.FLINT_AND_STEEL)) > 0
							: home.getBlockEntity(fixture.chest()) instanceof ChestBlockEntity chest
									&& chest.getItem(0).isEmpty() && chest.getItem(1).isEmpty()
									&& chest.getItem(2).is(Items.COBBLESTONE);
					if (!owner.level().dimension().equals(Level.OVERWORLD)
							|| !validDog(owner, home.getEntity(fixture.dogId()), prebuilt)
							|| !home.getBlockState(fixture.origin().west().above(2)).is(Blocks.OBSIDIAN)
							|| !home.getBlockState(fixture.origin()).is(Blocks.NETHER_PORTAL)
							|| !usedIgniter || !earnedSupplies) {
						throw new AssertionError(prebuilt ? "Expected the player-lit prebuilt frame and the same equipped living dog back home"
								: "Expected the repaired, lit frame and the same living dog and owner back home");
					}
						var dog = (MushroomYorkieEntity) home.getEntity(fixture.dogId());
						if (!blazeHunt && (dog.isInWall() || (!prebuilt && dog.getHealth() != dog.getMaxHealth()))) {
							throw new AssertionError("The portal return put Mushroom inside geometry at " + dog.position());
						}
						if (blazeHunt) {
							if (blazes.isEmpty() || owner.getStats().getValue(Stats.ENTITY_KILLED.get(EntityType.BLAZE)) == 0
							|| owner.getStats().getValue(Stats.ITEM_CRAFTED.get(Items.BLAZE_POWDER)) < 2
							|| owner.getInventory().countItem(Items.BLAZE_POWDER) < 2 || dog.isOrderedToSit()
									|| owner.getStats().getValue(Stats.ITEM_USED.get(Items.BOW)) == 0
								|| dog.expeditionCamp.anchor() == null || !dog.expeditionCamp.anchor().dimension().equals(Level.NETHER)
								|| (distantFortress && dog.expeditionCamp.anchor().pos().getZ() < fixture.blazeRoom().getZ() - 32)) {
							throw new AssertionError("Expected powder crafted from an earned blaze rod and the original dog recalled from his Nether camp");
							}
						System.out.printf("Expedition native Nether supplies passed: dog=%s powder=%d%n",
								fixture.dogId(), owner.getInventory().countItem(Items.BLAZE_POWDER));
						}
				});
				ExpeditionClientLifecycle.captureGoal(context, Level.OVERWORLD, "nether-return");
				if (prebuilt) {
					System.out.printf("Expedition ladder prebuilt portal round trip passed: dog=%s owner=%s%n", fixture.dogId(), ownerId);
				}
				System.out.printf("Expedition Nether round trip passed: dog=%s owner=%s%n", fixture.dogId(), ownerId);
				return;
			}
			if ("failed".equals(result)) break;
			context.waitTicks(5);
		}
		throw new AssertionError("The Nether portal controller did not finish the round trip");
	}

	private static void stageBlaze(TestServerContext server, UUID ownerId, Fixture fixture, List<UUID> blazes) {
		// The scenario's tick budget bounds the hunt. Keep offering one blaze at a time
		// while the player still needs a rod, since a vanilla kill can drop none.
		var spawned = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var nether = minecraft.getLevel(Level.NETHER);
			if (owner.level() != nether || owner.getInventory().countItem(Items.BLAZE_ROD) > 0
					|| !(nether.getEntity(fixture.dogId()) instanceof MushroomYorkieEntity dog) || !dog.isOrderedToSit()
					|| (!blazes.isEmpty() && nether.getEntity(blazes.getLast()) != null)) return null;
			var pos = fixture.blazeRoom();
			if (!nether.getEntitiesOfClass(ItemEntity.class, new AABB(pos).inflate(12),
					drop -> drop.getItem().is(Items.BLAZE_ROD)).isEmpty()) return null;
			var blaze = Objects.requireNonNull(EntityType.BLAZE.create(nether, EntitySpawnReason.TRIGGERED));
			blaze.setPos(pos.getX() + 0.5, pos.getY(), pos.getZ() + 0.5);
			nether.addFreshEntity(blaze);
			return blaze.getUUID();
		});
		if (spawned != null) blazes.add(spawned);
	}

	private static void prepareFortressRoom(ServerLevel level, BlockPos opening) {
		for (BlockPos pos : BlockPos.betweenClosed(opening.offset(-4, -1, 5), opening.offset(5, 3, 17))) {
			boolean boundary = pos.getX() == opening.getX() - 4 || pos.getX() == opening.getX() + 5
					|| pos.getY() == opening.getY() - 1 || pos.getY() == opening.getY() + 3
					|| pos.getZ() == opening.getZ() + 17;
			level.setBlockAndUpdate(pos, (boundary ? Blocks.NETHER_BRICKS : Blocks.AIR).defaultBlockState());
		}
	}

	private static void prepareFortressAccess(ServerLevel level, BlockPos opening) {
		for (BlockPos pos : BlockPos.betweenClosed(opening.offset(-4, -1, -5), opening.offset(5, 3, DISTANT_FORTRESS_OFFSET + 4))) {
			int x = pos.getX() - opening.getX();
			int y = pos.getY() - opening.getY();
			int z = pos.getZ() - opening.getZ();
			boolean alcove = x >= -3 && x <= -1 && z >= 21 && z <= 40;
			boolean corridor = x >= 0 && x <= 3 && z > -5;
			if (y == -1 && z >= 6) level.setBlockAndUpdate(pos, Blocks.NETHERRACK.defaultBlockState());
			if (y >= 0 && (z >= 5 || x < -3 || x > 4 || z == -5)) {
				level.setBlockAndUpdate(pos, (corridor && y < 3 || alcove && y < 2
						? Blocks.AIR : Blocks.NETHERRACK).defaultBlockState());
			}
		}
	}

	private static void verifyPrebuiltStart(TestServerContext server, UUID ownerId, Fixture fixture) {
		server.runOnServer(minecraft -> {
			var home = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			for (int x = -1; x <= 2; x++) {
				for (int y = -1; y <= 3; y++) {
					var block = home.getBlockState(fixture.origin().offset(x, y, 0));
					boolean border = x < 0 || x > 1 || y < 0 || y > 2;
					if (border ? !block.is(Blocks.OBSIDIAN) : !block.isAir()) {
						throw new AssertionError("The assisted ladder fixture must start with a complete unlit frame");
					}
				}
			}
			for (int step = 1; step <= 3; step++) {
				var pos = fixture.origin().south(step);
				if (!home.getBlockState(pos.below()).is(Blocks.COBBLESTONE) || !home.getBlockState(pos).isAir()
						|| !home.getBlockState(pos.above()).isAir()) {
					throw new AssertionError("The prebuilt portal opening must have a clear, dry approach");
				}
			}
			var igniter = owner.getMainHandItem();
			if (!owner.level().dimension().equals(Level.OVERWORLD) || !igniter.is(Items.FLINT_AND_STEEL) || igniter.isDamaged()
					|| !(home.getEntity(fixture.dogId()) instanceof MushroomYorkieEntity dog)
					|| !validDog(owner, dog, true) || dog.isOrderedToSit()) {
				throw new AssertionError("The prebuilt portal ladder requires a fresh igniter and the original equipped dog in the Overworld");
			}
			System.out.printf("Expedition ladder prebuilt portal ready: seed=%s dog=%s owner=%s%n",
					home.getSeed(), fixture.dogId(), ownerId);
		});
	}

	private static boolean validDog(ServerPlayer owner, Entity animal, boolean equipmentRequired) {
		return animal instanceof MushroomYorkieEntity dog && dog.isAlive() && dog.belongsTo(owner)
				&& (!equipmentRequired || dog.hasExpeditionVest());
	}

	static void assertStableArrivalFooting(ServerLevel level, MushroomYorkieEntity dog, BlockPos owner) {
		var gravelLanding = owner.east();
		level.setBlockAndUpdate(owner.below(), Blocks.OBSIDIAN.defaultBlockState());
		level.setBlockAndUpdate(gravelLanding.below(3), Blocks.LAVA.defaultBlockState());
		level.setBlockAndUpdate(gravelLanding.below(2), Blocks.GRAVEL.defaultBlockState());
		level.setBlockAndUpdate(gravelLanding.below(), Blocks.GRAVEL.defaultBlockState());
		var aboveLava = MushroomExpeditionFooting.findOwnerTravelLanding(level, dog, owner);
		if (!Vec3.atBottomCenterOf(owner).equals(aboveLava)) {
			throw new AssertionError("Expected the obsidian sill over unsupported gravel, got " + aboveLava);
		}
		level.setBlockAndUpdate(gravelLanding.below(3), Blocks.STONE.defaultBlockState());
		var aboveStone = MushroomExpeditionFooting.findOwnerTravelLanding(level, dog, owner);
		if (!Vec3.atBottomCenterOf(gravelLanding).equals(aboveStone)) {
			throw new AssertionError("Expected gravel with solid support to remain a landing, got " + aboveStone);
		}
	}

	private static final BlockPos PORTAL_PAD_MIN = new BlockPos(-3, -1, -5);
	private static final BlockPos PORTAL_CLEARANCE_MAX = new BlockPos(4, 4, 5);

	static boolean hasDryPortalClearance(ServerLevel level, BlockPos opening) {
		// Neighbor fluids can flow back into the cleared space while the world reopens.
		var minimum = opening.offset(PORTAL_PAD_MIN).offset(-1, 0, -1);
		var maximum = opening.offset(PORTAL_CLEARANCE_MAX).offset(1, 1, 1);
		for (var pos : BlockPos.betweenClosed(minimum, maximum)) {
			if (!level.getFluidState(pos).isEmpty()) return false;
		}
		return true;
	}

	static void preparePortal(ServerLevel level, BlockPos opening, boolean lit) {
		var floor = opening.offset(PORTAL_PAD_MIN);
		var top = opening.offset(PORTAL_CLEARANCE_MAX);
		for (BlockPos pos : BlockPos.betweenClosed(floor, top.atY(floor.getY()))) {
			level.setBlockAndUpdate(pos, Blocks.COBBLESTONE.defaultBlockState());
		}
		for (BlockPos pos : BlockPos.betweenClosed(floor.above(), top)) {
			level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		for (int x = -1; x <= 2; x++) {
			for (int y = -1; y <= 3; y++) {
				var pos = opening.offset(x, y, 0);
				if (x < 0 || x > 1 || y < 0 || y > 2) {
					if (lit || x != -1 || y != 2) level.setBlockAndUpdate(pos, Blocks.OBSIDIAN.defaultBlockState());
				}
			}
		}
		if (lit) {
			var portal = Blocks.NETHER_PORTAL.defaultBlockState().setValue(NetherPortalBlock.AXIS, Direction.Axis.X);
			for (BlockPos pos : BlockPos.betweenClosed(opening, opening.offset(1, 2, 0))) {
				level.setBlock(pos, portal, Block.UPDATE_CLIENTS);
			}
		}
	}

	private record Fixture(BlockPos origin, BlockPos landing, BlockPos chest, BlockPos blazeRoom, UUID dogId, int runtimeId, UUID neutralPiglin) {
	}
}
