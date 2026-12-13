package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.block.ModBlocks;
import dev.alicon.mushroomyorkie.item.ModItems;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ExpeditionCampCueScenario {
	private ExpeditionCampCueScenario() {
	}

	static void movingStayOnLedge(GameTestHelper helper) {
		// vV2L2O: the dog moved diagonally at the edge of a three-block drop.
		for (int x = 2; x <= 7; x++) {
			for (int z = 2; z <= 7; z++) {
				helper.setBlock(new BlockPos(x, z >= 5 ? 4 : 1, z), Blocks.GRASS_BLOCK);
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(6.5, 5, 7.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 5, 5, 5);
		dog.claimFor(owner);
		var cue = helper.absoluteVec(new Vec3(5.03, 5, 5.09));
		dog.setPos(cue);
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.onGround(), "Mushroom did not reach the camp ledge"))
				.thenExecute(() -> {
					dog.setPos(cue);
					dog.setDeltaMovement(helper.absoluteVec(new Vec3(-0.30, 0, -0.33))
							.subtract(helper.absoluteVec(Vec3.ZERO)));
					owner.interactOn(dog, InteractionHand.MAIN_HAND);
					helper.assertTrue(dog.isOrderedToSit(), "Mushroom did not accept the moving Stay cue");
				})
				.thenExecuteAfter(14, () -> {
					helper.assertTrue(dog.isOrderedToSit() && dog.onGround() && dog.distanceToSqr(cue) < 0.04,
							"Mushroom drifted off the camp ledge after accepting Stay: " + dog.position());
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}

	static void run(GameTestHelper helper) {
		ExpeditionCampScenarios.buildHostileArena(helper);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var guest = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 7, 1, 4);
		dog.claimFor(owner);
		var identity = dog.getUUID();
		var start = dog.position();
		var ownerStart = helper.absoluteVec(new Vec3(8.5, 1, 4.5));
		owner.setPos(ownerStart);
		guest.setPos(helper.absoluteVec(new Vec3(7.5, 1, 5.5)));
		var mat = new BlockPos(2, 1, 4);
		helper.setBlock(mat, ModBlocks.CAMP_MAT);
		var mark = helper.absolutePos(mat);
		var center = Vec3.atBottomCenterOf(mark);
		MushroomCampInteractions.markCamp(level, mark, owner);
		guest.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(ModItems.FIELD_GUIDE));
		owner.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(ModItems.FIELD_GUIDE));
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.onGround(), "Mushroom did not settle before practice"))
				.thenExecute(() -> {
					guest.interactOn(dog, InteractionHand.MAIN_HAND);
					helper.assertTrue(!dog.isHoldingExpeditionShelter(), "A guest sent someone else's Mushroom away");
					owner.interactOn(dog, InteractionHand.MAIN_HAND);
					helper.assertTrue(dog.isHoldingExpeditionShelter(), "Using the guide on Mushroom did not start calm mat practice");
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.onGround() && dog.distanceToSqr(center) <= 0.64
						&& dog.isHoldingExpeditionShelter(), "Mushroom did not walk away from the owner to his mat"))
				.thenExecuteAfter(12, () -> {
					helper.assertTrue(dog.distanceToSqr(center) <= 0.64 && dog.isHoldingExpeditionShelter(),
							"Mushroom left the mat before the owner returned");
					owner.setPos(center.add(2.4, 0, 0));
					owner.setItemInHand(InteractionHand.MAIN_HAND, ItemStack.EMPTY);
					owner.interactOn(dog, InteractionHand.MAIN_HAND);
					helper.assertTrue(!dog.isHoldingExpeditionShelter() && !dog.isOrderedToSit(),
							"The owner could not recall him after practice");
					owner.setPos(ownerStart);
					dog.setPos(start);
				})
				.thenExecuteAfter(3, () -> {
					var creeper = helper.spawn(EntityType.CREEPER, 14, 1, 7);
					creeper.setNoAi(true);
					helper.assertTrue(dog.distanceToSqr(creeper) > 49
							&& !dog.isHoldingExpeditionShelter(), "The fixture started inside the automatic warning range");
					owner.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(ModItems.FIELD_GUIDE));
					owner.interactOn(dog, InteractionHand.MAIN_HAND);
					helper.assertTrue(dog.isHoldingExpeditionShelter() && dog.getHealth() == dog.getMaxHealth(),
							"The owner cue did not reach Mushroom before the fuse or a hit");
					helper.runAfterDelay(8, () -> {
						// Simulate the mob closing on the spot Mushroom just left.
						creeper.setPos(start.x + 3, start.y, start.z);
						creeper.ignite();
					});
					helper.startSequence()
							.thenWaitUntil(() -> helper.assertTrue(!creeper.isAlive() && dog.distanceToSqr(center) <= 0.64,
									"Mushroom did not reach camp through the staged pressure"))
							.thenExecute(() -> {
								helper.assertTrue(dog.isHoldingExpeditionShelter() && dog.isAlive() && dog.getUUID().equals(identity)
										&& dog.isOwnedBy(owner) && dog.getHealth() == dog.getMaxHealth()
										&& owner.getMainHandItem().is(ModItems.FIELD_GUIDE),
										"The original Mushroom or the owner's guide did not survive practice");
								dog.discard();
								level.getServer().getPlayerList().remove(owner);
								level.getServer().getPlayerList().remove(guest);
								helper.succeed();
							});
				});
	}
}
