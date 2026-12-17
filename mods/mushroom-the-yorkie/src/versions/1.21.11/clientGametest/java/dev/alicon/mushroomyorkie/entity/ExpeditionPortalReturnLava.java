package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;

final class ExpeditionPortalReturnLava {
	// iUayJG: the first damage tile, beside the route back to [12,38,-5].
	private static final long SEED = -209774603423261108L;
	private static final BlockPos FRONT = new BlockPos(14, 38, -5);
	// DyCLQE: a different lavafall spilled north from this tile into the bank.
	private static final BlockPos SECOND_SOURCE = new BlockPos(15, 38, -2);
	private final UUID ownerId;
	private final UUID dogId;
	private final Map<BlockPos, BlockState> original = new LinkedHashMap<>();
	private Pair waiting;
	private long flowTick;
	private long retreatTick;

	ExpeditionPortalReturnLava(UUID ownerId, UUID dogId) {
		this.ownerId = ownerId;
		this.dogId = dogId;
	}

	void stage(ClientGameTestContext context, TestServerContext server) {
		server.runOnServer(minecraft -> {
			waiting = healthyPair(minecraft, Level.NETHER);
			var nether = minecraft.getLevel(Level.NETHER);
			if (nether.getSeed() != SEED || waiting.ownerPos().distSqr(FRONT) > 5
					|| !nether.getBlockState(FRONT).isAir()) {
				throw new AssertionError("Expected the original dry portal bank near " + FRONT + ": " + waiting);
			}
			// DyCLQE: the natural lavafall rounded the south end at z=0 and flooded the
			// waiting bank from [16,39,-1]. Separate it before starting the controlled flow.
			for (var cell : BlockPos.betweenClosed(new BlockPos(17, 38, -15), new BlockPos(17, 44, 7))) {
				nether.setBlockAndUpdate(cell, Blocks.NETHERRACK.defaultBlockState());
			}
			clearBankLava(nether);
			// The source needs walls as well as a drain. Otherwise it spreads across the ceiling.
			for (var side : Direction.Plane.HORIZONTAL) {
				var cell = FRONT.above(2).relative(side);
				original.put(cell, nether.getBlockState(cell));
				nether.setBlockAndUpdate(cell, Blocks.NETHERRACK.defaultBlockState());
			}
			for (int dy = -4; dy <= 2; dy++) {
				var cell = FRONT.offset(0, dy, 0);
				original.put(cell, nether.getBlockState(cell));
				nether.setBlockAndUpdate(cell, dy == 2 ? Blocks.LAVA.defaultBlockState() : Blocks.AIR.defaultBlockState());
			}
			System.out.printf("Native portal return dry after cooldown: tick=%s owner=%s dog=%s at %s%n",
					nether.getGameTime(), ownerId, dogId, FRONT);
		});
		for (int tick = 0; tick < 80; tick++) {
			context.waitTicks(1);
			flowTick = server.computeOnServer(minecraft -> {
				var nether = minecraft.getLevel(Level.NETHER);
				var fluid = nether.getFluidState(FRONT);
				return fluid.is(FluidTags.LAVA) && !fluid.isSource() ? nether.getGameTime() : 0L;
			});
			if (flowTick > 0) {
				System.out.printf("Native portal return tile changed to flowing lava: tick=%s at %s%n", flowTick, FRONT);
				return;
			}
		}
		throw new AssertionError("The delayed lava never flowed into " + FRONT);
	}

	void verifyRefusal(ClientGameTestContext context, TestServerContext server, Path status, boolean secondFlow) throws IOException {
		for (int tick = 0; tick < 240; tick += 4) {
			String result = Files.readString(status);
			if ("cast-lava-refused".equals(result)) {
				server.runOnServer(minecraft -> {
					var nether = minecraft.getLevel(Level.NETHER);
					var fluid = nether.getFluidState(FRONT);
					if (flowTick == 0 || !fluid.is(FluidTags.LAVA) || fluid.isSource()) {
						throw new AssertionError("Native portal refusal needs a live flowing lava front");
					}
					var pair = healthyPair(minecraft, Level.NETHER);
					if (secondFlow && !pair.ownerPos().equals(waiting.ownerPos())) {
						throw new AssertionError("The second flow must start after refusal at the original bank: " + pair);
					}
					verifyHealth(pair);
					original.forEach(nether::setBlockAndUpdate);
					if (secondFlow) {
						// DyCLQE saw the original corridor dry again before the second flow reached the bank.
						clearBankLava(nether);
						if (!nether.getBlockState(SECOND_SOURCE).isAir()) {
							throw new AssertionError("Expected a dry entry for the second portal flow at " + SECOND_SOURCE);
						}
						nether.setBlockAndUpdate(SECOND_SOURCE, Blocks.LAVA.defaultBlockState());
					}
					System.out.printf("Native portal return safely refused: owner=%s dog=%s %s%n", ownerId, dogId, pair);
				});
				if (secondFlow) {
					Files.writeString(status.resolveSibling("native-cast-lava-staged"), dogId.toString());
					verifySecondFlowRetreat(context, server);
				}
				context.takeScreenshot("expedition-survival-portal-return-refused");
				// Do not signal the controller while fluid updates can still refill the corridor.
				context.waitTicks(80);
				server.runOnServer(minecraft -> {
					var nether = minecraft.getLevel(Level.NETHER);
					for (var cell : BlockPos.betweenClosed(FRONT.offset(-2, 0, -2), FRONT.offset(2, 1, 1))) {
						if (nether.getFluidState(cell).is(FluidTags.LAVA)) {
							throw new AssertionError("Portal return corridor flooded again at " + cell);
						}
					}
					verifyHealth(healthyPair(minecraft, Level.NETHER));
					System.out.println("Native portal return corridor still dry after 80 ticks");
				});
				Files.writeString(status.resolveSibling("native-cast-lava-refused"), dogId.toString());
				return;
			}
			if ("failed".equals(result)) break;
			context.waitTicks(4);
		}
		throw new AssertionError("Native portal replay did not prove a safe refusal");
	}

	private void verifySecondFlowRetreat(ClientGameTestContext context, TestServerContext server) {
		for (int tick = 0; tick < 100; tick++) {
			context.waitTicks(1);
			if (server.computeOnServer(minecraft -> {
				var nether = minecraft.getLevel(Level.NETHER);
				var bank = nether.getFluidState(waiting.ownerPos());
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				if (!bank.is(FluidTags.LAVA)) {
					if (retreatTick == 0 && owner != null && owner.level() == nether
							&& !owner.blockPosition().equals(waiting.ownerPos()) && dry(nether, owner)) {
						retreatTick = nether.getGameTime();
						System.out.printf("Native portal owner reached dry ground before the second flow: tick=%s at %s%n",
								retreatTick, owner.blockPosition());
					}
					return false;
				}
				if (bank.isSource()) throw new AssertionError("The second lava must flow into the waiting bank");
				System.out.printf("Native second portal flow reached the waiting bank: tick=%s at %s%n",
						nether.getGameTime(), waiting.ownerPos());
				if (retreatTick == 0) throw new AssertionError("The owner did not retreat before the second flow");
				verifyHealth(healthyPair(minecraft, Level.NETHER));
				original.forEach(nether::setBlockAndUpdate);
				clearBankLava(nether);
				return true;
			})) return;
		}
		throw new AssertionError("The second portal flow never reached the waiting bank");
	}

	private static void clearBankLava(ServerLevel nether) {
		for (var cell : BlockPos.betweenClosed(new BlockPos(8, 38, -15), new BlockPos(16, 44, 7))) {
			if (nether.getFluidState(cell).is(FluidTags.LAVA)) {
				nether.setBlockAndUpdate(cell, Blocks.AIR.defaultBlockState());
			}
		}
	}

	void rejectForcedCrossing(TestServerContext server, Path status) throws IOException {
		server.runOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var fluid = minecraft.getLevel(Level.NETHER).getFluidState(FRONT);
			if (owner == null || owner.level().dimension() != Level.OVERWORLD || !fluid.is(FluidTags.LAVA)
					|| fluid.isSource()) {
				throw new AssertionError("The portal fault control did not cross while the staged flow was live");
			}
		});
		Files.writeString(status.resolveSibling("native-cast-lava-crossed"), dogId.toString());
		throw new AssertionError("The player crossed the return portal despite freshly surveyed lava at 14,38,-5");
	}

	void verifyReunion(TestServerContext server) {
		server.runOnServer(minecraft -> {
			var pair = healthyPair(minecraft, Level.OVERWORLD);
			verifyHealth(pair);
			System.out.printf("Native portal return lava replay reopened: owner=%s dog=%s %s%n", ownerId, dogId, pair);
		});
	}

	private void verifyHealth(Pair pair) {
		if (pair.ownerHealth() != waiting.ownerHealth() || pair.dogHealth() != waiting.dogHealth()) {
			throw new AssertionError("Portal lava replay changed the owner or original dog's health: " + pair);
		}
	}

	private Pair healthyPair(MinecraftServer minecraft, ResourceKey<Level> dimension) {
		var owner = minecraft.getPlayerList().getPlayer(ownerId);
		if (owner == null || !(owner.level() instanceof ServerLevel level) || level.dimension() != dimension
				|| !(level.getEntity(dogId) instanceof MushroomYorkieEntity dog) || !dog.belongsTo(owner)
				|| dog.distanceToSqr(owner) > 36 || !dry(level, owner) || !dry(level, dog)) {
			throw new AssertionError("Expected the owner and the original dog on dry footing in " + dimension.identifier());
		}
		return new Pair(owner.blockPosition(), dog.blockPosition(), owner.getHealth(), dog.getHealth());
	}

	private static boolean dry(ServerLevel level, LivingEntity entity) {
		var support = entity.blockPosition().below();
		return entity.isAlive() && !entity.isOnFire() && !entity.isInLava() && !entity.isInWater()
				&& level.getFluidState(entity.blockPosition()).isEmpty()
				&& level.getBlockState(support).isFaceSturdy(level, support, Direction.UP);
	}

	private record Pair(BlockPos ownerPos, BlockPos dogPos, float ownerHealth, float dogHealth) {}
}
