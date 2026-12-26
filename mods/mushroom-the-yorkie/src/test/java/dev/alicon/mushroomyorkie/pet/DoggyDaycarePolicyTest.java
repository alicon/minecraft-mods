package dev.alicon.mushroomyorkie.pet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

final class DoggyDaycarePolicyTest {
	@Test
	void fifteenRankLadderScalesTo500PawStars() {
		assertEquals(15, DoggyDaycarePolicy.RANKS.size());
		assertEquals("New Helper", DoggyDaycarePolicy.rankFor(0).title());
		assertEquals(1, DoggyDaycarePolicy.rankFor(0).level());
		assertEquals("Pup Greeter", DoggyDaycarePolicy.rankFor(5).title());
		assertEquals("Bubble Bath Pro", DoggyDaycarePolicy.rankFor(35).title());
		assertEquals("Lead Dog Walker", DoggyDaycarePolicy.rankFor(75).title());
		assertEquals("CEO of Doggy Daycare", DoggyDaycarePolicy.rankFor(500).title());
		assertEquals(15, DoggyDaycarePolicy.rankFor(500).level());
		assertEquals(0, DoggyDaycarePolicy.rankFor(500).starsToNext());
	}

	@Test
	void dailyCapsResetNextMinecraftDay() {
		var log = DoggyDaycarePolicy.DailyLog.empty(5);
		var bath1 = DoggyDaycarePolicy.consumeDailyCare(log, DoggyDaycarePolicy.CareTask.BATH, 5);
		assertTrue(bath1.allowed());
		assertFalse(DoggyDaycarePolicy.consumeDailyCare(bath1.nextLog(), DoggyDaycarePolicy.CareTask.BATH, 5).allowed());

		var cur = bath1.nextLog();
		for (int i = 0; i < 3; i++) {
			var w = DoggyDaycarePolicy.consumeDailyCare(cur, DoggyDaycarePolicy.CareTask.WALK, 5);
			assertTrue(w.allowed());
			cur = w.nextLog();
		}
		assertFalse(DoggyDaycarePolicy.consumeDailyCare(cur, DoggyDaycarePolicy.CareTask.WALK, 5).allowed());

		// Next Minecraft day resets caps
		assertTrue(DoggyDaycarePolicy.consumeDailyCare(cur, DoggyDaycarePolicy.CareTask.BATH, 6).allowed());
		assertTrue(DoggyDaycarePolicy.consumeDailyCare(cur, DoggyDaycarePolicy.CareTask.WALK, 6).allowed());
	}

	@Test
	void rankDecaysGentlyAfterTwoInactiveDays() {
		var ceo = new DoggyDaycarePolicy.WorkerStats(500, 100, 100, 100, 20, 10);
		assertEquals(0, DoggyDaycarePolicy.applyRankDecay(ceo, 12).lostStars());

		var slipped = DoggyDaycarePolicy.applyRankDecay(ceo, 14);
		assertEquals(2, slipped.lostStars());
		assertEquals(498, slipped.stats().stars());
		assertEquals("Daycare Icon", slipped.demotedTo());
	}

	@Test
	void caretakerHandoffIsOwnerOnlyAndExpiresAfterOneDay() {
		assertNull(DoggyDaycarePolicy.assignCaretaker("friend", "noelle", "other", 5));
		var rec = DoggyDaycarePolicy.assignCaretaker("noelle", "noelle", "friend", 5);
		assertNotNull(rec);
		assertTrue(DoggyDaycarePolicy.isCaretakerActive(rec, 5));
		assertTrue(DoggyDaycarePolicy.isCaretakerActive(rec, 6));
		assertFalse(DoggyDaycarePolicy.isCaretakerActive(rec, 7));
	}

	@Test
	void enforcesDaytimeHoursTwoClientCapAndSunsetPickup() {
		assertTrue(DoggyDaycarePolicy.isDaycareOpenForDropOff(500));
		assertFalse(DoggyDaycarePolicy.isDaycareOpenForDropOff(10500));
		assertFalse(DoggyDaycarePolicy.isDaycareOpenForDropOff(15000));
		assertTrue(DoggyDaycarePolicy.isDaycareClosedForNight(12000));
		assertFalse(DoggyDaycarePolicy.isDaycareClosedForNight(6000));

		assertTrue(DoggyDaycarePolicy.canAcceptDropOff(0, 2, 2000).allowed());
		assertTrue(DoggyDaycarePolicy.canAcceptDropOff(1, 2, 2000).allowed());
		assertEquals("full", DoggyDaycarePolicy.canAcceptDropOff(2, 2, 2000).reason());
		assertEquals("closed", DoggyDaycarePolicy.canAcceptDropOff(0, 2, 14000).reason());

		assertFalse(DoggyDaycarePolicy.shouldPickupClientPup(5000, 3, 3, false).pickup());
		assertEquals("sunset", DoggyDaycarePolicy.shouldPickupClientPup(12000, 3, 3, false).reason());
		assertEquals("next_day", DoggyDaycarePolicy.shouldPickupClientPup(1000, 3, 4, false).reason());
		assertEquals("visit_done", DoggyDaycarePolicy.shouldPickupClientPup(4000, 3, 3, true).reason());
	}

	@Test
	void vipClientsMapToDistinctCoatTextures() {
		var mochi = DoggyDaycarePolicy.nextVipClient(0);
		assertEquals("Mochi", mochi.name());
		assertEquals(DoggyDaycarePolicy.COAT_CREAM, mochi.coatIndex());
		assertEquals("textures/entity/mushroom_yorkie_cream.png", DoggyDaycarePolicy.coatTexturePath(mochi.coatIndex()));
		assertEquals("textures/entity/mushroom_yorkie.png", DoggyDaycarePolicy.coatTexturePath(DoggyDaycarePolicy.COAT_MUSHROOM));
	}
}
