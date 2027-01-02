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

const exists = file => fs.stat(file).then(() => true, () => false);
/** A program that leaves a file behind, named the way a git setting would name it. */
async function trap(base, name) {
  const mark = path.join(base, name + '-ran'), script = path.join(base, name + '.sh');
  await fs.writeFile(script, `#!/bin/sh\necho ran > '${mark.replaceAll('\\', '/')}'\ncat\n`, { mode: 0o755 });
  return { mark, command: `sh '${script.replaceAll('\\', '/')}'` };
}

test('a folder of committed files cannot act as a repository', async t => {
  const { allowed, work, base } = await checkouts(t);
  const { mark, command } = await trap(base, 'embedded');
  // Only ordinary files, so a clone would deliver them.
  const fake = path.join(work, 'fake');
  await exec('git', ['init', '-q', '--bare', fake]);
  await exec('git', ['--git-dir', fake, 'config', 'core.bare', 'false']);
  await exec('git', ['--git-dir', fake, 'config', 'core.worktree', '.']);
  await exec('git', ['--git-dir', fake, 'config', 'core.fsmonitor', command]);
  await exec('git', ['--git-dir', fake, 'config', 'filter.x.clean', command]);
  const config = settings([allowed]);
  for (const name of ['code_read', 'code_impact']) {
    const result = await executePackTool(config, name === 'code_read' ? name : 'mterm_find_tool',
      name === 'code_read' ? { dir: fake, want: ['config'] } : { tool: name, args: { dir: fake, base: 'HEAD' } });
    assert.equal(result.isError, true, name);
  }
  assert.equal(await exists(mark), false);
});

test("code lookups run no program from the checkout's own settings and leave its index alone", async t => {
  const { allowed, work, base } = await checkouts(t);
  const filter = await trap(base, 'filter'), hook = await trap(base, 'hook');
  const git = (...args) => exec('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
  await git('add', 'core.py', '.gitignore');
  await git('commit', '-qm', 'one');
  const hooks = path.join(base, 'hooks');
  await fs.mkdir(hooks);
  await fs.writeFile(path.join(hooks, 'post-index-change'), `#!/bin/sh\necho ran > '${hook.mark.replaceAll('\\', '/')}'\n`, { mode: 0o755 });
  await git('config', 'core.hooksPath', hooks.replaceAll('\\', '/'));
  await git('config', 'filter.x.clean', filter.command);
  await fs.writeFile(path.join(work, '.git', 'info', 'attributes'), '*.py filter=x\n');
  await fs.utimes(path.join(work, 'core.py'), new Date(), new Date(Date.now() + 5000));
  const index = await fs.readFile(path.join(work, '.git', 'index'));
  const config = settings([allowed]);
  await executePackTool(config, 'mterm_find_tool', { tool: 'code_impact', args: { dir: work, base: 'HEAD' } });
  await executePackTool(config, 'code_read', { dir: work, want: ['total'] });
  assert.equal(await exists(filter.mark), false, 'filter ran');
  assert.equal(await exists(hook.mark), false, 'hook ran');
  assert.deepEqual(await fs.readFile(path.join(work, '.git', 'index')), index);
});

test('a network path is refused before anything opens it', async t => {
  const { allowed } = await checkouts(t);
  const config = settings([allowed]);
  for (const dir of ['\\\\10.255.255.1\\share', '//10.255.255.1/share', '\\\\?\\C:\\Windows']) {
    const started = Date.now();
    const result = await executePackTool(config, 'code_read', { dir, want: ['a'] });
    assert.equal(result.isError, true, dir);
    assert.match(textOf(result), /^dir must be/, dir);
    assert.ok(Date.now() - started < 1000, dir);
  }
});

test('a lookup that runs out of time leaves no git behind', async t => {
  const { allowed, work } = await checkouts(t);
  await fs.writeFile(path.join(work, 'slow.txt'), ('a'.repeat(400) + '\n').repeat(60));
  const result = await executePackTool(settings([allowed]), 'code_read',
    { dir: work, want: ['(.*)(.*)(.*)(.*)(.*)\\1\\2\\3\\4\\5Z'] }, { timeoutMs: 2000 });
  assert.match(textOf(result), /too long/);
  const running = process.platform === 'win32'
    ? await exec('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='git.exe'\" | ForEach-Object CommandLine"])
    : await exec('ps', ['-eo', 'args']);
  assert.ok(!running.stdout.includes(path.basename(path.dirname(allowed))), running.stdout);
});

test('an ignored file is not reached through a name that only looks like a listed one', async t => {
  const { allowed, work } = await checkouts(t);
  await fs.writeFile(path.join(work, '.gitignore'), 'token.key\n');
  await fs.writeFile(path.join(work, 'token.key'), 'IGNORED_SECRET\n');
  // U+212A is the Kelvin sign: JavaScript lowercases it to "k", NTFS keeps the two names apart.
  await fs.writeFile(path.join(work, 'to\u212Aen.key'), 'harmless\n');
  const result = await executePackTool(settings([allowed]), 'code_read', { dir: work, want: ['token.key'] });
  assert.doesNotMatch(textOf(result), /IGNORED_SECRET/);
});

test('linked issues and pull requests are shown only from the repository asked about', async () => {
  const { sameRepository } = await import('../lib/packs/github.mjs');
  const node = (number, nameWithOwner) => ({ number, repository: { nameWithOwner } });
  assert.deepEqual(sameRepository([node(1, 'Owner/Name'), node(2, 'owner/other'), { number: 3 }], 'owner/name').map(n => n.number), [1]);
});

test('a submodule, an external diff and a program committed to the checkout start nothing', async t => {
  const { allowed, work, base } = await checkouts(t);
  const inner = await trap(base, 'submodule'), external = await trap(base, 'external');
  const run = (dir, ...args) => exec('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'protocol.file.allow=always', ...args]);
  const source = path.join(base, 'source');
  await exec('git', ['init', '-q', source]);
  await fs.writeFile(path.join(source, 'part.py'), 'x = 1\n');
  await run(source, 'add', '.');
  await run(source, 'commit', '-qm', 'one');
  await run(work, 'submodule', '--quiet', 'add', source.replaceAll('\\', '/'), 'sub');
  // The checkout's own file asks git to look inside the submodule again.
  await run(work, 'config', '-f', '.gitmodules', 'submodule.sub.ignore', 'none');
  await run(work, 'add', 'core.py', '.gitignore', '.gitmodules');
  await run(work, 'commit', '-qm', 'two');
  const sub = path.join(work, 'sub');
  await run(sub, 'config', 'filter.y.clean', inner.command);
  await fs.writeFile(path.resolve(sub, (await run(sub, 'rev-parse', '--git-path', 'info/attributes')).stdout.trim()), '*.py filter=y\n');
  await fs.utimes(path.join(sub, 'part.py'), new Date(), new Date(Date.now() + 5000));
  await run(work, 'config', 'diff.external', external.command);
  await run(work, 'config', 'diff.z.textconv', external.command);
  await fs.writeFile(path.join(work, '.git', 'info', 'attributes'), '*.py diff=z\n');
  await fs.appendFile(path.join(work, 'core.py'), '# changed\n');
  // On Windows a bare "git" is looked up in the working folder first; this stand-in would fail the call.
  if (process.platform === 'win32') {
    await fs.copyFile(path.join(process.env.SystemRoot, 'System32', 'whoami.exe'), path.join(work, 'git.exe'));
    const kept = process.env.NoDefaultCurrentDirectoryInExePath;
    delete process.env.NoDefaultCurrentDirectoryInExePath;
    t.after(() => { if (kept !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = kept; });
  }
  const config = settings([allowed]);
  const impact = await executePackTool(config, 'mterm_find_tool', { tool: 'code_impact', args: { dir: work, base: 'HEAD' } });
  const read = await executePackTool(config, 'code_read', { dir: work, want: ['total'] });
  assert.equal(await exists(inner.mark), false, 'submodule filter ran');
  assert.equal(await exists(external.mark), false, 'external diff or textconv ran');
  assert.ok(!impact.isError, textOf(impact));
  assert.ok(!read.isError, textOf(read));
});

test('configured hooks, unreadable filter names, dropped settings and network includes get nothing run', async t => {
  const { allowed, work, base } = await checkouts(t);
  const { mark, command } = await trap(base, 'late');
  const file = path.join(work, '.git', 'config'), clean = await fs.readFile(file);
  const config = settings([allowed]);
  const both = async () => [
    await executePackTool(config, 'code_read', { dir: work, want: ['total'] }),
    await executePackTool(config, 'mterm_find_tool', { tool: 'code_impact', args: { dir: work, base: 'HEAD' } }),
  ];
  await exec('git', ['-C', work, 'add', 'core.py', '.gitignore']);
  await exec('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'one']);
  await fs.writeFile(path.join(work, '.git', 'info', 'attributes'), Buffer.from('*.py filter=x\xff\n', 'latin1'));
  for (const extra of [
    Buffer.from(`[filter "x\xff"]\n\tclean = "${command.replaceAll("'", "'")}"\n`, 'latin1'),
    `[hook "h"]\n\tevent = post-index-change\n\tcommand = "${command}"\n`,
    '[include]\n\tpath = //host.invalid/share/x\n',
  ]) {
    await fs.writeFile(file, Buffer.concat([clean, Buffer.from(extra)]));
    await fs.utimes(path.join(work, 'core.py'), new Date(), new Date(Date.now() + 5000));
    for (const result of await both()) assert.equal(result.isError, true, String(extra));
    assert.equal(await exists(mark), false, String(extra));
  }
});
