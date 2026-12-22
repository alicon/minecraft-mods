package dev.alicon.mushroomyorkie.entity;

import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.animal.equine.Horse;
import net.minecraft.world.entity.animal.sheep.Sheep;
import net.minecraft.world.item.DyeColor;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.DamageTypeTags;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.damagesource.DamageTypes;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

/** Watches the lesson and records outcomes from the server's game state. */
final class ExpeditionDojoLessonProgress {
	private final ServerLevel world;
	private final ServerPlayer owner;
	private final String drill;
	private final int level;
	private final BlockPos origin;
	private final BlockPos start;
	private final BlockPos target;
	private final int required;
	private final List<BlockPos> work;
	private final List<Entity> actors;
	private final MushroomYorkieEntity dog;
	private Vec3 lastDog;
	private long started;
	private final int baselineFood;
	private float hp;
	private boolean submerged;
	private boolean dogWet;
	private boolean boarded;
	private boolean ledPair;
	private final boolean[] fed = new boolean[2];
	private boolean ignited;
	private boolean completed;
	private int progress;
	private int ticks;
	private int teleports;
	private int separatedAt = -1;
	private int regroupTicks;
	private double farthestDog;
	private final float startHealth;
	private boolean inLava;
	private int lavaEscapes;
	private boolean lavaEncounter;
	private boolean creeperBlast;
	private boolean fallFailure;
	private boolean fell;
	private boolean dogAlertedToWildHorse;
	private boolean dogChasedRiddenHorse;

	ExpeditionDojoLessonProgress(ServerLevel world, ServerPlayer owner, String drill, int level, BlockPos origin,
			BlockPos start, BlockPos target, int required, List<BlockPos> work, List<Entity> actors,
			MushroomYorkieEntity dog) {
		this.world = world;
		this.owner = owner;
		this.drill = drill;
		this.level = level;
		this.origin = origin;
		this.start = start;
		this.target = target;
		this.required = required;
		this.work = work;
		this.actors = actors;
		this.dog = dog;
		this.startHealth = owner.getHealth();
		this.hp = startHealth;
		this.baselineFood = owner.getFoodData().getFoodLevel();
		this.lastDog = dog == null ? null : dog.position();
	}

	void start() {
		started = world.getGameTime();
	}

	JsonObject layout(int attempt, int key, String variant, BlockPos bypass, long fingerprint) {
		var row = new JsonObject();
		row.addProperty("try", attempt);
		row.addProperty("arena", key);
		row.addProperty("level", level);
		row.addProperty("biome", world.getBiome(origin).unwrapKey()
				.map(biome -> biome.identifier().toString()).orElse("unknown"));
		row.addProperty("drill", drill);
		row.addProperty("origin", "assisted");
		row.addProperty("required", required);
		row.addProperty("max_ticks", switch (drill) {
			case "horse", "pet-zoo" -> 1_500;
			case "first-night" -> 1_350;
			case "smelt" -> 1_250;
			case "safe-descent" -> 2_000;
			case "reach-log", "ledge", "hole", "creeper" -> 260;
			case "zombie", "skeleton", "tree", "pet-terrain" -> 360;
			case "raid-defense", "shelter", "night-group", "strip-branch" -> 1_000;
			default -> 650;
		});
		row.add("start", coords(start));
		if (drill.equals("clutch")) row.addProperty("drop", start.getY() - origin.getY());
		if (variant != null) row.addProperty("variant", variant);
		if (bypass != null) row.add("bypass", coords(bypass));
		if (!drill.equals("nearest-tree")) {
			row.add("target", coords(target));
			var blocks = new JsonArray();
			for (var pos : work) blocks.add(coords(pos));
			row.add("work", blocks);
		}
		if (dog != null) row.addProperty("dog", dog.getId());
		if (drill.equals("pet-zoo")) {
			var parents = new JsonArray();
			for (int i = 0; i < 2; i++) parents.add(actors.get(i).getId());
			row.add("parents", parents);
		}
		if (drill.equals("shears")) row.addProperty("sheep", actors.getFirst().getId());
		if (drill.equals("horse")) row.addProperty("horse", actors.getFirst().getId());
		if (drill.equals("row")) row.addProperty("boat", actors.getFirst().getId());
		row.addProperty("fingerprint", "%016x".formatted(fingerprint));
		return row;
	}

	private static JsonArray coords(BlockPos pos) {
		var row = new JsonArray();
		row.add(pos.getX());
		row.add(pos.getY());
		row.add(pos.getZ());
		return row;
	}

	JsonObject observe() {
		if (!completed) {
			var damage = owner.getLastDamageSource();
			if (damage != null) {
				lavaEncounter |= damage.is(DamageTypes.LAVA);
				creeperBlast |= damage.is(DamageTypeTags.IS_EXPLOSION)
						&& (drill.equals("creeper") || damage.getEntity() instanceof net.minecraft.world.entity.monster.Creeper);
				fallFailure |= damage.is(DamageTypes.FALL) && !owner.isAlive();
			}
			lavaEncounter |= owner.isInLava();
		}
		if (!completed && owner.isAlive()) {
			ticks = (int) Math.max(0L, world.getGameTime() - started);
			hp = Math.min(hp, owner.getHealth());
			ignited |= owner.isOnFire();
			submerged |= owner.isEyeInFluid(FluidTags.WATER);
			boarded |= owner.isPassenger() && !actors.isEmpty() && owner.getVehicle() == actors.getFirst();
			if (dog != null && dog.isAlive()) {
				if (lastDog.distanceTo(dog.position()) > 3) teleports++;
				lastDog = dog.position();
				dogWet |= dog.isInWater();
				double distance = dog.distanceTo(owner);
				farthestDog = Math.max(farthestDog, distance);
				if (distance > 3 && separatedAt < 0) separatedAt = ticks;
				if (distance <= 3 && separatedAt >= 0) {
					regroupTicks += ticks - separatedAt;
					separatedAt = -1;
				}
			}
			boolean lava = owner.isInLava();
			if (drill.equals("safe-descent") && inLava && !lava && owner.onGround()) lavaEscapes++;
			inLava = lava || (inLava && !owner.onGround());
			if (drill.equals("one-block") && owner.getY() < origin.getY() - 1) fell = true;
			progress = measure();
			completed = progress >= required;
		}
		var row = new JsonObject();
		row.addProperty("progress", progress);
		row.addProperty("required", required);
		row.addProperty("ticks", ticks);
		row.addProperty("completed", completed);
		if (drill.equals("pet-zoo")) {
			var led = new JsonArray();
			var familiar = new JsonArray();
			var inside = new JsonArray();
			var meals = new JsonArray();
			var placed = new JsonArray();
			for (int i = 0; i < 2; i++) {
				var sheep = (Sheep) actors.get(i);
				led.add(sheep.getLeashHolder() == owner);
				familiar.add(dog.peacefulMobMemory.remembers(sheep));
				inside.add(inPen(sheep));
				meals.add(fed[i]);
				placed.add(world.getBlockState(work.get(i + 1)).is(Blocks.OAK_FENCE));
			}
			var gate = world.getBlockState(work.get(3));
			placed.add(gate.is(Blocks.OAK_FENCE_GATE));
			row.add("led", led);
			row.add("dog_familiar_parents", familiar);
			row.add("inside", inside);
			row.add("fed", meals);
			row.add("placed", placed);
			row.addProperty("secured", secured());
			row.addProperty("leads", count(Items.LEAD));
			row.addProperty("led_pair", ledPair);
		}
		if (drill.equals("shears")) {
			var sheep = (Sheep) actors.getFirst();
			row.addProperty("crafted", count(Items.SHEARS) > 0);
			row.addProperty("dyed", sheep.getColor() == DyeColor.PINK);
			row.addProperty("sheared", sheep.isSheared());
			row.addProperty("pink_wool", count(Items.PINK_WOOL));
		}
		if (drill.equals("horse")) {
			var horse = (Horse) actors.getFirst();
			row.addProperty("mounted", owner.getVehicle() == horse);
			row.addProperty("tamed", horse.isTamed());
			row.addProperty("saddled", horse.getItemBySlot(EquipmentSlot.SADDLE).is(Items.SADDLE));
			row.addProperty("driving", horse.getControllingPassenger() == owner);
			row.addProperty("dog_alerted_to_wild_horse", dogAlertedToWildHorse);
			row.addProperty("dog_chased_ridden_horse", dogChasedRiddenHorse);
		}
		if (drill.equals("raid-defense")) {
			row.addProperty("villagers", alive(net.minecraft.world.entity.EntityType.VILLAGER));
			row.addProperty("enemies", alive(net.minecraft.world.entity.EntityType.PILLAGER));
		}
		if (drill.equals("first-night")) {
			row.addProperty("clock_multiplier", 10);
			row.addProperty("dawn", ticks >= 1_200);
			row.addProperty("sheltered", near(target, 1.25) && ownerInShelter());
		}
		if (drill.equals("one-block")) row.addProperty("fell", fell);
		if (drill.equals("clutch")) {
			row.addProperty("landed", owner.isAlive() && owner.getY() < origin.getY() + 2
					&& owner.getY() >= origin.getY() && (owner.onGround() || owner.isInWater()));
		}
		row.addProperty("health", owner.isAlive() ? hp : 0);
		row.addProperty("dead", !owner.isAlive());
		row.addProperty("lava_encounter", lavaEncounter);
		row.addProperty("creeper_blast", creeperBlast);
		row.addProperty("fall_failure", fallFailure);
		row.addProperty("health_lost", startHealth - (owner.isAlive() ? hp : 0));
		if (drill.equals("safe-descent")) row.addProperty("lava_encounters_survived", lavaEscapes);
		row.addProperty("submerged", submerged);
		row.addProperty("boarded", boarded);
		if (dog != null) {
			row.addProperty("dog_alive", dog.isAlive());
			row.addProperty("dog_regrouped", dog.isAlive() && dog.distanceTo(owner) <= 3);
			row.addProperty("dog_teleports", teleports);
			row.addProperty("dog_distance", dog.distanceTo(owner));
			row.addProperty("dog_farthest", farthestDog);
			row.addProperty("regroup_ticks", regroupTicks + (separatedAt < 0 ? 0 : ticks - separatedAt));
		}
		return row;
	}

	private int measure() {
		int mined = count(Items.RAW_IRON);
		return switch (drill) {
			case "one-block" -> fell ? 0 : (int) List.of(Items.DIRT, Items.OAK_LOG, Items.OAK_PLANKS,
					Items.MOSS_BLOCK, Items.PUMPKIN, Items.WHITE_WOOL).stream().filter(item -> count(item) > 0).count();
			case "tree" -> Math.min(remaining(Blocks.OAK_LOG), count(Items.OAK_LOG));
			case "nearest-tree" -> yes(near(target, 2.75));
			case "reach-log" -> yes(near(target, 2.4) && owner.onGround() && !owner.isInWater()
					&& Math.abs(owner.getY() - target.getY()) <= 1 && world.getBlockState(target).is(Blocks.OAK_LOG));
			case "ledge", "hole" -> yes(near(target, 1.6) && owner.getY() >= target.getY() - 0.1 && owner.onGround());
			case "safe-descent" -> owner.onGround() && !owner.isInLava() && !owner.isInWater()
					&& start.getY() - owner.blockPosition().getY() == progress + 1
					&& Math.abs(owner.getX() - (start.getX() + 0.5)) <= 5
					&& Math.abs(owner.getZ() - (start.getZ() + 0.5)) <= 5
					? Math.max(progress, Math.min(required, start.getY() - owner.blockPosition().getY())) : progress;
			case "climb" -> yes(near(target, 1.8) && owner.getY() >= target.getY() - 0.1 && owner.onGround());
			case "tunnel" -> near(target, 3) ? Math.min(required, count(Items.COBBLESTONE) / 2) : 0;
			case "vein", "strip-branch" -> mined;
			case "lava-dig" -> !ignited && hp == owner.getMaxHealth() ? mined : 0;
			case "swim" -> yes(submerged && near(target, 3) && owner.onGround() && !owner.isInWater());
			case "pet-zoo" -> {
				var a = (Sheep) actors.get(0);
				var b = (Sheep) actors.get(1);
				ledPair |= a.getLeashHolder() == owner && b.getLeashHolder() == owner && (!inPen(a) || !inPen(b));
				fed[0] |= a.isInLove();
				fed[1] |= b.isInLove();
				yield yes(ledPair && secured() && inPen(a) && inPen(b) && dog.isAlive()
						&& fed[0] && fed[1] && !world.getEntitiesOfClass(Sheep.class,
								new net.minecraft.world.phys.AABB(target).inflate(7, 2, 5),
								sheep -> sheep.isBaby() && inPen(sheep)).isEmpty());
			}
			case "shears" -> yes(actors.getFirst() instanceof Sheep sheep && sheep.isAlive() && sheep.isSheared()
					&& sheep.getColor() == DyeColor.PINK && count(Items.SHEARS) > 0 && count(Items.PINK_WOOL) > 0
					&& dog.isAlive());
			case "horse" -> {
				var horse = (Horse) actors.getFirst();
				boolean driving = horse.getControllingPassenger() == owner;
				boolean chasing = dog.isChasingPeacefulAnimal(horse);
				dogAlertedToWildHorse |= !horse.isTamed() && owner.getVehicle() != horse && chasing;
				dogChasedRiddenHorse |= driving && chasing;
				yield yes(horse.isAlive() && horse.isTamed() && horse.getItemBySlot(EquipmentSlot.SADDLE).is(Items.SADDLE)
						&& driving && horse.position().distanceTo(Vec3.atBottomCenterOf(target)) <= 2
						&& dogAtGoal() && !dogChasedRiddenHorse);
			}
			case "row" -> yes(boarded && owner.isPassenger() && near(target, 2.75));
			case "clutch" -> yes(owner.getY() < origin.getY() + 2 && owner.isInWater()
					&& count(Items.BUCKET) >= 1 && hp == owner.getMaxHealth());
			case "torches" -> count(Items.TORCH);
			case "smelt" -> count(Items.IRON_INGOT);
			case "stone-tools" -> count(Items.STONE_PICKAXE);
			case "eat" -> yes(owner.getFoodData().getFoodLevel() >= baselineFood + 5 && count(Items.COOKED_BEEF) < 4);
			case "light" -> (int) work.stream().filter(pos -> world.getBlockState(pos).is(Blocks.TORCH)).count();
			case "raid-defense" -> yes(alive(net.minecraft.world.entity.EntityType.PILLAGER) == 0
					&& alive(net.minecraft.world.entity.EntityType.VILLAGER) == 3);
			case "first-night" -> yes(ticks >= 1_200 && near(target, 1.25) && ownerInShelter());
			case "shelter" -> yes(near(target, 1.25) && ownerInShelter());
			case "shield" -> yes(owner.getOffhandItem().is(Items.SHIELD) && owner.getOffhandItem().getDamageValue() > 0 && hp > 0);
			case "creeper" -> yes(hp == startHealth && actors.getFirst().isAlive() && owner.distanceTo(actors.getFirst()) >= 8 + level);
			case "retreat" -> yes(actors.getFirst().isAlive() && owner.distanceTo(actors.getFirst()) >= 8 + level
					&& owner.position().distanceTo(Vec3.atBottomCenterOf(start)) >= 3);
			case "zombie", "skeleton", "night-group" -> yes(actors.stream().allMatch(actor -> !actor.isAlive()));
			case "pet-terrain" -> yes(near(target, 2) && dogAtGoal() && dog.getY() >= target.getY() - 0.2);
			case "pet-water" -> yes(near(target, 3) && dogAtGoal() && dogWet);
			case "pet-fire" -> yes(near(target, 2) && dogAtGoal() && !dog.isOnFire());
			case "regroup" -> yes(near(target, 3) && dogAtGoal());
			default -> throw new IllegalStateException(drill);
		};
	}

	private long alive(net.minecraft.world.entity.EntityType<?> type) {
		return actors.stream().filter(actor -> actor.getType() == type && actor.isAlive()).count();
	}

	private boolean ownerInShelter() {
		if (!world.getBlockState(target.above(2)).is(Blocks.OAK_PLANKS)) return false;
		int walls = 0;
		for (var direction : net.minecraft.core.Direction.Plane.HORIZONTAL) {
			var wall = target.relative(direction);
			if (world.getBlockState(wall).is(Blocks.OAK_PLANKS) && world.getBlockState(wall.above()).is(Blocks.OAK_PLANKS)) walls++;
		}
		return walls >= (drill.equals("first-night") ? 4 : 3);
	}

	private boolean inPen(Sheep sheep) {
		var pos = sheep.blockPosition();
		int x = (pos.getX() - work.get(3).getX()) * Integer.signum(target.getX() - origin.getX());
		return sheep.isAlive() && x > 0 && x < 7 && Math.abs(pos.getZ() - origin.getZ()) < 5 && pos.getY() == origin.getY();
	}

	private boolean secured() {
		var gate = world.getBlockState(work.get(3));
		return world.getBlockState(work.get(1)).is(Blocks.OAK_FENCE) && world.getBlockState(work.get(2)).is(Blocks.OAK_FENCE)
				&& gate.is(Blocks.OAK_FENCE_GATE) && !gate.getValue(net.minecraft.world.level.block.FenceGateBlock.OPEN);
	}

	private boolean dogAtGoal() {
		return dog != null && dog.isAlive() && dog.distanceTo(owner) <= 3 && teleports == 0;
	}

	private int remaining(Block block) {
		return (int) work.stream().filter(pos -> !world.getBlockState(pos).is(block)).count();
	}

	private int count(Item item) {
		return owner.getInventory().countItem(item);
	}

	private boolean near(BlockPos pos, double distance) {
		return owner.position().distanceTo(Vec3.atBottomCenterOf(pos)) <= distance;
	}

	private static int yes(boolean value) {
		return value ? 1 : 0;
	}
}
