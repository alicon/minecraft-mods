export const CAMPAIGN_SAVE_PHASES = ['stone', 'iron', 'nether'];

export function campaignMilestone({ phase, firstIronHome } = {}) {
  if (phase === 'iron' && firstIronHome === true) return 'iron-home';
  if (CAMPAIGN_SAVE_PHASES.includes(phase)) return phase;
}

export function campaignSaveDue(milestone, lastSaved, elapsed, interval, nativeStatus) {
  return nativeStatus === 'ready'
    && Boolean(milestone && (milestone !== lastSaved || (milestone !== 'nether' && elapsed >= interval)));
}
