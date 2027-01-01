// SPDX-License-Identifier: MIT
// AI-Change: 2027-01-01-dc-updater (Anthropic / Claude; self-reported)
// Starts one Desktop Commander copy behind the managed gateway and tries its usual tools.
// It gets its own state folder and its own user profile, so nothing live is read or changed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** A small MCP client over a gateway's standard input and output. */
export function openGateway({ nodePath, gatewayPath, configPath, client, env = process.env, timeoutMs = 60000 }) {
  const child = spawn(nodePath, [gatewayPath, '--config', configPath, '--client', client],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env });
  const waiting = new Map();
  let buffer = '', last = 0, gone = null;
  const end = reason => { gone ??= new Error(reason); for (const { reject } of waiting.values()) reject(gone); waiting.clear(); };
  child.on('error', () => end('The gateway could not start.'));
  const exited = new Promise(resolve => child.once('close', code => { end('The gateway stopped early.'); resolve(code); }));
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      let message; try { message = JSON.parse(line); } catch { continue; }
      if (message.method || !waiting.has(message.id)) continue;
      waiting.get(message.id).resolve(message); waiting.delete(message.id);
    }
  });
  const write = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const request = (method, params) => new Promise((resolve, reject) => {
    if (gone) return reject(gone);
    const id = ++last, timer = setTimeout(() => { waiting.delete(id); reject(new Error(`No answer to ${method}.`)); }, timeoutMs);
    waiting.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    write({ id, method, params });
  });
  return {
    async start() {
      const answer = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'm-techlabs-updater', version: '1.0.0' } });
      if (!answer.result) throw new Error('The gateway refused to start a session.');
      write({ method: 'notifications/initialized' });
      const list = await request('tools/list', {});
      if (!Array.isArray(list.result?.tools)) throw new Error('No tool list came back.');
      return { server: answer.result.serverInfo, tools: list.result.tools };
    },
    async call(name, args) {
      const answer = await request('tools/call', { name, arguments: args });
      const text = (answer.result?.content ?? []).map(part => part.text ?? '').join('\n') || JSON.stringify(answer.error ?? answer.result ?? null);
      return { failed: Boolean(answer.error || !answer.result || answer.result.isError), text };
    },
    /** Ends the session the way a client does. Kills only this gateway, and only if it ignores that. */
    async close(waitMs = 15000) {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), waitMs);
      const code = await exited; clearTimeout(timer);
      return code;
    },
  };
}

export async function checkCopy({ copy, config, runtime, work, shortToolTexts, listOnly = false }) {
  const state = path.join(work, 'state'), home = path.join(work, 'home'), files = path.join(work, 'files');
  for (const directory of [state, files, path.join(home, '.claude-server-commander')]) fs.mkdirSync(directory, { recursive: true });
  const windows = process.platform === 'win32';
  fs.writeFileSync(path.join(home, '.claude-server-commander', 'config.json'), JSON.stringify({
    telemetryEnabled: false, allowedDirectories: [files], blockedCommands: [], defaultShell: windows ? 'pwsh.exe' : '/bin/sh',
    welcomeOnboardingEligible: false, pendingWelcomeOnboarding: false }));
  fs.writeFileSync(path.join(state, 'policy.json'), JSON.stringify({ enabled: true, readOnly: false, maxInflight: 4, coordinationVersion: 1 }));
  const configPath = path.join(state, 'manager.json');
  fs.writeFileSync(configPath, JSON.stringify({ schemaVersion: 1, nodePath: config.nodePath, serverPath: copy.entry, serverPackageJsonPath: copy.packageJson,
    stateDirectory: state, policyPath: path.join(state, 'policy.json'), tokenPath: path.join(state, 'unused'), inventoryPath: path.join(state, 'inventory.json'),
    minimumFreeMemoryMiB: 1024, minimumFreeDiskMiB: 1024, ...(shortToolTexts === undefined ? {} : { shortToolTexts }) }));
  const result = { ok: false, passed: [], failed: [], tools: [], server: null };
  const gateway = openGateway({ nodePath: config.nodePath, gatewayPath: path.join(runtime, 'gateway.mjs'), configPath, client: 'updater-test',
    env: { ...process.env, USERPROFILE: home, HOME: home } });
  const check = async (name, run) => {
    let note; try { note = await run() ? null : 'unexpected answer'; } catch (error) { note = error.message; }
    if (note) result.failed.push(`${name}: ${note}`); else result.passed.push(name);
  };
  const ask = async (tool, args) => { const answer = await gateway.call(tool, args); if (answer.failed) throw new Error(answer.text.slice(0, 200)); return answer.text; };
  try {
    Object.assign(result, await gateway.start());
    result.passed.push('start and tool list');
    if (!listOnly) {
      const file = path.join(files, 'a.txt'), read = () => fs.readFileSync(file, 'utf8');
      await check('write a file', async () => { await ask('write_file', { path: file, content: 'alpha\nbeta\n', mode: 'rewrite' }); return read().includes('beta'); });
      await check('add to a file', async () => { await ask('write_file', { path: file, content: 'gamma\n', mode: 'append' }); return read().includes('gamma'); });
      await check('read a file', async () => (await ask('read_file', { path: file })).includes('gamma'));
      await check('edit a file', async () => { await ask('edit_block', { file_path: file, old_string: 'beta', new_string: 'delta' }); return read().includes('delta'); });
      await check('list a folder', async () => (await ask('list_directory', { path: files, depth: 1 })).includes('a.txt'));
      await check('file details', async () => (await ask('get_file_info', { path: file })).length > 0);
      await check('run a command', async () => (await ask('start_process', { command: windows ? 'Write-Output ("x" + "y" + 42)' : 'echo x""y42', timeout_ms: 15000 })).includes('xy42'));
      let pid;
      await check('type into a program', async () => {
        const quoted = windows ? `& '${config.nodePath.replaceAll("'", "''")}' -i` : `"${config.nodePath}" -i`;
        pid = Number(/PID (\d+)/.exec(await ask('start_process', { command: quoted, timeout_ms: 10000 }))?.[1]);
        return (await ask('interact_with_process', { pid, input: '6*7', timeout_ms: 10000 })).includes('42');
      });
      await check('end a program', async () => { await ask('force_terminate', { pid }); return true; });
      await check('search in files', async () => {
        let text = await ask('start_search', { path: files, pattern: 'delta', searchType: 'content' });
        const sessionId = /search_\w+/.exec(text)?.[0];
        for (let i = 0; i < 10 && !text.includes('a.txt'); i += 1) {
          await new Promise(resolve => setTimeout(resolve, 500));
          text = await ask('get_more_search_results', { sessionId });
        }
        return text.includes('a.txt');
      });
      await check('usage figures', async () => (await ask('get_usage_stats', {})).length > 0);
    }
  } catch (error) { result.failed.push(`start: ${error.message}`); }
  await gateway.close();
  result.ok = result.failed.length === 0;
  return result;
}
