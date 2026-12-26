package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.pet.PetNeeds;
import net.minecraft.core.GlobalPos;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.NbtOps;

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

	static void save(MushroomYorkieEntity yorkie, CompoundTag tag) {
		tag.putInt(HUNGER_KEY, yorkie.needs.hunger());
		tag.putLong(LAST_HUNGER_TICK, yorkie.lastHungerTick);
		tag.putBoolean(RESTING_FOR_HUNGER, yorkie.restingForHunger);
		tag.putInt(POTTY_KEY, yorkie.needs.potty());
		tag.putInt(MOOD_KEY, yorkie.needs.mood());
		tag.putInt(ENERGY_KEY, yorkie.needs.energy());
		tag.putInt(NIGHT_WAKE_TICKS_KEY, yorkie.nightWakeTicks);
		tag.putBoolean(HARNESS_KEY, yorkie.hasHarness());
		tag.putInt(COAT_INDEX_KEY, yorkie.getCoatIndex());
		tag.putBoolean(DAYCARE_CLIENT_KEY, yorkie.isDaycareClient());
		tag.putLong(DAYCARE_ASSIGNED_DAY_KEY, yorkie.getDaycareAssignedDay());
		tag.putInt(MushroomDiveTraining.SAVE_KEY, yorkie.getDiveTrainingPaws());
		var anchor = yorkie.expeditionCamp.anchor();
		if (anchor != null) {
			GlobalPos.CODEC.encodeStart(NbtOps.INSTANCE, anchor).result().ifPresent(value -> tag.put(MushroomCampState.ANCHOR_KEY, value));
		}
		tag.putBoolean(MushroomCampState.HOLDING_KEY, yorkie.expeditionCamp.holding());
		var paws = yorkie.leaveItTraining.paws();
		if (!paws.isEmpty()) {
			MushroomLeaveItTraining.CODEC.encodeStart(NbtOps.INSTANCE, paws).result()
					.ifPresent(value -> tag.put(MushroomLeaveItTraining.SAVE_KEY, value));
		}
		tag.putLong(PEACEFUL_MOB_BARK_MUTED_UNTIL_KEY, yorkie.ownerPresence.peacefulMobBarkMutedUntil());
		tag.putLong(LAST_FOOD_BOWL_DAY_KEY, yorkie.domestic.lastFoodBowlDay());
		tag.putLong(LAST_WATER_BOWL_DAY_KEY, yorkie.domestic.lastWaterBowlDay());
		tag.putLong(LAST_OWNER_CONTACT_GAME_TIME_KEY, yorkie.ownerPresence.lastOwnerContactGameTime());
		tag.putLong(LAST_RELIEF_DAY_KEY, yorkie.relief.lastReliefDay());
		tag.putString(CALMED_PEACEFUL_MOBS_KEY, yorkie.peacefulMobMemory.save());
		yorkie.trust.save(tag);
	}

	static void read(MushroomYorkieEntity yorkie, CompoundTag tag) {
		yorkie.needs = new PetNeeds(
				tag.contains(HUNGER_KEY) ? tag.getInt(HUNGER_KEY) : PetNeeds.DEFAULT_HUNGER,
				tag.contains(POTTY_KEY) ? tag.getInt(POTTY_KEY) : PetNeeds.DEFAULT_POTTY,
				tag.contains(MOOD_KEY) ? tag.getInt(MOOD_KEY) : PetNeeds.DEFAULT_MOOD,
				tag.contains(ENERGY_KEY) ? tag.getInt(ENERGY_KEY) : PetNeeds.DEFAULT_ENERGY
		);
		yorkie.lastHungerTick = tag.contains(LAST_HUNGER_TICK) ? tag.getLong(LAST_HUNGER_TICK) : -1L;
		yorkie.restingForHunger = tag.getBoolean(RESTING_FOR_HUNGER);
		yorkie.nightWakeTicks = tag.contains(NIGHT_WAKE_TICKS_KEY) ? tag.getInt(NIGHT_WAKE_TICKS_KEY) : 0;
		yorkie.setHarness(tag.contains(HARNESS_KEY) && tag.getBoolean(HARNESS_KEY));
		yorkie.setCoatIndex(tag.contains(COAT_INDEX_KEY) ? tag.getInt(COAT_INDEX_KEY) : 0);
		yorkie.setDaycareClient(tag.contains(DAYCARE_CLIENT_KEY) && tag.getBoolean(DAYCARE_CLIENT_KEY));
		yorkie.setDaycareAssignedDay(tag.contains(DAYCARE_ASSIGNED_DAY_KEY) ? tag.getLong(DAYCARE_ASSIGNED_DAY_KEY) : -1L);
		yorkie.setDiveTrainingPaws(tag.getInt(MushroomDiveTraining.SAVE_KEY));
		yorkie.diveTraining.reset();
		yorkie.expeditionCamp.mark(tag.contains(MushroomCampState.ANCHOR_KEY)
				? GlobalPos.CODEC.parse(NbtOps.INSTANCE, tag.get(MushroomCampState.ANCHOR_KEY)).result().orElse(null) : null);
		yorkie.expeditionCamp.setHolding(tag.getBoolean(MushroomCampState.HOLDING_KEY));
		var encodedPaws = tag.get(MushroomLeaveItTraining.SAVE_KEY);
		yorkie.leaveItTraining.restore(encodedPaws == null ? java.util.List.of()
				: MushroomLeaveItTraining.CODEC.parse(NbtOps.INSTANCE, encodedPaws).result().orElseGet(java.util.List::of));
		yorkie.ownerPresence.setPeacefulMobBarkMutedUntil(tag.contains(PEACEFUL_MOB_BARK_MUTED_UNTIL_KEY) ? tag.getLong(PEACEFUL_MOB_BARK_MUTED_UNTIL_KEY) : -1L);
		yorkie.domestic.setLastFoodBowlDay(tag.contains(LAST_FOOD_BOWL_DAY_KEY) ? tag.getLong(LAST_FOOD_BOWL_DAY_KEY) : DomesticCarePolicy.unloadedDay());
		yorkie.domestic.setLastWaterBowlDay(tag.contains(LAST_WATER_BOWL_DAY_KEY) ? tag.getLong(LAST_WATER_BOWL_DAY_KEY) : DomesticCarePolicy.unloadedDay());
		yorkie.ownerPresence.setLastOwnerContactGameTime(tag.contains(LAST_OWNER_CONTACT_GAME_TIME_KEY) ? tag.getLong(LAST_OWNER_CONTACT_GAME_TIME_KEY) : 0L);
		yorkie.relief.setLastReliefDay(tag.contains(LAST_RELIEF_DAY_KEY) ? tag.getLong(LAST_RELIEF_DAY_KEY) : MushroomReliefState.neverRelievedDay());
		yorkie.peacefulMobMemory.read(tag.contains(CALMED_PEACEFUL_MOBS_KEY) ? tag.getString(CALMED_PEACEFUL_MOBS_KEY) : "");
		yorkie.trust.read(tag);
	}
}
