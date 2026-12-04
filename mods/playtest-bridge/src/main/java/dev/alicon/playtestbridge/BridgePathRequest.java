package dev.alicon.playtestbridge;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.resources.Identifier;

record BridgePathRequest(Action action, BlockPos position, boolean allowBreak, boolean allowPlace,
		List<Identifier> blocks, int count, int maxTicks) {
	enum Action { PATH, MINE, CANCEL, STATUS }

	static boolean handles(String path) {
		return switch (path) {
			case "/path_to", "/mine", "/path_cancel", "/path_status" -> true;
			default -> false;
		};
	}

	static BridgePathRequest parse(String path, JsonObject body) {
		return switch (path) {
			case "/path_to" -> new BridgePathRequest(Action.PATH, position(body), flag(body, "allowBreak"),
					flag(body, "allowPlace"), List.of(), 0, integer(body, "maxTicks", 1, 2400));
			case "/mine" -> new BridgePathRequest(Action.MINE, null, true, false, blocks(body),
					integer(body, "count", 1, 256), integer(body, "maxTicks", 1, 2400));
			case "/path_cancel" -> new BridgePathRequest(Action.CANCEL, null, false, false, List.of(), 0, 0);
			case "/path_status" -> new BridgePathRequest(Action.STATUS, null, false, false, List.of(), 0, 0);
			default -> throw new IllegalArgumentException("unknown path command");
		};
	}

	private static BlockPos position(JsonObject body) {
		JsonElement position = body.get("pos");
		if (position == null || !position.isJsonObject()) {
			throw new IllegalArgumentException("pos must contain integer x, y and z");
		}
		JsonObject coordinates = position.getAsJsonObject();
		return new BlockPos(integer(coordinates, "x", -29_999_984, 29_999_983),
				integer(coordinates, "y", -2048, 2047), integer(coordinates, "z", -29_999_984, 29_999_983));
	}

	private static List<Identifier> blocks(JsonObject body) {
		JsonElement value = body.get("blocks");
		if (value == null || !value.isJsonArray() || value.getAsJsonArray().isEmpty()
				|| value.getAsJsonArray().size() > 16) {
			throw new IllegalArgumentException("blocks must contain 1 to 16 block IDs");
		}
		List<Identifier> blocks = new ArrayList<>();
		for (JsonElement block : value.getAsJsonArray()) {
			Identifier id = block.isJsonPrimitive() && block.getAsJsonPrimitive().isString()
					? Identifier.tryParse(block.getAsString()) : null;
			if (id == null || blocks.contains(id)) {
				throw new IllegalArgumentException("blocks must contain distinct block IDs");
			}
			blocks.add(id);
		}
		return List.copyOf(blocks);
	}

	private static boolean flag(JsonObject body, String key) {
		JsonElement value = body.get(key);
		if (value == null) return false;
		if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isBoolean()) {
			throw new IllegalArgumentException(key + " must be a boolean");
		}
		return value.getAsBoolean();
	}

	private static int integer(JsonObject body, String key, int min, int max) {
		JsonElement value = body.get(key);
		if (value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isNumber()) {
			try {
				int result = value.getAsBigDecimal().intValueExact();
				if (result >= min && result <= max) return result;
			} catch (ArithmeticException | NumberFormatException ignored) {
				// Fractions and out-of-range values are invalid.
			}
		}
		throw new IllegalArgumentException(key + " must be an integer from " + min + " to " + max);
	}
}
