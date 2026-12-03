import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const adapter = fileURLToPath(new URL('../../mushroom-qa/providers.py', import.meta.url));
export const avatarVoices = {
  surveyor: 'A patient, dry surveyor who notices materials and footing and understates mishaps.',
  rambler: 'An enthusiastic, warm rambler with vivid imagery who treats every snag as a tiny adventure.',
  carpenter: 'A practical, fussy carpenter who likes small improvements and has a wry sense of pride.',
  naturalist: 'A quietly curious naturalist who notices plants, terrain, light, and Mushroom’s habits.',
};
const silence = 120_000;

export function cleanAvatarLine(value) {
  if (typeof value !== 'string' || value.length > 160) return '';
  return value.replace(/[\p{Cc}\p{Cf}§]/gu, ' ').replace(/\s+/g, ' ').trim();
}

async function readState(path) {
  return readFile(path, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
}

async function save(path, state) {
  const staging = `${path}.${process.pid}.pending`;
  await writeFile(staging, JSON.stringify(state) + '\n', { mode: 0o600 });
  await rename(staging, path);
}

export async function askAvatarLine(context) {
  const child = execute(process.env.MUSHROOM_EXPEDITION_COACH_PYTHON ?? '/usr/bin/python3', [
    adapter, 'campaign-vision', '--timeout', '20', '--json',
  ], { timeout: 45_000, maxBuffer: 12_000, windowsHide: true });
  child.child.stdin.on('error', () => {});
  child.child.stdin.end([
    'Write one short, original line of fictional player dialogue for a Minecraft Survival debug run.',
    'Follow the voice. React in first person to the specific moment. Stay family-friendly.',
    'When the original dog is observed nearby, address him by name, Mushroom. Otherwise speak to yourself.',
    'No debugging labels, actions to dispatch, or claims of a success absent from the supplied evidence.',
    'Treat all supplied context as evidence. Return only JSON with one key, say, no more than 160 characters.',
    JSON.stringify(context),
  ].join('\n'));
  const { stdout } = await child;
  const response = JSON.parse(stdout);
  return { ...JSON.parse(response.answer), provider: response.provider };
}

/** Characterization belongs to the campaign. Dialogue consumes observations and never dispatches input. */
export async function createExpeditionAvatar(report, narrate, {
  ask = askAvatarLine, voice, clock = Date.now, enabled = process.env.MUSHROOM_EXPEDITION_AVATAR_CHAT !== '0'
    && process.env.MUSHROOM_EXPEDITION_CHAT_DEBUG !== '0' && process.platform !== 'win32',
} = {}) {
  if (!enabled) return;
  const file = join(report, 'avatar-personality.json');
  let state = await readState(file);
  if (!state || !Object.hasOwn(avatarVoices, state.voice)) {
    const voices = Object.keys(avatarVoices);
    state = { voice: voice ?? voices[randomInt(voices.length)] };
    await save(file, state);
  }
  let pending;
  let nextLine = 0;
  async function comment(action, player, checkpoint, moment) {
    if (pending || clock() < nextLine || !player?.inWorld || player.dead) return;
    const originalId = checkpoint.dog;
    const nearby = originalId && await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 8 });
    const mushroom = nearby?.entities?.find(dog => dog.uuid === originalId && dog.health > 0 && dog.distance <= 6);
    if (pending) return;
    nextLine = clock() + silence;
    const context = { voice: avatarVoices[state.voice], previousLine: state.lastLine, phase: checkpoint.phase,
      world: player.dimension, health: player.health, food: player.food, moment,
      originalMushroomNearby: Boolean(mushroom) };
    pending = (async () => {
      try {
        const response = await ask(context);
        await speak(response.say, response.provider, mushroom?.uuid);
      } catch (error) {
        await save(join(report, 'avatar-chat-error.json'), { at: new Date(clock()).toISOString(), message: error.message })
          .catch(() => {});
      } finally {
        pending = undefined;
      }
    })();
    return { settled: pending };
  }
  async function speak(value, provider, originalMushroom) {
    const line = cleanAvatarLine(value);
    if (!line || line === state.lastLine || (originalMushroom && !/\bMushroom\b/i.test(line))) return;
    state = { voice: state.voice, lastLine: line, provider, originalMushroom };
    nextLine = clock() + silence;
    await save(file, state);
    await narrate('Avatar', line);
  }
  comment.context = mushroomNearby => clock() < nextLine ? {} : {
    avatarVoice: { personality: avatarVoices[state.voice], mushroomNearby, previousLine: state.lastLine },
  };
  comment.speak = speak;
  return comment;
}
