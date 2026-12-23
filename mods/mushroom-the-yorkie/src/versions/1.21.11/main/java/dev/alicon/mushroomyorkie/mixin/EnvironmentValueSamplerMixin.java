package dev.alicon.mushroomyorkie.mixin;

import com.llamalad7.mixinextras.injector.ModifyReturnValue;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;

@Mixin(targets = "net.minecraft.world.attribute.EnvironmentAttributeSystem$ValueSampler")
abstract class EnvironmentValueSamplerMixin {
	@Shadow
	private Object computeValueNotPositional() {
		throw new AssertionError();
	}

	// 2IFROE: the server can invalidate the tick cache between a chunk worker's
	// null check and its second read. Sample normally without writing back a stale tick.
	@ModifyReturnValue(method = "getDimensionValue", at = @At("RETURN"))
	private Object mushroom$sampleOnInvalidation(Object value) {
		return value != null ? value : computeValueNotPositional();
	}
}
