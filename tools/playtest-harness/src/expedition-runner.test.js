const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { cp, mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { basename, dirname, join, resolve } = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');

const run = promisify(execFile);

test('the first iron return and Overworld Nether departure each receive a checkpoint', async () => {
  const { campaignMilestone, campaignSaveDue, milestoneRank } = await import('./expedition-checkpoint.mjs');
  const interval = 15 * 60_000;
  const iron = campaignMilestone({ phase: 'iron' });
  const ironHome = campaignMilestone({ phase: 'iron', firstIronHome: true });
  const ironPickaxe = campaignMilestone({ phase: 'iron', firstIronHome: true, earnedIronPickaxe: true });
  const filledBucket = campaignMilestone({
    phase: 'iron', firstIronHome: true, earnedIronPickaxe: true, hasWaterBucket: true,
  });
  const portalSite = campaignMilestone({ phase: 'portal-site' });
  const nether = campaignMilestone({ phase: 'nether', firstIronHome: true });
  assert.equal(iron, 'iron');
  assert.equal(ironHome, 'iron-home');
  assert.equal(ironPickaxe, 'iron-pickaxe');
  assert.equal(filledBucket, 'filled-bucket');
  assert.equal(portalSite, 'portal-site');
  assert.ok(milestoneRank(filledBucket) > milestoneRank(ironPickaxe));
  assert.ok(milestoneRank(portalSite) > milestoneRank(filledBucket));
  assert.ok(milestoneRank(nether) > milestoneRank(portalSite));
  assert.equal(nether, 'nether');
  assert.equal(campaignSaveDue(ironHome, iron, 1, interval, 'ready'), true);
  assert.equal(campaignSaveDue(ironHome, ironHome, interval, interval, 'ready'), true);
  assert.equal(campaignSaveDue(ironPickaxe, ironHome, 1, interval, 'ready'), true);
  assert.equal(campaignSaveDue(filledBucket, ironPickaxe, 1, interval, 'ready'), true);
  assert.equal(campaignSaveDue(portalSite, filledBucket, 1, interval, 'ready'), true);
  assert.equal(campaignSaveDue(nether, portalSite, 1, interval, 'ready'), true);
  assert.equal(campaignSaveDue(nether, ironHome, 1, interval, 'ready'), true);
  assert.equal(campaignSaveDue(nether, nether, interval, interval, 'ready'), false);
  assert.equal(campaignSaveDue(campaignMilestone({ phase: 'end-dragon' }), nether, interval, interval, 'ready'), false);
});

test('an overdue checkpoint waits for the native ready state during gear recovery', async () => {
  const { campaignSaveDue } = await import('./expedition-checkpoint.mjs');
  const interval = 15 * 60_000;
  assert.equal(campaignSaveDue('iron', 'stone', interval, interval, 'resuming'), false);
  assert.equal(campaignSaveDue('iron', 'stone', interval, interval, 'held'), false);
  assert.equal(campaignSaveDue('iron', 'stone', interval, interval, 'ready'), true);
});

test('a launcher extracted from a Git archive records the exact source revision', {
  skip: process.platform === 'win32',
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-source-'));
  try {
    const checkout = join(root, 'checkout');
    const extracted = join(root, 'extracted');
    await mkdir(join(checkout, 'scripts'), { recursive: true });
    await mkdir(extracted);
    const launcher = 'scripts/run-mushroom-java-survival.sh';
    await cp(resolve(__dirname, '../../../', launcher), join(checkout, launcher));
    await cp(resolve(__dirname, '../../../.gitattributes'), join(checkout, '.gitattributes'));
    await writeFile(join(checkout, 'gradlew'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await run('git', ['init', '-q'], { cwd: checkout });
    await run('git', ['add', '.'], { cwd: checkout });
    await run('git', ['-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', '-c', 'commit.gpgSign=false',
      'commit', '-qm', 'Fixture'], { cwd: checkout });
    const { stdout: revision } = await run('git', ['rev-parse', 'HEAD'], { cwd: checkout });
    const archive = join(root, 'source.tar');
    await run('git', ['archive', '-o', archive, 'HEAD'], { cwd: checkout });
    await run('tar', ['-xf', archive], { cwd: extracted });
    const bridge = join(root, 'bridge.jar');
    await writeFile(bridge, '');
    const failure = await run('sh', [launcher, bridge], {
      cwd: extracted,
      env: { ...process.env, MUSHROOM_EXPEDITION_NODE: process.execPath, MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
    }).catch(error => error);
    assert.equal(failure.code, 1);
    assert.equal(await readFile(join(failure.stdout.trim(), 'source-build.txt'), 'utf8'), `Revision ${revision}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an old launcher does not fail the world after a controller takes over', {
  skip: process.platform === 'win32',
  timeout: 25_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-owner-'));
  try {
    const scripts = join(root, 'scripts');
    const launcher = join(scripts, 'run-mushroom-java-survival.sh');
    await mkdir(scripts);
    await cp(resolve(__dirname, '../../../scripts/run-mushroom-java-survival.sh'), launcher);
    const bridge = join(root, 'bridge.jar');
    await writeFile(bridge, '');
    await writeFile(join(root, 'gradlew'), [
      '#!/bin/sh',
      'printf ready > "$MUSHROOM_EXPEDITION_STATUS"',
      'attempt=0',
      'while [ "$attempt" -lt 150 ]; do',
      '  case "$(cat "$MUSHROOM_EXPEDITION_STATUS")" in',
      '    finished) exit 0 ;;',
      '    failed) exit 1 ;;',
      '  esac',
      '  sleep 0.1',
      '  attempt=$((attempt + 1))',
      'done',
      'exit 1',
    ].join('\n'), { mode: 0o755 });
    const oldController = join(root, 'controller');
    await writeFile(oldController, [
      '#!/bin/sh',
      'case "$1" in */expedition-live-controller.mjs) ;; *) exit 0 ;; esac',
      'printf "{}" > "$(dirname "$MUSHROOM_EXPEDITION_STATUS")/controller-checkpoint.json"',
      'printf replacement > "$(dirname "$MUSHROOM_EXPEDITION_STATUS")/controller-owner"',
      '(',
      '  sleep 1',
      '  if [ "$(cat "$MUSHROOM_EXPEDITION_STATUS")" = ready ]; then',
      '    printf finished > "$MUSHROOM_EXPEDITION_STATUS"',
      '  fi',
      ') </dev/null >/dev/null 2>&1 &',
      'exit 1',
    ].join('\n'), { mode: 0o755 });
    const { stdout } = await run('sh', [launcher, bridge], {
      cwd: root,
      timeout: 20_000,
      env: {
        ...process.env,
        MUSHROOM_EXPEDITION_REPORT_ROOT: join(root, 'reports'),
        MUSHROOM_EXPEDITION_NODE: oldController,
        MUSHROOM_EXPEDITION_LIVE: '1',
        MUSHROOM_EXPEDITION_STAGE: 'iron',
      },
    });
    const report = stdout.trim().split('\n')[0];
    assert.equal(await readFile(join(report, 'controller-owner'), 'utf8'), 'replacement');
    assert.equal(await readFile(join(report, 'status'), 'utf8'), 'finished');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('campaign recovery archives a loss and falls back to the older save after repeated losses', {
  skip: process.platform === 'win32',
  timeout: 30_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-recovery-'));
  try {
    await mkdir(join(root, 'scripts'));
    await writeFile(join(root, 'scripts/run-mushroom-java-survival.sh'), [
      '#!/bin/sh',
      'set -eu',
      'count=0',
      'if [ -f count ]; then read -r count < count; fi',
      'count=$((count + 1))',
      'printf "%s\\n" "$count" > count',
      'report="$PWD/build/playtest-reports/expedition-survival.$count"',
      'mkdir -p "$report/saved-world"',
      'printf "%s\\n" "$report"',
      'touch "$report/saved-world/level.dat"',
      'printf "%s\\n" "${MUSHROOM_EXPEDITION_RESTORE_MANIFEST:-fresh}" >> selected',
      'if [ "$count" -eq 1 ]; then',
      '  for point in campaign-checkpoint-10-2 campaign-checkpoint-20-2; do',
      '    mkdir -p "$report/$point/world"',
      '    touch "$report/$point/world/level.dat" "$report/$point/restore.json"',
      '  done',
      'else',
      '  test -z "${MUSHROOM_EXPEDITION_CHECKPOINT_DRILL:-}"',
      '  touch "$report/restored-checkpoint.json"',
      'fi',
      'if [ "$count" -eq 4 ]; then exit 0; fi',
      'printf "Mushroom was slain by Zombie" > "$report/companion-loss"',
      'exit 1',
    ].join('\n'));
    const { stdout } = await run(process.execPath, [resolve(__dirname, 'expedition-recovery.mjs'), 'bridge.jar'], {
      cwd: root,
      timeout: 25_000,
      env: { ...process.env, MUSHROOM_EXPEDITION_RESTORE_MANIFEST: '', MUSHROOM_EXPEDITION_CHECKPOINT_DRILL: '1' },
    });
    const selected = (await readFile(join(root, 'selected'), 'utf8')).trim().split('\n');
    assert.deepEqual(selected.map(path => path.split('/').at(-2) ?? path), [
      'fresh', 'campaign-checkpoint-20-2', 'campaign-checkpoint-20-2', 'campaign-checkpoint-10-2',
    ]);
    assert.match(stdout, /Archived .*Companion loss/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('campaign recovery retains the newest milestone on owner death or a gameplay stall', {
  timeout: 30_000,
}, async t => {
  for (const failure of ['owner-death', 'gameplay-stall', 'unclassified', 'missing-archive']) {
    await t.test(failure, async () => {
      const root = await mkdtemp(join(tmpdir(), 'expedition-rewind-'));
      try {
        const initial = join(root, 'build/playtest-reports/expedition-survival.initial/campaign-checkpoint-10-2');
        await mkdir(join(initial, 'world'), { recursive: true });
        await writeFile(join(initial, 'restore.json'), '{}');
        await writeFile(join(initial, 'world/level.dat'), '');
        await mkdir(join(root, 'scripts'));
        await writeFile(join(root, 'scripts/run-mushroom-java-survival.sh'),
          '#!/bin/sh\nexec "$MUSHROOM_EXPEDITION_NODE" fixture.cjs\n');
        await writeFile(join(root, 'scripts/run-mushroom-java-survival.ps1'),
          "param([string] $BridgeJar)\n& $env:MUSHROOM_EXPEDITION_NODE fixture.cjs\nexit $LASTEXITCODE\n");
        await writeFile(join(root, 'fixture.cjs'), [
          "const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');",
          "const { join, resolve } = require('node:path');",
          "const count = existsSync('count') ? Number(readFileSync('count', 'utf8')) + 1 : 1;",
          "const failure = process.env.RECOVERY_TEST_FAILURE;",
          "const report = resolve('build', 'playtest-reports', 'expedition-survival.' + count);",
          "writeFileSync('count', String(count));",
          "mkdirSync(join(report, 'saved-world'), { recursive: true });",
          "console.log('Report: ' + report);",
          "const selected = process.env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST || 'fresh';",
          "const reason = process.env.MUSHROOM_EXPEDITION_RECOVERY_REASON || 'initial';",
          "appendFileSync('selected', selected + '|' + reason + '\\n');",
          "writeFileSync(join(report, 'restored-checkpoint.json'), '');",
          "if (failure !== 'missing-archive') writeFileSync(join(report, 'saved-world', 'level.dat'), '');",
          "if (count === 1 && failure === 'gameplay-stall') {",
          "  const latest = join(report, 'campaign-checkpoint-20-2');",
          "  mkdirSync(join(latest, 'world'), { recursive: true });",
          "  writeFileSync(join(latest, 'world', 'level.dat'), '');",
          "  writeFileSync(join(latest, 'restore.json'), '{}');",
          "}",
          "if (failure !== 'unclassified') {",
          "  const marker = failure === 'missing-archive' ? 'owner-death' : failure;",
          "  writeFileSync(join(report, marker), marker);",
          "}",
          "process.exitCode = 1;",
        ].join('\n'));
        await assert.rejects(run(process.execPath, [resolve(__dirname, 'expedition-recovery.mjs'), 'bridge.jar'], {
          cwd: root,
          env: { ...process.env, MUSHROOM_EXPEDITION_NODE: process.execPath,
            MUSHROOM_EXPEDITION_RESTORE_MANIFEST: join(initial, 'restore.json'),
            RECOVERY_TEST_FAILURE: failure },
        }), { code: 1 });
        const selected = (await readFile(join(root, 'selected'), 'utf8')).trim().split('\n').map(line => {
          const [path, reason] = line.split('|');
          return [basename(dirname(path)), reason];
        });
        const latest = failure === 'gameplay-stall' ? 'campaign-checkpoint-20-2' : 'campaign-checkpoint-10-2';
        const expected = [['campaign-checkpoint-10-2', 'initial']];
        if (['owner-death', 'gameplay-stall'].includes(failure)) expected.push([latest, failure], [latest, failure]);
        assert.deepEqual(selected, expected);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});

test('the Windows launcher preserves child exit codes and the closed failed world', {
  skip: process.platform !== 'win32',
  timeout: 20_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition windows launcher '));
  try {
    const scripts = join(root, 'scripts');
    const launcher = join(scripts, 'run-mushroom-java-survival.ps1');
    const harness = join(root, 'tools/playtest-harness/src');
    const save = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/saves/Codex Expedition Survival');
    await Promise.all([scripts, harness, save].map(path => mkdir(path, { recursive: true })));
    await cp(resolve(__dirname, '../../../scripts/run-mushroom-java-survival.ps1'), launcher);
    await writeFile(join(save, 'level.dat'), 'failed world');
    await writeFile(join(root, 'bridge.jar'), '');
    await writeFile(join(root, 'gradlew.bat'),
      '@echo off\r\n"%MUSHROOM_EXPEDITION_NODE%" fake-client.cjs\r\nexit /b %ERRORLEVEL%\r\n');
    await writeFile(join(root, 'fake-client.cjs'), [
      "const { readFileSync, writeFileSync } = require('node:fs');",
      'const status = process.env.MUSHROOM_EXPEDITION_STATUS;',
      "writeFileSync(status, 'ready');",
      'const deadline = Date.now() + 10_000;',
      'const timer = setInterval(() => {',
      "  if (Date.now() >= deadline) process.exit(8);",
      "  if (readFileSync(status, 'utf8') !== 'failed') return;",
      '  clearInterval(timer);',
      '  process.exitCode = 9;',
      '}, 50);',
    ].join('\n'));
    await writeFile(join(harness, 'expedition-chat-debug.mjs'), [
      "import { writeFile } from 'node:fs/promises';",
      "import { join } from 'node:path';",
      "if (process.argv.length !== 3) process.exit(5);",
      "await writeFile(join(process.argv[2], 'debug-started'), 'ok');",
    ].join('\n'));
    await writeFile(join(harness, 'expedition-supplies.mjs'), [
      "import { access, writeFile } from 'node:fs/promises';",
      "import { dirname, join } from 'node:path';",
      "import { setTimeout } from 'node:timers/promises';",
      "const debug = join(dirname(process.env.MUSHROOM_EXPEDITION_STATUS), 'debug-started');",
      "for (let attempt = 0; attempt < 40; attempt++) {",
      "  if (await access(debug).then(() => true, () => false)) break;",
      "  await setTimeout(50);",
      "}",
      "await access(debug);",
      "await writeFile(process.env.MUSHROOM_EXPEDITION_STATUS, 'failed');",
      'process.exitCode = 7;',
    ].join('\n'));
    let report;
    await assert.rejects(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', launcher, '-BridgeJar', join(root, 'bridge.jar')], {
      cwd: root,
      env: { ...process.env, MUSHROOM_EXPEDITION_NODE: process.execPath, MUSHROOM_EXPEDITION_CHECKPOINTS: '0',
        MUSHROOM_EXPEDITION_CHAT_DEBUG: '' },
    }), error => {
      assert.equal(error.code, 9, error.stderr);
      report = error.stdout.trim().replace(/^Report: /, '');
      return true;
    });
    assert.equal(await readFile(join(report, 'debug-started'), 'utf8'), 'ok');
    assert.match(await readFile(join(report, 'campaign-launch'), 'utf8'), /^mode=fresh\r?$/m);
    assert.equal((await readFile(join(report, 'controller-exit-code'), 'utf8')).trim(), '7');
    assert.equal(await readFile(join(report, 'saved-world/level.dat'), 'utf8'), 'failed world');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the expedition-only respawn controller waits for native rejoin and keeps the same report', async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-live-respawn-'));
  try {
    const harness = join(root, 'tools/playtest-harness/src');
    const status = join(root, 'status');
    await mkdir(harness, { recursive: true });
    await writeFile(status, 'ready');
    await writeFile(join(root, 'controller-owner'), 'original-owner');
    await writeFile(join(root, 'controller-checkpoint.json'), 'persisted progress');
    await writeFile(join(root, 'last-owner-death'), 'an earlier death');
    await writeFile(join(harness, 'expedition-supplies.mjs'), [
      "import { readFile, writeFile } from 'node:fs/promises';",
      "const status = process.env.MUSHROOM_EXPEDITION_STATUS;",
      "if (process.env.MUSHROOM_EXPEDITION_RESUME === '1') {",
      "  console.log('resumed ' + await readFile('controller-checkpoint.json', 'utf8'));",
      "  console.error('second controller stderr');",
      "  await writeFile(status, 'finished');",
      "} else {",
      "  console.log('survival before respawn');",
      "  console.error('first controller stderr');",
      "  await writeFile(status, 'held');",
      "  await writeFile('last-owner-death', 'new native respawn in the same world');",
      "  process.exitCode = 7;",
      "}",
    ].join('\n'));
    const launcher = resolve(__dirname, 'expedition-live-controller.mjs');
    const env = { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_CONTROLLER_OWNER: 'original-owner', MUSHROOM_EXPEDITION_LIVE: '0',
      MUSHROOM_EXPEDITION_RECOVER_OWNER: '1' };
    // The launcher can wait up to 20 seconds for the native respawn marker.
    const options = { cwd: root, env, timeout: 25_000 };
    await run(process.execPath, [launcher], options);
    const originalTrace = 'survival before respawn\nresumed persisted progress\n';
    assert.equal(await readFile(join(root, 'actions.jsonl'), 'utf8'), originalTrace);
    assert.equal(await readFile(join(root, 'controller.log'), 'utf8'), 'first controller stderr\nsecond controller stderr\n');
    assert.equal(await readFile(status, 'utf8'), 'finished');

    await writeFile(join(harness, 'expedition-supplies.mjs'), [
      "import { writeFile } from 'node:fs/promises';",
      "await writeFile(process.env.MUSHROOM_EXPEDITION_STATUS, 'held');",
      "await writeFile('controller-owner', 'new-owner');",
      "await writeFile('last-owner-death', 'later native respawn');",
      "process.exitCode = 9;",
    ].join('\n'));
    await assert.rejects(run(process.execPath, [launcher], options), { code: 9 });
    assert.equal(await readFile(join(root, 'actions.jsonl'), 'utf8'), originalTrace);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('a restored full expedition requests native respawn without interactive hold mode', {
  skip: process.platform === 'win32',
  timeout: 15_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-prioritize-respawn-'));
  try {
    const scripts = join(root, 'scripts');
    const launcher = join(scripts, 'run-mushroom-java-survival.sh');
    await mkdir(scripts);
    await cp(resolve(__dirname, '../../../scripts/run-mushroom-java-survival.sh'), launcher);
    const bridge = join(root, 'bridge.jar');
    await writeFile(bridge, '');
    await writeFile(join(root, 'gradlew'), [
      '#!/bin/sh',
      'test "$MUSHROOM_EXPEDITION_RECOVER_OWNER" = 1 || exit 6',
      'printf ready > "$MUSHROOM_EXPEDITION_STATUS"',
      'for check in 1 2 3 4 5; do',
      '  if [ "$(cat "$MUSHROOM_EXPEDITION_STATUS")" = finished ]; then exit 0; fi',
      '  sleep 1',
      'done',
      'exit 7',
    ].join('\n'), { mode: 0o755 });
    const fakeNode = join(root, 'controller');
    await writeFile(fakeNode, [
      '#!/bin/sh',
      'test "$1" = tools/playtest-harness/src/expedition-live-controller.mjs || exit 8',
      'test "$MUSHROOM_EXPEDITION_RECOVER_OWNER" = 1 || exit 9',
      'test "$MUSHROOM_EXPEDITION_LIVE" = 0 || exit 10',
      'printf finished > "$MUSHROOM_EXPEDITION_STATUS"',
    ].join('\n'), { mode: 0o755 });
    const { stdout } = await run('sh', [launcher, bridge], {
      cwd: root,
      env: { ...process.env, MUSHROOM_EXPEDITION_NODE: fakeNode, MUSHROOM_EXPEDITION_STAGE: 'expedition',
        MUSHROOM_EXPEDITION_CHECKPOINTS: '1', MUSHROOM_EXPEDITION_CHECKPOINT_CHILD: '1',
        MUSHROOM_EXPEDITION_RESTORE_MANIFEST: join(root, 'restore.json'), MUSHROOM_EXPEDITION_LIVE: '0',
        MUSHROOM_EXPEDITION_RECOVER_OWNER: '', MUSHROOM_EXPEDITION_RECOVERY_DRILL: '',
        MUSHROOM_EXPEDITION_CHECKPOINT_DRILL: '' },
    });
    const report = stdout.trim().split('\n')[0];
    assert.match(await readFile(join(report, 'campaign-launch'), 'utf8'), /^mode=restore$/m);
    assert.equal(await readFile(join(report, 'status'), 'utf8'), 'finished');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the Mac launcher preserves the closed world when only the controller fails', {
  skip: process.platform === 'win32',
  timeout: 10_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-controller-failure-'));
  try {
    const scripts = join(root, 'scripts');
    const launcher = join(scripts, 'run-mushroom-java-survival.sh');
    await mkdir(scripts);
    await cp(resolve(__dirname, '../../../scripts/run-mushroom-java-survival.sh'), launcher);
    const bridge = join(root, 'bridge.jar');
    await writeFile(bridge, '');
    await writeFile(join(root, 'gradlew'), [
      '#!/bin/sh',
      'save="mods/mushroom-the-yorkie/build/run/clientGameTest/saves/Codex Expedition Survival"',
      'mkdir -p "$save"',
      'printf "closed world" > "$save/level.dat"',
      'printf finished > "$MUSHROOM_EXPEDITION_STATUS"',
    ].join('\n'), { mode: 0o755 });
    const fakeNode = join(root, 'controller');
    await writeFile(fakeNode, '#!/bin/sh\nexit 7\n', { mode: 0o755 });
    const reportRoot = join(root, 'reports');
    const options = {
      cwd: root,
      env: { ...process.env, MUSHROOM_EXPEDITION_REPORT_ROOT: reportRoot, MUSHROOM_EXPEDITION_NODE: fakeNode,
        MUSHROOM_EXPEDITION_STAGE: 'iron', MUSHROOM_EXPEDITION_CHECKPOINTS: '0',
        MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_RECOVER_OWNER: '0' },
    };
    let failedReport;
    await assert.rejects(run('sh', [launcher, bridge], options), error => {
      assert.equal(error.code, 7);
      failedReport = error.stdout.trim().split('\n')[0];
      return true;
    });
    assert.equal(await readFile(join(failedReport, 'saved-world', 'level.dat'), 'utf8'), 'closed world');
    assert.match(await readFile(join(failedReport, 'playtest.log'), 'utf8'), /Preserved the closed Survival save/);
    await writeFile(join(root, 'gradlew'), '#!/bin/sh\nexit 6\n');
    let setupReport;
    await assert.rejects(run('sh', [launcher, bridge], options), error => {
      assert.equal(error.code, 6);
      setupReport = error.stdout.trim().split('\n')[0];
      return true;
    });
    await assert.rejects(readFile(join(setupReport, 'saved-world', 'level.dat')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a native death marker takes precedence over the disconnected controller', async () => {
  const { ExpeditionOwnerDeath, isRewindableFailure, readExpeditionDeath } = await import('./expedition-checkpoint.mjs');
  const messages = new Map([
    ['owner-death', 'Player0 was slain by Enderman\n'],
  ]);
  const read = async marker => messages.get(marker);
  assert.deepEqual(await readExpeditionDeath(read), {
    reason: 'owner-death', message: 'Player death: Player0 was slain by Enderman',
  });
  messages.set('companion-loss', 'Mushroom was slain by Zombie');
  assert.deepEqual(await readExpeditionDeath(read), {
    reason: 'companion-loss', message: 'Companion loss: Mushroom was slain by Zombie',
  });
  messages.clear();
  messages.set('owner-death', '  ');
  assert.equal(await readExpeditionDeath(read), undefined);
  assert.equal(isRewindableFailure(new ExpeditionOwnerDeath('Waiting for native Respawn'), {
    inWorld: true, hasProgress: true,
  }), false);
});

const restoreCases = [
  ['nether-powder', 'nether', 'minecraft:the_nether', 'nether-entry', true],
  ['nether-powder', 'nether', 'minecraft:the_nether', 'missing', false],
  ['stronghold', 'gather-eyes', 'minecraft:overworld', 'post-blaze', true],
];
const restoreCaseTimeout = 12_000;
test('assisted benchmark restores enter their native campaign phases', {
  // The cases run serially. Allow each child its budget plus fixture setup and cleanup.
  timeout: restoreCases.length * restoreCaseTimeout + 5_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-benchmark-start-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  let dimension;
  let startupHiccups;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const data of request) body += data;
    const message = JSON.parse(body);
    const reply = { jsonrpc: '2.0', id: message.id };
    if (message.method === 'initialize') {
      reply.result = {};
    } else if (message.params.name === 'observe' && startupHiccups > 0) {
      startupHiccups--;
      reply.result = { isError: true, structuredContent: {
        error: 'internal error: RuntimeException: game-thread call failed: null',
      } };
    } else if (message.params.name === 'observe') {
      reply.result = { structuredContent: {
        name: 'Player0', dimension, inWorld: true, gameTime: 200, onGround: false,
        health: 20, food: 20, position: { x: 0, y: 72, z: 0 },
      } };
    } else if (message.params.name === 'get_inventory') {
      reply.result = { structuredContent: { slots: [] } };
    } else {
      reply.error = { code: -32603, message: 'Reached the next bridge action' };
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(reply));
  });
  try {
    await mkdir(dirname(source), { recursive: true });
    await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
    const startupClock = join(root, 'startup-clock.mjs');
    await writeFile(startupClock, `
      let elapsed = 0;
      const now = performance.now.bind(performance);
      Object.defineProperty(performance, 'now', { value: () => now() + elapsed });
      const fetchResponse = globalThis.fetch;
      globalThis.fetch = async (url, options) => {
        const response = await fetchResponse(url, options);
        const request = JSON.parse(options.body);
        if (request.params?.name === 'observe' && (await response.clone().json()).result?.isError) elapsed += 7000;
        return response;
      };
    `);
    await mkdir(config, { recursive: true });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await writeFile(join(config, 'mcagent.json'), JSON.stringify({
      bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
    }));
    for (const [stage, phase, initialDimension, benchmarkStart, allowed] of restoreCases) {
      dimension = initialDimension;
      startupHiccups = benchmarkStart === 'nether-entry' ? 7 : 0;
      const report = join(root, benchmarkStart);
      await mkdir(report);
      const status = join(report, 'status');
      await writeFile(status, 'ready');
      const campaign = { stage, phase, owner: 'Player0', gameTime: 100,
        dog: '01234567-89ab-cdef-0123-456789abcdef', camp: { bed: [0, 70, 0], table: [1, 70, 0] } };
      await writeFile(join(report, 'restored-checkpoint.json'), JSON.stringify({
        benchmark_start: benchmarkStart, campaign,
      }));
      await assert.rejects(run(process.execPath, ['--import', startupClock, join(source, 'expedition-supplies.mjs')], {
        cwd: root, timeout: restoreCaseTimeout, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
          MUSHROOM_EXPEDITION_STAGE: stage, MUSHROOM_EXPEDITION_CHECKPOINTS: '1', MUSHROOM_EXPEDITION_LIVE: '0',
          MUSHROOM_EXPEDITION_RESTORE_MANIFEST: join(report, 'restore.json'), MUSHROOM_EXPEDITION_RESUME: '0' },
      }), error => {
        assert.equal(error.code, 1, error.signal ?? error.message);
        if (allowed) assert.match(error.stdout, /"action":"controller_restored_save"/);
        else assert.match(error.stderr, /The controller was not in its expected starting dimension/);
        return true;
      });
      if (allowed) {
        const resumed = JSON.parse(await readFile(join(report, 'controller-checkpoint.json'), 'utf8'));
        assert.equal(resumed.phase, phase);
        assert.equal(resumed.dog, campaign.dog);
      }
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('the adoption scout moves on to wool when it already has enough wood for a bed', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-bed-planks-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const report = join(root, 'report');
  const authToken = 'loopback-test';
  const player = {
    name: 'Player0', dimension: 'minecraft:overworld', inWorld: true, onGround: true,
    gameTime: 12453, timeOfDay: 12453, health: 20, food: 6, position: { x: 176.56, y: 72, z: 486.13 },
  };
  const starterItems = ['crafting_table', 'wooden_pickaxe', 'wooden_sword', 'stick']
    .map(item => ({ id: `minecraft:${item}`, count: 1 }));
  let planks = 1;
  let timberSweeps = 0;
  // qQlEmT: a native auto-eat can spend the last mutton while the scout crafts the bed.
  let autoEat = true;
  let autoEatingDuringWool;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const data of request) body += data;
    const message = JSON.parse(body);
    const reply = { jsonrpc: '2.0', id: message.id };
    const { name, arguments: args } = message.params;
    const log = await readFile(join(report, 'playtest.log'), 'utf8').catch(() => '');
    if (message.method === 'initialize') reply.result = {};
    else if (name === 'set_reflexes') {
      autoEat = args?.autoEat ?? autoEat;
      reply.result = { structuredContent: { autoEat } };
    } else if (log.includes('Find a sheltered bed, or gather wool to make one.')) {
      autoEatingDuringWool = autoEat;
      reply.error = { code: -32603, message: 'Reached wool scouting' };
    } else {
      let result = {};
      if (name === 'observe') result = player;
      if (name === 'get_inventory') {
        result = { slots: [...starterItems, { id: 'minecraft:oak_planks', count: planks }] };
      }
      if (name === 'get_blocks') result = { cells: [] };
      if (name === 'get_entities') result = { entities: [] };
      if (name === 'scan_blocks') {
        result = { matches: [] };
        if (args.radius === 16) {
          if (++timberSweeps > 1) reply.error = { code: -32603, message: 'Continued scouting with five planks' };
          // FIFflc's watcher converted one log while the timber scout was running.
          planks = 5;
        }
      }
      if (!reply.error) reply.result = { structuredContent: result };
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(reply));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await mkdir(report);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken, port: server.address().port,
  }));
  const status = join(report, 'status');
  await writeFile(status, 'held');
  await writeFile(join(report, 'controller-checkpoint.json'), JSON.stringify({
    owner: player.name, gameTime: player.gameTime, stage: 'adoption', phase: 'starter',
    bridgeFingerprint: createHash('sha256').update(authToken).digest('hex'),
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    // Leave startup time for the full suite's concurrent runners.
    cwd: root, timeout: 15_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: 'adoption', MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '1',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => {
    assert.match(error.stderr, /Reached wool scouting/, error.signal ?? error.message);
    const progress = error.stdout.split('\n').filter(line => line.includes('"action":"objective_progress"'))
      .map(line => JSON.parse(line));
    assert.deepEqual(progress.map(({ objective, completed }) => [objective, completed]), [['starter-wood', 4]],
      'The plank already held does not count as new wood');
    return true;
  });
  assert.equal(timberSweeps, 1);
  assert.equal(autoEatingDuringWool, false, 'Save the first meal for Mushroom');
  assert.equal(autoEat, true, 'Restore the original reflex if the client exits during scouting');
});

const starterHandoffCases = [
  { trial: 'LKlm85', stage: 'adoption', gameTime: 552,
    position: { x: -0.0998743433527618, y: 78, z: -5.377321724159548 },
    ground: [[-1, 77, -6], [-1, 77, -7]], tablePos: [-1, 78, -7], requestAfter: 'placement' },
  { trial: '5UQX39', stage: 'stone', gameTime: 644,
    position: { x: -0.46805698313356225, y: 65, z: -16.368796010176595 },
    ground: [[-1, 64, -17], [0, 64, -18]], tablePos: [0, 65, -18], requestAfter: 'stick' },
];

for (const { trial, stage, gameTime, position, ground, tablePos, requestAfter } of starterHandoffCases) {
  test(`the player finishes starter tools when the timber watcher asks after ${requestAfter} (${trial})`,
    { timeout: 25_000 }, t => replayStarterHandoff(t, { stage, gameTime, position, ground, tablePos, requestAfter }));
}

async function replayStarterHandoff(t, { stage, gameTime, position, ground, tablePos, requestAfter }) {
  const { grantName, requestName } = await import('./expedition-wheel.mjs');
  const root = await mkdtemp(join(tmpdir(), 'expedition-starter-workbench-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const status = join(root, 'status');
  const request = join(root, requestName);
  const table = 'crafting_table';
  const player = { name: 'Player0', dimension: 'minecraft:overworld', inWorld: true, onGround: true,
    health: 20, food: 20, gameTime, position };
  const stock = new Map(Object.entries(requestAfter === 'stick' ? { birch_log: 3 }
    : { crafting_table: 1, stick: 4, birch_planks: 6 }));
  const slots = { birch_log: 0, wooden_pickaxe: 5, crafting_table: 6, stick: 7, birch_planks: 8, wooden_sword: 4 };
  const inventory = () => [...stock].filter(([, count]) => count > 0)
    .map(([item, count]) => ({ id: `minecraft:${item}`, count, slot: slots[item] }));
  const recipes = {
    birch_planks: { birch_log: 1 }, stick: { birch_planks: 2 }, crafting_table: { birch_planks: 4 },
    wooden_pickaxe: { birch_planks: 3, stick: 2 }, wooden_sword: { birch_planks: 2, stick: 1 },
  };
  const craft = (item, count) => {
    const ingredients = Object.entries(recipes[item]);
    if (ingredients.some(([ingredient, cost]) => (stock.get(ingredient) ?? 0) < cost)) {
      return { error: `missing ingredients for minecraft:${item}` };
    }
    for (const [ingredient, cost] of ingredients) stock.set(ingredient, stock.get(ingredient) - cost);
    stock.set(item, (stock.get(item) ?? 0) + count);
    return { success: true, crafted: count };
  };
  const crafted = [];
  let placed = false;
  let screenOpen = false;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name, arguments: args } = params;
    const reply = { jsonrpc: '2.0', id };
    let result = {};
    switch (name) {
      case 'observe': result = player; break;
      case 'get_inventory': result = { slots: inventory() }; break;
      case 'get_entities': result = { entities: [] }; break;
      case 'scan_blocks': result = { matches: [] }; break;
      case 'select_slot': result = { mainHand: inventory().find(stack => stack.slot === args.slot) }; break;
      case 'get_blocks':
        result = { cells: args.size.every(length => length === 1)
          ? (placed ? [{ x: tablePos[0], y: tablePos[1], z: tablePos[2], b: `minecraft:${table}` }] : [])
          : ground.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' })) };
        break;
      case 'place_block':
        placed = String(args.pos) === String(tablePos) && stock.get(table) === 1;
        if (placed) stock.delete(table);
        result = { placed, blockAtPos: placed ? `minecraft:${table}` : undefined };
        break;
      case 'interact_block':
        screenOpen = placed && String(args.pos) === String(tablePos);
        result = screenOpen ? { screenOpened: 'CraftingScreen' } : { error: 'there is no table at the requested position' };
        break;
      case 'craft': {
        const item = args.item.replace(/^minecraft:/, '');
        result = item.startsWith('wooden_') && !screenOpen ? { error: 'the crafting table is closed' } : craft(item, args.count);
        if (result.success) crafted.push(item);
        break;
      }
      case 'stop':
        if (args.closeScreen && stock.has('wooden_sword')) reply.error = { code: -32603, message: 'Starter tools finished' };
        break;
    }
    if ((requestAfter === 'placement' && placed && name === 'get_blocks' && args.size.every(length => length === 1))
        || (requestAfter === 'stick' && name === 'craft' && args.item === 'stick' && result.success)) {
      await writeFile(request, JSON.stringify({ id: 'timber', at: new Date().toISOString(), intent: 'Cut the next trunk block' }));
    }
    if (!reply.error) reply.result = method === 'initialize' ? {} : { structuredContent: result };
    res.end(JSON.stringify(reply));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let watcherResponded = false;
  const watcher = setInterval(async () => {
    const granted = await readFile(join(root, grantName), 'utf8').catch(() => '');
    if (!granted || watcherResponded) return;
    watcherResponded = true;
    if (requestAfter === 'stick') {
      // The watcher spent seven of the ten planks on a placed table and a pickaxe.
      craft(table, 1);
      stock.delete(table);
      placed = screenOpen = true;
      craft('wooden_pickaxe', 1);
    } else {
      placed = false;
    }
    await rm(request, { force: true });
  }, 25);
  t.after(async () => {
    clearInterval(watcher);
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await writeFile(status, 'held');
  await writeFile(join(root, 'controller-checkpoint.json'), JSON.stringify({
    owner: player.name, gameTime: player.gameTime, stage, phase: 'starter',
    bridgeFingerprint: createHash('sha256').update('loopback-test').digest('hex'),
  }));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 15_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: stage, MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '1',
      MUSHROOM_EXPEDITION_WATCHER: '1', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => {
    assert.match(error.stderr, /Starter tools finished/, error.stderr || error.message);
    const handoffs = error.stdout.split('\n').filter(line => line.includes('"action":"watcher_wheel"')).map(JSON.parse);
    assert.deepEqual(handoffs.map(({ state }) => state), ['declined']);
    return true;
  });
  const preparation = requestAfter === 'stick' ? ['birch_planks', 'birch_planks', 'birch_planks', 'stick', table] : [];
  assert.deepEqual(crafted, [...preparation, 'wooden_pickaxe', 'wooden_sword']);
}

test('a rise does not pull the scout away from the nearer oak (W41DpT)', { timeout: 25_000 }, async t => {
  const next = await firstStarterScoutStep(t, {
    position: { x: -55.35, y: 73, z: 3.5 }, yaw: 90, food: 20,
    timber: [{ name: 'minecraft:oak_log', positions: [
      [-69, 72, -28], [-69, 73, -28], [-69, 74, -28], [-54, 75, -20], [-54, 76, -20], [-54, 77, -20],
    ] }],
    cells: [[-56, 72, 3], [-55, 71, 3], [-54, 70, 3], [-53, 69, 3], [-56, 71, 2],
      [-53, 68, 2], [-53, 68, 1], [-53, 67, 0], [-53, 66, -1], [-53, 65, -2], [-53, 65, -3]]
      .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' })),
  });
  assert.deepEqual(next, [-56, 72, 2]);
});

test('the starter scout takes the dry step toward a tree beyond its local scans (Wq3OJH)', { timeout: 25_000 }, async t => {
  const oak = [40, 70, 302];
  const cells = [[-14, 81, 299], [-13, 80, 299], [-12, 80, 299],
    [-14, 81, 300], [-14, 80, 301], [-14, 79, 302]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' }));
  const firstStep = await firstStarterScoutStep(t, {
    position: { x: -13.630858, y: 82, z: 299.502709 }, yaw: -451.17395, food: 10, cells, oak,
  });
  assert.deepEqual(firstStep, [-12, 81, 299]);
});

test('the timber scout keeps the nearer oak in mind while crossing a dip (laUBMP)', { timeout: 25_000 }, async t => {
  // The oak to the east was in the 32-block survey until the player stepped down.
  // The first horizon search had also found trees to the west.
  const step = await firstStarterScoutStep(t, {
    position: { x: -16.5, y: 81, z: 16.5 }, yaw: 90, food: 20, stage: 'stone',
    replayedLandings: [[-52, 71, 4], [-52, 70, 3]],
    timber: [{ name: 'minecraft:oak_log', positions: [[-81, 104, -48], [-31, 103, -28]] }],
    cells: Array.from({ length: 17 }, (_, i) => ({ x: i - 60, y: 69, z: 3, b: 'minecraft:terracotta' })),
  });
  assert.ok(step[0] > -52, 'Keep walking east toward the nearer oak above the valley');
});

test('the timber scout keeps the second spruce in sight when the near route stalls (1cbbCT)', { timeout: 25_000 }, async t => {
  // The first horizon scan saw both spruces. Only the north fork approaches the other one.
  const next = await firstStarterScoutStep(t, {
    position: { x: 16.5, y: 72, z: 0.5 }, yaw: 0, food: 20, stage: 'stone',
    replayedLandings: [[20, 75, 11], [17, 72, 0], [17, 72, 1], [18, 72, 1], [18, 72, 0],
      [19, 72, 0], [19, 72, 1], [20, 72, 1], [20, 72, 1]],
    timber: [{ name: 'minecraft:spruce_log', positions: [[-51, 71, 30], [-59, 70, -61]] }],
    cells: Array.from({ length: 19 }, (_, i) => ({ x: 20, y: 71, z: i - 6, b: 'minecraft:snow_block' })),
  });
  assert.ok(next[2] < 1, 'turn north toward the other known spruce instead of wandering south');
});

test('retry a blocked jungle log from closer footing (JO85Cu)', { timeout: 25_000 }, async t => {
  const log = [-3, 80, 1];
  const step = await firstStarterScoutStep(t, {
    position: { x: -0.496, y: 81, z: 1.7 }, yaw: 90, food: 20, recordCut: true,
    timber: [{ name: 'minecraft:jungle_log', positions: [log] }],
    blockedBeforeLanding: [-2, 80, 1], replayedLandings: [[-3, 78, 2]],
    cells: [{ x: -3, y: 80, z: 1, b: 'minecraft:jungle_log' },
      ...[2, 3, 4].map(z => ({ x: -3, y: 77, z, b: 'minecraft:jungle_leaves' }))],
  });
  assert.deepEqual(step, { break: log });
});

test('a blocked route gives up the whole dark oak, not one of its columns (QCZXkr)', { timeout: 25_000 }, async t => {
  // QCZXkr's four columns were [187,254], [188,255], [188,256] and [187,255]. Same shape on the 1cbbCT ground.
  const next = await firstStarterScoutStep(t, {
    position: { x: 16.5, y: 72, z: 0.5 }, yaw: 0, food: 20, stage: 'stone',
    replayedLandings: [[20, 75, 11], [17, 72, 0], [17, 72, 1], [18, 72, 1], [18, 72, 0],
      [19, 72, 0], [19, 72, 1], [20, 72, 1], [20, 72, 1]],
    timber: [{ name: 'minecraft:dark_oak_log',
      positions: [[-51, 71, 30], [-50, 71, 31], [-50, 71, 32], [-51, 71, 31], [-59, 70, -61]] }],
    cells: Array.from({ length: 19 }, (_, i) => ({ x: 20, y: 71, z: i - 6, b: 'minecraft:snow_block' })),
  });
  assert.ok(next[2] < 1, `turn toward the other tree instead of the next column, got ${next}`);
});

test('the scout checks the horizon again after crossing the earlier search area (YFID0r)', { timeout: 25_000 }, async t => {
  const cells = [
    ...Array.from({ length: 11 }, (_, i) => ({ x: 32 + i, y: 63, z: 0, b: 'minecraft:grass_block' })),
    ...Array.from({ length: 7 }, (_, i) => ({ x: 32, y: 63, z: -1 - i, b: 'minecraft:terracotta' })),
  ];
  const step = await firstStarterScoutStep(t, {
    position: { x: 0.5, y: 64, z: 0.5 }, yaw: -90, food: 19, stage: 'stone', cells,
    replayedLandings: Array.from({ length: 8 }, (_, i) => [(i + 1) * 4, 64, 0]),
    oak: [34, 64, -105],
  });
  assert.ok(step[2] < 0, 'turn north to the newly visible tree');
});

test('Q8gL5K: leave room for a bear and cub before walking to the first tree', { timeout: 25_000 }, async t => {
  const wildlife = [[10.7, 67, -1.5], [11.6, 67, -2.9]].map((pos, id) => ({
    id, type: 'minecraft:polar_bear', pos, distance: Math.hypot(pos[0] - 0.5, pos[2] - 0.5),
  }));
  const cells = Array.from({ length: 21 }, (_, i) => ({ x: i - 8, y: 66, z: 0, b: 'minecraft:grass_block' }));
  const next = await firstStarterScoutStep(t, {
    position: { x: 0.5, y: 67, z: 0.5 }, yaw: -90, food: 20, cells, wildlife,
    timber: [{ name: 'minecraft:spruce_log', positions: [[13, 66, 1], [13, 67, 1]] }],
  });
  assert.ok(next[0] < 0, `expected a walk away from both bears, got ${next}`);
});

test('the starter scout keeps clear of pursuers when an oak comes into view (iTdkfL)', { timeout: 25_000 }, async t => {
  const threats = [
    { id: 130, pos: [-31.26, 67, 2.34], distance: 11.98 },
    { id: 117, pos: [-31.63, 67, 1.59], distance: 12.44 },
  ].map(mob => ({ ...mob, type: 'minecraft:pillager', hostile: true, lineOfSight: true }));
  const cells = [
    ...Array.from({ length: 13 }, (_, i) => ({ x: -38, y: i < 11 ? 66 : 65, z: 12 + i })),
    ...[66, 66, 66, 66, 66, 66, 65, 65, 64, 63].map((y, i) => ({ x: -37 + i, y, z: 18 })),
  ].map(block => ({ ...block, b: 'minecraft:grass_block' }));
  const next = await firstStarterScoutStep(t, {
    position: { x: -37.5, y: 67, z: 12.35 }, yaw: 0, food: 18, stage: 'stone',
    threats, cells, replayedLandings: [[-38, 67, 18]], oak: [-13, 64, 26],
  });
  assert.deepEqual(next, [-38, 66, 24]);
});

test('tl0XY8: a short step after retreat does not clear the pillager behind the scout', { timeout: 25_000 }, async t => {
  const pillager = { id: 611, type: 'minecraft:pillager', hostile: true, lineOfSight: true,
    pos: [159.7, 71, -213.3], distance: 8.3 };
  const cells = Array.from({ length: 24 }, (_, i) => ({ x: 163 + i, y: 70, z: -208, b: 'minecraft:sand' }));
  const replay = wildlife => firstStarterScoutStep(t, {
    position: { x: 165.5, y: 71, z: -207.5 }, yaw: -90, food: 19,
    threats: [pillager], cells, replayedLandings: [[175, 71, -208], [176, 71, -208]], oak: [162, 71, -208], wildlife,
  });
  assert.ok((await replay([{ ...pillager, distance: 17.8 }]))[0] > 176, 'stay out of crossbow range');
  assert.ok((await replay([]))[0] < 176, 'resume the original approach when the coast is clear');
});

test('the first walk after fleeing a skeleton also keeps clear of the zombies (6Scp1K)', { timeout: 25_000 }, async t => {
  const threats = [
    { id: 601, type: 'minecraft:zombie', pos: [-31.5, 85.08, 22.83], distance: 8.43 },
    { id: 600, type: 'minecraft:zombie', pos: [-32.5, 86, 17.3], distance: 14.11 },
    { id: 507, type: 'minecraft:skeleton', pos: [-39.31, 76, 41.84], distance: 15.66 },
  ].map(mob => ({ ...mob, hostile: true, lineOfSight: true }));
  const cells = [
    ...[82, 82, 82, 82, 81, 81, 80].map((y, i) => ({ x: -31 + i, y, z: 30 })),
    ...[81, 82, 82, 82, 83, 83, 84, 84, 85, 86].map((y, i) => ({ x: -26, y, z: 29 - i })),
  ].map(block => ({ ...block, b: 'minecraft:grass_block' }));
  const next = await firstStarterScoutStep(t, {
    position: { x: -30.50, y: 83, z: 30.89 }, yaw: 0.09, food: 20, stage: 'stone',
    threats, cells, replayedLandings: [[-26, 82, 30]], oak: [-31, 88, 20],
  });
  assert.deepEqual(next, [-25, 81, 30]);
});

test('the timber scout gives a newly visible zombie room before walking downhill (OH1mQd)', { timeout: 25_000 }, async t => {
  // Grass from survey 210. The first recorded zombie position comes from action 221, after the walk.
  const cells = [
    ...[76, 76, 76, 76, 75, 75, 75, 74, 74, 73, 73, 72].map((y, i) => ({ x: -468 + i, y, z: 431 })),
    ...[77, 77, 77, 78, 78, 78, 78, 78, 78, 78, 78].map((y, i) => ({ x: -468, y, z: 432 + i })),
  ].map(block => ({ ...block, b: 'minecraft:grass_block' }));
  const next = await firstStarterScoutStep(t, {
    position: { x: -467.201, y: 77, z: 431.509 }, yaw: -88.22, food: 20, stage: 'stone',
    cells, oak: [-416, 61, 420], threats: [{ id: 443, type: 'minecraft:zombie', distance: 16,
      hostile: true, lineOfSight: true, pos: [-454.42, 72.53, 428.74] }],
  });
  assert.equal(next[0], -468);
  assert.ok(next[2] > 431, 'take the open slope south of the zombie');
});

for (const [healthAfterLanding, airborneAfterWalk] of [[20, 0], [7.5, 0], [6, 2]]) test(
  `qXlYxC, OWiDH0, h3cpBj: keep escaping pursuers after landing with ${healthAfterLanding} health before scouting for trees`,
  { timeout: 25_000 }, async t => {
    const scans = [];
    const pursuer = z => ({ id: 273, type: 'minecraft:pillager', hostile: true, lineOfSight: true,
      pos: [-39.5, 85, z], distance: 10.4 });
    const cells = Array.from({ length: 16 }, (_, i) => ({ x: -40, y: 84, z: 55 + i, b: 'minecraft:grass_block' }));
    const next = await firstStarterScoutStep(t, {
      position: { x: -39.5, y: 85, z: 55.5 }, yaw: 0, food: 15, stage: 'stone',
      threats: [pursuer(45.1)], replayedLandings: [[-40, 85, 61]], threatsAfterLanding: [pursuer(51.1)],
      cells, scans, healthAfterLanding, airborneAfterWalk,
    });
    assert.ok(next[2] > 61);
    assert.ok(!scans.includes(61), 'the pursuer is still in sight at the landing');
  });

test('the timber scout keeps the hill between it and a pursuing pillager (wxxGwN)', { timeout: 25_000 }, async t => {
  // Survey 216. The pillager was behind the ridge on observation 217. Its next fix was at 226.
  const cells = [82, 82, 82, 81, 80, 79, 79, 79, 79, 79, 80, 80, 81, 82, 83, 83, 83, 83, 83, 84, 84, 84, 84]
    .map((y, i) => ({ x: -50 + i, y, z: 4, b: 'minecraft:grass_block' }));
  const next = await firstStarterScoutStep(t, {
    position: { x: -38.488, y: 81, z: 4.449 }, yaw: -21.17, food: 20, stage: 'stone',
    cells, oak: [-26, 84, 13], threats: [{ id: 280, type: 'minecraft:pillager', distance: 12.5,
      hostile: true, lineOfSight: false, pos: [-27.56, 84.63, 3.24] }],
  });
  assert.ok(next[0] < -39, `keep heading west instead of walking uphill into the pursuer, got ${next}`);
});

test('Le5VUc: use the branch to reach the spruce and chop from here only if the gap is impassable', { timeout: 25_000 }, async t => {
  const positions = [76, 77, 78, 79, 80, 81, 82].map(y => [-3, y, 0]);
  for (const gap of [true, false]) {
    const next = await firstStarterScoutStep(t, {
      position: { x: 0.5, y: 82, z: 0.5 }, yaw: 0, food: 20, recordCut: true,
      timber: [{ name: 'minecraft:spruce_log', positions }],
      cells: [
        ...positions.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:spruce_log' })),
        ...[[0, 81], [-1, 81], [-1, 82], [-2, 81], [-2, 82], [-2, 83], [-3, 83]]
          .filter(([x]) => !gap || x !== -1)
          .map(([x, y]) => ({ x, y, z: 0, b: 'minecraft:spruce_leaves' })),
      ],
    });
    assert.deepEqual(next, gap ? { break: [-3, 81, 0] } : [-1, 83, 0]);
  }
});

test('e20hIA: take a log within reach before scouting for a taller trunk', { timeout: 25_000 }, async t => {
  const positions = [[126, 94, -64], [122, 94, -60], [122, 95, -60], [122, 96, -60]];
  const next = await firstStarterScoutStep(t, {
    position: { x: 128.5, y: 96, z: -63.5 }, yaw: 90, food: 20, stage: 'stone', recordCut: true,
    timber: [{ name: 'minecraft:mangrove_log', positions }],
    cells: [
      ...positions.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:mangrove_log' })),
      ...Array.from({ length: 7 }, (_, i) => ({ x: 128 - i, y: 95, z: -64, b: 'minecraft:mangrove_leaves' })),
    ],
  });
  assert.deepEqual(next, { break: [126, 94, -64] });
});

test('YpY5CC: chop the mangrove overhead instead of pacing between two mud blocks', { timeout: 25_000 }, async t => {
  const positions = [[8, 67, -18], [8, 68, -18], [8, 69, -18]];
  const next = await firstStarterScoutStep(t, {
    position: { x: 9.499, y: 63.875, z: -16.353 }, yaw: 180, food: 20, stage: 'stone', recordCut: true,
    timber: [{ name: 'minecraft:mangrove_log', positions }],
    cells: [
      ...positions.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:mangrove_log' })),
      ...[8, 9].map(x => ({ x, y: 63, z: -17, b: 'minecraft:mud' })),
    ],
  });
  assert.deepEqual(next, { break: [8, 67, -18] });
});

test('6Oa7ck: cross the crown before chopping logs below our feet', { timeout: 25_000 }, async t => {
  const positions = [114, 115, 116, 117].map(y => [13, y, 32]);
  const next = await firstStarterScoutStep(t, {
    position: { x: 16.5, y: 119, z: 32.5 }, yaw: 0, food: 20, stage: 'stone',
    timber: [{ name: 'minecraft:jungle_log', positions }],
    cells: [...[13, 14, 15, 16].map(x => ({ x, y: 118, z: 32, b: 'minecraft:jungle_leaves' })),
      ...[14, 15, 16].map(x => ({ x, y: 117, z: 32, b: 'minecraft:jungle_leaves' })),
      ...positions.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:jungle_log' }))],
    recordCut: true,
  });
  assert.deepEqual(next, [13, 119, 32]);
});

test('a capped forest scan still finds the adjacent starter trunk (O0TC9x)', { timeout: 25_000 }, async t => {
  // The first 48 jungle logs in scan 7, followed by the adjacent column from survey 18.
  const positions = [
    [-33, 63, 38], [-33, 64, 38], [-42, 64, 41], [-34, 64, 44], [-33, 65, 38], [-33, 66, 38],
    [-37, 66, 43], [-48, 67, 38], [-33, 67, 38], [-48, 67, 41], [-47, 67, 44], [-48, 68, 38],
    [-33, 68, 38], [-48, 68, 41], [-48, 69, 38], [-33, 69, 38], [-48, 69, 41], [-48, 70, 38],
    [-48, 70, 41], [-48, 71, 38], [-48, 71, 41], [-44, 71, 45], [-38, 71, 45], [-48, 72, 38],
    [-48, 72, 41], [-48, 73, 38], [-48, 73, 41], [-48, 74, 38], [-48, 74, 41], [-48, 75, 38],
    [-48, 75, 41], [-48, 76, 38], [-30, 63, 32], [-25, 63, 33], [-28, 63, 36], [-28, 63, 39],
    [-25, 63, 39], [-28, 63, 42], [-25, 64, 33], [-18, 64, 42], [-30, 64, 45], [-18, 64, 45],
    [-25, 65, 33], [-30, 65, 45], [-25, 66, 33], [-30, 66, 45], [-25, 67, 33], [-17, 67, 37],
    ...[70, 71, 72, 73, 74].map(y => [-33, y, 49]),
  ];
  const next = await firstStarterScoutStep(t, {
    position: { x: -31.5, y: 74, z: 48.5 }, yaw: 0, food: 20, stage: 'stone',
    timber: [{ name: 'minecraft:jungle_log', positions }],
    cells: [{ x: -32, y: 73, z: 48, b: 'minecraft:jungle_leaves' },
      ...positions.slice(-5).map(([x, y, z]) => ({ x, y, z, b: 'minecraft:jungle_log' }))],
    recordCut: true,
  });
  assert.deepEqual(next, { break: [-33, 72, 49] });
});

test('m4tVnF: take a plank within reach even with a tree high above the tunnel', { timeout: 25_000 }, async t => {
  const scout = (x, cap = 'terracotta') => firstStarterScoutStep(t, {
    position: { x: -68.5, y: 77, z: -27.5 }, yaw: 180, food: 20,
    oak: [-52, 104, -38], recordCut: true,
    cells: [
      ...Array.from({ length: 10 }, (_, i) => ({ x: -69, y: 76, z: -28 - i, b: 'minecraft:terracotta' })),
      ...Array.from({ length: 9 }, (_, i) => ({ x: -70 - i, y: 76, z: -29, b: 'minecraft:terracotta' })),
      { x, y: 79, z: -29, b: 'minecraft:dark_oak_planks' },
      { x, y: 80, z: -29, b: 'minecraft:' + cap },
    ],
  });
  assert.deepEqual(await scout(-70), { break: [-70, 79, -29] });
  const onward = await scout(-70, 'gravel');
  assert.ok(onward[2] < -29 && onward[0] === -69, 'leave loose stone supported');
  assert.deepEqual(await scout(-77), onward, 'do not detour from a known tree for a distant plank');
});

test('the starter scout takes the higher fork toward an oak above the ledge (dCSfaw)', { timeout: 25_000 }, async t => {
  // The two dry routes in the survey centered at [22, 132, 145].
  const ground = [[22, 131, 145],
    [22, 131, 146], [22, 131, 147], [22, 130, 148], [22, 129, 149], [23, 129, 149],
    [24, 129, 149], [25, 128, 149], [26, 128, 149], [27, 127, 149], [28, 126, 149],
    [28, 125, 150],
    [23, 132, 145], [24, 133, 145], [25, 133, 145], [26, 132, 145], [27, 132, 145],
    [27, 133, 144], [27, 134, 143], [28, 134, 143], [28, 135, 142], [29, 135, 142],
    [29, 136, 141], [30, 136, 141]];
  const firstStep = await firstStarterScoutStep(t, {
    position: { x: 22.459927, y: 132, z: 145.4999 }, yaw: -89.8789, food: 20, oak: [43, 139, 167],
    cells: ground.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' })),
  });
  assert.deepEqual(firstStep, [27, 133, 145]);
});

test('the starter scout stays high for an oak one block above the fork (Tk4MIf)', { timeout: 25_000 }, async t => {
  const stone = [[62, 86, -49],
    [62, 85, -50], [62, 84, -51], [61, 84, -51], [60, 84, -51], [59, 84, -51], [58, 83, -51],
    [61, 87, -49], [60, 87, -49], [59, 88, -49], [59, 87, -50]];
  const firstStep = await firstStarterScoutStep(t, {
    position: { x: 62.64727, y: 87, z: -48.52084 }, yaw: 84.285, food: 20, stage: 'stone',
    timber: [{ name: 'minecraft:oak_log', positions: [[56, 88, -54], [56, 89, -54], [56, 90, -54]] }],
    cells: stone.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:stone' })),
  });
  assert.deepEqual(firstStep, [59, 89, -49]);
});

test('the starter scout takes the fresh grassy fork out of the dunes (7nXz2q)', { timeout: 25_000 }, async t => {
  // Dry forks from the survey centered at [-4, 65, -10].
  const sand = [...Array.from({ length: 8 }, (_, i) => [i - 3, 64, -10]),
    [5, 65, -10], [6, 65, -10], [7, 66, -10]];
  const grass = [[-4, 64, -10], [-5, 64, -10], [-6, 64, -10], [-7, 64, -10],
    [-8, 65, -10], [-9, 64, -10], [-10, 64, -10], [-11, 64, -10], [-12, 63, -10], [-13, 62, -10],
    [-12, 63, -11], [-12, 63, -9], [-11, 64, -11], [-11, 64, -9]];
  const cells = [
    ...sand.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:sand' })),
    ...grass.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' })),
  ];
  const firstStep = await firstStarterScoutStep(t, {
    position: { x: -3.5, y: 65, z: -9.824 }, yaw: 180, food: 20, cells, stage: 'stone',
  });
  assert.deepEqual(firstStep, [-11, 65, -10]);
});

test('a stalled starter scout retraces the climbable shelf before scouting farther (XHGu0y)', { timeout: 25_000 }, async t => {
  const trail = [[-32, 131, 0], [-234, 91, 96], [-224, 92, 96], [-214, 94, 96],
    [-204, 96, 96], [-194, 99, 96], [-184, 104, 96], [-184, 99, 107], [-184, 99, 106],
    [-183, 99, 106], [-183, 96, 116], [-183, 95, 126], [-176, 94, 126],
    [-172, 95, 126], [-171, 95, 126], [-171, 89, 136]];
  // The two routes from the survey at 19:56:50.731 UTC. South includes a two-block drop.
  const route = [[-171, 89, 136], [-171, 88, 137], [-171, 86, 138], [-171, 86, 139],
    [-171, 85, 140], [-172, 83, 140], [-172, 84, 141], [-173, 83, 141],
    [-171, 89, 135], [-171, 90, 134], [-171, 90, 133], [-171, 91, 132], [-171, 92, 131],
    [-171, 93, 130], [-172, 92, 130], [-173, 91, 130], [-173, 90, 131], [-174, 89, 131]];
  const next = await firstStarterScoutStep(t, {
    position: { x: -31.5, y: 131, z: 0.5 }, yaw: 0, food: 15, replayedLandings: trail.slice(1),
    cells: route.map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:terracotta' })),
  });
  assert.deepEqual(next, [-171, 93, 130]);
});

test('the starter scout approaches the same spruce from closer footing after a detour (ZRd084)', { timeout: 25_000 }, async t => {
  const trail = [[124, 69, 69], [125, 69, 69], [125, 69, 68], [125, 69, 67],
    [125, 69, 65], [126, 69, 65], [126, 69, 64], [126, 69, 65],
    [126, 68, 55], [127, 68, 55], [129, 69, 55], [129, 71, 45], [139, 73, 45],
    [149, 73, 45], [159, 72, 45], [169, 71, 45], [169, 70, 55], [169, 70, 56],
    [159, 72, 56], [159, 70, 66], [152, 71, 66]];
  const spruce = Array.from({ length: 7 }, (_, i) => [142, 67 + i, 74]);
  // Dry forks in the 23:36:10 terrain survey. Only the west fork approaches the spruce.
  const ground = [[152, 71, 66], [152, 70, 67], [152, 70, 68], [152, 70, 69],
    [152, 69, 70], [152, 69, 71], [152, 69, 72], [152, 69, 73], [152, 68, 74],
    [152, 68, 75], [152, 68, 76], [152, 67, 77], [151, 69, 71], [150, 68, 71],
    [149, 68, 71], [148, 67, 71], [147, 67, 71], [146, 67, 71], [145, 67, 71]];
  const southShoulder = ground.filter(([x, , z]) => x === 152 && z >= 70 && z <= 76)
    .map(([, y, z]) => [153, y, z]);
  const next = await firstStarterScoutStep(t, {
    position: { x: 124.5, y: 69, z: 73.5 }, yaw: 0, food: 20, stage: 'stone', replayedLandings: trail,
    timber: [{ name: 'minecraft:spruce_log', positions: spruce }],
    cells: [...ground, ...southShoulder].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:grass_block' })),
    expectedDecision: /Cannot close distance to that distant tree/,
  });
  assert.deepEqual(next, [152, 69, 71]);
});

test('the timber scout tries a newly spotted oak before abandoning it (ymPM3j)', { timeout: 25_000 }, async t => {
  // Replay the stalled ridge, then the descent before scan 660 found a different oak.
  const ridge = [[-141, 93, 4], [-141, 97, 0], [-141, 96, 1], [-141, 95, 2],
    [-141, 94, 3], [-141, 95, 2], [-141, 96, 1], [-141, 97, 0]];
  const descent = [[-142, 91, 32], [-142, 85, 42], [-139, 83, 42], [-139, 82, 43], [-139, 76, 51],
    [-139, 76, 50], [-139, 77, 49], [-139, 78, 47], [-138, 77, 47], [-138, 77, 46]];
  const next = await firstStarterScoutStep(t, {
    position: { x: -111.5, y: 64, z: 0.5 }, yaw: 0, food: 20, replayedLandings: [...ridge, ...descent],
    timber: [{ name: 'minecraft:oak_log', positions: [[-197, 86, -5], [-205, 87, 24]] }],
    // Survey 668. The first level step leads to the west climb before the path drops to the shore.
    cells: [
      ...[76, 76, 75, 74, 73, 71, 70, 70, 70].map((y, i) => ({ x: -138, y, z: 46 + i })),
      { x: -139, y: 77, z: 47 }, { x: -140, y: 78, z: 47 }, { x: -139, y: 78, z: 46 },
    ].map(block => ({ ...block, b: 'minecraft:grass_block' })),
  });
  assert.deepEqual(next, [-138, 77, 47]);
});

test('the timber scout follows a dry detour around a ravine to the oak (cDF6XT)', { timeout: 25_000 }, async t => {
  // Footing from survey 212. The west step stays on the lip, the south step leads around the east end.
  const ground = [[31, 81, -43], [32, 81, -43], [32, 81, -42], [33, 81, -42], [33, 81, -41],
    [33, 82, -40], [34, 81, -40], [34, 82, -39], [35, 81, -39], [35, 82, -38], [35, 83, -37],
    [35, 83, -36], [36, 82, -36], [37, 82, -36], [38, 82, -36], [39, 81, -36], [39, 82, -35],
    [40, 81, -35], [41, 81, -35], [42, 81, -35], [42, 80, -36], [42, 79, -37], [41, 78, -37],
    [41, 78, -38], [41, 77, -39], [40, 76, -39], [39, 76, -39], [39, 76, -40], [38, 75, -40],
    [38, 76, -41], [38, 76, -42], [38, 76, -43], [38, 76, -44], [38, 77, -45], [38, 77, -46], [38, 77, -47]];
  const oak = Array.from({ length: 7 }, (_, i) => [36, 77 + i, -50]);
  const next = await firstStarterScoutStep(t, {
    position: { x: 32.502, y: 81, z: -42.379 }, yaw: -181, food: 20, stage: 'stone',
    timber: [{ name: 'minecraft:oak_log', positions: oak }],
    cells: ground.map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:grass_block' })),
  });
  assert.deepEqual(next, [32, 81, -42]);
});

test('efXWdj: stay outside when a distant spruce is level with the scout', { timeout: 25_000 }, async t => {
  const step = await firstStarterScoutStep(t, {
    position: { x: -16.35, y: 84, z: -7.48 }, yaw: 94, food: 20, stage: 'stone',
    cells: [
      { x: -17, y: 83, z: -8, b: 'minecraft:dirt' },
      ...[-9, -10].map(z => ({ x: -17, y: 82, z, b: 'minecraft:stone' })),
      { x: -17, y: 88, z: -10, b: 'minecraft:packed_ice' },
    ],
    timber: [{ name: 'minecraft:spruce_log', positions: [[-60, 84, -55]] }],
  });
  assert.deepEqual(step, [-17, 83, -9]);
});

test('S0x2kB: stay outside the cave on the way to the distant oak', { timeout: 25_000 }, async t => {
  const step = await firstStarterScoutStep(t, {
    position: { x: -15.5, y: 60, z: -47.5 }, yaw: -180, food: 20,
    replayedLandings: [[-18, 60, -48], [-18, 60, -51]],
    cells: [
      { x: -18, y: 59, z: -51, b: 'minecraft:grass_block' },
      ...[-19, -20, -21].map(x => ({ x, y: 58, z: -51, b: 'minecraft:stone' })),
      { x: -22, y: 57, z: -51, b: 'minecraft:stone' },
      { x: -22, y: 61, z: -51, b: 'minecraft:dirt' },
      ...[-21, -22].map(x => ({ x, y: 62, z: -51, b: 'minecraft:grass_block' })),
    ],
    oak: [-61, 74, -86],
  });
  assert.deepEqual(step, [-20, 59, -51]);
});

test('S0x2kB: stay outside when the direct route to a higher tree enters a cave', { timeout: 25_000 }, async t => {
  const grass = (x, y, z) => ({ x, y, z, b: 'minecraft:grass_block' });
  const trail = Array.from({ length: 9 }, (_, i) => grass(-18 - i, 59 - Math.min(i, 1), -51));
  const step = await firstStarterScoutStep(t, {
    position: { x: -17.5, y: 60, z: -50.5 }, yaw: 90, food: 20,
    cells: [...trail, grass(-21, 63, -51)], oak: [-43, 74, -51],
  });
  assert.deepEqual(step, [-20, 59, -51]);

  // Already under the hill, keep moving toward daylight even when the exit is beyond the survey.
  const underHill = await firstStarterScoutStep(t, {
    position: { x: -17.5, y: 60, z: -50.5 }, yaw: 90, food: 20,
    cells: [...trail, ...trail.map(cell => ({ ...cell, y: 63 }))], oak: [-43, 74, -51],
  });
  assert.deepEqual(underHill, [-26, 59, -51]);
});

test('cs4xNN: build up to the next shelf when an uphill scout cannot cut the wall', { timeout: 25_000 }, async t => {
  const rock = (x, y) => ({ x, y, z: 0, b: 'minecraft:light_gray_terracotta' });
  const step = await firstStarterScoutStep(t, {
    position: { x: 0.5, y: 75, z: 0.5 }, yaw: -90, food: 20, oak: [26, 96, 0],
    replayedLandings: Array.from({ length: 7 }, (_, i) => [i + 1, 75, 0]),
    cells: [rock(7, 74), rock(8, 75), rock(8, 76), rock(9, 76), rock(10, 76)],
    slots: [{ id: 'minecraft:dirt', slot: 0, count: 1 }], recordCut: true,
    expectedDecision: /The trees are above this shelf/,
  });
  assert.deepEqual(step, { place: [7, 75, 0] });
});

test('the timber scout climbs out toward a distant acacia high above the cave (Kg9M3b)', { timeout: 25_000 }, async t => {
  const steps = [[15, 55, 0], [14, 56, 0], [14, 57, 1], [13, 57, 1], [12, 58, 1], [11, 59, 1]];
  const ledge = Array.from({ length: 12 }, (_, i) => [15 + i, i < 2 ? 54 : 53, -1]);
  const step = await firstStarterScoutStep(t, {
    position: { x: 15.53, y: 54, z: -0.71 }, yaw: -174, food: 17, stage: 'stone',
    cells: [...steps, ...ledge].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:sandstone' })),
    timber: [{ name: 'minecraft:acacia_log', positions: [[88, 63, 83]] }],
  });
  assert.deepEqual(step, steps[0]);
});

test('ucfpf0: a distant oak does not keep a trapped scout from opening a stair', { timeout: 25_000 }, async t => {
  const position = { x: -32.7, y: 67, z: -11.5 };
  const rock = (z, y) => ({ x: -33, y, z, b: 'minecraft:orange_terracotta' });
  const scans = [];
  const step = await firstStarterScoutStep(t, {
    position, food: 20, yaw: 180, oak: [-52, 94, -38], recordCut: true, scans,
    cells: [
      { ...rock(-12, 66), b: 'minecraft:red_sand' },
      rock(-13, 67), rock(-13, 68), rock(-13, 69),
      ...[-14, -15, -16, -17, -18, -19].map(z => rock(z, 67)),
    ],
  });
  // A near and far scan on each visit. Cut on the third visit instead of rejecting the oak.
  assert.ok(scans.length <= 6, `scanned ${scans.length} times without moving`);
  assert.ok([68, 69].includes(step.break[1]));
  assert.deepEqual([step.break[0], step.break[2]], [-33, -13]);
});

test('Q6L94j: leave a repeated riverbank when the crossing approaches another known oak', { timeout: 25_000 }, async t => {
  // The west bank is farther from the northern tree, but leads toward the oak on the west plateau.
  const start = [-24, 63, -15];
  const east = [-23, 63, -15];
  const route = {
    position: { x: -11.5, y: 81, z: 16.5 }, yaw: 180, food: 20,
    replayedLandings: [east, start, east, start, east, start, east, start],
    timber: [{ name: 'minecraft:oak_log', positions: [[-23, 111, -49], [-52, 104, -38]] }],
    cells: Array.from({ length: 12 }, (_, i) => {
      const x = i - 34;
      return { x, y: 62, z: -15, b: x > -32 && x < -24 ? 'minecraft:water' : 'minecraft:terracotta' };
    }),
  };
  const stay = await firstStarterScoutStep(t, { ...route, timber: undefined, oak: [-23, 111, -49] });
  assert.deepEqual(stay, east, 'the crossing gains nothing without the western oak');
  const swim = await firstStarterScoutStep(t, route);
  assert.ok(swim.forward && swim.yaw > 0, `expected a swim west, got ${JSON.stringify(swim)}`);
});

test('YrDzWf: check the bank toward the oak before retracing the high route', { timeout: 25_000 }, async t => {
  const bank = [[-47, 64, 4], [-48, 64, 4], [-48, 63, 3], [-47, 63, 3], [-47, 63, -7], [-46, 64, -7]];
  const route = {
    position: { x: -15.5, y: 81, z: 16.5 }, yaw: 0, food: 20,
    replayedLandings: [[-33, 72, 5], [-34, 71, 5], [-44, 64, 5], [-45, 64, 5],
      [-46, 65, 5], [-47, 66, 5], [-47, 64, 4], [-48, 64, 4], [-48, 63, 3],
      [-47, 63, 3], [-47, 64, 4]],
    cells: [
      ...bank.map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:terracotta' })),
      ...Array.from({ length: 9 }, (_, i) => ({ x: -47, y: 62, z: 2 - i, b: 'minecraft:water' })),
    ],
    oak: [-52, 104, -38],
  };
  assert.deepEqual(await firstStarterScoutStep(t, route), [-47, 63, 3]);
  const openWater = route.cells.filter(cell => cell.z >= -6);
  assert.deepEqual(await firstStarterScoutStep(t, { ...route, cells: openWater }), [-48, 64, 4]);
});

test('FqJXFh: stay on the surveyed descent while the oak is still high across the valley', { timeout: 25_000 }, async t => {
  // The 32-block scan just picked up the oak again. The player is still 28 blocks below it.
  const heights = [[74, 74, 75, 75, 75], [71, 72, 72, 72, 72], [69, 69, 70, 70, 70]];
  const cells = heights.flatMap((row, dz) => row.map((y, dx) => ({
    x: -20 + dx, y: y - 1, z: -dz, b: 'minecraft:terracotta',
  })));
  const step = await firstStarterScoutStep(t, {
    position: { x: -15.5, y: 78, z: 2.5 }, yaw: 180, food: 20,
    replayedLandings: [[-16, 77, 1], [-16, 75, 0]],
    cells, oak: [-31, 103, -28],
  });
  assert.deepEqual(step, [-16, 72, -1]);
});

test('uZYYcM: stay on a descent that is closing on timber across the valley', { timeout: 25_000 }, async t => {
  const bank = [[-30, 75, 6], [-30, 74, 5], [-30, 72, 4], [-30, 71, 3], [-30, 69, 2],
    [-29, 76, 6], [-28, 76, 6], [-27, 77, 6], [-26, 78, 6], [-25, 79, 6], [-24, 79, 6],
    [-23, 79, 6], [-22, 80, 6], [-21, 80, 6], [-20, 81, 6]];
  const step = await firstStarterScoutStep(t, {
    position: { x: -15.5, y: 81, z: 16.5 }, yaw: 0, food: 20,
    replayedLandings: [[-18, 81, 16], [-18, 82, 8], [-20, 81, 8], [-21, 81, 8],
      [-22, 80, 8], [-25, 80, 8], [-26, 79, 8], [-28, 79, 8], [-29, 78, 8],
      [-29, 77, 7], [-30, 77, 7], [-30, 75, 6]],
    cells: bank.map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:terracotta' })),
    oak: [-52, 104, -38],
  });
  assert.deepEqual(step, [-30, 74, 5]);
});

test('the timber scout descends a dry bank toward a distant tree on higher ground (uPafd0)', { timeout: 25_000 }, async t => {
  // Surveyed snow above the ice. The west step leads downhill, the east step climbs away from the spruce.
  const bank = [[-1, 69, 32], [-2, 67, 32], [-2, 67, 33], [-2, 66, 34], [-2, 65, 35],
    [0, 70, 32], [0, 70, 33], [-1, 71, 33]];
  const step = await firstStarterScoutStep(t, {
    position: { x: -0.5, y: 69, z: 32.5 }, yaw: 90, food: 20, stage: 'stone',
    cells: bank.map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:snow_block' })),
    timber: [{ name: 'minecraft:spruce_log', positions: [[-51, 71, 30]] }],
  });
  assert.deepEqual(step, [-2, 67, 32]);
});

test('a scout pacing below a nearby spruce cuts a stair before giving up (bKsrh9)', { timeout: 25_000 }, async t => {
  const bank = [[-55, 65, 35, 'dirt'], [-56, 66, 35, 'dirt'], [-56, 67, 34, 'dirt'],
    [-56, 68, 34, 'grass_block'], [-56, 69, 34, 'snow']];
  const cut = await firstStarterScoutStep(t, {
    position: { x: -54.5, y: 66, z: 35.5 }, yaw: 0, food: 20, stage: 'stone',
    replayedLandings: Array.from({ length: 7 }, (_, i) => i % 2 ? [-55, 66, 35] : [-56, 67, 35]),
    cells: bank.map(([x, y, z, name]) => ({ x, y, z, b: `minecraft:${name}` })),
    timber: [{ name: 'minecraft:spruce_log', positions: [[-51, 71, 30], [-51, 72, 30], [-51, 73, 30]] }],
    recordCut: true,
  });
  assert.deepEqual(cut, { break: [-56, 69, 34] });
});

test('LxebC5: cut a checked stair when pacing below a distant oak without a pick', { timeout: 25_000 }, async t => {
  const cut = await firstStarterScoutStep(t, {
    position: { x: 142.5, y: 79, z: -147.5 }, yaw: 180, food: 20, recordCut: true,
    replayedLandings: [[150, -201], [151, -201], [150, -201], [150, -200],
      [150, -201], [151, -201], [150, -201], [151, -201]].map(([x, z]) => [x, 80, z]),
    cells: [
      ...[150, 151].map(x => ({ x, y: 79, z: -201, b: 'minecraft:terracotta' })),
      ...[80, 81, 82, 83].map(y => ({ x: 151, y, z: -202,
        b: y === 81 ? 'minecraft:orange_terracotta' : 'minecraft:terracotta' })),
    ],
    timber: [{ name: 'minecraft:dark_oak_log', positions: [[119, 88, -245], [122, 88, -245]] }],
  });
  assert.deepEqual(cut, { break: [151, 82, -202] });
});

test('s9TOKJ: finish the stair a timber climb aimed at before abandoning the wall', { timeout: 25_000 }, async t => {
  const cut = await firstStarterScoutStep(t, {
    position: { x: 142.5, y: 79, z: -147.5 }, yaw: 180, food: 20, recordCut: true,
    replayedLandings: [[142, 80, -158], [142, 83, -168], [142, 83, -178], [142, 81, -183], [142, 80, -184],
      [143, 77, -184], [144, 76, -184], [144, 77, -185], [145, 76, -185], [145, 77, -186], [146, 77, -186],
      [146, 78, -187], [147, 77, -187], [147, 78, -188], [148, 78, -188], [148, 79, -189], [150, 79, -189],
      [150, 80, -191], [149, 81, -191], [149, 82, -193], [150, 82, -193], [149, 82, -193], [149, 82, -192]],
    cells: [
      ...[149, 150].map(x => ({ x, y: 81, z: -192, b: 'minecraft:orange_terracotta' })),
      ...['terracotta', 'white_terracotta', 'light_gray_terracotta', 'terracotta'].map((name, i) =>
        ({ x: 148, y: i + 82, z: -192, b: 'minecraft:' + name })),
    ],
    timber: [{ name: 'minecraft:dark_oak_log', positions: [[119, 88, -245], [122, 88, -245]] }],
  });
  assert.deepEqual(cut, { break: [148, 84, -192] });
});

test('the solo timber scout drops toward lower birches only with a dry way onward (k1gA0n)', { timeout: 25_000 }, async t => {
  // Survey 258. The walk to [-6,93,-16] passed this turn on the way uphill.
  const ridge = [[-6, 91, -18], [-6, 92, -17], [-6, 93, -16], [-7, 92, -16]];
  const descent = [[-7, 88, -18], [-8, 87, -18], [-8, 88, -17], [-9, 87, -17], [-9, 88, -16],
    [-10, 87, -16], [-10, 88, -15], [-11, 87, -15], [-12, 86, -15], [-12, 86, -14], [-13, 86, -14]];
  const step = route => firstStarterScoutStep(t, {
    position: { x: -5.5, y: 91, z: -17.5 }, yaw: 0, food: 20, stage: 'stone',
    timber: [{ name: 'minecraft:birch_log', positions: [86, 87, 88, 89, 90].map(y => [-14, y, -13]) }],
    cells: [...ridge, ...route].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:grass_block' })),
  });
  assert.deepEqual(await step(descent), [-7, 88, -18]);
  assert.deepEqual(await step(descent.slice(0, 1)), [-6, 93, -16]);
});

test('MOY5td: a lone timber scout leaves a bare ridge by a checked descent', { timeout: 25_000 }, async t => {
  // Sand ledge at y=98. North drops twice into a clear valley. East leads back up the dune.
  const ledge = [[-287, 98, 222], [-286, 98, 222], [-286, 98, 221], [-285, 98, 221], [-287, 98, 223]];
  const north = [96, 94, 93, 93, 92, 92, 92].map((y, i) => [-287, y, 221 - i]);
  const next = route => firstStarterScoutStep(t, {
    position: { x: -286.5, y: 98, z: 222.5 }, yaw: 0, food: 16, stage: 'adoption',
    replayedLandings: [[-287, 98, 223], [-287, 98, 222]],
    cells: [...ledge, ...route].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:sand' })),
  });
  assert.deepEqual(await next(north), north[0]);
  assert.notDeepEqual(await next(north.slice(0, 1)), north[0], 'avoid a landing with no way onward');
});

test('a failed climb at the shore still checks the crossing toward timber (xBFx7v)', { timeout: 25_000 }, async t => {
  const next = await firstStarterScoutStep(t, {
    position: { x: 11.5, y: 63, z: 0.5 }, yaw: 0, food: 20, stage: 'stone',
    timber: [{ name: 'minecraft:acacia_log', positions: [[41, 95, 16], [52, 83, -1]] }],
    replayedLandings: [[17, 0], [17, -1], [20, -1], [20, -2], [21, -2], [21, -3], [22, -3], [22, -4],
      [23, -4], [23, -5], [24, -5], [24, -6], [25, -6], [25, -7], [25, -6]].map(([x, z]) => [x, 63, z]),
    // Retain the sandy retreat and a water path to the walkable bank in the saved world.
    cells: [
      ...[23, 24, 25].map(x => ({ x, y: 62, z: -6, b: 'minecraft:sand' })),
      ...Array.from({ length: 9 }, (_, i) => ({ x: 26 + i, y: 62, z: -6, b: 'minecraft:water' })),
      ...Array.from({ length: 13 }, (_, i) => ({ x: 35, y: 62, z: -6 + i, b: 'minecraft:water' })),
      { x: 35, y: 62, z: 7, b: 'minecraft:grass_block' }, { x: 35, y: 63, z: 8, b: 'minecraft:grass_block' },
    ],
    expectedDecision: /The trees are above this shelf/,
  });
  assert.equal(next.yaw, -90, `expected an eastward swim toward the bank, got ${JSON.stringify(next)}`);
});

test('the scout waits for the village to load before leaving the landing (SQMPuP)', { timeout: 25_000 }, async t => {
  const position = { x: -154.5, y: 93, z: -251.5 };
  const next = await firstStarterScoutStep(t, {
    position, yaw: 0, food: 20, stage: 'stone', airborneSamples: 12,
    cells: Array.from({ length: 12 }, (_, i) => ({ x: -155, y: 92, z: -252 + i, b: 'minecraft:grass_block' })),
  });
  assert.equal(next[0], -155);
  assert.ok(next[2] > -252);
});

test('OEDdUo: harvest the oak in reach on the last scouting step', { timeout: 25_000 }, async t => {
  const cut = await firstStarterScoutStep(t, {
    position: { x: -161.5, y: 104, z: -36.5 }, yaw: -90, food: 20,
    replayedLandings: Array.from({ length: 110 }, (_, i) => [-161 + i, 104, -37]),
    finalCrosshair: { type: 'block', pos: [-52, 105, -38], block: 'minecraft:oak_log', face: 'south' },
    cells: [104, 105, 106].map(y => ({ x: -52, y, z: -38, b: 'minecraft:oak_log' })),
    recordCut: true,
  });
  assert.deepEqual(cut, { break: [-52, 105, -38] });
});

test('kuBWio: keep closing on the tree in sight at the end of a search', { timeout: 25_000 }, async t => {
  const next = await firstStarterScoutStep(t, {
    position: { x: -168.5, y: 72, z: -20.5 }, yaw: -90, food: 6, timeOfDay: 9646,
    replayedLandings: Array.from({ length: 110 }, (_, i) => [-168 + i, 72, -21]),
    timber: [{ name: 'minecraft:acacia_log', positions: [[-43, 72, -21], [-43, 73, -21]] }],
    cells: [-59, -58].map(x => ({ x, y: 71, z: -21, b: 'minecraft:terracotta' })),
    expectedDecision: /Getting closer to the tree/,
  });
  assert.deepEqual(next, [-58, 72, -21]);
});

test('T3lv18: keep going after picking up a plank on the last scouting step', { timeout: 25_000 }, async t => {
  const next = await firstStarterScoutStep(t, {
    position: { x: -168.5, y: 72, z: -20.5 }, yaw: -90, food: 20, timeOfDay: 3350,
    replayedLandings: Array.from({ length: 110 }, (_, i) => [-168 + i, 72, -21]),
    slots: [{ slot: 0, id: 'minecraft:dark_oak_planks', count: 1 }],
    cells: [-59, -58].map(x => ({ x, y: 71, z: -21, b: 'minecraft:terracotta' })),
    expectedDecision: /Still making progress in daylight/,
  });
  assert.deepEqual(next, [-58, 72, -21]);
});

async function firstStarterScoutStep(t, { position, yaw, food, timeOfDay, cells, oak,
  timber = oak ? [{ name: 'minecraft:oak_log', positions: [oak] }] : [], stage = 'adoption', replayedLandings = [],
  expectedDecision, airborneSamples = 0, threats = [], wildlife = [], recordCut = false, threatsAfterLanding = [], scans,
  healthAfterLanding = 20, airborneAfterWalk = 0, finalCrosshair, blockedBeforeLanding, slots = [] }) {
  const root = await mkdtemp(join(tmpdir(), 'expedition-timber-step-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const report = join(root, 'report');
  const status = join(report, 'status');
  const player = {
    name: 'Player0', dimension: 'minecraft:overworld', inWorld: true, onGround: true,
    health: 20, food, air: 300, gameTime: 3700, timeOfDay, position, yaw, pitch: 4, threats,
  };
  let firstStep;
  const landings = [...replayedLandings];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name, arguments: args } = params;
    let result = {};
    if (recordCut && name === 'look' && args.at) {
      const block = cells.find(({ x, y, z }) => String([x, y, z]) === String(args.at));
      player.crosshair = block && { type: 'block', pos: args.at, block: block.b };
    }
    if (name === 'observe') {
      player.onGround = airborneSamples <= 0;
      if (!player.onGround) airborneSamples--;
      result = player;
    }
    if (name === 'get_inventory') result = { slots: landings.length ? [] : slots };
    if (name === 'select_slot') result = { mainHand: slots.find(item => item.slot === args.slot) };
    if (name === 'get_blocks') {
      const { x, y, z } = player.position;
      const floor = [Math.floor(x), Math.floor(x) + 1].map(x => ({
        x, y: y - 1, z: Math.floor(z), b: 'minecraft:terracotta',
      }));
      if (blockedBeforeLanding) floor.push(...cells.filter(cell => cell.b.endsWith('_log')));
      result = { cells: landings.length && !player.threats.length ? floor : cells };
      if (slots.length) {
        result.size = args.size;
        result.origin = args.center.map((v, i) => v - Math.floor(args.size[i] / 2));
      }
    }
    if (name === 'get_entities') result = { entities: [...player.threats, ...wildlife] };
    if (name === 'scan_blocks') {
      scans?.push(Math.floor(player.position.z));
      const center = args.center ?? Object.values(player.position).map(Math.floor);
      result = { matches: timber.map(({ name, positions }) => {
        const found = positions.filter(pos => pos.every((value, axis) => Math.abs(value - center[axis]) <= args.radius));
        return { name, positions: found.slice(0, args.max), truncated: found.length > args.max };
      }).filter(({ positions }) => positions.length) };
    }
    const reply = { jsonrpc: '2.0', id, result: method === 'initialize' ? {} : { structuredContent: result } };
    if (!player.onGround && (name === 'go_to' || name === 'scan_blocks')) {
      reply.error = { code: -32603, message: 'Scouted before landing' };
      delete reply.result;
    } else if (name === 'break_block' && landings.length && blockedBeforeLanding) {
      reply.result.structuredContent = { broken: false, status: 'blocked', blockedAt: blockedBeforeLanding };
    } else if (name === 'go_to' && landings.length) {
      const [x, y, z] = landings.shift();
      player.threats = threatsAfterLanding;
      if (!landings.length && finalCrosshair) player.crosshair = finalCrosshair;
      player.health = healthAfterLanding;
      airborneSamples = airborneAfterWalk;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      reply.result.structuredContent = { arrived: true,
        position: [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5] };
    } else if (name === 'go_to' || (name === 'move' && args.forward) || (recordCut && ['break_block', 'place_block'].includes(name))) {
      firstStep = name === 'break_block' ? { break: args.pos }
        : name === 'place_block' ? { place: args.pos } : args.pos ?? args;
      delete reply.result;
      reply.error = { code: -32603, message: 'Recorded the first timber scouting step' };
    }
    response.end(JSON.stringify(reply));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await mkdir(report);
  await writeFile(status, 'ready');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    // T3lv18 replays 110 landings through the bridge. Leave time for cleanup within the 25 s test.
    cwd: root, timeout: replayedLandings.length ? 22_000 : 15_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: stage, MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '0',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => /Recorded the first timber scouting step/.test(error.stderr));
  if (expectedDecision) assert.match(await readFile(join(report, 'playtest.log'), 'utf8'), expectedDecision);
  return firstStep;
}

test('the timber scout leaves a shelf after the climb retraces its footing (CVhfgC)', { timeout: 25_000 },
  t => replayBlockedTimberClimb(t));

test('the timber scout looks for another way around an uphill stone face (S1VApo)', { timeout: 25_000 },
  t => replayBlockedTimberClimb(t, { solidFace: true }));

async function replayBlockedTimberClimb(t, { solidFace = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'expedition-timber-shelf-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const report = join(root, 'report');
  const status = join(report, 'status');
  const trail = [[-128, 63, -64], [-128, 63, -63], [-130, 63, -63], [-135, 63, -62],
    [-134, 63, -62], [-133, 63, -62], [-132, 63, -62], [-133, 63, -62],
    [-133, 65, -66], [-135, 66, -66], [-135, 67, -67], [-136, 67, -67],
    [-137, 67, -67], [-138, 67, -67], [-139, 67, -67], [-141, 67, -67],
    [-141, 67, -66], [-142, 67, -66], [-141, 67, -66]];
  const cells = [...trail, [-133, 63, -63], [-133, 64, -64], [-133, 64, -65], [-134, 65, -66], [-140, 67, -67],
    [-130, 63, -62], [-131, 63, -62], [-136, 63, -62], [-135, 63, -63],
    ...Array.from({ length: 11 }, (_, i) => [-142 - i, 66, -66])]
    .map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:grass_block' }));
  let walked = 0;
  let nextStep;
  let aimedAt;
  const cuts = [];
  const finalCalls = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name, arguments: args } = params;
    const [x, y, z] = trail[walked];
    if (walked === trail.length - 1) finalCalls.push([name, args]);
    let result = {};
    if (name === 'observe') result = { name: 'Player0', dimension: 'minecraft:overworld', inWorld: true,
      onGround: true, health: 20, food: 20, gameTime: 3000, position: { x: x + 0.5, y, z: z + 0.5 },
      crosshair: aimedAt && { pos: aimedAt, block: 'minecraft:stone' } };
    if (name === 'get_inventory') result = { slots: [] };
    if (name === 'get_blocks') {
      const rock = solidFace && walked === trail.length - 1
        ? [y - 1, y, y + 1].map(level => ({ x: x + 1, y: level, z, b: 'minecraft:stone' })) : [];
      result = { cells: [...cells, ...rock].filter(cell =>
        ['x', 'y', 'z'].every((axis, i) => Math.abs(cell[axis] - args.center[i]) <= Math.floor(args.size[i] / 2))) };
    }
    if (name === 'scan_blocks') result = { matches: [{ name: 'minecraft:oak_log',
      positions: [[-135, 73, -56], [-135, 74, -56], [-135, 75, -56]] }] };
    const reply = { jsonrpc: '2.0', id };
    if (name === 'look') aimedAt = args.at;
    if (name === 'break_block') {
      cuts.push(args.pos);
      result = { broken: true };
    }
    if (name === 'go_to') {
      if (walked === trail.length - 1) {
        nextStep = args.pos;
        reply.error = { code: -32603, message: 'Recorded the next shelf waypoint' };
      } else {
        // Replay the archived footing through the reversal, then read the controller's next choice.
        walked++;
        const [tx, ty, tz] = args.pos;
        result = { arrived: true, position: [tx + 0.5, ty, tz + 0.5] };
      }
    }
    if (!reply.error) reply.result = method === 'initialize' ? {} : { structuredContent: result };
    response.end(JSON.stringify(reply));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await mkdir(report);
  await writeFile(status, 'ready');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 15_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: 'adoption', MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '0',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => {
    assert.match(error.stderr, /Recorded the next shelf waypoint/, `moves: ${walked}\n${error.stdout.slice(-4500)}`);
    return true;
  });
  if (solidFace) assert.deepEqual(cuts, [], 'Do not start a hand-cut stone stair to reach a tree');
  assert.match(await readFile(join(report, 'playtest.log'), 'utf8'), /No safe step up remains on this route/,
    JSON.stringify(finalCalls));
  assert.equal(nextStep[1], 66, `expected a dry step off the shelf, got ${nextStep}`);
}

test('a timber scout that stalls on the coast swims to a new bank nearer the known trees (XCnvcp)', { timeout: 25_000 }, t =>
  assertStarterTimberCrossing(t, [[13, 63, 0]]));

test('dM8FSW: swim to surveyed dry ground for wood even when too hungry to sprint', { timeout: 25_000 }, t =>
  assertStarterTimberCrossing(t, [[13, 63, 0]], 6));

test('a timber scout leaves a searched shore for a surveyed new bank without a known tree', { timeout: 25_000 }, t =>
  assertStarterTimberCrossing(t, []));

test('IkMr1Q: leave a stranded shore when abandoning a high tree, before scanning again', { timeout: 25_000 }, async t => {
  // From [57,65,-545] to [55,84,-539], translated to the fixture's [0,63,0].
  const scans = await assertStarterTimberCrossing(t, [[-2, 82, 6]]);
  assert.equal(scans, 8);
});

async function assertStarterTimberCrossing(t, logs, food = 14) {
  let scans = 0;
  const root = await mkdtemp(join(tmpdir(), 'expedition-timber-crossing-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const status = join(root, 'status');
  const player = { name: 'Player0', dimension: 'minecraft:overworld', inWorld: true, onGround: true,
    health: 20, food, air: 300, gameTime: 3000, timeOfDay: 3000, position: { x: 0.5, y: 63, z: 0.5 } };
  const cells = Array.from({ length: 17 }, (_, index) => {
    const x = index - 2;
    return { x, y: 62, z: 0, b: x > 0 && x < 10 ? 'minecraft:water' : 'minecraft:grass_block' };
  });
  let crossed = false;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name, arguments: args } = params;
    const reply = { jsonrpc: '2.0', id };
    let result = {};
    if (name === 'observe') result = { ...player, position: crossed ? { x: 10.5, y: 63, z: 0.5 } : player.position };
    if (name === 'get_inventory') result = { slots: [] };
    if (name === 'get_blocks') result = { cells };
    if (name === 'scan_blocks') {
      if (!crossed && args.radius === 32) scans++;
      result = { matches: logs.length ? [{ name: 'minecraft:oak_log', positions: logs }] : [] };
      if (crossed) reply.error = { code: -32603, message: 'Timber search resumed across the water' };
    }
    if (name === 'go_to') result = { arrived: false, reason: 'timed out 1 block away', position: [0.5, 63, 0.5] };
    if (name === 'move' && args.forward && Math.abs(args.yaw + 90) < 1) crossed = true;
    if (!reply.error) reply.result = method === 'initialize' ? {} : { structuredContent: result };
    response.end(JSON.stringify(reply));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await writeFile(status, 'ready');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 15_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: 'adoption', MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '0',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => /Timber search resumed across the water/.test(error.stderr));
  assert.equal(crossed, true);
  return scans;
}

test('the starter scout keeps looking after a trunk yields only one carried log (Y5SBaE)', { timeout: 25_000 }, t =>
  replayShortHarvest(t, {
    wood: 'minecraft:oak_log', trunk: [[-197, 79, 402], [-197, 80, 402], [-197, 81, 402]],
    start: { x: -191.5, y: 78, z: 400.5 }, pickup: { x: -196.476, y: 75, z: 402.7 },
    footing: [-192, -193, -194, -195].map(x => ({ x, y: 77, z: 400, b: 'minecraft:grass_block' })),
    drops: [{ id: 430, pos: [-196.87, 79, 402.13] }, { id: 435, pos: [-196.71, 81.75, 402.59] }],
  }));

test('the starter scout looks for wood from the retreat landing after a creeper interrupts pickup (VP7Tpk)',
  { timeout: 25_000 }, t => replayShortHarvest(t, {
    wood: 'minecraft:birch_log', trunk: [[-2, 116, -3], [-2, 117, -3], [-2, 118, -3]],
    start: { x: 0.5, y: 116, z: 0.5 }, pickup: { x: -1.14, y: 116, z: -0.7 },
    drops: [{ id: 348, pos: [-1.57, 118.3, -2.5] }, { id: 305, pos: [-1.81, 116, -3.31], count: 2 }],
    creeper: { id: 284, type: 'minecraft:creeper', distance: 5.3, lineOfSight: true, hostile: true, pos: [-4.26, 116, -3.26] },
    footing: Array.from({ length: 9 }, (_, i) => ({
      x: i - 2, y: i >= 6 ? 114 : 115, z: -1, b: 'minecraft:grass_block',
    })),
    landing: { x: 4.67, y: 115, z: -0.53 },
  }));

async function replayShortHarvest(t, { wood, trunk, start, pickup, drops, creeper, footing = [], landing }) {
  const root = await mkdtemp(join(tmpdir(), 'expedition-timber-short-harvest-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const status = join(root, 'status');
  const walksAfterPickup = [];
  const stopAfterScout = new AbortController();
  let position = start;
  let cuts = 0;
  let nextScoutPosition;
  let craftRequests = 0;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name, arguments: args } = params;
    let result = {};
    switch (name) {
      case 'observe': result = { name: 'Player0', dimension: 'minecraft:overworld', inWorld: true, onGround: true,
        health: 20, food: 20, gameTime: 390, position, threats: creeper && position === pickup ? [creeper] : [] }; break;
      case 'get_inventory': result = { slots: craftRequests ? [{ id: 'minecraft:oak_planks', count: 4, slot: 8 }]
        : cuts ? [{ id: wood, count: 1, slot: 0 }] : [] }; break;
      case 'get_entities':
        result = { entities: cuts === 3 ? drops.map(({ id, pos, count = 1 }) => ({ id, pos, item: { id: wood, count } })) : [] };
        if (creeper && args.type === creeper.type) result = { entities: [creeper] };
        break;
      case 'scan_blocks':
        result = { matches: cuts < 3 ? [{ name: wood, positions: trunk }] : [] };
        if (cuts === 3 && args.radius === 16) {
          nextScoutPosition = position;
          stopAfterScout.abort();
        }
        break;
      case 'get_blocks': result = { cells: args.size.every(length => length === 3)
        ? trunk.slice(cuts).map(([x, y, z]) => ({ x, y, z, b: wood })) : footing }; break;
      case 'break_block':
        result = { broken: trunk.some(pos => String(pos) === String(args.pos)), block: wood };
        if (result.broken) cuts++;
        break;
      case 'go_to':
        if (args.pos && !cuts) {
          const [x, y, z] = args.pos;
          position = { x: x + 0.5, y, z: z + 0.5 };
        }
        if (args.entityId) position = pickup;
        if (creeper && args.entityId === drops[1].id) {
          result = { arrived: false, reason: 'interrupted: fleeing a creeper' };
          break;
        }
        if (creeper && args.pos && cuts === 3) {
          walksAfterPickup.push(args.pos);
          position = landing;
        }
        result = { arrived: true, position: Object.values(position) };
        break;
      case 'craft':
        craftRequests++;
        result = { success: true, crafted: 4 };
        break;
    }
    response.end(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'initialize' ? {} : { structuredContent: result } }));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await writeFile(status, 'ready');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 15_000, signal: stopAfterScout.signal, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: creeper ? 'stone' : 'adoption', MUSHROOM_EXPEDITION_SMOOTH_LOOK: creeper ? '1' : '0',
      MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '0',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => {
    assert.equal(error.code, 'ABORT_ERR', error.stderr);
    const progress = error.stdout.split('\n').filter(line => line.includes('"action":"objective_progress"'))
      .map(line => JSON.parse(line));
    assert.deepEqual(progress.map(({ objective, completed }) => [objective, completed]), [['starter-wood', 4]],
      'Three cuts earn only the one carried log');
    return true;
  });
  assert.equal(cuts, 3);
  if (creeper) {
    assert.equal(walksAfterPickup.length, 1);
    assert.ok(walksAfterPickup[0][0] > pickup.x, 'walk away from the creeper without turning back for drops');
  }
  assert.deepEqual(nextScoutPosition, landing ?? pickup);
  assert.equal(craftRequests, 0);
}

test('the starter scout resumes a productive chop after defending itself (kPY8bt)', { timeout: 25_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-timber-interrupted-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const status = join(root, 'status');
  const acacia = 'minecraft:acacia_log';
  const trunk = [134, 135, 136, 137, 138].map(y => [20, y, -69]);
  const footing = Array.from({ length: 10 }, (_, i) => ({ x: 20, y: 133, z: -66 - i, b: 'minecraft:stone' }));
  const zombie = { id: 168, type: 'minecraft:zombie', distance: 3.3, lineOfSight: true,
    health: 11, pos: [19.5, 133, -65.23], hostile: true };
  const player = { name: 'Player0', dimension: 'minecraft:overworld', inWorld: true, onGround: true,
    health: 20, food: 20, gameTime: 723, position: { x: 20.5, y: 134, z: -67.526 } };
  const swings = [];
  let position = player.position;
  let cuts = 0;
  let defending = false;
  let retreated = false;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name, arguments: args } = params;
    const reply = { jsonrpc: '2.0', id };
    const positions = trunk.slice(cuts);
    let result = {};
    switch (name) {
      case 'observe':
        result = { ...player, position, threats: defending ? [zombie] : [],
          crosshair: defending ? { type: 'block', pos: trunk[2], block: acacia } : { type: 'miss' } };
        break;
      case 'get_inventory': result = { slots: cuts ? [{ id: acacia, count: cuts, slot: 0 }] : [] }; break;
      case 'get_entities': result = { entities: defending ? [zombie] : [] }; break;
      case 'scan_blocks':
        result = { matches: [{ name: acacia, positions }] };
        if (args.radius > 16) reply.error = { code: -32603, message: 'The scout started looking for another tree' };
        break;
      case 'get_blocks':
        result = { cells: [...footing, ...positions.map(([x, y, z]) => ({ x, y, z, b: acacia }))]
          .filter(cell => [cell.x, cell.y, cell.z].every((value, i) => value >= args.center[i] - Math.floor(args.size[i] / 2)
            && value < args.center[i] - Math.floor(args.size[i] / 2) + args.size[i])) };
        break;
      case 'break_block':
        swings.push(args.pos);
        if (cuts === 2 && swings.length === 3) {
          defending = true;
          result = { broken: false, block: acacia, ticks: 26, reason: 'interrupted: defending against minecraft:zombie' };
        } else if (!defending && String(args.pos) === String(trunk[cuts])) {
          cuts++;
          result = { broken: true, block: acacia };
        }
        break;
      case 'go_to':
        if (defending && args.pos[2] <= -71) {
          retreated = true;
          defending = false;
          position = { x: 20.49, y: 134, z: -72.34 };
        } else if (!defending && String(args.pos) === String(trunk[2])) {
          position = player.position;
        }
        result = { arrived: true, position: Object.values(position) };
        break;
      case 'craft': reply.error = { code: -32603, message: 'The scout reached starter crafting' }; break;
    }
    if (!reply.error) reply.result = method === 'initialize' ? {} : { structuredContent: result };
    response.end(JSON.stringify(reply));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await writeFile(status, 'ready');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 15_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: 'adoption', MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '0',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), /The scout reached starter crafting/);
  assert.ok(retreated);
  assert.deepEqual(swings, [...trunk.slice(0, 3), trunk[2]]);
});

test('the timber scout waits for a landing and swims back to shore after a fall (LP0n1N)', { timeout: 25_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-timber-landing-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const status = join(root, 'status');
  const player = { name: 'Player0', dimension: 'minecraft:overworld', inWorld: true,
    health: 20, food: 20, gameTime: 1000, position: { x: -13.5, y: 77, z: -64.5 } };
  const cells = Array.from({ length: 6 }, (_, i) =>
    ({ x: -14 - i, y: 76, z: -65, b: 'minecraft:grass_block' }));
  let walking = false;
  let walks = 0;
  let stops = 0;
  let resumed = false;
  let swimming = false;
  let swam = false;
  const shore = [{ x: -46, y: 61, z: -8, b: 'minecraft:water' },
    { x: -45, y: 61, z: -8, b: 'minecraft:stone' }];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name } = params;
    const reply = { jsonrpc: '2.0', id };
    let result = {};
    if (name === 'observe') result = { ...player, onGround: !walking && !swimming, inWater: swimming, air: 300,
      position: swimming ? { x: -45.6024, y: 61.358, z: -7.4781 }
        : swam ? { x: -44.5, y: 62, z: -7.5 }
          : { ...player.position, y: walking ? 77.42 : 77 }, agent: { goTo: walking } };
    if (name === 'get_blocks') result = { cells: swimming || swam ? shore : cells };
    if (name === 'get_inventory') result = { slots: [] };
    if (name === 'scan_blocks') {
      result = { matches: [] };
      if (walks === 1 && !walking) resumed = true;
      if (swam) reply.error = { code: -32603, message: 'Timber scout resumed on the dry bank' };
    }
    if (name === 'go_to') {
      walks++;
      walking = walks === 1;
      swimming = walks === 2;
      result = { arrived: false };
    }
    if (name === 'stop' && walking) {
      walking = false;
      stops++;
    }
    if (name === 'move' && swimming && params.arguments?.forward && params.arguments?.jump) {
      swimming = false;
      swam = true;
    }
    if (!reply.error) reply.result = method === 'initialize' ? {} : { structuredContent: result };
    response.end(JSON.stringify(reply));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await writeFile(status, 'ready');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 15_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: 'adoption', MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '0',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => {
    assert.match(error.stderr, /Timber scout resumed on the dry bank/);
    return true;
  });
  assert.equal(stops, 1);
  assert.equal(resumed, true);
  assert.equal(swam, true);
});

test('the timber scout keeps descending past the first bench of a barren ridge (8Sihs3)', { timeout: 25_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-timber-descent-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const status = join(root, 'status');
  const crest = [-146, 99, -508];
  const bench = [-153, 94, -508];
  // Footing from the two surveyed routes at 20:45:03.204 and 20:45:05.253.
  const downhill = [94, 94, 94, 94, 93, 92, 91, 89, 88, 88, 88, 88];
  const ridge = [
    ...[99, 98, 96, 96, 95, 95, 94, 94].map((y, i) => [-146 - i, y, -508]),
    ...downhill.map((y, i) => [-153 - i, y, -507]),
    ...[94, 94, 94, 94, 95, 95, 96, 97, 97, 98, 99].map((y, i) => [-152, y, -509 - i]),
  ].map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:terracotta' }));
  let feet = [-310, 72, -550];
  let warmupWalks = 0;
  const ridgeWalks = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name, arguments: args } = params;
    const reply = { jsonrpc: '2.0', id };
    let result = {};
    const [x, y, z] = feet;
    if (name === 'observe') result = { name: 'Player0', dimension: 'minecraft:overworld',
      inWorld: true, onGround: true, health: 20, food: 15, gameTime: 3400,
      position: { x: x + 0.5, y, z: z + 0.5 } };
    if (name === 'get_inventory') result = { slots: [] };
    if (name === 'scan_blocks') result = { matches: [] };
    if (name === 'get_blocks') result = { cells: y > 80 ? ridge
      : Array.from({ length: 11 }, (_, i) => ({ x: x + i, y: y - 1, z, b: 'minecraft:sand' })) };
    if (name === 'go_to') {
      if (y <= 80) feet = ++warmupWalks === 12 ? crest : args.pos;
      else {
        ridgeWalks.push(args.pos);
        feet = bench;
        if (ridgeWalks.length === 2) reply.error = { code: -32603, message: 'Recorded both ridge steps' };
      }
      result = { arrived: true, position: [feet[0] + 0.5, feet[1], feet[2] + 0.5] };
    }
    if (!reply.error) reply.result = method === 'initialize' ? {} : { structuredContent: result };
    response.end(JSON.stringify(reply));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await writeFile(status, 'ready');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 20_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: 'adoption', MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '0',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => {
    assert.match(error.stderr, /Recorded both ridge steps/,
      `After ${warmupWalks} warmup walks and ridge steps ${JSON.stringify(ridgeWalks)}: ${error.stderr || error.stdout.slice(-2500)}`);
    return true;
  });
  assert.deepEqual(ridgeWalks, [bench, [-153, 94, -507]]);
});

test('the timber scout resumes searching when backtracking reaches open air at the old trail height', { timeout: 12_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-timber-backtrack-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const status = join(root, 'status');
  const start = [0, 151, 0];
  const shelf = [-4, 140, 17];
  const returnLedge = [-5, 151, 6];
  let feet = start;
  let backtracking = false;
  let nextStep;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name, arguments: args } = params;
    const reply = { jsonrpc: '2.0', id };
    const [x, y, z] = feet;
    let result = {};
    if (name === 'observe') result = { name: 'Player0', dimension: 'minecraft:overworld',
      inWorld: true, onGround: true, health: 20, food: 20, gameTime: 2000,
      position: { x: x + 0.5, y, z: z + 0.5 } };
    if (name === 'get_inventory') result = { slots: [] };
    if (name === 'scan_blocks') result = { matches: [] };
    if (name === 'get_blocks') {
      const onReturnLedge = feet === returnLedge;
      const route = onReturnLedge ? [[x, y, z], [x + 1, y - 1, z], [x + 2, y - 2, z]]
        : Array.from({ length: 6 }, (_, i) => [x + i, y, z]);
      result = { cells: args.size[0] === 1 ? []
        : route.map(([bx, by, bz]) => ({ x: bx, y: by - 1, z: bz, b: 'minecraft:stone' })) };
      if (feet === shelf && args.size[0] > 5) {
        backtracking = (await readFile(join(root, 'playtest.log'), 'utf8').catch(() => ''))
          .includes('Retrace the higher route.');
      }
      if (onReturnLedge && args.size[0] === 5) {
        reply.error = { code: -32603, message: 'Still searching for an open terrace at the old trail height' };
      }
    }
    if (name === 'go_to') {
      if (feet === returnLedge) {
        nextStep = args.pos;
        reply.error = { code: -32603, message: 'Scout resumed from the old trail height' };
      }
      const proposed = args.pos;
      feet = backtracking ? returnLedge : shelf;
      result = { arrived: true, position: [proposed[0] + 0.5, proposed[1], proposed[2] + 0.5] };
    }
    if (!reply.error) reply.result = method === 'initialize' ? {} : { structuredContent: result };
    response.end(JSON.stringify(reply));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await writeFile(status, 'ready');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 7_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: 'stone', MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '0',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => {
    assert.match(error.stderr, /Scout resumed from the old trail height/);
    return true;
  });
  assert.deepEqual(nextStep, [-3, 149, 6]);
});

test('the timber scout finishes a productive climb or leaves it when all safe uphill steps are blocked (9is9Yc)', { timeout: 60_000 }, async t => {
  const { requestName, grantName } = await import('./expedition-wheel.mjs');
  const root = await mkdtemp(join(tmpdir(), 'expedition-timber-climb-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const report = join(root, 'report');
  const status = join(report, 'status');
  const request = join(report, requestName);
  const trail = [[-247.5, 66, -534.5], [-243.5, 63, -550.5], [-244.5, 63, -548.5]];
  const rise = [[-246.586, 64, -547.505], [-247.458, 65, -544.490]];
  let position = trail[0];
  let walks = 0;
  let climbSteps = 0;
  let requestedAfterStall = false;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const data of req) body += data;
    const { id, method, params } = JSON.parse(body);
    const reply = { jsonrpc: '2.0', id };
    const { name, arguments: args } = params;
    const log = await readFile(join(report, 'playtest.log'), 'utf8').catch(() => '');
    const changedRoute = log.includes('No safe step up remains on this route.');
    const climbing = log.includes('Retrace the higher route.') && !changedRoute;
    const [x, y, z] = position;
    let result = {};
    if (name === 'observe') {
      result = { name: 'Player0', dimension: 'minecraft:overworld', inWorld: true, onGround: true,
        inWater: false, health: 20, food: 10, gameTime: 7900, position: { x, y, z } };
    } else if (name === 'get_inventory') {
      result = { slots: [] };
      if (climbSteps === 3 && !requestedAfterStall) {
        requestedAfterStall = true;
        await writeFile(request, JSON.stringify({ id: 'blocked', at: new Date().toISOString(), intent: 'Find another step up' }));
      }
    } else if (name === 'scan_blocks') result = { matches: [] };
    else if (name === 'get_blocks') {
      const [cx, , cz] = args.center;
      const radius = Math.min(4, Math.floor(args.size[0] / 2));
      const cells = [];
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          cells.push({ x: cx + dx, y: y - 1, z: cz + dz, b: 'minecraft:sand' });
        }
      }
      result = { cells: climbing && climbSteps === 3 ? [] : cells };
    } else if (name === 'go_to') {
      position = climbing ? rise[Math.min(climbSteps++, 1)] : trail[++walks % 2 + 1];
      result = { arrived: true, position, player: { onGround: true, position } };
      if (climbSteps === 2) await writeFile(request, JSON.stringify({ id: 'shoreward', at: new Date().toISOString(),
        intent: 'Sprint along the sand north-west away from the sea' }));
      if (changedRoute) reply.error = { code: -32603, message: 'Reached another dry scouting route' };
    }
    if (!reply.error) reply.result = method === 'initialize' ? {} : { structuredContent: result };
    res.end(JSON.stringify(reply));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const watcher = setInterval(async () => {
    if (await readFile(join(report, grantName), 'utf8').catch(() => '')) await rm(request, { force: true });
  }, 25);
  t.after(async () => {
    clearInterval(watcher);
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await mkdir(report);
  await writeFile(status, 'ready');
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({ bindAddress: '127.0.0.1', allowCommands: false,
    authToken: 'loopback-test', port: server.address().port }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 45_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: 'stone', MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '0',
      MUSHROOM_EXPEDITION_WATCHER: '1', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => {
    assert.match(error.stderr, /Reached another dry scouting route/,
      `After ${walks} scout steps and ${climbSteps} climbing steps: ${error.stderr || error.stdout.slice(-3500)}`);
    const handoffs = error.stdout.split('\n').filter(line => line.includes('"action":"watcher_wheel"')).map(JSON.parse);
    assert.deepEqual(handoffs.map(({ state, intent }) => [state, intent]), [
      ['declined', undefined], ['yielded', 'Find another step up'], ['resumed', undefined],
    ]);
    return true;
  });
});

test('a prepared trial records its chosen brain settings before opening the watcher bridge', { timeout: 10_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-brain-start-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const report = join(root, 'report');
  try {
    await mkdir(dirname(source), { recursive: true });
    await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
    await mkdir(config, { recursive: true });
    // Stop at bridge publication so the test checks the ordering without starting a game or a server.
    await mkdir(join(report, 'bridge.json'), { recursive: true });
    await writeFile(join(config, 'mcagent.json'), JSON.stringify({
      bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: 1,
    }));
    const status = join(report, 'status');
    await writeFile(status, 'ready');
    await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
      cwd: root, timeout: 4_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
        MUSHROOM_EXPEDITION_STAGE: 'prepared-end-arena', MUSHROOM_EXPEDITION_RESUME: '0',
        MUSHROOM_EXPEDITION_WATCHER: '1', MUSHROOM_EXPEDITION_PRIVATE_RUN: '0',
        MUSHROOM_BRAIN_KNOBS: '{"watcherDrive":false,"slowBrain":false}' },
    }), error => /rename.*bridge\.json/.test(error.stderr));
    const settings = JSON.parse(await readFile(join(report, 'brain-knobs.json'), 'utf8'));
    assert.equal(settings.watcherDrive, false);
    assert.equal(settings.slowBrain, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('full End-ratchet milestones rank monotonically and classify gameplay failures as rewindable', async () => {
  const { campaignMilestone, campaignSaveDue, isRewindableFailure, milestoneRank } = await import('./expedition-checkpoint.mjs');
  const interval = 15 * 60_000;
  const ladder = [
    { phase: 'stone' },
    { phase: 'iron' },
    { phase: 'iron', firstIronHome: true },
    { phase: 'iron', firstIronHome: true, earnedIronPickaxe: true },
    { phase: 'nether' },
    { phase: 'nether-returned' },
    { phase: 'gather-eyes' },
    { phase: 'arm-for-end' },
    { phase: 'follow-eyes' },
    { phase: 'descend-stronghold' },
    { phase: 'cross-end' },
    { phase: 'end-surface' },
    { phase: 'end-crystals' },
  ];
  let previousRank = 0;
  let previousMilestone = 'stone';
  for (const state of ladder) {
    const m = campaignMilestone(state);
    assert.ok(m, `Expected milestone for ${JSON.stringify(state)}`);
    const rank = milestoneRank(state);
    assert.ok(rank > previousRank, `Expected ${m} (${rank}) > ${previousRank}`);
    if (m !== previousMilestone) {
      assert.equal(campaignSaveDue(m, previousMilestone, 1, interval, 'ready'), true);
    }
    previousRank = rank;
    previousMilestone = m;
  }
  assert.equal(campaignMilestone({ phase: 'end-dragon' }), undefined);
  assert.equal(isRewindableFailure(new Error('Could not collect a reachable log for more planks'), { inWorld: true, hasProgress: true }), true);
  assert.equal(isRewindableFailure(new Error('Expected an empty expedition inventory'), { inWorld: true, hasProgress: true }), false);
  assert.equal(isRewindableFailure(new Error('Some startup failure'), { inWorld: false, hasProgress: true }), false);
});

test('exploration backoff rotates open-scouting headings across attempts and repels failed zones', async () => {
  const { configureExploration, dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [];
  for (let x = -12; x <= 12; x++) {
    for (let z = -12; z <= 12; z++) {
      floor.push({ x, y: 63, z, b: 'minecraft:grass_block' });
    }
  }
  try {
    const headings = new Set();
    for (let attempt = 0; attempt < 4; attempt++) {
      configureExploration({ seed: '42', attempt, failedZones: [] });
      const wp = dryWaypoint(floor, [0, 64, 0], [], undefined, 'surface');
      assert.ok(wp);
      headings.add(`${Math.sign(wp[0])},${Math.sign(wp[2])}`);
    }
    assert.ok(headings.size >= 3, `Expected diversified compass quadrants across attempts, got ${[...headings]}`);

    configureExploration({ seed: '42', attempt: 0, failedZones: [] });
    const unrepelled = dryWaypoint(floor, [0, 64, 0], [], undefined, 'surface');
    configureExploration({ seed: '42', attempt: 0, failedZones: [unrepelled] });
    const repelled = dryWaypoint(floor, [0, 64, 0], [], undefined, 'surface');
    assert.notDeepEqual(repelled, unrepelled, 'Expected failedZone penalty to steer away from prior failure');
  } finally {
    configureExploration(null);
  }
});

test('campaign recovery persists failed zones and increments rewind attempt across retries', {
  timeout: 15_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-ratchet-mem-'));
  try {
    const initial = join(root, 'build/playtest-reports/expedition-survival.seed/campaign-checkpoint-10-2');
    await mkdir(join(initial, 'world'), { recursive: true });
    await writeFile(join(initial, 'restore.json'), '{}');
    await writeFile(join(initial, 'world/level.dat'), '');
    await mkdir(join(root, 'scripts'));
    await writeFile(join(root, 'scripts/run-mushroom-java-survival.sh'),
      '#!/bin/sh\nexec "$MUSHROOM_EXPEDITION_NODE" fixture.cjs\n');
    await writeFile(join(root, 'scripts/run-mushroom-java-survival.ps1'),
      "param([string] $BridgeJar)\n& $env:MUSHROOM_EXPEDITION_NODE fixture.cjs\nexit $LASTEXITCODE\n");
    await writeFile(join(root, 'fixture.cjs'), [
      "const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');",
      "const { join, resolve } = require('node:path');",
      "const count = existsSync('count') ? Number(readFileSync('count', 'utf8')) + 1 : 1;",
      "writeFileSync('count', String(count));",
      "const report = resolve('build', 'playtest-reports', 'expedition-survival.' + count);",
      "mkdirSync(join(report, 'saved-world'), { recursive: true });",
      "console.log('Report: ' + report);",
      "appendFileSync('attempts', (process.env.MUSHROOM_EXPEDITION_REWIND_ATTEMPT || '0') + '\\n');",
      "writeFileSync(join(report, 'restored-checkpoint.json'), '{}');",
      "writeFileSync(join(report, 'saved-world', 'level.dat'), '');",
      "writeFileSync(join(report, 'playtest.log'), `[2026-11-30T00:00:00Z] Status | At ${count * 10}, 64, -20. Health 12/20, food 14/20.\\n`);",
      "if (count === 3) process.exit(0);",
      "writeFileSync(join(report, 'gameplay-stall'), 'Could not stock provisions');",
      "process.exitCode = 1;",
    ].join('\n'));
    await run(process.execPath, [resolve(__dirname, 'expedition-recovery.mjs'), 'bridge.jar'], {
      cwd: root,
      env: {
        ...process.env,
        MUSHROOM_EXPEDITION_NODE: process.execPath,
        MUSHROOM_EXPEDITION_RESTORE_MANIFEST: join(initial, 'restore.json'),
        MUSHROOM_EXPEDITION_RATCHET_RETRIES: '4',
      },
    });
    const attempts = (await readFile(join(root, 'attempts'), 'utf8')).trim().split('\n');
    assert.deepEqual(attempts, ['0', '1', '2']);
    const mem = JSON.parse(await readFile(join(initial, 'rewind-memory.json'), 'utf8'));
    assert.equal(mem.attempts, 2);
    assert.deepEqual(mem.failedZones, [[10, 64, -20], [20, 64, -20]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('leaveQuarry releases a companion stationed at the surface quarry entrance upon surfacing', async () => {
  const { leaveQuarry } = await import('./expedition-home.mjs');
  let pos = [0, 62, 0];
  let released = 0;
  const action = async (name, args) => {
    if (name === 'observe') {
      return { inWorld: true, onGround: true, inWater: false, dead: false, health: 20,
        position: { x: pos[0] + 0.5, y: pos[1], z: pos[2] + 0.5 } };
    }
    if (name === 'go_to') {
      pos = args.pos;
      return { arrived: true, position: [pos[0] + 0.5, pos[1], pos[2] + 0.5] };
    }
    if (name === 'get_blocks') {
      return { cells: [
        { x: 0, y: 61, z: 0, b: 'minecraft:stone' },
        { x: 0, y: 62, z: 1, b: 'minecraft:stone' },
        { x: 0, y: 63, z: 2, b: 'minecraft:stone' },
      ], stats: { unloadedChunks: 0 } };
    }
    return {};
  };
  await leaveQuarry(action, [[0, 64, 2], [0, 63, 1]], {
    releaseQuarryCompanion: async () => { released++; },
  });
  assert.equal(released, 1);
  assert.deepEqual(pos, [0, 64, 2]);
});

test('exactTargets camp routes steer around recorded failedZones on retries instead of repeating the stall', async () => {
  const { configureExploration, dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [];
  for (let x = 0; x <= 8; x++) {
    floor.push({ x, y: 63, z: 0, b: 'minecraft:grass_block' });
  }
  for (let x = 0; x <= 8; x++) {
    floor.push({ x, y: 63, z: 2, b: 'minecraft:grass_block' });
  }
  floor.push({ x: 0, y: 63, z: 1, b: 'minecraft:grass_block' });
  floor.push({ x: 8, y: 63, z: 1, b: 'minecraft:grass_block' });
  try {
    configureExploration({ seed: '99', attempt: 0, failedZones: [] });
    const direct = dryWaypoint(floor, [0, 64, 0], [], undefined, 'surface', new Set(), undefined, [[8, 64, 0]]);
    assert.deepEqual(direct, [8, 64, 0]);
    configureExploration({ seed: '99', attempt: 1, failedZones: [[4, 64, 0]] });
    const detoured = dryWaypoint(floor, [0, 64, 0], [], undefined, 'surface', new Set(), undefined, [[8, 64, 0]]);
    assert.deepEqual(detoured, [0, 64, 2], 'Expected exactTargets retry to detour around the stalled corridor');
  } finally {
    configureExploration(null);
  }
});

test('exactTargets retries can rejoin the direct corridor beyond a failed crossing', async () => {
  const { configureExploration, dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [];
  for (let x = 0; x <= 9; x++) floor.push({ x, y: 63, z: 0, b: 'minecraft:grass_block' });
  for (let x = 0; x <= 6; x++) floor.push({ x, y: 63, z: 2, b: 'minecraft:grass_block' });
  for (const x of [0, 6]) floor.push({ x, y: 63, z: 1, b: 'minecraft:grass_block' });
  try {
    configureExploration({ seed: '99', attempt: 1, failedZones: [[3, 64, 0]] });
    assert.deepEqual(dryWaypoint(floor, [0, 64, 0], [], undefined, 'surface', new Set(), undefined, [[9, 64, 0]]), [0, 64, 2]);
  } finally {
    configureExploration(null);
  }
});

test('field recovery changes an exhausted tactic and preserves the same world clues across retries', async () => {
  const { ExpeditionOwnerDeath, ExpeditionStall, retoolOverworldCheckpoint } = await import('./expedition-checkpoint.mjs');
  const checkpoint = { owner: 'Survival', bridgeFingerprint: 'bridge', stage: 'expedition',
    phase: 'iron', camp: { bed: [7, 64, 10] }, dog: 'original', quarry: [[8, 62, 11]] };
  const player = { inWorld: true, dimension: 'minecraft:overworld', gameTime: 2_000,
    position: { x: -12.2, y: 63, z: 42.9 } };
  const first = retoolOverworldCheckpoint(new ExpeditionStall('Could not reach Mushroom'), checkpoint, player, [8.4, 62, 11.2]);
  assert.equal(first.phase, 'starter');
  assert.equal(first.owner, checkpoint.owner);
  assert.equal(first.dog, checkpoint.dog);
  assert.equal(first.quarry, undefined);
  assert.deepEqual(first.fieldRecovery.previousCamp, checkpoint.camp.bed);
  assert.deepEqual(first.fieldRecovery.failedZones, [[-13, 63, 42]]);
  const next = retoolOverworldCheckpoint(new Error('Could not collect a reachable log for more planks'),
    first, { ...player, position: { x: 33, y: 63, z: -42 } });
  assert.equal(next.fieldRecovery.attempts, 2);
  assert.deepEqual(next.fieldRecovery.lastSight, [8.4, 62, 11.2]);
  assert.deepEqual(next.fieldRecovery.failedZones, [[-13, 63, 42], [33, 63, -42]]);
  assert.equal(retoolOverworldCheckpoint(new Error('Sheep search ended before earning three matching wool blocks'),
    next, player), null);
  assert.equal(retoolOverworldCheckpoint(new ExpeditionOwnerDeath('Died'), checkpoint, player), null);
  assert.equal(retoolOverworldCheckpoint(new Error('The launcher no longer owns this expedition'), checkpoint, player), null);
  assert.equal(retoolOverworldCheckpoint(new ExpeditionStall('Could not reach Mushroom'),
    { ...checkpoint, portalCasting: { prepared: { layer: 2 } } }, player), null);
  assert.equal(retoolOverworldCheckpoint(new ExpeditionStall('A Nether route failed'), checkpoint,
    { ...player, dimension: 'minecraft:the_nether' }), null);
});

test('a stalled advanced campaign retains its earned checkpoint and original companion', async () => {
  const { ExpeditionStall, retoolOverworldCheckpoint } = await import('./expedition-checkpoint.mjs');
  const checkpoint = { owner: 'Survival', stage: 'expedition', phase: 'iron', firstIronHome: true,
    camp: { bed: [7, 64, 10] }, dog: 'original' };
  const player = { inWorld: true, dimension: 'minecraft:overworld', gameTime: 2_000,
    position: { x: -12.2, y: 63, z: 42.9 } };
  for (const earned of [{}, { earnedIronPickaxe: true }, { hasWaterBucket: true }, { phase: 'portal-site' }]) {
    assert.equal(retoolOverworldCheckpoint(new ExpeditionStall('Could not reach Mushroom'),
      { ...checkpoint, ...earned }, player), null);
  }
});

test('a blocked return for dropped portal gear starts a field recovery in the same world', async () => {
  const { ExpeditionLoadoutRecoveryBlocked, retoolOverworldCheckpoint } = await import('./expedition-checkpoint.mjs');
  const checkpoint = { owner: 'Survival', stage: 'expedition', phase: 'iron', hasWaterBucket: true,
    camp: { bed: [7, 64, 10] }, dog: 'original', recoveryDestination: [21, 63, 42],
    fieldRecovery: { attempts: 1, lastSight: [14.2, 62, 44.3] } };
  const player = { inWorld: true, dimension: 'minecraft:overworld', gameTime: 2_000,
    position: { x: -12.2, y: 63, z: 42.9 } };
  const blocked = new ExpeditionLoadoutRecoveryBlocked('The route to the dropped gear ran out of safe steps');
  const next = retoolOverworldCheckpoint(blocked, checkpoint, player);
  assert.equal(next.phase, 'starter');
  assert.equal(next.owner, checkpoint.owner);
  assert.equal(next.dog, checkpoint.dog);
  assert.equal(next.gameTime, player.gameTime);
  assert.equal(next.recoveryDestination, undefined);
  assert.deepEqual(next.fieldRecovery.abandonedLoadout, checkpoint.recoveryDestination);
  assert.deepEqual(next.fieldRecovery.lastSight, checkpoint.fieldRecovery.lastSight);
  assert.equal(next.fieldRecovery.attempts, 2);
  assert.equal(retoolOverworldCheckpoint(blocked, { ...checkpoint, recoveryDestination: undefined }, player), null);
  assert.equal(retoolOverworldCheckpoint(blocked, checkpoint, { ...player, dead: true }), null);
});

test('an adaptive side trip keeps its earned camp and dog when the first iron area is exhausted', async () => {
  const { retoolOverworldCheckpoint } = await import('./expedition-checkpoint.mjs');
  const checkpoint = { owner: 'Survival', bridgeFingerprint: 'bridge', stage: 'iron', phase: 'iron',
    camp: { bed: [253, 93, 275], table: [255, 93, 275] }, dog: 'original', fedDog: true,
    quarry: [[243, 90, 290]], quarryLanding: [242, 89, 290], reenterQuarry: true,
    exhaustedQuarries: [{ entrance: [243, 90, 290] }] };
  const player = { inWorld: true, dimension: 'minecraft:overworld', gameTime: 24_500,
    position: { x: 240.5, y: 90, z: 291.5 } };
  const failure = new Error('Could not earn enough reachable iron ore for the expedition kit');
  const next = retoolOverworldCheckpoint(failure, checkpoint, player);
  assert.equal(next.phase, 'iron');
  assert.deepEqual(next.camp, checkpoint.camp);
  assert.equal(next.dog, checkpoint.dog);
  assert.equal(next.fedDog, true);
  assert.equal(next.quarry, undefined);
  assert.equal(next.reenterQuarry, undefined);
  assert.deepEqual(next.exhaustedQuarries, checkpoint.exhaustedQuarries);
  assert.deepEqual(next.fieldRecovery.failedZones, [[240, 90, 291]]);
  assert.equal(retoolOverworldCheckpoint(failure, { ...checkpoint, stage: 'expedition' }, player).phase, 'starter');
});

test('an adaptive side trip brings its ore and original dog home when the quarry has no furnace footing', async () => {
  const { ExpeditionStall, retoolOverworldCheckpoint } = await import('./expedition-checkpoint.mjs');
  const productiveQuarry = { stairs: [[-210, 77, 86], [-218, 69, 86]], landing: [-228, 48, 87] };
  const checkpoint = { owner: 'Survival', bridgeFingerprint: 'bridge', stage: 'nether', phase: 'iron',
    camp: { bed: [-185, 72, 80], table: [-183, 72, 80] }, dog: 'original', fedDog: true, firstIronHome: true,
    productiveQuarry };
  const player = { inWorld: true, dimension: 'minecraft:overworld', gameTime: 36_200,
    position: { x: -232.5, y: 43, z: 86.5 } };
  const error = new ExpeditionStall('Could not reach dry footing with room for the iron furnace');
  const next = retoolOverworldCheckpoint(error, checkpoint, player);
  assert.equal(next.phase, 'iron');
  assert.equal(next.fieldRecovery.smeltAtCamp, true);
  assert.deepEqual(next.camp, checkpoint.camp);
  assert.deepEqual(next.productiveQuarry, productiveQuarry);
  assert.equal(next.dog, checkpoint.dog);
});

test('a new search keeps the last observed position of the original dog only', async () => {
  const { lastCompanionSighting } = await import('./expedition-eye-route.mjs');
  const observation = (uuid, pos, health = 10) => JSON.stringify({
    action: 'get_entities', observation: { entities: [{ uuid, pos, health }] },
  });
  const trace = [observation('original', [1, 62, 5]), observation('original', [2, 62, 6]),
    observation('other', [7, 62, 8]), observation('original', [3, 62, 7], 0)].join('\n')+'\n';
  assert.deepEqual(lastCompanionSighting(trace, 'original'), [2, 62, 6]);
});

test('a ledge reached while fleeing a quarry threat can reconnect to a different dry surface', async () => {
  const { leaveQuarry } = await import('./expedition-home.mjs');
  const route = Array.from({ length: 7 }, (_, i) => ({ x: 7 + i, y: 61 + Math.min(i, 4), z: 0, b: 'minecraft:stone' }));
  let feet = [7, 62, 0];
  const walked = [];
  let released = 0;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, inWater: false, dead: false, health: 19,
      threats: [], position: { x: feet[0] + 0.5, y: feet[1], z: 0.5 } };
    if (name === 'get_blocks') return { cells: args.size[0] >= 35 ? route : [route[0]], stats: { unloadedChunks: 0 } };
    if (name === 'go_to') {
      if (args.pos[0] < 7) return { arrived: false, reason: 'interrupted: fleeing a creeper' };
      walked.push(args.pos);
      feet = args.pos;
      return { arrived: true, position: [feet[0] + 0.5, feet[1], 0.5] };
    }
    return {};
  };
  await leaveQuarry(action, [[0, 66, 0], [0, 65, 1]], { releaseQuarryCompanion: async () => { released++; } });
  assert.equal(feet[1], 66);
  assert.ok(walked[0][0] > 7);
  assert.equal(released, 1);
});

// i95i1h: with Mushroom's three bread packed at 08:20, the S0 player waited ten game hours behind a village door.
test('i95i1h: the adoption player heads out to work before waiting indoors for bedtime', { timeout: 25_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'expedition-adoption-daylight-'));
  const source = join(root, 'tools/playtest-harness/src');
  const config = join(root, 'mods/mushroom-the-yorkie/build/run/clientGameTest/config');
  const status = join(root, 'status');
  const camp = { bed: [34, 64, 24], door: [38, 64, 24], entrance: [40, 63, 24], table: [41, 63, 26] };
  const player = { name: 'Player0', dimension: 'minecraft:overworld', inWorld: true, onGround: true,
    health: 20, food: 20, gameTime: 1577, timeOfDay: 2333, threats: [],
    position: { x: 36.33, y: 64, z: 24.5 } };
  const slots = [['bread', 3], ['wooden_sword', 1], ['wooden_pickaxe', 1], ['stick', 1], ['oak_planks', 5]]
    .map(([item, count], slot) => ({ id: `minecraft:${item}`, count, slot }));
  let wentOutside = false;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const { name, arguments: args } = params;
    const reply = { jsonrpc: '2.0', id };
    let result = {};
    switch (name) {
      case 'observe': result = player; break;
      case 'get_inventory': result = { slots }; break;
      case 'get_entities': result = { entities: [] }; break;
      case 'scan_blocks': result = { matches: [] }; break;
      case 'get_blocks': result = { cells: [] }; break;
      case 'interact_block': result = { success: true }; break;
      case 'go_to': {
        const [x, y, z] = args.pos;
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        wentOutside ||= String(args.pos) === String(camp.entrance);
        result = { arrived: true };
        break;
      }
    }
    if (name === 'get_entities' && /yorkie/.test(args.type ?? '') || wentOutside && name === 'get_inventory') {
      reply.error = { code: -32603, message: 'End of daylight replay' };
    } else reply.result = method === 'initialize' ? {} : { structuredContent: result };
    res.end(JSON.stringify(reply));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dirname(source), { recursive: true });
  await cp(__dirname, source, { recursive: true, filter: path => !path.endsWith('.test.js') });
  await mkdir(config, { recursive: true });
  await writeFile(status, 'held');
  await writeFile(join(root, 'controller-checkpoint.json'), JSON.stringify({
    owner: player.name, gameTime: player.gameTime, stage: 'adoption', phase: 'camp', camp,
    bridgeFingerprint: createHash('sha256').update('loopback-test').digest('hex'),
  }));
  await writeFile(join(config, 'mcagent.json'), JSON.stringify({
    bindAddress: '127.0.0.1', allowCommands: false, authToken: 'loopback-test', port: server.address().port,
  }));
  await assert.rejects(run(process.execPath, [join(source, 'expedition-supplies.mjs')], {
    cwd: root, timeout: 15_000, env: { ...process.env, MUSHROOM_EXPEDITION_STATUS: status,
      MUSHROOM_EXPEDITION_STAGE: 'adoption', MUSHROOM_EXPEDITION_POLICY: 'rules', MUSHROOM_EXPEDITION_RESUME: '1',
      MUSHROOM_EXPEDITION_WATCHER: '0', MUSHROOM_EXPEDITION_LIVE: '0', MUSHROOM_EXPEDITION_CHECKPOINTS: '0' },
  }), error => {
    assert.ok(wentOutside, error.stderr || error.message);
    return true;
  });
});
