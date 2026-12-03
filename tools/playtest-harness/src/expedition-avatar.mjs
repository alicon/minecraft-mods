import { createHash } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const personalities = [
  'Dry and observant. Underreacts to absurdity and is fiercely protective of his dog.',
  'Mouthy and improvisational. Makes big promises and laughs when a plan backfires.',
  'Earnest and dramatic. Treats a tiny win like a big adventure and tells the dog first.',
  'Fussy builder with dry humor. Talks to the dog like a coworker.',
  'Cheerful daredevil. The bravado evaporates when something goes wrong.',
];

export function cleanAvatarLine(value) {
  if (typeof value !== 'string' || value.length > 160) return '';
  return value.replace(/[\p{Cc}\p{Cf}§]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export async function avatarDialogue(report, narrate, enabled = process.env.MUSHROOM_EXPEDITION_AVATAR_CHAT !== '0') {
  if (!enabled) return;
  const world = process.env.MUSHROOM_EXPEDITION_SEED || basename(report);
  const personality = personalities[createHash('sha256').update(world).digest()[0] % personalities.length];
  const path = join(report, 'avatar-chat-latest.json');
  let last = await readFile(path, 'utf8').then(JSON.parse).catch(() => null);
  return {
    context(tick, mushroomNearby) {
      if (!last || tick - last.tick >= 1_500) {
        return { avatarVoice: { personality, mushroomNearby, previousLine: last?.line } };
      }
      return {};
    },
    async speak(tick, value) {
      const line = cleanAvatarLine(value);
      if (!line || last && (line === last.line || tick - last.tick < 1_500)) return;
      last = { tick, line, personality };
      await writeFile(path + '.next', JSON.stringify(last), { mode: 0o600 });
      await rename(path + '.next', path);
      await narrate('Avatar', line);
    },
  };
}
