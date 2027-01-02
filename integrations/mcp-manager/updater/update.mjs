// SPDX-License-Identifier: MIT
// AI-Change: 2027-01-01-dc-updater (Anthropic / Claude; self-reported)
// One click: get the newest Desktop Commander, test it beside the live one, ask, switch, check, record it on GitHub.
// Options are for trials and repairs; the desktop shortcut uses none:
//   --to VERSION       that version instead of the newest release
//   --back             the version from before the last switch
//   --check            download and test only, never ask or switch
//   --window           what window.ps1 uses: extra @@ lines say where it is and which buttons to show
//   --mcp DIR --port N --rdc DIR --no-rdc --no-cloudflare --no-github --answer y|n|t|b   for a trial copy
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { checkCopy } from './check-copy.mjs';
import { runSwitch } from './switch.mjs';
import { GUARD_MESSAGE, chooseVersions, compareTools, compareVersions, isVersion, judgeUsageGate, outdatedShortTexts, startScriptEntry, trialGuards, workUnder } from './plan.mjs';
import { copyAt, download, entryIn, listProcesses, managerIn, npmDocument, operations, readJson, recordOnGitHub, remoteIn, startDetached, usageGateFiles, usageGateMode, writeJson } from './system.mjs';
import { TEXTS } from '../lib/short-descriptions.mjs';

const LIVE = 'H:\\MTechLabs\\MCP';
const RECORD = 'integrations/mcp-manager/updater/installed.json';
const here = path.dirname(fileURLToPath(import.meta.url));

function options(argv) {
  const found = { mcp: LIVE, port: 19740, rdc: 'C:\\Tools\\RemoteDesktopCommander', cloudflare: true, github: true };
  const take = i => { if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`${argv[i]} needs a value.`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (['--to', '--mcp', '--port', '--rdc', '--answer', '--step'].includes(name)) { found[name.slice(2)] = take(i); i += 1; }
    else if (['--back', '--check', '--window'].includes(name)) found[name.slice(2)] = true;
    else if (['--no-rdc', '--no-cloudflare', '--no-github'].includes(name)) found[name.slice(5)] = name === '--no-rdc' ? null : false;
    else throw new Error(`Unknown option ${name}`);
  }
  found.port = Number(found.port);
  found.trial = path.resolve(found.mcp).toLowerCase() !== path.resolve(LIVE).toLowerCase();
  // Nobody can answer for the person at the PC when the live copy is the one that would change.
  if (!found.trial && (found.answer || found.port !== 19740)) throw new Error('--answer and --port only work with a trial copy.');
  if (found.trial && (found.cloudflare || found.github || (found.rdc && found.rdc === 'C:\\Tools\\RemoteDesktopCommander'))) throw new Error('A trial copy needs --no-cloudflare, --no-github, and --no-rdc or its own --rdc.');
  if (found.to && !isVersion(found.to)) throw new Error('--to needs a version such as 0.3.9.');
  return found;
}

const list = names => names.length > 6 ? `${names.slice(0, 6).join(', ')} and ${names.length - 6} more` : names.join(', ');
const say = text => console.log(text);
let windowed = false;
/** One line for window.ps1. The text mode never shows these. */
const tell = (type, data = {}) => { if (windowed) console.log(`@@${JSON.stringify({ type, ...data })}`); };
/** How it ended, so the window can show it: done, nothing (left as it was), wait or problem. */
const end = (kind, text) => { tell('outcome', { kind }); if (text) say(text); };
const choice = (key, label, primary = false) => ({ key, label, primary });

async function step(file) {
  const job = readJson(file);
  const log = path.join(job.setup.files, 'switch.log');
  const ops = operations({ ...job.setup, say: text => fs.appendFileSync(log, `${new Date().toISOString()} ${text}\n`) });
  try { await runSwitch(job.plan, ops); }
  catch (error) { await ops.finish({ switched: false, wentBack: false, reason: error.message, cloudflare: null, remote: null }); }
}

/** Hands the switch to its own hidden process and shows its progress here. */
async function switchNow(setup, plan, nodePath) {
  const job = path.join(setup.files, 'job.json'), log = path.join(setup.files, 'switch.log'), done = path.join(setup.files, 'result.json');
  writeJson(job, { setup, plan });
  await startDetached(nodePath, [fileURLToPath(import.meta.url), '--step', job]);
  let shown = 0;
  const show = () => { if (!fs.existsSync(log)) return; const lines = fs.readFileSync(log, 'utf8').split('\n').slice(0, -1); for (; shown < lines.length; shown += 1) say(`  ${lines[shown].replace(/^\S+ /, '')}`); };
  for (const end = Date.now() + 10 * 60000; Date.now() < end; await delay(500)) { show(); if (fs.existsSync(done)) { show(); return readJson(done); } }
  throw new Error(`The switch has not finished after 10 minutes. Its log is ${log}`);
}

async function main() {
  const set = options(process.argv.slice(2));
  if (set.step) return step(set.step);
  windowed = Boolean(set.window);
  const updates = path.join(set.mcp, 'updates'), historyPath = path.join(updates, 'history.json'), pending = path.join(updates, 'pending.json');
  const files = path.join(updates, new Date().toISOString().replace(/\D/g, ''));
  const runtime = path.join(set.mcp, 'runtime'), config = readJson(path.join(set.mcp, 'state', 'manager.json'));
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  // In the window the buttons send the same answers that would be typed.
  const ask = async (text, choices) => {
    if (set.answer) { say(`${text}${set.answer}`); return set.answer; }
    tell('ask', { choices });
    return (await prompt.question(windowed ? '' : text)).trim().toLowerCase();
  };
  try {
    const history = fs.existsSync(historyPath) ? readJson(historyPath) : [];
    const current = copyAt(config.serverPath);
    const remoteNow = set.rdc ? copyAt(startScriptEntry(fs.readFileSync(path.join(set.rdc, 'Start-RemoteDesktopCommander.ps1'), 'utf8')) ?? '') : null;
    fs.mkdirSync(files, { recursive: true });
    const setup = { mcp: set.mcp, port: set.port, rdc: set.rdc, cloudflare: set.cloudflare, guard: !set.trial, files, pending, ...(set.trial ? { home: path.join(files, 'home') } : {}) };
    if (set.trial) fs.mkdirSync(setup.home);
    say(`MTerm-CLI runs Desktop Commander ${current.version}.${remoteNow ? ` Remote Desktop Commander, your backup, runs ${remoteNow.version}.` : ''}`);
    tell('versions', { main: current.version, backup: remoteNow?.version ?? null });

    if (setup.guard && !set.check && trialGuards(await listProcesses()).length) return end('wait', `\n${GUARD_MESSAGE}`);
    if (fs.existsSync(pending) && !set.check) {
      const left = readJson(pending);
      say('\nThe last switch did not finish, so MTerm-CLI may be half way. I can put back the settings from before it.');
      if (await ask('Put them back now? This restarts MTerm-CLI. Y = yes, N = no: ', [choice('y', 'Put them back', true), choice('n', 'Not now')]) !== 'y') return end('nothing');
      tell('phase', { name: 'switch' });
      const before = copyAt(readJson(path.join(left.files, 'manager.json.before')).serverPath);
      const script = path.join(left.files, 'Start-RemoteDesktopCommander.ps1.before');
      const remote = set.rdc && fs.existsSync(script) ? copyAt(startScriptEntry(fs.readFileSync(script, 'utf8'))) : null;
      const result = await switchNow(setup, { target: before, previous: before, tools: null, previousTools: null,
        remote: remote && remote.entry !== remoteNow.entry ? { target: remote, previous: remoteNow } : null }, config.nodePath);
      if (result.blocked) return end('wait');
      return end(result.switched ? 'done' : 'problem', result.switched ? `\nMTerm-CLI is back on ${before.version}. Start this again to update.` : `\nThat failed: ${result.reason}`);
    }

    const document = await npmDocument(), { release, test } = chooseVersions(document);
    const earlier = history.at(-1)?.from && fs.existsSync(history.at(-1).from) ? copyAt(history.at(-1).from) : null;
    let wanted = set.back ? earlier?.version : set.to ?? release;
    if (set.back && !earlier) throw new Error('There is no earlier version to go back to.');
    for (;;) {
      if (!document.versions[wanted]) throw new Error(`npm has no version ${wanted}.`);
      const published = document.time?.[wanted] ? new Date(document.time[wanted]) : null;
      const moveManaged = wanted !== current.version, moveRemote = Boolean(remoteNow) && remoteNow.version !== wanted;
      const offers = [test && wanted !== test ? `T = try the test build ${test}` : null, earlier && earlier.version !== current.version && wanted !== earlier.version ? `B = go back to ${earlier.version}` : null].filter(Boolean);
      const offered = version => [test && version !== test ? choice('t', `Try test build ${test}`) : null,
        earlier && earlier.version !== current.version && version !== earlier.version ? choice('b', `Go back to ${earlier.version}`) : null].filter(Boolean);
      const other = answer => { if (answer === 't' && test && wanted !== test) return test; if (answer === 'b' && earlier) return earlier.version; return null; };
      if (!moveManaged && !moveRemote) {
        say(`\nYou already have ${wanted === release ? 'the newest release' : 'that version'}, so there is nothing to do.`);
        if (set.check || !offers.length) return end('nothing');
        const next = other(await ask(`${offers.join(', ')}, Enter = close: `, [...offered(wanted), choice('', 'Close', true)]));
        if (!next) return end('nothing');
        wanted = next; if (set.answer) set.answer = 'y'; continue;
      }

      tell('phase', { name: 'download' });
      say(`\nGetting ${wanted}${wanted.includes('-') ? ', a test build' : ''}${published ? `, published ${published.toLocaleDateString('en-US', { dateStyle: 'medium' })}` : ''} ...`);
      const copy = wanted === current.version ? current : earlier?.version === wanted ? earlier
        : await download(wanted, { mcp: set.mcp, nodePath: config.nodePath, integrity: document.versions[wanted].dist?.integrity });
      tell('phase', { name: 'test' });
      say('Testing it beside the live one ...');
      const trial = name => path.join(files, name);
      const before = await checkCopy({ copy: current, config, runtime, work: trial('test-current'), listOnly: true });
      const after = await checkCopy({ copy, config, runtime, work: trial('test-new') });
      const short = config.shortToolTexts ? await checkCopy({ copy, config, runtime, work: trial('test-short-texts'), shortToolTexts: true, listOnly: true }) : null;
      writeJson(trial('tests.json'), { before, after, short });
      const problems = [...after.failed, ...(short?.failed ?? []), ...before.failed.map(text => `current version, ${text}`)];
      say(`${after.passed.length} of ${after.passed.length + after.failed.length} checks passed.`);
      if (problems.length) return end('problem', `\nI changed nothing, because a check failed:\n  ${problems.join('\n  ')}\nDetails: ${trial('tests.json')}`);

      const changes = compareTools(before.tools, after.tools), outdated = outdatedShortTexts(after.tools, TEXTS);
      const gate = judgeUsageGate({ mode: await usageGateMode(), before: usageGateFiles(current), after: usageGateFiles(copy) });
      if (gate.stop) return end('problem', `\nI changed nothing. ${gate.stop}`);
      const notes = [
        changes.added.length && `New tools: ${list(changes.added)}`,
        changes.removed.length && `Tools that go away: ${list(changes.removed)}`,
        changes.options.length && `Tools with other options: ${list(changes.options)}`,
        outdated.length && `No short text yet for: ${list(outdated)}. ${outdated.length === 1 ? 'It uses' : 'They use'} the maker's longer text until someone writes one`,
        gate.note, compareVersions(wanted, current.version) < 0 && 'This is older than the version you have',
        published && Date.now() - published < 3 * 86400000 && 'It came out less than 3 days ago',
      ].filter(Boolean);
      say(notes.length ? `\nWhat changes:\n  ${notes.join('\n  ')}` : '\nYour tools stay the same.');
      if (set.check) return end('nothing', '\nI only checked, so nothing was switched.');

      const processes = await listProcesses(), managers = managerIn(processes, set.mcp), remotes = moveRemote ? remoteIn(processes, remoteNow.entry) : [];
      const busy = workUnder(processes, [...(moveManaged ? managers : []), ...remotes].map(item => item.pid), { own: process.pid,
        ignore: item => /^node(\.exe)?$/i.test(item.name) && /\\(gateway\.mjs|desktop-commander\\dist\\index\.js)/i.test(item.command) });
      if (moveManaged && remoteNow && !remoteIn(processes, remoteNow.entry).length) say('\nRemote Desktop Commander, your backup, is not running. If MTerm-CLI fails, you need to be at the PC to fix it.');
      const names = [moveManaged && 'MTerm-CLI', remotes.length && 'Remote Desktop Commander'].filter(Boolean).join(' and ');
      if (busy.length) {
        say(`\nPrograms are still running through ${names}: ${list([...new Set(busy.map(item => item.name))])}. A switch would likely stop them, so it is better to wait.`);
        tell('phase', { name: 'confirm' });
        if (await ask('Type ANYWAY to go on, or press Enter to close: ', [choice('anyway', 'Switch anyway'), choice('', 'Cancel', true)]) !== 'anyway') return end('nothing', 'Nothing was switched.');
      }
      say(`\nSwitching ${names ? `restarts ${names} for a few seconds` : 'changes the start script only'}. If a check fails, it goes back by itself.`);
      tell('phase', { name: 'confirm' });
      const answer = await ask(`Switch to ${wanted} now? Y = yes, ${offers.length ? offers.join(', ') + ', ' : ''}N = no: `,
        [choice('y', `Switch to ${wanted}`, true), ...offered(wanted), choice('n', 'Not now')]);
      if (other(answer)) { wanted = other(answer); if (set.answer) set.answer = 'y'; continue; }
      if (answer !== 'y') return end('nothing', 'Nothing was switched. The download stays, so next time is quicker.');

      tell('phase', { name: 'switch' });
      const toolNames = after.tools.map(tool => tool.name);
      const result = await switchNow(setup, { target: moveManaged ? copy : null, previous: current, tools: toolNames, previousTools: before.tools.map(tool => tool.name),
        remote: moveRemote ? { target: copy, previous: remoteNow } : null }, config.nodePath);
      if (result.blocked) return end('wait');
      const failed = (moveManaged && !result.switched) || (result.remote && !result.remote.switched);
      tell('outcome', { kind: failed ? 'problem' : 'done' });
      tell('versions', { main: result.switched ? wanted : current.version, backup: result.remote?.switched ? wanted : remoteNow?.version ?? null });
      say('');
      if (result.switched) say(`MTerm-CLI is on ${wanted}.${set.cloudflare ? result.cloudflare ? ' Cloudflare reaches it, and your dashboard shows this version and its tools.' : ' I could not reach it through Cloudflare, before or after the switch.' : ''}`);
      else if (moveManaged) say(result.wentBack ? `MTerm-CLI is back on ${current.version}. ${result.reason}` : `MTerm-CLI needs a look: ${result.reason}`);
      if (result.remote) say(result.remote.switched ? `Remote Desktop Commander is on ${wanted}.` : `Remote Desktop Commander ${result.remote.wentBack ? `is back on ${remoteNow.version}` : 'needs a look'}: ${result.remote.reason}`);
      if (!result.switched && !result.remote?.switched) return;
      if (result.switched) {
        writeJson(historyPath, [...history, { at: new Date().toISOString(), from: current.entry, fromVersion: current.version, to: copy.entry, toVersion: wanted }].slice(-50));
        say('Claude Desktop picks it up the next time you start it.');
      }
      if (!set.github) return;
      tell('phase', { name: 'save' });
      const record = {
        schemaVersion: 1,
        desktopCommander: { version: wanted, previous: moveManaged ? current.version : earlier?.version ?? null, switchedAt: new Date().toISOString(), integrity: document.versions[wanted].dist?.integrity ?? null },
        remoteDesktopCommander: { version: result.remote?.switched ? wanted : remoteNow?.version ?? null },
        changes, shortTexts: { total: Object.keys(TEXTS).length, outdated }, tools: toolNames.sort(),
      };
      try {
        const link = await recordOnGitHub({ repo: path.resolve(here, '../../..'), recordPath: RECORD, record, work: files, title: `Desktop Commander ${wanted} is installed`,
          body: `Before: the record said ${moveManaged ? current.version : wanted} for MTerm-CLI${remoteNow ? ` and ${remoteNow.version} for Remote Desktop Commander` : ''}.\n\nAfter: MTerm-CLI runs ${wanted}${remoteNow ? ` and Remote Desktop Commander runs ${record.remoteDesktopCommander.version}` : ''}, with ${toolNames.length} tools. The record below lists them and what changed.\n\nHow: written by the updater after its checks passed. Release notes: https://github.com/wonderwhy-er/DesktopCommanderMCP/releases` });
        say(`Saved on GitHub as a draft: ${link}`);
      } catch { writeJson(path.join(files, 'installed.json'), record); say(`I could not save it on GitHub. The record is in ${files}`); }
      return;
    }
  } finally { prompt.close(); }
}

try { await main(); } catch (error) { end('problem', `\nStopped: ${error.message}`); process.exitCode = 1; }
