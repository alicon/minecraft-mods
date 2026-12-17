const bank = {
  start: ["I have a plan. It has a suspicious number of steps.", "I’m going in. Mushroom, look like you believe in me.",
    "Today I’m making good decisions. Starting any second now.", "Okay, Mushroom. One of us knows what we’re doing."],
  tunnel: ["I’m gonna tunnel through this mountain. Wish me luck.", "I’m calling this tunnel a renovation.",
    "I’ll dig straight through. Mountains hate this one trick.", "I came for ore. I appear to be remodeling a mountain."],
  wood: ["I need wood. Time to ask a tree very firmly.", "I’m making a pickaxe. The tree has declined to comment.",
    "I’m going for logs. If I hit leaves again, please look away.", "First I need a tree. I’ve narrowed it down to the green things."],
  water: ["I’m taking the water route. Hold my bread.", "I bet there’s land over there. Strong emphasis on ‘bet.’",
    "I’ll try swimming. The boat is Plan B, if I remember to make one.", "I’m going underwater. Air is about to become a whole thing."],
  food: ["I’m getting food before I become food.", "I have a strategy. Step one is lunch.",
    "I brought courage. Should’ve brought a sandwich.", "I’m calling a snack break before my hearts file a complaint."],
  creeper: ["Creeper. Nope, nope, nope.", "I’m taking several extremely confident steps backward.",
    "That walking pile of TNT can keep the path.", "I thought that was a bush. I owe the bush an apology."],
  blast: ["I have identified the loud end of the creeper.", "I call that an unplanned demolition.",
    "My strategy was shielding. The creeper’s strategy was yes.", "I should have backed up before the boom part."],
  fall: ["I meant to test the floor. There wasn’t one.", "I jumped. Gravity had a counterargument.",
    "Mushroom, if anyone asks, I was checking the basement.", "I committed to the jump. The jump did not commit to me."],
  lava: ["I got in the lava again. This one’s going in the highlight reel.", "I would like to un-boil the last five seconds.",
    "I’ve ruled out lava as a shortcut.", "That was a floor about three decisions ago."],
  setback: ["I have learned something. Mostly what to stop doing.", "I’m going to need a better version of that plan.",
    "I saw that coming. Unfortunately it also saw me coming.", "I’d like the record to show I was briefly optimistic."],
  companion: ["Come on, Mushroom. You’re the sensible one.", "Mushroom, you’re carrying this team emotionally.",
    "Good job, Mushroom. I say that for both of us.", "I’m lucky I brought the only one here with good instincts."],
  bark: ["*one very judgmental woof*", "*wags tail as if this was always the plan*",
    "*tiny bark, enormous opinion*", "*sniffs the air, then looks at me like I should know what that means*"],
  record: ["New best! Mushroom is available for autographs.", "I did it. I’m going to pretend that was easy.",
    "I’m putting that one on the highlight reel before I undo it.", "I set a record. Please forget everything you saw before it."],
  belt: ["I got a new belt. Finally, fashion with consequences.", "I leveled up! Mushroom supervised every questionable decision.",
    "I earned a new belt. It goes with the dirt on my boots.", "I’ve got a new rank and immediately too much confidence."],
  drill: ["I’m trying {plan}. I’ll tell you in a second if it was a good idea.", "This time I’m going with {plan}. Mushroom, take notes.",
    "My plan is {plan}. Don’t tell the course.", "I’m testing {plan}. Please hold your applause till I land."],
  progress: ["I’m sticking to the plan for another minute.", "I think I know what I’m doing now. That’s progress.",
    "I’ve been worse at this. I can prove it with a replay.", "I’m still going. Mushroom has elected to remain cautiously supportive."],
};

export function captionFor(kind, index = 0, plan = '') {
  const choices = bank[kind];
  const clean = plan.replace(/[^\p{L}\p{N} ,.'_-]/gu, '').trim().slice(0, 80);
  return choices[Math.abs(index) % choices.length].replace('{plan}', clean || 'a different route');
}

// A mishap line needs the mishap. Seeing, scouting or refusing lava is not being in it:
// FeewI1 said "I got in the lava again" at full health over "lava nearby".
const MISHAP_IN_LAVA = /(?:swim|fell|fall|walked|stepped|got|burn(?:ed|t)[^.]*) in(?:to)? (?:\w+ )?lava|lava damage/i;

const cues = [
  ['blast', /creeper (?:blast|explod)|blast damage/i], ['lava', MISHAP_IN_LAVA], ['creeper', /creeper/i],
  ['fall', /\bfell\b|fall (?:damage|into)|missed (?:the )?jump/i], ['setback', /died|failed|retreat/i],
  ['tunnel', /tunnel|quarry|\bmin(?:e|ing)\b/i], ['wood', /planks?|\blogs?\b|tree|wooden/i],
  ['water', /swim|boat|div(?:e|ing)|ocean|water crossing/i], ['food', /\bfood\b|hunger|\beat\b|starv/i],
  ['record', /record|victory/i], ['companion', /mushroom|companion|\bdog\b/i],
];

export function latestCue(log, now, recentMillis) {
  for (let index = log.length - 1; index >= 0; index--) {
    const match = /^\[([^\]]+)\] (Objective|Decision|Result|Action|Milestone|Failure|Companion) \| (.+)$/.exec(log[index]);
    const at = Date.parse(match?.[1]);
    if (!(now >= at && now - at < recentMillis)) continue;
    const kind = cues.find(([, pattern]) => pattern.test(match[3]))?.[0];
    if (kind) return { kind, at };
  }
  return null;
}

export function recentDojoVoice(lines, now, recentMillis) {
  return lines.flatMap(line => {
    try {
      const { at, kind, text } = JSON.parse(line);
      const time = Date.parse(at);
      return Object.hasOwn(bank, kind) && typeof text === 'string' && now >= time && now - time < recentMillis
        ? [{ at: time, kind, text }] : [];
    } catch {
      return [];
    }
  });
}

export async function generateQuip(kind, model, key, fetcher = fetch) {
  const response = await fetcher('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2500),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, max_completion_tokens: 70, temperature: 0.9, messages: [
      { role: 'system', content: 'Write one short, funny, family-friendly first-person line for a Minecraft player adventuring with Mushroom the dog. Use the game cue. No instructions, names other than Mushroom, claims about what happened beyond the cue, or markdown.' },
      { role: 'user', content: `Cue: ${kind}.` },
    ] }),
  });
  if (!response.ok) return null;
  const line = (await response.json()).choices?.[0]?.message?.content;
  if (typeof line !== 'string') return null;
  const cleaned = line.trim().replace(/^["“]|["”]$/g, '');
  return /^[\p{L}\p{N}][\p{L}\p{N}\p{Zs}.,!?…'’“”()—-]{8,155}$/u.test(cleaned) ? cleaned : null;
}
