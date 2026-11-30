package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.phys.Vec3;

final class ExpeditionWoundedCampScenario {
	private ExpeditionWoundedCampScenario() {
	}

	static void run(GameTestHelper helper) {
		ExpeditionCampScenarios.buildHostileArena(helper);
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(5.5, 1, 4.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 8, 1, 4);
		dog.claimFor(owner);
		var identity = dog.getUUID();
		dog.setHealth(2.5F);
		var zombie = helper.spawn(EntityType.ZOMBIE, 10, 1, 4);
		zombie.setNoAi(true);
		zombie.setItemSlot(EquipmentSlot.HEAD, new ItemStack(Items.IRON_HELMET));
		float zombieHealth = zombie.getHealth();
		// The path targets a tile six blocks away. Vanilla can stop short of its center.
		double safeDistanceSqr = 25;
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter() && dog.distanceToSqr(zombie) >= safeDistanceSqr,
						"A badly hurt Mushroom did not fall back before the zombie hit him: " + dog.position()))
				.thenExecuteAfter(12, () -> {
					helper.assertTrue(dog.getHealth() == 2.5F && dog.getUUID().equals(identity) && dog.isOwnedBy(owner)
							&& dog.expeditionCamp.anchor() == null && dog.distanceToSqr(zombie) >= safeDistanceSqr && zombie.getHealth() == zombieHealth,
							"The original dog took damage or rushed the zombie instead of staying back: health=" + dog.getHealth()
									+ ", distance squared=" + dog.distanceToSqr(zombie) + ", zombie health=" + zombie.getHealth());
					zombie.discard();
					owner.setPos(dog.getX() + 1, dog.getY(), dog.getZ());
					owner.interactOn(dog, InteractionHand.MAIN_HAND);
					helper.assertTrue(!dog.isHoldingExpeditionShelter(), "The owner could not recall the original dog after the danger passed");
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}
}
