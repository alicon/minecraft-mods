import { execFile, spawnSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brainKnobs, jevAsksAt } from './brain-knobs.mjs';
import { campaignCoach, writeCampaignCoachHandoff } from './expedition-coach.mjs';

const execute = promisify(execFile);
const providerAdapter = fileURLToPath(new URL('../../mushroom-qa/providers.py', import.meta.url));
const inferenceConfigFile = () => process.env.MUSHROOM_INFERENCE_CONFIG
  ?? join(homedir(), 'Library/Application Support/MushroomQA/inference.json');

async function shouldUseAgyForJev(hasOpenRouterKey) {
  const explicit = (process.env.MUSHROOM_JEV_HARNESS ?? '').trim().toLowerCase();
  if (explicit === 'agy' || explicit === 'antigravity') return true;
  if (explicit === 'openrouter') return false;
  const shared = JSON.parse(await readFile(inferenceConfigFile(), 'utf8').catch(() => '{}'));
  const harness = String(shared.harness ?? '').trim().toLowerCase();
  if ((harness === 'agy' || harness === 'antigravity') && (shared.jev_via_agy === true || !hasOpenRouterKey)) {
    return true;
  }
  return false;
}

// Jev spends real OpenRouter credit (the owner's $68 on 2026-12-08), so every run on this machine shares one ledger
// and Jev stops at the cap. Only these quick in-game choices use it; anything slow goes through Codex instead.
const spendFile = () => process.env.MUSHROOM_JEV_SPEND_FILE
  ?? join(homedir(), 'Library/Application Support/MushroomQA/jev-spend.json');
const spendCap = () => Number(process.env.MUSHROOM_JEV_SPEND_CAP_USD ?? 60);

export async function jevSpent() {
  const saved = JSON.parse(await readFile(spendFile(), 'utf8').catch(() => '{}'));
  return Number.isFinite(saved.spentUsd) ? saved.spentUsd : 0;
}

async function recordJevSpend(costUsd) {
  if (!(costUsd > 0)) return;
  try {
    const file = spendFile();
    const spentUsd = await jevSpent() + costUsd;
    await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ spentUsd, capUsd: spendCap(), at: new Date().toISOString() }));
    await rename(temporary, file);
  } catch {
    // A ledger that can't be written never blocks play; the cap check reads whatever was saved.
  }
}

export async function expeditionPolicy(mode, coachingFile, narrate, knobs = brainKnobs()) {
  if (mode === 'rules' || mode === 'fleet-hybrid') return {};
  if (mode === 'hybrid') {
    const report = dirname(coachingFile);
    const coach = knobs.coach ? await campaignCoach(report, narrate) : undefined;
    const tactics = await expeditionPolicy('jev', coachingFile, narrate, knobs).catch(async error => {
      if (!error.message.startsWith('Set OPENROUTER_API_KEY')) throw error;
      await narrate('Decision', 'Jev is unavailable. Rules will choose tactics and the campaign coach can still change the goal.');
      return {};
    });
    return {
      ...tactics,
      portalCoach: coach,
      coachHandoff: evidence => writeCampaignCoachHandoff(report, evidence),
    };
  }
  if (mode !== 'jev') throw new Error(`Unknown expedition policy ${mode}`);
  const key = process.env.OPENROUTER_API_KEY || spawnSync('/usr/bin/security', [
    'find-generic-password', '-a', userInfo().username, '-s', 'mushroom-qa-openrouter', '-w',
  ], { encoding: 'utf8', timeout: 7_000 }).stdout?.trim();
  const useAgy = await shouldUseAgyForJev(Boolean(key));
  if (!key && !useAgy) throw new Error('Set OPENROUTER_API_KEY or add the Mushroom QA OpenRouter key to Keychain');
  const limits = Object.fromEntries(Object.entries({
    scout_for_wool: 48, prepare_gear: 16, leave_quarry: 12, portal_scout: 16, mine_target: 24, camp_supplies: 8,
  }).map(([stage, limit]) => [stage, Math.max(0, Math.round(limit * knobs.jevQuota))]));
  const budgetFile = join(dirname(coachingFile), 'jev-budget.json');
  const recorded = await readFile(budgetFile, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  });
  const saved = JSON.parse(recorded);
  const remaining = Object.fromEntries(Object.entries(limits).map(([stage, limit]) => {
    const value = saved[stage] ?? limit;
    if (!Number.isInteger(value) || value < 0) throw new Error('Invalid saved Jev request budget');
    return [stage, Math.min(value, limit)]; // a resumed trial may carry a quota from a larger knob setting
  }));
  const lastDecisionTick = new Map();
  let unavailable = false;
  async function ask(player, stage, state, instructions, criteria, fallback) {
    // Keep the existing saved scouting quota shared across both materials.
    const budgetStage = stage === 'scout_for_timber' ? 'scout_for_wool' : stage;
    if (unavailable || !jevAsksAt(knobs, stage) || !remaining[budgetStage]
      || player.gameTime - (lastDecisionTick.get(stage) ?? -Infinity) < knobs.jevGapTicks) {
      return fallback;
    }
    if (!useAgy && await jevSpent() >= spendCap()) {
      unavailable = true;
      await narrate?.('Decision', 'Jev has used its OpenRouter budget. Rules choose from here.', 15_000);
      return fallback;
    }
    lastDecisionTick.set(stage, player.gameTime);
    remaining[budgetStage]--;
    const budgetUpdate = `${budgetFile}.${process.pid}.tmp`;
    await writeFile(budgetUpdate, JSON.stringify(remaining), { flag: 'wx' });
    await rename(budgetUpdate, budgetFile);
    const coaching = (await readFile(coachingFile, 'utf8').catch(() => '')).trim().slice(0, 400);
    const start = performance.now();
    const trace = { at: new Date().toISOString(), policy: useAgy ? 'jev-agy' : 'jev', stage, gameTime: player.gameTime, ...state, chosen: null };
    if (coaching) trace.coaching = coaching;
    try {
      if (useAgy) {
        const timeoutSeconds = Math.max(10, Math.ceil((knobs.jevTimeoutMs ?? 15_000) / 1000));
        const prompt = [
          'Choose the single best immediate Minecraft Survival tactical option from criteria.',
          `Instructions: ${instructions}`,
          `Criteria: ${JSON.stringify(criteria)}`,
          `State: ${JSON.stringify({ ...state, health: player.health, hunger: player.food, timeOfDay: player.timeOfDay, coaching })}`,
          'Reply with ONLY a JSON object: {"choice": "<one key from criteria>", "confidence": 0.0-1.0}.',
        ].join('\n');
        const child = execute(process.env.MUSHROOM_EXPEDITION_COACH_PYTHON ?? '/usr/bin/python3', [
          providerAdapter, 'campaign-vision', '--timeout', String(timeoutSeconds), '--json',
        ], {
          timeout: (timeoutSeconds + 15) * 1000, maxBuffer: 32_000, windowsHide: true,
          env: { ...process.env, MUSHROOM_INFERENCE_HARNESS: 'agy' },
        });
        child.child.stdin.on('error', () => {});
        child.child.stdin.end(prompt);
        const { stdout } = await child;
        const reply = JSON.parse(stdout);
        const cleaned = String(reply.answer ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
        const parsed = JSON.parse(cleaned);
        trace.model = reply.provider;
        trace.inputTokens = reply.usage?.input_tokens;
        trace.costUsd = 0;
        if (typeof parsed?.choice === 'string' && Object.hasOwn(criteria, parsed.choice)) {
          trace.chosen = parsed.choice;
          trace.confidence = parsed.confidence;
          return parsed.choice;
        }
        trace.fallback = 'unknown choice';
      } else {
        const response = await fetch('https://openrouter.ai/api/alpha/decisions', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(knobs.jevTimeoutMs),
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: knobs.jevModel,
            state: { ...state, health: player.health, hunger: player.food, timeOfDay: player.timeOfDay, coaching },
            questions: { next: { type: 'choice', instructions, criteria } },
          }),
        });
        if (!response.ok) {
          unavailable = [401, 402, 403, 404, 429].includes(response.status);
          throw new Error(`HTTP ${response.status}`);
        }
        const result = await response.json();
        const answer = result.answers?.next;
        trace.model = result.model;
        trace.inputTokens = result.usage?.input_tokens;
        trace.costUsd = result.usage?.cost;
        await recordJevSpend(trace.costUsd);
        if (answer?.type === 'choice' && Object.hasOwn(criteria, answer.choice)) {
          trace.chosen = answer.choice;
          trace.confidence = answer.confidence;
          return answer.choice;
        }
        trace.fallback = 'unknown choice';
      }
    } catch (error) {
      trace.fallback = /^HTTP \d{3}$/.test(error.message) ? error.message : 'request failed';
    } finally {
      trace.latencyMs = Math.round(performance.now() - start);
      console.log(JSON.stringify(trace));
      const description = stage === 'scout_for_timber'
        ? `Take route ${trace.chosen ?? fallback} while looking for timber.`
        : stage === 'scout_for_wool'
        ? `Take route ${trace.chosen ?? fallback} toward ${state.sheepOffset ? 'the visible sheep' : 'fresh terrain'}.`
        : stage === 'portal_scout'
        ? `Take route ${trace.chosen ?? fallback} while scouting dry ground for a Nether portal.`
        : criteria[trace.chosen ?? fallback];
      await narrate?.('Decision', trace.chosen ? `Jev selected the next action. ${description}`
        : `Using the local choice after ${trace.fallback}. ${description}`, 15_000);
    }
    return fallback;
  }

  async function chooseScoutingRoute(player, routes, sheep, forTimber) {
    if (routes.length < 2) return routes[0];
    const offset = ([x, y, z]) => [
      Number((x - player.position.x).toFixed(1)),
      Number((y - player.position.y).toFixed(1)),
      Number((z - player.position.z).toFixed(1)),
    ];
    const localRoutes = routes.map(({ pos: [x, y, z], revisits, surface }) => ({
      offset: offset([x + 0.5, y, z + 0.5]), revisits, surface,
    }));
    const labels = ['a', 'b', 'c'];
    const criteria = Object.fromEntries(localRoutes.map((route, index) =>
      [labels[index], `Take route ${labels[index]}: ${JSON.stringify(route)}`]));
    const objective = forTimber ? {
      stage: 'scout_for_timber',
      state: { goal: 'Find fresh wood for starter tools in Normal Survival. No reachable tree is visible.' },
      instructions: 'Choose a supported route into fresh terrain. On a bare high ridge, prefer lower ground if it is reachable. Avoid retracing paths. Use the coaching note when it helps.',
    } : {
      stage: 'scout_for_wool',
      state: { goal: 'Explore in Normal Survival and gather matching wool to make a bed and adopt Mushroom.',
        sheepOffset: sheep ? offset(sheep) : null },
      instructions: 'Choose the safest useful walking route toward sheep or fresh grass. Avoid revisiting terrain. Use the coaching note when it helps.',
    };
    const choice = await ask(player, objective.stage, { ...objective.state, routes: localRoutes },
      objective.instructions, criteria, labels[0]);
    return routes[labels.indexOf(choice)];
  }

  function chooseWork(player, progress, fallback) {
    const mineral = progress.material === 'iron' ? 'iron ore' : 'stone';
    const options = {
      scout: `Walk on dry ground and look for exposed ${mineral} at a different spot.`,
      quarry: 'Dig one supported staircase and keep a safe route back to camp.',
    };
    if (progress.beforeNight && player.timeOfDay >= 9700) {
      options.camp = 'Return to the bed and continue mining after sleeping.';
    }
    return ask(player, 'prepare_gear', {
      goal: `Find ${mineral} to make the Survival gear.`, elevation: Math.floor(player.position.y), ...progress,
    },
      'Choose a useful change of plan. Consider repeated misses, the daylight left, and the coaching note.', options, fallback);
  }

  function chooseEscape(player, progress, choices, fallback) {
    if (Object.keys(choices).length < 2) return fallback;
    return ask(player, 'leave_quarry', { goal: 'Get back up the quarry safely.', ...progress },
      'Choose a safe change based on the last movement failure and the ground ahead. Avoid repeating a failed approach. Use the coaching note when it helps.',
      choices, fallback);
  }

  async function chooseMiningTarget(player, targets) {
    if (targets.length < 2) return targets[0];
    const labels = ['a', 'b', 'c'];
    const criteria = Object.fromEntries(targets.slice(0, labels.length).map(({ pos, block, reach }, index) =>
      [labels[index], `Try ${block} at ${pos.join(', ')} first (${reach.toFixed(1)} blocks away).`]));
    const choice = await ask(player, 'mine_target', { goal: 'Gather the remaining materials for the current kit.' },
      'Choose which block to aim at first. Prefer iron for the kit when available, coal for missing fuel, and shorter reach when otherwise equal.',
      criteria, labels[0]);
    return targets[labels.indexOf(choice)];
  }

  function chooseCampSupplies(player, progress, fallback) {
    return ask(player, 'camp_supplies', { goal: 'Gather food and stone near the shelter before dark.', ...progress },
      'Choose which job to do first. Consider hunger, packed food, and the daylight remaining.',
      { forage: 'Forage beside the shelter before gathering stone.', mine: 'Gather stone for tools before foraging.' },
      fallback);
  }

  async function choosePortalScoutRoute(player, routes, destination) {
    if (routes.length < 2) return routes[0];
    const offset = ([x, y, z]) => [
      Number((x - player.position.x).toFixed(1)),
      Number((y - player.position.y).toFixed(1)),
      Number((z - player.position.z).toFixed(1)),
    ];
    const localRoutes = routes.map(({ pos: [x, y, z], revisits, surface }) => ({
      offset: offset([x + 0.5, y, z + 0.5]), revisits, surface,
    }));
    const labels = ['a', 'b', 'c'];
    const criteria = Object.fromEntries(localRoutes.map((route, index) =>
      [labels[index], `Take route ${labels[index]}: ${JSON.stringify(route)}`]));
    const choice = await ask(player, 'portal_scout', {
      goal: 'Scout dry inland ground with Mushroom to locate and stage a Nether portal.',
      elevation: Math.floor(player.position.y),
      ruinOffset: destination ? offset(destination) : null,
      routes: localRoutes,
    }, 'Choose a dry, inland route where Mushroom can follow without crossing water or descending onto a lake shore. Avoid revisiting failed ground. Use the coaching note when it helps.',
      criteria, labels[0]);
    return routes[labels.indexOf(choice)];
  }

  return {
    chooseRoute: (player, routes, sheep) => chooseScoutingRoute(player, routes, sheep, false),
    chooseTimberRoute: (player, routes) => chooseScoutingRoute(player, routes, undefined, true),
    choosePortalScoutRoute,
    chooseWork, chooseEscape, chooseMiningTarget, chooseCampSupplies,
  };
}
