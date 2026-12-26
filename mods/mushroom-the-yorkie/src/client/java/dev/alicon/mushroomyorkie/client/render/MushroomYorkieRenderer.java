package dev.alicon.mushroomyorkie.client.render;

import dev.alicon.mushroomyorkie.MushroomTheYorkie;
import dev.alicon.mushroomyorkie.block.DoghouseBlock;
import dev.alicon.mushroomyorkie.block.ModBlocks;
import dev.alicon.mushroomyorkie.entity.MushroomYorkieEntity;
import dev.alicon.mushroomyorkie.pet.DoggyDaycarePolicy;
import net.minecraft.client.renderer.entity.EntityRendererProvider;
import net.minecraft.client.renderer.entity.MobRenderer;
import net.minecraft.resources.Identifier;

/** Renderer that binds Mushroom's model layer and texture. */
public final class MushroomYorkieRenderer extends MobRenderer<MushroomYorkieEntity, MushroomYorkieRenderState, MushroomYorkieModel> {
	private static final Identifier[] COAT_TEXTURES = new Identifier[DoggyDaycarePolicy.COAT_COUNT];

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

	@Override
	public MushroomYorkieRenderState createRenderState() {
		return new MushroomYorkieRenderState();
	}

	@Override
	public void extractRenderState(MushroomYorkieEntity entity, MushroomYorkieRenderState state, float partialTick) {
		super.extractRenderState(entity, state, partialTick);
		state.sleeping = entity.isCurledUpSleeping();
		if (state.sleeping) {
			var shelter = entity.level().getBlockState(entity.blockPosition());
			if (shelter.is(ModBlocks.DOGHOUSE)) {
				// Client body tracking can still point along the approach after the dog has curled up.
				state.bodyRot = shelter.getValue(DoghouseBlock.FACING).toYRot();
			}
		}
		state.sitting = entity.isInSittingPose() || entity.isOrderedToSit();
		state.harness = entity.hasHarness();
		state.vest = entity.hasExpeditionVest();
		state.scutePlates = entity.hasScutePlates();
		state.vestCracked = entity.isExpeditionVestCracked();
		state.flyingWithOwner = entity.isNoGravity() && !entity.onGround();
		state.verticalSpeed = (float) entity.getDeltaMovement().y;
		state.flightTrickType = entity.getFlightTrickType();
		state.flightTrickProgress = flightTrickProgress(entity, partialTick);
		state.coatIndex = entity.getCoatIndex();
	}

	private static float flightTrickProgress(MushroomYorkieEntity entity, float partialTick) {
		int ticks = entity.getFlightTrickTicks();
		if (ticks <= 0) {
			return 0.0F;
		}

		float elapsed = MushroomYorkieEntity.FLIGHT_TRICK_DURATION_TICKS - ticks + partialTick;
		return Math.clamp(elapsed / MushroomYorkieEntity.FLIGHT_TRICK_DURATION_TICKS, 0.0F, 1.0F);
	}

	@Override
	public Identifier getTextureLocation(MushroomYorkieRenderState state) {
		return COAT_TEXTURES[DoggyDaycarePolicy.clampCoatIndex(state.coatIndex)];
	}
}
