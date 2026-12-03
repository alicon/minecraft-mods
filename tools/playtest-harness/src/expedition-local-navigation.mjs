import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stalledNavigation, surveyNearbyExit } from './expedition-field-vision.mjs';
import { dryStepKey } from './expedition-navigation.mjs';
import { useShelterDoor } from './expedition-shelter.mjs';

const coordinates = pose => [pose.position.x, pose.position.y, pose.position.z];
const tile = pose => coordinates(pose).map(Math.floor);
const separation = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const blockPosition = point => Array.isArray(point) && point.length === 3 && point.every(Number.isSafeInteger);
const ready = pose => pose?.inWorld && pose.position && !pose.dead && pose.onGround && !pose.inWater && !pose.onFire
  && !pose.threats?.some(threat => threat.distance <= 6);

export function recallRoute(routes, dimension, from) {
  const route = routes.find(entry => entry.dimension === dimension && separation(entry.from, from) <= 3);
  return route?.steps ?? [];
}

async function save(path, data) {
  const staging = path + '.next';
  await writeFile(staging, JSON.stringify(data));
  await rename(staging, path);
}

export async function localNavigation(native, report, narrate) {
  const memoryPath = join(report, 'navigation-memory.json');
  const statusPath = join(report, 'local-navigation.json');
  const stored = await readFile(memoryPath, 'utf8').then(JSON.parse).catch(() => []);
  const routes = Array.isArray(stored) ? stored.filter(route => typeof route?.dimension === 'string'
    && blockPosition(route.from) && Array.isArray(route.steps) && route.steps.length <= 12
    && route.steps.length > 0 && route.steps.every(blockPosition)) : [];
  const samples = [];
  const moveFailures = [];
  const breadcrumbs = [];
  let latestPose;
  let episode;
  let retryAt = 0;
  let leaveBehind;

  async function play(name, args) {
    const result = await native(name, args);
    if (name === 'observe' && result?.inWorld) {
      if (result.dead || result.dimension !== latestPose?.dimension) {
        samples.length = 0;
        moveFailures.length = 0;
        breadcrumbs.length = 0;
        episode = undefined;
        retryAt = 0;
      }
      latestPose = result;
    }
    if (name === 'go_to' && args?.pos && latestPose?.inWorld) {
      const reached = result?.position;
      if (!result?.arrived) moveFailures.push(latestPose.gameTime);
      else if (Array.isArray(reached) && separation(coordinates(latestPose), reached) > 0.5) {
        breadcrumbs.push(reached.map(Math.floor));
      }
      if (moveFailures.length > 16) moveFailures.shift();
      if (breadcrumbs.length > 20) breadcrumbs.shift();
    }
    return result;
  }

  async function recover(pose) {
    if (!ready(pose)) {
      episode = undefined;
      samples.length = 0;
      return false;
    }
    samples.push(pose);
    while (samples.length && pose.gameTime - samples[0].gameTime > 210) samples.shift();
    while (moveFailures.length && pose.gameTime - moveFailures[0] > 210) moveFailures.shift();
    if (!episode && pose.gameTime < retryAt) return false;
    const from = tile(pose);
    if (!episode) {
      const stall = stalledNavigation(samples, moveFailures.length);
      if (!stall) return false;
      const remembered = recallRoute(routes, pose.dimension, from);
      const recent = [...breadcrumbs].reverse().filter(point => separation(point, from) <= 8);
      episode = { from, stall, steps: [], footprint: new Set(), visited: new Set(), rejected: new Set(),
        checkedDoors: new Set(), remembered: remembered.length ? remembered : recent, probes: 0, underRoof: undefined };
    }
    const attempt = episode;
    const finish = async (status, current) => {
      const recovered = status === 'navigation resumed';
      if (recovered) {
        const route = { dimension: current.dimension, from: attempt.from, steps: attempt.steps, tick: current.gameTime };
        const repeated = routes.findIndex(candidate => candidate.dimension === route.dimension && separation(candidate.from, route.from) <= 3);
        if (repeated >= 0) routes.splice(repeated, 1);
        routes.unshift(route);
        routes.splice(20);
        await save(memoryPath, routes);
        leaveBehind = { dimension: current.dimension, from: attempt.from, covered: attempt.footprint };
      }
      await save(statusPath, { status, ...attempt.stall, from: attempt.from, steps: attempt.steps,
        position: coordinates(current), dimension: current.dimension, tick: current.gameTime });
      await narrate(`Local navigation: ${status} after ${attempt.steps.length} verified steps.`);
      retryAt = current.gameTime + 180;
      episode = undefined;
      samples.length = 0;
      moveFailures.length = 0;
      return false;
    };
    if (attempt.probes++ >= 7) return finish('no verified exit', pose);
    attempt.visited.add(String(from));
    const sight = await surveyNearbyExit(play, pose, attempt.visited, attempt.rejected, attempt.remembered, {
      stopInOpen: attempt.underRoof && attempt.steps.length > 0,
    });
    if (!sight) return finish('exit scan interrupted', latestPose?.position ? latestPose : pose);
    attempt.underRoof ??= sight.underRoof;
    if (attempt.steps.length && (attempt.underRoof && !sight.underRoof || separation(attempt.from, from) >= 6)) {
      return finish('navigation resumed', pose);
    }
    const walk = pos => play('go_to', { pos, maxTicks: 30, stopDistance: 0.3 });
    let step = sight.route?.next;
    let result;
    if (sight.door && !attempt.checkedDoors.has(String(sight.door))) {
      attempt.checkedDoors.add(String(sight.door));
      const tried = await walk(sight.door);
      const [x, y, z] = sight.door;
      const blockedByDoor = [y, y + 1].some(height => tried?.reason?.includes(`_door at ${x},${height},${z} (`));
      if (tried?.arrived || blockedByDoor && ready(await play('observe')) && await useShelterDoor(play, sight.door)) {
        step = sight.door;
        result = tried?.arrived ? tried : await walk(step);
      }
    }
    if (!step) return finish('no verified exit', pose);
    result ??= await walk(step);
    const current = await play('observe');
    if (!ready(current)) return finish('exit movement interrupted', current?.position ? current : pose);
    if (!result?.arrived) attempt.rejected.add(dryStepKey(from, step));
    if (separation(coordinates(pose), coordinates(current)) >= 0.5) attempt.steps.push(tile(current));
    for (const column of sight.covered) attempt.footprint.add(column);
    if (sight.underRoof) attempt.footprint.add(String([from[0], from[2]]));
    return true;
  }

  return {
    play, recover,
    recentlyExited(pose) {
      if (leaveBehind?.dimension === pose.dimension && separation(leaveBehind.from, tile(pose)) <= 18) {
        return leaveBehind.covered;
      }
    },
  };
}
