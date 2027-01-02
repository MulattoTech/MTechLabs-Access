import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { runCommand } from '../lib/command-runner.mjs';

// A repository can name programs for git to run. These settings travel in the environment, so they reach every
// git started here and outrank what the repository says.
const LOCKED = [
  ['safe.bareRepository', 'explicit'], // A committed folder that looks like a repository is not one.
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['submodule.recurse', 'false'],
  ['protocol.allow', 'never'],
  ['core.unsetenvvars', ''], // Git for Windows would otherwise drop these settings for the programs it starts.
  ['diff.autoRefreshIndex', 'false'], // A read does not write the index.
  ['core.protectNTFS', 'true'],
  ['core.protectHFS', 'true'],
];
// Settings that run a program and cannot be switched off one by one, so the repository is refused.
const REFUSED = /^(hook\.|lfs\.extension\.|lfs\.customtransfer\.|lfs\.(.*\.)?standalonetransferagent$)/i;
const refused = () => new Error('repository_config_not_allowed');
// A diff names no external program and does not start git inside a submodule, which has settings of its own.
// These are flags because diff.external and .gitmodules would outrank a setting.
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty'];

function gitEnvironment(extra = []) {
  const env = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  const settings = [...LOCKED, ...extra];
  settings.forEach(([key, value], index) => { env['GIT_CONFIG_KEY_' + index] = key; env['GIT_CONFIG_VALUE_' + index] = value; });
  env.GIT_CONFIG_COUNT = String(settings.length);
  return env;
}

// No working directory is given to git: Windows would look there for git.exe first.
function runGit(repo, args, env, options = {}) {
  return runCommand('git', ['-C', repo, ...args], { timeoutMs: 15000, maxOutput: 24000, ...options, env });
}

/** Git's answer as bytes decoded once and strictly: a name read wrongly would be overridden wrongly. */
function readConfig(args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { timeout: 10000, windowsHide: true, encoding: 'buffer', maxBuffer: 1 << 20, env: gitEnvironment() },
      (error, stdout) => {
        if (error && !(error.code === 1 && !stdout.length)) return reject(new Error('git_config_unreadable'));
        try { resolve(new TextDecoder('utf-8', { fatal: true }).decode(stdout).split('\0')); }
        catch { reject(refused()); }
      });
  });
}

// An include of a network path is opened by any git command, and opening it offers the user's sign-in to that host.
// So the repository's own files are read alone first, without following anything.
async function refuseNetworkIncludes(repo) {
  let gitDirectory = path.join(repo, '.git');
  const pointer = await fs.readFile(gitDirectory, 'utf8').catch(() => null);
  if (pointer !== null) gitDirectory = path.resolve(repo, pointer.replace(/^gitdir:\s*/, '').trim());
  if (/^[\\/]{2}/.test(gitDirectory)) throw refused();
  const common = await fs.readFile(path.join(gitDirectory, 'commondir'), 'utf8').catch(() => null);
  const commonDirectory = common === null ? gitDirectory : path.resolve(gitDirectory, common.trim());
  if (/^[\\/]{2}/.test(commonDirectory)) throw refused();
  for (const file of [path.join(commonDirectory, 'config'), path.join(gitDirectory, 'config.worktree')]) {
    if (!await fs.stat(file).catch(() => null)) continue;
    const entries = await readConfig(['config', '--file', file, '--no-includes', '-z', '--list']);
    for (const entry of entries) {
      const [key, ...value] = entry.split('\n');
      if (/^include(if)?\..*path$/i.test(key) && /^[\\/]{2}/.test(value.join('\n'))) throw refused();
    }
  }
}

// A filter is a program git runs on a file's content. One defined by the repository is replaced with what the
// computer's owner set up under the same name (Git LFS, for one), or with nothing.
async function filterOverrides(repo) {
  const fields = await readConfig(['-C', repo, 'config', '--show-scope', '-z', '--list']);
  const owner = new Map(), planted = new Set();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const scope = fields[index], [key, ...value] = fields[index + 1].split('\n');
    if (scope === 'system' || scope === 'global') {
      if (key.startsWith('filter.')) owner.set(key, value.join('\n'));
    } else if (scope !== 'command') {
      if (REFUSED.test(key)) throw refused();
      if (key.startsWith('filter.')) planted.add(key);
    }
  }
  const names = new Set([...planted].map(key => key.slice('filter.'.length, key.lastIndexOf('.'))));
  return [...names].flatMap(name => [['clean', ''], ['smudge', ''], ['process', ''], ['required', 'false']]
    .map(([field, none]) => [`filter.${name}.${field}`, none])
    // Git reads an empty process as set, which would switch off the owner's clean and smudge too.
    .filter(([key]) => owner.has(key) || planted.has(key) || !key.endsWith('.process'))
    .map(([key, none]) => [key, owner.get(key) ?? none]));
}

// Returns the only way the tools below run git on this folder.
async function openRepository(repo) {
  await refuseNetworkIncludes(repo);
  const result = await runGit(repo, ['rev-parse', '--show-toplevel'], gitEnvironment(), { maxOutput: 1000 });
  if (!result.ok) throw new Error('not_a_git_repository');
  if (path.resolve(result.output.trim()).toLowerCase() !== path.resolve(repo).toLowerCase()) {
    throw new Error('select_the_repository_root');
  }
  return hardenedGit(repo);
}

async function hardenedGit(repo) {
  const env = gitEnvironment(await filterOverrides(repo));
  return (args, options) => runGit(repo, args, env, options);
}

function summary(result) {
  return { ok: result.ok, exitCode: result.code, output: result.output,
    truncated: result.truncated, timedOut: result.timedOut };
}

async function repoInspect(repo, git) {
  const [branch, head, status, files, manifestRaw] = await Promise.all([
    git(['branch', '--show-current'], { maxOutput: 200 }),
    git(['rev-parse', 'HEAD'], { maxOutput: 100 }),
    git(['status', '--short', '-uno', '--ignore-submodules=dirty'], { maxOutput: 14000 }),
    fs.readdir(repo).then(entries => entries.slice(0, 100)).catch(() => []),
    fs.readFile(path.join(repo, 'package.json'), 'utf8').catch(() => null),
  ]);
  let scripts = {};
  if (typeof manifestRaw === 'string' && manifestRaw.length < 65536) {
    try {
      const parsed = JSON.parse(manifestRaw);
      if (parsed.scripts && typeof parsed.scripts === 'object') {
        scripts = Object.fromEntries(Object.keys(parsed.scripts).slice(0, 50).map(k => [k, '<defined>']));
      }
    } catch { /* repositories without valid JSON package.json are normal */ }
  }
  return { branch: branch.output.trim(), head: head.output.trim(),
    clean: status.ok && !status.output.trim(), modifiedFiles: status.ok ? status.output.split(/\r?\n/).filter(Boolean).slice(0, 200) : [],
    statusTruncated: status.truncated, manifests: files.filter(f =>
      /^(AGENTS\.md|package\.json|pyproject\.toml|go\.mod|Cargo\.toml|.*\.sln|wrangler\.jsonc|requirements\.txt)$/i.test(f)), scripts };
}

async function codeDiagnostics(repo, git, signal) {
  const [diff, changed] = await Promise.all([
    git([...DIFF, '--check', 'HEAD', '--'], { signal, maxOutput: 9000 }),
    git([...DIFF, '--name-only', '-z', 'HEAD', '--'], { signal, maxOutput: 30000 }),
  ]);
  if (!changed.ok) throw new Error('git_diff_failed');
  const rawEntries = changed.output
    .split('\0')
    .flatMap(entry => entry.split(/\r?\n/))
    .map(entry => entry.trim())
    .filter(Boolean)
    .filter(entry => !entry.startsWith('warning:'));
  const uniqueFiles = [...new Set(rawEntries)].filter(f => /\.(mjs|cjs|js)$/.test(f));
  const files = uniqueFiles.slice(0, 25);
  const canonicalRepo = await fs.realpath(repo);
  const syntax = await Promise.all(files.map(async file => {
    const absolute = path.resolve(canonicalRepo, file);
    const relative = path.relative(canonicalRepo, absolute);
    if (relative === '..' || relative.startsWith('..' + path.sep)) {
      return { file, ok: false, error: 'file_resolves_outside_repository_or_is_missing' };
    }
    const canonical = await fs.realpath(absolute).catch(() => null);
    const inside = canonical && path.relative(canonicalRepo, canonical);
    if (!inside || inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) {
      return { file, ok: false, error: 'file_resolves_outside_repository_or_is_missing' };
    }
    const checked = await runCommand(process.execPath, ['--check', canonical], { signal, timeoutMs: 8000, maxOutput: 4000 });
    return { file, ...summary(checked) };
  }));
  return { whitespace: summary(diff), syntax, moreFilesSkipped: uniqueFiles.length > 25,
    note: 'No package scripts, tests or application modules were executed.' };
}

async function reviewDiff(git, args) {
  const base = args.base ?? 'HEAD';
  if (typeof base !== 'string' || !/^[a-zA-Z0-9_./-]{1,80}$/.test(base) || base.startsWith('-') || base.includes('..')) {
    throw new Error('invalid_base_ref');
  }
  const [check, stat, patch] = await Promise.all([
    git([...DIFF, '--check', base, '--'], { maxOutput: 4000 }),
    git([...DIFF, '--stat', base, '--'], { maxOutput: 4000 }),
    git([...DIFF, '--unified=2', base, '--'], { maxOutput: 25000 }),
  ]);
  return { base, whitespace: summary(check), statistics: summary(stat), patch: summary(patch),
    note: 'Review evidence, not an automated claim that the patch is correct or secure.' };
}

async function searchCode(git, args, declarations) {
  const word = declarations ? args.query : args.symbol;
  if (typeof word !== 'string' || !/^[a-zA-Z_$][a-zA-Z0-9_$]{0,79}$/.test(word)) throw new Error('invalid_identifier');
  const pattern = declarations ? `(^|[[:space:]])(export[[:space:]]+)?(async[[:space:]]+)?(function|class|def|interface|type|const|let|var)[[:space:]]+${word}([^a-zA-Z0-9_$]|$)` : word;
  const argsGit = declarations ? ['grep', '--no-textconv', '-n', '-E', '-e', pattern, '--'] : ['grep', '--no-textconv', '-n', '-F', '-e', pattern, '--'];
  const result = await git(argsGit, { timeoutMs: 15000, maxOutput: 18000 });
  if (![0, 1].includes(result.code)) throw new Error('git_search_failed');
  return { identifier: word, matches: result.output.split(/\r?\n/).filter(Boolean).slice(0, 150), truncated: result.truncated };
}

async function runTest(repo, git, args = {}, signal) {
  if (!args || typeof args !== 'object') throw new Error('invalid_test_request');
  const commands = {
    'npm-test': ['npm', ['test']],
    'npm-lint': ['npm', ['run', 'lint', '--if-present']],
    'pytest': ['python', ['-m', 'pytest', '-q']],
    'git-diff-check': null,
  };
  if (!Object.hasOwn(commands, args.command)) throw new Error('unsupported_test_command');
  // The other commands run the project's own code by design, with its normal environment.
  const selected = commands[args.command];
  const limits = { signal, timeoutMs: 60000, maxOutput: 24000 };
  const result = selected ? await runCommand(selected[0], selected[1], { ...limits, cwd: repo })
    : await git([...DIFF, '--check', 'HEAD', '--'], limits);
  return { command: args.command, ...summary(result),
    warning: result.timedOut ? 'The command timed out; descendant processes may require separate inspection.' : undefined };
}

/** Git writes through a junction that stands where a folder was, so each target's real folder is checked. */
async function checkTargets(repo, git, patch) {
  const listed = await git(['apply', '--numstat', '-z', '-'], { stdin: patch, maxOutput: 100000 });
  if (!listed.ok) return; // The check that follows reports why the patch is not usable.
  const root = await fs.realpath(repo);
  for (const entry of listed.output.split('\0').filter(Boolean)) {
    const file = entry.split('\t').slice(2).join('\t');
    if (!file) continue;
    let folder = path.resolve(root, file), real;
    while (!(real = await fs.realpath(folder).catch(() => null))) folder = path.dirname(folder);
    const difference = path.relative(root, real);
    if (difference === '..' || difference.startsWith('..' + path.sep) || path.isAbsolute(difference)) {
      throw new Error('patch_target_outside_repository');
    }
  }
}

async function checkedPatch(repo, git, args) {
  if (typeof args.patch !== 'string' || args.patch.length < 10 || args.patch.length > 20000 ||
      typeof args.expectedHead !== 'string' || !/^[a-f0-9]{40}$/.test(args.expectedHead) ||
      typeof args.apply !== 'boolean') throw new Error('invalid_patch_request');
  const head = await git(['rev-parse', 'HEAD'], { maxOutput: 100 });
  if (!head.ok || head.output.trim() !== args.expectedHead) throw new Error('head_changed_reinspect_before_editing');
  await checkTargets(repo, git, args.patch);
  const check = await git(['apply', '--check', '-'], { stdin: args.patch, maxOutput: 5000 });
  if (!check.ok) return { applied: false, check: summary(check) };
  if (!args.apply) return { applied: false, check: summary(check), dryRun: true };
  const apply = await git(['apply', '-'], { stdin: args.patch, maxOutput: 5000 });
  return { applied: apply.ok, check: summary(check), apply: summary(apply) };
}

async function createWorktree(repo, git, args, config) {
  if (typeof args.name !== 'string' || !/^[a-z][a-z0-9-]{1,39}$/.test(args.name)) throw new Error('invalid_worktree_name');
  const canonical = await fs.realpath(repo);
  const folder = path.basename(canonical).replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 25);
  const digest = createHash('sha256').update(canonical).digest('hex').slice(0, 12);
  const parent = path.join(config.stateDirectory, 'worktrees', folder + '-' + digest);
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const destination = path.join(parent, args.name);
  try { await fs.lstat(destination); throw new Error('worktree_path_exists'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const branch = 'mterm/' + args.name;
  // Checked out in a second step: a conditional include can add filters that exist only inside the new worktree.
  const limits = { timeoutMs: 30000, maxOutput: 4000 };
  let result = await git(['worktree', 'add', '--no-checkout', '-b', branch, destination, 'HEAD'], limits);
  if (result.ok) {
    // Leave no half-made checkout or branch behind, so the same name can be tried again.
    const undo = async () => {
      await git(['worktree', 'remove', '--force', destination], limits);
      await git(['branch', '-D', branch], limits);
    };
    result = await hardenedGit(destination).then(inside => inside(['reset', '--hard', '--quiet'], limits))
      .catch(async error => { await undo(); throw error; });
    if (!result.ok) await undo();
  }
  return { created: result.ok, branch, destination: result.ok ? destination : null, ...summary(result),
    note: 'New worktrees use a separate branch; the original repository was not switched.' };
}

export async function codeOperation(name, args, repo, config, signal) {
  const git = await openRepository(repo);
  switch (name) {
    case 'mterm_repo_inspect': return repoInspect(repo, git);
    case 'mterm_code_diagnostics': return codeDiagnostics(repo, git, signal);
    case 'mterm_code_review_diff': return reviewDiff(git, args);
    case 'mterm_code_symbols': return searchCode(git, args, true);
    case 'mterm_code_references': return searchCode(git, args, false);
    case 'mterm_test_run': return runTest(repo, git, args, signal);
    case 'mterm_patch_apply_checked': return checkedPatch(repo, git, args);
    case 'mterm_git_worktree_create': return createWorktree(repo, git, args, config);
    default: throw new Error('unknown_code_operation');
  }
}

export function isSafeGitRefName(refName) {
  return typeof refName === "string" && /^[a-zA-Z0-9_./-]{1,120}$/.test(refName) && !refName.startsWith("-") && !refName.includes("..");
}

export function isPathInsideRoot(rootDir, targetPath) {
  if (typeof rootDir !== "string" || typeof targetPath !== "string" || !rootDir || !targetPath) return false;
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

export function countNonEmptyLines(text) {
  if (typeof text !== "string" || !text) return 0;
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).length;
}

export function firstLineSummary(text, maxLen = 120) {
  if (typeof text !== "string" || !text.trim()) return "";
  const first = text.split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? "";
  return first.length <= maxLen ? first : first.slice(0, maxLen);
}

export function safeBasename(targetPath) {
  if (typeof targetPath !== "string" || !targetPath.trim()) return "";
  return path.basename(targetPath.trim());
}

export function hasAllowedExtension(filePath, extensions = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".py"]) {
  if (typeof filePath !== "string" || !filePath.trim() || !Array.isArray(extensions)) return false;
  const ext = path.extname(filePath.trim()).toLowerCase();
  return extensions.some(allowed => typeof allowed === "string" && allowed.toLowerCase() === ext);
}

export function normalizePosixRelative(relPath) {
  if (typeof relPath !== "string" || !relPath.trim()) return "";
  return relPath.trim().replace(/\\+/g, "/").replace(/^\.\//, "");
}
