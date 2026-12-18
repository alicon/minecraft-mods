package dev.alicon.mushroomyorkie.entity;

import java.util.function.BiConsumer;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ExpeditionArcherSlopeScenario {
	private ExpeditionArcherSlopeScenario() {
	}

	static void run(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		// XitRvv, top of the slope at x=18..29, z=-12..-3, relative to y=39.
		String[] terrain = {
				"777665432000", "888765432100", "888765432211", "887765543221", "877765543322",
				"877665433222", "877654332221", "877654222210", "877643221100", "877543100000"
		};
		for (int z = 0; z < terrain.length; z++) {
			for (int x = 0; x < terrain[z].length(); x++) {
				for (int y = 0; y <= terrain[z].charAt(x) - '0'; y++) {
					helper.setBlock(x + 2, y, z + 2, Blocks.SOUL_SOIL);
				}
			}
		}
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 8, 9.38)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 7, 6, 7);
		GameTestSeeds.apply(dog, "archer-slope");
		dog.claimFor(owner);
		var id = dog.getUUID();
		var skeleton = helper.spawn(EntityType.SKELETON, 7, 6, 3);
		skeleton.setNoAi(true);
		skeleton.setInvulnerable(true);
		skeleton.setPos(helper.absoluteVec(new Vec3(7.45, 6, 3.71)));
		var start = helper.absoluteVec(new Vec3(7.89, 6, 7.42));
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.onGround(), "Mushroom did not land on the ledge"))
				.thenExecute(() -> {
					var arrow = helper.spawn(EntityType.ARROW, 7, 6, 4);
					arrow.setOwner(skeleton);
					hurt.accept(dog, level.damageSources().arrow(arrow, skeleton));
					arrow.discard();
					dog.setPos(start);
					dog.setDeltaMovement(Vec3.ZERO);
					helper.assertTrue(dog.getLastHurtByMob() == skeleton && skeleton.hasLineOfSight(dog),
							"The archer must have a clear shot at the ledge");
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter() && dog.onGround()
						&& dog.distanceToSqr(skeleton) >= 25 && !skeleton.hasLineOfSight(dog),
						"Mushroom stayed exposed to the next arrow: " + dog.position().subtract(start)
								+ ", distance=" + dog.distanceTo(skeleton) + ", path=" + dog.getNavigation().getPath()))
				.thenExecuteAfter(12, () -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(id) && dog.isOwnedBy(owner)
							&& dog.getHealth() == 7.1F && dog.onGround() && !skeleton.hasLineOfSight(dog),
							"The original dog lost cover or took fall damage: " + dog.position().subtract(start)
									+ ", health=" + dog.getHealth());
					dog.discard();
					skeleton.discard();
					level.getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}
}
