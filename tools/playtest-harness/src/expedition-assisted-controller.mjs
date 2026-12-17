import assert from 'node:assert/strict';
import { bridgeRequestTimeout } from './bridge-request-deadline.mjs';
import { enableRestoredReflexes } from './expedition-startup-reflexes.mjs';
import { fork } from 'node:child_process';
import { appendFile, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, isAbsolute, join } from 'node:path';

const gameplay = new Set([
  'observe', 'get_blocks', 'scan_blocks', 'get_entities', 'get_inventory', 'get_chat', 'can_reach',
  'move', 'go_to', 'look', 'cover_retreat', 'break_block', 'place_block', 'interact_block', 'attack_entity',
  'interact_entity', 'use_item', 'select_slot', 'get_container', 'click_slot', 'transfer_items',
  'get_recipes', 'craft', 'set_reflexes', 'stop',
]);

// Jobs use the IPC channel for input. A lost runner also ends the job process.
if (process.send) process.once('disconnect', () => process.exit(1));

export function assistedAction(name, args = {}) {
  assert.ok(process.send && process.connected, 'Launch the assisted job through the expedition runner');
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const receive = result => {
      if (result?.id !== id) return;
      cleanup();
      if (result.error) reject(new Error(result.error));
      else resolve(result.observation);
    };
    const disconnected = () => {
      cleanup();
      reject(new Error('The expedition runner closed the job'));
    };
    const cleanup = () => {
      process.off('message', receive);
      process.off('disconnect', disconnected);
    };
    process.on('message', receive);
    process.on('disconnect', disconnected);
    process.send({ id, name, args }, error => {
      if (error) disconnected();
    });
  });
}

export async function runAssistedJob({ status, owner, script, trace, errors }) {
  const report = dirname(status);
  const limit = Number(process.env.MUSHROOM_EXPEDITION_ASSISTED_SECONDS || 300);
  const continuous = process.env.MUSHROOM_EXPEDITION_ASSISTED_CONTINUOUS === '1';
  assert.ok(isAbsolute(script) && Number.isInteger(limit) && limit >= 1 && limit <= 900,
    'The assisted job requires an absolute script path and a 1–900 second limit');
  const owns = async () => await readFile(join(report, 'controller-owner'), 'utf8') === owner;
  const log = async (event, fields = {}) => {
    const at = new Date().toISOString();
    await trace.write(JSON.stringify({ at, action: event, ...fields }) + '\n');
  };
  let child, deadline, heartbeat, shutdown, pending, session, requestId = 0, outcome;
  let accepting = false;
  const configPath = new URL('../../../mods/mushroom-the-yorkie/build/run/clientGameTest/config/mcagent.json', import.meta.url);
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  assert.ok(config.bindAddress === '127.0.0.1' && config.allowCommands === false && config.authToken
    && Number.isInteger(config.port) && config.port >= 1024 && config.port <= 65535, 'The bridge is not dedicated to local Survival');
  const rpc = async (method, params, timeout = bridgeRequestTimeout(method, params)) => {
    const headers = { Authorization: 'Bearer ' + config.authToken, 'Content-Type': 'application/json' };
    if (session) headers['Mcp-Session-Id'] = session;
    const response = await fetch('http://127.0.0.1:' + config.port + '/mcp', {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({ jsonrpc: '2.0', id: ++requestId, method, params }),
    });
    if (!response.ok) throw new Error('The local bridge returned HTTP ' + response.status);
    session = response.headers.get('Mcp-Session-Id') ?? session;
    const data = await response.json();
    if (data.error || data.result?.isError) throw new Error(data.error?.message || data.result.content?.[0]?.text || 'Native input failed');
    return data.result;
  };
  const action = async (name, args, timeout) => {
    const result = await rpc('tools/call', { name, arguments: args }, timeout);
    return result?.structuredContent ?? JSON.parse(result.content[0].text);
  };
  function requestShutdown(reason) {
    if (shutdown) return;
    shutdown = reason;
    accepting = false;
    const active = child;
    if (!active) return;
    active.kill();
    setTimeout(() => active.kill('SIGKILL'), 2000).unref();
  }

  function startDriver(env) {
    const worker = fork(script, [], { env, stdio: ['ignore', trace.fd, errors.fd, 'ipc'], windowsHide: true, execArgv: [] });
    child = worker;
    accepting = true;
    worker.on('message', message => {
      if (child !== worker || !worker.connected || !accepting || typeof message?.id !== 'string') return;
      const send = value => {
        if (worker.connected) worker.send({ id: message.id, ...value }, () => {});
      };
      if (pending || !gameplay.has(message.name)) {
        send({ error: 'This job may issue one supported gameplay action at a time' });
        return;
      }
      pending = (async () => {
        if (!await owns() || !accepting) throw new Error('This job no longer owns input');
        const observation = await action(message.name, message.args);
        await log(message.name, { ok: true, observation });
        send({ observation });
      })().catch(error => send({ error: error.message })).finally(() => { pending = null; });
    });
    return new Promise(resolve => {
      worker.once('error', error => resolve({ code: null, error: error.message }));
      worker.once('exit', (code, signal) => resolve({ code, signal }));
    });
  }

  try {
    assert.ok(await owns(), 'The launcher lost ownership before the assisted job started');
    const nativePid = continuous ? Number(await readFile(join(report, 'assisted-client.pid'), 'utf8')) : null;
    if (continuous) assert.ok(Number.isSafeInteger(nativePid) && nativePid > 1, 'Missing native client process ID');
    const pulse = async () => {
      if (!await owns() || await readFile(status, 'utf8') !== 'ready') {
        requestShutdown('ownership-lost');
        return;
      }
      if (continuous) {
        try {
          process.kill(nativePid, 0);
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
          requestShutdown('native-client-exited');
          return;
        }
        const stopRequested = await stat(join(report, 'assisted-stop-request')).then(() => true, error => {
          if (error.code !== 'ENOENT') throw error;
          return false;
        });
        if (stopRequested) {
          requestShutdown('requested-stop');
          return;
        }
      }
      await writeFile(join(report, 'assisted-runner-heartbeat'), '');
    };
    await pulse();
    heartbeat = setInterval(() => pulse().catch(() => {}), 3000);
    if (!continuous) deadline = setTimeout(() => requestShutdown('deadline'), limit * 1000);

    let bridgeRetries = 0;
    while (!shutdown) {
      try {
        await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {},
          clientInfo: { name: 'managed-expedition', version: '1' } }, 5000);
        break;
      } catch (error) {
        if (!continuous) throw error;
        if (!bridgeRetries++) await log('assisted_bridge_retry', { error: error.message });
        session = null;
        await delay(Math.min(bridgeRetries * 1000, 10000));
        await pulse();
      }
    }
    if (!shutdown) await enableRestoredReflexes(report, action);
    const objective = (process.env.MUSHROOM_EXPEDITION_ASSISTED_OBJECTIVE || 'Run the assisted Survival scenario.')
      .replace(/\s+/g, ' ').slice(0, 180);
    await appendFile(join(report, 'playtest.log'), `[${new Date().toISOString()}] Objective | ${objective}\n`);
    await log('assisted_job_started', { continuous });
    const env = { ...process.env };
    delete env.OPENROUTER_API_KEY;
    delete env.MUSHROOM_EXPEDITION_CONTROLLER_OWNER;
    delete env.MUSHROOM_EXPEDITION_STATUS;
    env.MUSHROOM_ASSISTED_REPORT = report;
    let exits = 0;
    while (!shutdown) {
      const started = Date.now();
      outcome = await startDriver(env);
      accepting = false;
      if (child?.connected) child.disconnect();
      await pending;
      child = null;
      if (!continuous || shutdown) break;
      await pulse();
      if (shutdown) break;
      exits = Date.now() - started >= 60000 ? 1 : exits + 1;
      await log('assisted_driver_replan', { ...outcome, consecutiveExits: exits });
      await appendFile(join(report, 'playtest.log'),
        `[${new Date().toISOString()}] Campaign | Driver stopped. Retaining this world and re-observing before continuing.\n`);
      await action('stop', {}, 2000).catch(() => {});
      await delay(Math.min(1000 * exits, 10000));
      await pulse();
    }
  } catch (error) {
    outcome = { code: null, error: error.message };
  } finally {
    accepting = false;
    clearTimeout(deadline);
    clearInterval(heartbeat);
    if (child?.connected) child.disconnect();
    await pending;
  }
  const succeeded = shutdown === 'requested-stop' || (!continuous && outcome?.code === 0 && !shutdown);
  const result = { ...outcome, reason: shutdown || (succeeded ? 'completed' : 'controller-exited') };
  await log('assisted_job_exited', result);
  if (await owns() && await readFile(status, 'utf8') === 'ready') {
    // The native client owns world close. This decision is independent of a child script's cleanup.
    await action('stop', {}, 2000).catch(() => {});
    await writeFile(join(report, 'assisted-job-result.json'), JSON.stringify(result));
    const pendingStatus = `${status}.${process.pid}.assisted`;
    await writeFile(pendingStatus, succeeded ? 'finished' : 'failed');
    await rename(pendingStatus, status);
  }
  return succeeded ? 0 : 1;
}
