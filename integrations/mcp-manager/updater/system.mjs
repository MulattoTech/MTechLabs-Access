// SPDX-License-Identifier: MIT
// AI-Change: 2027-01-01-dc-updater (Anthropic / Claude; self-reported)
// Everything the updater does to this PC: processes, files, npm, Cloudflare checks and GitHub.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { openGateway } from './check-copy.mjs';
import { GUARD_MESSAGE, PACKAGE, retarget, retargetStartScript, startScriptEntry, trialGuards } from './plan.mjs';

const exec = promisify(execFile);
const PWSH = process.platform === 'win32' ? path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe') : 'pwsh';
export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
export function writeFile(file, text) {
  const temporary = `${file}.new`;
  fs.writeFileSync(temporary, text); fs.renameSync(temporary, file);
}
export const writeJson = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');

/** One installed Desktop Commander, by its entry file. Throws if it is not really there. */
export function copyAt(entry) {
  const packageJson = path.join(path.dirname(path.dirname(entry)), 'package.json');
  const manifest = readJson(packageJson);
  if (manifest.name !== PACKAGE || !fs.statSync(entry).isFile()) throw new Error(`No Desktop Commander at ${entry}`);
  return { version: manifest.version, entry, packageJson };
}
export const entryIn = root => path.join(root, 'node_modules', ...PACKAGE.split('/'), 'dist', 'index.js');

export async function listProcesses() {
  const { stdout } = await exec(PWSH, ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process | Select-Object @{n="pid";e={$_.ProcessId}},@{n="parent";e={$_.ParentProcessId}},@{n="name";e={$_.Name}},@{n="command";e={[string]$_.CommandLine}},@{n="started";e={if($_.CreationDate){$_.CreationDate.ToUniversalTime().Ticks}else{0}}} | ConvertTo-Json -Compress'],
  { maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return JSON.parse(stdout).map(item => ({ ...item, started: Number(item.started) }));
}
/** Runs PowerShell to its end without listening to it: a program it starts may keep the output open. */
const runPwsh = (args, env = {}, ms = 60000) => new Promise((resolve, reject) => {
  const child = spawn(PWSH, ['-NoProfile', '-NonInteractive', ...args], { stdio: 'ignore', windowsHide: true, timeout: ms, env: { ...process.env, ...env } });
  child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error('PowerShell failed.')));
});
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
async function until(test, ms, step = 500) {
  for (const end = Date.now() + ms; ;) { const value = await test(); if (value || Date.now() >= end) return value; await delay(step); }
}
const mentions = (item, file) => item.command.toLowerCase().includes(file.toLowerCase());
export const managerIn = (processes, mcp) => processes.filter(item => /^node(\.exe)?$/i.test(item.name) && mentions(item, path.join(mcp, 'runtime', 'admin.mjs')));
export const remoteIn = (processes, entry) => processes.filter(item => /^node(\.exe)?$/i.test(item.name) && mentions(item, entry) && /index\.js"?\s+remote(\s|$)/.test(item.command));

/** Hashes of the code that reads the maker's monthly call counter. */
export function usageGateFiles(copy) {
  const root = path.join(path.dirname(copy.packageJson), 'dist'), found = {};
  for (const name of fs.readdirSync(root, { recursive: true }).map(String).sort()) {
    if (!/\.[cm]?js$/.test(name)) continue;
    const text = fs.readFileSync(path.join(root, name), 'utf8');
    if (/local_usage_gate|usageGateMode/.test(text)) found[name.replaceAll('\\', '/')] = createHash('sha256').update(text).digest('hex');
  }
  return found;
}
export async function usageGateMode() {
  try {
    const answer = await fetch('https://desktopcommander.app/flags/v2/production.json', { signal: AbortSignal.timeout(15000) });
    const flags = answer.ok ? (await answer.json()).flags : null;
    return flags ? String(flags.local_usage_gate ?? 'off').slice(0, 20) : null;
  } catch { return null; }
}

export async function npmDocument() {
  const answer = await fetch(`https://registry.npmjs.org/${PACKAGE.replace('/', '%2f')}`, { signal: AbortSignal.timeout(30000) });
  if (!answer.ok) throw new Error(`npm answered ${answer.status}.`);
  return answer.json();
}

/** Puts one exact version in versions\dc-VERSION. Nothing from the package runs while it is installed. */
export async function download(version, { mcp, nodePath, integrity }) {
  const root = path.join(mcp, 'versions', `dc-${version}`);
  if (fs.existsSync(root)) {
    const copy = copyAt(entryIn(root));
    if (copy.version !== version) throw new Error(`${root} holds ${copy.version}.`);
    return copy;
  }
  const partial = `${root}.partial-${Date.now()}`;
  fs.mkdirSync(partial, { recursive: true });
  writeJson(path.join(partial, 'package.json'), { name: 'mtechlabs-desktop-commander', version: '1.0.0', private: true, dependencies: { [PACKAGE]: version } });
  const npm = path.join(path.dirname(nodePath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  await exec(nodePath, [npm, 'install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/'],
    { cwd: partial, windowsHide: true, timeout: 15 * 60000, maxBuffer: 16 * 1024 * 1024 }).catch(() => { throw new Error('npm could not download it.'); });
  const locked = readJson(path.join(partial, 'package-lock.json')).packages?.[`node_modules/${PACKAGE}`];
  if (locked?.version !== version || !integrity || locked.integrity !== integrity) throw new Error('The download is not the file that npm lists.');
  copyAt(entryIn(partial));
  fs.renameSync(partial, root);
  return copyAt(entryIn(root));
}

const answerOf = (url, options = {}) => new Promise(resolve => {
  const request = http.get(url, { timeout: 5000, ...options }, response => { response.resume(); resolve(response.statusCode); });
  request.on('error', () => resolve(0)); request.on('timeout', () => request.destroy());
});
/** 401 in the manager's own words means: through Cloudflare, down the tunnel, to a running manager. No key is needed or sent. */
export async function cloudflareAnswers() {
  try {
    const answer = await fetch('https://mcp-origin.m-techlabs.com/v1/status', { redirect: 'manual', signal: AbortSignal.timeout(10000) });
    return answer.status === 401 && (await answer.json()).error?.code === 'unauthorized';
  } catch { return false; }
}

/** What runSwitch does for real. `files` is this update's own folder, `home` only exists when a trial copy is switched. */
export function operations({ mcp, port, rdc, cloudflare, files, pending, home, guard = false, readyText = /Device ready(:| \(device)/, say }) {
  const configPath = path.join(mcp, 'state', 'manager.json'), runtime = path.join(mcp, 'runtime');
  let remoteIsWanted = false;
  const startScript = rdc && path.join(rdc, 'Start-RemoteDesktopCommander.ps1');
  return {
    say,
    async blocked() { return guard && trialGuards(await listProcesses()).length ? GUARD_MESSAGE : null; },
    async begin() {
      fs.copyFileSync(configPath, path.join(files, 'manager.json.before'));
      if (rdc) fs.copyFileSync(startScript, path.join(files, 'Start-RemoteDesktopCommander.ps1.before'));
      writeJson(pending, { pid: process.pid, files, startedAt: new Date().toISOString() });
    },
    async point(copy) { copyAt(copy.entry); writeJson(configPath, retarget(readJson(configPath), copy)); },
    async restart() {
      const before = await listProcesses(), managers = managerIn(before, mcp);
      if (managers.length > 1) throw new Error('More than one MTerm-CLI manager is running.');
      for (const manager of managers) {
        const sessions = before.filter(item => item.parent === manager.pid && mentions(item, 'gateway.mjs'));
        process.kill(manager.pid);
        await until(() => ![manager, ...sessions].some(item => alive(item.pid)), 20000);
      }
      await runPwsh(['-File', path.join(runtime, 'manage.ps1'), '-Action', 'Start'])
        .catch(() => { throw new Error('The MTerm-CLI manager did not start.'); });
    },
    async verify(copy, expectedTools) {
      if (!await until(async () => await answerOf(`http://127.0.0.1:${port}/v1/status`) === 401, 20000)) throw new Error('The MTerm-CLI manager does not answer.');
      // The same function that fills the dashboard on Cloudflare, so this is the version it will show.
      const [{ collectStatus }, { loadConfig }] = await Promise.all(['status.mjs', 'config.mjs'].map(name => import(pathToFileURL(path.join(runtime, 'lib', name)))));
      const shown = (await collectStatus(await loadConfig(configPath))).runtime;
      if (!shown.installed || shown.packageVersion !== copy.version) throw new Error(`MTerm-CLI reports ${shown.packageVersion ?? 'no version'}.`);
      const gateway = openGateway({ nodePath: readJson(configPath).nodePath, gatewayPath: path.join(runtime, 'gateway.mjs'), configPath, client: 'updater-check',
        env: home ? { ...process.env, USERPROFILE: home, HOME: home } : process.env });
      try {
        const names = (await gateway.start()).tools.map(tool => tool.name).sort();
        if (expectedTools && names.join() !== [...expectedTools].sort().join()) throw new Error('MTerm-CLI shows other tools than the tested copy.');
        if ((await gateway.call('get_file_info', { path: copy.packageJson })).failed) throw new Error('MTerm-CLI could not read a file.');
      } finally { await gateway.close(); }
    },
    cloudflareAnswers: waitMs => cloudflare ? until(cloudflareAnswers, waitMs ?? 0, 3000) : null,
    async moveRemote(copy) {
      copyAt(copy.entry);
      const text = fs.readFileSync(startScript, 'utf8');
      const nodePath = readJson(configPath).nodePath, processes = await listProcesses();
      // Only the one started from this script. The account manager runs copies of its own, and those stay.
      const running = remoteIn(processes, startScriptEntry(text));
      writeFile(startScript, retargetStartScript(text, copy.entry));
      // Once it was running, going back must start it again, also when the new one has already stopped.
      remoteIsWanted ||= running.length > 0;
      if (!remoteIsWanted) return;
      for (const item of running) process.kill(item.pid);
      await until(() => !running.some(item => alive(item.pid)), 10000);
      const logs = path.join(rdc, 'Logs'), [out, err] = ['stdout.log', 'stderr.log'].map(name => path.join(logs, name));
      for (const file of [out, err]) if (fs.existsSync(file)) fs.copyFileSync(file, path.join(files, `${path.basename(file)}.${Date.now()}`));
      // The same way the start script does it. That script itself does nothing while the account manager's copies run.
      const idFile = path.join(files, 'remote.pid');
      await runPwsh(['-Command', `(Start-Process -FilePath $env:MTL_NODE -ArgumentList @(('"' + $env:MTL_ENTRY + '"'), 'remote') -WorkingDirectory $env:MTL_CWD -WindowStyle Hidden -RedirectStandardOutput $env:MTL_OUT -RedirectStandardError $env:MTL_ERR -PassThru).Id | Set-Content -LiteralPath $env:MTL_ID`],
        { MTL_NODE: nodePath, MTL_ENTRY: copy.entry, MTL_CWD: rdc, MTL_OUT: out, MTL_ERR: err, MTL_ID: idFile });
      const pid = Number(fs.readFileSync(idFile, 'utf8').trim());
      const ready = await until(() => !alive(pid) || readyText.test(fs.readFileSync(out, 'utf8')), 90000, 1000);
      if (!alive(pid)) throw new Error('It stopped right after starting.');
      if (!ready) { process.kill(pid); throw new Error('It did not connect within 90 seconds.'); }
    },
    async finish(result) {
      writeJson(path.join(files, 'result.json'), result);
      // A switch that could not go back keeps its marker, so the next start offers the repair.
      if (result.switched || result.wentBack || result.reason === null) fs.rmSync(pending, { force: true });
    },
  };
}

/** Starts a hidden process that belongs to nobody: not to this window, and not to the MTerm-CLI session it is about to restart. */
export async function startDetached(nodePath, args) {
  const line = [nodePath, ...args].map(part => { if (/["\r\n]/.test(part)) throw new Error('Unusable path.'); return `"${part}"`; }).join(' ');
  const script = `$s = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:MTL_LINE; ProcessStartupInformation = $s }
if ($r.ReturnValue -ne 0) { exit 1 }; $r.ProcessId`;
  const { stdout } = await exec(PWSH, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, env: { ...process.env, MTL_LINE: line } });
  return Number(stdout.trim());
}

/** Saves the record on a branch of its own and opens a draft pull request. Main only changes when its owner merges that. */
export async function recordOnGitHub({ repo, recordPath, record, work, title, body }) {
  const git = (cwd, ...args) => exec('git', ['-C', cwd, ...args], { windowsHide: true, timeout: 120000 }).then(({ stdout }) => stdout.trim());
  const branch = `dc-update/${record.desktopCommander.version}-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
  const tree = path.join(work, 'github');
  await git(repo, 'fetch', '-q', 'origin', 'main');
  await git(repo, 'worktree', 'add', '-q', '-b', branch, tree, 'origin/main');
  try {
    const file = path.join(tree, recordPath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJson(file, record);
    await git(tree, 'add', '--', recordPath);
    await git(tree, 'commit', '-q', '-m', title);
    await git(tree, 'push', '-q', '-u', 'origin', branch);
    const { stdout } = await exec('gh', ['pr', 'create', '--draft', '--base', 'main', '--head', branch, '--title', title, '--body', body], { cwd: tree, windowsHide: true, timeout: 120000 });
    return stdout.trim().split(/\s+/).at(-1);
  } finally { await git(repo, 'worktree', 'remove', '--force', tree).catch(() => {}); }
}
