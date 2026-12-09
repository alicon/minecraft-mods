const fs = require('node:fs');
const path = require('node:path');
const { setTimeout } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');

const [root, ...portStrings] = process.argv.slice(2);
const ports = portStrings.map(Number);
if (!root || !ports.length || ports.some(port => !Number.isInteger(port) || port < 1024 || port > 65535)) {
  throw new Error('Usage: node measure-scale.cjs QA_ROOT PORT [...]');
}

async function measure(port) {
  const work = path.join(root, `expedition-5856690-client-${port}`);
  const config = JSON.parse(fs.readFileSync(path.join(work,
    'mods/mushroom-the-yorkie/build/run/clientGameTest/config/mcagent.json'), 'utf8'));
  if (config.port !== port || config.bindAddress !== '127.0.0.1' || config.allowCommands !== false) {
    throw new Error('Unexpected native bridge configuration');
  }
  let id = 0;
  let session;
  async function rpc(method, params) {
    const headers = { Authorization: `Bearer ${config.authToken}`, 'Content-Type': 'application/json' };
    if (session) headers['Mcp-Session-Id'] = session;
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(3000),
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    if (!response.ok) throw new Error(`Local observation HTTP ${response.status}`);
    session = response.headers.get('Mcp-Session-Id') ?? session;
    const reply = await response.json();
    if (reply.error || reply.result?.isError) throw new Error('Native observation rejected');
    return reply.result;
  }
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'read-only-scale-probe', version: '1' } });
  const samples = [];
  for (let i = 0; i <= 12; i += 1) {
    const start = performance.now();
    const result = await rpc('tools/call', { name: 'observe', arguments: {} });
    const end = performance.now();
    const state = result.structuredContent ?? result.content;
    if (!Number.isFinite(state?.gameTime) || !state.inWorld) throw new Error('Missing native game clock');
    samples.push({ at: (start + end) / 2, latency: end - start, tick: state.gameTime });
    if (i < 12) await setTimeout(3000);
  }
  const [first, last] = [samples[0], samples.at(-1)];
  const seconds = (last.at - first.at) / 1000;
  const latency = samples.map(sample => sample.latency).sort((a, b) => a - b);
  return { port, seconds, ticks_per_second: (last.tick - first.tick) / seconds,
    p95_observe_ms: latency[Math.ceil(latency.length * .95) - 1] };
}

Promise.all(ports.map(port => measure(port)
  .catch(error => ({ port, error: error.message }))))
  .then(results => console.log(JSON.stringify(results)));
