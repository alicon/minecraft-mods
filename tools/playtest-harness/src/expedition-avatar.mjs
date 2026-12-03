import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { askCampaignAdviser } from './expedition-coach.mjs';

export const avatarVoices = {
  surveyor: 'A patient, dry surveyor who notices materials and footing and understates mishaps.',
  rambler: 'An enthusiastic, warm rambler with vivid imagery who treats every snag as a tiny adventure.',
  carpenter: 'A practical, fussy carpenter who likes small improvements and has a wry sense of pride.',
  naturalist: 'A quietly curious naturalist who notices plants, terrain, light, and Mushroom’s habits.',
};

export function cleanAvatarLine(value) {
  if (typeof value !== 'string' || value.length > 160) return '';
  return value.replace(/[\p{Cc}\p{Cf}§]/gu, ' ').replace(/\s+/g, ' ').trim();
}

async function load(path) {
  return readFile(path, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
}

/** Preserve a campaign's character in the native archive and keep dialogue separate from game input. */
export async function avatarDialogue(report, narrate, enabled = process.env.MUSHROOM_EXPEDITION_AVATAR_CHAT !== '0'
    && process.env.MUSHROOM_EXPEDITION_CHAT_DEBUG !== '0', preferredVoice) {
  if (!enabled) return;
  const run = basename(report);
  const path = join(report, 'avatar-personality.json');
  let state = await load(path);
  const persist = async () => {
    await writeFile(path + '.next', JSON.stringify(state) + '\n', { mode: 0o600 });
    await rename(path + '.next', path);
  };
  if (!state || !Object.hasOwn(avatarVoices, state.voice)) {
    const voices = Object.keys(avatarVoices);
    const legacy = await load(join(report, 'avatar-chat-latest.json')).catch(() => undefined);
    const voice = preferredVoice ?? voices[createHash('sha256').update(run).digest()[0] % voices.length];
    state = { voice, ...(legacy?.personality && { personality: legacy.personality, lastLine: legacy.line }) };
    await persist();
  }
  const ready = tick => state.run !== run || tick - state.tick >= 1_500;
  return {
    context(tick, originalMushroom) {
      return ready(tick) ? { avatarVoice: { personality: state.personality || avatarVoices[state.voice],
        mushroomNearby: Boolean(originalMushroom), previousLine: state.lastLine } } : {};
    },
    async speak(tick, value, { originalMushroom, provider } = {}) {
      const line = cleanAvatarLine(value);
      if (!line || line === state.lastLine || !ready(tick)
          || Boolean(originalMushroom) !== /\bMushroom\b/i.test(line)) return;
      state = { ...state, run, tick, lastLine: line, originalMushroom, provider };
      await persist();
      await narrate('Avatar', line);
      return true;
    },
  };
}

/** Exercise the managed avatar character without dispatching a gameplay objective in a disposable replay. */
export async function createExpeditionAvatar(report, narrate, { voice } = {}) {
  const avatar = await avatarDialogue(report, narrate, undefined, voice);
  if (!avatar) return;
  return async function comment(action, player, checkpoint, moment) {
    const view = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 8 });
    const originalMushroom = view?.entities?.find(dog =>
      dog.uuid === checkpoint.dog && dog.health > 0 && dog.distance <= 6)?.uuid;
    const context = avatar.context(player.gameTime, originalMushroom);
    if (!context.avatarVoice) return;
    const settled = askCampaignAdviser(report, randomUUID().slice(0, 8), {
      ...context, dimension: player.dimension, health: player.health, food: player.food, phase: checkpoint.phase, moment,
    }, { continue: 'Give a short avatar line for the managed debug replay. The current Survival job continues.' },
    { captureView: false }).then(reply => avatar.speak(player.gameTime, reply.say,
      { originalMushroom, provider: reply.provider }));
    return { settled };
  };
}
