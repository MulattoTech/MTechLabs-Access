// SPDX-License-Identifier: MIT
// AI-Change: 2027-01-01-dc-updater (Anthropic / Claude; self-reported)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseVersions, compareTools, compareVersions, judgeUsageGate, outdatedShortTexts, PACKAGE, retarget, retargetStartScript, startScriptEntry, trialGuards, workUnder } from '../updater/plan.mjs';
import { runSwitch } from '../updater/switch.mjs';
import { copyAt, entryIn, operations } from '../updater/system.mjs';
import { validateConfig } from '../lib/config.mjs';

test('versions sort with test builds before their release', () => {
  const sorted = ['0.3.9-alpha.0', '0.3.9-alpha.2', '0.3.9-alpha.10', '0.3.9-beta.1', '0.3.9', '0.3.10-alpha.0', '0.3.10', '1.0.0'];
  assert.deepEqual([...sorted].reverse().sort(compareVersions), sorted);
  assert.throws(() => compareVersions('0.3', '0.3.1'));
});

test('offers the newest release, and a test build only when it is ahead of it', () => {
  const npm = (latest, ...versions) => ({ 'dist-tags': { latest }, versions: Object.fromEntries(versions.map(v => [v, {}])) });
  assert.deepEqual(chooseVersions(npm('0.3.9', '0.3.1', '0.3.9-alpha.0', '0.3.9')), { release: '0.3.9', test: null });
  const ahead = npm('0.3.9', '0.3.9', '0.3.10-alpha.9', '0.3.10-alpha.10', '0.4.0-beta.1');
  ahead.versions['0.4.0-beta.1'].deprecated = 'broken';
  assert.deepEqual(chooseVersions(ahead), { release: '0.3.9', test: '0.3.10-alpha.10' });
  assert.throws(() => chooseVersions(npm('0.3.10-alpha.1', '0.3.10-alpha.1')));
  assert.throws(() => chooseVersions({}));
});

test('tool changes and short texts that no longer fit are named', () => {
  const tool = (name, description, inputSchema = { type: 'object' }) => ({ name, description, inputSchema });
  const before = [tool('a', 'one'), tool('b', 'two'), tool('c', 'three')];
  const after = [tool('a', 'one'), tool('b', 'new words', { type: 'object', required: ['x'] }), tool('d', 'four')];
  assert.deepEqual(compareTools(before, after), { added: ['d'], removed: ['c'], options: ['b'], texts: ['b'] });
  const sha = '7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed'; // of "one"
  assert.deepEqual(outdatedShortTexts(after, { a: [sha, 's'], b: [sha, 's'], c: [sha, 's'] }), ['b']);
});

test('changed call-counter code stops the update unless the maker only counts', () => {
  const before = { 'monthly-usage.js': '1' }, after = { 'monthly-usage.js': '2' };
  for (const mode of ['warn', 'enforce', null]) assert.ok(judgeUsageGate({ mode, before, after }).stop, String(mode));
  assert.equal(judgeUsageGate({ mode: 'shadow', before, after }).stop, null);
  assert.ok(judgeUsageGate({ mode: 'shadow', before, after }).note);
  assert.deepEqual(judgeUsageGate({ mode: 'shadow', before, after: before }), { stop: null, note: null });
  assert.ok(judgeUsageGate({ mode: 'enforce', before, after: before }).note);
  assert.deepEqual(judgeUsageGate({ mode: 'enforce', before, after: {} }), { stop: null, note: null });
});

test('finds running work, but not the updater, its parents or reused process numbers', () => {
  const p = (pid, parent, name, started = pid) => ({ pid, parent, name, started, command: name });
  const all = [p(1, 0, 'node.exe'), p(2, 1, 'gateway'), p(3, 2, 'pwsh.exe'), p(4, 3, 'python.exe'), p(5, 2, 'conhost.exe'),
    p(6, 2, 'pwsh.exe'), p(7, 6, 'node.exe'), p(8, 2, 'older.exe', 0), p(9, 50, 'other.exe')];
  assert.deepEqual(workUnder(all, [1], { own: 7, ignore: item => item.name === 'gateway' }).map(item => item.pid), [3, 4]);
});

test('only the paths change in manager.json and in the start script', () => {
  const root = process.platform === 'win32' ? 'C:\\x\\' : '/x/';
  const config = { schemaVersion: 1, ...Object.fromEntries(['nodePath', 'serverPath', 'serverPackageJsonPath', 'stateDirectory', 'policyPath', 'tokenPath', 'inventoryPath'].map(k => [k, root + k])), shortToolTexts: true };
  const next = retarget(config, { entry: root + 'new.js', packageJson: root + 'new.json' });
  assert.deepEqual(next, { ...config, serverPath: root + 'new.js', serverPackageJsonPath: root + 'new.json' });
  assert.equal(validateConfig(next).shortToolTexts, true);
  const script = "$Node = 'C:\\node.exe'\r\n$Entry = 'H:\\old\\index.js'\r\n$LogDir = 'x'\r\n";
  const changed = retargetStartScript(script, 'H:\\$& new\\index.js');
  assert.equal(changed, script.replace('H:\\old\\index.js', () => 'H:\\$& new\\index.js'));
  assert.equal(startScriptEntry(changed), 'H:\\$& new\\index.js');
  assert.throws(() => retargetStartScript(script + script, 'x'));
  assert.throws(() => retargetStartScript(script, "x'; bad"));
});

const copy = version => ({ version, entry: version, packageJson: version });
function recorder({ fail = () => false, cloudflare = () => true, blocked = null } = {}) {
  const calls = []; let at = null;
  return { calls, ops: {
    say() {}, async blocked() { return blocked; }, async begin() { calls.push('begin'); }, async finish() { calls.push('finish'); },
    async point(target) { at = target.version; calls.push(`point ${at}`); }, async restart() { calls.push('restart'); if (fail('restart', at)) throw new Error('no start'); },
    async verify(target) { calls.push(`verify ${target.version}`); if (fail('verify', target.version)) throw new Error('bad'); },
    async cloudflareAnswers() { return cloudflare(at); },
    async moveRemote(target) { calls.push(`remote ${target.version}`); if (fail('remote', target.version)) throw new Error('offline'); },
  } };
}
const job = { target: copy('2'), previous: copy('1'), tools: [], previousTools: [], remote: { target: copy('2'), previous: copy('0') } };

test('a good switch moves MTerm-CLI first and the backup after it', async () => {
  const { calls, ops } = recorder();
  const result = await runSwitch(job, ops);
  assert.deepEqual(calls, ['begin', 'point 2', 'restart', 'verify 2', 'remote 2', 'finish']);
  assert.ok(result.switched && result.remote.switched && result.cloudflare);
});

for (const [name, options] of Object.entries({
  'does not start': { fail: (what, version) => what === 'restart' && version === '2' },
  'fails its check': { fail: (what, version) => what === 'verify' && version === '2' },
  'cannot be reached through Cloudflare any more': { cloudflare: version => version !== '2' },
})) test(`goes back and leaves the backup alone when the new version ${name}`, async () => {
  const { calls, ops } = recorder(options);
  const result = await runSwitch(job, ops);
  assert.deepEqual([result.switched, result.wentBack, result.remote], [false, true, null]);
  assert.ok(result.reason);
  assert.deepEqual(calls.slice(-4), ['point 1', 'restart', 'verify 1', 'finish']);
});

test('a backup that does not connect goes back by itself, and MTerm-CLI stays', async () => {
  const { calls, ops } = recorder({ fail: (what, version) => what === 'remote' && version === '2' });
  const result = await runSwitch(job, ops);
  assert.ok(result.switched && !result.remote.switched && result.remote.wentBack);
  assert.deepEqual(calls.slice(-3), ['remote 2', 'remote 0', 'finish']);
});

test('says so when going back fails too', async () => {
  const { ops } = recorder({ fail: what => what === 'restart' });
  const result = await runSwitch(job, ops);
  assert.ok(!result.switched && !result.wentBack && /Going back failed too/.test(result.reason));
});

test('a running MJobs trial is recognised, and stops the switch before anything changes', async () => {
  const guards = [
    '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -File H:\\DEV\\Orca-Ops\\mjobs-trial\\guard.ps1',
    '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Login -Command "pwsh -NoProfile -File H:\\DEV\\Orca-Ops\\mjobs-trial\\guard.ps1"',
    'pwsh -File guard.ps1', 'pwsh.exe -File "D:/else where/Guard.PS1"', '"C:\\Python312\\python.exe" -I -B -X utf8 watch.py --guard',
    'python.exe -I H:\\DEV\\Orca-Ops\\mjobs-trial\\watch.py --guard', 'pwsh -Command "while (1) { python -B H:/DEV/Orca-Ops/mjobs-trial/watch.py --guard; sleep 5 }"',
  ];
  const others = ['python.exe H:\\DEV\\Orca-Ops\\mjobs-trial\\watch.py --report', 'pwsh -File H:\\x\\safeguard.ps1', 'pwsh -File H:\\x\\guard.ps1x', 'node.exe H:\\DEV\\guard.ps\\index.js', null];
  const found = trialGuards([...guards, ...others].map((command, pid) => ({ pid, command })));
  assert.deepEqual(found.map(item => item.pid), guards.map((_, pid) => pid));
  const { calls, ops } = recorder({ blocked: 'trial' });
  const result = await runSwitch(job, ops);
  assert.deepEqual([calls, result.blocked, result.switched, result.reason], [['finish'], true, false, 'trial']);
});

test('the backup stays up unless MTerm-CLI has just passed its checks', async () => {
  const alone = { ...job, target: null };
  const good = recorder();
  assert.ok((await runSwitch(alone, good.ops)).remote.switched);
  assert.deepEqual(good.calls, ['begin', 'verify 1', 'remote 2', 'finish']);
  const bad = recorder({ fail: what => what === 'verify' });
  assert.equal((await runSwitch(alone, bad.ops)).remote.switched, false);
  assert.deepEqual(bad.calls, ['begin', 'verify 1', 'finish']);
  const stuck = recorder({ fail: what => what === 'restart' });
  assert.equal((await runSwitch(job, stuck.ops)).remote, null);
  assert.ok(!stuck.calls.some(call => call.startsWith('remote')));
});

test('an unreachable Cloudflare from before the switch is no reason to go back', async () => {
  const result = await runSwitch(job, recorder({ cloudflare: () => false }).ops);
  assert.ok(result.switched && result.cloudflare === false);
});

test('the backup is restarted alone, and comes back when the new one stops', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mtl-updater-')), started = [];
  t.after(async () => { for (const pid of started) try { process.kill(pid); } catch { /* ended already */ }
    await new Promise(resolve => setTimeout(resolve, 1000)); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
  const install = (name, code) => {
    const entry = entryIn(path.join(root, name));
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(path.dirname(entry)), 'package.json'), JSON.stringify({ name: PACKAGE, version: name }));
    fs.writeFileSync(entry, code);
    return copyAt(entry);
  };
  const good = 'console.log("Device ready (device x)"); setInterval(() => {}, 1000);';
  const [old, next, broken, other] = [install('1.0.0', good), install('2.0.0', good), install('3.0.0', 'process.exit(3)'), install('9.0.0', good)];
  const rdc = path.join(root, 'rdc'), files = path.join(root, 'files'), script = path.join(rdc, 'Start-RemoteDesktopCommander.ps1');
  for (const directory of [path.join(rdc, 'Logs'), files, path.join(root, 'state')]) fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'manager.json'), JSON.stringify({ nodePath: process.execPath }));
  fs.writeFileSync(script, `$Entry = '${old.entry}'\r\n`);
  const run = entry => { const child = spawn(process.execPath, [entry, 'remote'], { stdio: 'ignore', windowsHide: true }); started.push(child.pid); return child; };
  const [running, neighbour] = [run(old.entry), run(other.entry)];
  const ops = operations({ mcp: root, port: 1, rdc, cloudflare: false, files, pending: path.join(root, 'pending.json'), say() {} });
  const newest = () => { const pid = Number(fs.readFileSync(path.join(files, 'remote.pid'), 'utf8')); started.push(pid); return pid; };
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

  await ops.moveRemote(next);
  const second = newest();
  assert.equal(startScriptEntry(fs.readFileSync(script, 'utf8')), next.entry);
  assert.deepEqual([alive(running.pid), alive(neighbour.pid), alive(second)], [false, true, true]);

  ops.verify = async () => {}; // There is no MTerm-CLI in this test.
  const result = await runSwitch({ target: null, remote: { target: broken, previous: next } }, ops);
  const third = newest();
  assert.deepEqual([result.remote.switched, result.remote.wentBack, alive(second), alive(third)], [false, true, false, true]);
  assert.equal(startScriptEntry(fs.readFileSync(script, 'utf8')), next.entry);
});

test('the window is started without a terminal and answers only by a click', async () => {
  const read = name => fs.readFileSync(new URL(`../updater/${name}`, import.meta.url), 'utf8');
  assert.match(read('Install-Shortcut.ps1'), /--headless [^\n]*window\.ps1/);
  assert.match(read('Update MTerm-CLI.cmd'), /if "%~1"=="" if exist window\.ps1/);
  const window = read('window.ps1');
  assert.match(window, /'update\.mjs', '--window'/);
  // The one place that writes an answer is the function a button calls.
  assert.equal(window.match(/StandardInput\.WriteLine/g).length, 1);
  assert.doesNotMatch(window, /--answer/);
});

test('a shortcut made before the rename still starts the updater', async () => {
  const read = name => fs.readFileSync(new URL('../updater/' + name, import.meta.url), 'utf8').replace(/\r/g, '');
  assert.match(read('Update MRDC.cmd'), /^call "%~dp0Update MTerm-CLI\.cmd" %\*$/m);
  assert.match(read('Update MTerm-CLI.cmd'), /^title Update MTerm-CLI$/m);
  const install = read('Install-Shortcut.ps1');
  assert.match(install, /'Update MTerm-CLI\.lnk'/);
  assert.match(install, /Remove-Item [^\n]*'Update MRDC\.lnk'/);
});
