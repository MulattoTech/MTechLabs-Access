// SPDX-License-Identifier: MIT
// AI-Change: 2027-01-01-dc-updater (Anthropic / Claude; self-reported)
// The updater's decisions, without side effects: which version, what changed in it, and what is in the way.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const PACKAGE = '@wonderwhy-er/desktop-commander';
const VERSION = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export const isVersion = value => typeof value === 'string' && value.length <= 64 && VERSION.test(value);

/** Semver order, test builds (1.2.3-alpha.1) before their release. */
export function compareVersions(a, b) {
  const [left, right] = [a, b].map(value => {
    const match = VERSION.exec(value);
    if (!match) throw new Error(`Not a version: ${value}`);
    return { numbers: match.slice(1, 4).map(Number), pre: match[4]?.split('.') ?? null };
  });
  for (let i = 0; i < 3; i += 1) if (left.numbers[i] !== right.numbers[i]) return left.numbers[i] - right.numbers[i];
  if (!left.pre || !right.pre) return (left.pre ? -1 : 0) + (right.pre ? 1 : 0);
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i += 1) {
    const [x, y] = [left.pre[i], right.pre[i]];
    if (x === y) continue;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const [nx, ny] = [x, y].map(part => /^\d+$/.test(part));
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** The newest release, and the newest test build if one is ahead of that release. `packument` is npm's own document. */
export function chooseVersions(packument) {
  const usable = Object.entries(packument?.versions ?? {})
    .filter(([version, entry]) => isVersion(version) && !entry?.deprecated).map(([version]) => version);
  const release = packument?.['dist-tags']?.latest;
  if (!usable.includes(release) || release.includes('-')) throw new Error('npm did not name a usable newest release.');
  const test = usable.filter(version => version.includes('-') && compareVersions(version, release) > 0).sort(compareVersions).at(-1) ?? null;
  return { release, test };
}

/** What a client would notice between two tools/list answers. */
export function compareTools(before, after) {
  const old = new Map(before.map(tool => [tool.name, tool])), now = new Map(after.map(tool => [tool.name, tool]));
  const shared = [...now.keys()].filter(name => old.has(name));
  return {
    added: [...now.keys()].filter(name => !old.has(name)),
    removed: [...old.keys()].filter(name => !now.has(name)),
    options: shared.filter(name => !isDeepStrictEqual(old.get(name).inputSchema, now.get(name).inputSchema)),
    texts: shared.filter(name => old.get(name).description !== now.get(name).description),
  };
}

const sha256 = text => createHash('sha256').update(text).digest('hex');
/** Tools whose short text was written for another upstream text. They fall back to the maker's words by themselves. */
export function outdatedShortTexts(tools, texts) {
  return Object.keys(texts).filter(name => {
    const tool = tools.find(item => item.name === name);
    return tool && sha256(tool.description ?? '') !== texts[name][0];
  });
}

/**
 * The maker can switch the monthly call counter on from its own server (flag local_usage_gate). In 0.3.9 it only
 * counts. `before` and `after` map file to hash for the code that reads the flag.
 */
export function judgeUsageGate({ mode, before, after }) {
  if (!Object.keys(after).length) return { stop: null, note: null };
  const changed = !isDeepStrictEqual(before, after);
  if (changed && !['off', 'shadow'].includes(mode)) {
    return { note: null, stop: mode === null
      ? 'This version changed the maker\'s monthly call counter, and I could not read whether the maker has it set to block calls.'
      : `This version changed the maker's monthly call counter, and the maker has it set to "${mode}", so it may limit your calls.` };
  }
  return { stop: null, note: changed ? `The maker's monthly call counter changed. It is set to "${mode}" today, which only counts.`
    : mode === 'off' || mode === 'shadow' || mode === null ? null : `The maker now has its monthly call counter set to "${mode}". Your version already has that code.` };
}

const PASSIVE = /^(conhost|OpenConsole)\.exe$/i;
/** Programs started through the given processes. `own` and everything above it is the updater itself. */
export function workUnder(processes, roots, { own, ignore = () => false } = {}) {
  const byId = new Map(processes.map(item => [item.pid, item]));
  const skip = new Set();
  for (let item = byId.get(own); item && !skip.has(item.pid); item = byId.get(item.parent)) skip.add(item.pid);
  const found = [], queue = [...roots], seen = new Set(roots);
  while (queue.length) {
    const parent = byId.get(queue.shift());
    if (!parent) continue;
    for (const child of processes) {
      // A process number can be used again: a real child is never older than its parent.
      if (child.parent !== parent.pid || seen.has(child.pid) || child.started < parent.started) continue;
      seen.add(child.pid); queue.push(child.pid);
      if (!skip.has(child.pid) && !PASSIVE.test(child.name) && !ignore(child)) found.push(child);
    }
  }
  return found;
}

/**
 * The safety guard of an MJobs trial. It may live under MTerm-CLI, so a switch could end it. guard.ps1 waits for minutes between
 * two short looks (watch.py --guard, without a folder), so the script itself counts, from any folder and however it was started.
 */
export const trialGuards = processes => processes.filter(item => /(^|[\s"'\\/])(guard\.ps1\b|watch\.py\b[^\r\n]*--guard\b)/i.test(item.command ?? ''));
export const GUARD_MESSAGE = 'An MJobs trial is running, and its safety guard could stop with this switch. Nothing was switched. Try again when the trial is over.';

/** manager.json for another copy. Every other setting, shortToolTexts included, stays as it is. */
export const retarget = (config, copy) => ({ ...config, serverPath: copy.entry, serverPackageJsonPath: copy.packageJson });

/** The start script of Remote Desktop Commander for another copy. Only its $Entry line changes. */
export function retargetStartScript(text, entry) {
  if (/['\r\n]/.test(entry)) throw new Error('Unusable path.');
  const lines = text.match(/^\$Entry = '[^'\r\n]+'/gm) ?? [];
  if (lines.length !== 1) throw new Error('The start script of Remote Desktop Commander does not look as expected.');
  return text.replace(lines[0], () => `$Entry = '${entry}'`);
}
export const startScriptEntry = text => /^\$Entry = '([^'\r\n]+)'/m.exec(text)?.[1] ?? null;
