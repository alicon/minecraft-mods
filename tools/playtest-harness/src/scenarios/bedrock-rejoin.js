'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { runCases } = require('../scenario-runner');

const execute = promisify(execFile);

function targetArgs(port, realm) {
  if (Boolean(port) === Boolean(realm)) throw new Error('Specify one disposable --bds-port or --test-realm-id.');
  const value = port || realm;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || (port && Number(value) > 65535)) {
    throw new Error('Invalid Bedrock target.');
  }
  return [port ? '-bds-port' : '-test-realm-id', String(value)];
}

async function runStandalone({ bdsPort, testRealmId, artifactsDir }) {
  await fs.mkdir(artifactsDir, { recursive: true });
  const directory = await fs.mkdtemp(path.resolve(artifactsDir, 'bedrock-rejoin-'));
  const reportFile = path.join(directory, 'report.json');
  const client = process.env.BEDROCK_VISIT_BIN || path.join(os.homedir(), 'Library/Application Support/MushroomQA/bin/bedrock-visit');
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  let first;
  const cases = ['join', 'rejoin'].map(name => ({
    name,
    stopOnFailure: true,
    setup: async () => {
      const target = targetArgs(bdsPort, testRealmId);
      await fs.access(client, fs.constants.X_OK);
      return target;
    },
    run: async target => {
      const { stdout } = await execute(client, target, { timeout: 100000, killSignal: 'SIGKILL', signal: controller.signal });
      const visit = JSON.parse(stdout);
      if (!visit.world || !Number.isInteger(visit.protocol) || !visit.route ||
          !Array.isArray(visit.chunk) || visit.chunk.length !== 2 || !visit.chunk.every(Number.isInteger)) {
        throw new Error('Client exited without a complete spawn and terrain receipt.');
      }
      if (first && (visit.world !== first.world || visit.protocol !== first.protocol)) {
        const error = new Error('World or protocol changed between visits.');
        error.observed = visit;
        throw error;
      }
      first = visit;
      return visit;
    }
  }));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const report = await runCases(cases, {
      reportFile,
      metadata: { scenario: 'bedrock-rejoin', client: 'gophertunnel', platform: process.platform,
        input: 'Bedrock protocol', target: testRealmId ? { testRealmId } : { bdsPort } }
    });
    console.log(reportFile);
    if (!report.ok) throw new Error(report.cases.at(-1).error);
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

module.exports = { description: 'Join a disposable Bedrock server or test Realm twice and observe terrain.', runStandalone };
