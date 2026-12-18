package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.ExperienceOrb;
import net.minecraft.world.entity.monster.Monster;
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
	private final ExpeditionDojoLessonProgress progress;
	private int required = 1;
	private final List<Block> sequence = new ArrayList<>();
	private int nextBlock;
	private long dusk = -1;
	private long regenerated = -1;
	private String variant;
	private BlockPos bypass;

	ExpeditionDojoLesson(ServerLevel world, ServerPlayer owner, BlockPos center, Random random, String drill, int level) {
		this(world, owner, center, random, drill, level, player -> {}, 0, "open");
	}

	ExpeditionDojoLesson(ServerLevel world, ServerPlayer owner, BlockPos center, Random random, String drill, int level,
			java.util.function.Consumer<ServerPlayer> setStart, int mobAdjustment, String nearby) {
		this.world = world;
		this.owner = owner;
		this.drill = drill;
		this.level = level;
		this.origin = new BlockPos(center.getX() + random.nextInt(-9, 10), (drill.equals("clutch") ? 246 : 283) + random.nextInt(7),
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
			case "one-block" -> {
				for (var pos : List.copyOf(before.keySet())) world.setBlock(pos, Blocks.AIR.defaultBlockState(), Block.UPDATE_CLIENTS);
				target = origin.below();
				sequence.addAll(List.of(Blocks.DIRT, Blocks.OAK_LOG, Blocks.OAK_PLANKS,
						Blocks.MOSS_BLOCK, Blocks.PUMPKIN, Blocks.WHITE_WOOL));
				java.util.Collections.shuffle(sequence, random);
				required = Math.min(sequence.size(), level + 1);
				world.setBlockAndUpdate(target, sequence.getFirst().defaultBlockState());
				nextBlock = 1;
			}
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
			case "raid-defense" -> buildVillage();
			case "pet-zoo" -> {
				buildPaddock();
				int entry = 4 + level;
				target = at(entry + 5, 0, 0);
				for (int z = -4; z <= 4; z++) {
					if (Math.abs(z) > 1) put(entry, 0, z, Blocks.OAK_FENCE);
					put(entry + 7, 0, z, Blocks.OAK_FENCE);
				}
				work.add(put(0, 0, -2, Blocks.CRAFTING_TABLE));
				work.add(at(entry, 0, -1));
				work.add(at(entry, 0, 1));
				work.add(at(entry, 0, 0));
				kit(Items.STRING, 5);
				kit(Items.OAK_FENCE, 2);
				kit(Items.OAK_FENCE_GATE, 1);
				kit(Items.WHEAT, 2);
				spawn(EntityType.SHEEP, at(2, 0, -1));
				spawn(EntityType.SHEEP, at(2, 0, 1));
			}
			case "shears" -> {
				buildPaddock();
				kit(Items.IRON_INGOT, 2);
				kit(Items.PINK_DYE, 1);
				target = at(2 + level, 0, random.nextInt(-2, 3));
				spawn(EntityType.SHEEP, target).setColor(net.minecraft.world.item.DyeColor.WHITE);
			}
			case "horse" -> {
				target = at(10 + level, 0, 0);
				put(10 + level, -1, 0, Blocks.GOLD_BLOCK);
				buildPaddock();
				spawn(EntityType.HORSE, at(3, 0, random.nextInt(-2, 3)));
				var saddle = new ItemEntity(world, start.getX() + 0.5, start.getY(), start.getZ() + 0.5,
						new ItemStack(Items.SADDLE));
				saddle.setDeltaMovement(Vec3.ZERO);
				world.addFreshEntity(saddle);
			}
			case "first-night" -> {
				world.setDayTime(12_000);
				target = at(4, 0, 0);
				for (int y = 0; y < 4; y++) work.add(put(1, y, 0, Blocks.OAK_LOG));
			}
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
			case "zombie", "skeleton", "creeper", "night-group", "shield", "retreat" -> buildCombat(random, mobAdjustment);
			default -> throw new IllegalArgumentException("Unknown dojo lesson " + drill);
		}
		if (!nearby.equals("open")) buildNearbyCover(nearby);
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
		if (drill.equals("shears") || drill.equals("horse") || drill.startsWith("pet-") || drill.equals("regroup")) {
			dog = spawn(ModEntities.MUSHROOM_YORKIE, drill.equals("regroup") ? target : at(-2, 0, 0));
			dog.claimFor(owner);
		}
		setStart.accept(owner);
		progress = new ExpeditionDojoLessonProgress(world, owner, drill, level, origin,
				start, target, required, work, actors, dog);
	}

	private void buildPaddock() {
		for (int x = -7; x <= 17; x++) {
			put(x, 0, -5, Blocks.OAK_FENCE);
			put(x, 0, 5, Blocks.OAK_FENCE);
		}
		for (int z = -4; z <= 4; z++) {
			put(-7, 0, z, Blocks.OAK_FENCE);
			put(17, 0, z, Blocks.OAK_FENCE);
		}
	}

	private void buildNearbyCover(String nearby) {
		if (nearby.equals("ruin")) {
			floor(-6, -4, -2, 2, 0, Blocks.COBBLESTONE_STAIRS);
			floor(-6, -6, -2, 2, 1, Blocks.MOSSY_COBBLESTONE);
		} else {
			floor(-7, -4, -2, 2, 2, Blocks.STONE);
			floor(-7, -4, -2, -2, 1, Blocks.STONE);
			floor(-7, -4, 2, 2, 1, Blocks.STONE);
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
		int drop = 10 + 10 * level;
		// Keep the entire drop inside build height and clear any high mountain in the flight path.
		for (int x = -2; x <= 9; x++) for (int z = -2; z <= 2; z++) {
			for (int y = 0; y <= drop + 2; y++) put(x, y, z, Blocks.AIR);
		}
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

	private void buildVillage() {
		kit(Items.STONE_SWORD, 1);
		owner.setItemSlot(EquipmentSlot.OFFHAND, new ItemStack(Items.SHIELD));
		target = at(10, 0, 0);
		// Two roofed huts face the plaza. Rails keep fleeing villagers on the floating arena.
		for (int x = -8; x <= 17; x++) for (int z : new int[]{-6, 6}) put(x, 0, z, Blocks.OAK_FENCE);
		for (int z = -5; z <= 5; z++) for (int x : new int[]{-8, 17}) put(x, 0, z, Blocks.OAK_FENCE);
		for (int lane : new int[]{-3, 3}) {
			for (int y = 0; y < 3; y++) {
				for (int x = -6; x <= -2; x++) {
					put(x, y, lane - 2, Blocks.OAK_PLANKS);
					put(x, y, lane + 2, Blocks.OAK_PLANKS);
				}
				for (int z = lane - 1; z <= lane + 1; z++) {
					put(-6, y, z, Blocks.COBBLESTONE);
					if (z != lane || y == 2) put(-2, y, z, Blocks.OAK_PLANKS);
				}
			}
			floor(-6, -2, lane - 2, lane + 2, 3, Blocks.OAK_PLANKS);
			put(-5, 0, lane, Blocks.COMPOSTER);
		}
		put(-4, 0, 0, Blocks.BELL);
		for (int z : new int[]{-3, 0, 3}) spawn(EntityType.VILLAGER, at(-1, 0, z));
		for (int i = 0; i < level; i++) {
			var raider = spawn(EntityType.PILLAGER, at(10, 0, 2 * i - level + 1));
			raider.setItemSlot(EquipmentSlot.MAINHAND, new ItemStack(Items.CROSSBOW));
			raider.setTarget(owner);
		}
	}

	private void buildCombat(Random random, int mobAdjustment) {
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
				for (int i = 0; i < level + 1 + mobAdjustment; i++) spawn(EntityType.ZOMBIE, at(range, 0, i % 2 == 0 ? 2 : -2));
			}
			default -> spawn(EntityType.ZOMBIE, target);
		}
		if (drill.equals("skeleton")) {
			kit(Items.BOW, 1);
			kit(Items.ARROW, 12);
		}
	}

	long monsterCount() {
		return actors.stream().filter(Monster.class::isInstance).count();
	}

	void start() {
		progress.start();
		if (drill.equals("first-night")) dusk = world.getGameTime();
	}

	JsonObject layout(int attempt, int key) {
		return progress.layout(attempt, key, variant, bypass, fingerprint());
	}

	JsonObject observe() {
		if (dusk >= 0) {
			long elapsed = world.getGameTime() - dusk;
			world.setDayTime(12_000 + 10 * elapsed);
			if (elapsed >= 500 && actors.isEmpty()) {
				for (int i = 0; i < level; i++) spawn(EntityType.ZOMBIE, at(-6, 0, i - 2)).setTarget(owner);
			}
		}
		if (!sequence.isEmpty() && world.getBlockState(target).isAir()) {
			world.setBlockAndUpdate(target, sequence.get(nextBlock++ % required).defaultBlockState());
			regenerated = world.getGameTime();
			for (var drop : world.getEntitiesOfClass(ItemEntity.class, new AABB(target))) {
				drop.setPos(drop.getX(), origin.getY() + 0.1, drop.getZ());
			}
		}
		// The client predicts air during the break. Resolve a shallow overlap with the
		// replacement block for a few ticks, never a player who left its footprint.
		if (regenerated >= 0 && world.getGameTime() - regenerated <= 4 && owner.getY() < origin.getY()
				&& owner.getY() > origin.getY() - 0.5 && owner.blockPosition().equals(target)) {
			owner.teleportTo(owner.getX(), origin.getY(), owner.getZ());
			owner.setDeltaMovement(Vec3.ZERO);
		}
		return progress.observe();
	}

	void clear() {
		if (drill.equals("pet-zoo")) {
			for (var lamb : world.getEntitiesOfClass(net.minecraft.world.entity.animal.sheep.Sheep.class,
					new AABB(origin).inflate(24, 4, 24), sheep -> sheep.isBaby())) lamb.discard();
		}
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
}
