import { readFile } from 'node:fs/promises';

export const expeditionObjectiveOrder = [
  'replace-pickaxe', 'stone-tools', 'forage', 'arm', 'build-campfire', 'store-supplies',
  'scout-distant', 'scout-local', 'return-home',
];

const defaults = { revision: 0, advice: 'after-stall', stallTicks: 640, order: expeditionObjectiveOrder };

export function parseExpeditionPolicy(text) {
  const candidate = JSON.parse(text);
  if (!candidate || typeof candidate !== 'object' || Object.keys(candidate).sort().join(',') !== 'advice,order,revision,stallTicks'
      || !Number.isSafeInteger(candidate.revision) || candidate.revision < 1
      || !['after-stall', 'prefer', 'off'].includes(candidate.advice)
      || !Number.isInteger(candidate.stallTicks) || candidate.stallTicks < 120 || candidate.stallTicks > 2_400
      || !Array.isArray(candidate.order) || new Set(candidate.order).size !== expeditionObjectiveOrder.length
      || candidate.order.length !== expeditionObjectiveOrder.length
      || !candidate.order.every(name => expeditionObjectiveOrder.includes(name))) throw new Error('Invalid expedition policy');
  return candidate;
}

export function expeditionPlanner() {
  let policy = defaults;
  let active;
  let checked;
  let result;
  const deferredUntil = new Map();
  let needsAlternative = false;
  return {
    async readPolicy(path) {
      const text = await readFile(path, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (text === checked) return;
      checked = text;
      if (text === undefined) return;
      try {
        const proposed = parseExpeditionPolicy(text);
        if (proposed.revision <= policy.revision) throw new Error('Policy revision must increase');
        policy = proposed;
        if (active) result = { objective: active.name, status: 'policy replaced' };
        active = undefined;
        deferredUntil.clear();
        needsAlternative = false;
        return { status: 'applied', revision: policy.revision, advice: policy.advice, order: policy.order };
      } catch (error) {
        return { status: 'rejected', revision: policy.revision, reason: error.message };
      }
    },
    choose({ tick, tasks, urgent, suggestion }) {
      if (active) {
        const task = tasks[active.name];
        let status;
        if (task?.done) status = 'completed';
        else if (urgent && urgent !== active.name) status = 'interrupted';
        else if (!task?.available && urgent !== active.name) status = 'unavailable';
        else if (task?.progress > active.progress) {
          active.progress = task.progress;
          active.lastProgress = tick;
        } else if (tick - active.lastProgress >= policy.stallTicks) {
          status = 'stalled';
          deferredUntil.set(active.name, tick + policy.stallTicks);
          needsAlternative = true;
        }
        if (status) {
          result = { objective: active.name, status };
          active = undefined;
        }
      }
      if (!active) {
        const eligible = name => tasks[name]?.available && tick >= (deferredUntil.get(name) ?? 0);
        const useAdvice = suggestion && eligible(suggestion.name)
          && (policy.advice === 'prefer' || policy.advice === 'after-stall' && needsAlternative);
        const name = urgent ?? (useAdvice ? suggestion.name : policy.order.find(eligible));
        if (name) {
          active = { name, lastProgress: tick, progress: tasks[name]?.progress ?? 0,
            adviceId: useAdvice && !urgent ? suggestion.id : undefined };
          if (!urgent) needsAlternative = false;
        }
      }
      const previous = result;
      result = undefined;
      return { objective: active?.name, adviceId: active?.adviceId, revision: policy.revision, previous };
    },
  };
}
