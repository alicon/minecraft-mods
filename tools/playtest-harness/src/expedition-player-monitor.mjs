import { appendFile, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

const decisions = 'player-decision-dispositions.jsonl';
const violations = 'mushroom-violations.jsonl';
const shelterGoals = new Map();

function position(value) {
  const point = Array.isArray(value) ? value : [value?.x, value?.y, value?.z];
  return point.length === 3 && point.every(Number.isFinite) ? point : null;
}

async function append(report, file, event) {
  try {
    await appendFile(join(report, file), JSON.stringify(event) + '\n', { mode: 0o600 });
  } catch (error) {
    console.error(`Player monitor could not append ${file}: ${error.code ?? 'write failed'}`);
  }
}

function reportViolation(report, id, detail, owner, thresholds) {
  if (!Number.isSafeInteger(owner.tick)) return;
  return append(report, violations, { subject: 'player', tick: owner.tick, id, detail,
    owner_pos: position(owner.position), dimension: owner.dimension ?? null,
    dog_uuid: null, dog_pos: null, dog_dimension: null, snapshot: null, thresholds });
}

export async function withPlayerShelterGoal(work, status = process.env.MUSHROOM_EXPEDITION_STATUS) {
  if (!status || !isAbsolute(status)) return work();
  const report = dirname(status);
  const owner = (await readFile(join(report, 'controller-owner'), 'utf8').catch(() => '')).trim();
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(owner)) return work();
  const marker = join(report, `player-shelter-goal-${owner}`);
  const depth = shelterGoals.get(marker) ?? 0;
  shelterGoals.set(marker, depth + 1);
  try {
    if (depth === 0) await writeFile(marker, '', { mode: 0o600 }).catch(() => {});
    return await work();
  } finally {
    const left = shelterGoals.get(marker) - 1;
    if (left > 0) shelterGoals.set(marker, left);
    else {
      shelterGoals.delete(marker);
      await unlink(marker).catch(() => {});
    }
  }
}

export function adviceStreak() {
  let sequence = [];
  return function record(row) {
    if (row.accepted) {
      sequence = [];
      return;
    }
    if (sequence.at(-1)?.goal !== row.goal) sequence = [];
    if (sequence.length === 3 || sequence.some(prior => prior.id === row.id)) return;
    sequence.push(row);
    if (sequence.length === 3) return { goal: row.goal, consecutive: 3,
      decision_ids: sequence.map(item => item.id), conditions: sequence.map(item => item.blocked_by) };
  };
}

export async function monitorAdvice(report, source) {
  const observe = adviceStreak();
  const known = new Set();
  let pending;
  const prior = await readFile(join(report, decisions), 'utf8').catch(() => '');
  for (const line of prior.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (row?.source !== source || typeof row.accepted !== 'boolean' || typeof row.id !== 'string'
          || known.has(row.id)) continue;
      known.add(row.id);
      observe(row);
    } catch { /* Ignore partial records from interrupted writes. */ }
  }

  async function settle(advice, accepted, { tick, blocked_by: blocked, from, position: location } = {}) {
    if (!advice?.id || pending?.id !== advice.id || known.has(advice.id)) return;
    const current = pending;
    pending = undefined;
    known.add(current.id);
    const condition = accepted ? null : blocked ?? current.blocked ?? 'no-action-started';
    const row = { at: new Date().toISOString(), id: current.id, source, goal: current.goal, accepted,
      blocked_by: condition, tick: Number.isSafeInteger(tick) ? tick : current.tick,
      position: position(location ?? from ?? current.position), dimension: current.dimension };
    await append(report, decisions, row);
    const repeated = observe(row);
    if (repeated) await reportViolation(report, 'P4-advice-dropped',
      'Three consecutive selections of the same goal ended before a matching action started', row, repeated);
  }

  return {
    async selected(advice, owner) {
      if (known.has(advice.id) || pending?.id === advice.id) return;
      if (pending) await settle(pending, false, { tick: owner.tick, blocked_by: pending.blocked ?? 'superseded-before-action' });
      pending = { id: advice.id, goal: advice.goal, tick: owner.tick, position: owner.position,
        dimension: owner.dimension ?? null, blocked: null };
      if (advice.goal === 'continue') await settle(advice, true);
    },
    blocked(advice, condition, tick) {
      if (pending?.id !== advice.id) return;
      pending.blocked = condition;
      if (Number.isSafeInteger(tick)) pending.tick = tick;
    },
    settle,
  };
}

export function monitorPlayerLoop(report) {
  const repeated = new Map();
  let player;
  let lastPosition;
  let lastInventory;
  return {
    observe(action, value) {
      if (action === 'observe' && value?.inWorld && !value.dead && position(value.position)) {
        const current = JSON.stringify([value.dimension, ...position(value.position).map(Math.floor)]);
        if (current !== lastPosition) repeated.clear();
        lastPosition = current;
        player = { tick: value.gameTime, position: value.position, dimension: value.dimension };
      } else if (action === 'get_inventory' && Array.isArray(value?.slots)) {
        const inventory = new Map();
        for (const item of value.slots) {
          if (typeof item?.id === 'string' && Number.isFinite(item.count)) {
            inventory.set(item.id, (inventory.get(item.id) ?? 0) + item.count);
          }
        }
        const current = JSON.stringify([...inventory].sort());
        if (current !== lastInventory) repeated.clear();
        lastInventory = current;
      } else if (action === 'observe' && player) {
        repeated.clear();
        player = undefined;
      }
    },
    async narrate(kind, line) {
      if (kind === 'Milestone' || kind === 'Result') {
        repeated.clear();
        return;
      }
      if (!player || !lastInventory || (kind !== 'Objective' && kind !== 'Decision')) return;
      const key = `${kind}: ${line.replace(/\s+/g, ' ').trim()}`;
      const count = (repeated.get(key) ?? 0) + 1;
      if (!repeated.has(key) && repeated.size >= 100) repeated.delete(repeated.keys().next().value);
      repeated.set(key, count);
      if (count === 5) await reportViolation(report, 'P5-loop',
        'The same line repeated five times with no observed progress', player, { repetitions: 5, line: key });
    },
  };
}

// Only count the native mover naming the same obstacle on successive attempts.
export function obstacleNoticer() {
  let streak;
  let spoke = -Infinity;
  const lines = new Set();
  return (name, observation, now = performance.now()) => {
    if (name !== 'go_to') return;
    const match = observation?.arrived === false &&
      /^blocked by minecraft:([a-z0-9_]+) at (-?\d+,-?\d+,-?\d+)\b/.exec(observation.reason);
    if (!match) {
      streak = undefined;
      return;
    }
    if (match[0] !== streak?.key || now - streak.start > 30_000) {
      streak = { key: match[0], start: now, count: 0 };
    }
    if (++streak.count !== 3) return;
    const event = { kind: 'repeated_block', count: streak.count, position: match[2].split(',').map(Number),
      block: match[1], durationMs: Math.round(now - streak.start) };
    const line = 'Three tries against this ' + match[1].replaceAll('_', ' ') + '. I think it’s winning.';
    if (now - spoke >= 30_000 && !lines.has(line)) {
      event.line = line;
      lines.add(line);
      spoke = now;
    }
    return event;
  };
}
