package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;

final class ExpeditionQuarryToolsClientScenario {
	private static final boolean PATH_CHECK = "1".equals(System.getenv("MUSHROOM_MOB_PATH_CHECK"));
	private ExpeditionQuarryToolsClientScenario() {
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var origin = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var level = minecraft.overworld();
			var start = owner.blockPosition().above(7);
			for (BlockPos pos : BlockPos.betweenClosed(start.offset(-4, -1, -4), start.offset(4, -1, 4))) {
				level.setBlockAndUpdate(pos, Blocks.COBBLESTONE.defaultBlockState());
			}
			for (BlockPos pos : BlockPos.betweenClosed(start.offset(-4, 0, -4), start.offset(4, 3, 4))) {
				level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
			}
			level.setBlockAndUpdate(start.north(2), Blocks.DIRT.defaultBlockState());
			level.setBlockAndUpdate(start.west(2), Blocks.STONE.defaultBlockState());
			level.setBlockAndUpdate(start.east().above(), Blocks.OAK_LOG.defaultBlockState());
			if (PATH_CHECK) {
				for (var bar : BlockPos.betweenClosed(start.offset(-4, 0, 2), start.offset(4, 2, 3))) {
					if (bar.getX() != start.getX()) level.setBlockAndUpdate(bar, Blocks.IRON_BARS.defaultBlockState());
				}
				var door = Blocks.OAK_DOOR.defaultBlockState();
				level.setBlockAndUpdate(start.south(2), door);
				level.setBlockAndUpdate(start.south(2).above(), door.setValue(
						net.minecraft.world.level.block.DoorBlock.HALF, net.minecraft.world.level.block.state.properties.DoubleBlockHalf.UPPER));
			}
			owner.teleportTo(start.getX() + 0.69, start.getY(), start.getZ() + 0.5);
			owner.getInventory().add(new ItemStack(Items.OAK_LOG, 4));
			return start;
		});
		context.waitFor(client -> client.player.blockPosition().equals(origin)
				&& client.player.getInventory().contains(stack -> stack.is(Items.OAK_LOG)));
		var dirt = origin.north(2);
		var stone = origin.west(2);
		Files.writeString(status.resolveSibling("quarry-tool-targets"),
				"[[%d,%d,%d],[%d,%d,%d]]".formatted(dirt.getX(), dirt.getY(), dirt.getZ(), stone.getX(), stone.getY(), stone.getZ()));
		Files.writeString(status, "ready");
		boolean crossed = false;
		boolean returned = false;
		int interval = PATH_CHECK ? 1 : 5;
		for (int tick = 0; tick < 1_600; tick += interval) {
			if (PATH_CHECK && !returned) {
				var feet = server.computeOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId).blockPosition());
				if (feet.equals(origin.south(4))) {
					if (!crossed) context.takeScreenshot("mob-path-crossing");
					crossed = true;
				}
				returned = crossed && feet.equals(origin);
			}
			String result = ExpeditionClientLifecycle.fixtureStatus(context, status);
			if ("finished".equals(result)) {
				if (PATH_CHECK && !returned) throw new AssertionError("Missing round trip through iron bars");
				server.runOnServer(minecraft -> {
					var inventory = minecraft.getPlayerList().getPlayer(ownerId).getInventory();
					var level = minecraft.overworld();
					if (PATH_CHECK) {
						if (!level.getBlockState(origin.south(2)).is(Blocks.OAK_DOOR)
								|| !level.getBlockState(origin.south(2)).getValue(net.minecraft.world.level.block.DoorBlock.OPEN)) {
							throw new AssertionError("Expected return through intact open door");
						}
						for (var bar : BlockPos.betweenClosed(origin.offset(-4, 0, 2), origin.offset(4, 2, 3))) {
							if (bar.getX() != origin.getX() && !level.getBlockState(bar).is(Blocks.IRON_BARS)) {
								throw new AssertionError("Broken bars");
							}
						}
					}
					if (inventory.countItem(Items.CRAFTING_TABLE) != 1) {
						throw new AssertionError("Expected to recover the table placed under the overhanging log");
					}
					if (!level.getBlockState(dirt).isAir() || !level.getBlockState(stone).isAir()
							|| !inventory.contains(stack -> stack.is(Items.WOODEN_SHOVEL) && stack.getDamageValue() == 1)
							|| !inventory.contains(stack -> stack.is(Items.WOODEN_PICKAXE) && stack.getDamageValue() == 1)
							|| !inventory.contains(stack -> stack.is(Items.WOODEN_SWORD))) {
						throw new AssertionError("Expected native crafting and one use on each correctly selected tool");
					}
				});
				context.takeScreenshot("expedition-survival-quarry-tools");
				System.out.println("Expedition native quarry tools passed: shovel damage=1 pickaxe damage=1");
				return;
			}
			if ("failed".equals(result)) break;
			context.waitTicks(interval);
		}
		throw new AssertionError("The controller did not finish the native quarry tool replay");
	}
}
