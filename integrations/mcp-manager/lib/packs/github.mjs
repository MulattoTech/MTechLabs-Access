// SPDX-License-Identifier: MIT
// GraphQL reads shared by the github and pr-review packs. One request replaces a chain of gh calls.
import { ghJson, repoName, PackError, cut, ago } from './pack.mjs';

export async function graphql(query, variables) {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(variables))
    args.push(typeof value === 'number' ? '-F' : '-f', `${key}=${value}`);
  const body = await ghJson(args);
  if (!body.data) throw new PackError('GitHub returned no data.');
  return body.data;
}
/** A link can lead to another repository, which the owner may not have listed. */
export const sameRepository = (nodes, repo) =>
  nodes.filter((n) => n.repository?.nameWithOwner?.toLowerCase() === repo.toLowerCase());
export const split = (repo) => {
  const [owner, name] = repoName(repo).split('/');
  return { owner, name };
};

const BAD = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'ERROR']);
const GOOD = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/** The newest result of each check, by name. */
function latestChecks(commit) {
  const latest = new Map();
  for (const c of commit?.statusCheckRollup?.contexts.nodes ?? []) {
    const name = c.name ?? c.context;
    const old = latest.get(name);
    if (!old || (c.databaseId ?? 0) >= (old.databaseId ?? 0)) latest.set(name, c);
  }
  return latest;
}
/** Failed checks that are Actions jobs, whose logs can be read. */
export const failedJobs = (commit) =>
  [...latestChecks(commit)]
    .filter(([, c]) => c.databaseId && ['FAILURE', 'TIMED_OUT'].includes(c.conclusion))
    .map(([name, c]) => ({ id: c.databaseId, name }));

/** "11 ok, 1 failed: Python / unit (job 162…)". Failures and required pending checks are always named. */
export function checks(commit) {
  const rollup = commit?.statusCheckRollup;
  if (!rollup) return 'checks: none';
  const latest = latestChecks(commit);
  const failed = [];
  const waiting = [];
  let ok = 0;
  let cancelled = 0;
  for (const [name, c] of latest) {
    const state = c.conclusion ?? c.state ?? c.status;
    if (BAD.has(state)) failed.push(name + (c.databaseId ? ` (job ${c.databaseId})` : ''));
    else if (GOOD.has(state)) ok++;
    else if (state === 'CANCELLED') cancelled++;
    else waiting.push(name);
  }
  const more = rollup.contexts.totalCount - rollup.contexts.nodes.length;
  return [
    `checks: ${ok} ok`,
    failed.length && `${failed.length} FAILED: ${failed.join(', ')}`,
    waiting.length &&
      `${waiting.length} waiting: ${waiting.slice(0, 2).join(', ')}${waiting.length > 2 ? ', …' : ''}`,
    cancelled && `${cancelled} cancelled`,
    more > 0 && `${more} not read`,
  ]
    .filter(Boolean)
    .join('; ');
}

// Reviewers here often answer in a comment, so a verdict is a GO / NO-GO style word near the top of a comment or review.
const VERDICT =
  /\b(NO[- ]GO|HOLD|BLOCK(?:ED|ING)?|REQUEST(?:ED)? CHANGES|CHANGES[_ ]REQUESTED|NEEDS[- ]CHANGES|APPROVED?|GO|LGTM)\b/;
export function verdict(item, head) {
  const top = (item.body ?? '').slice(0, 700);
  const formal = { APPROVED: 'APPROVED', CHANGES_REQUESTED: 'CHANGES REQUESTED' }[item.state];
  const title = top.split('\n').find((l) => l.trim()) ?? '';
  const word =
    formal ??
    VERDICT.exec(title)?.[1] ??
    /verdict\W{0,12}(NO[- ]GO|GO|HOLD|BLOCK\w*|APPROVED?)/i.exec(top)?.[1];
  if (!word) return undefined;
  const sha = item.commit?.oid ?? (/\b[0-9a-f]{40}\b/.exec(top) ?? /\b[0-9a-f]{8,12}\b/.exec(top))?.[0];
  const current = sha ? head.startsWith(sha.slice(0, 8)) : undefined;
  return {
    word: word.toUpperCase(),
    sha,
    current,
    positive: /^(GO|APPROVED?|LGTM)$/i.test(word),
    by: item.author?.login ?? 'unknown',
    at: item.createdAt ?? item.submittedAt,
    id: item.databaseId,
    comment: item.createdAt !== undefined,
    body: item.body ?? '',
  };
}
export const verdictLine = (v) =>
  `${v.word} by ${v.by} ${ago(v.at)} ago on ${v.sha ? v.sha.slice(0, 8) : 'unstated commit'}` +
  (v.current === false ? ' (OLD HEAD)' : v.current ? ' (current head)' : '');

export const pullLine = (p, queue) => {
  const q = queue?.get(p.number);
  return [
    `#${p.number} ${p.state === 'OPEN' ? (p.isDraft ? 'draft' : 'open') : p.state.toLowerCase()}`,
    p.state === 'OPEN' && p.mergeable !== 'MERGEABLE' && p.mergeable.toLowerCase(),
    p.state === 'OPEN' && p.mergeStateStatus !== 'CLEAN' && p.mergeStateStatus.toLowerCase(),
    p.reviewDecision && p.reviewDecision.toLowerCase(),
    q && `queue #${q.position} ${q.state.toLowerCase()}`,
    p.autoMergeRequest && 'auto-merge on',
    p.labels?.nodes.length && `[${cut(p.labels.nodes.map((l) => cut(l.name, 28)).join(', '), 90)}]`,
    `head ${p.headRefOid.slice(0, 8)}`,
    cut(p.title, 90),
  ]
    .filter(Boolean)
    .join(' | ');
};

/** The sentences in which a pull request's own description says that reviewers approved or refused it. */
export const claimed = (body) =>
  body
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .filter((l) => /\b(?:NO-GO|GO|APPROVED|LGTM)\b/.test(l) && /review|verdict/i.test(l))
    .slice(-2)
    .join(' ');
