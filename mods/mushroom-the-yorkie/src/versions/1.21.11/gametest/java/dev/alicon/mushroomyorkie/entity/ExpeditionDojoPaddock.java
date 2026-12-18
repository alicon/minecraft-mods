package dev.alicon.mushroomyorkie.entity;

import java.util.List;
import java.util.Random;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

/** Share the lesson's placement and spawn tracking so the whole paddock resets between tries. */
record ExpeditionDojoPaddock(ExpeditionDojoLesson lesson) {
	BlockPos build(String drill, int level, Random random, ServerLevel world, List<BlockPos> work) {
		buildPaddock();
		BlockPos target;
		switch (drill) {
			case "pet-zoo" -> {
				int entry = 4 + level;
				target = lesson.at(entry + 5, 0, 0);
				for (int z = -4; z <= 4; z++) {
					if (Math.abs(z) > 1) lesson.put(entry, 0, z, Blocks.OAK_FENCE);
					lesson.put(entry + 7, 0, z, Blocks.OAK_FENCE);
				}
				work.add(lesson.put(0, 0, -2, Blocks.CRAFTING_TABLE));
				work.add(lesson.at(entry, 0, -1));
				work.add(lesson.at(entry, 0, 1));
				work.add(lesson.at(entry, 0, 0));
				lesson.kit(Items.STRING, 5);
				lesson.kit(Items.OAK_FENCE, 2);
				lesson.kit(Items.OAK_FENCE_GATE, 1);
				lesson.kit(Items.WHEAT, 2);
				lesson.spawn(EntityType.SHEEP, lesson.at(2, 0, -1));
				lesson.spawn(EntityType.SHEEP, lesson.at(2, 0, 1));
			}
			case "shears" -> {
				lesson.kit(Items.IRON_INGOT, 2);
				lesson.kit(Items.PINK_DYE, 1);
				target = lesson.at(2 + level, 0, random.nextInt(-2, 3));
				lesson.spawn(EntityType.SHEEP, target).setColor(net.minecraft.world.item.DyeColor.WHITE);
			}
			case "horse" -> {
				target = lesson.at(10 + level, 0, 0);
				lesson.put(10 + level, -1, 0, Blocks.GOLD_BLOCK);
				lesson.spawn(EntityType.HORSE, lesson.at(3, 0, random.nextInt(-2, 3)));
				var start = lesson.at(0, 0, 0);
				var saddle = new ItemEntity(world, start.getX() + 0.5, start.getY(), start.getZ() + 0.5,
						new ItemStack(Items.SADDLE));
				saddle.setDeltaMovement(Vec3.ZERO);
				world.addFreshEntity(saddle);
			}
			default -> throw new IllegalArgumentException(drill);
		}
		return target;
	}

	private void buildPaddock() {
		for (int x = -7; x <= 17; x++) {
			lesson.put(x, 0, -5, Blocks.OAK_FENCE);
			lesson.put(x, 0, 5, Blocks.OAK_FENCE);
		}
		for (int z = -4; z <= 4; z++) {
			lesson.put(-7, 0, z, Blocks.OAK_FENCE);
			lesson.put(17, 0, z, Blocks.OAK_FENCE);
		}
	}
}
