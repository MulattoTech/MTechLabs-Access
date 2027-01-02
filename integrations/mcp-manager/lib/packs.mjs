// MTerm-CLI's read-only tool packs inside the gateway, with a finder for the ones left out of the tool list.
// Off unless the configuration says packs.enabled. Each call runs one short-lived worker from ./packs.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'packs');
export const FINDER = 'mterm_find_tool';

const manifest = id => JSON.parse(readFileSync(path.join(HERE, id + '-pack.json'), 'utf8'));
function define(name, id, toolName, { shown, needs, words, description, drop = [] }) {
  const tool = manifest(id).tools.find(item => item.name === toolName);
  const properties = Object.fromEntries(Object.entries(tool.inputSchema.properties).filter(([key]) => !drop.includes(key)));
  return { name, id, toolName, shown, needs, words, timeoutMs: tool.timeoutMs,
    description: description ?? tool.description, inputSchema: { ...tool.inputSchema, properties } };
}

// needs: "roots" reads checkouts on this PC, "repos" reads GitHub with the owner's gh sign-in.
let packs;
// Read on first use, so a gateway with the setting off never opens them.
const allPacks = () => packs ??= [
  define('code_read', 'code', 'read', { shown: true, needs: 'roots',
    words: [/\b(code|source|function|class|method|definition|defined)\b/i, /\b(files?|grep|search|where|read)\b/i] }),
  define('code_impact', 'code', 'impact', { shown: false, needs: 'roots',
    words: [/\b(impact|break|affects?|affected|importers?)\b/i, /\btests? (to|should)\b|\bchange\b/i] }),
  define('github_read', 'github', 'read', { shown: true, needs: 'repos',
    words: [/\b(issues?|prs?|pull requests?|github)\b/i, /\b(state|verdict|queue|merge[d]?|comments?|says?|open)\b/i] }),
  define('pr_review', 'pr-review', 'bundle', { shown: false, needs: 'repos',
    words: [/\breview(s|ed|ing)?\b/i, /\breview(s|ed|ing)?\b/i, /\b(prs?|pull requests?|diff)\b/i] }),
  define('ci_failures', 'test-logs', 'failures', { shown: false, needs: 'repos', drop: ['path'],
    description: 'Why CI failed: each failing test with its assertion, location and nearby code, nothing else. Give repo (owner/name) with pr (head and merge queue), run or job. test + full=true shows one failure whole.',
    words: [/\b(fail(s|ed|ing|ures?)?|red|broke|broken|flaky)\b/i, /\b(ci|checks?|logs?|workflow|job|run)\b/i] }),
];
export const PACK_TOOL_NAMES = new Set(['code_read', 'code_impact', 'github_read', 'pr_review', 'ci_failures', FINDER]);
export const isPackTool = name => PACK_TOOL_NAMES.has(name);
export const packsEnabled = config => config?.packs?.enabled === true;

const available = config => !packsEnabled(config) ? [] :
  allPacks().filter(pack => (config.packs[pack.needs] ?? []).length > 0);

const listed = tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false } });

const finderTool = hidden => listed({
  name: FINDER,
  description: `Finds and runs the MTerm tools that are not listed: ${hidden.map(pack => pack.name).join(', ') || 'none'}. q says the job in words and returns the fitting tool with its inputs; then pass tool and args to run it. Read only.`,
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    q: { type: 'string', maxLength: 4000 }, tool: { type: 'string', maxLength: 128 }, args: { type: 'object' } } },
});

/** What the pack setting adds to the tool list. */
export function packTools(config) {
  const have = available(config);
  if (!have.length) return [];
  return [...have.filter(pack => pack.shown).map(listed), finderTool(have.filter(pack => !pack.shown))];
}

const clip = (items, max) => {
  const text = items.join(', ');
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
};

/** The note a client gets on connect. Some show only its first 85 characters, so those say what the packs are for. */
export function packInstructions(config) {
  const have = available(config);
  if (!have.length) return undefined;
  const has = name => have.some(pack => pack.name === name);
  const code = has('code_read'), github = has('github_read');
  const first = code && github ? 'Read code, GitHub issues, PRs and CI failures in one call each, instead of many.'
    : code ? 'Read and search code in local checkouts, several things in one call.'
      : 'Read GitHub issues, PRs, reviews and CI failures, one call instead of many.';
  const lines = [first];
  if (code) lines.push(`code_read: files, line ranges, definitions with their users, and text searches in a checkout under ${clip(config.packs.roots, 300)}. Put everything you want next into one call.`);
  if (github) lines.push(`github_read: issues and pull requests by number, with checks and the newest review verdict, in ${clip(config.packs.repos, 300)}.`);
  const hidden = have.filter(pack => !pack.shown).map(pack => ({
    pr_review: 'pr_review (everything to review a PR)', ci_failures: 'ci_failures (why CI failed)',
    code_impact: 'code_impact (what a change can break)' })[pack.name]);
  lines.push(`${FINDER}: say the job in words to get ${hidden.join(', ')} and run it. All of these only read.`);
  return lines.join('\n');
}

const answer = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });
class Refused extends Error {}

const within = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

// A checkout can name programs for git to run. These settings, passed in the environment, reach every git that
// the gateway or a worker starts, submodules included, and outrank what the checkout says.
const LOCKED = [
  ['safe.bareRepository', 'explicit'], // A committed folder that looks like a repository is not one.
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['diff.autoRefreshIndex', 'false'], // A lookup does not write the index.
  ['diff.ignoreSubmodules', 'all'], // Nor does it start git inside submodules, which have settings of their own.
  ['protocol.allow', 'never'],
  ['core.unsetenvvars', ''], // Git for Windows would otherwise drop these settings for the programs it starts.
];
function gitEnvironment(filters = []) {
  const env = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' };
  const settings = [...LOCKED, ...filters.flatMap(name => [
    [`filter.${name}.clean`, ''], [`filter.${name}.smudge`, ''], [`filter.${name}.process`, ''], [`filter.${name}.required`, 'false'],
  ])];
  settings.forEach(([key, value], index) => { env['GIT_CONFIG_KEY_' + index] = key; env['GIT_CONFIG_VALUE_' + index] = value; });
  env.GIT_CONFIG_COUNT = String(settings.length);
  return env;
}

// The answer is decoded once and strictly: a name read wrongly would be overridden wrongly.
const git = (args) => new Promise((resolve, reject) => {
  execFile('git', args, { timeout: 10000, windowsHide: true, encoding: 'buffer', env: gitEnvironment() }, (error, stdout) => {
    if (error) return reject(error);
    try { resolve(new TextDecoder('utf-8', { fatal: true }).decode(stdout)); }
    catch { reject(refusedSettings()); }
  });
});
const refusedSettings = () => new Refused('This checkout has git settings the packs will not work with.');
const network = folder => /^[\\/]{2}/.test(folder);

// Any git command opens an included file, and opening a network path offers the user's sign-in to that host. So the
// checkout's own settings are read alone first, without following anything.
async function refuseNetworkIncludes(folder) {
  let at = folder, pointer = null;
  while (!await fs.stat(path.join(at, '.git')).catch(() => null)) {
    if (path.dirname(at) === at) return;
    at = path.dirname(at);
  }
  let directory = path.join(at, '.git');
  pointer = await fs.readFile(directory, 'utf8').catch(() => null);
  if (pointer !== null) directory = path.resolve(at, pointer.replace(/^gitdir:\s*/, '').trim());
  if (network(directory)) throw refusedSettings();
  const common = await fs.readFile(path.join(directory, 'commondir'), 'utf8').catch(() => null);
  const shared = common === null ? directory : path.resolve(directory, common.trim());
  if (network(shared)) throw refusedSettings();
  for (const file of [path.join(shared, 'config'), path.join(directory, 'config.worktree')]) {
    if (!await fs.stat(file).catch(() => null)) continue;
    const entries = (await git(['config', '--file', file, '--no-includes', '-z', '--list'])).split('\0');
    for (const entry of entries) {
      const [key, ...value] = entry.split('\n');
      if (/^include(if)?\..*path$/i.test(key) && network(value.join('\n'))) throw refusedSettings();
    }
  }
}

/**
 * The folder and the whole checkout around it must be inside a listed folder. A path is compared as text before
 * anything opens it: opening a network path offers the user's sign-in to that host and can stall the gateway.
 */
async function checkDirectory(roots, dir) {
  const refused = () => new Refused(`dir must be an absolute path to a checkout under ${clip(roots, 300)}.`);
  const resolved = (await Promise.all(roots.map(root => fs.realpath(root).catch(() => null)))).filter(Boolean);
  const listed = [...roots.map(root => path.resolve(root)), ...resolved];
  const realInside = async folder => {
    if (!path.isAbsolute(folder) || network(folder) || !listed.some(root => within(root, path.resolve(folder)))) throw refused();
    const real = await fs.realpath(folder).catch(() => { throw refused(); });
    if (!resolved.some(root => within(root, real))) throw refused();
    return real;
  };
  const real = await realInside(dir);
  await refuseNetworkIncludes(real);
  let top;
  try { top = (await git(['-C', real, 'rev-parse', '--show-toplevel'])).trim(); }
  catch (error) { throw error instanceof Refused ? error : new Refused('dir is not inside a git checkout.'); }
  const checkout = await realInside(path.resolve(top));
  // Reading the settings starts nothing. A filter is a program git runs on a file's content, so each is blanked.
  const fields = (await git(['-C', checkout, 'config', '--show-scope', '--name-only', '-z', '--list'])).split('\0');
  const keys = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const scope = fields[index], key = fields[index + 1];
    // A hook named in the checkout's settings cannot be switched off like a hook file.
    if (scope !== 'system' && scope !== 'global' && scope !== 'command' && key.startsWith('hook.')) throw refusedSettings();
    if (key.startsWith('filter.')) keys.push(key);
  }
  const filters = [...new Set(keys.map(key => key.slice('filter.'.length, key.lastIndexOf('.'))))];
  return { dir: real, filters };
}

function checkRepository(repos, repo) {
  const wanted = String(repo ?? '').toLowerCase();
  const [owner, name] = wanted.split('/');
  const ok = /^[a-z0-9_.-]{1,100}\/[a-z0-9_.-]{1,100}$/.test(wanted) && !/^\.\.?$/.test(name) &&
    repos.some(entry => [wanted, owner + '/*'].includes(entry.toLowerCase()));
  if (!ok) throw new Refused(`repo must be one of ${clip(repos, 300)}.`);
}

/** The workers trust their host to have checked the input, as MTerm-CLI does. */
function checkValue(value, schema, name) {
  const fail = () => { throw new Refused(`${name} does not match the tool's inputs.`); };
  if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity)) fail();
  } else if (schema.type === 'integer') {
    if (!Number.isInteger(value) || value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) fail();
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') fail();
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) fail();
    value.forEach(item => checkValue(item, schema.items, name));
  } else fail();
}
function checkArguments(schema, args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Refused('Arguments must be an object.');
  for (const key of schema.required ?? []) if (args[key] === undefined) throw new Refused(`${key} is required.`);
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Refused(`${key.slice(0, 40)} is not an input of this tool.`);
    checkValue(value, schema.properties[key], key);
  }
}

/** The worker and whatever it started: on Windows a git.exe wrapper outlives a kill of its parent alone. */
function killTree(child) {
  return new Promise(done => {
    if (process.platform !== 'win32') {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      return done();
    }
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    execFile(taskkill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 10000 }, () => { child.kill(); done(); });
  });
}

/** One request on stdin, one answer on stdout, and the worker ends. Its stderr is not forwarded. */
function runWorker(worker, request, { nodePath, timeoutMs, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(nodePath, [path.join(HERE, worker)], {
      cwd: HERE, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'ignore'],
    });
    let stdout = '', stopped = false;
    const stop = message => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      void killTree(child).then(() => reject(new Refused(message)));
    };
    const timer = setTimeout(() => stop('The pack took too long. Ask for less.'), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.length > 1 << 18) stop('The pack tool failed.');
    });
    child.on('error', () => stop('The pack tool failed.'));
    child.on('close', code => {
      if (stopped) return;
      clearTimeout(timer);
      try {
        if (code !== 0) throw new Error('worker_failed');
        resolve(JSON.parse(stdout).result.text.join(''));
      } catch { reject(new Refused('The pack tool failed.')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(request) + '\n');
  });
}

async function runPack(config, pack, args, { run, timeoutMs }) {
  checkArguments(pack.inputSchema, args);
  let filters = [], passed = args;
  if (pack.needs === 'roots') {
    const checked = await checkDirectory(config.packs.roots, args.dir);
    filters = checked.filters;
    passed = { ...args, dir: checked.dir };
  } else checkRepository(config.packs.repos, args.repo);
  const text = await run(pack.id + '-worker.mjs',
    { protocol: 'mterm-pack-stdio/1', id: randomUUID(), pack: pack.id, version: manifest(pack.id).version, tool: pack.toolName, arguments: passed },
    { nodePath: config.nodePath, timeoutMs: timeoutMs ?? pack.timeoutMs, env: gitEnvironment(filters) });
  return answer(text, text.startsWith('ERROR: '));
}

const signature = schema => '{' + Object.entries(schema.properties).map(([key, value]) =>
  `${key}${(schema.required ?? []).includes(key) ? '' : '?'}: ${value.type === 'array' ? `[${value.items.type}]` : value.type}`).join(', ') + '}';

function find(have, q) {
  const scored = have.map(pack => ({ pack, score: pack.words.filter(word => word.test(q)).length }))
    .filter(item => item.score > 0).sort((a, b) => b.score - a.score);
  const best = scored.filter(item => item.score >= scored[0].score - 1).slice(0, 3);
  if (!best.length) return `No pack fits that. Use your other tools. Packs here: ${have.map(pack => pack.name).join(', ')}.`;
  return best.map(({ pack }) => pack.shown
    ? `${pack.name} (already in your tool list: call it there)`
    : `${pack.name}: ${pack.description}\n  args ${signature(pack.inputSchema)}`).join('\n') +
    (best.some(({ pack }) => !pack.shown) ? `\nRun one with tool and args on ${FINDER}.` : '');
}

// Agents pass a name the way their own app writes it, with a server in front or dashes for underscores.
const plain = name => String(name).replace(/^mcp__.+?__/, '').replace(/-/g, '_').toLowerCase();

export async function executePackTool(config, name, args = {}, { run = runWorker, timeoutMs } = {}) {
  try {
    const have = available(config);
    const byName = wanted => {
      const pack = have.find(item => item.name === plain(wanted));
      if (!pack) throw new Refused(`No pack tool is called that. Packs here: ${have.map(item => item.name).join(', ')}.`);
      return pack;
    };
    if (name !== FINDER) return await runPack(config, byName(name), args, { run, timeoutMs });
    const { q = '', tool = '', args: inner = {}, ...extra } = args ?? {};
    if (Object.keys(extra).length || typeof q !== 'string' || q.length > 4000 || typeof tool !== 'string' || tool.length > 128) {
      throw new Refused('The finder takes q, or tool and args.');
    }
    if (tool) return await runPack(config, byName(tool), inner, { run, timeoutMs });
    if (!q.trim()) throw new Refused('Give q (the job in words), or tool and args.');
    return answer(find(have, q));
  } catch (error) {
    return answer(error instanceof Refused ? error.message : 'The pack tool failed.', true);
  }
}
