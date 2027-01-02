// SPDX-License-Identifier: MIT
import { serve, Budget, PackError, ago, cut } from './pack.mjs';
import { graphql, sameRepository, split, checks, verdict, verdictLine, pullLine } from './github.mjs';

const CONTEXTS = `statusCheckRollup{state contexts(first:100){totalCount nodes{__typename
 ... on CheckRun{name conclusion status databaseId} ... on StatusContext{context state}}}}`;
const PULL = `number title state isDraft mergeable mergeStateStatus reviewDecision headRefOid updatedAt mergedAt
 autoMergeRequest{enabledAt} labels(first:10){nodes{name}}
 timelineItems(itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT],last:1){nodes{... on RemovedFromMergeQueueEvent{createdAt reason}}}
 reviewThreads(first:50){totalCount nodes{isResolved}}
 commits(last:1){nodes{commit{${CONTEXTS}}}}
 comments(last:15){nodes{databaseId author{login} createdAt body}}
 reviews(last:10){nodes{databaseId author{login} submittedAt state body commit{oid}}}`;
const QUEUE = `mergeQueue{entries(first:30){totalCount nodes{position state enqueuedAt
 pullRequest{number title} headCommit{oid ${CONTEXTS}}}}}`;

// issueState: a PR's state has another type, and GraphQL refuses two types under one name.
const ISSUE = `number title issueState:state stateReason updatedAt body labels(first:10){nodes{name}} assignees(first:5){nodes{login}}
 comments(last:8){totalCount nodes{author{login} createdAt body}}
 closedByPullRequestsReferences(first:5,includeClosedPrs:true){nodes{number state repository{nameWithOwner}}}
 timelineItems(itemTypes:[CROSS_REFERENCED_EVENT],last:15){nodes{... on CrossReferencedEvent{source{... on PullRequest{number state title repository{nameWithOwner}}}}}}
 closedBy:timelineItems(itemTypes:[CLOSED_EVENT],last:1){nodes{... on ClosedEvent{createdAt closer{__typename ... on PullRequest{number pullState:state repository{nameWithOwner}}
 ... on Commit{oid associatedPullRequests(first:1){nodes{number state repository{nameWithOwner}}}}}}}}`;

/** Drops the linked pull requests of other repositories before anything is printed. */
function onlyOwn(issue, repo) {
  issue.closedByPullRequestsReferences.nodes = sameRepository(issue.closedByPullRequestsReferences.nodes, repo);
  issue.timelineItems.nodes = issue.timelineItems.nodes.filter(
    (t) => t.source && sameRepository([t.source], repo).length,
  );
  issue.closedBy.nodes = issue.closedBy.nodes.filter((event) => {
    const closer = event.closer;
    if (closer?.associatedPullRequests)
      closer.associatedPullRequests.nodes = sameRepository(closer.associatedPullRequests.nodes, repo);
    return closer?.__typename !== 'PullRequest' || sameRepository([closer], repo).length;
  });
}

/** An issue the way a worker needs it: the text it has to meet, who is on it, and what was said last. */
function issueLines(i, budget, room) {
  const labels = i.labels.nodes.map((l) => l.name).join(', ');
  const people = i.assignees.nodes.map((a) => a.login).join(', ');
  const reason =
    i.stateReason && i.issueState !== 'OPEN' ? ` (${i.stateReason.toLowerCase().replace(/_/g, ' ')})` : '';
  budget.add(
    `issue #${i.number} ${i.issueState.toLowerCase()}${reason} | ${cut(i.title, 140)}${labels ? ` | [${cut(labels, 140)}]` : ''}${people ? ` | assigned ${people}` : ''} | updated ${ago(i.updatedAt)} ago`,
  );
  const seen = new Map();
  const closing = i.issueState === 'OPEN' ? undefined : i.closedBy?.nodes[0]?.closer;
  const closer =
    closing?.__typename === 'PullRequest'
      ? { number: closing.number, state: closing.pullState }
      : closing?.associatedPullRequests?.nodes[0];
  if (closer) seen.set(closer.number, `#${closer.number} ${closer.state.toLowerCase()} (closed it)`);
  for (const p of i.closedByPullRequestsReferences.nodes)
    if (!seen.has(p.number)) seen.set(p.number, `#${p.number} ${p.state.toLowerCase()} (closes it)`);
  const sure = seen.size;
  for (const t of i.timelineItems.nodes)
    if (t.source?.number && !seen.has(t.source.number))
      seen.set(t.source.number, `#${t.source.number} ${t.source.state.toLowerCase()}`);
  // The sure ones first, then the newest that only mention it.
  const all = [...seen.values()];
  const shown = [...all.slice(0, sure), ...all.slice(sure).slice(-5)];
  if (shown.length) budget.add(`  PRs: ${shown.join(', ')}`);
  const tidy = (text) =>
    (text ?? '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\r/g, '')
      .replace(/\n{2,}/g, '\n')
      .trim();
  const body = tidy(i.body);
  const most = Math.max(600, Math.floor(room * 0.65));
  budget.add(body ? cut(body, most) : '(no text)');
  if (body.length > most)
    budget.note(`[${body.length - most} more characters of text; ask for this one alone, or raise max]`);
  const last = i.comments.nodes.slice(-3).reverse();
  for (const c of last) {
    const text = tidy(c.body);
    const each = Math.max(250, Math.floor((room * 0.35) / last.length));
    budget.add(`comment by ${c.author?.login ?? 'unknown'} ${ago(c.createdAt)} ago: ${cut(text, each)}`);
  }
  if (i.comments.totalCount > last.length)
    budget.note(`[${i.comments.totalCount - last.length} older comments]`);
}

/** GitHub keeps calling a commit failed when a check failed once and a newer run of it passed. Say so, or the reader checks again. */
function checkLine(commit) {
  const line = checks(commit);
  const rollup = commit?.statusCheckRollup;
  if (rollup?.state !== 'FAILURE' || / FAILED: /.test(line)) return line;
  const old = new Set(
    rollup.contexts.nodes.filter((c) => c.conclusion === 'FAILURE').map((c) => c.name ?? c.context),
  );
  return old.size
    ? `${line}; GitHub still shows a failed older run of ${[...old].slice(0, 3).join(', ')}`
    : line;
}

/** The newest verdict with its time and its own first line, and the ones before it: enough not to read the comments again. */
function verdictLines(p) {
  const items = [...p.comments.nodes, ...p.reviews.nodes]
    .map((c) => ({ c, v: verdict(c, p.headRefOid) }))
    .filter((x) => x.v)
    .sort((a, b) => Date.parse(b.v.at) - Date.parse(a.v.at));
  if (!items.length) return ['  review: no verdict found in comments or reviews'];
  const { c, v } = items[0];
  const title = (c.body ?? '')
    .split('\n')
    .map((l) => l.replace(/[#*`_]/g, '').trim())
    .find(Boolean);
  const before = items.slice(1, 5).map((x) => `${x.v.word} ${x.v.at.slice(0, 10)}`);
  return [
    `  review: ${verdictLine(v)}, ${v.at.slice(0, 16).replace('T', ' ')} UTC${title ? `: "${cut(title, 130)}"` : ''}`,
    ...(before.length ? [`  earlier verdicts, newest first: ${before.join(', ')}`] : []),
  ];
}

/** PRs and issues by number, in any mix; without numbers the queue and the open PRs. */
async function read(a) {
  const repo = split(a.repo);
  const budget = new Budget(a.max ?? 12000);
  const wanted = a.numbers ?? [];
  // Aliases fetch every PR, the queue and main in one round trip.
  const pulls = wanted.length
    ? wanted
        .map(
          (n) =>
            `p${n}:issueOrPullRequest(number:${Number(n)}){__typename ... on PullRequest{${PULL}} ... on Issue{${ISSUE}}}`,
        )
        .join('\n')
    : `pullRequests(states:OPEN,first:${Math.min(a.limit ?? 30, 50)},orderBy:{field:UPDATED_AT,direction:DESC}){totalCount nodes{
       number title state isDraft mergeable mergeStateStatus reviewDecision headRefOid updatedAt autoMergeRequest{enabledAt}
       labels(first:10){nodes{name}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}`;
  const data = await graphql(
    `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${QUEUE}
      defaultBranchRef{name target{... on Commit{oid committedDate statusCheckRollup{state}}}} ${pulls}}}`,
    repo,
  );
  const r = data.repository;
  if (!r) throw new PackError('Repository not found, or gh has no access to it.');
  const entries = r.mergeQueue?.entries.nodes ?? [];
  const queue = new Map(entries.map((e) => [e.pullRequest.number, e]));
  const main = r.defaultBranchRef;
  if (main)
    budget.add(
      `${main.name} ${main.target.oid.slice(0, 8)} ${ago(main.target.committedDate)} old, CI ${(main.target.statusCheckRollup?.state ?? 'none').toLowerCase()}; merge queue ${r.mergeQueue ? entries.length : 'not in use'}`,
    );
  if (wanted.length) {
    for (const n of wanted) {
      const p = r[`p${n}`];
      if (!p) {
        budget.add(`#${n} not found`);
        continue;
      }
      if (p.__typename === 'Issue') {
        const left = wanted.length - wanted.indexOf(n);
        const part = new Budget(Math.max(900, Math.floor(budget.left / left) - 200));
        onlyOwn(p, a.repo);
        issueLines(p, part, part.left);
        budget.note(part.toString());
        if (budget.left < 900 && left > 1) {
          budget.note(
            `[stopped after #${n}; ask for the rest: ${wanted.slice(wanted.indexOf(n) + 1).join(', ')}]`,
          );
          break;
        }
        continue;
      }
      const merged = p.mergedAt ? ` | merged ${p.mergedAt.slice(0, 16).replace('T', ' ')} UTC` : '';
      const lines = [pullLine(p, queue) + merged];
      const e = queue.get(p.number);
      lines.push('  ' + checkLine(p.commits.nodes[0]?.commit));
      if (e) lines.push('  queue ' + checks(e.headCommit));
      const dropped = p.timelineItems.nodes[0];
      if (dropped && !e && p.state === 'OPEN')
        lines.push(
          `  left the merge queue ${ago(dropped.createdAt)} ago: ${dropped.reason ?? 'no reason given'}`,
        );
      lines.push(...verdictLines(p));
      const open = p.reviewThreads.nodes.filter((t) => !t.isResolved).length;
      if (open) lines.push(`  ${open} unresolved review thread(s)`);
      if (!budget.add(lines.join('\n'))) {
        budget.note(`[stopped before #${n}; ask for fewer PRs]`);
        break;
      }
    }
    return budget.toString();
  }
  for (const e of entries)
    budget.add(
      `queue #${e.position} ${e.state.toLowerCase()} ${ago(e.enqueuedAt)} PR #${e.pullRequest.number}; ${checks(e.headCommit)}`,
    );
  const list = r.pullRequests;
  for (const [i, p] of list.nodes.entries()) {
    const ci = (p.commits.nodes[0]?.commit.statusCheckRollup?.state ?? 'none').toLowerCase();
    if (!budget.add(`${pullLine(p, queue)} | CI ${ci} | ${ago(p.updatedAt)}`)) {
      budget.note(`[${list.nodes.length - i} more read but not shown]`);
      break;
    }
  }
  if (list.totalCount > list.nodes.length)
    budget.note(`[${list.totalCount - list.nodes.length} older open PRs; raise limit, or pass numbers]`);
  return budget.toString();
}

await serve({ read });
