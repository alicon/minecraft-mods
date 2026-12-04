package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.animal.sheep.Sheep;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.AABB;

/** Stages the initial state of the assisted pilot replay after the archive is verified. */
final class ExpeditionSurvivalPilotFixture {
	private final BlockPos origin;
	private final Path report;
	private UUID stagedThreat;

	private ExpeditionSurvivalPilotFixture(BlockPos origin, Path report) {
		this.origin = origin;
		this.report = report;
	}

	static ExpeditionSurvivalPilotFixture prepare(TestServerContext server, UUID ownerId, Path report) {
		var origin = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var level = owner.level();
			if (level != minecraft.overworld()) throw new AssertionError("The pilot starts in the Overworld");
			var at = owner.blockPosition();
			platform(level, at);
			level.getEntitiesOfClass(ItemEntity.class, new AABB(at).inflate(5)).forEach(ItemEntity::discard);
			owner.getInventory().clearContent();
			owner.inventoryMenu.broadcastChanges();
			owner.setHealth(11);
			owner.getFoodData().setFoodLevel(15);
			owner.getFoodData().setSaturation(0);
			level.setDayTime(3_000);
			return at;
		});
		return new ExpeditionSurvivalPilotFixture(origin, report);
	}

	void tick(TestServerContext server, UUID ownerId) throws IOException {
		var request = report.resolve("pilot-fixture-stage");
		if (!Files.exists(request)) return;
		String stage = Files.readString(request);
		Files.delete(request);
		BlockPos at = origin.south(switch (stage) {
			case "food", "threat" -> 0;
			case "hut" -> 12;
			case "blocked-exit" -> 24;
			case "aim-sheep" -> 24;
			case "oak-house" -> 40;
			case "spruce-house" -> 62;
			default -> throw new AssertionError("Unknown Survival pilot fixture stage");
		});
		server.runOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var level = minecraft.overworld();
			if (stagedThreat != null) {
				var previous = level.getEntity(stagedThreat);
				if (previous != null) previous.discard();
				stagedThreat = null;
			}
			if (stage.equals("threat")) {
				var skeleton = Objects.requireNonNull(EntityType.SKELETON.create(level, EntitySpawnReason.TRIGGERED));
				skeleton.setPos(at.getX() + 0.5, at.getY(), at.getZ() + 5.5);
				skeleton.setInvulnerable(true);
				skeleton.setNoAi(true);
				level.addFreshEntity(skeleton);
				stagedThreat = skeleton.getUUID();
				owner.teleportTo(at.getX() + 0.5, at.getY(), at.getZ() + 0.5);
				owner.setHealth(11);
				owner.getFoodData().setFoodLevel(15);
				return;
			}
			if (stage.equals("food")) {
				level.addFreshEntity(new ItemEntity(level, at.getX() + 0.5, at.getY() + 0.15, at.getZ() + 3.5,
						new ItemStack(Items.BREAD)));
				return;
			}
			if (stage.endsWith("-house")) {
				ExpeditionPilotHomeFixture.prepare(owner, at, stage.equals("spruce-house"));
				return;
			}
			if (stage.equals("aim-sheep")) {
				platform(level, at);
				for (var block : BlockPos.betweenClosed(at.offset(-4, 0, -4), at.offset(4, 1, 4))) {
					if (Math.abs(block.getX() - at.getX()) == 4 || Math.abs(block.getZ() - at.getZ()) == 4) {
						level.setBlockAndUpdate(block, Blocks.BEDROCK.defaultBlockState());
					}
				}
				level.getEntitiesOfClass(Sheep.class, new AABB(at).inflate(6)).forEach(Sheep::discard);
				var sheep = Objects.requireNonNull(EntityType.SHEEP.create(level, EntitySpawnReason.TRIGGERED));
				sheep.setPos(at.getX() + 3.25, at.getY(), at.getZ() + 0.5);
				level.addFreshEntity(sheep);
				owner.getInventory().add(new ItemStack(Items.WOODEN_SWORD));
				owner.teleportTo(level, at.getX() + 0.5, at.getY(), at.getZ() + 0.5, Set.of(), 0, 0, false);
				return;
			}
			platform(level, at);
			for (var side : new BlockPos[] {at.north(), at.east(), at.west()}) {
				level.setBlockAndUpdate(side, Blocks.BEDROCK.defaultBlockState());
				level.setBlockAndUpdate(side.above(), Blocks.BEDROCK.defaultBlockState());
			}
			level.setBlockAndUpdate(at.above(2), Blocks.NETHERRACK.defaultBlockState());
			level.setBlockAndUpdate(at.south().above(2), Blocks.NETHERRACK.defaultBlockState());
			if (stage.equals("hut")) {
				level.setBlockAndUpdate(at.south().below(), Blocks.AIR.defaultBlockState());
				level.setBlockAndUpdate(at.south().below(2), Blocks.AIR.defaultBlockState());
				level.setBlockAndUpdate(at.south().below(3), Blocks.AIR.defaultBlockState());
				owner.getInventory().add(new ItemStack(Items.OAK_PLANKS, 4));
				owner.getInventory().add(new ItemStack(Items.OAK_DOOR));
			} else {
				level.setBlockAndUpdate(at.south(), Blocks.COBBLESTONE.defaultBlockState());
				level.setBlockAndUpdate(at.south().above(), Blocks.COBBLESTONE.defaultBlockState());
				level.setBlockAndUpdate(at.south(3).east(), Blocks.CRAFTING_TABLE.defaultBlockState());
				owner.getInventory().add(new ItemStack(Items.WOODEN_PICKAXE));
				owner.getInventory().add(new ItemStack(Items.STICK, 2));
			}
			owner.teleportTo(at.getX() + 0.5, at.getY(), at.getZ() + 0.5);
		});
		Files.writeString(report.resolve("pilot-fixture-ready"), stage + " " + at.getX() + " " + at.getY() + " " + at.getZ());
	}

	private static void platform(ServerLevel level, BlockPos at) {
		for (var p : BlockPos.betweenClosed(at.offset(-4, -1, -4), at.offset(4, -1, 4))) {
			level.setBlockAndUpdate(p, Blocks.COBBLESTONE.defaultBlockState());
		}
		for (var p : BlockPos.betweenClosed(at.offset(-4, 0, -4), at.offset(4, 3, 4))) {
			level.setBlockAndUpdate(p, Blocks.AIR.defaultBlockState());
		}
	}
}
