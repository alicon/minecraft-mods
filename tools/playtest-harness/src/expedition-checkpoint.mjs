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
