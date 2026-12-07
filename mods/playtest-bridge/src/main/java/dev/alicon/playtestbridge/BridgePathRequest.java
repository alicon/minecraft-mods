package dev.alicon.playtestbridge;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.resources.Identifier;

record BridgePathRequest(Action action, BlockPos position, boolean allowBreak, boolean allowPlace,
		List<Identifier> blocks, int count, int maxTicks, UUID target, int radius) {
	enum Action { PATH, MINE, FOLLOW, FOLLOW_STOP, CANCEL, STATUS }

	static boolean handles(String path) {
		return switch (path) {
			case "/path_to", "/mine", "/follow_entity", "/follow_stop", "/path_cancel", "/path_status" -> true;
			default -> false;
		};
	}

	static BridgePathRequest parse(String path, JsonObject body) {
		return switch (path) {
			case "/path_to" -> new BridgePathRequest(Action.PATH, position(body), flag(body, "allowBreak"),
					flag(body, "allowPlace"), List.of(), 0, integer(body, "maxTicks", 1, 2400), null, 0);
			case "/mine" -> new BridgePathRequest(Action.MINE, null, true, false, blocks(body),
					integer(body, "count", 1, 256), integer(body, "maxTicks", 1, 2400), null, 0);
			case "/follow_entity" -> new BridgePathRequest(Action.FOLLOW, null, false, false, List.of(), 0,
					body.has("maxTicks") ? integer(body, "maxTicks", 1, 2400) : 300, uuid(body),
					body.has("radius") ? integer(body, "radius", 1, 8) : 3);
			case "/follow_stop" -> new BridgePathRequest(Action.FOLLOW_STOP, null, false, false, List.of(), 0, 0, null, 0);
			case "/path_cancel" -> new BridgePathRequest(Action.CANCEL, null, false, false, List.of(), 0, 0, null, 0);
			case "/path_status" -> new BridgePathRequest(Action.STATUS, null, false, false, List.of(), 0, 0, null, 0);
			default -> throw new IllegalArgumentException("unknown path command");
		};
	}

	private static UUID uuid(JsonObject body) {
		JsonElement value = body.get("uuid");
		if (value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString()) {
			String raw = value.getAsString();
			try {
				UUID uuid = UUID.fromString(raw);
				if (uuid.toString().equalsIgnoreCase(raw)) return uuid;
			} catch (IllegalArgumentException ignored) {
				// Reject UUIDs that do not use the canonical representation.
			}
		}
		throw new IllegalArgumentException("uuid must be a canonical entity UUID");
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
