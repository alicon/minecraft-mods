import { BlockVolume, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const DRAGON = "minecraft:ender_dragon";
// Put the observer within reach of the dragon's breath at the exit fountain.
const ORIGIN = { x: 9.5, y: 72, z: 0.5 };

// Record only this dog's life. An invalid handle by itself cannot tell us
// whether the dog died, unloaded or was removed by another script.
function observeDog(dog, owner) {
  const originalId = dog.id;
  const evidence = { originalId, ownerId: owner.id };
  function trace(event) {
    console.warn("MUSHROOM_NATIVE_DRAGON_DOG " + JSON.stringify({ event, tick: system.currentTick, ...evidence }));
  }
  world.afterEvents.entityHurt.subscribe(({ hurtEntity, damage, damageSource }) => {
    if (hurtEntity.id !== originalId) return;
    evidence.damage = { cause: damageSource.cause, amount: damage, by: damageSource.damagingEntity?.typeId };
    const attacker = damageSource.damagingEntity;
    if (attacker?.isValid && attacker.typeId === DRAGON) {
      evidence.damage.dragon = { body: attacker.location, head: attacker.getHeadLocation() };
    }
    trace("hurt");
  });
  world.afterEvents.entityDie.subscribe(({ deadEntity, damageSource }) => {
    if (deadEntity.id !== originalId) return;
    evidence.death = { cause: damageSource.cause, by: damageSource.damagingEntity?.typeId };
    trace("died");
  });
  world.afterEvents.entityRemove.subscribe(({ removedEntityId }) => {
    if (removedEntityId !== originalId) return;
    evidence.removed = true;
    trace("removed");
  });
  function living(phase) {
    if (dog.isValid && dog.id === originalId) {
      const health = dog.getComponent("minecraft:health")?.currentValue;
      if (health > 0 && !evidence.death && !evidence.removed) {
        evidence.lastAlive = { tick: system.currentTick, position: dog.location, health };
        return evidence.lastAlive;
      }
    }
    throw new Error("Lost original Mushroom " + phase + " " + JSON.stringify(evidence));
  }
  living("at spawn");
  trace("spawned");
  return living;
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const over = world.getDimension("overworld");
    const end = world.getDimension("the_end");
    await world.tickingAreaManager.createTickingArea("mushroom_dragon_probe", {
      dimension: end, from: { x: -16, y: 64, z: -16 }, to: { x: 47, y: 78, z: 15 },
    });
    end.fillBlocks(new BlockVolume({ x: 4, y: 71, z: -7 }, { x: 19, y: 71, z: 7 }), "minecraft:end_stone");
    const owner = spawnSimulatedPlayer({ dimension: over, x: 5.5, y: 100, z: 5.5 }, "DragonObserver", GameMode.Survival);
    owner.teleport({ x: 100.5, y: 50, z: 0.5 }, { dimension: end, forceProvidedPositionOnDimensionChange: true });
    for (let tick = 0; tick < 60 && owner.dimension.id !== end.id; tick += 2) await system.waitTicks(2);
    if (owner.dimension.id !== end.id) throw new Error("The probe owner could not enter the vanilla End");
    owner.teleport(ORIGIN);
    const dog = end.spawnEntity(YORKIE, { ...ORIGIN, z: 1.5 });
    const living = observeDog(dog, owner);
    await system.waitTicks(5);
    living("before taming");
    if (!dog.getComponent("minecraft:tameable")?.tame(owner)) throw new Error("The probe dog did not tame");
    owner.addEffect("resistance", 2200, { amplifier: 4, showParticles: false });
    const existingClouds = new Set(end.getEntities({ type: "minecraft:area_effect_cloud" }).map(cloud => cloud.id));
    let fireballs = 0;
    let impacts = 0;
    const countFireballImpact = ({ projectile }) => {
      if (projectile.typeId !== "minecraft:dragon_fireball") return;
      impacts++;
      console.warn("MUSHROOM_NATIVE_DRAGON_IMPACT " + impacts);
    };
    world.afterEvents.projectileHitBlock.subscribe(countFireballImpact);
    world.afterEvents.projectileHitEntity.subscribe(countFireballImpact);
    world.afterEvents.entitySpawn.subscribe(({ entity }) => {
      if (entity.typeId === "minecraft:dragon_fireball" && entity.dimension.id === end.id) fireballs++;
    });
    for (let tick = 0; tick < 1800; tick += 5) {
      await system.waitTicks(5);
      const waiting = living("before breath");
      if (tick === 100 && !end.getEntities({ type: DRAGON }).length) {
        try {
          end.spawnEntity(DRAGON, { x: 0.5, y: 90, z: 0.5 });
        } catch (error) {
          console.warn("MUSHROOM_NATIVE_DRAGON_SPAWN " + String(error));
        }
      }
      const clouds = end.getEntities({ type: "minecraft:area_effect_cloud", location: ORIGIN, maxDistance: 64 })
        .filter(cloud => !existingClouds.has(cloud.id));
      if (tick % 100 === 0) console.warn("MUSHROOM_NATIVE_DRAGON_OBSERVED " + JSON.stringify({
        dragons: end.getEntities({ type: DRAGON }).map(dragon => dragon.location), clouds: clouds.map(cloud => cloud.location),
        owner: owner.location, dog: waiting, fireballs, impacts,
      }));
      // Perched breath can create a cloud directly. The only player in this
      // disposable arena uses no potions, and pre-existing clouds are excluded.
      if (clouds.length) {
        console.warn("MUSHROOM_EXPEDITION_DRAGON_CLOUD_OBSERVED " + JSON.stringify({
          clouds: clouds.map(cloud => [cloud.id, cloud.location]), fireballs, impacts,
        }));
        const centers = new Map(clouds.map(cloud => [cloud.id, cloud.location]));
        const cloud = clouds[0].location;
        const y = Math.floor(cloud.y);
        const x = Math.floor(cloud.x);
        const z = Math.floor(cloud.z);
        await world.tickingAreaManager.createTickingArea("mushroom_dragon_cloud_route", {
          dimension: end, from: { x: x - 9, y: y - 1, z: z - 9 }, to: { x: x + 9, y: y + 3, z: z + 9 },
        });
        end.fillBlocks(new BlockVolume({ x: x - 8, y: y - 1, z: z - 8 }, { x: x + 8, y: y - 1, z: z + 8 }), "minecraft:end_stone");
        end.fillBlocks(new BlockVolume({ x: x - 8, y, z: z - 8 }, { x: x + 8, y: y + 2, z: z + 8 }), "minecraft:air");
        // #2335: a fixed east entry can put the dog inside a passing Dragon
        // one tick before the first hit. Keep the original breath exposure
        // and owner separation, rotating the pair away from contact.
        const dragons = end.getEntities({ type: DRAGON }).map(dragon => ({
          body: dragon.location, head: dragon.getHeadLocation(),
        }));
        const parts = dragons.flatMap(({ body, head }) => [body, head]);
        let clearanceAtEntry = -1;
        let entry;
        let observer;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const at = distance => ({ x: cloud.x + dx * distance, y, z: cloud.z + dz * distance });
          const point = at(2.25);
          const distance = Math.min(...parts.map(part => Math.hypot(point.x - part.x, y - part.y, point.z - part.z)));
          if (distance > clearanceAtEntry) {
            clearanceAtEntry = distance;
            entry = point;
            observer = at(-6.5);
          }
        }
        owner.teleport(observer);
        living("staging breath");
        dog.teleport(entry);
        const originalId = dog.id;
        console.warn("MUSHROOM_NATIVE_DRAGON_DOG_START " + JSON.stringify({
          originalId, ownerId: owner.id, cloud, dragons, ...living("at breath entry"),
        }));
        // #1640: the original dog died two damage intervals after the old
        // success line. Require two full seconds clear of every observed cloud.
        let safeSince;
        let lastHealth;
        let retreating = false;
        let sample;
        for (let elapsed = 0; elapsed < 180; elapsed += 2) {
          await system.waitTicks(2);
          const { position: location, health } = living("during retreat");
          const goal = dog.getProperty("mushroom_yorkie:home_goal");
          retreating ||= goal === "camp";
          // Another fireball can land during the 40-tick survival window.
          // Keep the original exposure as well as each new breath center.
          for (const area of end.getEntities({ type: "minecraft:area_effect_cloud", location, maxDistance: 64 })) {
            if (!existingClouds.has(area.id) && !centers.has(area.id)) centers.set(area.id, area.location);
          }
          let clearance = Infinity;
          let nearestCloud;
          for (const [id, center] of centers) {
            const distance = Math.hypot(location.x - center.x, location.z - center.z);
            if (distance < clearance) {
              nearestCloud = id;
              clearance = distance;
            }
          }
          if (!retreating || clearance <= 6 || health < lastHealth) {
            safeSince = undefined;
          } else {
            safeSince ??= elapsed;
          }
          lastHealth = health;
          sample = { goal, nearestCloud, clearance, clearTicks: safeSince === undefined ? 0 : elapsed - safeSince };
          if (safeSince !== undefined && elapsed - safeSince >= 40) {
            console.warn("MUSHROOM_EXPEDITION_DRAGON_CLOUD_RETREAT " + JSON.stringify({
              originalId, at: location, from: cloud, health, clearance, clearTicks: elapsed - safeSince,
            }));
            return;
          }
        }
        throw new Error("The real Dragon cloud did not produce a living retreat: " + JSON.stringify({
          originalId, ownerId: owner.id, cloud, centers: [...centers], impacts, ...sample, ...living("after retreat"),
        }));
      }
    }
    throw new Error(`No vanilla End cloud observed. Dragon fireballs: ${fireballs}, impacts: ${impacts}`);
  } catch (error) {
    // Let the server deliver hurt and death events from the same tick first.
    await system.waitTicks(1);
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});
