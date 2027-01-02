// SPDX-License-Identifier: MIT
import { serve, gh, Budget, PackError, cut, kb } from './pack.mjs';
import { graphql, sameRepository, split, checks, failedJobs, verdict, verdictLine, claimed, pullLine } from './github.mjs';
import { failedLogs, renderLogs } from './logs.mjs';
import { parseDiff, rank, testNames, sections } from './diff.mjs';

const CONTEXTS = `statusCheckRollup{state contexts(first:100){totalCount nodes{__typename
 ... on CheckRun{name conclusion status databaseId} ... on StatusContext{context state}}}}`;

async function load(a) {
  const { owner, name } = split(a.repo);
  const data = await graphql(
    `query($owner:String!,$name:String!,$pr:Int!){repository(owner:$owner,name:$name){pullRequest(number:$pr){
      number title state isDraft mergeable mergeStateStatus reviewDecision headRefOid headRefName baseRefName baseRefOid
      additions deletions changedFiles body autoMergeRequest{enabledAt} labels(first:10){nodes{name}}
      commits(last:1){totalCount nodes{commit{${CONTEXTS}}}}
      closingIssuesReferences(first:5){nodes{number title state body repository{nameWithOwner}}}
      comments(last:40){totalCount nodes{databaseId author{login} createdAt body}}
      reviews(last:30){nodes{databaseId author{login} submittedAt state body commit{oid}}}
      reviewThreads(first:60){totalCount nodes{isResolved isOutdated path line comments(first:4){nodes{author{login} body}}}}
    }}}`,
    { owner, name, pr: a.pr },
  );
  const p = data.repository?.pullRequest;
  if (!p) throw new PackError(`PR #${a.pr} not found in ${a.repo}.`);
  p.closingIssuesReferences.nodes = sameRepository(p.closingIssuesReferences.nodes, a.repo);
  return p;
}

/** "Refs #12" does not close an issue, so GitHub's own link list misses it. */
async function linked(a, p) {
  const known = p.closingIssuesReferences.nodes;
  if (known.length) return known;
  const numbers = [
    ...new Set(
      [
        ...`${p.title}\n${p.body}`.matchAll(
          /\b(?:refs?|closes?|fix(?:es)?|resolves?|part of|issue)\s+#(\d+)/gi,
        ),
      ].map((m) => Number(m[1])),
    ),
  ].slice(0, 2);
  if (!numbers.length) return [];
  const { owner, name } = split(a.repo);
  const fields = numbers.map(
    (n) => `i${n}:issueOrPullRequest(number:${n}){... on Issue{number title state body}}`,
  );
  const data = await graphql(
    `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${fields.join(' ')}}}`,
    { owner, name },
  );
  return Object.values(data.repository).filter((i) => i?.number);
}

const ISSUE = /accept|criteria|problem|scope|expected|reproduc|requirement|goal|steps/i;
const BODY =
  /what|why|change|summary|scope|approach|design|limit|risk|not[ _]run|remaining|gap|follow|breaking|migration/i;

/** Full commit ids cost about 25 tokens each, and the head's own is in the second line. Eight digits still name a commit. */
const short = (text) => text.replace(/\b([0-9a-f]{8})[0-9a-f]{32}\b/g, '$1');

const WHY = /verdict|block|finding|fail|defect|required|must|fix|issue|concern|problem|risk/i;
const ABOUT = /^\W*(reviewer|review type|session|dispatch|configured model)\b.*:/i;
/** What a refusal asks for: its verdict and findings first, not how the review was done. */
function reasons(body, room) {
  const parts = sections(short(body.replace(/<!--[\s\S]*?-->/g, '')))
    .map((s) => ({
      ...s,
      text: s.text
        .split('\n')
        .filter((l) => l.trim() && !ABOUT.test(l))
        .join('\n'),
    }))
    .filter((s) => s.text);
  const wanted = parts.filter((s) => WHY.test(s.title));
  const chosen = wanted.length
    ? wanted.sort((a, b) => /verdict/i.test(b.title) - /verdict/i.test(a.title))
    : parts;
  const whole = chosen.map((s) => (s.title ? `[${s.title}]\n` : '') + s.text).join('\n');
  return { text: cut(whole, room), left: whole.length > room || chosen.length < parts.length };
}

/** The failing tests of the head, so that a review needs no second call for them. Never holds the review up for long. */
async function failing(repo, commit, sha) {
  const jobs = failedJobs(commit).slice(0, 4);
  if (!jobs.length) return '';
  const budget = new Budget(3000);
  await renderLogs(budget, await failedLogs(repo, jobs, 15000), {}, { repo, sha });
  return budget.toString();
}

function trimmed(budget, text, wanted, room) {
  const parts = sections(text);
  const skipped = [];
  let used = 0;
  for (const s of parts) {
    const useful = !s.title || wanted.test(s.title);
    if (!useful || used >= room) {
      if (s.text.trim()) skipped.push(`${s.title || 'rest'} (${kb(s.text.length)})`);
      continue;
    }
    const body = s.text
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\n{2,}/g, '\n')
      .trim();
    if (!body && !s.title) continue;
    const allowed = Math.max(200, room - used);
    budget.add((s.title ? `[${s.title}]\n` : '') + cut(body, allowed));
    if (body.length > allowed) skipped.push(`rest of ${s.title || 'intro'} (${kb(body.length - allowed)})`);
    used += Math.min(body.length, allowed);
  }
  if (skipped.length) budget.add(`[not shown: ${cut(skipped.join(', '), 500)}]`);
}

async function bundle(a) {
  const budget = new Budget(a.max ?? 20000);
  const diffText = gh(
    [
      'api',
      `repos/${split(a.repo).owner}/${split(a.repo).name}/pulls/${a.pr}`,
      '-H',
      'Accept: application/vnd.github.diff',
    ],
    { okCodes: [0] },
  ).catch((e) => e);
  if (a.files?.length) {
    const raw = await diffText;
    if (raw instanceof Error) throw raw;
    return onlyFiles(budget, parseDiff(raw), a.files, a.from ?? 0);
  }
  const p = await load(a);
  const commit = p.commits.nodes[0]?.commit;
  const [issues, raw, tests] = await Promise.all([
    linked(a, p),
    diffText,
    failing(a.repo, commit, p.headRefOid),
  ]);
  budget.add(pullLine(p));
  budget.add(
    `${p.headRefName} -> ${p.baseRefName} ${p.baseRefOid.slice(0, 8)}; ${p.changedFiles} files +${p.additions} -${p.deletions}; ${p.commits.totalCount} commits; head ${p.headRefOid}`,
  );
  budget.add(checks(commit));
  if (tests) budget.add(`\n## Why checks fail on this head\n${tests}`);

  const verdicts = [...p.comments.nodes, ...p.reviews.nodes]
    .map((c) => verdict(c, p.headRefOid))
    .filter(Boolean)
    .sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
  budget.add(`\n## Earlier verdicts (${verdicts.length})`);
  const said = verdicts.length ? '' : cut(claimed(short(p.body ?? '')), 400);
  if (said) budget.add(`none posted on the pull request. Its description claims: "${said}"`);
  let partly = 0;
  for (const v of verdicts.slice(0, 6)) {
    budget.add(`${verdictLine(v)}, ${v.comment ? 'comment' : 'review'} ${v.id}`);
    // A refusal carries the work still to do. An approval matters for its commit, and the newest one for its conditions.
    if (v.positive) {
      if (v === verdicts[0] && v.current !== false) budget.add(cut(reasons(v.body, 600).text, 600));
      continue;
    }
    const why = reasons(v.body, v.current === false ? 600 : 1800);
    budget.add(why.text);
    if (why.left) partly++;
  }
  if (partly)
    budget.add(
      `[${partly} shortened; whole: gh api repos/${a.repo}/issues/comments/ID --jq .body, or pulls/${a.pr}/reviews/ID]`,
    );
  const other =
    p.comments.nodes.length -
    p.comments.nodes.filter((c) => verdicts.some((v) => v.id === c.databaseId)).length;
  if (other) budget.add(`[${other} other comment(s) not shown]`);
  const open = p.reviewThreads.nodes.filter((t) => !t.isResolved);
  if (open.length) {
    budget.add(`\n## Unresolved threads (${open.length})`);
    for (const t of open.slice(0, 15))
      budget.add(
        `${t.path}:${t.line ?? '?'}${t.isOutdated ? ' (outdated)' : ''}\n` +
          t.comments.nodes
            .map((c) => `  ${c.author?.login}: ${cut(short(c.body).replace(/\s+/g, ' '), 500)}`)
            .join('\n'),
      );
    if (open.length > 15) budget.note(`[${open.length - 15} more unresolved threads]`);
  }
  const closes = new Set(p.closingIssuesReferences.nodes.map((i) => i.number));
  for (const i of issues) {
    // Only mentioned, and done already: its criteria are not this review's.
    if (i.state === 'CLOSED' && !closes.has(i.number)) {
      budget.add(`\n[mentions issue #${i.number}, closed: ${i.title}]`);
      continue;
    }
    budget.add(`\n## Issue #${i.number} ${i.state.toLowerCase()}: ${i.title}`);
    trimmed(budget, short(i.body ?? ''), ISSUE, 2500);
  }
  budget.add('\n## PR description');
  trimmed(budget, short(p.body ?? ''), BODY, 1500);
  if (raw instanceof Error) {
    budget.note(
      `\nDiff unavailable from GitHub: ${raw.message} Use git diff ${p.baseRefName}...${p.headRefOid.slice(0, 12)}.`,
    );
    return budget.toString();
  }
  showDiff(budget, parseDiff(raw));
  return budget.toString();
}

function showDiff(budget, files) {
  const order = rank(files);
  budget.add(`\n## Files`);
  for (const f of order) budget.add(`${f.path} +${f.added} -${f.removed}${f.note ? ` ${f.note}` : ''}`);
  budget.add(`\n## Diff`);
  const later = [];
  for (const f of order) {
    if (f.kind === 'source' && budget.left > 400) {
      if (budget.add(f.text)) continue;
      // Show as many whole hunks as fit and say where to go on.
      let shown = 0;
      budget.add(f.header);
      for (const h of f.hunks) {
        if (h.length > budget.left - 400) break;
        budget.add(h);
        shown++;
      }
      const defs = f.defs.slice(shown).flat();
      later.push(
        `${f.path} (${shown} of ${f.hunks.length} hunks shown)` +
          (defs.length ? ` adds name:line ${cut(defs.join(' '), 1500)}` : ''),
      );
      continue;
    }
    if (f.kind === 'test') {
      const names = testNames(f);
      later.push(`${f.path} ${names.length ? `adds: ${cut(names.join(', '), 400)}` : '(test)'}`);
    } else later.push(`${f.path} (${f.kind})`);
  }
  if (later.length)
    budget.note(
      `\n## NOT SHOWN. Read these in a checkout of the head, or call this tool again with files:[PATH] beside repo and pr\n${cut(later.join('\n'), 5000)}`,
    );
}

function onlyFiles(budget, files, wanted, from) {
  for (const w of wanted) {
    const f = files.find((x) => x.path === w) ?? files.find((x) => x.path.endsWith(w));
    if (!f) {
      budget.note(`${w}: not in this PR`);
      continue;
    }
    budget.add(f.header);
    const lines = f.text.split('\n').slice(1);
    let i = from;
    while (i < lines.length && budget.add(lines[i])) i++;
    if (i < lines.length) {
      budget.note(
        `[${f.path}: ${lines.length - i} more diff lines; ask with files:["${f.path}"], from:${i}]`,
      );
      const rest = wanted.slice(wanted.indexOf(w) + 1);
      if (rest.length) budget.note(`[not reached: ${rest.join(', ')}]`);
      break;
    }
  }
  return budget.toString();
}

await serve({ bundle });
