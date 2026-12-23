package dev.alicon.mushroomyorkie.entity;

import java.util.function.BiConsumer;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

enum ExpeditionArrowRetreatScenario {
	WATER, EXPOSED_BANK, ARCHER_LEAVES;

	void run(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		boolean startOnBank = this == EXPOSED_BANK;
		boolean archerLeaves = this == ARCHER_LEAVES;
		ExpeditionCampScenarios.buildHostileArena(helper);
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
		int[] groundedTicks = {0};
		boolean[] leftBank = {false};
		var retreat = helper.startSequence()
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
				});
		if (this == WATER) {
			retreat.thenExecuteAfter(3, () -> {
				BlockPos bank = helper.absolutePos(new BlockPos(6, 2, 4));
				BlockPos target = dog.getNavigation().getTargetPos();
				helper.assertTrue(bank.equals(target),
						"Expected the nearest bank away from the shooter at " + bank + ", target=" + target);
			});
		}
		retreat
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter() && !dog.isInWater() && dog.onGround()
						&& dog.distanceToSqr(skeleton) >= (archerLeaves ? 36 : 25),
						"Mushroom did not hold on a dry bank away from the archer: dog=" + dog.position()
								+ ", origin=" + helper.absolutePos(BlockPos.ZERO) + ", archer=" + skeleton.position()
								+ ", separation=" + Math.sqrt(dog.distanceToSqr(skeleton))
								+ ", holding=" + dog.isHoldingExpeditionShelter() + ", wet=" + dog.isInWater()
								+ ", grounded=" + dog.onGround() + ", path=" + dog.getNavigation().getPath()))
				.thenExecute(() -> {
					// Once clear of a departed archer there is no reason to leave this bank.
					if (archerLeaves) skeleton.discard();
				})
				// A dry step down behind cover can put him between blocks on the tenth tick.
				.thenExecuteFor(50, () -> {
					helper.assertTrue(dog.isAlive() && dog.isHoldingExpeditionShelter() && !dog.isInWater()
							&& dog.getHealth() >= 4.0F && dog.distanceToSqr(skeleton) >= 25,
							"Mushroom lost the bank: dog=" + dog.position() + ", wet=" + dog.isInWater()
									+ ", health=" + dog.getHealth() + ", distance=" + dog.distanceTo(skeleton));
					if (!dog.onGround()) leftBank[0] = true;
					groundedTicks[0] = dog.onGround() ? groundedTicks[0] + 1 : 0;
				})
				.thenExecute(() -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(original) && dog.isOwnedBy(owner)
							&& dog.isHoldingExpeditionShelter() && groundedTicks[0] >= 10 && dog.onGround() && !dog.isInWater()
							&& dog.distanceToSqr(skeleton) >= 25
							&& (!leftBank[0] || !archerLeaves && !skeleton.hasLineOfSight(dog)),
							"The original dog did not stay on dry footing after retreating: dog=" + dog.position()
									+ ", exposed=" + skeleton.hasLineOfSight(dog) + ", groundedTicks=" + groundedTicks[0]
									+ ", wet=" + dog.isInWater()
									+ ", separation=" + Math.sqrt(dog.distanceToSqr(skeleton)));
					dog.discard();
					skeleton.discard();
					level.getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}
}
