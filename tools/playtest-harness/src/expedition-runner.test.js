const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { cp, mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');

const run = promisify(execFile);

test('the first iron return and Overworld Nether departure each receive a checkpoint', async () => {
  const { campaignMilestone, campaignSaveDue } = await import('./expedition-checkpoint.mjs');
  const interval = 15 * 60_000;
  const iron = campaignMilestone({ phase: 'iron' });
  const ironHome = campaignMilestone({ phase: 'iron', firstIronHome: true });
  const nether = campaignMilestone({ phase: 'nether', firstIronHome: true });
  assert.equal(iron, 'iron');
  assert.equal(ironHome, 'iron-home');
  assert.equal(nether, 'nether');
  assert.equal(campaignSaveDue(ironHome, iron, 1, interval, 'ready'), true);
  assert.equal(campaignSaveDue(ironHome, ironHome, interval, interval, 'ready'), true);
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
  timeout: 15_000,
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
      'while [ "$attempt" -lt 100 ]; do',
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
      'printf "{}" > "$(dirname "$MUSHROOM_EXPEDITION_STATUS")/controller-checkpoint.json"',
      'printf held > "$MUSHROOM_EXPEDITION_STATUS"',
      '(',
      '  sleep 0.2',
      '  printf replacement > "$(dirname "$MUSHROOM_EXPEDITION_STATUS")/controller-owner"',
      '  printf ready > "$MUSHROOM_EXPEDITION_STATUS"',
      '  sleep 6',
      '  if [ "$(cat "$MUSHROOM_EXPEDITION_STATUS")" = ready ]; then',
      '    printf finished > "$MUSHROOM_EXPEDITION_STATUS"',
      '  fi',
      ') </dev/null >/dev/null 2>&1 &',
      'exit 1',
    ].join('\n'), { mode: 0o755 });
    const { stdout } = await run('sh', [launcher, bridge], {
      cwd: root,
      timeout: 12_000,
      env: {
        ...process.env,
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
  timeout: 10_000,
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
