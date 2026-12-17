package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.block.ModBlocks;
import java.util.function.BiConsumer;
import java.util.function.BooleanSupplier;
import java.util.function.UnaryOperator;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ExpeditionCampScenarios {
	private ExpeditionCampScenarios() {
	}

	static void retreatAndRecall(GameTestHelper helper, UnaryOperator<MushroomYorkieEntity> roundTrip) {
		for (int x = 0; x <= 7; x++) {
			for (int z = 0; z <= 7; z++) {
				helper.setBlock(x, 0, z, Blocks.STONE);
			}
		}
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var guest = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 5, 1, 5);
		var mat = new BlockPos(2, 1, 2);
		helper.setBlock(mat, ModBlocks.CAMP_MAT);
		owner.setPos(Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(6, 1, 2))));
		guest.setPos(Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(3, 1, 2))));
		dog.claimFor(owner);
		MushroomCampInteractions.markCamp(level, helper.absolutePos(mat), guest);
		helper.assertTrue(dog.expeditionCamp.anchor() == null, "A guest marked someone else's dog");
		MushroomCampInteractions.markCamp(level, helper.absolutePos(mat), owner);
		var anchor = dog.expeditionCamp.anchor();
		helper.assertTrue(anchor != null && anchor.pos().equals(helper.absolutePos(mat)), "The owner could not mark the mat");
		dog.hurtTime = 20;
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter()
						&& dog.distanceToSqr(Vec3.atBottomCenterOf(anchor.pos())) <= 1, "Mushroom did not reach his marked shelter"))
				.thenExecute(() -> {
					var id = dog.getUUID();
					var restored = roundTrip.apply(dog);
					var position = restored.position();
					helper.assertTrue(restored.getUUID().equals(id) && restored.isOwnedBy(owner)
							&& restored.isHoldingExpeditionShelter() && anchor.equals(restored.expeditionCamp.anchor()),
							"Reopening dropped the camp, hold, owner or identity");
					helper.setBlock(mat, Blocks.AIR);
					helper.runAfterDelay(18, () -> {
						helper.assertTrue(restored.isHoldingExpeditionShelter() && restored.isAlive() && restored.position().distanceToSqr(position) < 2,
								"Removing the mat made Mushroom abandon his safe spot");
						owner.setPos(restored.getX() + 1, restored.getY(), restored.getZ());
						owner.interactOn(restored, InteractionHand.MAIN_HAND);
						helper.assertTrue(!restored.isHoldingExpeditionShelter() && !restored.isOrderedToSit(),
								"The owner could not recall Mushroom without changing the sit order");
						restored.discard();
						level.getServer().getPlayerList().remove(guest);
						level.getServer().getPlayerList().remove(owner);
						helper.succeed();
					});
				});
	}

	static void returnsToCampAfterKnockback(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hit) {
		buildHostileArena(helper);
		// The sheltered seat, mat and raised landing from 5zTfRT, in arena-local axes.
		for (int x = 1; x <= 4; x++) {
			for (int z = 1; z <= 4; z++) helper.setBlock(x, 3, z, Blocks.OBSIDIAN);
		}
		for (int y = 1; y <= 2; y++) {
			helper.setBlock(1, y, 3, Blocks.COBBLESTONE);
			helper.setBlock(2, y, 1, Blocks.COBBLESTONE);
		}
		helper.setBlock(10, 1, 6, Blocks.END_STONE);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(13.5, 1, 6.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 1, 2);
		dog.claimFor(owner);
		dog.setHealth(12);
		dog.setMushroomOrderedToSit(true);
		var mat = new BlockPos(2, 1, 3);
		helper.setBlock(mat, ModBlocks.CAMP_MAT);
		var shelter = Vec3.atBottomCenterOf(helper.absolutePos(mat));
		MushroomCampInteractions.markCamp(level, helper.absolutePos(mat), owner);
		var attacker = helper.spawn(EntityType.HUSK, 3, 1, 2);
		attacker.setNoAi(true);
		helper.startSequence().thenExecuteAfter(5, () -> {
			hit.accept(dog, level.damageSources().mobAttack(attacker));
			helper.assertTrue(dog.getHealth() == 7, "The camp hit must take Mushroom from 12 to 7 HP");
			// Stage the recorded landing eight blocks outside cover, after the attacker's pass.
			dog.setPos(helper.absoluteVec(new Vec3(10.33, 2, 6.59)));
			dog.setDeltaMovement(Vec3.ZERO);
			attacker.setPos(shelter);
		}).thenExecuteAfter(15, () -> {
			helper.assertTrue(dog.distanceToSqr(shelter) > 36, "Mushroom ran back towards the attacker on the mat");
			attacker.discard();
		}).thenWaitUntil(() -> helper.assertTrue(dog.isInSittingPose() && dog.distanceToSqr(shelter) <= 1,
				"Mushroom stayed where the hit landed instead of returning to his marked shelter"))
				.thenExecuteAfter(12, () -> {
					helper.assertTrue(dog.isOwnedBy(owner) && !dog.isHoldingExpeditionShelter() && dog.isOrderedToSit() && dog.getHealth() == 7
							&& dog.isInSittingPose() && dog.distanceToSqr(shelter) <= 1,
							"The original Mushroom did not resume his stay under cover");
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void rejoinsOwnerInReach(GameTestHelper helper) {
		buildHostileArena(helper);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		// hIlYxd: the owner fed Mushroom from 2.29 blocks away after the threat passed.
		owner.setPos(helper.absoluteVec(new Vec3(5.21, 1, 4.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 7, 1, 4);
		dog.claimFor(owner);
		dog.expeditionCamp.setHolding(true);
		helper.setBlock(6, 1, 4, Blocks.STONE);
		helper.setBlock(6, 2, 4, Blocks.STONE);
		helper.startSequence()
				.thenExecuteAfter(10, () -> {
					helper.assertTrue(dog.isHoldingExpeditionShelter(), "Mushroom left cover through a wall");
					helper.setBlock(6, 1, 4, Blocks.AIR);
					helper.setBlock(6, 2, 4, Blocks.AIR);
				})
				.thenExecuteAfter(10, () -> {
					helper.assertTrue(dog.isAlive() && dog.isOwnedBy(owner) && !dog.isOrderedToSit()
							&& !dog.isHoldingExpeditionShelter(), "Mushroom kept waiting with his owner in reach");
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}

	static void retreatsFromHostileWithoutMat(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		buildHostileArena(helper);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(12.5, 1, 4.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 8, 1, 4);
		dog.claimFor(owner);
		var identity = dog.getUUID();
		var zombie = helper.spawn(EntityType.ZOMBIE, 10, 1, 4);
		zombie.setNoAi(true);
		zombie.setInvulnerable(true);
		hurt.accept(dog, level.damageSources().mobAttack(zombie));
		helper.assertTrue(dog.getHealth() < dog.getMaxHealth(), "The hostile hit did not reach Mushroom");
		helper.startSequence().thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter()
				&& dog.distanceToSqr(zombie) >= 25,
				"An injured Mushroom did not leave his attacker before owning a mat: " + dog.position()))
				.thenExecuteAfter(110, () -> zombie.setPos(dog.getX() - 2, dog.getY(), dog.getZ()))
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter() && dog.distanceToSqr(zombie) >= 25,
						"Mushroom ignored the same hostile when it approached again"))
				.thenExecuteAfter(10, () -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(identity) && dog.isOwnedBy(owner)
							&& dog.expeditionCamp.anchor() == null && dog.isHoldingExpeditionShelter()
							&& dog.distanceToSqr(zombie) >= 25,
							"The original dog went back toward the hostile instead of staying on safe footing");
					zombie.discard();
					owner.setPos(dog.getX() + 1, dog.getY(), dog.getZ());
					owner.interactOn(dog, InteractionHand.MAIN_HAND);
					helper.assertTrue(!dog.isHoldingExpeditionShelter() && !dog.isOrderedToSit(),
							"The owner could not recall the original dog after the danger passed");
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void retreatsTowardOwnerWithoutMat(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		retreatsSafelyWithoutMat(helper, hurt, false);
	}

	static void retreatsWhenOwnerSideIsUnsafe(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		retreatsSafelyWithoutMat(helper, hurt, true);
	}

	private static void retreatsSafelyWithoutMat(GameTestHelper helper,
			BiConsumer<MushroomYorkieEntity, DamageSource> hurt, boolean ownerSideUnsafe) {
		buildHostileArena(helper);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(ownerSideUnsafe ? -8.5 : 13.5, 1, 4.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 8, 1, 4);
		dog.claimFor(owner);
		var identity = dog.getUUID();
		double initialOwnerDistSqr = dog.distanceToSqr(owner);
		var zombie = ownerSideUnsafe ? helper.spawn(EntityType.ZOMBIE, 5, 1, 4)
				: helper.spawn(EntityType.ZOMBIE, 8, 1, 1);
		zombie.setNoAi(true);
		zombie.setInvulnerable(true);
		hurt.accept(dog, level.damageSources().mobAttack(zombie));
		helper.assertTrue(dog.getHealth() < dog.getMaxHealth(), "The hostile hit did not reach Mushroom");
		BooleanSupplier safeCover = () -> dog.distanceToSqr(zombie) >= 25
				&& (ownerSideUnsafe ? dog.distanceToSqr(owner) > initialOwnerDistSqr
						: dog.distanceToSqr(owner) < initialOwnerDistSqr);
		helper.startSequence().thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter()
				&& safeCover.getAsBoolean(),
				"Hurt Mushroom did not reach safe cover: dog=" + dog.position()
						+ ", owner=" + owner.position()))
				.thenExecuteAfter(10, () -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(identity) && dog.isOwnedBy(owner)
							&& safeCover.getAsBoolean(), "The original Mushroom did not hold safe cover");
					zombie.discard();
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void leavesHiddenHostileToOwner(GameTestHelper helper) {
		buildHostileArena(helper);
		// E6wFZh: Mushroom was on the upper shelf, with a one-block slit above the wall
		// and the silverfish on dry ground two blocks below the owner.
		helper.setBlock(5, 2, 7, Blocks.DEEPSLATE);
		for (int y = 1; y <= 3; y++) {
			helper.setBlock(5, y, 6, Blocks.STONE_BRICKS);
		}
		helper.setBlock(5, 5, 6, Blocks.STONE_BRICKS);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(5.6816, 3, 7.8072)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 5, 3, 7);
		dog.setPos(helper.absoluteVec(new Vec3(5.21, 3, 7.21)));
		dog.claimFor(owner);
		var silverfish = helper.spawn(EntityType.SILVERFISH, 5, 1, 5);
		silverfish.setPos(helper.absoluteVec(new Vec3(5.4, 1, 5.12)));
		silverfish.setTarget(owner);
		try {
			var combat = new HesitantHostileMobGoal(dog);
			helper.assertTrue(!owner.hasLineOfSight(silverfish), "The stronghold wall must hide the silverfish from the owner");
			helper.assertTrue(!combat.isThreat(silverfish), "Mushroom would pursue the silverfish through the wall without his owner");

			owner.setPos(helper.absoluteVec(new Vec3(5.5, 1, 4.5)));
			helper.assertTrue(owner.hasLineOfSight(silverfish) && combat.isThreat(silverfish),
					"Mushroom should still defend his owner when the silverfish is in view");
		} finally {
			dog.discard();
			silverfish.discard();
			helper.getLevel().getServer().getPlayerList().remove(owner);
		}
		helper.succeed();
	}

	static void buildHostileArena(GameTestHelper helper) {
		for (int x = 1; x <= 14; x++) {
			for (int z = 1; z <= 7; z++) {
				helper.setBlock(x, 0, z, Blocks.STONE);
			}
		}
	}

	static void retreatsOutOfWaterAfterArrow(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		retreatsAfterArrow(helper, hurt, false);
	}

	static void keepsMovingFromExposedBankAfterArrow(GameTestHelper helper,
			BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		retreatsAfterArrow(helper, hurt, true);
	}

	private static void retreatsAfterArrow(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt,
			boolean startOnBank) {
		buildHostileArena(helper);
		for (int x = 1; x <= 14; x++) {
			for (int z = 1; z <= 7; z++) {
				boolean pool = x >= 7 && x <= 9 && z >= 2 && z <= 6;
				helper.setBlock(x, 1, z, pool ? Blocks.WATER : Blocks.STONE);
			}
		}
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(12.5, 2, 4.5)));
		var dog = startOnBank ? helper.spawn(ModEntities.MUSHROOM_YORKIE, 10, 2, 7)
				: helper.spawn(ModEntities.MUSHROOM_YORKIE, 8, 1, 4);
		GameTestSeeds.apply(dog, startOnBank ? "arrow-from-bank" : "arrow-from-water");
		dog.claimFor(owner);
		var original = dog.getUUID();
		var skeleton = helper.spawn(EntityType.SKELETON, 10, 2, 4);
		skeleton.setNoAi(true);
		skeleton.setInvulnerable(true);
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(startOnBank ? dog.onGround() && !dog.isInWater() : dog.isInWater(),
						"The original dog did not reach the starting position"))
				.thenExecute(() -> {
					var arrow = helper.spawn(EntityType.ARROW, 10, 2, 5);
					arrow.setOwner(skeleton);
					hurt.accept(dog, level.damageSources().arrow(arrow, skeleton));
					arrow.discard();
					if (startOnBank) {
						// Reproduce the dry footing where the dog stopped after leaving the pool.
						dog.setPos(helper.absoluteVec(new Vec3(10.08, 2, 7.99)));
						dog.setDeltaMovement(Vec3.ZERO);
					}
					helper.assertTrue(dog.getLastHurtByMob() == skeleton && dog.getHealth() == 4.0F,
							"The arrow did not leave the expected wounded dog");
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter() && !dog.isInWater() && dog.onGround()
						&& dog.distanceToSqr(skeleton) >= 25,
						"Mushroom did not hold on a dry bank away from the archer: dog=" + dog.position()
								+ ", origin=" + helper.absolutePos(BlockPos.ZERO) + ", archer=" + skeleton.position()
								+ ", separation=" + Math.sqrt(dog.distanceToSqr(skeleton))
								+ ", holding=" + dog.isHoldingExpeditionShelter() + ", wet=" + dog.isInWater()
								+ ", grounded=" + dog.onGround() + ", path=" + dog.getNavigation().getPath()))
				.thenExecuteAfter(10, () -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(original) && dog.isOwnedBy(owner)
							&& dog.isHoldingExpeditionShelter() && dog.onGround() && !dog.isInWater()
							&& dog.distanceToSqr(skeleton) >= 25,
							"The original dog did not stay on dry footing after retreating: dog=" + dog.position()
									+ ", grounded=" + dog.onGround() + ", wet=" + dog.isInWater()
									+ ", separation=" + Math.sqrt(dog.distanceToSqr(skeleton)));
					dog.discard();
					skeleton.discard();
					level.getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}

	static void retreatsBeforeCreeperBlast(GameTestHelper helper) {
		buildHostileArena(helper);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(12.5, 1, 4.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 7, 1, 4);
		dog.claimFor(owner);
		var dogId = dog.getUUID();
		var creeper = helper.spawn(EntityType.CREEPER, 8, 1, 4);
		creeper.setNoAi(true);
		var blast = creeper.position();
		creeper.ignite();
		helper.startSequence().thenExecuteAfter(9, () -> {
			helper.assertTrue(dog.isHoldingExpeditionShelter() && dog.getHealth() == dog.getMaxHealth(),
					"Mushroom did not react to the primed Creeper before damage");
		}).thenWaitUntil(() -> helper.assertTrue(!creeper.isAlive(), "The primed Creeper did not explode"))
				.thenExecuteAfter(8, () -> {
					helper.assertTrue(dog.isAlive() && dog.isOwnedBy(owner) && dog.getUUID().equals(dogId)
							&& dog.distanceToSqr(blast) >= 36 && dog.getHealth() == dog.getMaxHealth(),
							"The original Mushroom did not clear the blast: " + dog.position() + ", health=" + dog.getHealth());
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void narrowCrossing(GameTestHelper helper) {
		int floor = 4;
		int feet = floor + 1;
		buildBridge(helper, floor);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 1, feet, 3);
		dog.claimFor(owner);
		owner.setPos(Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(7, feet, 3))));
		var safeBank = Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(1, feet, 3)));
		var entry = helper.absolutePos(new BlockPos(3, feet, 3));
		var towardBridge = Vec3.atBottomCenterOf(entry).subtract(safeBank).normalize();
		helper.assertTrue(MushroomExpeditionFooting.unsafeStep(level, helper.absolutePos(new BlockPos(2, feet, 3)), entry),
				"Narrow fixture did not have dangerous sides");
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.lastWarnedTrailStep != null, "No warning at the narrow crossing; dog="
						+ dog.position() + ", owner=" + owner.position() + ", entry=" + entry + ", path=" + dog.getNavigation().getPath()))
				.thenExecuteAfter(25, () -> {
					helper.assertTrue(dog.isAlive() && dog.getY() >= safeBank.y - 0.2
							&& dog.position().subtract(safeBank).dot(towardBridge) < 1.5,
							"Mushroom stepped out onto the narrow bridge at " + dog.position() + ", entry=" + entry);
					for (int x = 3; x <= 5; x++) {
						helper.setBlock(x, floor, 2, Blocks.STONE);
						helper.setBlock(x, floor, 4, Blocks.STONE);
					}
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.distanceToSqr(owner) <= 4, "Mushroom did not use the widened path"))
				.thenExecute(() -> {
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void leavesArmadilloToFollowOwner(GameTestHelper helper) {
		for (int x = 1; x <= 14; x++) {
			for (int z = 2; z <= 8; z++) {
				helper.setBlock(x, 0, z, Blocks.GRASS_BLOCK);
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 1, 3.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 3, 1, 3);
		dog.claimFor(owner);
		var dogId = dog.getUUID();
		var armadillo = helper.spawn(EntityType.ARMADILLO, 3, 1, 6);
		armadillo.setNoAi(true);

		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.distanceToSqr(armadillo) < 3,
						"Mushroom never approached the nearby armadillo"))
				.thenExecute(() -> owner.setPos(helper.absoluteVec(new Vec3(7.5, 1, 6.5))))
				.thenExecuteAfter(8, () -> owner.setPos(helper.absoluteVec(new Vec3(10.5, 1, 6.5))))
				.thenExecuteAfter(8, () -> {
					owner.setPos(helper.absoluteVec(new Vec3(13.5, 1, 6.5)));
					helper.assertTrue(dog.distanceToSqr(owner) < 144, "The fixture could trigger a vanilla teleport");
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.distanceToSqr(owner) <= 4,
						"Mushroom stayed with the armadillo instead of following: " + dog.position()))
				.thenExecuteAfter(30, () -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(dogId) && dog.isOwnedBy(owner)
							&& dog.distanceToSqr(owner) <= 9 && dog.distanceToSqr(armadillo) > 25 && armadillo.isAlive(),
							"The dog did not stay with his owner after leaving the armadillo: dog=" + dog.position()
									+ ", owner=" + owner.position() + ", distSq=" + dog.distanceToSqr(owner));
					armadillo.discard();
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void stepOffMagmaWithoutMat(GameTestHelper helper, Block cover) {
		int floor = 2;
		int feet = floor + 1;
		for (int x = 1; x <= 7; x++) {
			for (int z = 1; z <= 7; z++) {
				helper.setBlock(x, floor, z, Blocks.NETHERRACK);
			}
		}
		helper.setBlock(4, floor, 4, Blocks.MAGMA_BLOCK);
		helper.setBlock(4, feet, 4, cover);
		helper.setBlock(5, feet, 4, Blocks.GRASS_BLOCK);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(7, feet, 7))));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, feet, 4);
		dog.claimFor(owner);
		dog.setHealth(4.0F);
		var identity = dog.getUUID();
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter()
						&& MushroomExpeditionFooting.standable(level, dog, dog.blockPosition()),
						"Mushroom did not leave hot footing and find shelter before owning a mat"))
				.thenExecuteAfter(35, () -> {
					helper.assertTrue(dog.isAlive() && dog.isOwnedBy(owner) && dog.getUUID().equals(identity)
							&& !dog.isOrderedToSit() && dog.expeditionCamp.anchor() == null
							&& MushroomExpeditionFooting.standable(level, dog, dog.blockPosition()),
							"The original dog did not stay alive off the magma while the owner was away");
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	static void borrowedLeadCrossing(GameTestHelper helper) {
		int floor = 4;
		int feet = floor + 1;
		buildBridge(helper, floor);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var guest = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, feet, 3);
		dog.claimFor(owner);
		dog.setHarness(true);
		owner.setPos(Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(1, feet, 3))));
		guest.setPos(Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(1, feet, 4))));
		guest.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(Items.LEAD));
		guest.interactOn(dog, InteractionHand.MAIN_HAND);
		helper.assertTrue(dog.getLeashHolder() == guest, "The guest could not borrow the harnessed dog's lead");
		guest.setPos(Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(7, feet, 3))));
		var bank = Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(2, feet, 3)));
		var towardBridge = Vec3.atBottomCenterOf(helper.absolutePos(new BlockPos(3, feet, 3))).subtract(bank).normalize();
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.lastWarnedTrailStep != null, "Mushroom did not warn the guest at the bridge"))
				.thenExecuteAfter(25, () -> {
					helper.assertTrue(dog.isAlive() && dog.getY() >= bank.y - 0.2
							&& dog.position().subtract(bank).dot(towardBridge) < 0.5, "The borrowed lead pulled the dog onto the bridge");
					helper.assertTrue(dog.getLeashHolder() == guest && dog.isOwnedBy(owner), "The warning lost the lead or changed ownership");
					dog.discard();
					level.getServer().getPlayerList().remove(guest);
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}

	private static void buildBridge(GameTestHelper helper, int floor) {
		for (int x = 0; x <= 7; x++) {
			for (int z = 2; z <= 4; z++) {
				helper.setBlock(x, floor, z, x < 3 || x > 5 || z == 3 ? Blocks.STONE : Blocks.AIR);
			}
		}
	}
}
