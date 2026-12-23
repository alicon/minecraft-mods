const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, rm, stat } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { gzipSync } = require('node:zlib');

test('compact survey rows preserve full geometry in one compressed copy per payload', async () => {
  const { readSurvey, recordSurveys } = await import('./expedition-survey-trace.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-surveys-'));
  try {
    const record = recordSurveys(report);
    const terrain = {
      origin: [32, 12, -60], size: [39, 13, 39],
      cells: Array.from({ length: 12_000 }, (_, i) => ({
        x: (i % 39) + 32, y: Math.floor(i / (39 * 39)) + 12, z: Math.floor(i / 39) % 39 - 60,
        b: i % 2 ? 'minecraft:stone' : 'minecraft:cave_air',
      })),
    };
    const summary = record('get_blocks', terrain, true);
    assert.equal(summary.cells, undefined);
    assert.ok(JSON.stringify(summary).length < 500);
    assert.deepEqual(summary.origin, terrain.origin);
    assert.deepEqual(summary.size, terrain.size);
    assert.deepEqual(summary.countsByBlock, { 'minecraft:stone': 6000, 'minecraft:cave_air': 6000 });
    assert.equal(summary.survey.sha256, createHash('sha256').update(JSON.stringify(terrain)).digest('hex'));

    // A block survey is often the largest part of a trial. Compare like-for-like rows on this Node build.
    const row = JSON.stringify({ sha256: summary.survey.sha256, observation: terrain }) + '\n';
    assert.ok(summary.survey.length < gzipSync(row, { level: 1 }).length * 0.9);

    const scan = { centerRadius: 16, matches: [{ name: 'minecraft:iron_ore', count: 1, positions: [[32, 13, -58]] }] };
    const second = record('scan_blocks', scan, true);
    assert.deepEqual(second.countsByBlock, { 'minecraft:iron_ore': 1 });
    assert.equal(second.survey.offset, summary.survey.length);
    assert.deepEqual(record('get_blocks', terrain, true), summary);
    assert.equal((await stat(join(report, 'surveys.jsonl.gz'))).size, second.survey.offset + second.survey.length);
    assert.deepEqual(await readSurvey(report, second), scan);
    assert.deepEqual(await readSurvey(report, summary), terrain);
    assert.strictEqual(await readSurvey(report, terrain), terrain);

    const error = { message: 'no world loaded' };
    assert.strictEqual(record('get_blocks', error, false), error);
    assert.strictEqual(record('observe', terrain, true), terrain);
  } finally {
    await rm(report, { recursive: true, force: true });
  }
});
