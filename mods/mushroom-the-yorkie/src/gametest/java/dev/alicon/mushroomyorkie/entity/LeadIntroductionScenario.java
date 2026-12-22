package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.animal.Animal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.phys.Vec3;

final class LeadIntroductionScenario {
	private LeadIntroductionScenario() {
	}

	static void introduceSheep(GameTestHelper helper) {
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var neighbor = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(3.5, 2, 2.5)));
		neighbor.setPos(helper.absoluteVec(new Vec3(3.5, 2, 7.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, 2, 2);
		var neighborDog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, 2, 8);
		dog.claimFor(owner);
		neighborDog.claimFor(neighbor);
		var sheep = helper.spawn(EntityType.SHEEP, 4, 2, 5);
		var barking = new BarkAtPeacefulMobsGoal(dog);
		var neighborBarking = new BarkAtPeacefulMobsGoal(neighborDog);

		attachLead(neighbor, sheep);
		helper.assertTrue(sheep.getLeashHolder() == neighbor, "The neighbor failed to attach the lead");
		helper.assertTrue(barking.canUse() && barking.isChasing(sheep) && !dog.peacefulMobMemory.remembers(sheep),
				"The neighbor's lead changed Mushroom's reaction to a sheep he has never met");
		barking.start();
		neighborBarking.canUse();
		boolean neighborDogRemembers = neighborDog.peacefulMobMemory.remembers(sheep);

		neighbor.interactOn(sheep, InteractionHand.MAIN_HAND);
		helper.assertTrue(sheep.getLeashHolder() == null, "The neighbor failed to release the sheep");
		attachLead(owner, sheep);
		helper.assertTrue(sheep.getLeashHolder() == owner, "The owner failed to attach the lead");
		barking.tick();
		helper.assertTrue(!barking.isChasing(sheep) && dog.peacefulMobMemory.remembers(sheep),
				"Mushroom kept pursuing the sheep after his owner introduced it on a lead");
		helper.assertTrue(neighborDogRemembers, "The same sheep was unfamiliar to the dog of its other lead holder");
		owner.interactOn(sheep, InteractionHand.MAIN_HAND);
		helper.assertTrue(sheep.getLeashHolder() == null, "The owner failed to release the sheep");
		attachLead(owner, sheep);
		barking.canUse();
		owner.interactOn(sheep, InteractionHand.MAIN_HAND);
		barking.canUse();
		helper.assertTrue(!barking.isChasing(sheep) && dog.peacefulMobMemory.save().equals(sheep.getUUID().toString()),
				"Mushroom did not remember the released sheep once");
		barking.stop();

		owner.interactOn(dog, InteractionHand.MAIN_HAND);
		var stranger = helper.spawn(EntityType.SHEEP, 5, 2, 3);
		attachLead(owner, stranger);
		helper.assertTrue(stranger.getLeashHolder() == owner, "The control sheep was not leashed");
		helper.assertTrue(dog.isOrderedToSit() && !barking.canUse(), "A led animal overrode the owner's sit order");
		neighborBarking.canUse();
		helper.assertTrue(!neighborDog.peacefulMobMemory.remembers(stranger), "The introduction crossed owners");
		owner.interactOn(stranger, InteractionHand.MAIN_HAND);
		owner.interactOn(dog, InteractionHand.MAIN_HAND);
		helper.assertTrue(!dog.isOrderedToSit() && barking.canUse() && barking.isChasing(stranger),
				"The usual alert did not resume for an unfamiliar sheep");
		barking.start();
		attachLead(owner, stranger);
		helper.assertTrue(stranger.getLeashHolder() == owner && !barking.canContinueToUse()
				&& dog.peacefulMobMemory.remembers(stranger), "The full goal pass missed an owner's introduction");
		helper.succeed();
	}

	private static void attachLead(Player player, Animal animal) {
		player.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(Items.LEAD));
		player.interactOn(animal, InteractionHand.MAIN_HAND);
	}
}
