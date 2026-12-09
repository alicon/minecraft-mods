package dev.alicon.mushroomyorkie.entity;

import java.util.function.BiConsumer;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ExpeditionBankRetreatScenario {
	private ExpeditionBankRetreatScenario() {
	}

	static void leavesWaterForCloserDryShelf(GameTestHelper helper, BiConsumer<MushroomYorkieEntity, DamageSource> hurt) {
		ExpeditionCampScenarios.buildHostileArena(helper);
		for (int x = 1; x <= 14; x++) {
			for (int z = 1; z <= 7; z++) {
				boolean shelf = x == 5 && z >= 3 && z <= 5;
				helper.setBlock(x, 1, z, shelf ? Blocks.STONE : Blocks.WATER);
				if ((x == 4 || x == 10) && z >= 2 && z <= 6
						|| (z == 2 || z == 6) && x >= 4 && x <= 10) {
					for (int y = 1; y <= 4; y++) {
						helper.setBlock(x, y, z, Blocks.STONE);
					}
				}
			}
		}
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		helper.setBlock(2, 1, 4, Blocks.STONE);
		owner.setPos(helper.absoluteVec(new Vec3(2.5, 2, 4.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 7, 1, 4);
		dog.claimFor(owner);
		var identity = dog.getUUID();
		// The archer has footing of his own, above the search height for this escape.
		var skeleton = helper.spawn(EntityType.SKELETON, 10, 5, 4);
		skeleton.setNoAi(true);
		skeleton.setInvulnerable(true);
		var shelf = helper.absolutePos(new BlockPos(5, 2, 4));
		for (int z = 3; z <= 5; z++) {
			var landing = helper.absolutePos(new BlockPos(5, 2, z));
			helper.assertTrue(skeleton.distanceToSqr(Vec3.atBottomCenterOf(landing)) < 36,
					"The archer must be too close for the ordinary retreat rule");
		}
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.isInWater(), "The original dog never entered the water"))
				.thenExecute(() -> {
					var arrow = helper.spawn(EntityType.ARROW, 9, 2, 4);
					arrow.setOwner(skeleton);
					hurt.accept(dog, level.damageSources().arrow(arrow, skeleton));
					arrow.discard();
					helper.assertTrue(dog.getLastHurtByMob() == skeleton && dog.getHealth() == 4.0F,
							"The dog never received the retreat-triggering hit");
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter() && !dog.isInWater() && dog.onGround()
						&& dog.blockPosition().closerThan(shelf, 1.1D),
						"Mushroom did not take the dry shelf outside the immediate threat: "
								+ helper.relativePos(dog.blockPosition()) + ", wet=" + dog.isInWater()
								+ ", grounded=" + dog.onGround() + ", holding=" + dog.isHoldingExpeditionShelter()
								+ ", path=" + dog.getNavigation().getPath()))
				.thenExecute(() -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(identity) && dog.isOwnedBy(owner),
							"The original owned Mushroom did not reach the bank");
					dog.discard();
					skeleton.discard();
					level.getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}
}
