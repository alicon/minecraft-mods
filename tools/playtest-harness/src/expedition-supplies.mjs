import { retryBreakUnderwater } from './expedition-water-dig.mjs';
import { recordBrainKnobs } from './brain-knobs.mjs';
import { runSkillTransferProbe } from './expedition-skill-transfer-probe.mjs';
import { bridgeRequestTimeout } from './bridge-request-deadline.mjs';
import { recordSurveys } from './expedition-survey-trace.mjs';
import { digOutIfBuried } from './expedition-dig-out.mjs';
import { duringWalkRecovery, walkHandoff } from './walk-progress.mjs';
import { companionPrerequisiteError } from './expedition-invariants.mjs';
import { monitorPlayerLoop, obstacleNoticer } from './expedition-player-monitor.mjs';
import { createIdleController, pauseBetweenObjectives, waitForIdleReply } from './expedition-idle-controller.mjs';
import { ObserverStop, observerStop } from './expedition-observer-stop.mjs';
import { letHeldUseFinish, shareBridge, watcherWheel, withControllerWheel } from './expedition-wheel.mjs';
import { openWorkbench, recoverBlockedCraft } from './expedition-crafting.mjs';
import { mobStep, queryMobPath, mobPathEnabled } from './mob-path.mjs';
import { useShelterDoor } from './expedition-shelter.mjs';
import assert from 'node:assert/strict';
import { baritoneClient, blockedWalkRecovery, followMovingEntity, ridgeWaypoint, ridgeRoute } from './baritone-walk.mjs';
import { expeditionHomeDesignRequests } from './expedition-home-design.mjs';
import { buildStarterHouse, starterHousePlanks } from './expedition-house.mjs';
import { enableRestoredReflexes } from './expedition-startup-reflexes.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  adoptAtNight, canContinueTimberScout, earnedClimbStep, earnedLedgeStep, canPauseForHealingMeal, finishTimberApproach, canShelterTimberScout, craftCampIronPickaxe, dogMealCount, eatExpeditionMeal, withRecentRangedFire, spareExpeditionMeal, earnIronKit, earnStoneKit, feedAdoptedDog, forageExpeditionMeal, prepareAdoptionCamp, MAX_IRON_QUARRY_STEPS,
  approachStarterTrunk, breakVisible, breakWithTemporaryTool, canReachStarterWood, chooseDistantStarterLog, keepPickedTimber, chopStarterTrunk, climbQuarry, climbWithEarth, collectLooseLogs, creeperInTheWay, cutDetachesPerch, cutDropsCompanion, cutScoutingFoothold, cutTimberStair, digDownPillar, daylightLoadoutIsVisible, descendQuarry, leaveQuarry, mineVisible,
  claimTrunkDescent, descendExpeditionCanopy, descendStarterTrunk, ensurePlanks, ensureCarriedWorkbench, escapePowderSnow, finishStarterCanopyDescent, harvestAimedStarterLog, harvestReachableLog, hold, ironOreAlreadyEarned, isBedtime, joinCompanionOnForagingFooting, leaveSearchedShore, lookAlongWalk,
  canStartSurveyedSwim, packCampChestMeals, packRecoveryMeal,
  placeBeside, placeCampWorkbench, provisionDroppedLoadout, prepareQuarryCareMeal, prepareQuarryCraftingAtCamp, prepareShelteredCamp,
  ARCHER, ARCHER_WARNING_DISTANCE, giveBearsSpace, NEUTRAL_ATTACKER, quarryMealNeedsCamp, quarryMealRetryAllowed, recoverDroppedLoadout,
  reachQuarryLanding, recoverNearbyQuarryFurnace, recoverUnderCover, regroupExpeditionCompanion, retreatFromCloseCreeper, retreatFromNearbyMob,
  scoutApproachStalled, settleOnDryStep, shelterUnderRangedFire, sightExposedIron, sleepNearby, sleepOnOverworldRoute, starterWoodCounter, stepOut, stockQuarryProvisions, swimToDryGround, timberScoutingRecovery, tryRainyCampBed, verifyAndStockCamp,
  canLightCoveredStep, lightCoveredStep, hasShelterLightingSupplies, stillUnlit, lightPassage, observeAfterLanding, safeToLightShelter, usableQuarryPickaxe, waitForDaylightRecovery, waitForForagingCompanion, withCompanionMealReserved, WOOD_LOGS,
} from './expedition-home.mjs';
import { configureExploration, createScoutingBearing, hasDrySupport, hasOpenTerrace, isFreshTimberBank, MAX_WALK_SEGMENT, timberSwimBackYaw } from './expedition-navigation.mjs';
import {
  CAMPAIGN_SAVE_PHASES, campaignMilestone, campaignSaveDue, END_SAVE_PHASES,
  ExpeditionLoadoutRecoveryBlocked, ExpeditionOwnerDeath, ExpeditionStall,
  isRewindableFailure, readExpeditionDeath, retoolOverworldCheckpoint,
} from './expedition-checkpoint.mjs';
import { packCampTableForForage, recoverOrReplaceWorkbench, recoverWorkbench, upgradeScoutingPickaxe } from './expedition-workbench.mjs';
import { createCompanionWorkCheck, defendCompanion } from './expedition-companion.mjs';
import { createCompanionTether } from './expedition-companion-tether.mjs';
import { createScentFollower, isFollowingScent, withScentTargets } from './expedition-scent-follow.mjs';
import { replaceFallenMushroom } from './expedition-companion-recovery.mjs';
import { shelterAtEndArrival } from './expedition-end-camp.mjs';
import { reachEndIslandSurface } from './expedition-end-route.mjs';
import { blazePowderCount, craftBlazePowder, earnBlazeRods, scoutNetherFortress } from './expedition-blaze-rods.mjs';
import { clearGeneratedCrystals, dragonBlocksRoutineMeal, readCrystalProgress, shootEndCrystal } from './expedition-end-crystals.mjs';
import { openSkillMailbox } from './expedition-skills.mjs';
import { runNativeReachProbe } from './expedition-target-reach-probe.mjs';
import { checkStepArrival, stepOffLip, bridgeActionObservation, finishPendingWalk, feltTarget, retryTargetedAction } from './expedition-target-reach.mjs';
import { fightEndDragon, recallAndExitEnd, recallEndCompanion } from './expedition-dragon-fight.mjs';
import { fillExpeditionBuckets, prepareEndCombatKit, prepareFortressCombatKit } from './expedition-end-kit.mjs';
import { craftEyes, crossEndPortal, descendToStronghold, enderEyeCount, findStrongholdPortalRoom, openEndPortal } from './expedition-end-entry.mjs';
import { earnEnderPearls, gatherWarpedForestPearls } from './expedition-pearls.mjs';
import {
  campOutboundTrail, companionRegroupTrail, groundedScoutingTrail, lastCompanionSighting,
  navigateToStronghold, observedTimberAnchor, restockQuarryWood,
  returnToCampWithCompanion, scoutByEye,
} from './expedition-eye-route.mjs';
import { COMPANION_WEARABLES, MAT, craftLootedIron, equipCarriedCompanionGear, markExpeditionCamp, packFieldBed, practiceCampRecall, practiceStayAndRecall,
  askCompanionToStay, prepareCompanionGear, prepareShelteredCampMat, recallNearbySeatedCompanion,
  useEmptyHandOnCompanion, wakeQuarryCompanion } from './expedition-gear.mjs';
import { playStyle } from './expedition-persona.mjs';
import { playLikeNoelle } from './expedition-noelle-play.mjs';
import { shelterExitBeside } from './expedition-shelter.mjs';
import { expeditionPolicy } from './expedition-policy.mjs';
import { createFleetCampaign } from './expedition-fleet-campaign.mjs';
import { createSurvivalSupervisor } from './expedition-supervisor-handoff.mjs';
import { assertFreshInventory, collectCreativeKit } from './expedition-creative-kit.mjs';
import { runDeepDive } from './expedition-deep-dive.mjs';
import { douseSelf, runForestFire } from './expedition-forest-fire.mjs';
import { runCaveExpedition } from './expedition-cave.mjs';
import { runStripMining } from './expedition-strip-mining.mjs';
import { smeltExpeditionIron } from './expedition-furnace.mjs';
import { SideQuestTiming } from './side-quest-timing.mjs';
import { withSmoothLook } from './smooth-look.mjs';
import { castFixturePortal, castPreparedBank, openCastPortalForm } from './expedition-portal-cast.mjs';
import { findPortalCastingSite, portalSiteBlock } from './expedition-portal-site.mjs';
import { NETHER, OVERWORLD, afterPortalCooldown, collectPortalLoot, findPortalFrame, lightNetherPortal, netherRoundTrip, prepareNetherPortal, stageNetherPortal, withCompanion } from './expedition-nether.mjs';

const configFile = new URL(
  '../../../mods/mushroom-the-yorkie/build/run/clientGameTest/config/mcagent.json',
  import.meta.url,
);
const config = JSON.parse(await readFile(configFile, 'utf8'));
assert.equal(config.bindAddress, '127.0.0.1');
assert.equal(config.allowCommands, false);
assert.ok(config.authToken);
const bridgeFingerprint = createHash('sha256').update(config.authToken).digest('hex');
const statusFile = process.env.MUSHROOM_EXPEDITION_STATUS;
assert.ok(statusFile && isAbsolute(statusFile), 'Set MUSHROOM_EXPEDITION_STATUS to the absolute run status path');
const resume = process.env.MUSHROOM_EXPEDITION_RESUME === '1';
const defenseCreeperEvade = process.env.MUSHROOM_EXPEDITION_STAGE === 'defense'
  && process.env.MUSHROOM_EXPEDITION_DEFENSE_CREEPER_EVADE === '1';
const defenseRanged = process.env.MUSHROOM_EXPEDITION_STAGE === 'defense'
  && process.env.MUSHROOM_EXPEDITION_DEFENSE_RANGED === '1';
const defenseVisibility = process.env.MUSHROOM_EXPEDITION_STAGE === 'defense'
  && process.env.MUSHROOM_EXPEDITION_DEFENSE_VISIBILITY === '1';
const blockedStrike = !defenseCreeperEvade && !defenseRanged && !defenseVisibility && process.env.MUSHROOM_EXPEDITION_STAGE === 'defense'
  && process.env.MUSHROOM_EXPEDITION_DEFENSE_BLOCKER === '1';
const startingStatus = blockedStrike ? 'defense-config' : 'ready';
let nativeStatus = await readFile(statusFile, 'utf8');
assert.equal(nativeStatus, resume ? 'held' : startingStatus, 'The disposable expedition is not in the expected state');
const ownerFile = join(dirname(statusFile), 'controller-owner');
const launchOwner = process.env.MUSHROOM_EXPEDITION_CONTROLLER_OWNER;
if (launchOwner) {
  assert.equal(await readFile(ownerFile, 'utf8'), launchOwner, 'The launcher no longer owns this expedition');
} else {
  const pendingOwner = `${ownerFile}-${process.pid}`;
  await writeFile(pendingOwner, `controller-${process.pid}-${Date.now()}`);
  await rename(pendingOwner, ownerFile);
}
const checkObserverStop = await observerStop(dirname(statusFile), process.env.MUSHROOM_EXPEDITION_OBSERVER_HANDOFF === '1');
const coachingFile = join(dirname(statusFile), 'coach.txt');
const checkpointFile = join(dirname(statusFile), 'controller-checkpoint.json');
const deathFile = join(dirname(statusFile), 'last-owner-death');
const playtestLog = join(dirname(statusFile), 'playtest.log');
const recordSurvey = recordSurveys(dirname(statusFile));
const noticeObstacle = obstacleNoticer();
const playerLoop = monitorPlayerLoop(dirname(statusFile));
const idleHands = createIdleController(action, { report: dirname(statusFile) });
const sideTrip = process.env.MUSHROOM_EXPEDITION_SIDE_TRIP === '1';
const timingEnabled = process.env.MUSHROOM_EXPEDITION_TIMING === '1';
const timingFile = join(dirname(statusFile), 'side-quest-timing.json');
const previousTiming = timingEnabled && sideTrip && resume ? JSON.parse(await readFile(timingFile, 'utf8')) : undefined;
const sideQuestTiming = timingEnabled ? new SideQuestTiming(previousTiming) : null;
let nextTimingReport = 0;

async function publishQuestTiming(now, force = false) {
  if (!sideQuestTiming || (!force && now < nextTimingReport)) return;
  const sample = sideQuestTiming.snapshot(now);
  if (!sample) return;
  await replaceFile(timingFile, JSON.stringify({ ...sample, recorded_at_millis: Date.now() }));
  nextTimingReport = now + 20_000;
}
const live = process.env.MUSHROOM_EXPEDITION_LIVE === '1';
const recoverOwner = live || process.env.MUSHROOM_EXPEDITION_RECOVER_OWNER === '1';
const campaignSaves = process.env.MUSHROOM_EXPEDITION_CHECKPOINTS === '1';
const saveProgress = live || campaignSaves || (sideTrip && recoverOwner);
const deathAtStart = recoverOwner ? await readFile(deathFile, 'utf8').catch(() => '') : '';
const blockPosition = pos => Array.isArray(pos) && pos.length === 3 && pos.every(Number.isInteger);
const campTrail = trail => Array.isArray(trail) && trail.length <= 256 && trail.every(blockPosition);
const DOG_MEAL_INTERVAL = 4_000;
const PORTAL_POWDER = 12;
// Leave enough for the twelve sockets after up to eight scouting throws.
const STRONGHOLD_EYES = 20;
const END = 'minecraft:the_end';
const STRONGHOLD_PHASES = ['gather-eyes', 'arm-for-end', 'follow-eyes', 'descend-stronghold'];
const END_PHASES = ['cross-end', 'end-camp', 'end-surface', 'end-crystals', 'end-dragon', 'end-return', 'home'];
const CAMPAIGN_SAVE_INTERVAL = process.env.MUSHROOM_EXPEDITION_CHECKPOINT_DRILL === '1' ? 3_000 : 15 * 60_000;
const campaignSaveRequest = join(dirname(statusFile), 'campaign-save-request.json');
const CAMPAIGN_VIEWS = {
  provision: '00-starter-tools', adoption: '01-bed-and-workbench', stone: '02-first-morning-with-mushroom',
  iron: '03-ready-for-iron', 'portal-site': '04-verified-portal-site', nether: '05-expedition-gear',
  'nether-returned': '06-return-from-the-nether', 'gather-eyes': '06-blaze-powder-ready',
  'arm-for-end': '06-eyes-of-ender-crafted', 'follow-eyes': '06-end-combat-kit-packed',
  'descend-stronghold': '06-stronghold-surface-fix', 'cross-end': '07-stronghold-portal',
  'end-surface': '08-mushroom-at-the-end-camp', 'end-crystals': '09-end-surface-ready',
};

const rewindAttempt = Math.max(0, Number(process.env.MUSHROOM_EXPEDITION_REWIND_ATTEMPT || 0));
const rewindMemoryFile = process.env.MUSHROOM_EXPEDITION_REWIND_MEMORY;
const persistedFailedZones = rewindMemoryFile ? await readFile(rewindMemoryFile, 'utf8')
  .then(raw => JSON.parse(raw).failedZones ?? [])
  .catch(() => []) : [];
if ((process.env.MUSHROOM_EXPEDITION_STAGE ?? 'adoption') === 'expedition' || sideTrip || rewindAttempt > 0 || persistedFailedZones.length > 0) {
  configureExploration({
    seed: process.env.MUSHROOM_EXPEDITION_SEED ?? '1',
    attempt: rewindAttempt,
    failedZones: persistedFailedZones,
  });
}

const url = `http://127.0.0.1:${config.port}/mcp`;
let session;
// Scored comparisons use the same controller without watcher intervention in either arm.
const watchRun = process.env.MUSHROOM_EXPEDITION_WATCHER !== '0'
  && process.env.MUSHROOM_EXPEDITION_PRIVATE_RUN !== '1';
const trialBrainKnobs = await recordBrainKnobs(dirname(statusFile));
if (watchRun) await shareBridge(dirname(statusFile), config.port, config.authToken);
else await writeFile(join(dirname(statusFile), 'watcher-disabled'), '1');
const yieldToWatcher = watchRun ? watcherWheel(dirname(statusFile)) : async () => false;
let id = 0;
let lastPlayer;
let companion;
const recordPath = (action, evidence) => console.log(JSON.stringify({ at: new Date().toISOString(), action, ...evidence }));
const runAvatarSkill = watchRun ? await openSkillMailbox(dirname(statusFile), recordPath) : null;
const avatarSkillContext = new AsyncLocalStorage();
let actionCalls = 0;
let avatarSkillBoundary;
let lastRulesArrival = 0;
const walkBridge = process.env.MUSHROOM_EXPEDITION_WALK_DRIVER === 'baritone'
  ? baritoneClient('Codex Expedition Survival', undefined, recordPath) : null;
const ridgeFixture = ['ridge-tunnel', 'ridge-detour'].includes(process.env.MUSHROOM_EXPEDITION_STAGE);
const recoverBlockedWalk = walkBridge
  ? blockedWalkRecovery((name, args) => playerAction(name, args), walkBridge, recordPath, {
    pause: player => companion && !practicingCampRecall && !avatarSkillContext.getStore()
      && companionTether.pausePath(player, companion),
    afterPause: player => companionTether.beforeTravel(player, companion),
    preparedRidge: ridgeFixture,
    together: ridgeTogether,
    needsLight: needsRidgeLight,
    lightAndCheck: lightAndCheckRidge,
    dig: pos => breakVisible((name, args) => playerAction(name, args), pos).catch(() => null),
  })
  : null;
const followMoving = walkBridge ? async (uuid, player, sampleTarget, options) => {
  const wasRecovering = recoveringWalk;
  recoveringWalk = true;
  try {
    return await followMovingEntity(playerAction, walkBridge, recordPath, uuid, player, sampleTarget, options);
  } finally {
    recoveringWalk = wasRecovering;
  }
} : null;
recordPath('path-profile', { walkDriver: recoverBlockedWalk ? 'baritone-on-blockage' : 'rules' });
let recoveringWalk = false;
let lastScentSample = -Infinity;
let checkedCompanionAt = -Infinity;
let companionEmergency = false;
let campaignCheckpoint;
let expeditionCheckpoint;
let lastCampaignPhase;
let practicingCampRecall = false;
let savedCampaignMilestone;
let campaignSavedAt = 0;
let attemptedCampaignMilestone;
let retryCampaignSaveAt = 0;
const beforeCompanionWork = createCompanionWorkCheck(() => playerAction('observe'), checkCompanion);
const companionTether = createCompanionTether(
  (name, args) => playerAction(name, args),
  (uuid, position, trail) => regroupExpeditionCompanion(action, uuid, position, trail, { confirmWalkable: true }),
  recordPath,
  { movingFollow: Boolean(followMoving) },
);
let scentTravelMs = 0;
let scentProgress = 0;
const followScent = createScentFollower({
  followMoving,
  action: (name, args) => playerAction(name, args),
  advance: (player, toward, visited, rejected, stayNear, target) => stepOut(playerAction, player, visited, toward,
    target === 'structure.mushroom_yorkie.stronghold_portal_room' ? 'stronghold'
      : player.dimension === 'minecraft:overworld' ? 'surface' : undefined,
    rejected, undefined, undefined, 28, { stayNear }),
  readNotice: async () => {
    const [follow, wall] = await Promise.all([readNotice('scent-follow-notice'), readNotice('scent-dig-wall-notice')]);
    const [at, target] = follow.split('\n');
    const [wallAt, wallTarget, dog, coordinates] = wall.split('\n');
    if (Number(wallAt) >= Number(at) && Number(wallAt) > 0) {
      const digSpot = /^-?\d+,-?\d+,-?\d+$/.test(coordinates) ? coordinates.split(',').map(Number) : undefined;
      return { at: Number(wallAt), target: wallTarget || undefined, digWall: true, dog, digSpot };
    }
    return { at: Number(at), target: target || undefined };
  },
  report: (name, evidence) => {
    if (evidence.state === 'finished') {
      scentTravelMs += evidence.elapsedMs;
      scentProgress += evidence.progressBlocks;
    }
    recordPath(name, evidence);
  },
});
action.scentTravelMs = () => scentTravelMs;
action.scentProgress = () => scentProgress;
const lastReport = new Map();

class ExpeditionCompanionDeath extends Error {}

async function narrate(kind, message, interval = 0) {
  const now = performance.now();
  if (now - (lastReport.get(kind) ?? -Infinity) < interval) return;
  lastReport.set(kind, now);
  await appendFile(playtestLog, `[${new Date().toISOString()}] ${kind} | ${message.replace(/\s+/g, ' ')}\n`);
  await playerLoop.narrate(kind, message);
}

const milestoneObjectives = {
  defense: 'Protect Mushroom before continuing the errand.',
  feeding: 'Call Mushroom back from the sheep and give him a meal at camp.',
  'noelle-play': 'Play with Mushroom the way Noelle does, then run off to the next thing together.',
  reunion: 'Get through the night, earn a meal, and find the original injured Mushroom.',
  portal: 'Find supplies, repair the Nether portal, and come home with Mushroom.',
  'portal-cast': 'Cast and light a Nether portal with one bucket, then cross with Mushroom.',
  'nether-supplies': 'Shelter Mushroom in the Nether, earn a blaze rod, and return together.',
  'nether-distant-supplies': 'Scout for a distant Nether fortress with Mushroom and bring home a blaze rod.',
  'ender-supplies': 'Shelter Mushroom, earn an Ender pearl, and craft an Eye of Ender.',
  shelter: 'Enter the furnished house and sleep with the door closed.',
  'field-sleep': 'Craft and pack a spare bed, then use it to sleep beside Mushroom.',
  'scouted-trail': 'Care for Mushroom, then scout an unfamiliar trail together.',
  'camp-return': 'Bring the original Mushroom all the way back to the camp bed.',
  equipment: 'Craft the harness, padded vest, and mat. Fit Mushroom’s gear and mark camp.',
  'end-entry': 'Craft Eyes of Ender and bring Mushroom through the active portal.',
  'generated-end-entry': 'Find the generated portal room, open its portal, and bring Mushroom through.',
  'end-camp': 'Cross the generated portal with Mushroom and build his shelter on safe footing.',
  'end-camp-route': 'Dig a reversible staircase, return to Mushroom’s camp, then recall him and climb out together.',
  'end-crystal': 'Mark Mushroom’s shelter and break an End crystal from a safe bow position.',
  'generated-end-crystals': 'Shelter Mushroom and clear the generated End crystals using the bow and safe approaches.',
  'eye-route': 'Throw an Eye of Ender and follow its visible flight with Mushroom.',
  'stronghold-approach': 'Measure two Eye of Ender bearings and reach the stronghold area with Mushroom.',
  'quarry-tools': 'Craft the starter kit, shovel soil, and switch to a pickaxe for stone.',
  'quarry-iron': 'Mine the iron below camp, return up the stairs, and make the expedition kit.',
  'quarry-wake': 'Wake the original Mushroom on a safe quarry landing and climb out together.',
  'quarry-care': 'Feed the original Mushroom below the quarry entrance and bring him back to camp.',
};

async function rpc(method, params, timeout = bridgeRequestTimeout(method, params)) {
  const headers = {
    Authorization: `Bearer ${config.authToken}`,
    'Content-Type': 'application/json',
  };
  if (session) headers['Mcp-Session-Id'] = session;
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
  assert.ok(response.ok, `Local controller returned HTTP ${response.status}`);
  session = response.headers.get('Mcp-Session-Id') ?? session;
  const data = await response.json();
  assert.ok(!data.error, data.error?.message);
  return data.result;
}

function confirmedCompanionDeath(uuid) {
  return readFile(join(dirname(statusFile), `companion-death-${uuid}`), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
}

function confirmReplacement(uuid) {
  return readFile(join(dirname(statusFile), `companion-replacement-${uuid}`), 'utf8')
    .then(value => value.trim()).catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
}

const passageLighting = process.env.MUSHROOM_EXPEDITION_PASSAGE_LIGHTING !== '0';
let nextLightingCheck = 0;
let lastPassageTorch;

const ridgeLighting = ridgeFixture || (['stone', 'iron', 'expedition'].includes(process.env.MUSHROOM_EXPEDITION_STAGE)
  && process.env.MUSHROOM_EXPEDITION_RIDGE_LIGHTING !== '0');

function ridgeStock(stock) {
  return Object.fromEntries(['cobblestone', 'coal', 'raw_iron', 'torch'].map(item => [item,
    stock.slots.reduce((total, slot) => total + (slot.id === 'minecraft:' + item ? slot.count : 0), 0)]));
}

async function ridgeTogether() {
  const dogs = await playerAction('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 8 });
  return dogs?.entities?.some(dog => dog.uuid === companion && dog.health > 0 && dog.distance <= 8);
}

function walkRidge(start, args, blocked) {
  return ridgeRoute(start, args, (player, goal) => surveyRidge(player, goal, blocked, start.position),
    () => playerAction('observe'), ridgeTogether);
}

async function surveyRidge(start, args, blocked, blockedAt) {
  const goal = args.pos.map(Math.floor);
  if (!start?.position || !start.onGround || start.dimension !== OVERWORLD || !goal.every(Number.isFinite)) return blocked;
  const from = ['x', 'y', 'z'].map(axis => Math.floor(start.position[axis]));
  const length = Math.hypot(goal[0] - from[0], goal[2] - from[2]);
  if (goal[1] !== from[1] || length < 8 || length > 30 || (goal[0] !== from[0] && goal[2] !== from[2])) {
    return recoverBlockedWalk(args, blocked, blockedAt);
  }
  const stock = await playerAction('get_inventory');
  if (!stock.slots.some(slot => /^minecraft:(iron|diamond|netherite)_pickaxe$/.test(slot.id))) {
    return recoverBlockedWalk(args, blocked, blockedAt);
  }
  const center = from.map((v, i) => Math.floor((v + goal[i]) / 2));
  center[1]++;
  const area = await playerAction('get_blocks', { center, size: [33, 7, 33], format: 'json' });
  const waypoint = ridgeWaypoint(from, goal, area);
  recordPath('ridge-choice', { from, waypoint, goal, loaded: area?.stats });
  if (!waypoint) return recoverBlockedWalk(args, blocked, blockedAt);
  const started = performance.now();
  const cut = await recoverBlockedWalk({ pos: waypoint, stopDistance: 0.35, maxTicks: Math.floor(args.maxTicks / 2) },
    blocked, blockedAt);
  if (!cut?.arrived) return cut;
  await withCompanion(playerAction, OVERWORLD, companion, { maxDistance: 8 });
  const maxTicks = args.maxTicks - Math.ceil((performance.now() - started) / 50);
  if (maxTicks < 1) return { arrived: false, reason: 'ridge time limit' };
  return recoverBlockedWalk({ ...args, maxTicks }, blocked, blockedAt);
}

async function needsRidgeLight(player) {
  if (!ridgeLighting || !passageLighting || !companion || companionEmergency || player.screen
      || !player.position || !safeToLightShelter(player, true, { inPlace: true })) return false;
  const sample = await readFile(join(dirname(statusFile), 'passage-light.json'), 'utf8')
    .then(JSON.parse).catch(() => null);
  const dark = sample?.under_cover && sample.dimension === player.dimension
    && Math.max(sample.block_light, sample.sky_light) <= 7
    && ['x', 'y', 'z'].every(axis => Math.abs(Math.floor(player.position[axis]) - sample[axis]) <= 1);
  if (!dark) return false;
  const stock = await playerAction('get_inventory');
  return hasShelterLightingSupplies(stock) && stock.slots.some(slot =>
    ['minecraft:torch', 'minecraft:coal', 'minecraft:charcoal'].includes(slot.id) && slot.count > 0);
}

async function lightAndCheckRidge(player) {
  const before = ridgeStock(await playerAction('get_inventory'));
  recordPath('ridge-stock', { before, position: player.position });
  nextLightingCheck = 0;
  await lightAtWaypoint();
  const dogs = await playerAction('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 24 });
  const dog = dogs?.entities?.find(entity => entity.uuid === companion && entity.health > 0);
  recordPath('ridge-check', { dog: dog?.uuid, distance: dog?.distance,
    after: ridgeStock(await playerAction('get_inventory')) });
  return Boolean(dog && dog.distance <= 12 && !await checkCompanion(await playerAction('observe')));
}

async function lightAtWaypoint() {
  if (companionEmergency || !passageLighting || performance.now() < nextLightingCheck) return;
  nextLightingCheck = performance.now() + 1500;
  const sampleFile = join(dirname(statusFile), 'passage-light.json');
  const raw = await readFile(sampleFile, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!raw) return;
  const sample = JSON.parse(raw);
  if (!sample.under_cover) return;
  const spaced = lastPassageTorch?.dimension === sample.dimension
    && Math.hypot(sample.x - lastPassageTorch.x, sample.y - lastPassageTorch.y, sample.z - lastPassageTorch.z) >= 9;
  if (Math.max(sample.block_light, sample.sky_light) > 7 && (!spaced || sample.sky_light > 7)) return;

  // KWYPwW: walking can report arrival before the player lands on the next step.
  const player = await observeAfterLanding(playerAction);
  if (!player?.position) return;
  const nearSample = ['x', 'y', 'z'].every(axis => Math.abs(Math.floor(player.position[axis]) - sample[axis]) <= 2);
  const quick = !safeToLightShelter(player, true, { inPlace: true });
  if (player.dimension !== sample.dimension || !nearSample
      || (quick && (!canLightCoveredStep(player) || Math.max(sample.block_light, sample.sky_light) > 7))) return;
  const stock = await playerAction('get_inventory');
  if (Array.isArray(stock?.slots) && stock.slots.every(item => typeof item?.id === 'string' && item.id)) {
    const lights = stock.slots.filter(item => /(?:torch|lantern|glowstone|shroomlight|froglight|campfire|jack_o_lantern|light_block)$/.test(item.id));
    recordPath('passage_light', { block_light: sample.block_light, sky_light: sample.sky_light,
      light_items: lights.length, position: player.position });
  }
  if (!hasShelterLightingSupplies(stock)) return stillUnlit(sample, stock);
  let spot;
  try {
    spot = quick ? await lightCoveredStep(playerAction, player, stock)
      : await lightPassage(playerAction, { anyDimension: true, reserve: 16, smelt: false });
    if (spot) {
      const [x, y, z] = spot;
      lastPassageTorch = { dimension: sample.dimension, x, y, z };
      await narrate('Action', `Placed a torch at Y=${y} to light the route.`);
    }
  } catch (error) {
    // A torch is a nicety: a fumbled placement must never end the run, whatever went wrong
    // (dgApyn: hand not updated yet; lVnTR8: observe came back null in the first seconds).
    await narrate('Action', `Skipped a route torch: ${error?.message ?? error}`).catch(() => undefined);
  } finally {
    if (Number.isInteger(player.selectedSlot)) {
      const held = await playerAction('select_slot', { slot: player.selectedSlot });
      if (stock.mainHand?.id && held?.mainHand?.id !== stock.mainHand.id) {
        await hold(playerAction, stock.mainHand.id, { allowConsumed: true });
      }
    }
    if (Number.isFinite(player.yaw) && Number.isFinite(player.pitch)) {
      await playerAction('look', { yaw: player.yaw, pitch: player.pitch });
    }
  }
  if (!spot) return stillUnlit(sample, await playerAction('get_inventory'));
}

async function action(name, args = {}, { deferAvatarSkill = false, nativeWalkOnly = false, allowPillar,
  retryOutOfRange = true, stayPut = false } = {}) {
  const options = { nativeWalkOnly, allowPillar, retryOutOfRange, stayPut };
  if (avatarSkillContext.getStore()) return runAction(name, args, options);
  if (avatarSkillBoundary) await avatarSkillBoundary;
  if (!deferAvatarSkill && runAvatarSkill && name === 'observe' && actionCalls === 0 && lastPlayer?.inWorld
      && !lastPlayer.dead && !lastPlayer.screen) {
    avatarSkillBoundary = avatarSkillContext.run(true, () => runAvatarSkill(action, lastRulesArrival, () => ({
      rung: process.env.MUSHROOM_EXPEDITION_STAGE,
      danger: companionEmergency || lastPlayer?.onFire || lastPlayer?.dead || lastPlayer?.air < 80
        || lastPlayer?.threats?.some(t => t.distance <= 3 || (lastPlayer.health <= 10 && t.distance <= 8)),
      urgent: lastPlayer?.threats?.some(t => t.distance <= 8),
    })));
    try {
      await avatarSkillBoundary;
    } finally {
      avatarSkillBoundary = undefined;
    }
  }
  actionCalls++;
  try {
    return await runAction(name, args, options);
  } finally {
    actionCalls--;
  }
}


let waterDigging = false;
let gasping = false;
let dousing = false;
let lastDouse = -Infinity;
let eating = false;
const avoidedInfested = new Set();
let lastHealingMeal = -Infinity;

async function runAction(name, args = {}, { nativeWalkOnly = false, allowPillar, retryOutOfRange = true,
  stayPut = false } = {}) {
  if (name === 'mob_path') {
    if (!mobPathEnabled()) return null;
    const result = await queryMobPath(dirname(statusFile), args);
    recordPath('mob_path', { ...args, ...result });
    return result;
  }
  const rulesTravel = companion && !practicingCampRecall && !avatarSkillContext.getStore()
    && (name === 'go_to' || name === 'move');
  if (companion && await beforeCompanionWork(name, lastPlayer)) return null;
  if (rulesTravel) {
    const interrupted = await companionTether.beforeTravel(lastPlayer, companion, name === 'go_to' ? args.pos : undefined);
    if (interrupted) return interrupted;
  }
  // Stronghold bricks can hide silverfish (E6wFZh: a mined infested brick let out a swarm that killed Mushroom).
  // A player who can tell tries another way first, but when the route comes back to the same block it is the way
  // through: mine it and deal with the silverfish (riI298 and 38H1bw each stood minutes in front of one infested
  // brick, every cut refused, until the watcher took over).
  let probed;
  if (name === 'break_block' && Array.isArray(args.pos)) {
    const [x, y, z] = args.pos;
    const around = await playerAction('get_blocks', { center: args.pos, size: [3, 3, 3], format: 'json' });
    probed = around?.cells?.find(cell => cell.x === x && cell.y === y && cell.z === z)?.b;
    // A block that is already gone is broken; swinging at air only burns the tool budget (fyzixe and BRVwem each sent
    // ~180 breaks at empty cells, and fyzixe hit the rate limit). The probe reads the server, so a ghost block the
    // client still draws as air shows up here as the real block and is handled below.
    // A torch is walked through, not mined: hU841c lit its tunnel and then broke 16 of its own torches clearing it.
    if (around?.cells && !around.stats?.unloadedChunks
        && (!probed || /(?:^|:)(?:(?:cave_|void_)?air|(?:wall_)?torch)$/.test(probed))) {
      return { broken: true, block: 'minecraft:air', already: true };
    }
    if (await cutDetachesPerch(playerAction, lastPlayer, args.pos, probed)) {
      return { broken: false, error: 'This cut would leave no safe footing' };
    }
    if (companion && await cutDropsCompanion(playerAction, args.pos)) {
      return { broken: false, error: 'This cut would drop Mushroom down a hole' };
    }
    if (/infested/.test(probed ?? '') && !avoidedInfested.has(String(args.pos))) {
      avoidedInfested.add(String(args.pos));
      return { broken: false, error: `refused to break ${probed}: it hides silverfish` };
    }
    // A player never opens a block that has lava right behind it (nnd4yT: the route cut through the stronghold wall
    // beside the portal room's lava pool, the lava poured in, and the run ended "unsafe" at 12.8 HP). Lava runs into
    // the gap from above or from the side, so those five neighbours are checked.
    if (probed && !/air$/.test(probed)) {
      const pours = cell => cell.x === x && cell.z === z ? cell.y === y + 1
        : cell.y === y && Math.abs(cell.x - x) + Math.abs(cell.z - z) === 1;
      if (around?.cells?.some(cell => pours(cell) && /lava/.test(cell.b ?? ''))) {
        return { broken: false, error: `refused to break ${probed}: lava is right behind it; go around` };
      }
    }
  }
  let result = await breakWithTemporaryTool(playerAction, probed, () => playerAction(name, args));
  if (name === 'break_block' && !gasping && !waterDigging) {
    waterDigging = true;
    try {
      result = await retryBreakUnderwater(playerAction, args, result);
    } finally {
      waterDigging = false;
    }
  }
  // A ghost block (SjIoqT: the server still had a smooth stone slab overhead while the client saw air, so ~280
  // breaks failed with "there is no block"): a player right-clicks it so the server re-sends it, then mines it.
  if (name === 'break_block' && /there is no block/.test(result?.error ?? '') && probed
      && !/air$|door|chest|barrel|gate|button|lever|bed|shulker/.test(probed)) {
    await playerAction('interact_block', { pos: args.pos }).catch(() => null);
    result = await playerAction(name, args);
  }
  // Any wait loop that keeps observing must not watch the player drown (1PYcpF): out of air, a player
  // breaks what is overhead and kicks up, whatever else they were waiting for.
  if (name === 'observe' && result?.inWater && Number.isFinite(result.air) && result.air < 90 && !gasping) {
    gasping = true;
    try {
      const [x, y, z] = ['x', 'y', 'z'].map(axis => Math.floor(result.position[axis]));
      // The client's own swim-up reflex cancels every break as it starts (71pQ03: drowned in a water pocket under a
      // dirt ceiling, 60 breaks of the block overhead all "interrupted: swimming up for air"). A player stops kicking
      // long enough to dig through, then kicks up.
      const restoreSwim = (await playerAction('set_reflexes', {}).catch(() => null))?.escapeFluids;
      if (restoreSwim) await playerAction('set_reflexes', { escapeFluids: false }).catch(() => null);
      try {
        for (const lift of [2, 1]) await playerAction('break_block', { pos: [x, y + lift, z], maxTicks: 40 }).catch(() => null);
      } finally {
        if (restoreSwim) await playerAction('set_reflexes', { escapeFluids: true }).catch(() => null);
      }
      await playerAction('move', { jump: true, forward: true, ticks: 20 }).catch(() => null);
      result = await playerAction('observe');
    } finally {
      gasping = false;
    }
  }
  // gxc5AO: any lane that looks at a burning player puts them out before carrying on.
  if (name === 'observe' && result?.onFire && !dousing && !gasping && !(result.gameTime < lastDouse + 100)) {
    dousing = true;
    try {
      lastDouse = result.gameTime;
      if (await douseSelf(playerAction, result)) {
        await narrate('Decision', 'On fire. Pour the water bucket at your feet.');
        result = await playerAction('observe');
      }
    } catch (error) {
      // A fumbled bucket must never end the run.
      await narrate('Action', `Could not put out the fire: ${error?.message ?? error}`).catch(() => undefined);
    } finally {
      dousing = false;
    }
  }
  // Hurt and peckish: health only comes back on a full-ish stomach, so a player eats (Vx6p8P sat at 10.5 HP
  // and 15 food for 12 minutes waiting for daylight). Calm moments only, at most every 20 s of game time.
  if (name === 'observe' && !gasping && !eating && canPauseForHealingMeal(result)
      && !(result.gameTime < lastHealingMeal + 400) && !await dragonBlocksRoutineMeal(playerAction, result)) {
    eating = true;
    try {
      lastHealingMeal = result.gameTime;
      const meal = spareExpeditionMeal(await playerAction('get_inventory'));
      if (meal) {
        await eatExpeditionMeal(playerAction, result, meal).catch(() => false);
        result = await playerAction('observe');
      }
    } finally {
      eating = false;
    }
  }
  // stayPut: the caller's stance is the point of the action, so never step or pillar to make it land.
  if (!stayPut && (retryOutOfRange || result?.status !== 'out_of_range')) {
    result = await retryTargetedAction(playerAction, name, args, result, { allowPillar });
  }
  if (name === 'go_to' && !nativeWalkOnly && recoverBlockedWalk && !result?.arrived) {
    recoveringWalk = true;
    try {
      if (ridgeLighting && companion && !ridgeFixture && args.maxTicks >= 180 && result && !result.arrived
          && /^blocked by minecraft:stone at /.test(result.reason) && Array.isArray(args.pos)) {
        result = await walkRidge(await playerAction('observe'), args, result);
      } else {
        result = await recoverBlockedWalk(args, result);
      }
    } finally {
      recoveringWalk = false;
    }
  }
  if (name === 'get_entities' && result?.entities) await rememberSurfaceScent(result.entities);
  if (name === 'observe' && result?.dimension === OVERWORLD && companion
      && ['stone', 'iron'].includes(expeditionCheckpoint?.phase)) {
    const death = await confirmedCompanionDeath(companion);
    if (death) throw new ExpeditionCompanionDeath(death);
  }
  if (name === 'observe' && companion && await checkCompanion(result)) return playerAction('observe');
  // A surveyed recovery step has to finish from the stance it was planned from.
  if (name === 'observe' && actionCalls === 1 && !avatarSkillContext.getStore()
      && !practicingCampRecall && !duringWalkRecovery()) {
    result = await followScent(result, companion);
  }
  if (name === 'observe' && campaignSaves) await maybeSaveCampaign(result);
  if (name === 'go_to' && result?.arrived) {
    if (!avatarSkillContext.getStore()) lastRulesArrival = Date.now();
    await lightAtWaypoint();
  }
  return result;
}

async function rememberSurfaceScent(entities) {
  if (!expeditionCheckpoint || !companion || lastPlayer?.dimension !== OVERWORLD
      || lastPlayer.gameTime - lastScentSample < 80
      || !['adoption', 'stone', 'iron'].includes(expeditionCheckpoint.phase)) return;
  const dog = entities.find(entity => entity.uuid === companion && entity.health > 8
    && entity.distance >= 4 && entity.distance <= 14 && !entity.sitting && !entity.sleeping);
  if (!dog) return;
  lastScentSample = lastPlayer.gameTime;
  const active = await Promise.all(['portal', 'village'].map(readScentNotice));
  const kind = active[0] ? 'portal' : active[1] ? 'village' : undefined;
  const { x, y, z } = lastPlayer.position;
  if (!kind || Math.abs(dog.pos[1] - y) > 3) return;
  const dx = dog.pos[0] - x;
  const dz = dog.pos[2] - z;
  const length = Math.hypot(dx, dz);
  if (length < 4) return;
  const toward = [x + dx * 52 / length, y, z + dz * 52 / length].map(Math.floor);
  expeditionCheckpoint.scentBearings ??= {};
  const previous = expeditionCheckpoint.scentBearings[kind];
  if (previous && Math.hypot(previous[0] - toward[0], previous[2] - toward[2]) < 12) return;
  expeditionCheckpoint.scentBearings[kind] = toward;
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'remembered_structure_scent',
    kind, dog: companion, from: [x, y, z].map(Math.floor), toward }));
}

action.lightAtWaypoint = lightAtWaypoint;
action.followMovingCompanion = followMoving;
action.evade = emergencyPlayerAction;
action.defendingCompanion = () => companionEmergency;
action.idleCompanion = () => companion;
action.idleObserve = idleHands.observe;
action.idleRestart = idleHands.restart;
action.idlePulse = idleHands.pulse;
action.withIdleRead = (activity, operation, start) => waitForIdleReply(action, operation, {
  activity, start, stop: playerAction,
});
action.reportIdleWork = async (activity, work, gameTime) => {
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'idle_work', activity, ...work, gameTime }));
  const line = work.job === 'gather-wood' && work.broken ? 'Used the wait to cut some nearby wood.'
    : work.job === 'quarry-kit' ? 'Made quarry supplies while dinner cooked.'
    : work.job === 'camp-fuel' ? 'Made planks for the next batch of food.'
    : work.planted ? 'Planted a sapling near camp for wood next time.'
    : work.gathered > 0 ? 'Picked up some useful supplies while waiting.' : null;
  if (line) await narrate('Decision', line, 15_000);
};
action.reportStationary = (activity, gameTime) => {
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'stationary_activity',
    activity, gameTime, ok: true }));
};

action.reportObjectiveProgress = (objective, completed) => {
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'objective_progress', objective, completed }));
};

action.reachCompanionStair = async (landing, drop) => {
  if (!companionEmergency) return reachQuarryLanding(action, landing, drop);
  const reached = await reachQuarryLanding(playerAction, landing, drop);
  if (reached) console.log(JSON.stringify({ at: new Date().toISOString(),
    action: 'companion_rejoin_stair', dog: companion, landing }));
  return reached;
};

async function feedMushroom(uuid, position, attempts, options) {
  const fed = await feedAdoptedDog(action, uuid, position, attempts, options);
  if (fed) console.log(JSON.stringify({ at: new Date().toISOString(), action: 'companion_meal_consumed', dog: uuid }));
  return fed;
}

async function checkCompanion(player) {
  if (!player?.inWorld || !Number.isFinite(player.gameTime)) return false;
  if (player.gameTime - checkedCompanionAt < 6) return companionEmergency;
  checkedCompanionAt = player.gameTime;
  companionEmergency = await defendCompanion(emergencyPlayerAction, player, companion, recordPath);
  if (companionEmergency) {
    await narrate('Decision', 'Interrupted the current task to protect Mushroom from a nearby threat.', 10_000);
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'companion_emergency', dog: companion }));
  }
  return companionEmergency;
}

const smoothCamera = process.env.MUSHROOM_EXPEDITION_SMOOTH_LOOK === '1';
const aimActions = new Set(['look', 'attack_entity', 'break_block', 'interact_block']);

function emergencyPlayerAction(name, args = {}) {
  return sendPlayerAction(name, smoothCamera && aimActions.has(name) ? { ...args, fastAim: true } : args);
}

const playerAction = smoothCamera ? withSmoothLook(sendPlayerAction, {
  direct: emergencyPlayerAction,
  immediate: name => aimActions.has(name) && (companionEmergency || lastPlayer?.onFire
    || lastPlayer?.threats?.some(({ type, distance }) => type !== 'minecraft:enderman'
      && (distance <= 2 || (lastPlayer.health <= 10 || type === 'minecraft:creeper') && distance <= 4))),
}) : sendPlayerAction;

let dodgingCreeper = false;
let diggingOut = false;

const perchedOn = new Map();
const longSwing = new Set();
async function watchBridgeAction(name, timeout) {
  const result = await rpc('tools/call', { name, arguments: {} }, timeout);
  return result.isError ? null : result.structuredContent;
}

async function sendPlayerAction(name, args = {}, { recoverCraft = true } = {}) {
  if (!recoveringWalk) {
    const handoff = walkHandoff();
    if (await yieldToWatcher(handoff, watchBridgeAction)) {
      await letHeldUseFinish(() => watchBridgeAction('observe', 800));
      if (handoff && name === 'go_to') return null;
    }
  }
  // Native walking adjusts yaw and preserves pitch from the previous input.
  if (name === 'go_to') await lookAlongWalk(playerAction, lastPlayer);
  // Back off from close creepers that can reach the route (QBzSwY, VQuUFY). Checked after the look, which
  // observes again (gAfiOk: the walk started on a view two seconds old).
  if (!dodgingCreeper && Array.isArray(args.pos) && lastPlayer?.position && creeperInTheWay(name, lastPlayer)) {
    dodgingCreeper = true;
    try {
      if (await retreatFromCloseCreeper(playerAction, lastPlayer, name === 'go_to' ? args.pos : undefined)
        .catch(() => false)) {
        return name === 'go_to' ? { arrived: false, reason: 'backed away from a creeper' }
          : { broken: false, reason: 'backed away from a creeper' };
      }
    } finally {
      dodgingCreeper = false;
    }
  }
  let result;
  let observation;
  // uLsbrJ: the restored Mac world was visible while the game thread was still 48 seconds behind.
  const startupDeadline = name === 'observe' && !lastPlayer ? performance.now() + 60_000 : 0;
  // A rate-limited call is not a game event: wait the bridge's stated delay and ask again, a few times.
  for (let attempt = 0; ; attempt++) {
    const sentAt = performance.now();
    result = await rpc('tools/call', { name, arguments: args });
    observation = result.structuredContent ?? result.content;
    const receivedAt = performance.now();
    if (sideQuestTiming) {
      if (name === 'observe' && !result.isError && observation?.inWorld && !observation.dead) {
        sideQuestTiming.enterWorld(receivedAt, observation.position);
      }
      sideQuestTiming.record(name, sentAt, receivedAt, !result.isError,
        observation?.position ?? observation?.player?.position);
      await publishQuestTiming(receivedAt);
    }
    console.log(JSON.stringify({ at: new Date().toISOString(), action: name,
      ...(isFollowingScent() ? { phase: 'following_scent' } : {}), args,
      observation: recordSurvey(name, observation, !result.isError),
      elapsedMs: Math.round(receivedAt - sentAt), felt: feltTarget(observation), ok: !result.isError }));
    // A game-thread hiccup is not a game event either (z21voA: get_entities and get_inventory failed with
    // 'game-thread call failed' in the first seconds and a null inventory ended the run). Ask again shortly.
    const hiccup = result.isError && /game-thread call failed/.test(JSON.stringify(observation ?? ''));
    const delay = hiccup ? 500 : observation?.retryAfterMs;
    const waitingForFirstObservation = hiccup && receivedAt < startupDeadline;
    if (!result.isError || !Number.isFinite(delay) || delay <= 0 || delay > 1_000
        || (attempt >= 5 && !waitingForFirstObservation)) break;
    await setTimeout(delay + 20);
  }
  // A player keeps swinging at a block that is still there; a short tick budget is not a reason to quit (wMdyno: the
  // locate-stronghold kit has no pickaxe, the player dropped into a desert pit, and every stone break gave up after 30
  // ticks where a bare hand needs ~150, so the route could never dig out). One longer try per block.
  if (name === 'break_block' && !result.isError && observation?.broken === false && /timed out/.test(observation.reason ?? '')
      && (args.maxTicks ?? 0) < 200 && !longSwing.has(String(args.pos))) {
    longSwing.add(String(args.pos));
    return sendPlayerAction(name, { ...args, maxTicks: 200 });
  }
  if (name === 'go_to' && result.isError && Array.isArray(args.pos)) {
    const pending = bridgeActionObservation(name, result, observation);
    if (pending?.bridgeTimeout) {
      observation = await withControllerWheel('finish the current walk', () =>
        finishPendingWalk(args, pending, () => sendPlayerAction('observe')));
      recordPath(observation.arrived ? 'walk_confirmed' : 'walk_landing_pending', { args, position: observation.position });
      result = { isError: false };
    }
  }
  if (name === 'go_to' && !result.isError) {
    observation = checkStepArrival(perchedOn, args, await stepOffLip(sendPlayerAction, args, observation, setTimeout));
  }
  if (!result.isError) {
    const notice = noticeObstacle(name, observation);
    if (notice) {
      recordPath('noticed', notice);
      if (notice.line) await narrate('Notice', notice.line);
    }
    playerLoop.observe(name, observation);
    idleHands.observe(name, observation);
  }
  // One reflex for every route: hurt by nothing visible while a block fills the player's own head or feet means buried
  // (cEaJns: gravel slid into a dug stair and the player lost 13 health in 8 seconds breaking the blocks beside it).
  // A player breaks out of the block they are stuck in, head first.
  if (!diggingOut && /took damage from unknown/.test(`${observation?.reason ?? ''} ${observation?.error ?? ''}`)) {
    diggingOut = true;
    try {
      await digOutIfBuried(sendPlayerAction);
    } finally {
      diggingOut = false;
    }
  }
  if (name === 'observe' && !result.isError) {
    // Whatever just hurt the player is a threat, even a mob the bridge counts as neutral (FxsoUC: a polar bear took the
    // player from 20 to dead in three seconds while the threat list stayed empty and the route kept walking).
    if (observation?.inWorld && !observation.dead && !observation.threats?.length
        && observation.health < (lastPlayer?.health ?? 0) - 1) {
      const near = await rpc('tools/call', { name: 'get_entities', arguments: { radius: 6, max: 16 } }).catch(() => null);
      const pos = observation.position;
      const attacker = (near?.structuredContent?.entities ?? [])
        .filter(entity => NEUTRAL_ATTACKER.test(entity.type ?? '') && entity.health > 0)
        .sort((a, b) => a.distance - b.distance)[0];
      if (attacker) observation.threats = [{ ...attacker, distance: attacker.distance
        ?? Math.hypot(attacker.pos[0] - pos.x, attacker.pos[1] - pos.y, attacker.pos[2] - pos.z) }];
    }
    observation = withRecentRangedFire(observation, lastPlayer);
    lastPlayer = observation;
    if (observation?.dead || (recoverOwner && await readFile(deathFile, 'utf8').catch(() => '') !== deathAtStart)) {
      throw new ExpeditionOwnerDeath('The Survival player died and needs to recover before continuing');
    }
    if (checkObserverStop) await checkObserverStop(observation);
    if (observation?.inWorld) {
      const { x, y, z } = observation.position;
      const threat = observation.threats?.[0];
      const health = Math.round(observation.health * 10) / 10;
      await narrate('Status', `At ${Math.floor(x)}, ${Math.floor(y)}, ${Math.floor(z)}. Health ${health}/20, food ${observation.food}/20.`
        + (threat ? ` Nearby: ${threat.type.split(':').at(-1).replaceAll('_', ' ')} at ${Math.round(threat.distance)} blocks.` : ''), 20_000);
    }
  }
  if (name === 'craft' && (result.isError || observation?.success === false) && recoverCraft) {
    const recovered = await withControllerWheel('finish the interrupted craft', () => recoverBlockedCraft(
      (tool, input) => sendPlayerAction(tool, input, { recoverCraft: false }), args, observation));
    if (recovered) return recovered;
  }
  return bridgeActionObservation(name, result, observation);
}

async function walk(pos, stopDistance, { allowAlternate = false } = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const outcome = await action('go_to', { pos, stopDistance, maxTicks: 125 });
    if (outcome?.arrived) return true;
    const obstruction = outcome?.reason?.match(/blocked by minecraft:[\w]+_leaves at (-?\d+),(-?\d+),(-?\d+)/);
    if (!obstruction) {
      // VP7Tpk: after a retreat, let the scout reconsider optional walks from its new footing.
      const reason = outcome?.reason ?? '';
      const retreat = /^(?:backed away from |interrupted: (?:fleeing|retreating) )/.test(reason);
      if (allowAlternate && (retreat || /drop of more than|stuck|timed out|blocked by|took damage/.test(reason))) return false;
      throw new Error(`Cannot reach ${pos}: ${outcome?.reason ?? 'no route'}`);
    }
    const clear = await action('break_block', { pos: obstruction.slice(1).map(Number), maxTicks: 30 });
    if (allowAlternate && !clear?.broken) return false;
    assert.ok(clear?.broken, 'The blocking leaves stayed in place');
  }
  if (allowAlternate) return false;
  throw new Error(`Could not reach ${pos} in four attempts`);
}

async function craft(item, count) {
  const result = await action('craft', { item, count });
  assert.ok(result?.success, `Could not make ${item}`);
  await narrate('Action', `Crafted ${result.crafted} × ${item.split(':').at(-1).replaceAll('_', ' ')}.`);
}

const descendFromCanopy = (player, options) => descendExpeditionCanopy(action, player, options);

// Trunks, branches and the far side of a big oak all lie within a few blocks of each other.
function treeColumns([x, , z], spread = 3) {
  const columns = [];
  for (let dx = -spread; dx <= spread; dx++) {
    for (let dz = -spread; dz <= spread; dz++) columns.push(`${x + dx},${z + dz}`);
  }
  return columns;
}

// 6Oa7ck: harvest downward from the top of a trunk so the drops land at our feet.
function nearbyTrunk(matches, position, rejectedTrunks, interruptedLog, productiveColumn) {
  const trunks = [];
  for (const { name, positions } of matches) {
    const columns = Map.groupBy(positions, ([x, , z]) => `${x},${z}`);
    for (const [location, column] of columns) {
      if (rejectedTrunks.has(location)) continue;
      const [x, , z] = column[0];
      if (x === Math.floor(position.x) && z === Math.floor(position.z)) continue;
      const distance = Math.hypot(x + 0.5 - position.x, z + 0.5 - position.z);
      column.sort((a, b) => a[1] - b[1]);
      const reach = column.filter(([, y]) => y >= Math.floor(position.y) - 2 && y <= position.y + 3);
      if (interruptedLog && distance <= 6 && reach.some(log => String(log) === String(interruptedLog))) {
        return { name, logs: [interruptedLog], distance };
      }
      // Le5VUc, e20hIA: chop what we can reach from here before moving for a fuller harvest.
      // YpY5CC: measure overhead branches from the player's eyes, even on a partial block.
      const reachable = column.filter(pos => canReachStarterWood(position, pos));
      const worthApproaching = reach.length >= 3 || (distance <= 6 && location === productiveColumn);
      const logs = (reachable.length || !worthApproaching ? reachable : reach).slice(0, 3);
      if (logs.length) trunks.push({ name, logs, base: column.slice(0, 3), distance });
    }
  }
  return trunks.sort((a, b) => a.distance - b.distance)[0];
}

if (resume) {
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'controller_resume_started', assisted: !launchOwner }));
}
await rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'mushroom-expedition-pilot', version: '1' },
});
try {
  const stage = process.env.MUSHROOM_EXPEDITION_STAGE ?? 'adoption';
  const policy = process.env.MUSHROOM_EXPEDITION_POLICY ?? 'rules';
  const archivedEnd = stage === 'end-return';
  const duel = archivedEnd || (stage === 'generated-end-crystals' && process.env.MUSHROOM_EXPEDITION_DUEL_ONLY === '1');
  await narrate('Run', `${resume ? 'Reattached to the same save' : 'Started the Survival controller'}. Stage ${stage}, policy ${policy}.`);
  if (process.env.MUSHROOM_NATIVE_SKILL_TRANSFER === '1') {
    assert.ok(!watchRun && !resume && process.env.MUSHROOM_EXPEDITION_PRIVATE_RUN !== '1',
      'The scripted mailbox exercise needs a fresh public watcher-off world');
    await runSkillTransferProbe(action, dirname(statusFile), recordPath, action.reportObjectiveProgress);
    await reportStatus('finished');
    process.exit(0);
  }
  if (process.env.MUSHROOM_EXPEDITION_HAZARD_PROBE === 'cover') {
    await awaitNativeProof('cover-retreat', 'verified', 'Did not respect the stone wall');
    await reportStatus('finished');
    process.exit(0);
  }
  if (process.env.MUSHROOM_EXPEDITION_HAZARD_PROBE === 'escape') {
    const settings = await playerAction('set_reflexes', { autoDefend: false, interruptOnDamage: false });
    assert.equal(settings.interruptOnDamage, false);
    const start = await playerAction('observe');
    assert.ok(start.threats.some(threat => threat.type === 'minecraft:zombie' && threat.distance < 3));
    const escape = await playerAction('move', { forward: true, yaw: 0, ticks: 26 });
    assert.ok(escape.completed, escape.interrupted ?? 'The committed escape was interrupted');
    const end = await playerAction('observe');
    assert.ok(end.health < start.health && end.position.z >= start.position.z + 4.5);
    await reportStatus('finished');
    process.exit(0);
  }
  if (process.env.MUSHROOM_EXPEDITION_REACH_PROBE === '1') {
    await runNativeReachProbe(playerAction, dirname(statusFile));
    await narrate('Result', 'A blocked draw preserved every arrow; repositioning gave a clear shot.');
    await reportStatus('finished');
    process.exit(0);
  }
  if (blockedStrike) {
    const reflexes = await playerAction('set_reflexes', { autoDefend: false, chargeRanged: false });
    assert.ok(reflexes?.autoDefend === false && reflexes.chargeRanged === false,
      'Could not turn off automatic combat before staging the blocking skeleton');
    await reportStatus('defense-configured');
    await awaitNativeProof('status', 'ready', 'The blocking skeleton fixture did not become ready');
  }
  const start = await action('observe');
  const restoreRequested = !resume && process.env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST;
  const netherEntryRestore = restoreRequested && ['nether-powder', 'prepared-nether-portal', 'prepared-fortress'].includes(stage) && start?.dimension === NETHER
    ? JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8')) : null;
  const restoredNetherEntry = ['nether-entry', 'return-with-blaze-rod', 'locate-nether-fortress', 'earn-blaze-rod'].includes(netherEntryRestore?.benchmark_start)
    && netherEntryRestore.campaign?.stage === stage && netherEntryRestore.campaign?.phase === 'nether'
    && netherEntryRestore.campaign?.owner === start.name;
  const startDimension = ['end-crystal', 'generated-end-crystals', 'end-return', 'prepared-end-arena', 'prepared-end-camp'].includes(stage)
    ? END : OVERWORLD;
  assert.ok(start?.inWorld && !start.dead && (start.dimension === startDimension || restoredNetherEntry
    || (resume && ['nether', 'nether-powder', 'stronghold', 'expedition'].includes(stage) && start.dimension === NETHER)
    || (resume && stage === 'expedition' && start.dimension === END)),
  'The controller was not in its expected starting dimension');
  // rVFtDM: looking straight ahead while checking camp can start a chase before our first step.
  if (start.dimension === END) await lookAlongWalk(playerAction, start);
  if (!resume) await enableRestoredReflexes(dirname(statusFile), playerAction);
  const kit = resume ? null : await collectCreativeKit(playerAction, dirname(statusFile));
  if (kit) await narrate('Run', `Assisted starter kit ${kit.kit_id} · ${kit.delivery}.`);
  if (!duel && milestoneObjectives[stage]) await narrate('Objective', milestoneObjectives[stage]);
  if (defenseCreeperEvade) await runCreeperEvade();
  else if (defenseRanged) await runDefenseRanged(start);
  else if (defenseVisibility) await runDefenseVisibility();
  else if (stage === 'defense') await runCompanionDrill(start);
  else if (stage === 'reunion') await runReunion(start);
  else if (stage === 'deep-dive') {
    const report = dirname(statusFile);
    await runDeepDive(playerAction, report, narrate, marker => replaceFile(join(report, marker), 'ready'));
  } else if (stage === 'forest-fire') {
    const report = dirname(statusFile);
    await runForestFire(playerAction, report, narrate, marker => replaceFile(join(report, marker), 'ready'));
  } else if (stage === 'cave-expedition') {
    const report = dirname(statusFile);
    const fixture = JSON.parse(await readFile(join(report, 'cave-expedition-fixture.json'), 'utf8'));
    await runCaveExpedition(playerAction, fixture, narrate,
      label => replaceFile(join(report, 'cave-expedition-screenshot'), `${label}-${randomUUID()}`),
      result => replaceFile(join(report, 'cave-expedition-return.json'), JSON.stringify(result)));
  } else if (stage === 'prepared-starter-gather') {
    const { benchmark_start: rung, campaign } = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    const bed = campaign.camp.bed;
    if (rung === 'gather-wood') {
      await narrate('Objective', 'Find a tree and gather three logs.');
      for (let log = 0; log < 3; log++) {
        assert.ok(await harvestReachableLog(action, bed), 'Could not collect a log near camp');
      }
    } else {
      await narrate('Objective', 'Mine and collect three cobblestone.');
      const mined = new Set();
      const stone = new Set(['minecraft:stone']);
      const drops = new Set(['minecraft:cobblestone']);
      for (let block = 0; block < 3; block++) {
        assert.ok(await mineVisible(action, bed, mined, stone, drops), 'Could not collect enough cobblestone');
      }
    }
  } else if (stage === 'prepared-adoption') {
    const { campaign } = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    await narrate('Objective', 'Adopt Mushroom from camp and give him a meal.');
    companion = await adoptAtNight(action, campaign.camp, craft, { prepareStoneKit: false });
    assert.ok(await feedAdoptedDog(action, companion, campaign.camp.bed), 'Mushroom did not eat the offered meal');
  } else if (stage === 'prepared-iron-field') {
    const { benchmark_start: rung, campaign } = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    companion = campaign.dog;
    if (rung === 'fill-water-bucket') {
      await narrate('Objective', 'Fill the empty bucket with water.');
      assert.ok(await fillExpeditionBuckets(action, 1), 'Could not fill the bucket');
    } else {
      await narrate('Objective', 'Carry the raw iron back to camp with Mushroom.');
      await returnToCampWithCompanion(action, companion, campaign.camp.bed);
    }
  } else if (stage === 'prepared-iron-vein') {
    const { benchmark_start: rung, campaign } = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    const iron = new Set(['minecraft:iron_ore']);
    if (rung === 'find-exposed-iron') {
      await narrate('Objective', 'Find a reachable, exposed iron vein.');
      assert.ok(await sightExposedIron(action, walk), 'Could not reach and sight an exposed iron vein');
    } else {
      await narrate('Objective', 'Mine and collect three raw iron from the exposed vein.');
      const mined = new Set();
      const visited = [];
      const rejected = new Set();
      const rawIron = 'minecraft:raw_iron';
      const drops = new Set([rawIron]);
      const oreCount = async () => (await action('get_inventory')).slots
        .reduce((total, slot) => total + (slot.id === rawIron ? slot.count : 0), 0);
      for (let attempt = 0; attempt < 8 && await oreCount() < 3; attempt++) {
        if (await mineVisible(action, campaign.camp.bed, mined, iron, drops,
          new Set(), { guardExposures: true })) continue;
        const player = await action('observe');
        const scan = await action('scan_blocks', { blocks: ['iron_ore'], radius: 7, max: 24 });
        const target = scan?.matches.find(match => iron.has(match.name))?.positions
          .find(pos => !mined.has(String(pos)));
        if (!target || !await stepOut(action, player, visited, target, 'stone', rejected)) break;
        visited.push([player.position.x, player.position.y, player.position.z].map(Math.floor));
      }
      assert.equal(await oreCount(), 3, 'Could not collect three raw iron from the exposed vein');
    }
  } else if (stage === 'prepared-end-camp') {
    const { benchmark_start: rung, campaign } = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    companion = campaign.dog;
    if (rung === 'shelter-mushroom-in-end') {
      await narrate('Objective', 'Build a sheltered End camp for Mushroom.');
      await shelterAtEndArrival(action, companion, reportEndCamp);
    } else {
      await narrate('Objective', 'Reach the End island surface from the sheltered camp.');
      await reachEndIslandSurface(action, campaign.endCamp, reportEndCamp);
    }
  } else if (stage === 'prepared-end-arena') {
    const { benchmark_start: rung, campaign } = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    companion = campaign.dog;
    if (rung === 'return-home-with-mushroom') {
      await narrate('Objective', 'Recall Mushroom and bring him home through the open End exit.');
      const exit = await action('scan_blocks', { blocks: ['end_portal'], radius: 32, max: 20 });
      const portals = exit?.matches.find(match => match.name === 'minecraft:end_portal')?.positions;
      assert.ok(portals?.length, 'Could not see the open exit fountain');
      await recallAndExitEnd(action, companion, campaign.endCamp.shelter, portals, reportEndCamp);
    } else if (rung === 'defeat-ender-dragon') {
      const { mat: camp, shelter: campShelter } = await shelterAtEndArrival(action, companion, reportEndCamp, campaign.endCamp);
      await narrate('Objective', 'Defeat the full-health Ender Dragon while Mushroom stays in shelter.');
      const reflexes = await action('set_reflexes', { autoDefend: false, waterLanding: true });
      await fightEndDragon(action, async (kind, observation) =>
        console.log(JSON.stringify({ at: new Date().toISOString(), action: `dragon_${kind}`, observation, camp, dog: companion })),
      {}, { nativeWaterLanding: reflexes?.waterLanding === true, shootWhileFlying: true, campShelter });
    } else {
      const { mat: camp, shelter: campShelter } = await shelterAtEndArrival(action, companion, reportEndCamp, campaign.endCamp);
      const cageOnly = rung === 'clear-caged-crystals';
      const exposedOnly = rung === 'clear-open-crystals';
      const target = cageOnly ? 'the caged' : exposedOnly ? 'the exposed' : 'all ten';
      await narrate('Objective', `Clear ${target} End crystals.`);
      await clearGeneratedCrystals(action, companion, entry => reportGeneratedCrystal(entry, camp),
        { cageOnly, campShelter, ...(cageOnly || exposedOnly ? { targetCount: cageOnly ? 2 : 8 } : {}) });
    }
  } else if (stage === 'prepared-stronghold') {
    const { benchmark_start: rung, campaign } = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    companion = campaign.dog;
    if (rung === 'locate-stronghold') {
      await narrate('Objective', 'Follow Eye of Ender bearings to the stronghold with Mushroom.');
      await navigateToStronghold(action, companion, undefined, { strongholdFound: () => mushroomStrongholdFind(companion) });
    } else {
      await narrate('Objective', 'Reach dry footing beside the generated End portal room.');
      await findStrongholdPortalRoom(action, companion);
    }
  } else if (stage === 'prepared-end-portal') {
    const { benchmark_start: rung, campaign } = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    companion = campaign.dog;
    if (rung === 'activate-end-portal') {
      await narrate('Objective', 'Place the remaining Eyes of Ender to open the portal.');
      await openEndPortal(action, craft, companion);
    } else {
      await narrate('Objective', 'Enter the active End portal with Mushroom.');
      await crossEndPortal(action, craft, companion);
    }
  } else if (stage === 'prepared-end-kit') {
    const { campaign } = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    await narrate('Objective', 'Finish the loadout for the End.');
    await prepareEndCombatKit(action, craft, campaign.dog);
  } else if (stage === 'prepared-fortress') {
    const report = dirname(statusFile);
    const { benchmark_start: rung, campaign } = JSON.parse(await readFile(join(report, 'restored-checkpoint.json'), 'utf8'));
    companion = campaign.dog;
    const center = [start.position.x, start.position.y, start.position.z].map(Math.floor);
    const terrain = await action('get_blocks', { center, size: [19, 13, 19], format: 'json' });
    const exit = findPortalFrame(terrain.cells, start.position);
    assert.ok(exit?.lit, 'Could not locate the prepared Nether exit');
    if (rung === 'locate-nether-fortress') {
      await narrate('Objective', 'Find a safe approach to a Nether fortress with Mushroom.');
      const { fortress } = await scoutNetherFortress(action, companion, exit);
      await replaceFile(join(report, 'fortress-found.json'), JSON.stringify(fortress));
    } else {
      await narrate('Objective', 'Earn a blaze rod and keep Mushroom safe.');
      await earnBlazeRods(action, companion, exit, 1);
    }
  } else if (stage === 'prepared-portal-bank') {
    const report = dirname(statusFile);
    const { benchmark_start: rung, campaign } = JSON.parse(await readFile(join(report, 'restored-checkpoint.json'), 'utf8'));
    companion = campaign.dog;
    let goal;
    if (rung === 'find-dry-portal-site') {
      await narrate('Objective', 'Find dry footing for a Nether portal beside the lava bank.');
      goal = await withScentTargets([], async () => {
        const player = await action('observe');
        const center = [player.position.x, player.position.y, player.position.z].map(Math.floor);
        const terrain = await action('get_blocks', { center, size: [33, 13, 33], format: 'json' });
        const site = findPortalCastingSite(terrain, player);
        assert.ok(site, 'Could not find a dry portal site at the lava bank');
        await stageNetherPortal(action, companion, site.path.at(-1));
        return { position: site.origin };
      });
    } else if (rung === 'gather-portal-obsidian') {
      await narrate('Objective', 'Recover ten obsidian from the ruined portal supplies.');
      const scan = await action('scan_blocks', { blocks: ['chest'], radius: 16, max: 12 });
      const chest = scan?.matches.find(match => match.name === 'minecraft:chest')?.positions[0];
      assert.ok(chest && await walk(chest, 2), 'Could not reach the portal supplies chest');
      assert.ok(await collectPortalLoot(action, chest), 'Could not open the portal supplies chest');
      const { slots } = await action('get_inventory');
      const obsidian = slots.reduce((total, stack) => total + (stack.id === 'minecraft:obsidian' ? stack.count : 0), 0);
      assert.ok(obsidian >= 10, 'Could not collect ten obsidian from the portal supplies chest');
      goal = { position: chest };
    } else {
      await narrate('Objective', 'Cast an unlit Nether portal frame from the lava bank.');
      assert.equal(rung, 'cast-portal-frame');
      goal = await withScentTargets([], () => castPreparedBank(action, companion));
    }
    await replaceFile(join(report, 'prepared-bank-goal.json'), JSON.stringify(goal));
  } else if (stage === 'prepared-nether-portal') {
    const restored = JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8'));
    companion = (await readFile(join(dirname(statusFile), 'portal-companion'), 'utf8')).trim();
    if (restored.benchmark_start === 'return-with-blaze-rod') {
      await narrate('Objective', 'Bring the blaze rods and Mushroom back to the Overworld.');
      await netherRoundTrip(action, companion, hold, undefined, NETHER, async () => {});
    } else {
      const cross = restored.benchmark_start === 'cross-nether-portal';
      await narrate('Objective', cross ? 'Cross the lit portal with Mushroom.' : 'Light the prepared Nether portal.');
      const prepared = await prepareNetherPortal(action, craft, undefined, { companionUuid: companion });
      assert.equal(prepared.frame.lit, cross, 'Unexpected starting state of the portal');
      if (cross) {
        await action('set_reflexes', { autoDefend: false, chargeRanged: false });
        await walk(prepared.frame.opening, 0.3);
        await withCompanion(action, NETHER, companion);
      } else {
        await lightNetherPortal(action, hold, prepared);
      }
    }
  } else if (stage === 'prepared-craft') {
    const { item, count, table } = JSON.parse(await readFile(join(dirname(statusFile), 'prepared-recipe.json'), 'utf8'));
    if (table) {
      await walk(table, 2);
      assert.ok(await openWorkbench(action, table), 'Could not open the prepared crafting table');
    }
    await craft(item, count);
    if (table) await action('stop', { closeScreen: true });
  } else if (stage === 'prepared-smelt') {
    const furnace = JSON.parse(await readFile(join(dirname(statusFile), 'prepared-smelt-furnace.json'), 'utf8'));
    await narrate('Objective', 'Smelt three raw iron at the camp furnace.');
    await action('interact_block', { pos: furnace });
    await smeltExpeditionIron(action, 3, 'minecraft:coal', furnace);
    await action('stop', { closeScreen: true });
    await narrate('Result', 'Collected three iron ingots from the camp furnace.');
  } else if (stage === 'strip-mining') {
    const report = dirname(statusFile);
    const fixture = JSON.parse(await readFile(join(report, 'strip-mining-fixture.json'), 'utf8'));
    await runStripMining(playerAction, fixture, narrate,
      label => replaceFile(join(report, 'strip-mining-screenshot'), `${label}-${randomUUID()}`));
  }
  else if (stage === 'scouted-trail') {
    const route = JSON.parse(await readFile(join(dirname(statusFile), 'scouted-trail-fixture.json'), 'utf8'));
    companion = route.dog;
    const plan = JSON.parse(process.env.MUSHROOM_EXPEDITION_TRAIL);
    await narrate('Objective', `Scout with Mushroom through ${plan.route.map(segment => segment.kind).join(', ')}.`);
    const visit = async pos => {
      const moved = await action('go_to', { pos, stopDistance: 0.3, maxTicks: 110 });
      // The bridge can stop just inside the destination tile when it looks ahead at a drop.
      assert.ok(await settleOnDryStep(action, pos),
        `Could not reach generated trail waypoint ${pos}: ${moved?.reason ?? 'player did not settle'}`);
    };
    if (route.care === 'meal') {
      assert.ok(await feedAdoptedDog(action, companion, route.start, 12, { inPlace: true }),
        'Mushroom did not eat his trail meal');
    } else {
      assert.ok(await askCompanionToStay(action, companion), 'Mushroom did not take the stay cue');
      await visit(route.away);
      await awaitNativeProof('scouted-trail-stayed', companion, 'Mushroom followed during the stay cue');
      await visit(route.start);
      assert.ok(await recallNearbySeatedCompanion(action, companion, { approach: true }),
        'Mushroom did not release his stay');
    }
    for (const [index, leg] of route.legs.entries()) {
      for (const pos of leg) await visit(pos);
      await awaitNativeProof('scouted-trail-leg-' + (index + 1), companion,
        `The original Mushroom did not reach waypoint ${index + 1} on dry ground`);
    }
  }
  else if (stage === 'camp-return') {
    const fixture = JSON.parse(await readFile(join(dirname(statusFile), 'camp-return-fixture'), 'utf8'));
    companion = fixture.dog;
    await returnToCampWithCompanion(action, companion, fixture.bed, [], {
      report: message => narrate('Decision', message),
    });
    await verifyAndStockCamp(action, { bed: fixture.bed });
    await narrate('Result', 'The original Mushroom returned to a usable camp with a tool and a meal in its chest.');
  }
  else if (stage === 'field-sleep' && process.env.MUSHROOM_EXPEDITION_ENDERMAN_APPROACH === '1') {
    const [x, y, z] = [start.position.x, start.position.y, start.position.z].map(Math.floor);
    for (const pos of [[x - 1, y + 1, z], [x - 1, y + 1, z - 1], [x + 1, y + 2, z - 1], [x + 1, y + 2, z - 7]]) {
      await action('look', { pitch: 26 });
      assert.ok((await action('go_to', { pos, stopDistance: 0.3, maxTicks: 90 }))?.arrived);
    }
    const camp = { bed: [x + 2, y + 2, z - 7], table: [x + 2, y + 2, z - 5] };
    companion = await adoptAtNight(action, camp, craft, { prepareStoneKit: false });
  }
  else if (stage === 'field-sleep') {
    companion = (await readFile(join(dirname(statusFile), 'field-sleep-dog'), 'utf8')).trim();
    const { x, y, z } = start.position;
    const campsite = [x, y, z].map(Math.floor);
    // ilg5jH, CaMjJ0: finish the camp errand before following Mushroom to a structure.
    await withScentTargets([], async () => {
      assert.ok(await forageExpeditionMeal(action, { nearbyCompanion: companion, minimum: 2 }),
        'The player did not collect the nearby field meals with Mushroom');
      const homeward = await action('go_to', { pos: campsite, stopDistance: 0.5, maxTicks: 50 });
      assert.ok(homeward?.arrived && await settleOnDryStep(action, campsite),
        'The player did not return to the camp workbench after gathering the rations');
      assert.equal(await packFieldBed(action, craft, { bed: campsite }, companion), 'minecraft:white_bed');
      await reportStatus('field-bed-crafted');
      await awaitNativeProof('field-bed-clock', 'dusk', 'The spare-bed fixture did not confirm crafting and reach dusk');
      await waitForDaylightRecovery(action, [Math.floor(x) + 18, Math.floor(y), Math.floor(z)],
        message => narrate('Decision', message));
    });
    await withCompanion(action, OVERWORLD, companion);
  }
  else if (stage === 'ridge-detour' && process.env.MUSHROOM_CROSSING_CHECK) {
    const fixture = JSON.parse(await readFile(join(dirname(statusFile), 'crossing.json'), 'utf8'));
    companion = fixture.dog;
    const { traverseWater, readBoatView } = await import('./expedition-water.mjs');
    const trip = await traverseWater(playerAction, start, fixture.goal, companion, [], readBoatView(dirname(statusFile)),
      (event, detail) => recordPath('water_traversal', { event, ...detail }));
    assert.ok(trip?.landed, 'Could not cross to the prepared bank');
  }
  else if (ridgeFixture) {
    const fixture = JSON.parse(await readFile(join(dirname(statusFile), 'path-handoff-fixture.json'), 'utf8'));
    companion = fixture.dog;
    assert.ok(walkBridge && /^[a-f0-9-]{36}$/i.test(companion));
    await hold(playerAction, 'minecraft:diamond_pickaxe');
    const result = await walkRidge(start, { pos: fixture.goal, stopDistance: 0.35, maxTicks: 920 },
      { arrived: false, reason: 'ridge approach' });
    assert.ok(result?.arrived, 'Could not finish the native ridge route: ' + result?.reason);
    await withCompanion(playerAction, OVERWORLD, companion, { maxDistance: 6 });
    recordPath('ridge-exit', { dog: companion, inventory: ridgeStock(await playerAction('get_inventory')) });
  }
  else if (stage === 'noelle-play') {
    companion = (await readFile(join(dirname(statusFile), 'noelle-companion'), 'utf8')).trim();
    assert.ok(/^[\da-f-]{36}$/i.test(companion));
    const home = [start.position.x, start.position.y, start.position.z];
    const profile = process.env.MUSHROOM_EXPEDITION_NOELLE_PROFILE || 'command-spam';
    const style = playStyle(process.env);
    const playAction = style ? style.wrap(action, setTimeout) : action;
    const receipt = join(dirname(statusFile), 'play-style.json');
    if (style) {
      await writeFile(receipt, JSON.stringify({profile, ...style}));
      await appendFile(join(dirname(statusFile), 'watcher-narration.jsonl'),
        JSON.stringify({at:new Date().toISOString(), source:'Avatar', line:style.line}) + '\n');
      recordPath('play_style', {profile, persona:style.name, noise_seed:style.seed});
      await narrate('Decision', style.line);
    }
    try {
      await playLikeNoelle(playAction, companion, home, profile, {
        ...(style ? {
          rand: style.rand,
          onGames: games => { style.games = games; },
          onExit: (game, pos) => { (style.exits ??= []).push({ game, pos }); },
        } : {}),
        pet: ({ inPlace = true, confirmSitChange = false } = {}) =>
          useEmptyHandOnCompanion(action, companion, { inPlace, confirmSitChange }).catch(() => false),
        stay: () => askCompanionToStay(action, companion),
        regroup: async (position, { waitForBank = false } = {}) => regroupExpeditionCompanion(action, companion, position, [], {
          waitForBank,
          confirmWalkable: true,
          reachRetreatedDog: Boolean(await recentCampRetreat()),
        }),
        feed: feedMushroom,
        log: message => narrate('Decision', message),
      });
    } finally {
      if (style) await writeFile(receipt, JSON.stringify({profile, ...style}));
    }
  }
  else if (stage === 'feeding') {
    companion = (await readFile(join(dirname(statusFile), 'feeding-companion'), 'utf8')).trim();
    assert.ok(/^[\da-f-]{36}$/i.test(companion));
    const camp = [start.position.x, start.position.y, start.position.z].map(Math.floor);
    assert.ok(await feedMushroom(companion, camp, 24), 'The original Mushroom was not fed at camp');
  }
  else if (stage === 'portal-cast' && process.env.MUSHROOM_EXPEDITION_OPEN_BANK === '1'
      && process.env.MUSHROOM_EXPEDITION_MAT_STAY === '1') {
    companion = (await readFile(join(dirname(statusFile), 'casting-companion'), 'utf8')).trim();
    const mat = (await readFile(join(dirname(statusFile), 'camp-stay-mat'), 'utf8')).trim().split(',').map(Number);
    const { x, y, z } = start.position;
    const route = [[x, y, z], [x, y, z - 4], [x, y, z - 8]].map(pos => pos.map(Math.floor));
    const walk = async pos => assert.ok((await action('go_to', { pos, stopDistance: 0.3, maxTicks: 60 }))?.arrived
      && await settleOnDryStep(action, pos), `Could not walk the dry mat route to ${pos}`);
    assert.ok(await askCompanionToStay(action, companion, { mat }), 'The original Mushroom did not sit at the mat');
    for (const pos of route.slice(1)) await walk(pos);
    await reportStatus('mat-stay-parked');
    await awaitNativeProof('native-mat-stay', companion, 'The server did not confirm Mushroom was waiting at the mat');
    for (const pos of route.slice(0, -1).reverse()) await walk(pos);
    assert.ok(await recallNearbySeatedCompanion(action, companion, { approach: true }),
      'The original Mushroom did not accept the recall');
    for (const pos of route.slice(1)) {
      await walk(pos);
      const player = await action('observe');
      const nearby = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 24 });
      const dog = nearby?.entities.find(entity => entity.uuid === companion);
      assert.ok(await waitForForagingCompanion(action, player, dog, 5, { arrivalHeight: 2 }),
        'The original Mushroom did not follow the dry trail');
    }
  } else if (stage === 'portal-cast' && process.env.MUSHROOM_EXPEDITION_OPEN_BANK === '1') {
    companion = (await readFile(join(dirname(statusFile), 'casting-companion'), 'utf8')).trim();
    if (process.env.MUSHROOM_EXPEDITION_CAST_CLEANUP === '1') {
      const origin = (await readFile(join(dirname(statusFile), 'cast-cleanup-origin'), 'utf8')).trim().split(',').map(Number);
      const site = { origin, front: [1, 0] };
      const form = new Map();
      for (const column of [0, 1]) {
        for (let height = 0; height <= 4; height++) {
          form.set(String(portalSiteBlock(site, column, height, 1)), 'minecraft:dirt');
          if (height > 0 && height < 4) form.set(String(portalSiteBlock(site, column, height, 0)), 'minecraft:dirt');
        }
      }
      await openCastPortalForm(action, site, form);
      assert.equal(form.size, 0, 'The portal mold still obstructs the opening');
    }
    const { frame, lighter } = await prepareNetherPortal(action, craft, undefined, { companionUuid: companion });
    assert.equal(frame.missing.length, 0);
    assert.ok(!frame.lit);
    await stageNetherPortal(action, companion, frame.landing);
    if (process.env.MUSHROOM_EXPEDITION_CAST_ROUND_TRIP === '1') {
      const prepare = async () => ({ frame, lighter });
      const verifyArrival = async () => {
        await reportStatus('cast-nether-arrived');
        await awaitNativeProof('native-cast-nether-arrived', companion, 'The server did not verify Mushroom in the Nether');
      };
      const lavaReplay = process.env.MUSHROOM_EXPEDITION_CAST_RETURN_LAVA;
      if (lavaReplay) {
        await replayLatePortalLava(prepare, verifyArrival, lavaReplay);
      } else {
        await netherRoundTrip(action, companion, hold, prepare, OVERWORLD, verifyArrival);
      }
    } else {
      await hold(action, lighter);
      const [x, y, z] = frame.opening;
      await action('interact_block', { pos: [x, y - 1, z], face: 'up' });
      await setTimeout(500);
      const result = await action('get_blocks', { center: frame.opening, size: [1, 1, 1], format: 'json' });
      assert.equal(result.cells[0]?.b, 'minecraft:nether_portal');
      await action('go_to', { pos: frame.opening, stopDistance: 0.3, maxTicks: 80 });
      await withCompanion(action, NETHER, companion);
    }
  } else if (stage === 'portal-cast') {
    await castFixturePortal(action, dirname(statusFile), reportStatus, (name, evidence) => {
      console.log(JSON.stringify({ at: new Date().toISOString(), action: name, evidence }));
    });
  }
  else if (['portal', 'nether-supplies', 'nether-distant-supplies'].includes(stage)) {
    companion = (await readFile(join(dirname(statusFile), 'portal-companion'), 'utf8')).trim();
    assert.ok(/^[\da-f-]{36}$/i.test(companion));
    const work = stage === 'portal' ? undefined : exit => bringBlazeRods(companion, exit, 2);
    await netherRoundTrip(action, companion, hold, () => prepareNetherPortal(action, craft), OVERWORLD, work);
    if (work) await craftBlazePowder(action, craft, 2);
  } else if (stage === 'ender-supplies') {
    companion = (await readFile(join(dirname(statusFile), 'pearl-companion'), 'utf8')).trim();
    assert.ok(/^[\da-f-]{36}$/i.test(companion));
    await earnEyes(companion, 1);
  } else if (stage === 'dugout-night') {
    assert.ok(await shelterUnderRangedFire(action, start, {
      waitThroughNight: true,
      report: message => narrate('Decision', message),
    }), 'Could not close and leave the night shelter safely');
  } else if (stage === 'shelter') {
    const camp = await prepareAdoptionCamp(action, craft, descendFromCanopy);
    assert.ok(camp.door, 'Expected to find a furnished house in the shelter replay');
    await adoptAtNight(action, camp, craft);
  } else if (stage === 'equipment') {
    companion = (await readFile(join(dirname(statusFile), 'gear-companion'), 'utf8')).trim();
    assert.ok(/^[\da-f-]{36}$/i.test(companion));
    const equipped = [];
    await equipCarriedCompanionGear(action, craft, companion, equipped, async item => equipped.push(item));
    assert.deepEqual(equipped, COMPANION_WEARABLES, 'Expected to fit both wearables from materials at the camp table');
    await prepareCompanionGear(action, craft, companion, equipped);
    await practiceStayAndRecall(action, companion);
    const camp = await markExpeditionCamp(action);
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'camp_marked', dog: companion, camp }));
  } else if (stage === 'end-kit') {
    companion = (await readFile(join(dirname(statusFile), 'end-kit-companion'), 'utf8')).trim();
    assert.ok(/^[\da-f-]{36}$/i.test(companion));
    await narrate('Objective', 'Earn the second bucket and missing feather, craft a bow and arrows, and pack cooked food and water.');
    await prepareEndCombatKit(action, craft, companion, reportEndKit, { arrows: 12, rations: 3 });
  } else if (['end-entry', 'generated-end-entry', 'end-camp', 'end-camp-route'].includes(stage)) {
    companion = (await readFile(join(dirname(statusFile), 'end-companion'), 'utf8')).trim();
    assert.ok(/^[\da-f-]{36}$/i.test(companion));
    if (stage !== 'end-entry' && process.env.MUSHROOM_EXPEDITION_START_ABOVE_STRONGHOLD === '1') {
      const { x, y, z } = start.position;
      await descendToStronghold(action, companion, [x, y, z].map(Math.floor), reportStrongholdEntry);
    }
    const ring = stage !== 'end-entry' ? await findStrongholdPortalRoom(action, companion, async (event, observation) => {
      console.log(JSON.stringify({ at: new Date().toISOString(), action: event, observation }));
      if (event === 'portal_room') await narrate('Result', 'Reached a dry position beside the generated End portal.');
    }) : undefined;
    await crossEndPortal(action, craft, companion, ring);
    if (stage === 'end-camp' || stage === 'end-camp-route') {
      const camp = await shelterAtEndArrival(action, companion, reportEndCamp);
      if (stage === 'end-camp-route') {
        const trail = await reachEndIslandSurface(action, camp, reportEndCamp);
        await reportStatus('surface');
        await awaitNativeProof('native-end-surface', companion, 'The server did not confirm the End surface and sheltered dog');
        await recallEndCompanion(action, companion, camp.shelter, async (kind, observation) => {
          await reportEndCamp(kind, observation);
          if (kind === 'camp_returned') {
            await reportStatus('camp-returned');
            await awaitNativeProof('native-end-camp-returned', companion, 'The server did not confirm the original dog at camp');
          }
        }, trail);
        await narrate('Result', 'Recalled the original Mushroom and climbed out of the End camp together.');
      }
    }
  } else if (stage === 'end-crystal' || stage === 'generated-end-crystals' || archivedEnd) {
    const archive = archivedEnd
      ? JSON.parse(await readFile(join(dirname(statusFile), 'archived-end-start.json'), 'utf8')) : null;
    companion = archive?.dog ?? (await readFile(join(dirname(statusFile), 'end-crystal-companion'), 'utf8')).trim();
    assert.ok(/^[\da-f-]{36}$/i.test(companion));
    const generated = stage === 'generated-end-crystals' || archivedEnd;
    const endFile = join(dirname(statusFile), duel ? 'duel-checkpoint.json' : 'crystal-checkpoint.json');
    let camp;
    let progress;
    if (generated && resume) {
      progress = JSON.parse(await readFile(endFile, 'utf8'));
      assert.equal(progress.bridgeFingerprint, bridgeFingerprint);
      assert.equal(progress.owner, start.name);
      assert.equal(progress.dog, companion);
      assert.ok(blockPosition(progress.camp) && Number.isInteger(progress.hits) && progress.hits >= 0);
      camp = progress.camp;
      await action('stop');
      const block = await action('get_blocks', { center: camp, size: [1, 1, 1], format: 'json' });
      assert.ok(block?.cells.some(cell => cell.b === 'mushroom_yorkie:camp_mat'), 'The marked End mat is missing');
      const dogs = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 128 });
      const beyondTracking = archive && Math.hypot(start.position.x - archive.shelter[0],
        start.position.z - archive.shelter[2]) > 48;
      if (!beyondTracking && !dogs?.entities.some(dog => dog.uuid === companion && dog.health > 0)) {
        throw await companionPrerequisiteError(companion,
          'Could not verify the original End companion within bridge tracking range', ['M1-exists', 'M2-identity', 'M4-dimension']);
      }
      await reportStatus('ready');
    } else {
      if (archive) assert.ok(blockPosition(archive.camp) && blockPosition(archive.shelter), 'The original End camp is missing');
      // qm93KJ: before End combat, mark the mat under cover beside Mushroom.
      let shelter = archive?.shelter;
      if (generated && !archive) {
        ({ mat: camp, shelter } = await shelterAtEndArrival(action, companion, reportEndCamp));
      } else {
        camp = archive?.camp ?? await markExpeditionCamp(action);
      }
      progress = { bridgeFingerprint, owner: start.name, dog: companion, camp, shelter, hits: 0 };
      if (generated) await writeFile(endFile, JSON.stringify(progress));
    }
    // Older checkpoints only recorded the mat.
    const campShelter = progress.shelter ?? archive?.shelter ?? camp;
    if (duel) {
      const reflexes = await action('set_reflexes', { autoDefend: false, waterLanding: true });
      const fallOnly = !archive && ['1', 'ledge', 'spike'].includes(process.env.MUSHROOM_EXPEDITION_FALL_ONLY);
      const refugeOnly = !archive && !fallOnly && process.env.MUSHROOM_EXPEDITION_REFUGE_ONLY === '1';
      await narrate('Objective', archive
        ? 'Defeat the original dragon with the gear carried from the crystal fight, then bring Mushroom home.'
        : fallOnly ? 'Land on the marked block with a water bucket while the dragon is paused.'
        : 'Fight the full-health dragon through native attacks while Mushroom stays in shelter.');
      const report = async (kind, observation) => {
        console.log(JSON.stringify({ at: new Date().toISOString(), action: `dragon_${kind}`, observation, camp, dog: companion }));
        if (kind === 'fountain' || kind === 'strike') {
          if (kind === 'fountain') progress.fountain = observation.position;
          else Object.assign(progress, { dragon: observation.dragon, hits: observation.hits });
          const next = `${endFile}-${process.pid}`;
          await writeFile(next, JSON.stringify(progress));
          await rename(next, endFile);
        }
        if (kind === 'strike') {
          await narrate('Action', observation.method === 'bow'
            ? `Hit the flying dragon with an arrow. Health is ${observation.after}.`
            : `Struck the perched dragon at ${observation.before} health.`, 4_000);
        }
        if (kind === 'fall_recovery' && observation.landed) {
          await narrate('Action', 'Recovered from dragon knockback and reached the ground.');
        }
        if (kind === 'enderman_refuge') await narrate('Action', 'Used water to take cover from an attacking Enderman.');
        if (kind === 'rearming') await narrate('Objective', 'Back away from the fountain and refill the landing bucket.');
        if (kind === 'bucket_refilled') await narrate('Action', 'Refilled a bucket from nearby water.');
        if (kind === 'health_recovered') await narrate('Result', 'Recovered enough health to return to the fight.');
        if (kind === 'victory') await narrate('Result', 'The native End exit is open.');
      };
      if (refugeOnly) await reportStatus('refuge-ready');
      const victory = fallOnly ? await replayBucketLanding(reflexes, start, report) : await fightEndDragon(action, report,
        progress, { useCarriedPickaxe: archivedEnd, nativeWaterLanding: reflexes?.waterLanding === true,
          shootWhileFlying: archivedEnd, stopAfterRefuge: refugeOnly, campShelter });
      if (archive) {
        assert.equal(victory.dragon, archive.dragon, 'The controller must fight the original dragon from the crystal stage');
        await reportStatus('victory');
        await awaitNativeProof('native-end-victory', archive.dragon, 'The server did not confirm the archived dragon');
        await recallAndExitEnd(action, companion, archive.shelter, victory.portals, report);
        await narrate('Result', 'The player and the original Mushroom reached the Overworld.');
      }
    } else if (generated) {
      const observations = resume
        ? readCrystalProgress(await readFile(join(dirname(statusFile), 'actions.jsonl'), 'utf8')) : undefined;
      await clearGeneratedCrystals(action, companion, entry => reportGeneratedCrystal(entry, camp), {
        cageOnly: process.env.MUSHROOM_EXPEDITION_CAGE_ONLY === '1',
        tallestOnly: process.env.MUSHROOM_EXPEDITION_TALLEST_ONLY === '1',
        progress: observations, campShelter,
      });
    } else {
      let crystal;
      for (let shot = 0; shot < 3 && !crystal; shot++) crystal = await shootEndCrystal(action, companion);
      assert.ok(crystal, 'The crystal in bow range survived all shots');
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'end_crystal_destroyed', crystal, camp, dog: companion }));
    }
  } else if (stage === 'eye-route' || stage === 'stronghold-approach') {
    companion = (await readFile(join(dirname(statusFile), 'eye-companion'), 'utf8')).trim();
    assert.ok(/^[\da-f-]{36}$/i.test(companion));
    if (stage === 'stronghold-approach') {
      await earnEyes(companion, PORTAL_POWDER);
      await followEyes(companion);
    } else await scoutByEye(action, companion, async bearing => {
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'eye_bearing', bearing }));
      const yaw = Math.round(Math.atan2(-bearing.x, bearing.z) * 180 / Math.PI);
      await narrate('Decision', `Saw the eye travel ${bearing.distance.toFixed(1)} blocks. Heading toward its bearing at yaw ${yaw}° on dry ground.`);
    });
  } else if (stage === 'quarry-tools') {
    const targets = JSON.parse(await readFile(join(dirname(statusFile), 'quarry-tool-targets'), 'utf8'));
    assert.ok(targets.length === 2 && targets.every(blockPosition));
    if (process.env.MUSHROOM_SKILL_CHECK === '1' && !watchRun) {
      const report = dirname(statusFile);
      const mailbox = await openSkillMailbox(report, recordPath);
      const { x, y, z } = start.position;
      for (const distance of [0, 80]) {
        const handle = randomUUID().replaceAll('-', '');
        const request = { name: 'go_to', at: Date.now(), args: { x: x + distance, y, z } };
        await writeFile(join(report, 'skill-api', 'requests', handle), JSON.stringify(request));
        const other = randomUUID().replaceAll('-', '');
        await writeFile(join(report, 'skill-api', 'requests', other), JSON.stringify({
          ...request, source: 'slow', urgency: 0.2, args: { x, y, z },
        }));
        assert.ok(await mailbox(playerAction));
        const loser = JSON.parse(await readFile(join(report, 'skill-api', 'statuses', other), 'utf8'));
        assert.equal(loser.state, 'cancelled');
        const status = JSON.parse(await readFile(join(report, 'skill-api', 'statuses', handle), 'utf8'));
        assert.equal(status.state, distance ? 'failed' : 'succeeded');
        if (distance) assert.match(status.error, /closer dry waypoint/);
      }
    }
    if (process.env.MUSHROOM_MOB_PATH_CHECK === '1') {
      const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);
      const [x, y, z] = feet(start);
      for (const to of [[x, y, z + 4], [x, y, z]]) {
        for (let i = 0; i < 8; i++) {
          const here = feet(await action('observe'));
          if (String(here) === String(to)) break;
          const path = await action('mob_path', { to });
          const step = mobStep(path, here);
          assert.ok(path?.reached && step, JSON.stringify(path));
          if (step.open) assert.ok(await useShelterDoor(action, step.open));
          else assert.ok((await action('go_to', { pos: step.pos, stopDistance: 0.3, maxTicks: 35 },
            { nativeWalkOnly: true }))?.arrived);
        }
        assert.deepEqual(feet(await action('observe')), to);
      }
    }
    if (process.env.MUSHROOM_QUARRY_BUMP_CHECK === '1') {
      const { x, y, z } = start.position;
      for (let i = 0; i < 3; i++) {
        const hit = await sendPlayerAction('go_to', { pos: [Math.floor(x) + 2, Math.floor(y), Math.floor(z)],
          stopDistance: 0.3, maxTicks: 30 });
        assert.match(hit.reason, /^blocked by minecraft:oak_log at /);
      }
    }
    await gatherStarterTools(start, { includeShovel: true });
    for (const [index, block] of ['minecraft:dirt', 'minecraft:stone'].entries()) {
      const result = await breakVisible(action, targets[index]);
      assert.ok(result?.broken && result.block === block, `Could not break the staged ${block}`);
    }
  } else if (stage === 'quarry-iron') {
    const fixture = JSON.parse(await readFile(join(dirname(statusFile), 'quarry-iron-fixture'), 'utf8'));
    assert.ok(/^[\da-f-]{36}$/i.test(fixture.dog) && blockPosition(fixture.bed));
    companion = fixture.dog;
    const stairs = [];
    const landing = await descendQuarry(action, start, fixture.bed, stairs, new Set());
    assert.ok(blockPosition(landing), 'The opening quarry stair could not be descended');
    await earnIronKit(action, craft, { bed: fixture.bed }, { resumeQuarry: stairs, resumeQuarryLanding: landing });
    assert.ok(await climbQuarry(action, stairs[0]), 'Could not return to camp with the earned iron kit');
  } else if (stage === 'quarry-wake') {
    const { dog, stairs } = JSON.parse(await readFile(join(dirname(statusFile), 'quarry-wake-fixture'), 'utf8'));
    assert.ok(/^[\da-f-]{36}$/i.test(dog) && stairs.length >= 3 && stairs.every(blockPosition));
    companion = dog;
    let woken;
    await leaveQuarry(action, stairs, {
      prepareQuarryCompanion: async options => {
        const awake = await wakeQuarryCompanion(action, dog, options);
        if (!awake) return false;
        woken = awake;
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'quarry_fixture_woke', dog: awake.uuid,
          position: awake.pos, health: awake.health, duringAscent: Boolean(options?.stayOnLanding) }));
        return true;
      },
    });
    assert.ok(woken, 'The original dog did not wake after the quarry Use inputs');
    if (process.env.MUSHROOM_EXPEDITION_QUARRY_WAKE_MID_ASCENT === '1') {
      const [x, y, z] = stairs[0];
      assert.ok(woken.pos[1] < y, 'The original dog must wake before the surface landing');
      // Leave room for the dog to finish climbing before it reaches its follow distance.
      assert.ok(await climbQuarry(action, [x - 4, y, z]), 'The player could not walk onto the surface');
    }
    for (let check = 0; check < 20; check++) {
      const view = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 8 });
      if (view?.entities.some(entity => entity.uuid === dog && entity.pos[1] >= stairs[0][1] && entity.health > 0)) break;
      await setTimeout(150);
    }
  } else if (stage === 'quarry-care') {
    await runQuarryCare();
  } else await runExpedition(start, stage, kit);
  await publishQuestTiming(performance.now(), true);
  await narrate('Result', 'The controller finished its stage. The game test is checking the outcome.');
  await reportStatus('finished');
} catch (error) {
  if (launchOwner && await readFile(ownerFile, 'utf8') !== launchOwner) throw error;
  await publishQuestTiming(performance.now(), true).catch(() => {});
  // The native test records a death before it closes the loopback bridge.
  const nativeDeath = await readExpeditionDeath(marker =>
    readFile(join(dirname(statusFile), marker), 'utf8').catch(() => undefined));
  const reason = nativeDeath?.message ?? error.message.split('\n')[0];
  const waitForRespawn = recoverOwner && error instanceof ExpeditionOwnerDeath && !nativeDeath;
  const observerEnded = error instanceof ObserverStop;
  const hasProgress = Boolean(savedCampaignMilestone || campaignCheckpoint?.dog || process.env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST);
  const rewind = !observerEnded && !nativeDeath && isRewindableFailure(error, { inWorld: Boolean(lastPlayer?.inWorld), hasProgress })
    && campaignSaves && launchOwner && process.env.MUSHROOM_EXPEDITION_CHECKPOINT_CHILD === '1';
  if (rewind) await replaceFile(join(dirname(statusFile), 'gameplay-stall'), reason);
  const holdWorld = !observerEnded && (waitForRespawn || (live && !rewind && !nativeDeath));
  await narrate('Result', `Run ${holdWorld ? 'held' : 'stopped'}. ${reason}`);
  await reportStatus(holdWorld ? 'held' : 'failed');
  throw error;
}

async function runCreeperEvade() {
  companion = (await readFile(join(dirname(statusFile), 'creeper-evade-dog'), 'utf8')).trim();
  assert.ok(/^[\da-f-]{36}$/i.test(companion));
  await reportStatus('creeper-armed');
  for (let sample = 0; sample < 80; sample++) {
    await action('observe');
    const verified = await readFile(join(dirname(statusFile), 'creeper-evade-verified'), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    if (verified === 'survived') return;
    await setTimeout(125);
  }
  throw new Error('The native game did not verify a safe creeper evade');
}

async function runDefenseRanged(start) {
  const reflexes = await action('set_reflexes', { autoDefend: true, chargeRanged: true });
  assert.ok(reflexes?.autoDefend && reflexes.chargeRanged, 'Ranged reflexes did not arm');
  const { x, y, z } = start.position;
  const waypoints = [z - 2, z + 2].map(next => [Math.floor(x), Math.floor(y), Math.floor(next)]);
  const proof = join(dirname(statusFile), 'ranged-combat-proof');
  await reportStatus('ranged-armed');
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await readFile(proof, 'utf8').catch(() => '')) return;
    await action('go_to', { pos: waypoints[attempt % waypoints.length], maxTicks: 4, stopDistance: 0.3 });
    await setTimeout(100);
  }
  throw new Error('The native ranged response did not resolve');
}

async function runDefenseVisibility() {
  const reflexes = await action('set_reflexes', { autoDefend: true, chargeRanged: false });
  assert.ok(reflexes?.autoDefend && !reflexes.chargeRanged);
  const target = await readFile(join(dirname(statusFile), 'reflex-cover-target'), 'utf8');
  const pos = target.trim().split(/\s+/).map(Number);
  assert.ok(blockPosition(pos));
  const covered = await action('break_block', { pos, maxTicks: 100 });
  assert.ok(covered?.broken, covered?.reason ?? 'The player could not mine behind a solid wall');
  await reportStatus('covered-mined');
  await awaitNativeProof('status', 'visible', 'The skeleton did not become visible');
  const visible = await action('break_block', { pos, maxTicks: 100 });
  assert.equal(visible?.broken, false);
  assert.match(visible?.reason ?? '', /interrupted: defending against minecraft:skeleton/);
}

async function runQuarryCare() {
  const { dog, bed, stairs, landing } = JSON.parse(await readFile(join(dirname(statusFile), 'quarry-care-fixture'), 'utf8'));
  assert.ok(/^[\da-f-]{36}$/i.test(dog) && [bed, ...stairs, landing].every(blockPosition) && stairs.length === 2);
  companion = dog;
  const entrance = stairs[0];
  const reachedCamp = new Error('Quarry care return finished');
  let returned = false;
  await earnIronKit(action, craft, { bed }, {
    resumeQuarry: stairs,
    resumeQuarryLanding: landing,
    checkCompanion: async () => {
      if (returned) throw reachedCamp;
      return 'care';
    },
    tendCompanion: async ({ inQuarry = false } = {}) => {
      if (inQuarry) return undefined; // Reproduce a missed feeding attempt before moving to regroup.
      assert.ok(await settleOnDryStep(action, entrance), 'The first climb did not reach the quarry entrance');
      assert.ok(await reachQuarryLanding(action, stairs[1]) && await reachQuarryLanding(action, landing),
        'Could not retrace the stairs to feed Mushroom');
      assert.ok(await feedMushroom(dog, landing, 10), 'The original Mushroom did not eat below the entrance');
      return true;
    },
    returnAfterCare: async () => {
      assert.ok(await settleOnDryStep(action, entrance), 'Return to camp started below the recorded quarry entrance');
      await returnToCampWithCompanion(action, dog, bed, [], { report: message => narrate('Decision', message) });
      returned = true;
    },
    reportScouting: message => narrate('Scouting', message),
  }).catch(error => {
    if (error !== reachedCamp) throw error;
  });
  assert.ok(returned, 'Quarry care fixture did not return to camp');
}

async function runCompanionDrill(start) {
  const [uuid, errand, scenarioDetails] = (await readFile(join(dirname(statusFile), 'defense-fixture'), 'utf8')).trim().split('\n');
  const pos = errand.trim().split(/\s+/).map(Number);
  assert.ok(/^[\da-f-]{36}$/i.test(uuid) && blockPosition(pos));
  companion = uuid;
  assert.equal(await action('go_to', { pos, stopDistance: 0.7, maxTicks: 28 }), null,
    'The proposed errand should be interrupted by danger to Mushroom');
  if (blockedStrike) {
    const enemies = scenarioDetails.split(' ');
    assert.ok(enemies.length === 2 && enemies.every(id => /^[\da-f-]{36}$/i.test(id)));
    for (let attempt = 0; attempt < 20; attempt++) {
      const view = await playerAction('get_entities', { type: 'minecraft:skeleton', radius: 8 });
      if (!view.entities.some(entity => enemies.includes(entity.uuid) && entity.health > 0)) return;
      await setTimeout(250);
      await action('observe');
    }
    throw new Error('The player could not clear the blocker and reach Mushroom’s attacker');
  }
  if (scenarioDetails !== undefined) {
    const retreatX = Number(scenarioDetails);
    const after = await playerAction('observe');
    assert.ok(Number.isInteger(retreatX) && after.onGround && Math.floor(after.position.x) <= retreatX,
      'The companion interrupt did not move the player away from the creeper');
    await narrate('Result', 'Retreated from the creeper before trying to help the original Mushroom.');
    return;
  }
  if (process.env.MUSHROOM_EXPEDITION_DEFENSE_DISTANT === '1' || process.env.MUSHROOM_EXPEDITION_DEFENSE_EARLY === '1'
      || process.env.MUSHROOM_EXPEDITION_DEFENSE_CRITICAL === '1') {
    const firstStep = await playerAction('observe');
    assert.ok(firstStep.position.x >= start.position.x + 1,
      'The first interrupt stood still while the zombie was beside Mushroom');
    for (let attempt = 0; attempt < 20; attempt++) {
      const nearby = await playerAction('get_entities', { type: 'minecraft:zombie', radius: 24 });
      if (!nearby.entities.length) return;
      await setTimeout(250);
      await action('observe');
    }
    throw new Error('The player did not reach and kill the zombie during the defense');
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    await setTimeout(250);
    const observed = await playerAction('get_entities', { type: 'minecraft:spider', radius: 8 });
    if (!observed.entities.length) return;
  }
  throw new Error('The spider was still alive after the first companion interruption');
}

async function runReunion(start) {
  const saved = JSON.parse(await readFile(join(dirname(statusFile), 'reunion-start.json'), 'utf8'));
  assert.ok(/^[\da-f-]{36}$/i.test(saved.dog) && blockPosition(saved.lastSeen) && blockPosition(saved.bed));
  companion = saved.dog;
  const waitForDaylight = () => waitForDaylightRecovery(action, saved.bed, message => narrate('Decision', message, 15_000));
  await waitForDaylight();
  await reportStatus('reunion-daylight');
  await awaitNativeProof('native-reunion-daylight', companion, 'The server did not verify a safe daylight start');
  const inventory = await action('get_inventory');
  if (!inventory.slots.some(stack => stack.id.endsWith('_sword'))) {
    await gatherStarterTools(await action('observe'), { combatOnly: true });
  }
  assert.ok(await forageExpeditionMeal(action, { toward: saved.lastSeen, minimum: 2 }),
    'Could not earn a meal to bring to the original Mushroom');
  await waitForDaylight();
  await narrate('Objective', 'Return to the last sighting with a meal reserved for Mushroom.');
  const dog = await regroupExpeditionCompanion(action, saved.dog, saved.lastSeen);
  assert.ok(await feedMushroom(saved.dog, dog.pos.map(Math.floor), 24), 'The original dog did not accept an earned meal');
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'reunion_fed', dog: saved.dog,
    lastSeen: saved.lastSeen, beforeHealth: dog.health, startedAt: start.gameTime }));
  await narrate('Result', 'Reunited with the original Mushroom and fed him.');
}

async function runExpedition(start, stage, kit) {
  let continued;
  const takeover = stage === 'expedition' && launchOwner && createSurvivalSupervisor(dirname(statusFile), async () =>
    await readFile(ownerFile, 'utf8') === launchOwner && await readFile(statusFile, 'utf8') === 'ready');
  for (;;) {
    try {
      return await playExpedition(start, stage, continued, takeover, kit);
    } catch (error) {
      const checkpoint = expeditionCheckpoint;
      if (!(error instanceof ExpeditionCompanionDeath)) {
        if (takeover && error instanceof ExpeditionStall && checkpoint) {
          const recovered = await takeover(playerAction, await playerAction('observe'), {
            objective: checkpoint.phase, reason: error.message, camp: checkpoint.camp,
          });
          if (recovered) {
            await narrate('Result', 'Supervisor verified an exit. Rules is resuming the current Survival job.');
            start = recovered;
            continued = checkpoint;
            continue;
          }
        }
        const next = await planFieldRecovery(error, checkpoint, stage);
        if (!next) throw error;
        ({ start, continued } = next);
        continue;
      }
      const fallen = checkpoint.dog;
      companion = undefined;
      companionEmergency = false;
      await narrate('Result', error.message);
      await narrate('Objective', 'Find a safe bed and sleep to meet a replacement Mushroom in this world.');
      const trace = await readFile(join(dirname(statusFile), 'actions.jsonl'), 'utf8');
      let replacement;
      try {
        replacement = await replaceFallenMushroom(action, craft, checkpoint, trace, {
          report: message => narrate('Decision', message), confirmReplacement,
        });
      } catch (recoveryError) {
        const next = await planFieldRecovery(recoveryError, checkpoint, stage);
        if (!next) throw recoveryError;
        ({ start, continued } = next);
        continue;
      }
      const player = await action('observe');
      checkpoint.dog = replacement.uuid;
      checkpoint.fedDog = false;
      checkpoint.gameTime = player.gameTime;
      delete checkpoint.lastDogMealAt;
      delete checkpoint.equipment;
      delete checkpoint.quarry;
      delete checkpoint.quarryLanding;
      delete checkpoint.returningAfterCare;
      delete checkpoint.careReturnTrail;
      delete checkpoint.reenterQuarry;
      companion = replacement.uuid;
      if (saveProgress) await writeCheckpoint(checkpoint);
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'companion_replacement_confirmed',
        fallen, dog: replacement.uuid, health: replacement.health, gameTime: player.gameTime }));
      await narrate('Result', 'Verified one living, owned replacement Mushroom. Continuing in the same world.');
      start = player;
      continued = checkpoint;
    }
  }
}

async function planFieldRecovery(error, checkpoint, stage) {
  if ((!sideTrip && stage !== 'expedition') || !checkpoint) return null;
  // Read the player directly. Companion defense may have interrupted the abandoned route.
  const start = await playerAction('observe');
  const next = retoolOverworldCheckpoint(error, checkpoint, start);
  if (!next) return null;
  const trace = await readFile(join(dirname(statusFile), 'actions.jsonl'), 'utf8');
  next.fieldRecovery.lastSight = lastCompanionSighting(trace, checkpoint.dog) ?? next.fieldRecovery.lastSight;
  const keepsCamp = next.phase === 'iron';
  companion = keepsCamp ? next.dog : undefined;
  companionEmergency = false;
  expeditionCheckpoint = next;
  await action('stop', { closeScreen: true });
  if (saveProgress) await writeCheckpoint(next);
  if (nativeStatus === 'resuming') await reportStatus('ready');
  const plan = next.fieldRecovery.smeltAtCamp ? 'Bring the earned ore home to smelt it with Mushroom nearby.'
    : keepsCamp ? 'Keep the earned camp and look for iron on fresh ground.' : 'Scout new ground and set up a field camp.';
  await narrate('Decision', `Change tactics in the same world: ${error.message}. ${plan}`);
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'field_recovery_started',
    dog: checkpoint.dog, ...next.fieldRecovery }));
  return { start, continued: next };
}

async function playExpedition(start, stage, continued, takeover, kit) {
  const full = stage === 'expedition';
  const findStronghold = stage === 'stronghold' || full;
  const huntBlazes = stage === 'nether-powder' || findStronghold;
  const powderNeeded = findStronghold ? STRONGHOLD_EYES : PORTAL_POWDER;
  const visitNether = stage === 'nether' || huntBlazes;
  const needsIron = stage === 'iron' || visitNether;
  const recentActions = () => readFile(join(dirname(statusFile), 'actions.jsonl'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const inventory = await action('get_inventory');
  const policyMode = process.env.MUSHROOM_EXPEDITION_POLICY ?? 'rules';
  const policy = await expeditionPolicy(policyMode, coachingFile, narrate, trialBrainKnobs);
  const fleetReview = full && policyMode === 'fleet-hybrid'
    ? await createFleetCampaign(dirname(statusFile), narrate) : null;
  const designHome = await expeditionHomeDesignRequests(dirname(statusFile), action);
  await replaceFile(join(dirname(statusFile), 'home-architect-condition.json'),
    JSON.stringify({ enabled: Boolean(designHome), policy: policyMode }));
  const handoffMarker = join(dirname(statusFile), 'campaign-stall-handoff.json');
  let lastHandoff;
  let nextHandoffCheck = 0;
  const reviewFleetBoundary = async player => {
    if (takeover && player?.inWorld && Date.now() >= nextHandoffCheck) {
      nextHandoffCheck = Date.now() + 2_000;
      const handoff = await readFile(handoffMarker, 'utf8').then(JSON.parse).catch(error => {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      });
      const location = handoff?.latest?.position;
      const here = [player.position.x, player.position.y, player.position.z];
      if (handoff?.status === 'escalated' && handoff.opened_at !== lastHandoff
          && Array.isArray(handoff.objective_stall_positions)
          && Math.abs(Date.now() / 1000 - handoff.opened_at) < 180
          && player.dimension === handoff.latest?.dimension
          && location?.length === 3 && location.every(Number.isFinite)
          && Math.hypot(...here.map((axis, index) => axis - location[index])) <= 5) {
        lastHandoff = handoff.opened_at;
        const recovered = await takeover(playerAction, player, {
          objective: handoff.objective ?? checkpoint.phase, reason: 'repeated local recovery without verified progress',
          camp: checkpoint.camp, observedFailures: handoff.objective_stall_positions,
        });
        if (recovered) {
          await narrate('Result', 'Supervisor verified an exit. Rules is resuming the current Survival job.');
          return true;
        }
        player = await action('observe');
      }
    }
    return fleetReview.reviewAtBoundary(action, player, checkpoint);
  };
  let nextHouseCheck = 0;
  const tryHouse = async gather => {
    if (!designHome || !checkpoint.camp?.table || (checkpoint.camp.door && !checkpoint.camp.home)
        || Date.now() < nextHouseCheck) return;
    nextHouseCheck = Date.now() + 45_000;
    try {
      const house = await buildStarterHouse(action, craft, checkpoint.camp,
        dirname(statusFile), { narrate, gather });
      if (house) {
        checkpoint.camp = house;
        if (saveProgress) await writeCheckpoint(checkpoint);
      }
    } catch (error) {
      if (error instanceof ExpeditionOwnerDeath || error instanceof ExpeditionCompanionDeath || error instanceof ObserverStop) throw error;
      await narrate('Design', `House work deferred: ${error.message.slice(0, 150)}`);
    }
  };
  const reviewFleetJob = async () => {
    await pauseBetweenObjectives(action);
    if (!fleetReview && !designHome) return;
    const pose = await action('observe');
    if (fleetReview && await reviewFleetBoundary(pose)) return;
    if (designHome && checkpoint.camp?.door) await designHome(await action('observe'), checkpoint.camp);
    if (['iron', 'nether', 'stronghold', 'end'].includes(checkpoint.phase)) await tryHouse(false);
  };
  policy.reportScouting = message => narrate('Scouting', message, 20_000);
  if (live) policy.waitForCoaching = waitForCoaching;
  const restored = !resume && process.env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST
    ? JSON.parse(await readFile(join(dirname(statusFile), 'restored-checkpoint.json'), 'utf8')) : null;
  let checkpoint;
  const saveFilledBucket = async () => {
    if (!campaignSaves || checkpoint.hasWaterBucket) return;
    const slots = (await action('get_inventory'))?.slots;
    if (!slots?.some(stack => stack.id === 'minecraft:water_bucket')) return;
    if (slots.some(stack => stack.id === 'minecraft:iron_pickaxe')) checkpoint.earnedIronPickaxe = true;
    checkpoint.hasWaterBucket = true;
    await action('observe');
    await writeCheckpoint(checkpoint);
  };
  const archivedRecovery = restored?.campaign?.recoveryDestination;
  if (continued) {
    checkpoint = continued;
  } else if (resume || archivedRecovery) {
    if (archivedRecovery) assert.ok(campaignSaves && blockPosition(archivedRecovery), 'Invalid archived recovery');
    checkpoint = archivedRecovery ? { ...restored.campaign, bridgeFingerprint }
      : JSON.parse(await readFile(checkpointFile, 'utf8'));
    assert.equal(checkpoint.stage, stage);
    assert.equal(checkpoint.owner, start.name);
    assert.equal(checkpoint.bridgeFingerprint, bridgeFingerprint, 'The recorded client is no longer listening');
    assert.ok(Number.isFinite(checkpoint.gameTime) && checkpoint.gameTime <= start.gameTime);
    assert.ok(['starter', 'provision', 'camp', 'adoption', 'stone', 'iron', 'nether'].includes(checkpoint.phase)
      || full && checkpoint.phase === 'portal-site'
      || huntBlazes && checkpoint.phase === 'nether-returned'
      || findStronghold && STRONGHOLD_PHASES.includes(checkpoint.phase)
      || full && END_PHASES.includes(checkpoint.phase));
    assert.ok(checkpoint.timberSite === undefined || blockPosition(checkpoint.timberSite), 'Invalid recorded timber site');
    if (checkpoint.phase === 'descend-stronghold') {
      assert.ok(blockPosition(checkpoint.surfaceFix), 'Invalid recorded Eye bearing fix');
    }
    const inEndCampaign = full && END_PHASES.includes(checkpoint.phase);
    if (inEndCampaign) {
      const expected = ['cross-end', 'end-return'].includes(checkpoint.phase) ? [OVERWORLD, END]
        : checkpoint.phase === 'home' ? [OVERWORLD] : [END];
      assert.ok(expected.includes(start.dimension), 'The End recovery requires the player in the recorded dimension');
      if (END_PHASES.indexOf(checkpoint.phase) >= END_PHASES.indexOf('end-surface')) {
        assert.ok(blockPosition(checkpoint.endCamp?.mat) && blockPosition(checkpoint.endCamp?.shelter),
          'Invalid recorded End camp');
      }
      assert.ok(checkpoint.endTrail === undefined || (Array.isArray(checkpoint.endTrail)
        && checkpoint.endTrail.length <= 64 && checkpoint.endTrail.every(blockPosition)), 'Invalid recorded End staircase');
    } else {
      assert.ok(start.dimension === OVERWORLD || checkpoint.phase === 'nether', 'Unexpected dimension before the Nether phase');
    }
    const handoffState = join(dirname(statusFile), 'live-handoff-safety');
    const worldTicks = () => readFile(handoffState, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    await reportStatus('resuming');
    if (live && await worldTicks() !== null) {
      for (let attempt = 0; attempt < 40 && await worldTicks() !== 'running'; attempt++) {
        await setTimeout(125);
      }
      assert.equal(await worldTicks(), 'running', 'The held world has not resumed ticking');
    }
    const starterItems = ['crafting_table', 'wooden_sword', 'wooden_pickaxe'];
    if (checkpoint.phase === 'provision'
      && starterItems.some(item => !inventory.slots.some(stack => stack.id === `minecraft:${item}`))) {
      if (Number(deathAtStart.trim().split(' ').at(-1)) > checkpoint.gameTime) {
        verifiedDeathSite(start, checkpoint);
        checkpoint.phase = 'starter';
        checkpoint.gameTime = start.gameTime;
        await writeCheckpoint(checkpoint);
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'rebuild_after_early_respawn' }));
      } else {
        await gatherStarterTools(start, { chooseTimberRoute: policy.chooseTimberRoute });
      }
    }
    if (checkpoint.phase !== 'starter' && checkpoint.phase !== 'provision') {
      const camp = checkpoint.camp;
      const site = camp?.door ? [camp.bed, camp.door, camp.entrance] : [camp?.bed, camp?.table];
      for (const pos of site) {
        assert.ok(blockPosition(pos), 'Invalid recorded camp');
      }
    }
    const maxRecordedStairs = MAX_IRON_QUARRY_STEPS + Number(checkpoint.quarryLanding === undefined);
    assert.ok(checkpoint.quarry === undefined
      || (Array.isArray(checkpoint.quarry) && checkpoint.quarry.length <= maxRecordedStairs && checkpoint.quarry.every(blockPosition)),
    'Invalid recorded quarry path');
    assert.ok(checkpoint.quarryLanding === undefined || blockPosition(checkpoint.quarryLanding), 'Invalid recorded landing');
    assert.ok(checkpoint.firstIronHome === undefined || checkpoint.firstIronHome === true, 'Invalid first iron return');
    assert.ok(checkpoint.returningAfterCare === undefined || checkpoint.returningAfterCare === true,
      'Invalid care return');
    assert.ok(checkpoint.careReturnTrail === undefined
      || (checkpoint.returningAfterCare && campTrail(checkpoint.careReturnTrail)), 'Invalid archived camp trail');
    assert.ok(checkpoint.exhaustedQuarries === undefined || (Array.isArray(checkpoint.exhaustedQuarries)
      && checkpoint.exhaustedQuarries.length <= 6 && checkpoint.exhaustedQuarries.every(attempt =>
        blockPosition(attempt?.entrance) && blockPosition(attempt?.blockedAt) && /^[\da-f]{64}$/.test(attempt.footing))),
    'Invalid recorded quarry attempts');
    assert.ok(checkpoint.recoveryDestination === undefined || blockPosition(checkpoint.recoveryDestination),
      'Invalid recorded recovery destination');
    assert.ok(checkpoint.dog === undefined || /^[\da-f-]{36}$/i.test(String(checkpoint.dog)), 'Invalid recorded dog UUID');
    assert.ok(checkpoint.lastDogMealAt === undefined || (Number.isInteger(checkpoint.lastDogMealAt)
      && checkpoint.lastDogMealAt >= 0 && checkpoint.lastDogMealAt <= start.gameTime), 'Invalid recorded meal time');
    assert.ok(checkpoint.equipment === undefined || (Array.isArray(checkpoint.equipment)
      && new Set(checkpoint.equipment).size === checkpoint.equipment.length
      && checkpoint.equipment.every(item => COMPANION_WEARABLES.includes(item))), 'Invalid recorded companion equipment');
    const newDeath = Number(deathAtStart.trim().split(' ').at(-1)) > checkpoint.gameTime;
    // If both died, recover the owner's nearby gear before travelling to sleep for a replacement.
    const fallen = full && newDeath && checkpoint.dog && await confirmedCompanionDeath(checkpoint.dog);
    companion = fallen ? undefined : checkpoint.dog;
    if (full || sideTrip) expeditionCheckpoint = checkpoint;
    await action('stop', { closeScreen: true });
    const missingGuide = !inventory.slots.some(stack => stack.id === 'mushroom_yorkie:field_guide');
    const equippedPhase = ['iron', 'portal-site', 'nether', 'nether-returned',
      'gather-eyes', 'arm-for-end', 'follow-eyes', 'descend-stronghold'].includes(checkpoint.phase);
    const lostQuarryKit = equippedPhase && newDeath
      && !inventory.slots.some(stack => stack.id === 'minecraft:stone_pickaxe')
      && !inventory.slots.some(stack => stack.id === 'minecraft:furnace');
    if ((checkpoint.phase === 'stone' || equippedPhase)
        && (checkpoint.recoveryDestination || missingGuide && (!checkpoint.recoveredWithoutGuide || newDeath) || lostQuarryKit)) {
      const destination = checkpoint.recoveryDestination ?? verifiedDeathSite(start, checkpoint);
      checkpoint.recoveryDestination = destination;
      await writeCheckpoint(checkpoint);
      const { x, y, z } = start.position;
      const longReturn = Math.hypot(destination[0] - x, destination[1] - y, destination[2] - z) > 32;
      const direct = longReturn && await daylightLoadoutIsVisible(action, start, destination);
      const provisionFirst = longReturn && !direct;
      const resumeAutoEat = provisionFirst && (await action('set_reflexes'))?.autoEat;
      if (resumeAutoEat) await action('set_reflexes', { autoEat: false });
      try {
        if (provisionFirst) {
          let player = await action('observe');
          if (await sleepNearby(action, player)) {
            await narrate('Result', 'Slept until dawn before looking for replacement tools and food.');
            player = await action('observe');
          }
          await narrate('Objective', 'Earn food for the player and Mushroom before returning from the respawn point.');
          if (!inventory.slots.some(stack => stack.id.endsWith('_sword'))) {
            const visited = [];
            const rejected = new Set();
            for (let retreat = 0; retreat < 10; retreat++) {
              if (!await retreatFromNearbyMob(action, player, visited, rejected)) break;
              player = await action('observe');
            }
            assert.ok(player.health >= 8 && !player.threats?.some(threat => threat.distance <= 3),
              'Could not reach safe ground to rebuild tools after respawn');
            await gatherStarterTools(player, { combatOnly: true, timberToward: destination });
          }
          let provision = await provisionDroppedLoadout(action, destination);
          if (provision === 'needs-recovery') {
            const current = await action('observe');
            if (current?.inWorld && !current.dead && isBedtime(current)) {
              await narrate('Decision', 'Regroup near cover until the route and food search are safe again.');
              const { x, y, z } = current.position;
              await waitForDaylightRecovery(action, [x, y, z].map(Math.floor), narrate.bind(null, 'Decision'));
              provision = await provisionDroppedLoadout(action, destination);
            }
          }
          if (provision === 'needs-recovery') {
            throw new ExpeditionLoadoutRecoveryBlocked('Could not secure food or a safe daylight route back to the dropped gear');
          }
          if (provision === 'packed') {
            await narrate('Result', 'Packed food for the player and reserved one portion for Mushroom.');
          } else {
            await narrate('Decision', 'The food search came up empty. Use the safe daylight to recover the dropped gear.');
          }
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'respawn_provisioning',
            destination, provision }));
        }
        await narrate('Objective', direct ? 'Recover the shield and guide while both are visible in daylight.'
          : 'Return to the recorded death site and collect the dropped gear.');
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'recover_dropped_loadout', destination, direct }));
        const recovered = await recoverDroppedLoadout(action, destination, {
          reserveMeal: provisionFirst, companionUuid: companion, direct,
          onCompanionFed: async () => {
            checkpoint.fedDog = true;
            checkpoint.lastDogMealAt = (await action('observe')).gameTime;
            await writeCheckpoint(checkpoint);
            await narrate('Result', 'Fed the injured original Mushroom before recovering the gear.');
          },
        });
        if (direct) await narrate('Result', 'Retrieved the dropped shield and equipped it.');
        checkpoint.recoveredWithoutGuide = recovered === 'companion';
        checkpoint.gameTime = (await action('observe')).gameTime;
        if (checkpoint.recoveredWithoutGuide) {
          await narrate('Result', 'Recovered the stone kit and spotted the original Mushroom alive.');
        }
      } finally {
        if (resumeAutoEat) {
          try {
            await packRecoveryMeal(action);
          } finally {
            await action('set_reflexes', { autoEat: true });
          }
        }
      }
      delete checkpoint.quarry;
      delete checkpoint.quarryLanding;
      delete checkpoint.reenterQuarry;
      delete checkpoint.recoveryDestination;
      await writeCheckpoint(checkpoint);
    }
    await reportStatus('ready');
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'controller_reattached', phase: checkpoint.phase }));
    if (fallen) throw new ExpeditionCompanionDeath(fallen);
  } else if (restored?.campaign) {
    const saved = restored.campaign;
    assert.ok(campaignSaves && saved.stage === stage && saved.owner === start.name
      && CAMPAIGN_SAVE_PHASES.includes(saved.phase) && (saved.phase !== 'nether' || visitNether)
      && saved.gameTime <= start.gameTime);
    checkpoint = { ...saved, bridgeFingerprint };
    companion = checkpoint.dog;
    savedCampaignMilestone = campaignMilestone(saved);
    campaignSavedAt = performance.now();
    await writeCheckpoint(checkpoint);
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'controller_restored_save', assisted: true,
      dog: checkpoint.dog, phase: checkpoint.phase }));
  } else if (restored?.provision) {
    assert.ok(start.dimension === OVERWORLD && blockPosition(restored.provision.timberSite),
      'Expected the archived timber site in the Overworld');
    checkpoint = { owner: start.name, gameTime: start.gameTime, bridgeFingerprint, stage,
      phase: restored.camp ? 'adoption' : 'provision',
      timberSite: restored.provision.timberSite };
    if (restored.camp) {
      assert.ok(blockPosition(restored.camp.bed) && blockPosition(restored.camp.table));
      checkpoint.camp = restored.camp;
    }
    if (saveProgress) await writeCheckpoint(checkpoint);
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'controller_restored_save', assisted: true,
      phase: checkpoint.phase }));
  } else if (restored) {
    assert.ok(needsIron && start.dimension === OVERWORLD && /^[\da-f-]{36}$/i.test(restored.dog));
    assert.ok(blockPosition(restored.camp?.bed) && blockPosition(restored.camp?.table));
    checkpoint = { owner: start.name, gameTime: start.gameTime, bridgeFingerprint, stage, phase: 'iron',
      camp: restored.camp, dog: restored.dog, fedDog: false };
    if (restored.lastDogMealAt !== undefined) {
      assert.ok(Number.isInteger(restored.lastDogMealAt) && restored.lastDogMealAt >= 0
        && restored.lastDogMealAt <= start.gameTime, 'Invalid archived companion meal time');
      Object.assign(checkpoint, { lastDogMealAt: restored.lastDogMealAt, fedDog: true });
    }
    if (restored.ironProgress) {
      const { quarry, quarryLanding, lastDogMealAt, returningAfterCare, careReturnTrail, reenterQuarry } = restored.ironProgress;
      assert.ok(Number.isInteger(lastDogMealAt) && lastDogMealAt >= 0 && lastDogMealAt <= start.gameTime,
        'Invalid archived companion meal time');
      if (returningAfterCare === true) {
        assert.ok(campTrail(careReturnTrail), 'Invalid archived camp trail');
        Object.assign(checkpoint, { returningAfterCare, careReturnTrail });
      } else {
        assert.ok(Array.isArray(quarry) && quarry.length > 0 && quarry.length <= MAX_IRON_QUARRY_STEPS && quarry.every(blockPosition)
          && blockPosition(quarryLanding), 'Invalid archived quarry route');
        Object.assign(checkpoint, { quarry, quarryLanding });
        if (reenterQuarry === true) checkpoint.reenterQuarry = true;
      }
      Object.assign(checkpoint, { lastDogMealAt, fedDog: true });
    }
    companion = checkpoint.dog;
    if (saveProgress) await writeCheckpoint(checkpoint);
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'controller_restored_save', assisted: true,
      dog: checkpoint.dog, phase: checkpoint.phase }));
  } else {
    assertFreshInventory(inventory.slots, kit);
    checkpoint = { owner: start.name, gameTime: start.gameTime, bridgeFingerprint, stage, phase: 'starter' };
    if (saveProgress) await writeCheckpoint(checkpoint);
  }
  if (full || sideTrip) expeditionCheckpoint = checkpoint;
  if (checkpoint.fieldRecovery) {
    configureExploration({
      seed: process.env.MUSHROOM_EXPEDITION_SEED ?? '1',
      attempt: rewindAttempt + checkpoint.fieldRecovery.attempts,
      failedZones: [...persistedFailedZones, ...checkpoint.fieldRecovery.failedZones],
    });
  }
  const productiveQuarry = checkpoint.productiveQuarry;
  assert.ok(checkpoint.portalSite === undefined || (full && blockPosition(checkpoint.portalSite)),
    'Invalid recorded portal site');
  assert.ok(checkpoint.phase !== 'portal-site' || (full && blockPosition(checkpoint.portalSite)),
    'Invalid archived portal landing');
  assert.ok(checkpoint.earlyPortalOpening === undefined
    || (full && blockPosition(checkpoint.portalSite) && blockPosition(checkpoint.earlyPortalOpening)),
  'Invalid archived ruined portal opening');
  assert.ok(checkpoint.timberTrail === undefined || campTrail(checkpoint.timberTrail), 'Invalid recorded timber trail');
  assert.ok(checkpoint.scentBearings === undefined || (checkpoint.scentBearings
    && Object.entries(checkpoint.scentBearings).every(([kind, position]) =>
      ['portal', 'village'].includes(kind) && blockPosition(position))), 'Invalid recorded scent bearings');
  const recordEquipped = async item => {
    checkpoint.equipment ??= [];
    checkpoint.equipment.push(item);
    if (saveProgress) await writeCheckpoint(checkpoint);
  };
  assert.ok(productiveQuarry === undefined || (Array.isArray(productiveQuarry.stairs)
    && productiveQuarry.stairs.length > 0 && productiveQuarry.stairs.length <= MAX_IRON_QUARRY_STEPS
    && productiveQuarry.stairs.every(blockPosition) && blockPosition(productiveQuarry.landing)
    && campTrail(productiveQuarry.trail)
    && String(productiveQuarry.trail.at(-1)) === String(productiveQuarry.stairs[0])), 'Invalid productive quarry route');
  await action('set_reflexes', { chargeRanged: false });
  if (checkpoint.phase === 'starter') {
    if (checkpoint.fieldRecovery) {
      companion = undefined;
      const { attempts, lastSight } = checkpoint.fieldRecovery;
      let player = await action('observe');
      if (player.inWater) {
        const openWaterYaw = (attempts * 137.508) % 360 - 180;
        await narrate('Decision', 'Swim along a steady bearing and keep checking for a shore.');
        if (!await swimToDryGround(action, player, false, lastSight?.map(Math.floor), { openWaterYaw })) {
          throw new ExpeditionStall('The current swimming route did not reach a shore');
        }
        player = await action('observe');
      }
      if (player.onGround && !player.threats?.some(threat => threat.distance <= 8)) {
        const { x, y, z } = player.position;
        const nearbySighting = lastSight && Math.hypot(lastSight[0] - x, lastSight[2] - z) <= 32
          && Math.abs(lastSight[1] - y) <= 6 ? lastSight.map(Math.floor) : undefined;
        await stepOut(action, player, [[x, y, z].map(Math.floor)], nearbySighting, 'surface');
        player = await action('observe');
      }
      start = player;
    }
    await narrate('Objective', 'Collect wood and make the starter tools.');
    await gatherStarterTools(start, { chooseTimberRoute: policy.chooseTimberRoute });
    if (checkpoint.fieldRecovery && start.food <= 12) {
      await narrate('Objective', 'Find food nearby before taking another long route.');
      await forageExpeditionMeal(action, { minimum: 2 });
    }
    const { x, y, z } = (await action('observe')).position;
    checkpoint.timberSite = [x, y, z].map(Math.floor);
    // Take the bed materials before leaving the timber area for sheep.
    const bedPlanks = 3;
    if (!await ensurePlanks(action, craft, bedPlanks, undefined, { camp: checkpoint.timberSite })) {
      const grove = observedTimberAnchor(await recentActions(), checkpoint.timberSite);
      await narrate('Decision', grove
        ? 'The first tree is spent. Return toward the timber seen while scouting before looking for wool.'
        : 'The first tree is spent. Find more timber before looking for wool.');
      await collectStarterLogs(action, await action('observe'), grove, policy.chooseTimberRoute, bedPlanks);
      await ensurePlanks(action, craft, bedPlanks);
      const { x, y, z } = (await action('observe')).position;
      checkpoint.timberSite = [x, y, z].map(Math.floor);
    }
    if (needsIron) {
      const stock = await action('get_inventory');
      const sticks = stock.slots.filter(stack => stack.id === 'minecraft:stick')
        .reduce((total, stack) => total + stack.count, 0);
      if (sticks < 4 && await ensurePlanks(action, craft, 5, undefined, { camp: checkpoint.timberSite })) {
        await craft('minecraft:stick', 4);
        await narrate('Result', 'Packed extra sticks for stone pickaxes before leaving the trees.');
      }
    }
    checkpoint.phase = 'provision';
    if (saveProgress) await writeCheckpoint(checkpoint);
  }
  // qQlEmT: save Mushroom's first meal as soon as we gather wool. The scout can still eat when hungry.
  if (['provision', 'camp', 'adoption'].includes(checkpoint.phase)) {
    await withCompanionMealReserved(action, async () => {
      const prepareCampForAdoption = observedTrail => prepareAdoptionCamp(action, craft, descendFromCanopy, {
        ...policy, observedTrail, timberSite: checkpoint.timberSite, prepareStoneKit: stage !== 'adoption',
        tendShelter: fleetReview && (player => fleetReview.reviewShelter(action, player, craft)),
        tendSupplies: async (player, inventory) => (fleetReview && await reviewFleetBoundary(player))
          || upgradeScoutingPickaxe(action, craft, player, inventory),
      });
      if (checkpoint.phase === 'provision') {
        await reviewFleetJob();
        await narrate('Objective', 'Find a sheltered bed, or gather wool to make one.');
        const observedTrail = resume ? groundedScoutingTrail(await recentActions()) : undefined;
        checkpoint.camp = await prepareCampForAdoption(observedTrail);
        if (checkpoint.timberSite) {
          const timberTrail = campOutboundTrail(await recentActions(), checkpoint.timberSite);
          if (timberTrail.length >= 2 && campTrail(timberTrail)) checkpoint.timberTrail = timberTrail;
        }
        checkpoint.phase = 'camp';
        if (saveProgress) await writeCheckpoint(checkpoint);
      }
      let sleepStarted = false;
      if (checkpoint.phase === 'camp') {
        await reviewFleetJob();
        sleepStarted = await tryRainyCampBed(action, checkpoint.camp.bed);
        if (sleepStarted) {
          await narrate('Decision', 'Sleeping through the storm before heading out for supplies.');
        } else if (checkpoint.camp.door) {
          // O8qNI9: use the daylight before sleep to find Mushroom's first meal.
          // i95i1h: bedtime comes no sooner for skipping work, and there's none to do behind the door.
          // Every stage gets the stone kit too once the meal is covered.
          await prepareShelteredCamp(action, craft, checkpoint.camp, policy);
        } else if (stage !== 'adoption') {
          await narrate('Objective', 'Use the daylight before bedtime to make stone tools.');
          await earnStoneKit(action, craft, checkpoint.camp, { ...policy, beforeNight: true, timberSite: checkpoint.timberSite });
        }
        checkpoint.phase = 'adoption';
        if (saveProgress) await writeCheckpoint(checkpoint);
      }
      if (checkpoint.phase === 'adoption') {
        if (!sleepStarted) await reviewFleetJob();
        const priorDog = checkpoint.fieldRecovery ? checkpoint.dog : undefined;
        await narrate('Objective', priorDog
          ? 'Search and use the new camp bed to reunite with Mushroom or meet an owned replacement.'
          : 'Sleep at camp, meet Mushroom, and feed him.');
        let fedAtBed = false;
        checkpoint.dog = await adoptAtNight(action, checkpoint.camp, craft, {
          priorDog, confirmReplacement, sleepStarted, shelterPolicy: policy, prepareStoneKit: stage !== 'adoption',
          housePlanks: designHome && checkpoint.camp.table && !priorDog ? starterHousePlanks() : 0,
          replaceFieldCamp: async camp => {
            await narrate('Decision', 'The field bed is gone. Find another bed before waiting for night.');
            const { bed, table, door, entrance } = await prepareCampForAdoption();
            Object.assign(camp, { bed, table, door, entrance });
            if (saveProgress) await writeCheckpoint(checkpoint);
          },
          // o3W8U9: offer the first meal while Mushroom is still on this side of the door.
          offerShelterMeal: async (...args) => { fedAtBed = await feedMushroom(...args); },
        });
        companion = checkpoint.dog;
        if (checkpoint.fieldRecovery) {
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'field_recovery_camp_reached',
            oldDog: priorDog, dog: companion, bed: checkpoint.camp.bed, attempts: checkpoint.fieldRecovery.attempts }));
        }
        checkpoint.fedDog = fedAtBed || await feedMushroom(checkpoint.dog, checkpoint.camp.bed,
          stage === 'adoption' ? 120 : 24, { firstMeal: true });
        if (checkpoint.fedDog) checkpoint.lastDogMealAt = (await action('observe')).gameTime;
        checkpoint.phase = 'stone';
        if (saveProgress && stage !== 'adoption') await writeCheckpoint(checkpoint);
        if (!checkpoint.fedDog) {
          if (stage === 'adoption') throw new Error('Could not feed the adopted dog at the camp');
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'mushroom_meal_pending', dog: checkpoint.dog }));
        }
      }
    });
  }
  if (stage !== 'adoption' && checkpoint.phase === 'stone') {
    await reviewFleetJob();
    if (checkpoint.fedDog === false) {
      if (await packCampTableForForage(action, checkpoint.camp)) {
        await narrate('Decision', 'Take the workbench along so we can make tools wherever we find food.');
      }
      const regroupTrail = companionRegroupTrail(await recentActions(), checkpoint.dog);
      const fed = await feedMushroom(checkpoint.dog, checkpoint.camp.bed, 24, { regroupTrail });
      if (fed) {
        checkpoint.fedDog = true;
        checkpoint.lastDogMealAt = (await action('observe')).gameTime;
        await narrate('Result', 'Regrouped with the original Mushroom and fed him before looking for stone.');
        if (saveProgress) await writeCheckpoint(checkpoint);
      }
    }
    if (checkpoint.fedDog && !checkpoint.campRecall) {
      await narrate('Objective', 'Practice asking Mushroom to stay and calling him back from safe ground at camp.');
      practicingCampRecall = true;
      const attempt = randomUUID();
      try {
        checkpoint.campRecall = await practiceCampRecall(action, checkpoint.dog, checkpoint.camp.bed, async step => {
          if (step === 'ready') await replaceFile(join(dirname(statusFile), 'camp-recall-request'), `${checkpoint.dog} ${attempt}`);
          await awaitNativeProof('native-camp-recall', `${attempt} ${step}`,
            `The original Mushroom did not demonstrate camp recall step ${step}`);
        });
      } finally {
        practicingCampRecall = false;
      }
      if (checkpoint.campRecall) {
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'camp_recall_verified', dog: checkpoint.dog }));
        await narrate('Result', 'The original Mushroom stayed put, then walked back to the player when called.');
        if (saveProgress) await writeCheckpoint(checkpoint);
      }
    }
    await narrate('Objective', 'Make a stone pickaxe and furnace near camp.');
    if (!checkpoint.camp.table) {
      await ensureCarriedWorkbench(action, craft);
      checkpoint.camp.table = await placeCampWorkbench(action, checkpoint.camp);
      if (saveProgress) await writeCheckpoint(checkpoint);
    }
    await earnStoneKit(action, craft, checkpoint.camp, { ...policy, timberSite: checkpoint.timberSite });
    await tryHouse(true);
    checkpoint.phase = 'iron';
    if (saveProgress && needsIron) await writeCheckpoint(checkpoint);
  }
  if (needsIron && checkpoint.phase === 'iron' && !checkpoint.portalCasting) {
    await reviewFleetJob();
    const orePolicy = { reserveIgnitionIron: visitNether,
      deferIronPickaxe: full && process.env.MUSHROOM_EXPEDITION_PORTAL_FIRST === '1' };
    if (checkpoint.fieldRecovery?.smeltAtCamp) {
      if (ironOreAlreadyEarned(await action('get_inventory'), orePolicy)) {
        const { bed } = checkpoint.camp;
        const trace = await recentActions();
        const savedQuarry = checkpoint.productiveQuarry;
        await returnToCampWithCompanion(action, checkpoint.dog, bed, campOutboundTrail(trace, bed), {
          report: message => narrate('Decision', message, 15_000),
          regroupTrail: companionRegroupTrail(trace, checkpoint.dog),
          quarryTrail: savedQuarry && [...savedQuarry.stairs, savedQuarry.landing],
        });
        await narrate('Result', 'Reached camp with the earned ore and the original Mushroom.');
      }
      delete checkpoint.fieldRecovery.smeltAtCamp;
      if (saveProgress) await writeCheckpoint(checkpoint);
    }
    if ((restored || resume) && !checkpoint.quarry?.length
        && await recallNearbySeatedCompanion(action, checkpoint.dog)) {
      await narrate('Result', 'Released the original Mushroom from his saved stay order before leaving camp.');
    }
    if (checkpoint.fedDog === false && !checkpoint.quarry?.length) {
      let player = await action('observe');
      if (await recoverUnderCover(action, player)) {
        await narrate('Result', 'Rested and recovered health under cover before trying to reach Mushroom.');
      }
      if (player?.health < 8) player = await action('observe');
      if (player?.onGround && !player.inWater) {
        if (!dogMealCount(await action('get_inventory')) && await packCampChestMeals(action, checkpoint.camp)) {
          await narrate('Result', 'Packed food from the visible shelter chest.');
          player = await action('observe');
        }
        await narrate('Objective', 'Offer the original Mushroom our food before leaving for iron.');
        checkpoint.fedDog = await feedMushroom(checkpoint.dog,
          [player.position.x, player.position.y, player.position.z].map(Math.floor), 24)
          || await feedMushroom(checkpoint.dog, checkpoint.camp.bed, 48);
        if (checkpoint.fedDog) {
          checkpoint.lastDogMealAt = (await action('observe')).gameTime;
          await narrate('Result', 'The original Mushroom ate one portion.');
          if (saveProgress) await writeCheckpoint(checkpoint);
        }
      }
    }
    policy.reserveCompanionMeal = true;
    const rewound = ['owner-death', 'gameplay-stall'].includes(process.env.MUSHROOM_EXPEDITION_RECOVERY_REASON);
    policy.scoutNewGround = (resume || rewound || checkpoint.fieldRecovery?.previousPhase === 'iron')
      && !checkpoint.quarry?.length;
    const saveIronPickaxe = async () => {
      if (!campaignSaves || checkpoint.earnedIronPickaxe) return;
      if (!(await action('get_inventory'))?.slots?.some(stack => stack.id === 'minecraft:iron_pickaxe')) return;
      checkpoint.earnedIronPickaxe = true;
      await action('observe');
      await writeCheckpoint(checkpoint);
    };
    await saveIronPickaxe();
    await saveFilledBucket();
    if (full) policy.fillCampBucket = async () => {
      await narrate('Result', 'Crafted the first bucket at camp from the iron already in hand.');
      if (await fillExpeditionBuckets(action, 1, { nearbyOnly: true })) await saveFilledBucket();
    };
    const packNearbyMeals = async () => {
      const before = dogMealCount(await action('get_inventory'));
      if (before >= 2) return;
      await forageExpeditionMeal(action, { nearbyCompanion: checkpoint.dog, minimum: 2 });
      const after = dogMealCount(await action('get_inventory'));
      if (after > before) await narrate('Result', `Packed nearby food. Carrying ${after} meal portions for the trip.`);
    };
    const prepareCampKit = () => withScentTargets([], async () => {
      if (await sleepNearby(action, await action('observe'))) {
        await narrate('Result', 'Slept until daylight before packing for the quarry.');
      }
      if (visitNether && COMPANION_WEARABLES.some(item => !checkpoint.equipment?.includes(item))) {
        const player = await action('observe');
        const [campX, campY, campZ] = checkpoint.camp.bed;
        if (player?.onGround && !player.inWater && player.health >= 16
            && !player.threats?.some(threat => threat.distance <= 12)
            && Math.hypot(player.position.x - campX - 0.5, player.position.y - campY,
              player.position.z - campZ - 0.5) <= 7) {
          const nearby = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 6 });
          if (nearby?.entities.some(dog => dog.uuid === checkpoint.dog && dog.health >= 9 && dog.distance <= 4.2)) {
            await equipCarriedCompanionGear(action, craft, checkpoint.dog, checkpoint.equipment ?? [], async item => {
              await recordEquipped(item);
              await narrate('Result', `Fitted ${item === COMPANION_WEARABLES[0] ? 'the harness' : 'the padded vest'} before leaving camp.`);
            });
          }
        }
      }
      const bed = await packFieldBed(action, craft, checkpoint.camp, checkpoint.dog);
      if (bed) {
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'field_bed_packed',
          bed, dog: checkpoint.dog, camp: checkpoint.camp.bed }));
        await narrate('Result', 'Made and packed a spare bed for sleeping away from camp.');
      }
      await packNearbyMeals();
    });
    let lastCompanionPosition;
    let reunionStairs = [...(checkpoint.quarry ?? [])];
    if (checkpoint.quarryLanding) reunionStairs.push(checkpoint.quarryLanding);
    let deferredDogMeal;
    let lastCheckedRetreat = 0;
    const regroup = async () => {
      const trail = companionRegroupTrail(await recentActions(), checkpoint.dog);
      const retreat = await recentCampRetreat(lastCheckedRetreat);
      const reachRetreatedDog = Boolean(retreat);
      const together = await regroupExpeditionCompanion(action, checkpoint.dog, lastCompanionPosition, trail,
        { quarryTrail: reunionStairs, reachRetreatedDog, chooseEscape: policy.chooseEscape });
      if (reachRetreatedDog && together.distance <= 1.8) lastCheckedRetreat = retreat;
      lastCompanionPosition = together.pos;
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'companion_regrouped',
        dog: together.uuid, position: together.pos, health: together.health, distance: together.distance }));
      await narrate('Result', 'The original Mushroom is nearby on reachable footing.');
    };
    policy.prepareQuarryCompanion = async options => {
      const dog = await wakeQuarryCompanion(action, checkpoint.dog, options);
      if (!dog) return false;
      lastCompanionPosition = dog.pos;
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'quarry_companion_woke',
        dog: dog.uuid, position: dog.pos, health: dog.health }));
      await narrate('Result', 'Woke the original Mushroom on the way out of the quarry.');
      return true;
    };
    let stationedAtQuarryEntrance = false;
    policy.stationCompanionAtQuarry = async entrance => {
      const owner = await action('observe');
      if (!owner?.inWorld || owner.dead || !owner.onGround || owner.inWater || owner.health < 14
          || (Number.isFinite(owner.timeOfDay) && owner.timeOfDay >= 10_500)
          || owner.threats?.some(threat => threat.distance <= 12)) return false;
      const nearby = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 8 });
      const dog = nearby?.entities.find(entity => entity.uuid === checkpoint.dog && entity.health >= 9);
      if (!dog || dog.sitting || dog.sleeping || dog.recentlyHurt || dog.distance > 4.2
          || Math.abs(dog.pos[1] - entrance[1]) > 2) return false;
      const view = await action('get_blocks', { center: entrance, size: [9, 9, 9], format: 'json' });
      const { x, y, z } = owner.position;
      const shelter = view?.cells && !view.stats?.unloadedChunks
        && shelterExitBeside(view.cells, [x, y, z].map(Math.floor));
      const stocked = dogMealCount(await action('get_inventory')) > 0;
      const coveredMat = stocked && shelter && await prepareShelteredCampMat(action, craft, owner, view.cells, shelter);
      const mat = coveredMat || (!view?.stats?.unloadedChunks && view?.cells.filter(cell => cell.b === MAT)
        .map(({ x, y, z }) => [x, y, z]).find(pos =>
          Math.hypot(pos[0] - dog.pos[0], pos[1] - dog.pos[1], pos[2] - dog.pos[2]) <= 3));
      if (await askCompanionToStay(action, checkpoint.dog, { mat: mat || undefined })
          || (mat && await askCompanionToStay(action, checkpoint.dog))) {
        stationedAtQuarryEntrance = true;
        await narrate('Decision', 'Asked Mushroom to wait on dry surface ground at the quarry entrance while mining.', 15_000);
        return true;
      }
      return false;
    };
    policy.releaseQuarryCompanion = async () => {
      if (!stationedAtQuarryEntrance) return false;
      const recalled = await recallNearbySeatedCompanion(action, checkpoint.dog);
      if (recalled) {
        await narrate('Decision', 'Recalled Mushroom at the quarry entrance.', 15_000);
      }
      if (recalled) stationedAtQuarryEntrance = false;
      return recalled;
    };
    policy.checkCompanion = async (player, canRegroup, inventory) => {
      const dogs = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 32 });
      const dog = dogs?.entities.find(entity => entity.uuid === checkpoint.dog);
      if (dog?.health > 0) lastCompanionPosition = dog.pos;
      if (stationedAtQuarryEntrance && !canRegroup) {
        if (!dog || dog.recentlyHurt || dog.health <= 8) {
          return 'care';
        }
        if (dog.sitting === true) return null;
      }
      if (canRegroup && stationedAtQuarryEntrance && dog?.sitting === true && !dog.sleeping && dog.distance <= 4.2) {
        await policy.releaseQuarryCompanion();
      }
      if (canRegroup && (!dog || dog.distance > 16 || Math.abs(dog.pos[1] - player.position.y) > 5)) {
        await narrate('Decision', 'Pause mining and regroup with the original Mushroom.');
        await regroup();
        return 'regrouped';
      }
      const mealInterval = dog?.sitting ? DOG_MEAL_INTERVAL * 2 : DOG_MEAL_INTERVAL;
      const mealDue = player.gameTime - (checkpoint.lastDogMealAt ?? checkpoint.gameTime) >= mealInterval;
      const canRetryMeal = quarryMealRetryAllowed(player, dog, inventory, deferredDogMeal);
      if (dog?.health > 0 && (dog.health <= 8 || (mealDue && canRetryMeal))) return 'care';
      return null;
    };
    policy.campCompanionCanWait = async player => {
      const nearby = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 12 });
      return nearby?.entities.some(dog => dog.uuid === checkpoint.dog && dog.health > 8 && dog.distance <= 12
        && !dog.recentlyHurt && Math.abs(dog.pos[1] - player.position.y) <= 4);
    };
    const regroupForCare = async player => {
      const nearby = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 32 });
      const dog = nearby?.entities.find(entity => entity.uuid === checkpoint.dog && entity.health > 0);
      if (dog) lastCompanionPosition = dog.pos;
      if (await joinCompanionOnForagingFooting(action, player, dog)) {
        await narrate('Decision', 'Step down to Mushroom’s dry footing before searching for food.', 10_000);
        return true;
      }
      if (dog?.distance <= 10 && Math.abs(dog.pos[1] - player.position.y) <= 4) return false;
      if (await waitForForagingCompanion(action, player, dog)) {
        await narrate('Decision', 'Mushroom caught up while the player waited on dry ground.', 15_000);
        return false;
      }
      await narrate('Decision', 'Mushroom is too far away to forage together. Regrouping before searching for food.', 10_000);
      await regroup();
      return true;
    };
    const companionForage = {
      companionUuid: checkpoint.dog,
      regroup: regroupForCare,
      restUntilDaylight: async () => {
        await narrate('Decision', 'It is night and Mushroom keeps falling behind. Seeking cover until daylight.');
        await waitForDaylightRecovery(action, checkpoint.camp.bed, message => narrate('Decision', message), {
          foragingCompanion: checkpoint.dog,
        });
      },
    };
    const beginCareReturn = async (quarryEntrance, inQuarry) => {
      checkpoint.returningAfterCare = true;
      if (quarryEntrance) {
        const trail = campOutboundTrail(await recentActions(), checkpoint.camp.bed, {
          through: quarryEntrance, continuePast: !inQuarry,
        });
        if (trail.length && campTrail(trail)) checkpoint.careReturnTrail = trail;
      }
    };
    policy.tendCompanion = async ({ inQuarry = false, quarryEntrance } = {}) => {
      if (inQuarry) {
        await narrate('Objective', 'Offer Mushroom a carried meal at the quarry landing.');
      } else {
        await narrate('Objective', 'Pause the iron search and feed the original Mushroom.');
        await regroupForCare(await action('observe'));
        const mealOutcome = await prepareQuarryCareMeal(action, companionForage, checkpoint.fedDog, checkpoint.camp.bed);
        if (mealOutcome === 'camp') {
          await beginCareReturn(quarryEntrance, false);
          if (saveProgress) await writeCheckpoint(checkpoint);
          await narrate('Decision', 'Return to the camp bed with Mushroom before looking for more food.');
          return true;
        }
        const retryAt = mealOutcome;
        if (retryAt !== undefined) {
          const { x, z } = (await action('observe')).position;
          deferredDogMeal = { x, z, retryAt };
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'quarry_dog_meal_deferred', dog: checkpoint.dog, retryAt }));
          await narrate('Decision', 'No food turned up nearby. Mushroom is safe, so I’ll try again after we move on.');
          return 'deferred';
        }
      }
      const offerMeal = async () => {
        const player = await action('observe');
        const position = [player.position.x, player.position.y, player.position.z].map(Math.floor);
        return feedMushroom(checkpoint.dog, position, inQuarry ? 6 : 30, { inPlace: inQuarry });
      };
      let fed = await offerMeal();
      if (inQuarry && !fed) return undefined;
      if (!fed) {
        const player = await action('observe');
        if (player?.inWorld && !player.dead && player.health >= 8 && dogMealCount(await action('get_inventory'))) {
          await narrate('Decision', 'Mushroom moved during feeding. Regroup before trying the same meal again.');
          await regroup();
          fed = await offerMeal();
        }
      }
      assert.ok(fed, 'Could not feed the original dog before returning to the quarry');
      checkpoint.fedDog = true;
      const afterMeal = await action('observe');
      checkpoint.lastDogMealAt = afterMeal.gameTime;
      deferredDogMeal = undefined;
      const dogs = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 24 });
      const dog = dogs?.entities.find(entity => entity.uuid === checkpoint.dog);
      const returnToCamp = quarryMealNeedsCamp(afterMeal, dog, { fieldWork: full });
      if (returnToCamp) await beginCareReturn(quarryEntrance, inQuarry);
      if (saveProgress) await writeCheckpoint(checkpoint);
      await narrate('Result', 'The original Mushroom ate one portion.'
        + (returnToCamp ? ' Returning to camp.' : ' Continuing from here.'));
      return returnToCamp;
    };
    policy.returnAfterCare = async () => {
      const bed = checkpoint.camp.bed;
      const trace = await recentActions();
      const trail = checkpoint.careReturnTrail ?? campOutboundTrail(trace, bed);
      await narrate('Objective', checkpoint.careReturnTrail?.length
        ? 'Follow the recorded surface route to camp with the original Mushroom.'
        : 'Get the original Mushroom safely back to camp before looking for more iron.');
      const { owner, dog } = await returnToCampWithCompanion(action, checkpoint.dog, bed, trail, {
        report: message => narrate('Decision', message, 15_000),
        regroupTrail: companionRegroupTrail(trace, checkpoint.dog),
      });
      delete checkpoint.returningAfterCare;
      delete checkpoint.careReturnTrail;
      if (saveProgress) await writeCheckpoint(checkpoint);
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'companion_care_return',
        dog: dog.uuid, dogHealth: dog.health, dogPosition: dog.pos, player: owner.position, camp: bed }));
      await narrate('Result', 'The player and the original living Mushroom reached the camp bed.');
      await prepareCampKit();
    };
    const restockWood = planks => restockQuarryWood(action, craft, {
      bed: checkpoint.camp.bed, dog: checkpoint.dog, timberSite: checkpoint.timberSite, planks,
      timberTrail: checkpoint.timberTrail,
      readTrace: recentActions, report: message => narrate('Decision', message, 15_000),
    });
    if (checkpoint.timberSite) {
      policy.restockIronWood = async planks => {
        const bed = checkpoint.camp.bed;
        const trace = await recentActions();
        await narrate('Objective', 'Bring Mushroom to camp and gather wood for the iron gear.');
        await returnToCampWithCompanion(action, checkpoint.dog, bed, campOutboundTrail(trace, bed), {
          report: message => narrate('Decision', message, 15_000),
          regroupTrail: companionRegroupTrail(trace, checkpoint.dog),
        });
        await restockWood(planks);
      };
    }
    const [bedX, bedY, bedZ] = checkpoint.camp.bed;
    const timberIsClose = checkpoint.timberSite
      && Math.hypot(...checkpoint.timberSite.map((axis, index) => axis - checkpoint.camp.bed[index])) <= 32;
    const canPackFieldWorkbench = player => visitNether && timberIsClose && player?.onGround && !player.inWater
      && player.health >= 16 && player.timeOfDay < 8_500
      && Math.hypot(player.position.x - bedX, player.position.y - bedY, player.position.z - bedZ) <= 12
      && !player.threats?.some(threat => threat.distance <= 12);
    policy.returnForIronPickaxe = async entrance => {
      const bed = checkpoint.camp.bed;
      const trace = await recentActions();
      const trail = campOutboundTrail(trace, bed, { through: entrance });
      await narrate('Objective', 'Bring the earned iron back to the camp workbench with Mushroom.');
      const arrived = await returnToCampWithCompanion(action, checkpoint.dog, bed, trail, {
        report: message => narrate('Decision', message, 15_000),
        regroupTrail: companionRegroupTrail(trace, checkpoint.dog),
        optionalDestination: true,
      });
      if (arrived) {
        await narrate('Result', 'Reached the camp workbench with the earned iron and the original Mushroom.');
      }
    };
    policy.returnForTools = async (planks, quarryTrail) => {
      const bed = checkpoint.camp.bed;
      const trace = await recentActions();
      await narrate('Objective', 'Return to the camp workbench with Mushroom for a replacement pickaxe.');
      await returnToCampWithCompanion(action, checkpoint.dog, bed, campOutboundTrail(trace, bed), {
        report: message => narrate('Decision', message, 15_000),
        regroupTrail: companionRegroupTrail(trace, checkpoint.dog),
        quarryTrail,
      });
      const packFieldWood = canPackFieldWorkbench(await action('observe'))
        && !(await action('get_inventory')).slots.some(stack => stack.id === 'minecraft:crafting_table');
      const table = checkpoint.camp.table;
      const workbench = table && await action('get_blocks', { center: table, size: [1, 1, 1], format: 'json' });
      const missingWorkbench = !workbench?.cells?.some(block => block.b === 'minecraft:crafting_table');
      await restockWood(planks + (packFieldWood || missingWorkbench ? 4 : 0));
    };
    const packFieldWorkbench = pos => packStarterTable(pos, { required: false });
    if (visitNether) policy.packFieldWorkbench = packFieldWorkbench;
    if (saveProgress) {
      policy.resumeQuarry = checkpoint.quarry;
      policy.resumeQuarryLanding = checkpoint.quarryLanding;
      policy.reenterQuarry = checkpoint.reenterQuarry === true;
      policy.exhaustedQuarries = checkpoint.exhaustedQuarries;
      policy.saveExhaustedQuarries = async attempts => {
        checkpoint.exhaustedQuarries = attempts;
        await writeCheckpoint(checkpoint);
      };
    }
    policy.saveQuarry = async (stairs, landing, reenter = false) => {
      if (stairs.length) reunionStairs = landing ? [...stairs, landing] : [...stairs];
      if (saveProgress) {
        checkpoint.quarry = stairs;
        checkpoint.quarryLanding = landing;
        if (reenter) checkpoint.reenterQuarry = true;
        else delete checkpoint.reenterQuarry;
        await writeCheckpoint(checkpoint);
      }
    };
    policy.productiveQuarry = productiveQuarry;
    policy.approachProductiveQuarry = async route => {
      const entrance = route.stairs[0];
      await narrate('Objective', 'Use the shield and the known dry route to return to the quarry that yielded iron.');
      const trace = await recentActions();
      const arrived = await returnToCampWithCompanion(action, checkpoint.dog, entrance, [...route.trail].reverse(), {
        report: message => narrate('Decision', message, 15_000),
        regroupTrail: companionRegroupTrail(trace, checkpoint.dog),
        optionalDestination: true,
      });
      if (!arrived || dogMealCount(await action('get_inventory')) < 1) return false;
      await narrate('Result', 'Reached the productive quarry entrance with the original Mushroom.');
      return true;
    };
    policy.forgetProductiveQuarry = async () => {
      delete checkpoint.productiveQuarry;
      if (saveProgress) await writeCheckpoint(checkpoint);
    };
    // Short iron scenarios verify the camp round trip. A full Survival
    // campaign can work near the vein and return when care or supplies require it.
    if (!full && !checkpoint.firstIronHome) {
      policy.bringFirstIronHome = async route => {
        await narrate('Objective', 'Bring the first mined iron back to camp with Mushroom.');
        await packNearbyMeals();
        const trace = await recentActions();
        const bed = checkpoint.camp.bed;
        const trail = campOutboundTrail(trace, bed, { beforeIron: true });
        const { owner, dog } = await returnToCampWithCompanion(action, checkpoint.dog, bed, trail, {
          report: message => narrate('Decision', message, 15_000),
          regroupTrail: companionRegroupTrail(trace, checkpoint.dog),
        });
        const stock = await action('get_inventory');
        const rawIron = stock.slots.filter(stack => stack.id === 'minecraft:raw_iron')
          .reduce((total, stack) => total + stack.count, 0);
        assert.ok(rawIron > 0, 'The first raw iron must still be in the player inventory at camp');
        checkpoint.firstIronHome = true;
        if (route) {
          const trailToEntrance = campOutboundTrail(trace, bed, { beforeIron: true, through: route.stairs[0] });
          if (trailToEntrance.length) checkpoint.productiveQuarry = { ...route, trail: trailToEntrance };
        }
        if (saveProgress) await writeCheckpoint(checkpoint);
        if (campaignSaves) await requestCampaignView('04-first-iron-back-at-camp');
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'first_iron_home',
          rawIron, dog: checkpoint.dog, dogHealth: dog.health, dogPosition: dog.pos,
          player: owner.position, camp: checkpoint.camp.bed, gameTime: owner.gameTime }));
        await narrate('Result', 'Returned to the bed with the first raw iron and the original living Mushroom.');
        await prepareCampKit();
        return checkpoint.productiveQuarry;
      };
    }
    const restoreAutoEat = (await action('set_reflexes'))?.autoEat;
    if (restoreAutoEat) await action('set_reflexes', { autoEat: false });
    try {
      if (!checkpoint.returningAfterCare && !checkpoint.quarry?.length
          && !ironOreAlreadyEarned(await action('get_inventory'), orePolicy)) {
        let companionStatus = await policy.checkCompanion(await action('observe'), true);
        if (companionStatus === 'care' && dogMealCount(await action('get_inventory')) >= 2) {
          if (await policy.tendCompanion() === true) await policy.returnAfterCare();
          companionStatus = null;
        }
        if (await craftCampIronPickaxe(action, craft, checkpoint.camp, await action('observe'),
          await action('get_inventory'), policy.campCompanionCanWait, undefined, orePolicy)) {
          await narrate('Result', 'Crafted an iron pickaxe at camp from the ore we brought back.');
          await saveIronPickaxe();
        }
        const quarryKit = await prepareQuarryCraftingAtCamp(action, craft, checkpoint.camp,
          checkpoint.timberSite ? restockWood : undefined,
          { preferPortable: canPackFieldWorkbench(await action('observe')),
            packWorkbench: visitNether ? packFieldWorkbench : undefined });
        if (quarryKit === 'portable') {
          await narrate('Result', 'The player has a portable table and sticks for a replacement pickaxe.');
        } else if (quarryKit === 'camp') {
          await narrate('Result', 'The player has spare sticks and a workbench at camp for a replacement pickaxe.');
        }
        const preMineStock = await action('get_inventory');
        if (!preMineStock?.slots?.some(stack => stack.id === 'minecraft:shield')) {
          const carriedPlanks = (preMineStock?.slots ?? []).filter(stack => stack.id?.endsWith('_planks'))
            .reduce((total, stack) => total + stack.count, 0);
          if (carriedPlanks < 6) {
            await ensurePlanks(action, craft, 6, undefined, { camp: checkpoint.camp.bed }).catch(() => false);
          }
        }
        await prepareCampKit();
        const miner = await action('observe');
        const minimum = (miner.health >= 16 && miner.food >= 18 ? 1 : 2)
          + Number(companionStatus === 'care');
        if (dogMealCount(await action('get_inventory')) < minimum) {
          await narrate('Objective', 'Gather food for the quarry and reserve a portion for Mushroom.');
          const stocked = await stockQuarryProvisions(action, {
            ...companionForage, toward: checkpoint.camp.bed, shelter: checkpoint.camp, minimum,
          },
            message => narrate('Decision', message));
          if (!stocked) {
            const afterForage = await action('observe');
            const carriedMeals = dogMealCount(await action('get_inventory'));
            if (afterForage?.health >= 10 && afterForage?.food >= 10 && (checkpoint.fedDog || carriedMeals >= 1)) {
              await narrate('Decision', 'No extra livestock nearby; proceeding carefully to mine iron with current rations.');
            } else {
              throw new ExpeditionStall('Could not stock provisions before mining');
            }
          }
        }
        let stoneKit = await action('get_inventory');
        if (usableQuarryPickaxe(stoneKit) && !stoneKit.slots.some(stack => stack.id === 'minecraft:furnace')
            && await recoverNearbyQuarryFurnace(action)) {
          await narrate('Result', 'Packed the existing furnace near the quarry.');
          stoneKit = await action('get_inventory');
        }
        if (!usableQuarryPickaxe(stoneKit) || !stoneKit.slots.some(stack => stack.id === 'minecraft:furnace')) {
          await narrate('Objective', 'Replace missing quarry equipment before looking for iron.');
          const campTable = checkpoint.camp.table;
          const workbench = campTable && await action('get_blocks', { center: campTable, size: [1, 1, 1], format: 'json' });
          let table = workbench?.cells?.some(block => block.b === 'minecraft:crafting_table') ? campTable : undefined;
          const carriedTable = stoneKit.slots.some(stack => stack.id === 'minecraft:crafting_table');
          if (carriedTable) {
            table = await placeBeside(action, 'minecraft:crafting_table');
          } else if (table) {
            const { position } = await action('observe');
            if (Math.hypot(position.x - table[0], position.y - table[1], position.z - table[2]) > 4) {
              const bed = checkpoint.camp.bed;
              const trace = await recentActions();
              await narrate('Objective', 'Return to camp with Mushroom to use the workbench.');
              await returnToCampWithCompanion(action, checkpoint.dog, bed, campOutboundTrail(trace, bed), {
                report: message => narrate('Decision', message, 15_000),
                regroupTrail: companionRegroupTrail(trace, checkpoint.dog),
              });
            }
          }
          if (!table) {
            await ensurePlanks(action, craft, 4);
            await craft('minecraft:crafting_table', 1);
            table = await placeBeside(action, 'minecraft:crafting_table');
          }
          await earnStoneKit(action, craft, { table, bed: checkpoint.camp.bed }, {
            forIron: true, chooseWork: policy.chooseWork, chooseEscape: policy.chooseEscape,
            chooseMiningTarget: policy.chooseMiningTarget,
          });
          await narrate('Result', 'Replaced the missing quarry equipment with Survival materials.');
        }
      }
      if (!checkpoint.quarry?.length && checkpoint.fedDog === false) await policy.tendCompanion();
      if (orePolicy.deferIronPickaxe && checkpoint.fedDog && !checkpoint.returningAfterCare
          && !checkpoint.quarry?.length && !ironOreAlreadyEarned(await action('get_inventory'), orePolicy)) {
        await narrate('Objective', 'Scout for a ruined portal with Mushroom before mining iron.');
        const ruin = await prepareNetherPortal(action, craft, checkpoint.camp, {
          companionUuid: checkpoint.dog, chooseRoute: policy.choosePortalScoutRoute, readPortalScent, ruinOnly: true,
          rememberedScent: checkpoint.scentBearings?.portal,
        });
        if (ruin) {
          await stageNetherPortal(action, checkpoint.dog, ruin.frame.landing);
          checkpoint.earlyPortalOpening = await lightNetherPortal(action, hold, ruin);
          checkpoint.portalSite = ruin.frame.landing;
          checkpoint.phase = 'portal-site';
          if (saveProgress) await writeCheckpoint(checkpoint);
          await narrate('Result', 'Verified the lit ruined portal and Mushroom on dry ground before mining iron.');
        }
      }
      if (checkpoint.phase === 'iron') {
        if (visitNether && !checkpoint.returningAfterCare && !checkpoint.quarry?.length) {
          const ingots = await craftLootedIron(action, craft, { packWorkbench: packFieldWorkbench });
          if (ingots) await narrate('Result', `Converted nuggets recovered while scouting into ${ingots} iron ${ingots === 1 ? 'ingot' : 'ingots'}.`);
        }
        if (!checkpoint.returningAfterCare) {
          if (policy.scoutNewGround) await policy.reportScouting('Leaving the previous quarry area to look for exposed iron.');
          await narrate('Objective', orePolicy.deferIronPickaxe ? 'Prepare the bucket, shield, and ignition for the Nether.'
            : 'Mine and smelt iron for a pickaxe, bucket, and shield.');
        }
        // An optional sword upgrade must not make a ready portal kit retrace camp.
        await earnIronKit(action, craft, checkpoint.camp,
          { ...policy, ...orePolicy, returningAfterCare: checkpoint.returningAfterCare,
            makeExpeditionSword: huntBlazes && !full });
        await saveIronPickaxe();
        await saveFilledBucket();
      }
    } finally {
      if (restoreAutoEat) {
        try {
          await packRecoveryMeal(action);
        } finally {
          await action('set_reflexes', { autoEat: true });
        }
      }
    }
  }
  if (checkpoint.fedDog === false) {
    await narrate('Objective', 'Find a meal for the original Mushroom.');
    await withCompanionMealReserved(action, async () => {
      const searchForMeal = () => forageExpeditionMeal(action, { toward: checkpoint.scentBearings?.village, dogWaiting: true });
      let earned = await searchForMeal();
      // njvrwl: a night search in a village full of hostile mobs and no animals spent its 96 steps in 150 s and
      // ended the run. A player sleeps or shelters until daylight, then hunts again.
      const nightfall = earned ? undefined : await action('observe');
      if (nightfall?.dimension === 'minecraft:overworld' && nightfall.timeOfDay >= 12_000 && checkpoint.camp?.bed) {
        await narrate('Decision', 'No food in the dark. Sheltering until daylight, then hunting for Mushroom.');
        await waitForDaylightRecovery(action, checkpoint.camp.bed, message => narrate('Decision', message, 15_000));
        earned = await searchForMeal();
      }
      assert.ok(earned, 'Could not earn a meal for the original dog');
      const player = await action('observe');
      const position = [player.position.x, player.position.y, player.position.z].map(Math.floor);
      assert.ok(await feedMushroom(checkpoint.dog, position), 'Could not feed the original dog before finishing');
    });
    checkpoint.fedDog = true;
    checkpoint.lastDogMealAt = (await action('observe')).gameTime;
    if (saveProgress) await writeCheckpoint(checkpoint);
  }
  const returnedFromNether = ['nether-returned', ...STRONGHOLD_PHASES, ...END_PHASES].includes(checkpoint.phase);
  if (visitNether && !returnedFromNether) {
    await reviewFleetJob();
    let savedCastingLayer = checkpoint.portalCasting?.prepared?.layer;
    const onCastingPrepared = campaignSaves && full && checkpoint.phase === 'iron' ? async (casting, visitCamp) => {
      const player = await action('observe');
      const stock = await action('get_inventory');
      const nearby = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 32 });
      const dog = nearby?.entities?.find(entity => entity.uuid === checkpoint.dog);
      const canFeed = dog?.health > 0 && dog.health <= 10.5 && stock?.slots && dogMealCount(stock);
      const canSleep = isBedtime(player) && stock?.slots?.some(stack => /^minecraft:\w+_bed$/.test(stack.id));
      if (!canFeed && !canSleep && casting.prepared.layer === savedCastingLayer) return;
      await visitCamp(async () => {
        const atCamp = await action('observe');
        const { x, y, z } = atCamp.position;
        if (canFeed && await feedMushroom(checkpoint.dog, [x, y, z].map(Math.floor), 12, { inPlace: true })) {
          checkpoint.lastDogMealAt = (await action('observe')).gameTime;
          await narrate('Result', 'Fed Mushroom on the dry bank before the next cast.');
        }
        const slept = canSleep && await sleepOnOverworldRoute(action, await action('observe'));
        if (slept) await narrate('Result', 'Used the field bed beside the mold and will resume casting in daylight.');
        if (!slept && casting.prepared.layer === savedCastingLayer) return;
        await action('observe');
        checkpoint.portalCasting = casting;
        if (await writeCheckpoint(checkpoint, { forceSave: true })) savedCastingLayer = casting.prepared.layer;
      });
    } : undefined;
    const preparePortal = async () => {
      if (checkpoint.earlyPortalOpening) {
        const opening = await action('get_blocks', { center: checkpoint.earlyPortalOpening, size: [1, 1, 1], format: 'json' });
        assert.ok(opening?.cells.some(block => block.b === 'minecraft:nether_portal'),
          'The recorded ruined portal is no longer lit');
        const ruin = await prepareNetherPortal(action, craft, checkpoint.camp, {
          companionUuid: checkpoint.dog, readPortalScent, ruinOnly: true,
        });
        assert.ok(ruin?.frame.lit, 'The repaired portal must still be lit before leaving for the fortress');
        return ruin;
      }
      if (!checkpoint.portalCasting) {
        let inventoryCheck = await action('get_inventory');
        if (!inventoryCheck?.slots) inventoryCheck = await action('get_inventory');
        const slots = inventoryCheck?.slots ?? [];
        if (!slots.some(stack => stack.id === 'minecraft:water_bucket')) {
          assert.ok(slots.some(stack => stack.id === 'minecraft:bucket'), 'The Nether kit needs one empty or filled bucket');
          await narrate('Objective', 'Fill one bucket before scouting for the Nether portal.');
          const filled = await fillExpeditionBuckets(action, 1, { nearbyOnly: true })
            || await fillExpeditionBuckets(action, 1);
          assert.ok(filled, 'Could not find safe water before scouting for the Nether portal');
          await withCompanion(action, OVERWORLD, checkpoint.dog);
        }
        await saveFilledBucket();
      }
      const preferNaturalCasting = full && Boolean(restored) && rewindAttempt % 2 === 0;
      if (preferNaturalCasting) await narrate('Decision', 'Scout for natural lava pools in daylight before searching for distant ruins.');
      return prepareNetherPortal(action, craft, checkpoint.camp, {
        companionUuid: checkpoint.dog,
        chooseRoute: policy.choosePortalScoutRoute,
        readPortalScent: full ? readPortalScent : undefined,
        rememberedScent: checkpoint.scentBearings?.portal,
        preferNaturalCasting,
        fieldShelter: full,
        portalCoach: full ? (fleetReview?.portalCoach ?? policy.portalCoach) : undefined,
        coachHandoff: full ? policy.coachHandoff : undefined,
        onScoutReplan: full ? async evidence => {
          const objective = evidence.strategy === 'search-lava' ? 'surface lava' : 'ruined portals';
          await narrate('Decision', `Search a new heading for ${objective} in the same world.`);
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_search_replanned', ...evidence }));
        } : undefined,
        casting: checkpoint.portalCasting,
        onCastingPrepared,
      });
    };
    if (full && checkpoint.phase === 'iron') {
      await narrate('Objective', 'Scout a dry Nether portal approach with Mushroom.');
      const { frame } = await preparePortal();
      await stageNetherPortal(action, checkpoint.dog, frame.landing);
      delete checkpoint.portalCasting;
      checkpoint.portalSite = frame.landing;
      checkpoint.phase = 'portal-site';
      if (saveProgress) await writeCheckpoint(checkpoint);
      await narrate('Result', 'Reached a dry portal landing together and have the materials to open the frame.');
    }
    if (checkpoint.phase !== 'nether') {
      await narrate('Objective', 'Equip Mushroom and pack the camp mat before crossing.');
      checkpoint.equipment ??= [];
      await prepareCompanionGear(action, craft, checkpoint.dog, checkpoint.equipment, recordEquipped);
    }
    const packForFortress = huntBlazes && start.dimension === OVERWORLD;
    if (packForFortress) {
      await narrate('Objective', 'Pack a bow, arrows, building blocks and meals for the fortress trip.');
      await prepareFortressCombatKit(action, craft, checkpoint.dog, async (kind, observation) => {
        console.log(JSON.stringify({ at: new Date().toISOString(), action: `fortress_kit_${kind}`, observation }));
        if (kind === 'packed') await narrate('Result', 'Packed ranged gear and meals for the player and Mushroom.');
      });
    }
    if (checkpoint.portalSite && (checkpoint.phase !== 'nether' || packForFortress)) {
      const trace = await recentActions();
      const site = checkpoint.portalSite;
      await returnToCampWithCompanion(action, checkpoint.dog, site, campOutboundTrail(trace, site), {
        report: message => narrate('Decision', message, 15_000),
        regroupTrail: companionRegroupTrail(trace, checkpoint.dog),
      });
    }
    if (start.dimension === OVERWORLD && (checkpoint.phase !== 'nether' || restored?.campaign?.phase === 'nether')) {
      await practiceStayAndRecall(action, checkpoint.dog);
    }
    checkpoint.phase = 'nether';
    if (saveProgress) await writeCheckpoint(checkpoint);
    await narrate('Objective', huntBlazes
      ? 'Find a fortress, shelter Mushroom, and earn blaze rods for the stronghold supply.'
      : 'Make a dry Nether round trip with Mushroom.');
    const work = huntBlazes ? async exit => {
      await bringBlazeRods(checkpoint.dog, exit, powderNeeded);
      if (findStronghold) {
        await gatherWarpedForestPearls(action, checkpoint.dog, STRONGHOLD_EYES, (kind, observation) => {
          console.log(JSON.stringify({ at: new Date().toISOString(), action: `nether_pearl_${kind}`, observation }));
        });
      }
    } : undefined;
    await netherRoundTrip(action, checkpoint.dog, hold, preparePortal, start.dimension, work);
    if (huntBlazes) {
      checkpoint.phase = 'nether-returned';
      if (saveProgress) await writeCheckpoint(checkpoint);
    }
  }
  if (huntBlazes && checkpoint.phase === 'nether-returned') {
    await narrate('Objective', 'Craft the portal supply of blaze powder back in the Overworld.');
    await craftBlazePowder(action, craft, powderNeeded);
    if (findStronghold) {
      checkpoint.phase = 'gather-eyes';
      if (saveProgress) await writeCheckpoint(checkpoint);
    }
  }
  if (findStronghold && checkpoint.phase === 'gather-eyes') {
    await narrate('Objective', 'Shelter Mushroom and earn the Eyes of Ender for scouting and the portal.');
    await earnEyes(checkpoint.dog, STRONGHOLD_EYES);
    checkpoint.phase = 'arm-for-end';
    if (saveProgress) await writeCheckpoint(checkpoint);
  }
  if (findStronghold && checkpoint.phase === 'arm-for-end') {
    await narrate('Objective', 'Earn a durable bow, ammunition, two water buckets and cooked rations for the End.');
    if (full) await prepareCompanionGear(action, craft, checkpoint.dog, checkpoint.equipment);
    await prepareEndCombatKit(action, craft, checkpoint.dog, reportEndKit);
    checkpoint.phase = 'follow-eyes';
    if (saveProgress) await writeCheckpoint(checkpoint);
  }
  if (findStronghold && checkpoint.phase === 'follow-eyes') {
    await narrate('Objective', 'Follow the earned Eyes of Ender to the stronghold with the original Mushroom.');
    const estimate = await followEyes(checkpoint.dog);
    const atSurface = await action('observe');
    checkpoint.surfaceFix = [estimate.x, atSurface.position.y, estimate.z].map(Math.floor);
    checkpoint.phase = 'descend-stronghold';
    if (saveProgress) await writeCheckpoint(checkpoint);
  }
  let ring;
  if (findStronghold && checkpoint.phase === 'descend-stronghold') {
    await narrate('Objective', 'Find a safe way down from the Eye bearings and lead Mushroom to the portal room.');
    await descendToStronghold(action, checkpoint.dog, checkpoint.surfaceFix, reportStrongholdEntry);
    ring = await findStrongholdPortalRoom(action, checkpoint.dog, reportStrongholdEntry, { surfaceFix: checkpoint.surfaceFix });
    if (full) {
      checkpoint.phase = 'cross-end';
      if (saveProgress) await writeCheckpoint(checkpoint);
    }
  }
  if (full) await finishExpeditionInEnd(checkpoint, ring);
}

async function finishExpeditionInEnd(checkpoint, observedRing) {
  const uuid = checkpoint.dog;
  const save = async () => {
    if (saveProgress) await writeCheckpoint(checkpoint);
  };
  const next = async phase => {
    checkpoint.phase = phase;
    await save();
  };
  if (checkpoint.phase === 'cross-end') {
    await narrate('Objective', 'Activate the generated End portal and bring the original Mushroom through.');
    if ((await action('observe')).dimension !== END) {
      const ring = observedRing ?? await findStrongholdPortalRoom(action, uuid, reportStrongholdEntry, { surfaceFix: checkpoint.surfaceFix });
      await crossEndPortal(action, craft, uuid, ring);
    }
    await next('end-camp');
  }
  if (checkpoint.phase === 'end-camp') {
    checkpoint.endCamp = await shelterAtEndArrival(action, uuid, reportEndCamp);
    await next('end-surface');
  }
  if (checkpoint.phase === 'end-surface') {
    checkpoint.endTrail ??= [];
    await reachEndIslandSurface(action, checkpoint.endCamp, reportEndCamp, checkpoint.endTrail, save);
    await next('end-crystals');
  }
  if (checkpoint.phase === 'end-crystals') {
    await narrate('Objective', 'Clear the generated crystals while Mushroom stays under cover.');
    const prior = resume
      ? readCrystalProgress(await readFile(join(dirname(statusFile), 'actions.jsonl'), 'utf8')) : undefined;
    const crystals = await clearGeneratedCrystals(action, uuid,
      entry => reportGeneratedCrystal(entry, checkpoint.endCamp.mat), { progress: prior, campShelter: checkpoint.endCamp.shelter });
    const center = [0, 2].map(axis => Math.round(crystals.reduce((sum, crystal) => sum + crystal.pos[axis], 0) / crystals.length));
    checkpoint.dragonProgress = { fountain: [center[0], Math.floor((await action('observe')).position.y), center[1]] };
    await next('end-dragon');
  }
  const reportFight = async (kind, observation) => {
    console.log(JSON.stringify({ at: new Date().toISOString(), action: `dragon_${kind}`, observation, dog: uuid }));
    if (kind === 'fountain') checkpoint.dragonProgress.fountain = observation.position;
    if (kind === 'strike') Object.assign(checkpoint.dragonProgress, { dragon: observation.dragon, hits: observation.hits });
    if (kind === 'strike' || kind === 'fountain') await save();
    if (kind === 'rearming') await narrate('Objective', 'Back away from the fountain and refill the landing bucket.');
    if (kind === 'bucket_refilled') await narrate('Action', 'Refilled a bucket from nearby water.');
    if (kind === 'victory') await narrate('Result', 'The native End exit is open.');
  };
  if (checkpoint.phase === 'end-dragon') {
    await narrate('Objective', 'Fight the original dragon with the earned gear and keep Mushroom at camp.');
    const reflexes = await action('set_reflexes', { autoDefend: false, waterLanding: true });
    checkpoint.victory = await fightEndDragon(action, reportFight, checkpoint.dragonProgress,
      { nativeWaterLanding: reflexes?.waterLanding === true, shootWhileFlying: true,
        campShelter: checkpoint.endCamp.shelter });
    await next('end-return');
  }
  if (checkpoint.phase === 'end-return') {
    await reportStatus('victory');
    await awaitNativeProof('native-end-victory', checkpoint.victory.dragon, 'The server did not confirm the final dragon');
    await reportStatus('ready');
    await recallAndExitEnd(action, uuid, checkpoint.endCamp.shelter, checkpoint.victory.portals,
      reportFight, checkpoint.endTrail);
    await next('home');
  }
  if (checkpoint.phase === 'home') {
    await narrate('Result', 'Returned to the Overworld with the original living Mushroom after the dragon fight.');
    return;
  }
  assert.fail('The full expedition must finish with a verified native dragon victory');
}

async function reportEndKit(kind, observation) {
  console.log(JSON.stringify({ at: new Date().toISOString(), action: `end_kit_${kind}`, observation, dog: companion }));
  if (kind === 'packed') await narrate('Result', 'Packed the bow, arrows, rations and two filled buckets.');
}

async function reportGeneratedCrystal({ crystal, position, destroyed, openedCage, highArc, confirmedMissing }, camp) {
  const type = openedCage ? 'generated_cage_opened' : confirmedMissing ? 'generated_crystal_absence' : 'generated_crystal_shot';
  console.log(JSON.stringify({ at: new Date().toISOString(), action: type,
    crystal: crystal.uuid, target: crystal.pos, position, destroyed, openedCage, highArc, camp, dog: companion }));
  if (openedCage) await narrate('Result', 'Opened a crystal cage and descended to the ground.');
  if (destroyed) await narrate('Result', 'A generated End crystal broke.');
  if (confirmedMissing) await narrate('Result', 'Confirmed the previously observed crystal is gone from its loaded tower.');
}

async function reportEndCamp(kind, observation) {
  console.log(JSON.stringify({ at: new Date().toISOString(), action: `end_camp_${kind}`, observation, dog: companion }));
  if (kind === 'resumed') await narrate('Result', 'Mushroom is still sitting under cover beside his mat.');
  if (kind === 'sheltered') await narrate('Result', 'Marked the mat and settled the original Mushroom under cover.');
  if (kind === 'surface') await narrate('Result', 'Reached exposed End stone by walking a staircase from camp.');
  if (kind === 'camp_returned') await narrate('Result', 'Walked the same staircase back to Mushroom’s shelter.');
}

async function reportStrongholdEntry(kind, observation) {
  console.log(JSON.stringify({ at: new Date().toISOString(), action: `stronghold_${kind}`, observation }));
  if (kind === 'descent') await narrate('Result', 'Reached the stronghold masonry with the original Mushroom.');
  if (kind === 'portal_room') await narrate('Result', 'Reached a dry stance beside the generated End portal.');
}

async function earnEyes(uuid, total) {
  const needed = Math.max(0, total - enderEyeCount(await action('get_inventory')));
  if (needed) {
    await earnEnderPearls(action, uuid, needed, async (kind, observation) => {
      console.log(JSON.stringify({ at: new Date().toISOString(), action: `pearl_${kind}`, observation }));
      if (kind === 'camp') await narrate('Decision', 'Mushroom is staying at camp while the player looks for an Enderman.');
    });
    await craftEyes(action, craft, total);
  }
  assert.ok(enderEyeCount(await action('get_inventory')) >= total, 'The player did not craft enough Eyes of Ender');
}

// Where Mushroom stands, if he announced a stronghold below him in the last ten minutes and is still near us.
async function mushroomStrongholdFind(uuid) {
  const [at, target] = (await readNotice('scent-arrived-notice')).split('\n');
  if (target !== 'structure.mushroom_yorkie.stronghold' || !(Date.now() - Number(at) <= 600_000)) return undefined;
  const dog = (await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 48 }))?.entities
    ?.find(entity => entity.uuid === uuid && entity.health > 0);
  return dog?.pos;
}

async function followEyes(uuid) {
  return navigateToStronghold(action, uuid, async (kind, observation) => {
    console.log(JSON.stringify({ at: new Date().toISOString(), action: `stronghold_${kind}`, observation }));
    if (kind === 'fix') await narrate('Decision',
      `The bearings cross near ${Math.round(observation.x)}, ${Math.round(observation.z)}. Walking there with Mushroom.`);
    if (kind === 'dog_find') await narrate('Decision', 'Mushroom found the stronghold below him. Going to him.');
  }, { strongholdFound: () => mushroomStrongholdFind(uuid) });
}

async function bringBlazeRods(uuid, exit, neededPowder) {
  const powder = blazePowderCount(await action('get_inventory'));
  const wantedRods = Math.max(0, Math.ceil((neededPowder - powder) / 2));
  if (!wantedRods) return;
  const mat = await earnBlazeRods(action, uuid, exit, wantedRods, () => readScentNotice('fortress'));
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'blaze_rod_earned', dog: uuid, wantedRods, mat }));
}

function verifiedDeathSite(player, checkpoint) {
  const [dimension, x, y, z, tick] = deathAtStart.trim().split(' ');
  const destination = [x, y, z].map(Number);
  assert.ok(dimension === player.dimension && blockPosition(destination)
    && Number(tick) > checkpoint.gameTime && Number(tick) <= player.gameTime,
  'Cannot confirm a death in this save after the recorded checkpoint');
  return destination;
}

async function reportStatus(status) {
  await replaceFile(statusFile, status);
  nativeStatus = status;
}

function readPortalScent() {
  return readScentNotice('portal');
}

async function readScentNotice(kind) {
  const age = Date.now() - await readNoticeTime(`${kind}-scent-notice`);
  return age >= 0 && age <= 20_000;
}

async function readNotice(name) {
  return readFile(join(dirname(statusFile), name), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
}

async function readNoticeTime(name) {
  return Number(await readNotice(name));
}

async function recentCampRetreat(since = 0) {
  const at = await readNoticeTime('camp-retreat-notice');
  return at > since && Date.now() - at <= 90_000 ? at : 0;
}

async function awaitNativeProof(file, expected, failure) {
  const verified = join(dirname(statusFile), file);
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = await readFile(verified, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    if (result === expected) return;
    await setTimeout(200);
  }
  throw new Error(failure);
}

// iUayJG (#891): require a fresh survey of the tile that was dry on arrival.
async function replayLatePortalLava(prepare, stageFlow, mode) {
  assert.ok(['refusal', 'force-crossing', 'retreat'].includes(mode), 'Unknown portal lava replay mode');
  const target = { x: 14, y: 38, z: -5 };
  const atTarget = cell => cell.x === target.x && cell.y === target.y && cell.z === target.z;
  let visibleLava = false;
  let dryArrival = false;
  const surveyedAction = async (name, args) => {
    const result = await action(name, args);
    if (name === 'get_blocks' && args.size?.join() === '19,13,19'
        && args.center[1] === target.y && Math.abs(args.center[0] - target.x) <= 9
        && Math.abs(args.center[2] - target.z) <= 9 && !result?.stats?.unloadedChunks) {
      dryArrival = /(?:^|:)(?:cave_|void_)?air$/.test(result?.cells?.find(atTarget)?.b ?? '');
    }
    if (name === 'get_blocks' && args.size?.join() === '9,7,9') {
      assert.ok(dryArrival, 'The original return tile was not observed dry on arrival');
      visibleLava = result?.cells?.some(cell => atTarget(cell) && cell.b === 'minecraft:lava');
      assert.ok(visibleLava, 'The fresh portal survey missed flowing lava at 14,38,-5');
      if (mode === 'retreat') {
        await reportStatus('cast-lava-refused');
        await awaitNativeProof('native-cast-lava-staged', companion, 'The server did not start the second lava flow');
      }
      if (mode === 'force-crossing') {
        await action('set_reflexes', { escapeFluids: false, interruptOnDamage: false });
        // Keep the recorded native survey intact. Hide the staged column from Rules for the fault control.
        return { ...result, cells: result.cells.filter(cell => cell.x !== target.x
          || cell.z !== target.z || cell.b !== 'minecraft:lava') };
      }
    }
    if (mode === 'force-crossing' && visibleLava && name === 'observe' && result?.dimension === OVERWORLD) {
      await reportStatus('cast-lava-crossed');
      // The server owns the fault verdict and will stop this deliberately unsafe replay.
      await awaitNativeProof('native-cast-lava-crossed', companion, 'No server confirmation of the forced crossing');
      assert.fail('The player crossed the return portal despite freshly surveyed lava at 14,38,-5');
    }
    return result;
  };
  // The server stages its flow "after cooldown" and waits only 240 ticks for the refusal.
  const trip = netherRoundTrip(surveyedAction, companion, hold, prepare, OVERWORLD,
    afterPortalCooldown(action, stageFlow));
  if (mode === 'force-crossing') {
    await trip;
    assert.fail('The forced crossing did not reach the native detector');
  }
  await assert.rejects(trip, /Lava in the portal return corridor/);
  assert.ok(visibleLava, 'The portal refusal needs observed lava on the original return tile');
  if (mode === 'refusal') await reportStatus('cast-lava-refused');
  await awaitNativeProof('native-cast-lava-refused', companion, 'The server did not verify a safe portal refusal');
  await netherRoundTrip(action, companion, hold, undefined, NETHER, async () => {});
}

async function replayBucketLanding(reflexes, start, report) {
  assert.equal(reflexes?.waterLanding, true, 'This replay needs the native bucket landing reflex');
  await hold(action, 'minecraft:water_bucket');
  await reportStatus('fall-ready');
  const center = [start.position.x, start.position.y, start.position.z].map(Math.floor);
  const waterScan = { blocks: ['water'], center, radius: 3, max: 64 };
  const waterBlocks = scan => scan?.matches.find(group => group.name === 'minecraft:water')?.positions ?? [];
  const launchHeight = process.env.MUSHROOM_EXPEDITION_FALL_ONLY === 'ledge' ? 35 : 45;
  let fromY;
  for (let attempt = 0; attempt < 240; attempt++) {
    const player = await action('observe');
    if (player?.inWorld && player.position.y >= start.position.y + launchHeight) {
      fromY = Math.max(fromY ?? player.position.y, player.position.y);
    }
    if (fromY && player?.inWater && player.health >= 15) {
      const allWater = waterBlocks(await action('scan_blocks', waterScan));
      if (allWater.length < 2) {
        await setTimeout(100);
        continue;
      }
      const scan = await action('scan_blocks', { ...waterScan, waterSourcesOnly: true });
      assert.equal(scan?.waterSourcesOnly, true, 'The bridge did not apply native source filtering');
      const sources = waterBlocks(scan);
      assert.deepEqual(sources, [center], 'Only the bucket source should survive filtering');
      await report('water_source_scan', { source: center, flowingBlocks: allWater.length - sources.length });
      await report('fall_recovery', { launchY: fromY, groundY: player.position.y, landed: true, inWater: true });
      return;
    }
    await setTimeout(75);
  }
  throw new Error('The native bucket landing did not occur');
}

async function writeCheckpoint(checkpoint, { forceSave = false } = {}) {
  await replaceFile(checkpointFile, JSON.stringify(checkpoint));
  if (campaignSaves) {
    const phase = checkpoint.phase;
    if (phase !== lastCampaignPhase && CAMPAIGN_VIEWS[phase]) await requestCampaignView(CAMPAIGN_VIEWS[phase]);
    lastCampaignPhase = phase;
    campaignCheckpoint = checkpoint;
    return maybeSaveCampaign(lastPlayer, { forceSave });
  }
}

async function requestCampaignView(label) {
  await replaceFile(join(dirname(statusFile), 'campaign-progress-view'), label);
}

async function maybeSaveCampaign(player, { forceSave = false } = {}) {
  const milestone = campaignMilestone(campaignCheckpoint);
  const saveDimension = END_SAVE_PHASES.includes(milestone) ? END : OVERWORLD;
  const maxDogThreatRange = saveDimension === END ? 16 : 12;
  if (practicingCampRecall || !milestone || !player?.inWorld || player.screen || !player.onGround
      || player.dimension !== saveDimension || player.inWater || player.health < 14
      || player.threats?.some(threat => threat.distance <= maxDogThreatRange)) return;
  const now = performance.now();
  // The native game services save requests only after recovery reports ready.
  if (forceSave) {
    if (nativeStatus !== 'ready') return;
  } else if (campaignCheckpoint.portalCasting
    || !campaignSaveDue(milestone, savedCampaignMilestone, now - campaignSavedAt, CAMPAIGN_SAVE_INTERVAL, nativeStatus)
    || milestone === attemptedCampaignMilestone && now < retryCampaignSaveAt) return;
  attemptedCampaignMilestone = milestone;
  retryCampaignSaveAt = now + Math.min(10_000, CAMPAIGN_SAVE_INTERVAL);
  const id = `${Date.now()}-${process.pid}`;
  await replaceFile(campaignSaveRequest, JSON.stringify({ id, checkpoint: campaignCheckpoint }));
  const result = join(dirname(statusFile), `campaign-save-result-${id}`);
  for (let attempt = 0; attempt < 150; attempt++) {
    const outcome = await readFile(result, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    if (outcome === 'unsafe') return;
    if (outcome === 'saved') {
      savedCampaignMilestone = milestone;
      campaignSavedAt = performance.now();
      const location = campaignCheckpoint.portalCasting ? 'at the safe camp beside the prepared portal mold'
        : milestone === 'filled-bucket' ? 'after filling the water bucket'
        : milestone === 'iron-pickaxe' ? 'after obtaining the iron pickaxe'
        : milestone === 'iron-home' ? 'after bringing the first iron home'
        : milestone === 'portal-site' ? 'at the verified Nether portal site'
          : milestone === 'nether' ? 'before the Nether trip' : `during the ${milestone} phase`;
      await narrate('Checkpoint', `Saved the Survival world and its controller progress ${location}.`);
      return true;
    }
    await setTimeout(200);
  }
  throw new Error('The native campaign save did not acknowledge the requested checkpoint');
}

async function replaceFile(path, content) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, content, { flag: 'wx' });
  await rename(temporary, path);
}

async function waitForCoaching(context) {
  const prior = await readFile(coachingFile, 'utf8').catch(() => '');
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'awaiting_coaching', ...context }));
  await narrate('Decision', 'The quarry exit is still blocked. Waiting for a different route in coach.txt.');
  await reportStatus('awaiting-coaching');
  const resumed = await action.withIdleRead('coaching', async () => {
    for (let second = 0; second < 180; second++) {
      await setTimeout(1000);
      const next = await readFile(coachingFile, 'utf8').catch(() => '');
      if (next.trim() && next !== prior) return true;
    }
    return false;
  }, lastPlayer);
  if (resumed) await reportStatus('ready');
  return resumed;
}

import { countBrokenBlocks, handCutClimbLimit } from './count-broken-blocks.mjs';

async function collectStarterLogs(bridgeAction, start, toward, chooseTimberRoute, planksNeeded) {
  const scanArgs = {
    blocks: WOOD_LOGS,
    radius: 16,
    max: 48,
  };
  let positionAtStart = start;
  let trunk;
  let interruptedLog;
  let productiveColumn;
  let horizonTimber;
  let horizonTrees = [];
  let timberApproach;
  let finishingTree;
  const lookouts = [];
  let ascent;
  let descendingRidge = false;
  // 9is9Yc: keep following the dry climb while it gains height.
  const action = (...args) => ascent && positionAtStart?.onGround && !positionAtStart.inWater
    && !positionAtStart.onFire && !positionAtStart.dead && positionAtStart.position.y > ascent.height
    ? withControllerWheel('gaining height on the timber scout climb', () => bridgeAction(...args))
    : bridgeAction(...args);
  let chopped = false;
  let walksWithoutTimber = 0;
  let nextShelterSurvey = 0;
  let lookElsewhereUntil = 0;
  const bearing = createScoutingBearing();
  const visited = [];
  const rejected = new Set();
  const rejectedTrunks = new Map();
  // iTdkfL: keep the first scouting walk clear of the mob we just fled, even when a tree comes into view.
  let escapedThreat;
  let watchingArchers = false;
  const rememberEscape = { onEscape: threat => { escapedThreat = threat; } };
  const retreat = () => retreatFromNearbyMob(action, positionAtStart, visited, rejected,
    undefined, undefined, undefined, rememberEscape);
  const trunkDescents = new Set();
  const rejectedAscents = new Set();
  const returnedRises = [];
  const rejectedClimbs = new Set();
  // s9TOKJ: a stalled climb and a stalled approach can face the same wall before we have a pick.
  const climbTowardTimber = async (player, climb) => {
    // cs4xNN: use carried blocks first when they reach a surveyed exit.
    if (await climbWithEarth(action, player)) return true;
    // NZCLtS: a bare-handed scout dug a 38-step terracotta staircase (6.6 s a block, nine minutes) into the dark.
    // A player with no pick gives up on a hill after a dozen fist-cut steps and walks around it.
    const stock = await action('get_inventory');
    const picked = stock?.slots?.some(stack => /_pickaxe$/.test(stack.id));
    // vuLXPP: a "retrace the higher route" climb skipped this limit and fist-cut 83 stone blocks (8 s each, 11 minutes)
    // up the same hill three times. The limit counts blocks actually broken, so walking an existing route stays free.
    if (!picked && !enclosedClimber) {
      const { x, y, z } = player.position;
      enclosedClimber = Boolean(await underRock(x, y, z));
    }
    if (!picked && handCutClimbs >= handCutClimbLimit(enclosedClimber)) return false;
    const { counting, broken } = countBrokenBlocks(action);
    const cut = await cutTimberStair(counting, player, climb, { visited, rejectedSteps: rejected });
    if (!picked) handCutClimbs += broken();
    return cut;
  };
  let handCutClimbs = 0;
  let enclosedClimber = false;
  const trunkColumn = ([x, , z]) => `${x},${z}`;
  const trunkRange = ([tx, , tz], { x, z }) => Math.hypot(tx + 0.5 - x, tz + 0.5 - z);
  const widerRadius = 32;
  const surveyedCaps = new Map();
  const closestLog = (matches, position) => chooseDistantStarterLog(action, matches.flatMap(match => match.positions)
    .filter(pos => !rejectedTrunks.has(trunkColumn(pos))), position, surveyedCaps);
  const underRock = async (x, y, z) => {
    const column = await action('get_blocks', { center: [x, y + 7, z].map(Math.floor), size: [1, 11, 1], format: 'json' });
    if (!column || column.stats?.unloadedChunks) return;
    return column.cells.some(({ b }) => hasDrySupport(b) && !/_(?:log|leaves)$/.test(b));
  };
  const searchLength = 110;
  const FRESH_BANK_SEARCH_STEPS = 40;
  const woodCounts = [];
  const observeCarriedWood = starterWoodCounter(bridgeAction.reportObjectiveProgress);
  let maxScoutSteps = searchLength;
  let daylightExtended = false;
  // M20X6Q: bounded, so endless fresh ledges still end the search.
  let ledgeStepRefunds = searchLength;
  for (let step = 0; step <= maxScoutSteps; step++) {
    // FIFflc kept scouting after the watcher put five planks in inventory for a three-plank bed.
    const inventory = await action('get_inventory');
    const wood = observeCarriedWood(inventory);
    if (wood >= planksNeeded) return;
    // jWJKHG: gathering planks on the same stretch of ground is progress, even without a tree in sight.
    if (wood > (woodCounts.at(-1) ?? wood)) walksWithoutTimber = 0;
    woodCounts.push(wood);
    if (step === maxScoutSteps) {
      const closer = !companion && finishTimberApproach(positionAtStart, timberApproach, widerRadius, finishingTree);
      // SN837i: earned climb and crossing steps move the end of the search. Offer the daylight extension wherever it ends.
      if (!daylightExtended && !companion && canContinueTimberScout(positionAtStart, visited, widerRadius, woodCounts)) {
        daylightExtended = true;
        maxScoutSteps += searchLength;
        await narrate('Decision', 'Still making progress in daylight. Keep looking for wood.');
      } else if (closer) {
        if (!finishingTree) await narrate('Decision', 'Getting closer to the tree. Finish the walk to the trunk.');
        finishingTree = closer;
        maxScoutSteps++;
      } else {
        // OEDdUo: the last walk can land at the tree. Finish the safe harvest without another search.
        if (await harvestAimedStarterLog(action, positionAtStart, visited, rejected, recoverLooseLogs, inventory)
            && observeCarriedWood(await action('get_inventory')) >= planksNeeded) return;
        break;
      }
    }
    if (await escapePowderSnow(action, positionAtStart)) {
      positionAtStart = await action('observe');
      continue;
    }
    // Wait for footing before scouting. Terrain can take several seconds to
    // arrive after a teleport, even though the player is already in-world.
    // h3cpBj: even a wounded scout needs to land before choosing the next escape step.
    for (let settle = 0; positionAtStart?.inWorld && !positionAtStart.onGround
      && !positionAtStart.inWater && !positionAtStart.dead && positionAtStart.health > 0 && settle < 40; settle++) {
      // A timed-out walk can still hold jump and keep the scout airborne (kiCox5).
      if (settle === 0 && positionAtStart.agent?.goTo) await action('stop');
      await setTimeout(125);
      positionAtStart = await action('observe');
    }
    // LP0n1N: momentum can carry a scout off a coastal shelf after a dry landing.
    if (positionAtStart?.inWater && !positionAtStart.dead && positionAtStart.health >= 8) {
      // ef2obI: a scout swam 100 blocks out to sea, saw no bank in its survey and bobbed in place until the run failed.
      // A swimmer with no shore in sight turns back toward the last dry ground it stood on.
      let reachedBank = await swimToDryGround(action, positionAtStart);
      const lastDry = visited.at(-1);
      if (!reachedBank && lastDry) {
        const wet = await action('observe');
        const yaw = timberSwimBackYaw(wet?.position, lastDry);
        if (yaw !== undefined) {
          reachedBank = await swimToDryGround(action, wet, false, lastDry, { openWaterYaw: yaw, maxOpenWater: 400 });
        }
      }
      assert.ok(reachedBank, 'Could not swim to a dry bank while looking for wood');
      positionAtStart = await action('observe');
      continue;
    }
    // hwGAzO: use the first safe break in a nighttime chase to shelter before looking for another tree.
    if (canShelterTimberScout(positionAtStart) && positionAtStart.gameTime >= nextShelterSurvey) {
      nextShelterSurvey = positionAtStart.gameTime + 100;
      if (await shelterUnderRangedFire(bridgeAction, positionAtStart, {
        waitThroughNight: true, allowNearbySite: true, report: message => narrate('Decision', message),
      })) {
        ascent = undefined;
        escapedThreat = undefined;
        watchingArchers = false;
        await narrate('Decision', 'Daylight is back. Look for a tree on safe ground.');
      }
      positionAtStart = await action('observe');
      continue;
    }
    if (await giveBearsSpace(action, positionAtStart, visited, rejected, rememberEscape)) {
      positionAtStart = await action('observe');
      continue;
    }
    // qXlYxC, OWiDH0: the health needed to scout for wood must not stop an active escape.
    if (escapedThreat && positionAtStart?.onGround && !positionAtStart.inWater && !positionAtStart.dead
        && positionAtStart.health > 0 && await retreat()) {
      positionAtStart = await action('observe');
      continue;
    }
    if (!ascent) {
      const harvested = await harvestAimedStarterLog(action, positionAtStart, visited, rejected, recoverLooseLogs, inventory);
      if (harvested !== undefined) {
        interruptedLog = harvested?.interruptedLog ?? interruptedLog;
        if (harvested) productiveColumn = trunkColumn(positionAtStart.crosshair.pos);
        positionAtStart = await action('observe');
        if (harvested || !positionAtStart?.onGround) continue;
      }
    }
    assert.ok(positionAtStart?.onGround && !positionAtStart.inWater && !positionAtStart.dead && positionAtStart.health >= 8,
      'Could not scout for wood safely');
    // ZRd084: reconsider a stalled tree when the detour brings the scout closer.
    for (const [column, stall] of rejectedTrunks) {
      if (trunkRange(stall.target, positionAtStart.position) <= stall.range - 1) rejectedTrunks.delete(column);
    }
    const { matches } = await action('scan_blocks', scanArgs);
    // O0TC9x: a capped forest scan can omit the tree beside us. Check chopping range before scouting farther.
    const nearby = matches.some(match => match.truncated)
      ? (await action('scan_blocks', { ...scanArgs, radius: 6, max: 192 })).matches : [];
    const trees = [...nearby, ...matches];
    trunk = nearbyTrunk(trees, positionAtStart.position, rejectedTrunks, interruptedLog, productiveColumn);
    const { x, y, z } = positionAtStart.position;
    if (ascent && (trunk?.distance <= 6 || y >= ascent.anchor[1] - (ascent.returning ? 0 : 3))
        && (await underRock(x, y, z)) === false) {
      if (ascent.returning) {
        // dOkUXP: reaching the old trail height outdoors ends the backtrack.
        walksWithoutTimber = 0;
        if (ascent.abandonTarget) lookElsewhereUntil = step + 8;
        ascent = undefined;
      } else {
        const here = [x, y, z].map(Math.floor);
        const terrace = await action('get_blocks', { center: [here[0], here[1] + 2, here[2]], size: [5, 9, 5], format: 'json' });
        if (trunk?.distance <= 6 || (terrace && !terrace.stats?.unloadedChunks && hasOpenTerrace(terrace.cells, here))) {
          ascent = undefined;
        }
      }
    }
    // tl0XY8: one short step can leave a pursuing archer just outside the threat list.
    // Keep it in view while the next walk could put us back in range.
    let lastRetreat = escapedThreat;
    escapedThreat = undefined;
    if (lastRetreat || watchingArchers) {
      const nearby = await action('get_entities', { radius: ARCHER_WARNING_DISTANCE + MAX_WALK_SEGMENT, max: 96 });
      const archers = nearby?.entities?.filter(mob => mob.hostile && ARCHER.test(mob.type)).map(mob => mob.pos);
      watchingArchers = Boolean(archers?.length);
      if (watchingArchers) lastRetreat = [...(lastRetreat ?? []), ...archers];
    }
    if (!ascent && !lastRetreat && !trunk?.logs.some(([, h]) => h > Math.floor(y))
        && claimTrunkDescent(trunkDescents, positionAtStart.position)
        && await descendStarterTrunk(action, positionAtStart, trees, visited, rejected)) {
      positionAtStart = await action('observe');
      continue;
    }
    if (trunk?.distance <= 6 && !ascent) {
      if (!await retreat()) {
        const approach = await approachStarterTrunk(action, positionAtStart, trunk.logs, visited, rejected,
          { nearby: true, canCross: canCrossBank });
        if (approach !== 'routed') {
          interruptedLog = undefined;
          if (approach === 'in-reach') {
            const harvest = await chopStarterTrunk(action, trunk.logs, visited, rejected, recoverLooseLogs, inventory);
            if (harvest) productiveColumn = trunkColumn(trunk.logs[0]);
            if (harvest === 'partial' || harvest?.interruptedLog) {
              interruptedLog = harvest?.interruptedLog;
              positionAtStart = await action('observe');
              continue;
            }
            if (harvest) {
              chopped = true;
              // Y5SBaE, VP7Tpk: recheck safety after pickup before scouting for missing wood.
              positionAtStart = await action('observe');
              if (await retreat()) positionAtStart = await action('observe');
              continue;
            }
          }
          // JO85Cu: retry a blocked chop from closer footing just like a stalled approach.
          const target = trunk.logs[0];
          rejectedTrunks.set(trunkColumn(target), { target, range: trunkRange(target, positionAtStart.position) });
          await narrate('Decision', 'The tree is unsafe or out of reach. Scout for another trunk.');
        }
      }
      positionAtStart = await action('observe');
      continue;
    }
    const lower = await descendFromCanopy(positionAtStart);
    if (lower) {
      if (ascent) ascent.height = Math.max(y, ascent.height);
      positionAtStart = lower;
      continue;
    }
    if (step === 0) await narrate('Decision', 'Scout dry ground for a tree before crafting.');
    if (!await retreat()) {
      const here = [x, y, z].map(Math.floor);
      visited.push(here);
      const lookElsewhere = step < lookElsewhereUntil;
      let target = lookElsewhere ? undefined : trunk?.logs[0] ?? toward;
      if (!target && !lookElsewhere) {
        const wider = await action('scan_blocks', { ...scanArgs, radius: widerRadius, max: 192 });
        const matches = wider?.matches ?? [];
        // W41DpT: choose distant trees by proximity. Check chopping height on the local approach.
        const picked = horizonTimber && !rejectedTrunks.has(trunkColumn(horizonTimber)) ? horizonTimber : undefined;
        target = keepPickedTimber(picked, await closestLog(matches, positionAtStart.position),
          positionAtStart.position, scanArgs.radius);
        // laUBMP: descending a valley can put the closer tree just above the next survey.
        if (target) horizonTimber = target;
        // YFID0r: after leaving the ground we already searched, look to the sides again too.
        if (!target && !horizonTimber && lookouts.every(([lx, , lz]) =>
          Math.hypot(here[0] - lx, here[2] - lz) >= widerRadius)) {
          lookouts.push(here);
          const distant = [];
          for (let bearing = 0; bearing < 8; bearing++) {
            const heading = bearing * Math.PI / 4;
            const range = 3 * widerRadius;
            const center = [Math.floor(x + range * Math.sin(heading)), here[1],
              Math.floor(z + range * Math.cos(heading))];
            const horizon = await action('scan_blocks', { ...scanArgs, center, radius: widerRadius });
            distant.push(...(horizon?.matches ?? []));
          }
          horizonTrees = distant;
          horizonTimber = await closestLog(horizonTrees, positionAtStart.position);
          target = horizonTimber;
        }
        // Wq3OJH: check for timber ahead beyond the local scan, and keep its bearing through dry detours.
        if (!target && Number.isFinite(positionAtStart.yaw)) {
          if (!horizonTimber || rejectedTrunks.has(trunkColumn(horizonTimber))
              || horizonTimber.every((value, axis) => Math.abs(value - here[axis]) <= widerRadius)) {
            const heading = positionAtStart.yaw * Math.PI / 180;
            const range = widerRadius + scanArgs.radius;
            const center = [Math.floor(x - range * Math.sin(heading)), here[1],
              Math.floor(z + range * Math.cos(heading))];
            const ahead = await action('scan_blocks', { ...scanArgs, center });
            horizonTimber = await closestLog(ahead?.matches ?? [], positionAtStart.position);
          }
          target = horizonTimber;
        }
      }
      const highTree = target && target[1] >= y + 4;
      const recent = visited.slice(-8);
      // cDF6XT: a complete path to chopping range beats a closer ledge, even when it starts away from the oak.
      if (trunk?.base && !ascent && !lookElsewhere && !lastRetreat
          && !recent.slice(0, -1).some(tile => String(tile) === String(here))
          && await approachStarterTrunk(action, positionAtStart, trunk.base, visited, rejected) === 'routed') {
        walksWithoutTimber = 0;
        positionAtStart = await action('observe');
        continue;
      }
      // ymPM3j: only walks toward this trunk can show its approach has stalled.
      const column = target && trunkColumn(target);
      if (column !== timberApproach?.column) timberApproach = target ? { column, target, trail: [] } : undefined;
      if (target && !ascent) timberApproach.trail.push(here);
      if (target && !ascent && scoutApproachStalled(timberApproach.trail.slice(-8), target, positionAtStart.position)) {
        // bKsrh9, LxebC5: when pacing below a tree, cut a safe step closer even before finding wood.
        if (!companion && target[1] > y && await climbTowardTimber(positionAtStart,
          { anchor: target, allowCeiling: true, rejectedClimbs })) {
          positionAtStart = await action('observe');
          continue;
        }
        // XCnvcp: a surveyed crossing can reach the trees when dry steps only repeat the shore.
        if (await crossToFreshBank(positionAtStart, target, { alternatives: horizonTrees })) {
          await narrate('Decision', 'Crossed to a new dry bank closer to the trees.');
          positionAtStart = await action('observe');
          horizonTimber = await closestLog(horizonTrees, positionAtStart.position) ?? horizonTimber;
          continue;
        }
        // QCZXkr: six blocked routes in a row led back to four columns of one dark oak. Give up the whole tree.
        const stall = { target, range: trunkRange(target, positionAtStart.position) };
        const tree = treeColumns(target);
        for (const nearby of tree) rejectedTrunks.set(nearby, stall);
        // 1cbbCT: a blocked route to the nearest spruce doesn't erase the other trees we saw.
        // Use each column only once per survey. A detour can put the old tree a step closer.
        horizonTrees = horizonTrees.map(match => ({ ...match,
          positions: match.positions.filter(pos => !tree.includes(trunkColumn(pos))) }));
        horizonTimber = await closestLog(horizonTrees, positionAtStart.position);
        if (horizonTimber) {
          await narrate('Decision', 'The way to this tree is blocked. Try another tree I saw earlier.');
        } else {
          // IkMr1Q: when stranded, don't require a fresh bank to be closer to a tree we just rejected.
          if (recent.every(tile => String(tile) === String(here)) && await crossToFreshBank(positionAtStart)) {
            await narrate('Decision', 'Crossed to a new dry bank to look for wood.');
            positionAtStart = await action('observe');
            continue;
          }
          lookElsewhereUntil = step + 10;
          walksWithoutTimber = Math.max(walksWithoutTimber, 12);
          await narrate('Decision', 'Cannot close distance to that distant tree across obstacles. Scouting another direction.');
        }
        positionAtStart = await action('observe');
        continue;
      }
      // uZYYcM: short steps down a steep bank can still close on the tree across the valley.
      const descendingTowardTree = target && recent[0][1] > y
        && trunkRange(target, positionAtStart.position) <= Math.hypot(target[0] - recent[0][0], target[2] - recent[0][2]) - 1;
      const higherTrail = !ascent && !companion
        ? timberScoutingRecovery(visited, target, walksWithoutTimber, rejectedAscents, returnedRises)?.anchor : undefined;
      const ascentAnchor = higherTrail ?? target;
      // iH7ipC: steps aimed at the previous tree cannot establish a loop on this approach.
      if (!ascent && !companion && ascentAnchor && !descendingTowardTree && !rejectedAscents.has(String(ascentAnchor))
          && recent.length === 8 && (!target || timberApproach.trail.length >= recent.length)
          && recent.every(tile => Math.hypot(tile[0] - x, tile[2] - z) <= 8)
          && y <= Math.min(...recent.map(tile => tile[1])) + 1
          && (higherTrail || target && ((!trunk && highTree) || await underRock(x, y, z)))) {
        // YrDzWf: before walking back uphill, check for a connected bank closer to the tree.
        if (higherTrail && target && canCrossBank(positionAtStart)) {
          const shore = await action('get_blocks', { center: here, size: [23, 9, 23], format: 'json' });
          if (shore && await crossToFreshBank(positionAtStart, target, { survey: shore })) {
            await narrate('Decision', 'Crossed to a new dry bank closer to the trees.');
            positionAtStart = await action('observe');
            continue;
          }
        }
        if (higherTrail) returnedRises.push(higherTrail);
        ascent = { anchor: ascentAnchor, returning: Boolean(higherTrail), allowCeiling: true,
          abandonTarget: Boolean(higherTrail && target), height: y, stalled: 0, rejectedClimbs: new Set() };
        await narrate('Decision', higherTrail ? 'The timber scout keeps returning to the same low ground. Retrace the higher route.'
          : 'The trees are above this shelf. Find a way uphill before scouting for more wood.');
      }
      if (ascent) {
        ascent.stalled = y > ascent.height ? 0 : ascent.stalled + 1;
        const climbed = ascent.stalled >= 3 && await climbTowardTimber(positionAtStart, ascent);
        // CVhfgC: return to open scouting when an uphill route retraces level ground without a foothold.
        const retraced = ascent.stalled >= 3 && recent.slice(0, -1).some(tile => String(tile) === String(here));
        if (!climbed && (retraced || !await stepOut(action, positionAtStart, visited, ascent.anchor, 'uphill', rejected,
          undefined, lastRetreat, 90, { avoidNearbyMobs: true }))) {
          const advanced = !retraced && await climbTowardTimber(await action('observe'), ascent);
          if (!advanced && ascent.stalled >= 3) {
            // xBFx7v: before abandoning an uphill tree, check for a walkable bank closer to it.
            if (!ascent.returning && await crossToFreshBank(await action('observe'), ascent.anchor)) {
              ascent = undefined;
              await narrate('Decision', 'Crossed to a new dry bank closer to the trees.');
              positionAtStart = await action('observe');
              continue;
            }
            rejectedAscents.add(String(ascent.anchor));
            ascent = undefined;
            lookElsewhereUntil = step + 10;
            bearing.turn(here, visited);
            await narrate('Decision', 'No safe step up remains on this route. Look for another way out.');
          }
        }
      } else {
        const sustainedSearch = !target && walksWithoutTimber >= 12;
        // 8Sihs3: finish descending a barren ridge before scouting uphill again.
        const ridgeHeight = 96;
        const ridgeDescent = 8;
        descendingRidge = !target && (y >= ridgeHeight || descendingRidge && y > ridgeHeight - ridgeDescent);
        if (sustainedSearch && walksWithoutTimber === 12) {
          await narrate('Decision', descendingRidge ? 'No timber in sight. Leave the high ground by a dry route.'
            : 'No timber in sight. Look for fresh ground and a rise to scout from.');
        }
        // dCSfaw, uPafd0: climb toward surveyed trees. Cross the valley first for trees beyond that survey.
        // FqJXFh: a tree across a valley is still far away when most of the distance is vertical.
        const distantTree = !companion && target
          && Math.hypot(trunkRange(target, positionAtStart.position), target[1] - y) > widerRadius;
        // Kg9M3b: favor a climb toward a tree far above us even beyond the local survey.
        const terrain = highTree || (!distantTree && target?.[1] > y) ? 'elevation' : descendingRidge ? 'downhill'
          : sustainedSearch ? 'timber' : 'surface';
        const chooseAnotherRoute = (lookElsewhere && walksWithoutTimber === 0)
          || (sustainedSearch && walksWithoutTimber % 12 === 0);
        const chooseRoute = chooseAnotherRoute ? chooseTimberRoute : undefined;
        if (!target && bearing.observe(here, visited)) {
          // On a searched coast, a surveyed bank can open new ground before any tree is visible.
          if (sustainedSearch && await crossToFreshBank(positionAtStart)) {
            await narrate('Decision', 'Crossed to a new dry bank to look for wood.');
            // n3nlY6: a crossing onto green ground opens a fresh search; don't spend it from the old budget (ran out 80s after landing).
            maxScoutSteps += FRESH_BANK_SEARCH_STEPS;
            walksWithoutTimber = 0;
            positionAtStart = await action('observe');
            continue;
          }
          await narrate('Decision', 'This direction has stopped reaching new ground. Scout another way for wood.');
        }
        // 7nXz2q: without a tree in sight, favor fresh open grass over another stretch of bare sand.
        // XHGu0y: after a fruitless bearing, scout the next direction on steps you can climb back up.
        // k1gA0n: a solo scout can follow lower timber down a clear drop with a dry way onward.
        // MOY5td: after circling back on a treeless ridge, take a checked descent with a dry way onward.
        const circlingRidge = descendingRidge && recent.slice(0, -1).some(tile => String(tile) === String(here));
        const downhillTimber = distantTree || (!companion && (circlingRidge || target?.[1] < here[1] - 1));
        const moved = await stepOut(action, positionAtStart, visited, target, terrain, rejected, chooseRoute, lastRetreat, 90,
          { avoidNearbyMobs: true, allowTwoBlockDrop: sustainedSearch && bearing.sector === 0, checkDropExit: !companion,
            maxDrop: downhillTimber ? 3 : undefined,
            // S0x2kB, efXWdj: stay outside when approaching a high or distant tree.
            avoidOverheadCover: !target || highTree || distantTree, preferPasture: !target, explorationSector: bearing.sector,
            // 9Hp4Mk: take reachable planks for starter tools before scouting farther for trees.
            salvagePlanks: true,
            // ucfpf0: a tree in sight doesn't make a repeated ledge any easier to leave.
            rejectedClimbs: companion ? undefined : rejectedClimbs });
        // 45LCyh: no step off a pillar top; dig down it like a player would.
        if (!moved && !companion && await digDownPillar(action, await action('observe'))) {
          positionAtStart = await action('observe');
          continue;
        }
        if (!moved && !companion) {
          const landing = await descendFromCanopy(await action('observe'),
            { starterRecovery: true, visited, toward: target, rejected });
          if (landing) {
            positionAtStart = landing;
            continue;
          }
        }
        walksWithoutTimber = target ? 0 : walksWithoutTimber + 1;
      }
    }
    const next = await action('observe');
    // gyXrqY: hand-digging a stair up a terracotta shelf spent the whole 110-step search on six blocks of height.
    // A step that gains height on an uphill climb toward timber is progress, so it doesn't spend the search budget.
    if (ascent && earnedClimbStep(ascent.height, next?.position?.y)) maxScoutSteps++;
    else if (ledgeStepRefunds > 0 && earnedLedgeStep(visited, positionAtStart.position, next?.position)) {
      ledgeStepRefunds--;
      maxScoutSteps++;
    }
    if (ascent) ascent.height = Math.max(y, ascent.height);
    positionAtStart = next;
  }
  assert.ok(chopped, 'Could not reach and chop a tree safely during the Survival scout');

  function canCrossBank(player) {
    return !companion && canStartSurveyedSwim(player);
  }

  async function crossToFreshBank(player, target, { survey, alternatives = [] } = {}) {
    if (!canCrossBank(player)) return false;
    // Q6L94j: a stalled route can still lead across the river toward another known tree.
    const trees = alternatives.flatMap(match => match.positions)
      .filter(pos => !rejectedTrunks.has(trunkColumn(pos)));
    if (target) trees.push(target);
    return leaveSearchedShore(action, player, bank => {
      if (!isFreshTimberBank(bank, visited, scanArgs.radius, target)) return false;
      const landing = { x: bank[0] + 0.5, z: bank[2] + 0.5 };
      return !target || trees.some(tree => trunkRange(tree, landing) < trunkRange(tree, player.position));
    }, target, survey, { openSea: !target && !horizonTimber && bearing.sector > 1 && !woodCounts.at(-1) });
  }
}

function recoverLooseLogs() { return collectLooseLogs(action); }

async function packStarterTable(pos, { required = true } = {}) {
  const replace = required ? async () => {
    await narrate('Decision', 'The workbench is out of reach. Make a replacement with earned planks.');
    // mzkAT3: a mangrove canopy hid every log from the walker after the tools were already crafted.
    // A spare table is a bonus, so a failed timber search keeps the tools and carries on.
    try {
      await ensurePlanks(action, craft, 4);
    } catch (error) {
      if (!/Could not collect a reachable log/.test(error?.message)) throw error;
      await narrate('Decision', 'No reachable log for a spare workbench. Continue with the tools already crafted.');
      return;
    }
    await craft('crafting_table', 1);
  } : undefined;
  const packed = await recoverOrReplaceWorkbench(action, pos, replace);
  if (!packed) {
    await narrate('Decision', 'Could not recover the field workbench. Continue with the tools already crafted.');
  }
  return packed;
}

async function gatherStarterTools(start, { combatOnly = false, includeShovel = false, timberToward, chooseTimberRoute } = {}) {
  const stock = await action('get_inventory');
  const amount = item => stock.slots.reduce((total, stack) => total + (stack.id === item ? stack.count : 0), 0);
  const starterTools = [['wooden_pickaxe', 3, 2], ['wooden_sword', 2, 1]];
  if (includeShovel) starterTools.push(['wooden_shovel', 1, 2]);
  const tools = starterTools
    .filter(([item]) => !combatOnly || item === 'wooden_sword')
    .filter(([item]) => !amount(`minecraft:${item}`));
  const needsTable = !amount('minecraft:crafting_table');
  if (!tools.length && needsTable) {
    const { x, y, z } = (await action('observe')).position;
    const center = [x, y, z].map(Math.floor);
    const area = await action('get_blocks', { center, size: [7, 5, 7], format: 'json' });
    const table = area?.cells.find(cell => cell.b === 'minecraft:crafting_table'
      && Math.hypot(cell.x + 0.5 - x, cell.y - y, cell.z + 0.5 - z) <= 2);
    if (table && await recoverWorkbench(action, [table.x, table.y, table.z])) return;
  }
  const sticksNeeded = tools.reduce((total, [, , cost]) => total + cost, 0) - amount('minecraft:stick');
  const stickBatches = Math.max(0, Math.ceil(sticksNeeded / 4));
  const planks = tools.reduce((total, [, cost]) => total + cost, 0) + (needsTable ? 4 : 0) + stickBatches * 2;
  if (!planks) return;

  const hasWood = stock.slots.some(stack => /_(?:log|planks)$/.test(stack.id));
  if (!hasWood) await collectStarterLogs(action, start, timberToward, chooseTimberRoute, planks);
  else await recoverLooseLogs();

  await finishStarterCanopyDescent(action, await action('observe'));
  // 5UQX39, LKlm85: finish the craft before switching tasks, starting with its materials.
  const pos = await withControllerWheel('finish crafting the starter tools', async () => {
    await ensurePlanks(action, craft, planks);
    if (stickBatches) await craft('stick', stickBatches * 4);
    if (needsTable) await craft('crafting_table', 1);
    if (!tools.length) return;
    const table = await placeBeside(action, 'minecraft:crafting_table');
    assert.ok(await openWorkbench(action, table), 'Could not open the crafting table');
    for (const [item] of tools) await craft(item, 1);
    await action('stop', { closeScreen: true });
    return table;
  });
  if (pos) await packStarterTable(pos);
}
