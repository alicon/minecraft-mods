package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.item.ModItems;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.level.levelgen.Heightmap;

final class ExpeditionBenchmarkSetup {
	private ExpeditionBenchmarkSetup() {
	}

	static BlockPos findCamp(ServerLevel level, BlockPos spawn) {
		for (var column : BlockPos.spiralAround(spawn, 48, Direction.EAST, Direction.SOUTH)) {
			var camp = drySurface(level, column);
			if (camp != null && connectsToTerrain(level, camp, camp.offset(-3, 0, 2), Direction.WEST)
					&& connectsToTerrain(level, camp, camp.offset(4, 0, 2), Direction.EAST)) {
				return camp;
			}
		}
		throw new AssertionError("Expected dry generated terrain with two walkable exits from the benchmark camp");
	}

	private static boolean connectsToTerrain(ServerLevel level, BlockPos camp, BlockPos edge, Direction outward) {
		int height = camp.getY();
		for (int offset = 0; offset < 8; offset++) {
			var feet = drySurface(level, edge.relative(outward, offset));
			if (feet == null || Math.abs(feet.getY() - height) > 1) return false;
			height = feet.getY();
		}
		return true;
	}

	private static BlockPos drySurface(ServerLevel level, BlockPos column) {
		level.getChunk(column);
		var feet = level.getHeightmapPos(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, column);
		return hasDryFooting(level, feet) ? feet : null;
	}

	static BlockPos findNetherPad(ServerLevel level, BlockPos linkedColumn) {
		// Keep the pad within the return portal's Overworld search radius.
		for (int step = 0; step <= 64; step++) {
			int delta = (step + 1) / 2 * (step % 2 == 0 ? -1 : 1);
			for (var column : BlockPos.spiralAround(linkedColumn.above(delta), 12, Direction.EAST, Direction.SOUTH)) {
				for (var direction : Direction.Plane.HORIZONTAL) {
					int edge = direction.getAxis() == Direction.Axis.Z ? 5 : direction == Direction.EAST ? 4 : 3;
					if (leadsIntoCave(level, column.relative(direction, edge), direction)
							&& ExpeditionPortalClientScenario.hasDryPortalClearance(level, column)) {
						return column.immutable();
					}
				}
			}
		}
		throw new AssertionError("Expected a clear route from the staged Nether portal to the generated cave");
	}

	private static boolean leadsIntoCave(ServerLevel level, BlockPos edge, Direction outward) {
		var position = edge;
		for (int step = 0; step < 8; step++) {
			var next = position.relative(outward);
			level.getChunk(next);
			if (hasDryFooting(level, next)) position = next;
			else if (hasDryFooting(level, next.below())) position = next.below();
			else if (hasDryFooting(level, next.above())) position = next.above();
			else return false;
		}
		return true;
	}

	private static boolean hasDryFooting(ServerLevel level, BlockPos feet) {
		var floor = feet.below();
		var ground = level.getBlockState(floor);
		var feetState = level.getBlockState(feet);
		return ground.isFaceSturdy(level, floor, Direction.UP) && ground.getFluidState().isEmpty() && !ground.is(Blocks.MAGMA_BLOCK)
				&& feetState.getCollisionShape(level, feet).isEmpty() && !feetState.is(Blocks.FIRE) && !feetState.is(Blocks.SOUL_FIRE)
				&& level.getBlockState(feet.above()).getCollisionShape(level, feet.above()).isEmpty()
				&& level.getFluidState(feet).isEmpty() && level.getFluidState(feet.above()).isEmpty();
	}

	static void prepareCamp(ServerLevel level, BlockPos center) {
		for (var pos : BlockPos.betweenClosed(center.offset(-2, -1, 1), center.offset(3, -1, 5))) {
			level.setBlockAndUpdate(pos, Blocks.COBBLESTONE.defaultBlockState());
		}
		for (var pos : BlockPos.betweenClosed(center.offset(-2, 0, 1), center.offset(3, 2, 5))) {
			level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		var bed = Blocks.RED_BED.defaultBlockState().setValue(BedBlock.FACING, Direction.SOUTH);
		level.setBlockAndUpdate(center.south(4), bed.setValue(BedBlock.PART, BedPart.FOOT));
		level.setBlockAndUpdate(center.south(5), bed.setValue(BedBlock.PART, BedPart.HEAD));
		level.setBlockAndUpdate(center.south(4).east(), Blocks.CRAFTING_TABLE.defaultBlockState());
	}

	// Saved fixtures keep the kit they were made with. The stronghold fixtures predate #679, so a reopened stronghold
	// start still carried no pickaxe (fVW0Oq, after #679 went live). Add what the current kit has and the save lacks.
	static void topUp(net.minecraft.world.entity.player.Player owner, ExpeditionBenchmarkStart start) {
		if (start == ExpeditionBenchmarkStart.STRONGHOLD_FIND && owner.getInventory().countItem(Items.IRON_PICKAXE) == 0) {
			owner.getInventory().add(new ItemStack(Items.IRON_PICKAXE));
		}
	}

	static void equip(ServerPlayer owner, ExpeditionBenchmarkStart start) {
		var inventory = owner.getInventory();
		if (start == ExpeditionBenchmarkStart.STRONGHOLD_FIND) {
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.ENDER_EYE, 12));
			inventory.add(new ItemStack(Items.COOKED_MUTTON, 8));
			inventory.add(new ItemStack(Items.IRON_SWORD));
			inventory.add(new ItemStack(Items.TORCH, 16)); // #584: a player bound for a stronghold brings light.
			// ...and a pickaxe: zSG5Or had none, punched stone and coal ore by hand at a block per 40 s, and ran out the clock.
			inventory.add(new ItemStack(Items.IRON_PICKAXE));
			return;
		}
		if (start.endPortalRung()) {
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 8));
			if (start == ExpeditionBenchmarkStart.END_ACTIVATE) inventory.add(new ItemStack(Items.ENDER_EYE, 2));
			return;
		}
		if (start == ExpeditionBenchmarkStart.END_KIT) {
			for (var stack : List.of(new ItemStack(Items.ARROW, 64), new ItemStack(Items.ARROW, 20),
					new ItemStack(Items.IRON_SWORD), new ItemStack(Items.WATER_BUCKET), new ItemStack(Items.WATER_BUCKET),
					new ItemStack(Items.WHITE_BED), new ItemStack(Items.COBBLESTONE, 64), new ItemStack(Items.COOKED_BEEF, 16),
					new ItemStack(Items.STRING, 3), new ItemStack(Items.STICK, 6), new ItemStack(Items.FLINT, 3),
					new ItemStack(Items.FEATHER, 3), new ItemStack(Items.ENDER_EYE, 12))) {
				inventory.add(stack);
			}
			return;
		}
		if (start.portalBankRung()) {
			for (int i = 0; i < 3; i++) inventory.add(new ItemStack(Items.COBBLESTONE, 64));
			inventory.add(new ItemStack(Items.WATER_BUCKET));
			inventory.add(new ItemStack(start == ExpeditionBenchmarkStart.PORTAL_SITE ? Items.IRON_PICKAXE : Items.STONE_PICKAXE));
			inventory.add(new ItemStack(Items.FLINT_AND_STEEL));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			inventory.add(new ItemStack(Items.WHITE_BED));
			return;
		}
		if (start.starterGatherRung()) {
			inventory.add(new ItemStack(start == ExpeditionBenchmarkStart.WOOD ? Items.WOODEN_AXE : Items.WOODEN_PICKAXE));
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			return;
		}
		if (start.ironFieldRung()) {
			inventory.add(start == ExpeditionBenchmarkStart.RETURN_IRON ? new ItemStack(Items.RAW_IRON, 3)
					: new ItemStack(Items.BUCKET));
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			inventory.add(new ItemStack(start == ExpeditionBenchmarkStart.RETURN_IRON ? Items.STONE_PICKAXE : Items.IRON_PICKAXE));
			return;
		}
		if (start.ironVeinRung()) {
			inventory.add(new ItemStack(Items.STONE_PICKAXE));
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			return;
		}
		if (start.recipe != null) {
			start.recipe.ingredients().forEach(stack -> inventory.add(stack.copy()));
			if (start == ExpeditionBenchmarkStart.STONE_PICKAXE) inventory.add(new ItemStack(Items.FURNACE));
			if (start != ExpeditionBenchmarkStart.BED) inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			return;
		}
		if (start == ExpeditionBenchmarkStart.ADOPT) {
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.MUTTON, 5));
			inventory.add(new ItemStack(Items.COOKED_MUTTON, 4));
			inventory.add(new ItemStack(Items.STONE_PICKAXE));
			inventory.add(new ItemStack(Items.FURNACE));
			return;
		}
		if (start == ExpeditionBenchmarkStart.IRON_SMELT) {
			inventory.add(new ItemStack(Items.STONE_PICKAXE));
			inventory.add(new ItemStack(Items.RAW_IRON, 3));
			inventory.add(new ItemStack(Items.COAL));
			inventory.add(new ItemStack(Items.WHITE_BED));
			inventory.add(new ItemStack(Items.COOKED_BEEF, 4));
			return;
		}
		for (var item : List.of(new ItemStack(Items.IRON_PICKAXE), new ItemStack(Items.WOODEN_PICKAXE),
				new ItemStack(Items.SHIELD), new ItemStack(Items.IRON_SWORD), new ItemStack(Items.WATER_BUCKET),
				new ItemStack(Items.BOW), new ItemStack(Items.ARROW, 64), new ItemStack(Items.COBBLESTONE, 64),
				new ItemStack(Items.COOKED_BEEF, 24), new ItemStack(ModItems.FIELD_GUIDE), new ItemStack(ModItems.CAMP_MAT))) {
			inventory.add(item);
		}
		if (start.portalRung() || start == ExpeditionBenchmarkStart.NETHER_RETURN || start.fortressRung()
				|| "1".equals(System.getenv("MUSHROOM_BENCH_FIXTURE_PACK_BED"))) {
			inventory.add(new ItemStack(Items.WHITE_BED));
		}
		if (start == ExpeditionBenchmarkStart.PORTAL_LIGHT) inventory.add(new ItemStack(Items.FLINT_AND_STEEL));
		if (start == ExpeditionBenchmarkStart.NETHER_RETURN) {
			inventory.add(new ItemStack(Items.BLAZE_ROD, ExpeditionSurvivalVictory.STRONGHOLD_EYES / 2));
		}
		if (start == ExpeditionBenchmarkStart.POST_BLAZE) {
			inventory.add(new ItemStack(Items.BLAZE_POWDER, ExpeditionSurvivalVictory.STRONGHOLD_EYES));
			inventory.add(new ItemStack(Items.ENDER_PEARL, 16));
			inventory.add(new ItemStack(Items.ENDER_PEARL, ExpeditionSurvivalVictory.STRONGHOLD_EYES - 16));
			inventory.add(new ItemStack(Items.WATER_BUCKET));
			inventory.add(new ItemStack(Items.ARROW, 32));
		}
	}

	static BlockPos prepareExposedVein(ServerLevel level, BlockPos camp, ExpeditionBenchmarkStart start, long seed) {
		Direction facing = seedDirection(seed);
		var entrance = camp.north(5);
		for (var pos : BlockPos.betweenClosed(entrance.offset(-5, -1, -2), entrance.offset(5, 3, 2))) {
			level.setBlockAndUpdate(pos, (pos.getY() < entrance.getY() ? Blocks.STONE : Blocks.AIR).defaultBlockState());
		}
		var vein = entrance.relative(facing, 4);
		for (var pos : BlockPos.betweenClosed(vein.north().below(), vein.south().above(2))) {
			level.setBlockAndUpdate(pos, (pos.getY() == entrance.getY() ? Blocks.IRON_ORE : Blocks.STONE).defaultBlockState());
		}
		return start == ExpeditionBenchmarkStart.FIND_IRON ? entrance.relative(facing.getOpposite(), 3)
				: entrance.relative(facing);
	}

	static Direction seedDirection(long seed) {
		return (seed & 1) == 0 ? Direction.EAST : Direction.WEST;
	}
}
