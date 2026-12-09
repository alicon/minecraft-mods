// How much each brain is relied on, as one set of knobs per trial (#191). The launcher samples them from a search
// space and passes MUSHROOM_BRAIN_KNOBS; the controller writes the chosen set into the report folder as
// brain-knobs.json so the live watcher (a separate process) reads the same choices and the results can be compared
// knob by knob. Anything left out keeps today's behaviour.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const BRAIN_DEFAULTS = Object.freeze({
  coach: true, // campaign coach (Codex, slow): may change the goal
  jevModel: 'typesafe/jev-1.14', // OpenRouter decisions model (fast, pennies)
  jevStages: 'all', // 'all', 'none', or a list of Jev's decision stages
  jevQuota: 1, // multiplies each stage's per-trial request limit
  jevGapTicks: 45, // least game time between two asks at the same stage
  jevTimeoutMs: 4000, // wait this long for Jev before rules choose
  watcherEvery: 12, // seconds between the watcher's fast-brain glances when calm
  watcherDrive: true, // the fast brain may take the wheel (OpenAI API credit)
  slowBrain: true, // the slow planner (Codex) may be called in when stuck and settled
  handbackGrace: 30, // seconds the rules get after the watcher hands the wheel back
});

export function brainKnobs(raw = process.env.MUSHROOM_BRAIN_KNOBS) {
  let chosen = {};
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) chosen = parsed;
  } catch {
    // A malformed set never blocks play.
  }
  const knobs = { ...BRAIN_DEFAULTS };
  for (const [name, value] of Object.entries(chosen)) {
    if (!Object.hasOwn(BRAIN_DEFAULTS, name)) continue;
    const kind = typeof BRAIN_DEFAULTS[name];
    if (name === 'jevStages' ? value === 'all' || value === 'none' || Array.isArray(value) : typeof value === kind) {
      knobs[name] = value;
    }
  }
  return knobs;
}

export function jevAsksAt(knobs, stage) {
  if (knobs.jevStages === 'all') return true;
  if (knobs.jevStages === 'none') return false;
  return knobs.jevStages.includes(stage);
}

export async function recordBrainKnobs(report, knobs = brainKnobs()) {
  await writeFile(join(report, 'brain-knobs.json'), JSON.stringify(knobs, null, 1)).catch(() => {});
  return knobs;
}
