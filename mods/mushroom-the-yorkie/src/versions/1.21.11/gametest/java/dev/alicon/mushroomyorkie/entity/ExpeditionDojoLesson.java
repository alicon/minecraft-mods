package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import net.minecraft.tags.DamageTypeTags;
import net.minecraft.world.damagesource.DamageTypes;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.ExperienceOrb;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

/** Small, disposable arenas. The server witnesses the task while the client plays through ordinary inputs. */
final class ExpeditionDojoLesson {
	private final ServerLevel world;
	private final ServerPlayer owner;
	private final String drill;
	private final int level;
	private final BlockPos origin;
	private final int side;
	private final List<BlockPos> work = new ArrayList<>();
	private final List<Entity> actors = new ArrayList<>();
	private final Map<BlockPos, BlockState> before = new LinkedHashMap<>();
	private BlockPos start;
	private BlockPos target;
	private MushroomYorkieEntity dog;
	private Vec3 lastDog;
	private long started;
	private int baselineFood;
	private float hp;
	private boolean submerged;
	private boolean dogWet;
	private boolean boarded;
	private boolean ignited;
	private boolean completed;
	private int progress;
	private int required = 1;
	private int ticks;
	private int teleports;
	private int separatedAt = -1;
	private int regroupTicks;
	private double farthestDog;
	private String variant;
	private BlockPos bypass;
	private float startHealth;
	private boolean inLava;
	private int lavaEscapes;
	private boolean lavaEncounter;
	private boolean creeperBlast;
	private boolean fallFailure;

	ExpeditionDojoLesson(ServerLevel world, ServerPlayer owner, BlockPos center, Random random, String drill, int level) {
		this.world = world;
		this.owner = owner;
		this.drill = drill;
		this.level = level;
		this.origin = new BlockPos(center.getX() + random.nextInt(-9, 10), 283 + random.nextInt(7),
				center.getZ() + random.nextInt(-9, 10));
		this.side = random.nextBoolean() ? 1 : -1;
		this.start = at(0, 0, 0);
		this.target = at(6 + level, 0, 0);
		owner.getInventory().clearContent();
		owner.getInventory().setSelectedSlot(0);
		for (int x = -8; x <= 17; x++) for (int y = 0; y <= 4; y++) for (int z = -6; z <= 6; z++) {
			BlockPos pos = at(x, y, z);
			before.put(pos, world.getBlockState(pos));
		}
		Block flooring = List.of(Blocks.SMOOTH_STONE, Blocks.POLISHED_ANDESITE, Blocks.TUFF)
				.get(random.nextInt(3));
		floor(-8, 17, -6, 6, -1, flooring);
		for (int x = -7; x < 16; x++) {
			if (random.nextInt(4) == 0) put(x, 0, random.nextBoolean() ? -5 : 5, Blocks.TUFF);
		}
		switch (drill) {
			case "climb", "pet-terrain" -> buildClimb(random);
			case "reach-log" -> buildLogAccess(random);
			case "ledge" -> buildLedge(random);
			case "hole" -> buildHole(random);
			case "safe-descent" -> buildDescent(random);
			case "tunnel", "strip-branch", "lava-dig", "vein" -> buildMine(random);
			case "swim", "row", "pet-water" -> buildPool(random);
			case "clutch" -> buildDrop();
			case "tree", "nearest-tree" -> buildTrees(random);
			case "stone-tools" -> {
				kit(Items.OAK_LOG, 4);
				for (int x = 2; x <= 4 + level; x++) work.add(put(x, 0, 2, Blocks.STONE));
			}
			case "torches" -> {
				kit(Items.OAK_LOG, 2);
				kit(Items.COAL, level);
				required = 4 * level;
			}
			case "smelt" -> {
				put(2, 0, 0, Blocks.FURNACE);
				work.add(at(2, 0, 0));
				kit(Items.RAW_IRON, level);
				kit(Items.COAL, 2);
				required = level;
			}
			case "light" -> {
				kit(Items.TORCH, 12);
				required = 1 + level;
				floor(2, 15, -2, 2, 3, Blocks.BLACKSTONE);
				for (int x = 2; x <= 15; x++) {
					for (int y = 0; y <= 2; y++) {
						put(x, y, -2, Blocks.BLACKSTONE);
						put(x, y, 2, Blocks.BLACKSTONE);
					}
				}
				for (int x = 3; x <= 3 + level; x++) work.add(at(x, 0, 0));
			}
			case "eat" -> kit(Items.COOKED_BEEF, 4);
			case "shelter" -> {
				kit(Items.OAK_PLANKS, 20);
				target = at(4, 0, 0);
			}
			case "pet-fire" -> {
				for (int x = 3; x <= 3 + level; x++) {
					put(x, -1, 1, Blocks.NETHERRACK);
					put(x, 0, 1, Blocks.FIRE);
					put(x, -1, -2, Blocks.NETHERRACK);
					put(x, 0, -2, Blocks.FIRE);
				}
			}
			case "regroup" -> target = at(7 + Math.min(3, level), 0, 2);
			case "zombie", "skeleton", "creeper", "night-group", "shield", "retreat" -> buildCombat(random);
			default -> throw new IllegalArgumentException("Unknown dojo lesson " + drill);
		}
		owner.teleportTo(start.getX() + 0.5, start.getY(), start.getZ() + 0.5);
		owner.setDeltaMovement(Vec3.ZERO);
		owner.setYRot(side > 0 ? -90 : 90);
		owner.setXRot(0);
		owner.resetFallDistance();
		owner.setHealth(drill.equals("retreat") ? 5 + (6 - level) : owner.getMaxHealth());
		owner.clearFire();
		owner.removeAllEffects();
		owner.getFoodData().setFoodLevel(drill.equals("eat") ? 6 + level + random.nextInt(3) : 20);
		owner.getFoodData().setSaturation(0);
		owner.setAirSupply(owner.getMaxAirSupply());
		hp = startHealth = owner.getHealth();
		baselineFood = owner.getFoodData().getFoodLevel();
		if (drill.startsWith("pet-") || drill.equals("regroup")) {
			dog = spawn(ModEntities.MUSHROOM_YORKIE, drill.equals("regroup") ? target : at(-2, 0, 0));
			dog.claimFor(owner);
			lastDog = dog.position();
		}
	}

	private void buildClimb(Random random) {
		int width = 1 + random.nextInt(2);
		int height = 0;
		int ledge = level > 2 && drill.equals("climb") ? 2 + random.nextInt(level - 1) : -1;
		for (int x = 1; x <= level + 2; x++) {
			height += x == ledge ? 2 : 1;
			for (int z = -width; z <= width; z++) {
				for (int y = 0; y < height; y++) put(x, y, z, Blocks.DIRT);
			}
		}
		target = at(level + 2, height, 0);
		if (drill.equals("climb")) {
			kit(Items.STONE_SHOVEL, 1);
			kit(Items.DIRT, 12);
		}
	}

	private void buildLogAccess(Random random) {
		variant = List.of("uphill", "water", "leaves").get(random.nextInt(3));
		int length = 4 + level + random.nextInt(3);
		if ("water".equals(variant)) {
			floor(1, length - 2, -6, 6, -1, Blocks.WATER);
			floor(1, length - 2, -6, 6, -2, Blocks.STONE);
		} else if ("uphill".equals(variant)) {
			floor(length - 3, length + 2, -2, 2, 0, Blocks.DIRT);
			floor(length - 2, length + 2, -2, 2, 1, Blocks.DIRT);
		} else {
			for (int y = 0; y <= 2; y++) floor(length - 2, length - 1, -2, 2, y, Blocks.OAK_LEAVES);
		}
		int height = "uphill".equals(variant) ? 2 : 0;
		target = at(length, height, 0);
		for (int y = height; y < height + 3; y++) put(length, y, 0, Blocks.OAK_LOG);
		bypass = at("uphill".equals(variant) ? length - 3 : 0, "uphill".equals(variant) ? 1 : 0, 3);
		kit(Items.STONE_SHOVEL, 1);
		kit(Items.STONE_HOE, 1);
	}

	private void buildLedge(Random random) {
		int lip = 2 + random.nextInt(3);
		int width = 1 + random.nextInt(Math.min(3, level + 1));
		floor(lip, lip + 5, -width, width, 0, Blocks.DIRT);
		floor(lip, lip + 5, -width, width, 1, Blocks.DIRT);
		int rampLane = (width + 1) * (random.nextBoolean() ? 1 : -1);
		put(lip + 1, 0, rampLane, Blocks.DIRT);
		bypass = at(lip + 1, 1, rampLane);
		target = at(lip + 3, 2, 0);
		kit(Items.STONE_SHOVEL, 1);
		kit(Items.DIRT, 12);
	}

	private void buildHole(Random random) {
		int radius = 2 + random.nextInt(2);
		for (int y = 0; y < 3; y++) {
			for (int z = -radius; z <= radius; z++) {
				put(-radius, y, z, Blocks.DIRT);
				put(radius, y, z, Blocks.DIRT);
				put(z, y, -radius, Blocks.DIRT);
				put(z, y, radius, Blocks.DIRT);
			}
		}
		put(radius - 2, 0, 0, Blocks.DIRT);
		put(radius - 1, 0, 0, Blocks.DIRT);
		put(radius - 1, 1, 0, Blocks.DIRT);
		if (radius == 2) start = at(0, 0, -1);
		target = at(radius, 3, 0);
		bypass = at(radius - 2, 1, 0);
		kit(Items.DIRT, 8);
	}

	private void buildDescent(Random random) {
		required = 40;
		for (int y = -required - 2; y < 0; y++) {
			floor(-5, 5, -5, 5, y, y > -5 ? Blocks.DIRT : Blocks.STONE);
		}
		put(3, -5 - random.nextInt(3), 3, Blocks.GRAVEL);
		put(random.nextInt(2), -11 - random.nextInt(4), 1, Blocks.AIR);
		put(1, -19 - random.nextInt(5), random.nextInt(2), Blocks.LAVA);
		put(1, -7 - level, 0, Blocks.GRAVEL);
		// The owner never needs to dig through a platform material other than the terrain itself.
		floor(-5, 5, -5, 5, -1, Blocks.DIRT);
		target = at(0, -required, 0);
		kit(Items.IRON_PICKAXE, 1);
		kit(Items.IRON_SHOVEL, 1);
		kit(Items.WATER_BUCKET, 1);
		kit(Items.COBBLESTONE, 32);
	}

	private void buildMine(Random random) {
		kit(Items.STONE_PICKAXE, 1);
		int depth = 2 + level + random.nextInt(2);
		required = drill.equals("tunnel") ? depth : 1 + level;
		for (int i = 0; i < depth; i++) {
			int x = 2 + i;
			boolean ore = i < required && !drill.equals("tunnel");
			work.add(put(x, 0, 0, ore ? Blocks.IRON_ORE : Blocks.STONE));
			work.add(put(x, 1, 0, Blocks.STONE));
			if (!drill.equals("vein")) {
				put(x, 0, 1, Blocks.STONE);
				put(x, 0, -1, Blocks.STONE);
				put(x, 2, 0, Blocks.STONE);
			}
			if (drill.equals("lava-dig") && i % 2 == 1) {
				put(x, 0, 2, Blocks.LAVA);
				put(x, 0, 3, Blocks.STONE);
				put(x - 1, 0, 2, Blocks.STONE);
				put(x + 1, 0, 2, Blocks.STONE);
			}
		}
		target = at(depth + 3, 0, 0);
	}

	private void buildPool(Random random) {
		int length = 5 + level + random.nextInt(3);
		int depth = 3 + level / 2;
		floor(2, length, -3, 3, -depth, Blocks.STONE);
		for (int y = -depth + 1; y <= -1; y++) {
			floor(2, length, -2, 2, y, Blocks.WATER);
			for (int x = 1; x <= length + 1; x++) {
				put(x, y, -3, Blocks.STONE);
				put(x, y, 3, Blocks.STONE);
			}
			for (int z = -2; z <= 2; z++) {
				put(1, y, z, Blocks.STONE);
				put(length + 1, y, z, Blocks.STONE);
			}
		}
		target = at(drill.equals("row") ? length : length + 2, 0, 0);
		if (drill.equals("row")) spawn(EntityType.OAK_BOAT, at(2, -1, 0));
	}

	private void buildDrop() {
		int drop = 8 + 3 * level;
		start = at(0, drop, 0);
		floor(-2, 1, -1, 1, drop - 1, Blocks.STONE);
		target = at(4, 0, 0);
		kit(Items.WATER_BUCKET, 1);
	}

	private void buildTrees(Random random) {
		int near = 4 + level;
		target = at(near, 0, 0);
		int height = Math.min(7, 2 + level + random.nextInt(2));
		for (int y = 0; y < height; y++) work.add(put(near, y, 0, Blocks.OAK_LOG));
		if (drill.equals("nearest-tree")) {
			for (int x : new int[]{near + 3, near + 6}) {
				for (int y = 0; y < 3; y++) put(x, y, 3, Blocks.OAK_LOG);
			}
		} else {
			kit(Items.STONE_AXE, 1);
			kit(Items.DIRT, 8);
			required = height;
		}
	}

	private void buildCombat(Random random) {
		kit(Items.STONE_SWORD, 1);
		if (List.of("zombie", "skeleton").contains(drill)) {
			owner.setItemSlot(EquipmentSlot.OFFHAND, new ItemStack(Items.SHIELD));
		}
		int range = drill.equals("skeleton") ? 7 + level : 4 + random.nextInt(3);
		target = at(range, 0, 0);
		switch (drill) {
			case "skeleton" -> spawn(EntityType.SKELETON, target).setItemSlot(EquipmentSlot.MAINHAND, new ItemStack(Items.BOW));
			case "creeper" -> spawn(EntityType.CREEPER, target);
			case "shield" -> {
				owner.setItemSlot(EquipmentSlot.OFFHAND, new ItemStack(Items.SHIELD));
				spawn(EntityType.ZOMBIE, target);
			}
			case "night-group" -> {
				spawn(EntityType.SKELETON, target).setItemSlot(EquipmentSlot.MAINHAND, new ItemStack(Items.BOW));
				for (int i = 0; i < level + 1; i++) spawn(EntityType.ZOMBIE, at(range, 0, i % 2 == 0 ? 2 : -2));
			}
			default -> spawn(EntityType.ZOMBIE, target);
		}
		if (drill.equals("skeleton")) {
			kit(Items.BOW, 1);
			kit(Items.ARROW, 12);
		}
	}

	void start() {
		started = world.getGameTime();
	}

	JsonObject layout(int attempt, int key) {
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
			case "smelt" -> 1_250;
			case "safe-descent" -> 2_000;
			case "reach-log", "ledge", "hole", "creeper" -> 260;
			case "zombie", "skeleton", "tree", "pet-terrain" -> 360;
			case "shelter", "night-group", "strip-branch" -> 1_000;
			default -> 650;
		});
		row.add("start", coords(start));
		if (variant != null) row.addProperty("variant", variant);
		if (bypass != null) row.add("bypass", coords(bypass));
		if (!drill.equals("nearest-tree")) {
			row.add("target", coords(target));
			var blocks = new JsonArray();
			for (var pos : work) blocks.add(coords(pos));
			row.add("work", blocks);
		}
		if (dog != null) row.addProperty("dog", dog.getId());
		if (drill.equals("row")) row.addProperty("boat", actors.getFirst().getId());
		row.addProperty("fingerprint", "%016x".formatted(fingerprint()));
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
			progress = measure();
			completed = progress >= required;
		}
		var row = new JsonObject();
		row.addProperty("progress", progress);
		row.addProperty("required", required);
		row.addProperty("ticks", ticks);
		row.addProperty("completed", completed);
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
			case "row" -> yes(boarded && owner.isPassenger() && near(target, 2.75));
			case "clutch" -> yes(owner.getY() < origin.getY() + 2 && owner.isInWater()
					&& count(Items.BUCKET) >= 1 && hp == owner.getMaxHealth());
			case "torches" -> count(Items.TORCH);
			case "smelt" -> count(Items.IRON_INGOT);
			case "stone-tools" -> count(Items.STONE_PICKAXE);
			case "eat" -> yes(owner.getFoodData().getFoodLevel() >= baselineFood + 5 && count(Items.COOKED_BEEF) < 4);
			case "light" -> (int) work.stream().filter(pos -> world.getBlockState(pos).is(Blocks.TORCH)).count();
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

	private boolean ownerInShelter() {
		if (!world.getBlockState(target.above(2)).is(Blocks.OAK_PLANKS)) return false;
		int walls = 0;
		for (var direction : net.minecraft.core.Direction.Plane.HORIZONTAL) {
			var wall = target.relative(direction);
			if (world.getBlockState(wall).is(Blocks.OAK_PLANKS) && world.getBlockState(wall.above()).is(Blocks.OAK_PLANKS)) walls++;
		}
		return walls >= 3;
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

	void clear() {
		for (var actor : actors) actor.discard();
		var drops = new AABB(origin).inflate(24, drill.equals("safe-descent") ? 46 : 25, 24);
		for (var item : world.getEntitiesOfClass(ItemEntity.class, drops)) item.discard();
		for (var xp : world.getEntitiesOfClass(ExperienceOrb.class, drops)) xp.discard();
		for (var entry : before.entrySet()) {
			if (world.getBlockState(entry.getKey()) != entry.getValue()) {
				world.setBlock(entry.getKey(), entry.getValue(), Block.UPDATE_CLIENTS);
			}
		}
	}

	private void kit(Item item, int quantity) {
		owner.getInventory().add(new ItemStack(item, quantity));
	}

	private <T extends Entity> T spawn(EntityType<T> type, BlockPos pos) {
		T entity = java.util.Objects.requireNonNull(type.create(world, EntitySpawnReason.TRIGGERED));
		entity.setPos(Vec3.atBottomCenterOf(pos));
		world.addFreshEntity(entity);
		actors.add(entity);
		return entity;
	}

	private void floor(int x0, int x1, int z0, int z1, int y, Block block) {
		for (int x = x0; x <= x1; x++) for (int z = z0; z <= z1; z++) put(x, y, z, block);
	}

	private BlockPos put(int x, int y, int z, Block block) {
		var pos = at(x, y, z);
		before.putIfAbsent(pos, world.getBlockState(pos));
		world.setBlock(pos, block.defaultBlockState(), Block.UPDATE_CLIENTS);
		return pos;
	}

	private BlockPos at(int x, int y, int z) {
		return origin.offset(x * side, y, z * side);
	}

	private long fingerprint() {
		long hash = origin.asLong() ^ drill.hashCode() ^ level;
		for (var pos : before.keySet()) hash = 31 * hash + pos.asLong() + Block.getId(world.getBlockState(pos));
		return 31 * hash + start.asLong() + target.asLong();
	}

	private static JsonArray coords(BlockPos pos) {
		var row = new JsonArray();
		row.add(pos.getX());
		row.add(pos.getY());
		row.add(pos.getZ());
		return row;
	}
}
