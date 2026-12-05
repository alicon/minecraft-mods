package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.damagesource.DamageTypes;
import net.minecraft.world.effect.MobEffects;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.ChestBlock;
import net.minecraft.world.level.block.BubbleColumnBlock;
import net.minecraft.world.level.block.KelpBlock;
import net.minecraft.world.level.block.LiquidBlock;
import net.minecraft.world.level.block.entity.ChestBlockEntity;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.phys.Vec3;

final class ExpeditionDeepDiveClientScenario {
	private static final int SURFACE = 63;
	private static final int SEABED = 28;
	private static final int MAX_TICKS = 4_800;
	private static final int SAMPLE_TICKS = 5;

	private ExpeditionDeepDiveClientScenario() {}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			Consumer<UUID> identifyDog, ExpeditionCreativeKit kit) throws IOException {
		String profile = System.getenv().getOrDefault("MUSHROOM_EXPEDITION_DIVE_PROFILE", "wreck");
		if (!List.of("wreck", "ruin", "currents").contains(profile)) throw new IllegalArgumentException("Unknown dive profile " + profile);
		int paws = switch (System.getenv().getOrDefault("MUSHROOM_EXPEDITION_DIVE_TIER", "untrained")) {
			case "untrained" -> 0;
			case "trained" -> MushroomDiveTraining.TRAINED;
			case "master" -> MushroomDiveTraining.MASTER;
			default -> throw new IllegalArgumentException("Unknown dive training tier");
		};
		var fixture = server.computeOnServer(minecraft -> build(minecraft.overworld(),
				minecraft.getPlayerList().getPlayer(ownerId), profile, kit, paws));
		var dog = fixture.dog();
		identifyDog.accept(dog.getUUID());
		var dogDrowned = new AtomicBoolean();
		ServerLivingEntityEvents.AFTER_DEATH.register((entity, source) -> {
			if (entity == dog && source.is(DamageTypes.DROWN)) dogDrowned.set(true);
		});
		context.waitFor(client -> client.player.onGround() && client.player.blockPosition().equals(fixture.deck())
				&& client.level.getEntity(dog.getId()) instanceof MushroomYorkieEntity replica
				&& replica.getDiveTrainingPaws() == paws);
		var config = new JsonObject();
		config.addProperty("profile", profile);
		config.addProperty("dog_training_tier", MushroomDiveTraining.tier(paws));
		config.addProperty("dog_training_paws", paws);
		config.addProperty("surface_y", SURFACE);
		config.addProperty("floor_y", SEABED);
		config.add("deck", coords(fixture.deck()));
		config.add("entry", coords(fixture.entry()));
		config.add("up", coords(fixture.up()));
		config.add("down", coords(fixture.down()));
		config.add("chest", coords(fixture.chest()));
		config.add("prismarine", coords(fixture.prismarine()));
		if (fixture.kelpProbe() != null) config.add("kelp_probe", coords(fixture.kelpProbe()));
		var probes = new JsonArray();
		for (Probe probe : fixture.probes()) {
			var row = new JsonObject();
			row.addProperty("item", probe.item());
			row.addProperty("face", probe.face());
			row.add("target", coords(probe.target()));
			row.add("support", coords(probe.support()));
			probes.add(row);
		}
		config.add("probes", probes);
		Files.writeString(status.resolveSibling("deep-dive-fixture.json"), config.toString());
		var live = status.resolveSibling("deep-dive-live.json");
		var scorePath = status.resolveSibling("deep-dive-native.json");
		var monitor = new Monitor(fixture);
		var screenshotRequest = status.resolveSibling("deep-dive-screenshot");
		boolean screenshotTaken = false;
		Files.writeString(status, "ready");
		for (int tick = 0; tick < MAX_TICKS; tick += SAMPLE_TICKS) {
			String result = Files.readString(status);
			var state = server.computeOnServer(minecraft -> monitor.observe(minecraft.overworld(),
					minecraft.getPlayerList().getPlayer(ownerId)));
			var temp = live.resolveSibling("deep-dive-live.tmp");
			Files.writeString(temp, state.toString());
			Files.move(temp, live, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
			if (!screenshotTaken && Files.isRegularFile(screenshotRequest)) {
				context.takeScreenshot("expedition-survival-deep-dive-ruins");
				screenshotTaken = true;
			}
			if ("finished".equals(result) || "failed".equals(result) || tick >= MAX_TICKS - SAMPLE_TICKS) {
				var score = server.computeOnServer(minecraft -> monitor.score(minecraft.overworld(),
						minecraft.getPlayerList().getPlayer(ownerId), profile, dogDrowned.get(), "finished".equals(result)));
				Files.writeString(scorePath, score.toString());
				context.takeScreenshot("expedition-survival-deep-dive-return");
				if (!score.get("passed").getAsBoolean()) throw new AssertionError("Deep dive native outcome: " + score);
				System.out.println("Expedition native deep dive passed: " + score);
				return;
			}
			context.waitTicks(SAMPLE_TICKS);
		}
	}

	private static Fixture build(ServerLevel level, ServerPlayer owner, String profile, ExpeditionCreativeKit kit, int paws) {
		level.getGameRules().set(GameRules.SPAWN_MOBS, false, level.getServer());
		level.setWeatherParameters(6_000, 0, false, false);
		level.setDayTime(4_000);
		int x = owner.blockPosition().getX();
		int z = owner.blockPosition().getZ();
		var floor = new BlockPos(x, SEABED, z);
		for (var pos : BlockPos.betweenClosed(floor.offset(-9, 0, -7), floor.offset(9, SURFACE - SEABED + 3, 7))) {
			boolean perimeter = Math.abs(pos.getX() - x) == 9 || Math.abs(pos.getZ() - z) == 7;
			boolean pier = pos.getX() <= x - 6 && Math.abs(pos.getZ() - z) <= 2 && pos.getY() == SURFACE;
			var block = pos.getY() == SEABED ? Blocks.SAND : pier ? Blocks.OAK_PLANKS
					: pos.getY() > SURFACE ? Blocks.AIR : perimeter ? Blocks.STONE : Blocks.WATER;
			level.setBlock(pos, block.defaultBlockState(), 2);
		}
		var deck = new BlockPos(x - 6, SURFACE + 1, z);
		var entry = profile.equals("currents") ? deck.offset(2, 0, 2) : deck.east(2);
		var chamber = floor.east(6);
		for (BlockPos pos : BlockPos.betweenClosed(chamber.offset(-1, 1, 1), chamber.offset(2, 4, 4))) {
			if (pos.getX() == x + 5 || pos.getX() == x + 8 || pos.getZ() == z + 1 || pos.getZ() == z + 4
					|| pos.getY() == SEABED + 4) level.setBlock(pos, Blocks.GLASS.defaultBlockState(), 2);
		}
		if (profile.equals("ruin")) {
			var drowned = EntityType.DROWNED.create(level, EntitySpawnReason.TRIGGERED);
			if (drowned != null) {
				drowned.setPersistenceRequired();
				drowned.setPos(Vec3.atBottomCenterOf(chamber.offset(0, 1, 2)));
				level.addFreshEntity(drowned);
			}
		}

		var chest = floor.offset(-3, 1, -1);
		for (int dz = -3; dz <= -1; dz++) {
			level.setBlockAndUpdate(floor.offset(-3, 0, dz), Blocks.DARK_OAK_PLANKS.defaultBlockState());
			level.setBlockAndUpdate(floor.offset(-4, 1, dz), Blocks.OAK_LOG.defaultBlockState());
		}
		level.setBlockAndUpdate(chest, Blocks.CHEST.defaultBlockState()
				.setValue(ChestBlock.WATERLOGGED, true));
		if (!(level.getBlockEntity(chest) instanceof ChestBlockEntity storage)) throw new IllegalStateException("Missing wreck chest");
		storage.setItem(3, new ItemStack(Items.NAUTILUS_SHELL));
		storage.setItem(11, new ItemStack(Items.GOLD_INGOT, 3));
		storage.setChanged();
		var prismarine = floor.offset(-3, 1, 1);
		level.setBlockAndUpdate(prismarine, Blocks.PRISMARINE.defaultBlockState());
		for (int dx = -4; dx <= 4; dx += 2) {
			level.setBlockAndUpdate(floor.offset(dx, 0, -3), Blocks.SEA_LANTERN.defaultBlockState());
			level.setBlockAndUpdate(floor.offset(dx, 0, 3), Blocks.SEA_LANTERN.defaultBlockState());
		}

		var up = floor.offset(0, 0, -2);
		var down = floor.offset(-4, 0, 2);
		BlockPos kelpProbe = null;
		if (profile.equals("currents")) {
			level.setBlockAndUpdate(up, Blocks.SOUL_SAND.defaultBlockState());
			level.setBlockAndUpdate(down, Blocks.MAGMA_BLOCK.defaultBlockState());
			BubbleColumnBlock.updateColumn(level, up.above(), level.getBlockState(up));
			BubbleColumnBlock.updateColumn(level, down.above(), level.getBlockState(down));
			kelpProbe = floor.offset(0, 1, 1);
			level.setBlockAndUpdate(kelpProbe.below(), Blocks.SAND.defaultBlockState());
			for (Direction side : Direction.Plane.HORIZONTAL) {
				level.setBlockAndUpdate(kelpProbe.relative(side), Blocks.GLASS.defaultBlockState());
				level.setBlockAndUpdate(kelpProbe.above().relative(side), Blocks.GLASS.defaultBlockState());
			}
			var flowing = Blocks.WATER.defaultBlockState().setValue(LiquidBlock.LEVEL, 8);
			level.setBlockAndUpdate(kelpProbe, flowing);
			level.setBlockAndUpdate(kelpProbe.above(), flowing);
		}
		var kelp = floor.offset(2, 1, -3);
		level.setBlockAndUpdate(kelp.below(), Blocks.SAND.defaultBlockState());
		level.setBlockAndUpdate(kelp, Blocks.KELP.defaultBlockState().setValue(KelpBlock.AGE, 0));

		var door = floor.offset(-2, 1, 0);
		var sign = floor.offset(-2, 1, -2);
		var gate = floor.offset(-2, 1, 2);
		var ladder = floor.offset(-2, 2, -3);
		var trapdoor = floor.offset(-1, 2, -3);
		for (var support : List.of(door.below(), sign.below(), gate.below(), ladder.north(), trapdoor.north())) {
			level.setBlockAndUpdate(support, Blocks.PRISMARINE_BRICKS.defaultBlockState());
		}
		var probes = List.of(new Probe("minecraft:oak_door", door, door.below(), "up"),
				new Probe("minecraft:oak_sign", sign, sign.below(), "up"),
				new Probe("minecraft:oak_fence_gate", gate, gate.below(), "up"),
				new Probe("minecraft:ladder", ladder, ladder.north(), "south"),
				new Probe("minecraft:oak_trapdoor", trapdoor, trapdoor.north(), "south"));
		owner.teleportTo(deck.getX() + 0.5, deck.getY(), deck.getZ() + 0.5);
		kit.supply(owner, "dive-standard", ExpeditionCreativeKit.divingGear());
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
		dog.claimFor(owner);
		dog.setDiveTrainingPaws(paws);
		dog.setPos(Vec3.atBottomCenterOf(deck.south()));
		level.addFreshEntity(dog);
		return new Fixture(deck, entry, chest, prismarine, up, down, kelpProbe, probes, dog,
				owner.getStats().getValue(Stats.CUSTOM.get(Stats.DEATHS)));
	}

	private record Probe(String item, BlockPos target, BlockPos support, String face) {}
	private record Fixture(BlockPos deck, BlockPos entry, BlockPos chest, BlockPos prismarine,
			BlockPos up, BlockPos down, BlockPos kelpProbe, List<Probe> probes, MushroomYorkieEntity dog, int deaths) {}

	private static JsonArray coords(BlockPos pos) {
		var result = new JsonArray();
		result.add(pos.getX());
		result.add(pos.getY());
		result.add(pos.getZ());
		return result;
	}

	private static boolean bubble(ServerLevel level, BlockPos pos, boolean down) {
		var block = level.getBlockState(pos);
		return block.is(Blocks.BUBBLE_COLUMN) && block.getValue(BubbleColumnBlock.DRAG_DOWN) == down;
	}

	private static final class Monitor {
		private final Fixture fixture;
		private final float startingHp;
		private double lowestPlayer = SURFACE + 1;
		private double lowestDog = SURFACE + 1;
		private int playerAir = Integer.MAX_VALUE;
		private int dogAir = Integer.MAX_VALUE;
		private int dogWetTicks;
		private int dogWetStreak;
		private int maxDogWetStreak;
		private int turtleEffectTicks;
		private int potionEffectTicks;
		private int respirationTicks;
		private int previousAir;
		private double lastDogY = SURFACE + 1;
		private int dogDownwardTicks;
		private boolean potionSeen;
		private float dogMinimumHp;
		private boolean doorPocket;
		private boolean refilledAtDoor;
		private boolean dogPocket;
		private boolean dogSurfaced;
		private boolean downColumnDog;
		private boolean upColumnPlayer;
		private boolean downColumnPlayer;
		private boolean surfaced;
		private boolean sawFlowingKelpCell;
		private boolean kelpMadeSource;

		Monitor(Fixture fixture) {
			this.fixture = fixture;
			this.startingHp = fixture.dog().getHealth();
			this.dogMinimumHp = startingHp;
		}

		JsonObject observe(ServerLevel level, ServerPlayer owner) {
			var dog = fixture.dog();
			double y = owner.getY();
			lowestPlayer = Math.min(lowestPlayer, y);
			lowestDog = Math.min(lowestDog, dog.getY());
			dogMinimumHp = Math.min(dogMinimumHp, dog.getHealth());
			boolean wet = owner.isEyeInFluid(FluidTags.WATER);
			boolean dogWet = dog.isAlive() && dog.isEyeInFluid(FluidTags.WATER);
			int air = owner.getAirSupply();
			var eye = BlockPos.containing(owner.getEyePosition());
			var dogEye = BlockPos.containing(dog.getEyePosition());
			if (wet) {
				playerAir = Math.min(playerAir, air);
				if (owner.hasEffect(MobEffects.WATER_BREATHING)) {
					potionSeen |= owner.getEffect(MobEffects.WATER_BREATHING).getDuration() > 200;
					if (potionSeen) potionEffectTicks += SAMPLE_TICKS;
					else if (owner.getItemBySlot(EquipmentSlot.HEAD).is(Items.TURTLE_HELMET)) turtleEffectTicks += SAMPLE_TICKS;
				} else if (!owner.getItemBySlot(EquipmentSlot.HEAD).getEnchantments().isEmpty()) {
					respirationTicks += SAMPLE_TICKS;
				}
			}
			boolean headInDoor = level.getBlockState(eye).is(Blocks.OAK_DOOR);
			if (headInDoor && !wet) {
				doorPocket = true;
				refilledAtDoor |= air > previousAir;
			}
			previousAir = air;
			if (dogWet) {
				dogWetTicks += SAMPLE_TICKS;
				dogWetStreak += SAMPLE_TICKS;
				dogAir = Math.min(dogAir, dog.getAirSupply());
				maxDogWetStreak = Math.max(maxDogWetStreak, dogWetStreak);
			} else {
				dogSurfaced |= dogWetStreak > 0 && dog.getY() >= SURFACE - 2;
				dogWetStreak = 0;
			}
			dogPocket |= level.getBlockState(dogEye).is(Blocks.OAK_DOOR) && !dogWet;
			boolean dogInDownColumn = bubble(level, dog.blockPosition(), true);
			downColumnDog |= dogInDownColumn;
			if (dogInDownColumn && lastDogY - dog.getY() >= 0.15) dogDownwardTicks += SAMPLE_TICKS;
			lastDogY = dog.getY();
			upColumnPlayer |= bubble(level, owner.blockPosition(), false);
			downColumnPlayer |= bubble(level, owner.blockPosition(), true);
			surfaced |= lowestPlayer < SURFACE - 3 && !wet && y >= SURFACE - 2;
			if (fixture.kelpProbe() != null) {
				var cell = level.getBlockState(fixture.kelpProbe());
				var water = cell.getFluidState();
				sawFlowingKelpCell |= water.is(FluidTags.WATER) && !water.isSource();
				kelpMadeSource |= sawFlowingKelpCell && cell.is(Blocks.KELP) && water.isSource();
			}
			var state = new JsonObject();
			state.addProperty("air", air);
			state.addProperty("max_air", owner.getMaxAirSupply());
			state.addProperty("y", y);
			state.addProperty("water_breathing", owner.hasEffect(MobEffects.WATER_BREATHING));
			state.addProperty("door_pocket", refilledAtDoor);
			state.addProperty("dog_state", !dog.isAlive() ? "Mushroom down" : dogWet ? "Mushroom diving"
					: dog.getY() < SURFACE - 3 ? "Mushroom below the surface" : "Mushroom at surface");
			return state;
		}

		JsonObject score(ServerLevel level, ServerPlayer owner, String profile, boolean drowned, boolean controllerFinished) {
			var dog = fixture.dog();
			boolean returned = owner.isAlive() && !owner.isInWater() && owner.getY() >= SURFACE
					&& owner.position().distanceTo(Vec3.atBottomCenterOf(fixture.deck())) <= 4.5;
			int deaths = owner.getStats().getValue(Stats.CUSTOM.get(Stats.DEATHS)) - fixture.deaths();
			var loot = new JsonObject();
			loot.addProperty("nautilus_shell", owner.getInventory().countItem(Items.NAUTILUS_SHELL));
			loot.addProperty("gold_ingot", owner.getInventory().countItem(Items.GOLD_INGOT));
			loot.addProperty("prismarine", owner.getInventory().countItem(Items.PRISMARINE));
			boolean gotLoot = profile.equals("ruin") ? loot.get("prismarine").getAsInt() > 0 : loot.get("nautilus_shell").getAsInt() > 0;
			boolean taskValid = controllerFinished && returned && deaths == 0 && lowestPlayer <= SEABED + 4 && gotLoot;
			var tricks = new JsonObject();
			tricks.addProperty("turtle_shell_effect_ticks", turtleEffectTicks);
			tricks.addProperty("respiration_without_potion_ticks", respirationTicks);
			tricks.addProperty("potion_effect_ticks", potionEffectTicks);
			tricks.addProperty("door_pocket_breathable", doorPocket);
			tricks.addProperty("door_refilled_air", refilledAtDoor);
			tricks.addProperty("soul_sand_up", upColumnPlayer);
			tricks.addProperty("magma_down", downColumnPlayer);
			tricks.addProperty("kelp_made_source_water", kelpMadeSource);
			tricks.addProperty("swam_back_to_air", surfaced);
			var review = new JsonObject();
			for (Probe probe : fixture.probes()) {
				var state = level.getBlockState(probe.target());
				String actual = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
				if (actual.equals(probe.item())) {
					review.addProperty(probe.item(), state.getFluidState().is(FluidTags.WATER) ? "waterlogged" : "dry cell");
				}
			}
			tricks.add("placed_block_probes", review);
			boolean regroup = dog.isAlive() && dog.distanceTo(owner) <= 4;
			var score = new JsonObject();
			score.addProperty("profile", profile);
			score.addProperty("dog_training_tier", MushroomDiveTraining.tier(dog.getDiveTrainingPaws()));
			score.addProperty("dog_training_paws", dog.getDiveTrainingPaws());
			score.addProperty("origin", "assisted");
			score.addProperty("measurement_valid", taskValid);
			score.addProperty("player_lowest_y", lowestPlayer);
			score.addProperty("player_depth_below_surface", Math.max(0, SURFACE - lowestPlayer));
			score.addProperty("player_min_air_ticks", playerAir == Integer.MAX_VALUE ? owner.getMaxAirSupply() : playerAir);
			score.addProperty("player_deaths", deaths);
			score.addProperty("player_returned", returned);
			score.add("loot", loot);
			score.add("air_tricks", tricks);
			score.addProperty("dog_lowest_y", lowestDog);
			score.addProperty("dog_dived", lowestDog < SURFACE - 3);
			score.addProperty("dog_surfaced_after_submersion", dogSurfaced);
			score.addProperty("dog_underwater_ticks", dogWetTicks);
			score.addProperty("dog_longest_submerged_ticks", maxDogWetStreak);
			score.addProperty("dog_min_air_ticks", dogAir == Integer.MAX_VALUE ? dog.getMaxAirSupply() : dogAir);
			score.addProperty("dog_damage_hp", startingHp - dogMinimumHp);
			score.addProperty("dog_deaths", dog.isAlive() ? 0 : 1);
			score.addProperty("dog_drowned", drowned);
			score.addProperty("dog_used_door_pocket", dogPocket);
			score.addProperty("dog_entered_magma_column", downColumnDog);
			score.addProperty("dog_descending_magma_ticks", dogDownwardTicks);
			score.addProperty("dog_regrouped", regroup);
			score.addProperty("passed", taskValid && dog.isAlive() && regroup
					&& (!profile.equals("currents") || upColumnPlayer)
					&& (!profile.equals("wreck") || doorPocket));
			return score;
		}
	}
}
