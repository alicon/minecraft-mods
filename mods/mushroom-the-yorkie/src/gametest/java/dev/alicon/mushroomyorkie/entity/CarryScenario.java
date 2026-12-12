package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class CarryScenario {
	private CarryScenario() {
	}

	static void run(GameTestHelper helper) {
		for (int x = 0; x <= 6; x++) {
			for (int z = 0; z <= 6; z++) {
				helper.setBlock(x, 1, z, Blocks.STONE);
			}
		}
		helper.setBlock(1, 5, 3, Blocks.STONE);
		helper.setBlock(2, 5, 3, Blocks.STONE);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var guest = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 6, 3);
		try {
			owner.setPos(helper.absoluteVec(new Vec3(1.5D, 6, 3.5D)));
			owner.setOnGround(true);
			guest.setPos(helper.absoluteVec(new Vec3(2.5D, 6, 4.5D)));
			dog.claimFor(owner);
			dog.setHarness(true);
			var id = dog.getUUID();
			float health = dog.getHealth();
			owner.setItemInHand(InteractionHand.MAIN_HAND, ItemStack.EMPTY);
			owner.interactOn(dog, InteractionHand.MAIN_HAND);
			helper.assertTrue(dog.isOrderedToSit(), "Ask Mushroom to sit before lifting him");
			guest.setShiftKeyDown(true);
			guest.interactOn(dog, InteractionHand.MAIN_HAND);
			helper.assertTrue(dog.isOrderedToSit() && dog.getY() == owner.getY(), "Guest moved the dog");
			guest.setShiftKeyDown(false);
			guest.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(Items.LEAD));
			guest.interactOn(dog, InteractionHand.MAIN_HAND);
			owner.setShiftKeyDown(true);
			owner.interactOn(dog, InteractionHand.MAIN_HAND);
			helper.assertTrue(dog.getLeashHolder() == guest && dog.getY() == owner.getY() && dog.hasHarness(),
					"Pickup stole the guest's lead or removed the harness");
			guest.interactOn(dog, InteractionHand.MAIN_HAND);
			helper.assertTrue(!dog.isLeashed(), "The guest could not return the lead");
			owner.interactOn(dog, InteractionHand.MAIN_HAND);
			helper.assertTrue(dog.getY() > owner.getY() + 0.45D && dog.hasHarness(), "Crouch and Use did not lift Mushroom");
			owner.setShiftKeyDown(false);
			dog.tick();
			helper.setBlock(2, 5, 3, Blocks.AIR);
			owner.setShiftKeyDown(true);
			dog.tick();
			helper.assertTrue(dog.getY() > owner.getY() + 0.45D, "Mushroom was dropped into thin air");
			owner.setShiftKeyDown(false);
			owner.setOnGround(false);
			for (int tick = 1; tick <= 14; tick++) {
				double x = 1.5D + tick * 0.25D;
				double y = 6 - 4 * Math.pow(tick / 14.0D, 2);
				owner.setPos(helper.absoluteVec(new Vec3(x, y, 3.5D)));
				dog.tick();
				helper.assertTrue(dog.getY() > owner.getY() + 0.45D && dog.distanceTo(owner) < 1.6F,
						"Dog fell behind on the four-block descent");
			}
			owner.setOnGround(true);
			owner.setShiftKeyDown(true);
			dog.tick();
			helper.assertTrue(dog.blockPosition().getY() == owner.blockPosition().getY()
					&& dog.blockPosition().distManhattan(owner.blockPosition()) == 1 && dog.isOrderedToSit(),
					"Mushroom should be seated next to his owner");
			helper.assertTrue(dog.getUUID().equals(id) && dog.isOwnedBy(owner) && dog.getHealth() == health && dog.hasHarness(),
					"Carrying changed the dog, owner, harness or health");
			owner.setShiftKeyDown(false);
			owner.interactOn(dog, InteractionHand.MAIN_HAND);
			helper.assertTrue(!dog.isOrderedToSit(), "Set-down broke Follow");
			owner.setShiftKeyDown(true);
			owner.interactOn(dog, InteractionHand.MAIN_HAND);
			helper.assertTrue(!dog.hasHarness(), "Standing harness removal stopped working");

			owner.setItemInHand(InteractionHand.MAIN_HAND, ItemStack.EMPTY);
			owner.setShiftKeyDown(false);
			owner.interactOn(dog, InteractionHand.MAIN_HAND);
			owner.setShiftKeyDown(true);
			owner.interactOn(dog, InteractionHand.MAIN_HAND);
			var lastGround = owner.blockPosition();
			owner.setOnGround(false);
			owner.setShiftKeyDown(false);
			owner.setPos(owner.position().add(1.0D, 1.0D, 0.0D));
			dog.tick();
			helper.assertTrue(dog.carry.active(), "Second pickup failed");
			helper.getLevel().getServer().getPlayerList().remove(owner);
			dog.tick();
			helper.assertTrue(!dog.carry.active() && dog.blockPosition().equals(lastGround) && dog.isOrderedToSit(),
					"Disconnect left the dog stranded above the last footing");
			helper.succeed();
		} finally {
			dog.discard();
			for (var player : new ServerPlayer[]{owner, guest}) {
				if (!player.isRemoved()) helper.getLevel().getServer().getPlayerList().remove(player);
				player.discard();
			}
		}
	}
}
