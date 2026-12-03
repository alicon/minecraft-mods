export const CAMPAIGN_SAVE_PHASES = [
  'stone', 'iron', 'portal-site', 'nether', 'nether-returned',
  'gather-eyes', 'arm-for-end', 'follow-eyes', 'descend-stronghold', 'cross-end',
  'end-surface', 'end-crystals',
];

export const END_SAVE_PHASES = ['end-surface', 'end-crystals'];

const MILESTONE_RANKS = {
  stone: 10,
  iron: 20,
  'iron-home': 25,
  'iron-pickaxe': 28,
  'filled-bucket': 30,
  'portal-site': 35,
  nether: 40,
  'nether-returned': 50,
  'gather-eyes': 60,
  'arm-for-end': 70,
  'follow-eyes': 80,
  'descend-stronghold': 90,
  'cross-end': 100,
  'end-surface': 110,
  'end-crystals': 120,
};

export class ExpeditionStall extends Error {}
export class ExpeditionLoadoutRecoveryBlocked extends ExpeditionStall {}
export class ExpeditionOwnerDeath extends Error {}

export const EXPEDITION_DEATH_MARKERS = new Map([
  ['companion-loss', 'Companion loss'],
  ['owner-death', 'Player death'],
]);

export async function readExpeditionDeath(readMarker) {
  for (const [reason, label] of EXPEDITION_DEATH_MARKERS) {
    const detail = (await readMarker(reason))?.trim();
    if (detail) return { reason, message: `${label}: ${detail}` };
  }
}

export function campaignMilestone({ phase, firstIronHome, earnedIronPickaxe, hasWaterBucket } = {}) {
  if (phase === 'iron' && (earnedIronPickaxe === true || hasWaterBucket === true)) {
    return hasWaterBucket === true ? 'filled-bucket' : 'iron-pickaxe';
  }
  if (phase === 'iron' && firstIronHome === true) return 'iron-home';
  if (CAMPAIGN_SAVE_PHASES.includes(phase)) return phase;
}

export function milestoneRank(milestoneOrCheckpoint) {
  const key = typeof milestoneOrCheckpoint === 'string'
    ? milestoneOrCheckpoint
    : campaignMilestone(milestoneOrCheckpoint);
  return MILESTONE_RANKS[key] ?? 0;
}

export function campaignSaveDue(milestone, lastSaved, elapsed, interval, nativeStatus) {
  return nativeStatus === 'ready'
    && Boolean(milestone && (milestone !== lastSaved || (milestone !== 'nether' && !END_SAVE_PHASES.includes(milestone) && elapsed >= interval)));
}

const NON_REWINDABLE = /(?:Invalid saved|Invalid recorded|Invalid archived|not in the expected state|no longer owns this expedition|Expected an empty expedition inventory|Unknown expedition|Local controller returned HTTP 40[13]|campaign save did not acknowledge)/i;

export function isRewindableFailure(error, { inWorld = false, hasProgress = false } = {}) {
  if (!error || error instanceof ExpeditionOwnerDeath) return false;
  if (error instanceof ExpeditionStall) return true;
  const message = String(error.message ?? error);
  if (NON_REWINDABLE.test(message)) return false;
  return Boolean(inWorld && hasProgress);
}

const RETOOLABLE_OVERWORLD = /^(?:Could not (?:collect (?:a reachable log|wool)|earn (?:a meal|enough reachable iron)|find (?:food|a safe way back|a dry way out while looking for sheep)|open the placed iron furnace|reach (?:a dry bank|and chop a tree)|return through the shelter door|swim to a verified dry bank|walk back to the bed after collecting camp supplies)|Sheep search ended before earning three matching wool blocks|No native night sleep and adoption)/i;

export function retoolOverworldCheckpoint(error, checkpoint, player, sighting) {
  const abandonDroppedLoadout = error instanceof ExpeditionLoadoutRecoveryBlocked
    && ['stone', 'iron', 'portal-site'].includes(checkpoint?.phase)
    && Array.isArray(checkpoint.recoveryDestination) && checkpoint.recoveryDestination.length === 3
    && checkpoint.recoveryDestination.every(Number.isInteger);
  // A blocked return for lost tools can be replaced by a new field kit in this world.
  if (!checkpoint || (checkpoint.stage === 'expedition' && !abandonDroppedLoadout
          && milestoneRank(checkpoint) >= milestoneRank('iron-home'))
      || checkpoint.portalCasting
      || (checkpoint.fieldRecovery?.attempts ?? 0) >= 2
      || !player?.inWorld || player.dead || player.dimension !== 'minecraft:overworld'
      || !player.position
      || ![player.gameTime, player.position.x, player.position.y, player.position.z].every(Number.isFinite)
      || !(error instanceof ExpeditionStall || RETOOLABLE_OVERWORLD.test(error?.message ?? ''))) return null;
  const prior = checkpoint.fieldRecovery;
  const here = [player.position.x, player.position.y, player.position.z].map(Math.floor);
  const nearby = point => Math.hypot(point[0] - here[0], point[2] - here[2]) < 8;
  const failedZones = [...(prior?.failedZones ?? []).filter(point => !nearby(point)), here].slice(-12);
  const fieldRecovery = {
    attempts: (prior?.attempts ?? 0) + 1,
    failedZones, reason: error.message, previousPhase: checkpoint.phase,
    previousCamp: checkpoint.camp?.bed ?? prior?.previousCamp,
    lastSight: sighting ?? prior?.lastSight,
    abandonedLoadout: abandonDroppedLoadout ? checkpoint.recoveryDestination : prior?.abandonedLoadout,
  };
  const oreExhausted = /^Could not earn enough reachable iron ore/i.test(error.message);
  const noFurnaceFooting = error.message === 'Could not reach dry footing with room for the iron furnace';
  if (checkpoint.stage !== 'expedition' && checkpoint.phase === 'iron' && checkpoint.camp?.table && checkpoint.dog
      && (oreExhausted || noFurnaceFooting)) {
    const next = { ...checkpoint, fieldRecovery, gameTime: player.gameTime };
    delete next.quarry;
    delete next.quarryLanding;
    delete next.reenterQuarry;
    if (oreExhausted) delete next.productiveQuarry;
    else fieldRecovery.smeltAtCamp = true;
    return next;
  }
  return {
    owner: checkpoint.owner, bridgeFingerprint: checkpoint.bridgeFingerprint,
    stage: checkpoint.stage, phase: 'starter', gameTime: player.gameTime,
    dog: checkpoint.dog, fieldRecovery,
  };
}
