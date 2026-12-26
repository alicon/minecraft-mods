package dev.alicon.mushroomyorkie.client.render;

import com.mojang.blaze3d.vertex.PoseStack;
import dev.alicon.mushroomyorkie.MushroomTheYorkie;
import dev.alicon.mushroomyorkie.block.DoghouseBlock;
import dev.alicon.mushroomyorkie.block.ModBlocks;
import dev.alicon.mushroomyorkie.entity.MushroomYorkieEntity;
import dev.alicon.mushroomyorkie.pet.DoggyDaycarePolicy;
import net.minecraft.client.renderer.entity.EntityRendererProvider;
import net.minecraft.client.renderer.entity.MobRenderer;
import net.minecraft.resources.ResourceLocation;

/** Renderer that binds Mushroom's model layer and texture. */
public final class MushroomYorkieRenderer extends MobRenderer<MushroomYorkieEntity, MushroomYorkieModel> {
	private static final ResourceLocation[] COAT_TEXTURES = new ResourceLocation[DoggyDaycarePolicy.COAT_COUNT];

	static {
		for (int i = 0; i < COAT_TEXTURES.length; i++) {
			COAT_TEXTURES[i] = MushroomTheYorkie.id(DoggyDaycarePolicy.coatTexturePath(i));
		}
	}

	/**
	 * Creates the renderer from Minecraft's entity renderer context.
	 *
	 * @param context renderer context that provides the baked model layer
	 */
	public MushroomYorkieRenderer(EntityRendererProvider.Context context) {
		super(context, new MushroomYorkieModel(context.bakeLayer(MushroomYorkieModel.LAYER_LOCATION)), 0.25F);
	}

	static float flightTrickProgress(MushroomYorkieEntity entity, float partialTick) {
		int ticks = entity.getFlightTrickTicks();
		if (ticks <= 0) {
			return 0.0F;
		}

		float elapsed = MushroomYorkieEntity.FLIGHT_TRICK_DURATION_TICKS - ticks + partialTick;
		return Math.clamp(elapsed / MushroomYorkieEntity.FLIGHT_TRICK_DURATION_TICKS, 0.0F, 1.0F);
	}

	@Override
	protected void setupRotations(MushroomYorkieEntity entity, PoseStack poses, float age, float yaw,
			float partialTick, float scale) {
		if (entity.isCurledUpSleeping()) {
			var shelter = entity.level().getBlockState(entity.blockPosition());
			if (shelter.is(ModBlocks.DOGHOUSE)) {
				yaw = shelter.getValue(DoghouseBlock.FACING).toYRot();
			}
		}
		super.setupRotations(entity, poses, age, yaw, partialTick, scale);
	}

	@Override
	public ResourceLocation getTextureLocation(MushroomYorkieEntity entity) {
		return COAT_TEXTURES[DoggyDaycarePolicy.clampCoatIndex(entity.getCoatIndex())];
	}
}
