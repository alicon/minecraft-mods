package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.item.ModItems;
import net.minecraft.gametest.framework.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.item.Items;

/** Exercises how the fetch goal acquires and preserves real toys. */
public final class FetchInterruptionGameTests {
	/** Stopping a picked-up fetch must drop exactly one toy, including repeated stop calls. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void stoppedFetchPreservesToy(GameTestHelper helper) {
		MushroomYorkieEntity yorkie = helper.spawn(ModEntities.MUSHROOM_YORKIE, 3, 2, 3);
		yorkie.setNoAi(true);
		var owner = helper.makeMockServerPlayerInLevel();
		owner.setPos(yorkie.getX() - 8, yorkie.getY(), yorkie.getZ());
		yorkie.claimFor(owner);
		ItemEntity toy = helper.spawnItem(Items.BONE, 3, 2, 3);
		FetchBallGoal fetch = new FetchBallGoal(yorkie);
		helper.assertTrue(fetch.canUse(), "Fetch did not find the fixture toy");
		fetch.start();
		fetch.tick();
		helper.assertTrue(toy.isRemoved(), "Fixture toy was not picked up");
		yorkie.setMushroomOrderedToSit(true);
		fetch.stop();
		fetch.stop();
		var toys = helper.getLevel().getEntitiesOfClass(ItemEntity.class, yorkie.getBoundingBox().inflate(2),
				item -> !item.isRemoved() && item.getItem().is(Items.BONE));
		helper.assertTrue(toys.size() == 1 && toys.getFirst().getItem().getCount() == 1,
				"Interrupted fetch did not preserve exactly one toy: " + toys.size());
		helper.succeed();
	}

	/** A vanilla pickup animation from /give is never a second fetchable toy. */
	@GameTest(template = "fabric-gametest-api-v1:empty")
	public void fetchIgnoresVanillaPickupAnimation(GameTestHelper helper) {
		MushroomYorkieEntity yorkie = helper.spawn(ModEntities.MUSHROOM_YORKIE, 3, 2, 3);
		yorkie.setNoAi(true);
		var owner = helper.makeMockServerPlayerInLevel();
		owner.setPos(yorkie.position());
		yorkie.claimFor(owner);
		ItemEntity fakePickup = helper.spawnItem(ModItems.YORKIE_BALL, 3, 2, 3);
		fakePickup.makeFakeItem();
		helper.assertTrue(!new FetchBallGoal(yorkie).canUse(), "Fetch accepted a vanilla pickup animation as a real toy");

		ItemEntity realToy = helper.spawnItem(ModItems.YORKIE_BALL, 4, 2, 3);
		realToy.setPickUpDelay(32767);
		helper.assertTrue(FetchToyChase.findNearestFetchToy(helper.getLevel(), yorkie, owner, null, null) == realToy,
				"Fetch did not select the real toy with a pickup delay");
		helper.succeed();
	}
}
