package dev.alicon.playtestbridge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.core.BlockPos;
import org.junit.jupiter.api.Test;

class BridgePathRequestTest {
	@Test
	void pathDefaultsToWalkingAndAcceptsOnlyExplicitBooleanOverrides() {
		var body = json("""
				{"pos":{"x":-12,"y":50,"z":100},"maxTicks":120,"allowBreak":true}
				""");
		var request = BridgePathRequest.parse("/path_to", body);
		assertEquals(new BlockPos(-12, 50, 100), request.position());
		assertEquals(120, request.maxTicks());
		assertTrue(request.allowBreak());
		assertFalse(request.allowPlace());
		body.addProperty("allowPlace", "true");
		assertThrows(IllegalArgumentException.class, () -> BridgePathRequest.parse("/path_to", body));
	}

	@Test
	void rejectsTruncatedCoordinatesAndUnboundedWork() {
		var body = json("""
				{"pos":{"x":1.25,"y":50,"z":100},"maxTicks":120}
				""");
		assertThrows(IllegalArgumentException.class, () -> BridgePathRequest.parse("/path_to", body));
		body.getAsJsonObject("pos").addProperty("x", 1);
		body.addProperty("maxTicks", 0);
		assertThrows(IllegalArgumentException.class, () -> BridgePathRequest.parse("/path_to", body));
		body.addProperty("maxTicks", 2401);
		assertThrows(IllegalArgumentException.class, () -> BridgePathRequest.parse("/path_to", body));
	}

	@Test
	void mineRejectsEmptyAndDuplicateBlockLists() {
		var empty = json("""
				{"blocks":[],"count":1,"maxTicks":10}
				""");
		assertThrows(IllegalArgumentException.class, () -> BridgePathRequest.parse("/mine", empty));
		var repeated = json("""
				{"blocks":["diamond_ore","minecraft:diamond_ore"],"count":1,"maxTicks":10}
				""");
		assertThrows(IllegalArgumentException.class, () -> BridgePathRequest.parse("/mine", repeated));
	}

	private static JsonObject json(String source) {
		return JsonParser.parseString(source).getAsJsonObject();
	}
}
