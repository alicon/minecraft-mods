package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.pet.PetNeeds;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.Entity;

final class StarvationScenarios {
	private StarvationScenarios() {
	}

	static void ownerAway(GameTestHelper helper) {
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 1, 2);
		try {
			owner.setPos(dog.getX() + 64, dog.getY(), dog.getZ());
			dog.claimFor(owner);
			dog.needs = new PetNeeds(PetNeeds.MAX_VALUE, 0, 80, 80);
			dog.setHealth(1);
			dog.tickCount = 600;

			MushroomNeedDecayHandler.tick(dog, helper.getLevel());

			helper.assertTrue(!dog.isAlive(), "The owner's distance prevented fatal starvation damage");
			helper.assertTrue(!MushroomCompanions.hasLivingCompanion(helper.getLevel(), owner.getUUID()),
					"The deceased dog still prevents a replacement");
			helper.succeed();
		} finally {
			helper.getLevel().getServer().getPlayerList().remove(owner);
		}
	}

	static void unloaded(GameTestHelper helper) {
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 1, 2);
		dog.claimFor(owner);
		dog.needs = new PetNeeds(PetNeeds.MAX_VALUE, 0, 80, 80);
		dog.setHealth(1);
		long savedTime = level.getGameTime();
		dog.lastHungerTick = savedTime;
		dog.setRemoved(Entity.RemovalReason.UNLOADED_TO_CHUNK);
		helper.assertTrue(MushroomCompanions.hasLivingCompanion(level, owner.getUUID()),
				"Unloading a living dog allowed an early duplicate");
		helper.runAfterDelay(605, () -> {
			try {
				helper.assertTrue(MushroomCompanions.starvedWhileUnloaded(level, dog.getUUID()),
						"The unloaded dog did not reach its starvation deadline");
				helper.assertTrue(!MushroomCompanions.hasLivingCompanion(level, owner.getUUID()),
						"The expired dog still blocked replacement");

				var reloaded = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 1, 2);
				reloaded.claimFor(owner);
				reloaded.lastHungerTick = savedTime;
				reloaded.needs = new PetNeeds(PetNeeds.MAX_VALUE, 0, 80, 80);
				reloaded.setHealth(1);
				MushroomNeedDecayHandler.catchUp(reloaded, level, 0);
				helper.assertTrue(!reloaded.isAlive(), "Elapsed starvation damage was lost on reload");
				helper.succeed();
			} finally {
				level.getServer().getPlayerList().remove(owner);
			}
		});
	}
}
