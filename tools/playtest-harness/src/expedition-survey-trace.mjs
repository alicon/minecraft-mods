import { createHash } from 'node:crypto';
import { appendFileSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

function blockCounts({ cells, matches, data, palette, layers, legend }) {
  const counts = new Map();
  for (const { b } of cells ?? []) counts.set(b, (counts.get(b) ?? 0) + 1);
  for (const { name, count } of matches ?? []) counts.set(name, count);
  if (data && palette) {
    const runs = Buffer.from(data, 'base64');
    for (let cursor = 0; cursor + 4 <= runs.length; cursor += 4) {
      const run = runs.readUInt32BE(cursor);
      const block = palette[run & 4095];
      counts.set(block, (counts.get(block) ?? 0) + (run >>> 12));
    }
  }
  if (layers && legend) {
    for (const layer of layers) {
      for (const symbol of layer) {
        const block = legend[symbol];
        if (block) counts.set(block, (counts.get(block) ?? 0) + 1);
      }
    }
  }
  return Object.fromEntries(counts);
}

export function recordSurveys(report) {
  const recorded = new Map();
  const path = join(report, 'surveys.jsonl.gz');
  return (name, observation, ok) => {
    if (!ok || (name !== 'get_blocks' && name !== 'scan_blocks') || !observation) return observation;

    const { cells, matches, data, layers, layerY, howToRead, palette, legend, ...summary } = observation;
    if (!cells && !matches && !data && !layers) return observation;
    const payload = JSON.stringify(observation);
    const sha256 = createHash('sha256').update(payload).digest('hex');
    if (!recorded.has(sha256)) {
      const block = gzipSync(`{"sha256":"${sha256}","observation":${payload}}\n`, { level: 1 });
      const offset = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
      appendFileSync(path, block);
      recorded.set(sha256, { sha256, offset, length: block.length });
    }
    return { ...summary, countsByBlock: blockCounts({ cells, matches, data, palette, layers, legend }), survey: recorded.get(sha256) };
  };
}

// Historical traces have the full survey inline.
export async function readSurvey(report, observation) {
  const survey = observation?.survey;
  if (!survey) return observation;
  const file = await open(join(report, 'surveys.jsonl.gz'), 'r');
  try {
    const packed = Buffer.alloc(survey.length);
    const { bytesRead } = await file.read(packed, 0, packed.length, survey.offset);
    if (bytesRead !== packed.length) throw new Error('Incomplete terrain survey');
    const record = JSON.parse(gunzipSync(packed));
    if (record.sha256 !== survey.sha256) throw new Error('Wrong terrain survey at the recorded offset');
    return record.observation;
  } finally {
    await file.close();
  }
}
