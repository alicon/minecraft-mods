package dev.alicon.mushroomyorkie.entity;

import java.util.List;
import java.util.function.BiConsumer;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.damagesource.DamageSource;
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

	static void avoidsSecondAttacker(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		ExpeditionCampScenarios.buildHostileArena(helper);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(3.5, 1, 2.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 8, 1, 2);
		dog.claimFor(owner);
		var first = helper.spawn(EntityType.ZOMBIE, 10, 1, 1);
		var second = helper.spawn(EntityType.ZOMBIE, 4, 1, 1);
		for (var zombie : List.of(first, second)) {
			zombie.setNoAi(true);
			zombie.setItemSlot(EquipmentSlot.HEAD, new ItemStack(Items.IRON_HELMET));
		}
		hurt.accept(dog, helper.getLevel().damageSources().mobAttack(first));
		float wounded = dog.getHealth();
		helper.assertTrue(wounded < dog.getMaxHealth(), "The first zombie did not hit Mushroom");

		// AWKuBd: running straight back to the owner passes another zombie.
		// The far side of the same floor has room to back away from both.
		helper.onEachTick(() -> helper.assertTrue(dog.distanceToSqr(second) >= 4,
				"Mushroom ran into the second zombie while escaping the first at " + dog.position()));
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter()
						&& dog.distanceToSqr(first) >= 25 && dog.distanceToSqr(second) >= 25,
						"Mushroom did not get clear of both zombies at " + dog.position()))
				.thenExecuteAfter(12, () -> {
					helper.assertTrue(dog.getHealth() == wounded && dog.isOwnedBy(owner)
							&& dog.distanceToSqr(first) >= 25 && dog.distanceToSqr(second) >= 25,
							"Mushroom left safe ground while the zombies were still there");
					first.discard();
					second.discard();
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}
}
