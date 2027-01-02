import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PassThrough } from 'node:stream';
import { startGateway } from '../gateway.mjs';
import { createLineFramer } from '../lib/framing.mjs';
import { validateConfig } from '../lib/config.mjs';
import { executePackTool, packInstructions, packTools } from '../lib/packs.mjs';
import { summarizeTools } from '../lib/tool-list.mjs';
import { atomicWriteJson } from '../lib/policy.mjs';
import { fixture } from './helpers.mjs';

const exec = promisify(execFile);
const names = tools => tools.map(tool => tool.name);
const textOf = result => result.content.map(item => item.text).join('');

/** A checkout inside the allowed folder, with a secret that git ignores, and a second one outside it. */
async function checkouts(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mterm-packs-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const allowed = path.join(base, 'allowed'), work = path.join(allowed, 'work'), other = path.join(base, 'other');
  for (const dir of [work, other]) {
    await fs.mkdir(dir, { recursive: true });
    await exec('git', ['-C', dir, 'init', '-q']);
  }
  await fs.writeFile(path.join(work, 'core.py'), 'def total(items):\n    return sum(items)\n');
  await fs.writeFile(path.join(work, '.gitignore'), '.env\n');
  await fs.writeFile(path.join(work, '.env'), 'API_KEY=IGNORED_SECRET\n');
  await fs.writeFile(path.join(other, 'far.py'), 'def far():\n    return "OUTSIDE_TEXT"\n');
  return { base, allowed, work, other };
}
const settings = (roots, repos = ['owner/name']) => ({ nodePath: process.execPath, packs: { enabled: true, roots, repos } });

async function gateway(t, packs) {
  const base = await fixture(t, { cleanup: false });
  const config = { ...base.config, ...(packs ? { packs } : {}) };
  const input = new PassThrough(), output = new PassThrough(), messages = [];
  const decoder = createLineFramer({ maxBytes: 1024 * 1024, onLine: line => messages.push(JSON.parse(line)), onError: () => {} });
  output.on('data', chunk => decoder.push(chunk));
  const running = await startGateway({ config, client: 'remote-web', input, output, diagnostics: new PassThrough() });
  t.after(async () => { input.end(); await running.completed; await fs.rm(base.directory, { recursive: true, force: true }); });
  let id = 0;
  async function ask(method, params = {}) {
    const mine = ++id;
    input.write(JSON.stringify({ jsonrpc: '2.0', id: mine, method, params }) + '\n');
    for (const deadline = Date.now() + 15000; Date.now() < deadline;) {
      const found = messages.find(message => message.id === mine);
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('test_response_timeout');
  }
  return { config, ask, call: (name, args) => ask('tools/call', { name, arguments: args }) };
}

test('the packs setting is strict and off unless it says enabled', () => {
  const root = path.parse(process.cwd()).root;
  const good = { schemaVersion: 1, ...Object.fromEntries(['nodePath', 'serverPath', 'serverPackageJsonPath', 'stateDirectory', 'policyPath', 'tokenPath', 'inventoryPath'].map(key => [key, path.join(root, 'x', key)])) };
  const here = path.join(root, 'x', 'code');
  assert.doesNotThrow(() => validateConfig({ ...good, packs: { enabled: true, roots: [here], repos: ['a/b', 'a/*'] } }));
  assert.doesNotThrow(() => validateConfig({ ...good, packs: { enabled: false } }));
  for (const packs of [true, {}, { enabled: 'yes' }, { enabled: true, roots: ['relative'] }, { enabled: true, roots: [root] },
    { enabled: true, repos: ['*/*'] }, { enabled: true, repos: ['a'] }, { enabled: true, repos: ['a/..'] }, { enabled: true, extra: 1 }]) {
    assert.throws(() => validateConfig({ ...good, packs }), /invalid_config/, JSON.stringify(packs));
  }
  assert.deepEqual(packTools({}), []);
  assert.deepEqual(packTools({ packs: { enabled: false, roots: [here], repos: ['a/b'] } }), []);
  assert.equal(packInstructions({}), undefined);
});

test('only what can reach something is offered, and the note opens with what the packs are for', () => {
  const here = path.resolve('somewhere');
  assert.deepEqual(names(packTools(settings([here]))), ['code_read', 'github_read', 'mterm_find_tool']);
  assert.deepEqual(names(packTools(settings([here], []))), ['code_read', 'mterm_find_tool']);
  assert.deepEqual(names(packTools(settings([], ['a/b']))), ['github_read', 'mterm_find_tool']);
  assert.deepEqual(packTools(settings([], [])), []);
  assert.equal(packInstructions(settings([], [])), undefined);
  for (const config of [settings([here]), settings([here], []), settings([], ['a/b'])]) {
    const first = packInstructions(config).slice(0, 85);
    if (config.packs.roots.length) assert.match(first, /code/i);
    if (config.packs.repos.length) assert.match(first, /GitHub/);
    for (const tool of names(packTools(config))) assert.ok(packInstructions(config).includes(tool), tool);
  }
  assert.ok(!packInstructions(settings([here], [])).includes('github_read'));
});

test('with the setting off the gateway lists and answers as before', async t => {
  const f = await gateway(t);
  const hello = await f.ask('initialize');
  assert.equal(hello.result.instructions, undefined);
  const listed = names((await f.ask('tools/list')).result.tools);
  assert.ok(!listed.includes('code_read') && !listed.includes('mterm_find_tool'));
  // The name goes to Desktop Commander like any other.
  assert.equal((await f.call('code_read', {})).result.executed, true);
});

test('with the setting on the gateway adds the note and three tools, and read-only policy lets them run', async t => {
  const { allowed, work } = await checkouts(t);
  const f = await gateway(t, { enabled: true, roots: [allowed], repos: ['owner/name'] });
  assert.match((await f.ask('initialize')).result.instructions, /^.{0,85}GitHub/);
  const listed = (await f.ask('tools/list')).result.tools;
  for (const name of ['code_read', 'github_read', 'mterm_find_tool']) assert.ok(names(listed).includes(name), name);
  for (const name of ['code_impact', 'pr_review', 'ci_failures']) assert.ok(!names(listed).includes(name), name);
  assert.equal(summarizeTools(listed).tools.find(tool => tool.name === 'code_read').source, 'packs');
  await atomicWriteJson(f.config.policyPath, { enabled: true, readOnly: true, maxInflight: 1 });
  const read = await f.call('code_read', { dir: work, want: ['total'] });
  assert.match(textOf(read.result), /def total\(items\):/);
  const hidden = await f.call('mterm_find_tool', { tool: 'code_impact', args: { dir: work, files: ['core.py'] } });
  assert.notEqual(hidden.result.isError, true, textOf(hidden.result));
  await atomicWriteJson(f.config.policyPath, { enabled: false, readOnly: true, maxInflight: 1 });
  assert.equal((await f.call('code_read', { dir: work, want: ['total'] })).error.code, -32010);
});

test('code stays inside the listed folders and reads only what git lists', async t => {
  const { allowed, work, other, base } = await checkouts(t);
  const config = settings([allowed]);
  const read = (dir, ...want) => executePackTool(config, 'code_read', { dir, want });
  assert.match(textOf(await read(work, 'core.py')), /return sum\(items\)/);
  const outside = await read(other, 'far.py');
  assert.equal(outside.isError, true);
  assert.doesNotMatch(textOf(outside), /OUTSIDE_TEXT/);
  assert.equal((await read('work', 'core.py')).isError, true);
  // The folder is allowed, the checkout around it is not.
  const nested = path.join(base, 'nested');
  await fs.mkdir(path.join(nested, 'inner'), { recursive: true });
  await exec('git', ['-C', nested, 'init', '-q']);
  await fs.writeFile(path.join(nested, 'top.py'), 'TOP = "OUTSIDE_TEXT"\n');
  const inner = await executePackTool(settings([path.join(nested, 'inner')]), 'code_read', { dir: path.join(nested, 'inner'), want: ['top.py'] });
  assert.equal(inner.isError, true);
  assert.doesNotMatch(textOf(inner), /OUTSIDE_TEXT/);
  await fs.symlink(other, path.join(work, 'linked'), 'junction');
  for (const want of ['.env', '.env:1', 'IGNORED_SECRET', '.git/config', 'linked/far.py', 'far']) {
    assert.doesNotMatch(textOf(await read(work, want)), /API_KEY=|OUTSIDE_TEXT|repositoryformatversion/, want);
  }
  assert.equal((await read(work, '.git/config')).isError, true);
});

test('GitHub tools run only for listed repositories and never read a local log', async () => {
  const ran = [];
  const run = async (worker, request) => { ran.push([request.tool, request.arguments]); return 'ok'; };
  const config = settings([], ['Owner/Name', 'team/*']);
  const call = (name, args) => executePackTool(config, name, args, { run });
  assert.equal(textOf(await call('github_read', { repo: 'owner/name', numbers: [1] })), 'ok');
  for (const [name, args] of [
    ['github_read', { repo: 'someone/else' }],
    ['github_read', { repo: 'owner/name-else' }],
    ['mterm_find_tool', { tool: 'pr_review', args: { repo: 'someone/else', pr: 1 } }],
    ['mterm_find_tool', { tool: 'ci_failures', args: { path: 'C:\\Windows\\win.ini' } }],
    ['mterm_find_tool', { tool: 'ci_failures', args: { run: 1 } }],
    ['github_read', { repo: 'owner/name', numbers: ['1'] }],
    ['github_read', { repo: 'owner/name', extra: true }],
  ]) assert.equal((await call(name, args)).isError, true, JSON.stringify([name, args]));
  assert.equal(ran.length, 1);
  await call('mterm_find_tool', { tool: 'mcp__mterm__pr-review', args: { repo: 'team/x', pr: 2 } });
  assert.deepEqual(ran[1], ['bundle', { repo: 'team/x', pr: 2 }]);
});

test('the finder names the right pack for a job in words', async () => {
  const config = settings([path.resolve('somewhere')]);
  const first = async q => textOf(await executePackTool(config, 'mterm_find_tool', { q })).split(/[ :(]/)[0];
  assert.equal(await first('why did CI fail on pull request 5'), 'ci_failures');
  assert.equal(await first('review PR 12'), 'pr_review');
  assert.equal(await first('what does issue 40 say'), 'github_read');
  assert.equal(await first('where is the function save defined'), 'code_read');
  assert.equal(await first('what could my change break and which tests should I run'), 'code_impact');
  const none = textOf(await executePackTool(config, 'mterm_find_tool', { q: 'order a pizza' }));
  assert.match(none, /No pack fits/);
  assert.equal((await executePackTool(config, 'mterm_find_tool', {})).isError, true);
  assert.match(textOf(await executePackTool(settings([], ['a/b']), 'mterm_find_tool', { q: 'find a function in my code' })), /No pack fits/);
});
