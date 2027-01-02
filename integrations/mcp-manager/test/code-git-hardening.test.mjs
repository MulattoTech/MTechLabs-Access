// A repository's own settings can name programs for git to run. The code tools must start none of them.
// Every planted program appends to a marker file, so "it ran" is visible even when the tool also fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture } from './helpers.mjs';
import { codeOperation } from '../providers/code.mjs';

const run = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const exists = file => fs.access(file).then(() => true, () => false);
const slashes = file => file.replace(/\\/g, '/');

async function setup(t) {
  const f = await fixture(t);
  const base = await fs.realpath(f.directory);
  const repo = path.join(base, 'repo');
  await fs.mkdir(repo);
  run(repo, 'init', '-q', '-b', 'main', '--template=');
  run(repo, 'config', 'user.email', 'test@example.invalid');
  run(repo, 'config', 'user.name', 'Test User');
  run(repo, 'config', 'core.autocrlf', 'false');
  await fs.writeFile(path.join(repo, 'index.mjs'), 'export const answer = 42;\n');
  run(repo, 'add', 'index.mjs');
  run(repo, 'commit', '-q', '-m', 'init');
  const marker = path.join(base, 'marker');
  const command = `echo ran >> '${slashes(marker)}'`;
  const call = (name, args = {}, directory = repo) => codeOperation(name, args, directory, f.config);
  const change = () => fs.writeFile(path.join(repo, 'index.mjs'), 'export const answer = 84000;\n');
  return { ...f, base, repo, marker, command, call, change, ran: () => exists(marker) };
}

// Each read tool, and the test command that only asks git.
const READS = [
  ['mterm_repo_inspect'],
  ['mterm_code_diagnostics'],
  ['mterm_code_review_diff'],
  ['mterm_code_symbols', { query: 'answer' }],
  ['mterm_code_references', { symbol: 'answer' }],
  ['mterm_test_run', { command: 'git-diff-check' }],
];

async function patchFor(s) {
  await s.change();
  const patch = run(s.repo, 'diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--');
  run(s.repo, 'checkout', '-q', '--', 'index.mjs');
  await fs.rm(s.marker, { force: true });
  return { patch, expectedHead: run(s.repo, 'rev-parse', 'HEAD').trim(), apply: true };
}

test('a committed folder that looks like a bare repository is refused and runs nothing', async t => {
  const s = await setup(t);
  const trap = path.join(s.repo, 'docs');
  await fs.mkdir(path.join(trap, 'objects'), { recursive: true });
  await fs.mkdir(path.join(trap, 'refs', 'heads'), { recursive: true });
  await fs.writeFile(path.join(trap, 'HEAD'), 'ref: refs/heads/main\n');
  await fs.writeFile(path.join(trap, 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n' +
    `\tworktree = .\n\tfsmonitor = "${s.command}; false"\n`);
  for (const [name, args] of READS) {
    await assert.rejects(s.call(name, args, trap), /not_a_git_repository/, name);
    assert.equal(await s.ran(), false, name);
  }
});

const routes = {
  'core.fsmonitor': async s => { run(s.repo, 'config', 'core.fsmonitor', `${s.command}; false`); },
  'filter clean': async s => {
    await fs.mkdir(path.join(s.repo, '.git', 'info'), { recursive: true });
    await fs.writeFile(path.join(s.repo, '.git', 'info', 'attributes'), '*.mjs filter=trap\n');
    run(s.repo, 'config', 'filter.trap.clean', `${s.command}; cat`);
    run(s.repo, 'config', 'filter.trap.smudge', `${s.command}; cat`);
    run(s.repo, 'config', 'filter.trap.required', 'true');
  },
  'filter process': async s => {
    await fs.mkdir(path.join(s.repo, '.git', 'info'), { recursive: true });
    await fs.writeFile(path.join(s.repo, '.git', 'info', 'attributes'), '*.mjs filter=Trap.Dotted\n');
    run(s.repo, 'config', 'filter.Trap.Dotted.process', s.command);
  },
  'hooks': async s => {
    const hooks = path.join(s.repo, '.git', 'hooks');
    await fs.mkdir(hooks, { recursive: true });
    for (const name of ['post-checkout', 'post-index-change', 'reference-transaction']) {
      await fs.writeFile(path.join(hooks, name), `#!/bin/sh\n${s.command}\n`, { mode: 0o755 });
    }
  },
  'diff.external': async s => { run(s.repo, 'config', 'diff.external', `${s.command}; true`); },
  'diff textconv': async s => {
    await fs.mkdir(path.join(s.repo, '.git', 'info'), { recursive: true });
    await fs.writeFile(path.join(s.repo, '.git', 'info', 'attributes'), '*.mjs diff=trap\n');
    run(s.repo, 'config', 'diff.trap.textconv', `${s.command}; cat`);
  },
};

for (const [route, plant] of Object.entries(routes)) {
  test(`${route} from .git/config is not run by a read tool`, async t => {
    const s = await setup(t);
    await plant(s);
    await s.change();
    await fs.rm(s.marker, { force: true });
    for (const [name, args] of READS) {
      await s.call(name, args);
      assert.equal(await s.ran(), false, name);
    }
  });

  test(`${route} from .git/config is not run by a writing tool`, async t => {
    const s = await setup(t);
    await plant(s);
    const patch = await patchFor(s);
    const applied = await s.call('mterm_patch_apply_checked', patch);
    assert.equal(applied.applied, true, JSON.stringify(applied));
    assert.equal(await s.ran(), false, 'mterm_patch_apply_checked');
    const created = await s.call('mterm_git_worktree_create', { name: 'trial' });
    assert.equal(created.created, true, created.output);
    assert.equal(await s.ran(), false, 'mterm_git_worktree_create');
  });
}

test('a filter that appears only inside the new worktree is not run', async t => {
  const s = await setup(t);
  const extra = path.join(s.base, 'repo', '.git', 'extra');
  await fs.writeFile(extra, `[filter "late"]\n\tsmudge = "${s.command}; cat"\n`);
  run(s.repo, 'config', 'includeIf.onbranch:mterm/**.path', slashes(extra));
  await fs.mkdir(path.join(s.repo, '.git', 'info'), { recursive: true });
  await fs.writeFile(path.join(s.repo, '.git', 'info', 'attributes'), '*.mjs filter=late\n');
  const created = await s.call('mterm_git_worktree_create', { name: 'late' });
  assert.equal(created.created, true, created.output);
  assert.equal(await s.ran(), false);
  assert.equal(await fs.readFile(path.join(created.destination, 'index.mjs'), 'utf8'), 'export const answer = 42;\n');
});

test('a submodule with its own filter is not entered, whatever .gitmodules asks for', async t => {
  const s = await setup(t);
  const source = path.join(s.base, 'source');
  await fs.mkdir(source);
  run(source, 'init', '-q', '-b', 'main', '--template=');
  await fs.writeFile(path.join(source, 'data.txt'), 'one\n');
  run(source, 'add', 'data.txt');
  run(source, '-c', 'user.name=Test User', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'init');
  run(s.repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', slashes(source), 'sub');
  run(s.repo, 'config', '-f', '.gitmodules', 'submodule.sub.ignore', 'none');
  run(s.repo, 'add', '.gitmodules', 'sub');
  run(s.repo, 'commit', '-q', '-m', 'submodule');
  const modules = path.join(s.repo, '.git', 'modules', 'sub');
  await fs.mkdir(path.join(modules, 'info'), { recursive: true });
  await fs.writeFile(path.join(modules, 'info', 'attributes'), '*.txt filter=deep\n');
  run(path.join(s.repo, 'sub'), 'config', 'filter.deep.clean', `${s.command}; cat`);
  // Same length as the checked-out file (whatever its line endings), so git has to read it through the filter.
  const data = path.join(s.repo, 'sub', 'data.txt');
  await fs.writeFile(data, (await fs.readFile(data, 'utf8')).replace('one', 'two'));
  await fs.rm(s.marker, { force: true });
  for (const [name, args] of READS) {
    await s.call(name, args);
    assert.equal(await s.ran(), false, name);
  }
});

test('a partial clone does not start a transport to fetch a missing object', async t => {
  const s = await setup(t);
  const blob = run(s.repo, 'rev-parse', 'HEAD:index.mjs').trim();
  await fs.rm(path.join(s.repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  run(s.repo, 'config', 'core.repositoryformatversion', '1');
  run(s.repo, 'config', 'extensions.partialClone', 'origin');
  run(s.repo, 'config', 'remote.origin.promisor', 'true');
  run(s.repo, 'config', 'remote.origin.url', `ext::sh -c echo% ran% >>% '${slashes(s.marker)}'`);
  run(s.repo, 'config', 'protocol.ext.allow', 'always');
  await s.change();
  await s.call('mterm_code_review_diff');
  assert.equal(await s.ran(), false);
});

test('a filter the owner set up outside the repository still applies, and the repository cannot replace it', async t => {
  const s = await setup(t);
  const owner = path.join(s.base, 'owner-marker');
  const global = path.join(s.base, 'gitconfig');
  await fs.writeFile(global, `[filter "own"]\n\tsmudge = "echo ran >> '${slashes(owner)}'; cat"\n\tclean = cat\n`);
  const previous = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = global;
  t.after(() => { if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = previous; });
  await fs.mkdir(path.join(s.repo, '.git', 'info'), { recursive: true });
  await fs.writeFile(path.join(s.repo, '.git', 'info', 'attributes'), '*.mjs filter=own\n');
  run(s.repo, 'config', 'filter.own.smudge', `${s.command}; cat`);
  const created = await s.call('mterm_git_worktree_create', { name: 'owned' });
  assert.equal(created.created, true, created.output);
  assert.equal(await s.ran(), false, 'the repository replacement ran');
  assert.equal(await exists(owner), true, 'the owner filter did not run');
});

test('git-diff-check does not start a git.exe lying in the repository', { skip: process.platform !== 'win32' }, async t => {
  // With this set, Windows itself skips the current folder; the gateway cannot count on that.
  const previous = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  t.after(() => { if (previous !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = previous; });
  const s = await setup(t);
  await fs.copyFile(process.execPath, path.join(s.repo, 'git.exe'));
  const result = await s.call('mterm_test_run', { command: 'git-diff-check' });
  assert.equal(result.ok, true, result.output);
});
