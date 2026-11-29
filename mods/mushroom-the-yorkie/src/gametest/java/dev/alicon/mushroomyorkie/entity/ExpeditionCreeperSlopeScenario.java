package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ExpeditionCreeperSlopeScenario {
	private ExpeditionCreeperSlopeScenario() {
	}

	static void run(GameTestHelper helper) {
		ExpeditionCampScenarios.buildHostileArena(helper);
		for (int x = 1; x <= 8; x++) {
			for (int y = 1; y <= Math.min(3, 9 - x); y++) {
				for (int z = 1; z <= 7; z++) {
					helper.setBlock(x, y, z, Blocks.STONE);
				}
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(12.5, 1, 4.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 6, 4, 4);
		dog.claimFor(owner);
		var identity = dog.getUUID();
		var creeper = helper.spawn(EntityType.CREEPER, 10, 1, 4);
		creeper.setNoAi(true);
		var blast = creeper.position();
		helper.assertTrue(dog.hasLineOfSight(creeper), "The lower creeper must be visible from the upper slope");
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(dog.isHoldingExpeditionShelter()
						&& dog.onGround() && dog.distanceToSqr(blast) >= 36,
						"Mushroom did not back away from the visible creeper before it was primed"))
				.thenExecute(creeper::ignite)
				.thenWaitUntil(() -> helper.assertTrue(!creeper.isAlive(), "The creeper did not explode"))
				.thenExecute(() -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(identity) && dog.isOwnedBy(owner)
							&& dog.getHealth() == dog.getMaxHealth() && dog.distanceToSqr(blast) >= 36,
							"The original Mushroom did not survive on safe footing");
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}
}
