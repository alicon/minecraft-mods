package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.DoorBlock;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.level.block.state.properties.DoubleBlockHalf;

/** Builds two small unfinished homes and exposes Survival sources for their materials. */
final class ExpeditionPilotHomeFixture {
	private ExpeditionPilotHomeFixture() {
	}

	static void prepare(ServerPlayer owner, BlockPos door, boolean spruce) {
		var level = owner.level();
		var palette = spruce ? Blocks.SPRUCE_PLANKS : Blocks.OAK_PLANKS;
		var wall = spruce ? Blocks.TERRACOTTA : Blocks.COBBLESTONE;
		for (var pos : BlockPos.betweenClosed(door.offset(-4, 0, -4), door.offset(4, 4, 7))) {
			set(level, pos, Blocks.AIR);
		}
		for (var pos : BlockPos.betweenClosed(door.offset(-4, -2, -4), door.offset(4, -1, 7))) {
			set(level, pos, Blocks.COBBLESTONE);
		}
		for (int x = -2; x <= 2; x++) {
			for (int z = 0; z <= 4; z++) {
				set(level, door.offset(x, -1, z), palette);
				set(level, door.offset(x, 2, z), wall);
				if (x == 0 && z == 0 || Math.abs(x) < 2 && z > 0 && z < 4) continue;
				set(level, door.offset(x, 0, z), wall);
				set(level, door.offset(x, 1, z), wall);
			}
		}
		var gate = (spruce ? Blocks.SPRUCE_DOOR : Blocks.OAK_DOOR).defaultBlockState()
				.setValue(DoorBlock.FACING, Direction.SOUTH);
		level.setBlock(door, gate.setValue(DoorBlock.HALF, DoubleBlockHalf.LOWER), Block.UPDATE_CLIENTS);
		level.setBlock(door.above(), gate.setValue(DoorBlock.HALF, DoubleBlockHalf.UPPER), Block.UPDATE_CLIENTS);
		var bed = Blocks.RED_BED.defaultBlockState().setValue(BedBlock.FACING, Direction.SOUTH);
		level.setBlock(door.offset(-1, 0, 2), bed.setValue(BedBlock.PART, BedPart.FOOT), Block.UPDATE_CLIENTS);
		level.setBlock(door.offset(-1, 0, 3), bed.setValue(BedBlock.PART, BedPart.HEAD), Block.UPDATE_CLIENTS);
		set(level, door.offset(1, 0, 1), Blocks.CRAFTING_TABLE);
		set(level, door.offset(0, -1, 3), Blocks.DIRT);
		set(level, door.offset(1, -1, 2), Blocks.DIRT);
		set(level, door.offset(-2, 0, -1), Blocks.FURNACE);

		// A garden at the oak site and a clay windbreak at the spruce site
		// leave different outlooks available for the glazed opening.
		for (int x : new int[] {-1, 1}) {
			set(level, door.offset(x, 1, spruce ? 5 : -1), spruce ? wall : Blocks.OAK_LEAVES);
			set(level, door.offset(x, -1, spruce ? -2 : 6), spruce ? Blocks.SAND : Blocks.GRASS_BLOCK);
		}

		set(level, door.offset(1, 0, -3), spruce ? Blocks.SPRUCE_LOG : Blocks.OAK_LOG);
		set(level, door.offset(2, 0, -3), Blocks.SAND);
		set(level, door.offset(3, 0, -3), Blocks.COAL_ORE);
		set(level, door.offset(3, 0, -1), Blocks.COAL_ORE);
		set(level, door.offset(3, 0, -2), wall);
		set(level, door.offset(2, 0, -2), Blocks.DIRT);
		owner.getInventory().clearContent();
		owner.getInventory().setItem(0, new ItemStack(Items.STONE_PICKAXE));
		owner.getInventory().setItem(1, new ItemStack(Items.STICK, 2));
		owner.getFoodData().setFoodLevel(20);
		owner.setHealth(20);
		owner.teleportTo(door.getX() + 0.5, door.getY(), door.getZ() - 2.5);
		level.setDayTime(1_500);
	}

	private static void set(ServerLevel level, BlockPos pos, Block block) {
		level.setBlockAndUpdate(pos, block.defaultBlockState());
	}
}
