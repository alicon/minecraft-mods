'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

for (const [name, args, statuses] of [
  ['rejects an ambiguous target before launching the client', ['--bds-port', '19491', '--test-realm-id', '1'], ['setup_failed']],
  ['preserves the first visit if the rejoin receives no terrain', ['--bds-port', '19491'], ['passed', 'failed']]
]) {
  test(name, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bedrock-rejoin-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const mock = path.join(dir, 'client');
    fs.writeFileSync(mock, `#!/usr/bin/env node
const fs = require('node:fs');
const state = __filename + '.visited';
const receipt = {world: 'fixture', protocol: 2259, route: 'loopback NetherNet'};
if (!fs.existsSync(state)) receipt.chunk = [0, 0];
fs.writeFileSync(state, '1');
console.log(JSON.stringify(receipt));
`, { mode: 0o700 });
    const run = spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), '--scenario', 'bedrock-rejoin',
      '--artifacts-dir', dir, ...args], {
      env: {
        ...process.env,
        PATH: [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter),
        BEDROCK_VISIT_BIN: mock,
        BEDROCK_TEST_REALM_ID: '',
        BEDROCK_BDS_PORT: ''
      },
      encoding: 'utf8'
    });
    assert.equal(run.status, 1, run.stderr);
    const report = JSON.parse(fs.readFileSync(run.stdout.trim(), 'utf8'));
    assert.equal(report.ok, false);
    assert.equal(report.complete, true);
    assert.deepEqual(report.cases.map(c => c.status), statuses);
    assert.equal(fs.existsSync(mock + '.visited'), statuses.length === 2);
  });
}
