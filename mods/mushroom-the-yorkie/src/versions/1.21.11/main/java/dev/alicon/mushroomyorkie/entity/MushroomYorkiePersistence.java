package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.pet.PetNeeds;
import net.minecraft.core.GlobalPos;
import net.minecraft.world.level.storage.ValueInput;
import net.minecraft.world.level.storage.ValueOutput;

final class MushroomYorkiePersistence {
	private static final String HUNGER_KEY = "Hunger", POTTY_KEY = "Potty", MOOD_KEY = "Mood", ENERGY_KEY = "Energy";
	private static final String LAST_HUNGER_TICK = "LastHungerTick", RESTING_FOR_HUNGER = "RestingForHunger";
	private static final String NIGHT_WAKE_TICKS_KEY = "NightWakeTicks", HARNESS_KEY = "Harness";
	private static final String COAT_INDEX_KEY = "CoatIndex", DAYCARE_CLIENT_KEY = "DaycareClient";
	private static final String DAYCARE_ASSIGNED_DAY_KEY = "DaycareAssignedDay";
	private static final String PEACEFUL_MOB_BARK_MUTED_UNTIL_KEY = "PeacefulMobBarkMutedUntil";
	private static final String LAST_FOOD_BOWL_DAY_KEY = "LastFoodBowlDay", LAST_WATER_BOWL_DAY_KEY = "LastWaterBowlDay";
	private static final String LAST_OWNER_CONTACT_GAME_TIME_KEY = "LastOwnerContactGameTime";
	private static final String LAST_RELIEF_DAY_KEY = "LastReliefDay", CALMED_PEACEFUL_MOBS_KEY = "CalmedPeacefulMobs";

	private MushroomYorkiePersistence() {
	}

	static void save(MushroomYorkieEntity yorkie, ValueOutput output) {
		output.putInt(HUNGER_KEY, yorkie.needs.hunger());
		output.putLong(LAST_HUNGER_TICK, yorkie.lastHungerTick);
		output.putBoolean(RESTING_FOR_HUNGER, yorkie.restingForHunger);
		output.putInt(POTTY_KEY, yorkie.needs.potty());
		output.putInt(MOOD_KEY, yorkie.needs.mood());
		output.putInt(ENERGY_KEY, yorkie.needs.energy());
		output.putInt(NIGHT_WAKE_TICKS_KEY, yorkie.nightWakeTicks);
		output.putBoolean(HARNESS_KEY, yorkie.hasHarness());
		output.putInt(COAT_INDEX_KEY, yorkie.getCoatIndex());
		output.putBoolean(DAYCARE_CLIENT_KEY, yorkie.isDaycareClient());
		output.putLong(DAYCARE_ASSIGNED_DAY_KEY, yorkie.getDaycareAssignedDay());
		output.putInt(MushroomDiveTraining.SAVE_KEY, yorkie.getDiveTrainingPaws());
		output.storeNullable(MushroomCampState.ANCHOR_KEY, GlobalPos.CODEC, yorkie.expeditionCamp.anchor());
		output.putBoolean(MushroomCampState.HOLDING_KEY, yorkie.expeditionCamp.holding());
		var paws = yorkie.leaveItTraining.paws();
		if (!paws.isEmpty()) {
			output.store(MushroomLeaveItTraining.SAVE_KEY, MushroomLeaveItTraining.CODEC, paws);
		}
		output.putLong(PEACEFUL_MOB_BARK_MUTED_UNTIL_KEY, yorkie.ownerPresence.peacefulMobBarkMutedUntil());
		output.putLong(LAST_FOOD_BOWL_DAY_KEY, yorkie.domestic.lastFoodBowlDay());
		output.putLong(LAST_WATER_BOWL_DAY_KEY, yorkie.domestic.lastWaterBowlDay());
		output.putLong(LAST_OWNER_CONTACT_GAME_TIME_KEY, yorkie.ownerPresence.lastOwnerContactGameTime());
		output.putLong(LAST_RELIEF_DAY_KEY, yorkie.relief.lastReliefDay());
		output.putString(CALMED_PEACEFUL_MOBS_KEY, yorkie.peacefulMobMemory.save());
		yorkie.trust.save(output);
	}

	static void read(MushroomYorkieEntity yorkie, ValueInput input) {
		yorkie.needs = new PetNeeds(
				input.getIntOr(HUNGER_KEY, PetNeeds.DEFAULT_HUNGER),
				input.getIntOr(POTTY_KEY, PetNeeds.DEFAULT_POTTY),
				input.getIntOr(MOOD_KEY, PetNeeds.DEFAULT_MOOD),
				input.getIntOr(ENERGY_KEY, PetNeeds.DEFAULT_ENERGY)
		);
		yorkie.lastHungerTick = input.getLongOr(LAST_HUNGER_TICK, -1L);
		yorkie.restingForHunger = input.getBooleanOr(RESTING_FOR_HUNGER, false);
		yorkie.nightWakeTicks = input.getIntOr(NIGHT_WAKE_TICKS_KEY, 0);
		yorkie.setHarness(input.getBooleanOr(HARNESS_KEY, false));
		yorkie.setCoatIndex(input.getIntOr(COAT_INDEX_KEY, 0));
		yorkie.setDaycareClient(input.getBooleanOr(DAYCARE_CLIENT_KEY, false));
		yorkie.setDaycareAssignedDay(input.getLongOr(DAYCARE_ASSIGNED_DAY_KEY, -1L));
		yorkie.setDiveTrainingPaws(input.getIntOr(MushroomDiveTraining.SAVE_KEY, 0));
		yorkie.diveTraining.reset();
		yorkie.expeditionCamp.mark(input.read(MushroomCampState.ANCHOR_KEY, GlobalPos.CODEC).orElse(null));
		yorkie.expeditionCamp.setHolding(input.getBooleanOr(MushroomCampState.HOLDING_KEY, false));
		yorkie.leaveItTraining.restore(input.read(MushroomLeaveItTraining.SAVE_KEY, MushroomLeaveItTraining.CODEC)
				.orElseGet(java.util.List::of));
		yorkie.ownerPresence.setPeacefulMobBarkMutedUntil(input.getLongOr(PEACEFUL_MOB_BARK_MUTED_UNTIL_KEY, -1L));
		yorkie.domestic.setLastFoodBowlDay(input.getLongOr(LAST_FOOD_BOWL_DAY_KEY, DomesticCarePolicy.unloadedDay()));
		yorkie.domestic.setLastWaterBowlDay(input.getLongOr(LAST_WATER_BOWL_DAY_KEY, DomesticCarePolicy.unloadedDay()));
		yorkie.ownerPresence.setLastOwnerContactGameTime(input.getLongOr(LAST_OWNER_CONTACT_GAME_TIME_KEY, 0L));
		yorkie.relief.setLastReliefDay(input.getLongOr(LAST_RELIEF_DAY_KEY, MushroomReliefState.neverRelievedDay()));
		yorkie.peacefulMobMemory.read(input.getStringOr(CALMED_PEACEFUL_MOBS_KEY, ""));
		yorkie.trust.read(input);
	}
}
