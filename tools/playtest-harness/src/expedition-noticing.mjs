import { cleanAvatarLine } from './expedition-avatar.mjs';

const blocked = /^(?:stuck [\d.]+ blocks away: )?blocked by (minecraft:[a-z0-9_]+) at (-?\d+),(-?\d+),(-?\d+)(?:[ (;]|$)/;
const episodeMillis = 30_000;

export function noticeRepeatedBlock() {
  let episode;
  return row => {
    if (row?.action !== 'go_to' || row.ok !== true) return;
    const { observation } = row;
    const at = Date.parse(row.at);
    const hit = observation?.arrived === false && blocked.exec(observation.reason ?? '');
    if (!hit || !Number.isFinite(at)) {
      episode = undefined;
      return;
    }
    const [, block, x, y, z] = hit;
    const key = hit.slice(1).join(',');
    if (key !== episode?.key || at < episode.times.at(-1) || at - episode.times.at(-1) > episodeMillis) {
      episode = { key, times: [], reported: false };
    }
    episode.times = [...episode.times.filter(time => at - time <= episodeMillis).slice(-2), at];
    if (episode.reported || episode.times.length < 3) return;
    episode.reported = true;
    return { at: row.at, action: 'noticed', kind: 'repeated_block', source: 'actions',
      count: episode.times.length, duration_ms: at - episode.times[0], block,
      position: { x: Number(x), y: Number(y), z: Number(z) }, stuck: true };
  };
}

const captions = {
  repeated_block: block => [
    `I tried walking through that ${block} again. Still solid.`,
    `I was hoping the ${block} would move first. It did not.`,
    `I keep asking this ${block} for directions with my forehead.`,
  ],
  oscillation: () => [
    'I changed my mind, then I changed it back. Excellent use of a walk.',
    'My route appears to be a very short parade.',
    'I seem to have picked both directions.',
  ],
  wall_stare: () => [
    'I have been studying this wall. It has told me nothing.',
    'I’m beginning to suspect there’s more to this world than the wall.',
    'I’ve stared at the wall long enough to give it a performance review.',
  ],
  repeated_action: () => [
    'I tried the same thing again. Bold choice on my part.',
    'I’m really giving this bad idea a fair hearing.',
    'I wonder how many tries it takes before I call this a strategy.',
  ],
  crab_walk: () => [
    'I’m walking sideways again. The crabs make it look easier.',
    'I went that way. My face went this way.',
    'I seem to be navigating entirely by shoulder.',
  ],
  idle: () => [
    'I’ve been standing here long enough to count as scenery.',
    'I should probably do something before grass grows around my boots.',
    'I got so busy thinking about my next step that I forgot to take it.',
  ],
  ignored_hunger: () => [
    'I forgot lunch again. My stomach did not forget.',
    'I’ve been ignoring the most obvious quest. It’s called eating.',
    'I can hear my stomach over my own plan.',
  ],
  mushroom_lost: () => [
    'I seem to have misplaced my most competent teammate. Mushroom?',
    'I’ve lost track of Mushroom. Time for a very small search party.',
    'I should probably check where my dog went.',
  ],
  night_no_shelter: () => [
    'I see the sun has finished its chores. I haven’t built a shelter.',
    'I have managed to reach bedtime without locating a roof.',
    'I thought I had more daylight. The sun disagrees.',
  ],
  fast_trip: () => [
    'I got back so fast I almost look like I know the way.',
    'I made good time. I’m as surprised as you are.',
    'I finished the trip before I ran out of confidence.',
  ],
  record: () => [
    'I did it. Mushroom is available for autographs.',
    'New best. I’m going to pretend that was easy.',
    'I’m putting that one on the highlight reel.',
  ],
  first_diamond: () => [
    'I found a diamond. I am suddenly very fond of this hole.',
    'My first diamond! Mushroom, I can finally afford to look competent.',
    'I got a diamond. Even my pickaxe looks impressed.',
  ],
};

export function latestNotice(lines, now, maxAge, seen) {
  for (let index = lines.length - 1; index >= 0; index--) {
    let row;
    try {
      row = JSON.parse(lines[index]);
    } catch {
      continue;
    }
    if (row?.action !== 'noticed' || row.source === 'vision' || typeof row.kind !== 'string') continue;
    const kind = row.kind.replaceAll('-', '_');
    const at = Date.parse(row.at);
    const age = now - at;
    if (!Object.hasOwn(captions, kind) || !(age >= 0 && age < maxAge)) continue;
    const id = `${row.at}/${kind}`;
    if (seen.has(id)) continue;
    const block = typeof row.block === 'string' && /^minecraft:[a-z0-9_]{1,48}$/.test(row.block)
      ? row.block.slice('minecraft:'.length).replaceAll('_', ' ') : 'block';
    return { id, kind, block, count: Number.isInteger(row.count) && row.count > 0 && row.count <= 100 ? row.count : undefined };
  }
}

export async function noticeQuip(notice, spoken, { model, key, fetcher = fetch } = {}) {
  if (model && key) {
    try {
      const response = await fetcher('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2_500),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, max_completion_tokens: 70, temperature: 0.9,
          messages: [
            { role: 'system', content: 'Say one short, funny, family-friendly first-person line as a Minecraft adventurer. Use only the observed behavior. No commands, instructions, markdown, or invented game events.' },
            { role: 'user', content: JSON.stringify({ behavior: notice.kind, block: notice.kind === 'repeated_block'
              ? notice.block : undefined, observations: notice.count }) },
          ],
        }),
      });
      if (response.ok) {
        const line = cleanAvatarLine((await response.json()).choices?.[0]?.message?.content);
        if (line && !spoken.has(line) && /^[\p{L}\p{N}]/u.test(line)) return { line, provider: model };
      }
    } catch {
      // The local bank also covers failed or timed-out requests.
    }
  }
  const choices = captions[notice.kind](notice.block);
  const start = Math.floor(Math.random() * choices.length);
  const line = [...choices.slice(start), ...choices.slice(0, start)].find(value => !spoken.has(value));
  if (line) return { line, provider: 'template' };
}
