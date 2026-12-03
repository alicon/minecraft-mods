import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { askCampaignAdviser } from '../playtest-harness/src/expedition-coach.mjs';
import { replyName, requestName } from '../playtest-harness/src/expedition-adviser-mailbox.mjs';

const idFormat = /^[a-f0-9]{8}$/;
const safeTasks = new Set(['gather-food', 'prepare-fallback', 'regroup-camp', 'reunite-mushroom', 'continue']);
const campaignTasks = new Map([
  ['portal-scout', new Set(['gather-food', 'prepare-bed', 'search-lava', 'search-ruins', 'continue'])],
  ['sealed-shelter', new Set(['light-shelter', 'continue'])],
]);

export function pendingWindowsAdvice(mail, now = Date.now()) {
  const request = mail?.request;
  const allowedTasks = campaignTasks.get(request?.observation?.scope) ?? safeTasks;
  if (mail?.status !== 'ready' || request?.version !== 1 || typeof request.id !== 'string' || !idFormat.test(request.id)
      || !Number.isFinite(request.expiresAt) || request.expiresAt < now + 1500 || request.expiresAt > now + 60_000
      || request.id === mail.replyId || !Number.isFinite(request.observation?.tick) || !request.goals
      || Object.keys(request.goals).length === 0
      || Object.entries(request.goals).some(([task, details]) => !allowedTasks.has(task) || typeof details !== 'string')) return null;
  return request;
}

function windowsCheckoutLocation(checkout) {
  if (!/^expedition-[a-f0-9]{7,40}-client-[0-9]{4,5}$/.test(checkout ?? '')) {
    throw new Error('Expected the exact checkout and report IDs of a Windows Java QA campaign');
  }
  return `
$ErrorActionPreference = 'Stop'
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$reports = Join-Path $qa '${checkout}/build/playtest-reports'
`;
}

export function windowsCampaignLocation(checkout, run) {
  windowsCheckoutLocation(checkout);
  if (!/^expedition-survival\.win-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}$/.test(run ?? '')) {
    throw new Error('Expected the exact checkout and report IDs of a Windows Java QA campaign');
  }
  return windowsCheckoutLocation(checkout) + `
$report = Join-Path $reports '${run}'
if (!(Test-Path -LiteralPath (Join-Path $report 'status'))) { Write-Output '{"status":"missing"}'; exit 0 }
$status = (Get-Content -LiteralPath (Join-Path $report 'status') -Raw).Trim()
if ($status -ne 'ready') { @{status=$status} | ConvertTo-Json -Compress; exit 0 }
$launch = Get-Content -LiteralPath (Join-Path $report 'campaign-launch') -Raw
if ($launch -notmatch '(?m)^mode=(fresh|restore)\\r?$') { Write-Output '{"status":"ineligible"}'; exit 0 }
$owner = (Get-Content -LiteralPath (Join-Path $report 'controller-owner') -Raw).Trim()
`;
}

async function powershell(ssh, script) {
  // The pinned QA SSH helper reads the PowerShell body on stdin and keeps host
  // identity and authentication local. The broker never copies provider credentials.
  const child = spawn(ssh, { stdio: ['pipe', 'pipe', 'pipe'], timeout: 18_000 });
  let stdout = '';
  let tooLarge = false;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    stdout += chunk;
    if (stdout.length > 100_000) {
      tooLarge = true;
      child.kill();
    }
  });
  child.stderr.resume();
  child.stdin.on('error', () => {});
  child.stdin.end(script);
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 && !tooLarge ? resolve() : reject(new Error('Windows QA mailbox read failed')));
  });
  return JSON.parse(stdout.trim());
}

export async function serveWindowsCampaign(checkout, run, home, once = false) {
  const guard = windowsCampaignLocation(checkout, run);
  const ssh = join(home, 'dads-beast/windows-qa-ssh.py');
  const report = join(home, 'fleet-adviser', run);
  await mkdir(report, { recursive: true, mode: 0o700 });
  let lastAttempt;
  do {
    const file = await powershell(ssh, guard + `
$requestFile = Join-Path $report '${requestName}'
$replyFile = Join-Path $report '${replyName}'
$request = if (Test-Path -LiteralPath $requestFile) { Get-Content -LiteralPath $requestFile -Raw | ConvertFrom-Json }
$reply = if (Test-Path -LiteralPath $replyFile) { Get-Content -LiteralPath $replyFile -Raw | ConvertFrom-Json }
@{status=$status; owner=$owner; request=$request; replyId=$reply.id} | ConvertTo-Json -Depth 20 -Compress
`);
    if (['held', 'resuming'].includes(file.status) && !once) {
      await setTimeout(3500);
      continue;
    }
    if (file.status !== 'ready') return file.status;
    const request = pendingWindowsAdvice(file);
    if (request && request.id !== lastAttempt) {
      lastAttempt = request.id;
      let advice;
      try {
        advice = await askCampaignAdviser(report, request.id, request.observation, request.goals, { captureView: false });
      } catch {
        console.log(JSON.stringify({ run, id: request.id, result: 'adviser-unavailable' }));
      }
      if (advice && Date.now() < request.expiresAt) {
        const packet = Buffer.from(JSON.stringify({
          id: request.id, provider: advice.provider, choice: { goal: advice.goal, reason: advice.reason, ...(advice.say && { say: advice.say }) },
        })).toString('base64');
        const owner = Buffer.from(file.owner).toString('base64');
        const receipt = await powershell(ssh, guard + `
$current = Get-Content -LiteralPath (Join-Path $report '${requestName}') -Raw | ConvertFrom-Json
if ($current.id -ne '${request.id}' -or $owner -ne [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${owner}'))) {
    Write-Output '{"status":"superseded"}'; exit 0
}
$reply = Join-Path $report '${replyName}'
$pending = $reply + '.' + [Guid]::NewGuid().ToString('N') + '.pending'
[IO.File]::WriteAllBytes($pending, [Convert]::FromBase64String('${packet}'))
if (Test-Path -LiteralPath $reply) {
    $backup = $reply + '.' + [Guid]::NewGuid().ToString('N') + '.backup'
    [IO.File]::Replace($pending, $reply, $backup)
    Remove-Item -LiteralPath $backup -ErrorAction SilentlyContinue
} else { [IO.File]::Move($pending, $reply) }
Write-Output '{"status":"delivered"}'
`);
        console.log(JSON.stringify({ run, id: request.id, provider: advice.provider, result: receipt.status }));
      }
    }
    if (!once) await setTimeout(3500);
  } while (!once);
  return 'polled';
}

export async function serveWindowsWorker(checkout, home) {
  const guard = windowsCheckoutLocation(checkout);
  const ssh = join(home, 'dads-beast/windows-qa-ssh.py');
  const deadline = Date.now() + 12 * 60_000;
  while (Date.now() < deadline) {
    const discovered = await powershell(ssh, guard + `
$run = if (Test-Path -LiteralPath $reports) {
    Get-ChildItem -LiteralPath $reports -Directory -Filter 'expedition-survival.win-*' |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
}
$status = if ($run -and (Test-Path -LiteralPath (Join-Path $run.FullName 'status'))) {
    (Get-Content -LiteralPath (Join-Path $run.FullName 'status') -Raw).Trim()
}
@{run=$run.Name;status=$status} | ConvertTo-Json -Compress
`);
    if (discovered.status === 'ready') return serveWindowsCampaign(checkout, discovered.run, home);
    if (['failed', 'finished'].includes(discovered.status)) return discovered.status;
    await setTimeout(5000);
  }
  return 'native-client-never-ready';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , checkout, run, flag] = process.argv;
  const home = join(homedir(), 'Library/Application Support/MushroomQA');
  console.log(run === '--wait-for-run' ? await serveWindowsWorker(checkout, home)
    : await serveWindowsCampaign(checkout, run, home, flag === '--once'));
}
