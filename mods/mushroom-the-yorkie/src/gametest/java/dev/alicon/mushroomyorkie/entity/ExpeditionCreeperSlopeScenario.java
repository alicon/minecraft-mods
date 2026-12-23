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

	// lG5NWG: the dog's paws straddled the lip of a descending slope as the creeper caught up.
	static void ledge(GameTestHelper helper) {
		String[] height = {
			"33322221110000", "33333222111000", "33333322211000", "33333322211100",
			"44333332221110", "44443332222111", "44443333222211"
		};
		for (int z = 1; z <= 7; z++) {
			for (int x = 1; x <= 14; x++) {
				for (int y = 0; y <= height[z - 1].charAt(x - 1) - '0'; y++) {
					helper.setBlock(x, y, z, Blocks.STONE);
				}
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(6.99, 4, 4.36)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 7, 4, 4);
		dog.claimFor(owner);
		dog.setPos(helper.absoluteVec(new Vec3(7.01, 4, 4.98)));
		var identity = dog.getUUID();
		var creeper = helper.spawn(EntityType.CREEPER, 3, 5, 5);
		creeper.setNoAi(true);
		creeper.setPos(helper.absoluteVec(new Vec3(3.52, 4.85, 5.5)));
		helper.runAfterDelay(6, () -> {
			owner.setPos(helper.absoluteVec(new Vec3(7.58, 3.92, 4.05)));
			creeper.setPos(helper.absoluteVec(new Vec3(4.12, 4, 5.47)));
		});
		helper.runAfterDelay(13, () -> {
			owner.setPos(helper.absoluteVec(new Vec3(8.47, 3, 3.61)));
			creeper.setPos(helper.absoluteVec(new Vec3(4.91, 4, 5)));
		});
		var blast = helper.absoluteVec(new Vec3(5.64, 4, 4.34));
		helper.runAfterDelay(20, () -> {
			creeper.setPos(blast);
			creeper.ignite();
		});
		helper.runAfterDelay(30, () -> owner.setPos(helper.absoluteVec(new Vec3(10.23, 2, 1.41))));
		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(!creeper.isAlive(), "The creeper did not explode"))
				.thenExecute(() -> {
					helper.assertTrue(dog.isAlive() && dog.getUUID().equals(identity) && dog.isOwnedBy(owner)
							&& dog.getHealth() == dog.getMaxHealth() && dog.distanceToSqr(blast) >= 36,
							"The original Mushroom failed to escape the ledge before the blast");
					dog.discard();
					helper.getLevel().getServer().getPlayerList().remove(owner);
				})
				.thenSucceed();
	}
}
