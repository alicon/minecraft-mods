package dev.alicon.playtestbridge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.util.UUID;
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

	@Test
	void followUsesTheEntityUuidAndOwnsOnlyAnExplicitFollowLease() {
		var body = new JsonObject();
		body.addProperty("uuid", "ec2d9a68-58a3-4010-9a0d-d89bdc5b9770");
		var follow = BridgePathRequest.parse("/follow_entity", body);
		assertEquals(BridgePathRequest.Action.FOLLOW, follow.action());
		assertEquals(UUID.fromString(body.get("uuid").getAsString()), follow.target());
		assertEquals(3, follow.radius());
		assertFalse(follow.allowBreak());
		assertFalse(follow.allowPlace());
		assertEquals(BridgePathRequest.Action.FOLLOW_STOP, BridgePathRequest.parse("/follow_stop", new JsonObject()).action());
		body.addProperty("uuid", "1-1-1-1-1");
		assertThrows(IllegalArgumentException.class, () -> BridgePathRequest.parse("/follow_entity", body));
	}

	private static JsonObject json(String source) {
		return JsonParser.parseString(source).getAsJsonObject();
	}
}
