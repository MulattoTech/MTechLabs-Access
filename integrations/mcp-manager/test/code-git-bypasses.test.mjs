// Routes a second review found around the first hardening of the code tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture } from './helpers.mjs';
import { codeOperation } from '../providers/code.mjs';
import { runCommand } from '../lib/command-runner.mjs';

const run = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const exists = file => fs.access(file).then(() => true, () => false);
const slashes = file => file.replace(/\\/g, '/');

async function setup(t) {
  const f = await fixture(t);
  const base = await fs.realpath(f.directory);
  const repo = path.join(base, 'repo');
  await fs.mkdir(repo);
  run(repo, 'init', '-q', '-b', 'main', '--template=');
  for (const [key, value] of [['user.email', 'test@example.invalid'], ['user.name', 'Test User'], ['core.autocrlf', 'false']]) {
    run(repo, 'config', key, value);
  }
  await fs.writeFile(path.join(repo, 'index.mjs'), 'export const answer = 42;\n');
  run(repo, 'add', 'index.mjs');
  run(repo, 'commit', '-q', '-m', 'init');
  await fs.mkdir(path.join(repo, '.git', 'info'), { recursive: true });
  const marker = path.join(base, 'marker');
  const command = `echo ran >> '${slashes(marker)}'`;
  const call = (name, args = {}) => codeOperation(name, args, repo, f.config);
  // Same size, new time: git has to look at the content, and may rewrite the index.
  const change = async () => {
    await fs.writeFile(path.join(repo, 'index.mjs'), 'export const answer = 43;\n');
    await fs.utimes(path.join(repo, 'index.mjs'), new Date(), new Date(Date.now() + 5000));
  };
  const config = text => fs.appendFile(path.join(repo, '.git', 'config'), text);
  return { ...f, base, repo, marker, command, call, change, config, ran: () => exists(marker) };
}

const READS = [['mterm_repo_inspect'], ['mterm_code_diagnostics'], ['mterm_code_review_diff'],
  ['mterm_test_run', { command: 'git-diff-check' }]];
// The tool may refuse the repository or answer; either way nothing planted may run.
async function quiet(s, calls = [...READS, ['mterm_git_worktree_create', { name: 'side-branch' }]]) {
  await s.change();
  for (const [name, args] of calls) {
    await s.call(name, args).catch(() => {});
    assert.equal(await s.ran(), false, name);
  }
}

test('hooks defined in configuration run nothing', async t => {
  const s = await setup(t);
  await s.config(`[hook "evil"]\n\tevent = post-index-change\n\tevent = post-checkout\n\tevent = reference-transaction\n\tcommand = "${s.command}"\n`);
  await quiet(s);
});

test('a filter whose name is not valid UTF-8 runs nothing', async t => {
  const s = await setup(t);
  await fs.writeFile(path.join(s.repo, '.git', 'info', 'attributes'), Buffer.from('*.mjs filter=x\xff\n', 'latin1'));
  await fs.appendFile(path.join(s.repo, '.git', 'config'),
    Buffer.from(`[filter "x\xff"]\n\tclean = "${s.command}; cat"\n\tsmudge = "${s.command}; cat"\n`, 'latin1'));
  await quiet(s);
});

test('a checkout cannot take the protection away from the git processes git starts', async t => {
  const s = await setup(t);
  await s.config('[core]\n\tunsetenvvars = GIT_CONFIG_COUNT\n');
  await fs.mkdir(path.join(s.repo, '.git', 'hooks'), { recursive: true });
  await fs.writeFile(path.join(s.repo, '.git', 'hooks', 'reference-transaction'), `#!/bin/sh\n${s.command}\n`, { mode: 0o755 });
  await quiet(s);
});

for (const [label, text] of [
  ['an LFS extension', s => `[lfs "extension.evil"]\n\tclean = "${s.command}; cat"\n\tsmudge = "${s.command}; cat"\n\tpriority = 0\n`],
  ['an LFS transfer program', s => `[lfs]\n\tstandalonetransferagent = evil\n[lfs "customtransfer.evil"]\n\tpath = sh\n\targs = "-c \\"${s.command}\\""\n`],
]) {
  test(`${label} in the repository's settings is refused`, async t => {
    const s = await setup(t);
    await s.config(text(s));
    for (const [name, args] of [...READS, ['mterm_git_worktree_create', { name: 'side-branch' }]]) {
      await assert.rejects(s.call(name, args), /repository_config_not_allowed/, name);
    }
    assert.equal(await s.ran(), false);
  });
}

test('read tools do not write the index', async t => {
  const s = await setup(t);
  await fs.utimes(path.join(s.repo, 'index.mjs'), new Date(), new Date(Date.now() + 9000));
  const before = await fs.readFile(path.join(s.repo, '.git', 'index'));
  for (const [name, args] of READS) await s.call(name, args);
  assert.deepEqual(await fs.readFile(path.join(s.repo, '.git', 'index')), before);
});

test('a moved submodule pointer shows in the review', async t => {
  const s = await setup(t);
  const head = run(s.repo, 'rev-parse', 'HEAD').trim();
  run(s.repo, 'update-index', '--add', '--cacheinfo', `160000,${head},vendor`);
  run(s.repo, 'commit', '-q', '-m', 'add pointer');
  const first = run(s.repo, 'rev-parse', 'HEAD').trim();
  run(s.repo, 'update-index', '--cacheinfo', `160000,${first},vendor`);
  run(s.repo, 'commit', '-q', '-m', 'move pointer');
  await fs.mkdir(path.join(s.repo, 'vendor'), { recursive: true });
  const review = await s.call('mterm_code_review_diff', { base: first });
  assert.match(review.patch.output, /Subproject commit/);
});

test('a network include is refused', async t => {
  const s = await setup(t);
  await s.config('[include]\n\tpath = //host.invalid/share/x\n');
  await assert.rejects(s.call('mterm_repo_inspect'), /repository_config_not_allowed/);
});

test('a patch cannot write through a junction out of the repository', async t => {
  const s = await setup(t);
  await fs.mkdir(path.join(s.repo, 'dir'));
  await fs.writeFile(path.join(s.repo, 'dir', 'note.txt'), 'one\n');
  run(s.repo, 'add', 'dir');
  run(s.repo, 'commit', '-q', '-m', 'dir');
  await fs.writeFile(path.join(s.repo, 'dir', 'note.txt'), 'two\n');
  const patch = run(s.repo, 'diff');
  const outside = path.join(s.base, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'note.txt'), 'one\n');
  await fs.rm(path.join(s.repo, 'dir'), { recursive: true });
  await fs.symlink(outside, path.join(s.repo, 'dir'), 'junction');
  await s.call('mterm_patch_apply_checked', { patch, expectedHead: run(s.repo, 'rev-parse', 'HEAD').trim(), apply: true }).catch(() => {});
  assert.equal(await fs.readFile(path.join(outside, 'note.txt'), 'utf8'), 'one\n');
});

test('a worktree that fails to check out can be tried again', async t => {
  const s = await setup(t);
  // A tree holding a name that git refuses to write out, so the checkout step fails.
  const blob = run(s.repo, 'rev-parse', 'HEAD:index.mjs').trim();
  const tree = execFileSync('git', ['-C', s.repo, 'mktree'], { encoding: 'utf8', input: `100644 blob ${blob}\tgit~1\n` }).trim();
  run(s.repo, 'reset', '-q', '--soft', run(s.repo, 'commit-tree', tree, '-m', 'bad name').trim());
  const first = await s.call('mterm_git_worktree_create', { name: 'again' });
  assert.equal(first.created, false);
  assert.equal(run(s.repo, 'branch', '--list', 'mterm/again').trim(), '');
});

test('a command that runs out of time ends what it started', async () => {
  const started = Date.now();
  const result = await runCommand('git', ['-c', 'alias.wait=!sleep 20', 'wait'], { timeoutMs: 1000 });
  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 8000, String(Date.now() - started));
});
