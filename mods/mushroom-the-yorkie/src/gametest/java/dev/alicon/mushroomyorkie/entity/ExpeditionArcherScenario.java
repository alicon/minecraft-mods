package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.phys.Vec3;

final class ExpeditionArcherScenario {
	private ExpeditionArcherScenario() {
	}

	static void returnsToOwnerWhenTheyWithdraw(GameTestHelper helper) {
		ExpeditionCampScenarios.buildHostileArena(helper);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(6.5, 1, 4.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 5, 1, 4);
		dog.claimFor(owner);
		dog.setHealth(8.0F);
		var original = dog.getUUID();
		var skeleton = helper.spawn(EntityType.SKELETON, 9, 1, 4);
		skeleton.setNoAi(true);
		skeleton.setItemSlot(EquipmentSlot.MAINHAND, new ItemStack(Items.BOW));
		skeleton.setItemSlot(EquipmentSlot.HEAD, new ItemStack(Items.CARVED_PUMPKIN));
		skeleton.setTarget(owner);
		float skeletonHealth = skeleton.getHealth();
		helper.startSequence()
				.thenWaitUntil(() -> {
					var path = dog.getNavigation().getPath();
					helper.assertTrue(path != null && !path.isDone() && path.getTarget().equals(skeleton.blockPosition()),
							"Mushroom did not approach a visible archer attacking beside his owner");
				})
				.thenExecute(() -> owner.setPos(helper.absoluteVec(new Vec3(1.5, 1, 4.5))))
				.thenWaitUntil(() -> helper.assertTrue(dog.distanceToSqr(owner) <= 4
						&& skeleton.getHealth() == skeletonHealth,
						"Mushroom kept pursuing the archer after his owner withdrew: dog=" + dog.position()
								+ ", owner=" + owner.position() + ", skeleton health=" + skeleton.getHealth() + ", last attacker=" + skeleton.getLastHurtByMob()))
				.thenExecuteAfter(35, () -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(original) && dog.isOwnedBy(owner)
							&& dog.distanceToSqr(owner) <= 9 && dog.distanceToSqr(skeleton) > 25
							&& skeleton.getHealth() == skeletonHealth,
							"The original Mushroom did not stay with the owner after disengaging: dog=" + dog.position()
									+ ", owner=" + owner.position() + ", distSq=" + dog.distanceToSqr(owner));
					dog.discard();
					skeleton.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}
}
