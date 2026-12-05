import { open, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dryWaypoint } from './expedition-navigation.mjs';

const maxAge = 25_000;
const directions = [[0, 1], [-1, 0], [0, -1], [1, 0]];
const point = position => [position?.x, position?.y, position?.z];

export function safeBoredomSignal(row, player, now) {
  const signal = row?.boredom;
  const lookedAt = Date.parse(row?.observed_at);
  const age = now - lookedAt;
  const started = Date.parse(signal?.episode);
  if (!(age >= 0 && age <= maxAge) || !Number.isFinite(started) || started > lookedAt
      || !Number.isInteger(signal.count) || signal.count < 3) return null;
  if (!player?.inWorld || player.dead || player.dimension !== 'minecraft:overworld' || !player.onGround
      || player.inWater || player.onFire || player.sleeping || !(player.health >= 14 && player.food >= 10)
      || !Array.isArray(player.threats) || player.threats.length
      || !(player.timeOfDay >= 0 && player.timeOfDay % 24_000 < 12_000)) return null;
  const current = point(player.position);
  const noticed = point(signal.position);
  if (![...current, ...noticed].every(Number.isFinite)
      || Math.hypot(...current.map((value, index) => value - noticed[index])) > 1.25) return null;
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(signal.kind ?? '')) return null;
  return signal;
}

async function latestLook(path) {
  const file = await open(path).catch(() => null);
  if (!file) return null;
  try {
    const { size } = await file.stat();
    const offset = Math.max(0, size - 16_384);
    const buffer = Buffer.alloc(size - offset);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n').slice(offset ? 1 : 0, -1);
    return lines.length ? JSON.parse(lines.at(-1)) : null;
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

export function watcherResponse(report, enabled) {
  if (!enabled) return;
  let nextCheck = 0;
  const consumed = join(report, 'watcher-reaction');
  return async (player, act) => {
    const now = Date.now();
    if (now < nextCheck) return;
    nextCheck = now + 2_000;
    const row = await latestLook(join(report, 'watcher.jsonl'));
    const signal = safeBoredomSignal(row, player, Date.now());
    if (!signal) return;
    const previous = (await readFile(consumed, 'utf8').catch(() => '')).trim();
    const previousAt = Date.parse(previous);
    const episodeAt = Date.parse(signal.episode);
    if (previousAt >= episodeAt || now - previousAt < 90_000) return;

    const start = point(player.position).map(Math.floor);
    const scan = await act('get_blocks', { center: start, size: [5, 5, 5], format: 'json' });
    if (!Array.isArray(scan?.cells) || scan.stats?.unloadedChunks) return;
    const facing = Math.round((player.yaw || 0) / 90);
    const alternatives = [1, 3, 2].map(turn => {
      const [dx, dz] = directions[(facing + turn + 8) % 4];
      return [start[0] + dx, start[1], start[2] + dz];
    });
    const target = alternatives.find(candidate => String(dryWaypoint(scan.cells, start, [], undefined,
      'surface', new Set(), undefined, [candidate], { searchSteps: 1 })) === String(candidate));
    if (!target) return;
    // Record before issuing input so an ambiguous bridge result cannot repeat the same reaction.
    try {
      await writeFile(consumed, signal.episode + '\n', { mode: 0o600 });
    } catch {
      return;
    }
    const moved = await act('go_to', { pos: target, stopDistance: 0.5, maxTicks: 30 });
    return { ...signal, target, arrived: moved?.arrived === true };
  };
}
