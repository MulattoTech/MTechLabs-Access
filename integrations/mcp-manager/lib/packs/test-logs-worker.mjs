// SPDX-License-Identifier: MIT
import fs from 'node:fs/promises';
import path from 'node:path';
import { serve, api, repoName, Budget, PackError, ago } from './pack.mjs';
import { failedLogs, render, renderLogs } from './logs.mjs';

async function jobsOfRun(repo, run) {
  const data = await api(`repos/${repo}/actions/runs/${run}/jobs?per_page=100&filter=latest`);
  return data.jobs.filter((j) => ['failure', 'timed_out'].includes(j.conclusion));
}

/** A PR can fail on its own head or later in the merge queue. The newest failing run of each is reported. */
async function jobsOfPull(repo, pr) {
  const [pull, queued] = await Promise.all([
    api(`repos/${repo}/pulls/${pr}`),
    api(`repos/${repo}/actions/runs?event=merge_group&per_page=100`),
  ]);
  const own = await api(`repos/${repo}/actions/runs?head_sha=${pull.head.sha}&per_page=100`);
  const latest = new Map();
  for (const r of own.workflow_runs) {
    const key = r.workflow_id;
    if (!latest.has(key) || r.run_number > latest.get(key).run_number) latest.set(key, r);
  }
  const queue = queued.workflow_runs.find((r) => r.head_branch?.includes(`/pr-${pr}-`));
  const notes = [];
  const runs = [...latest.values()].filter((r) => ['failure', 'timed_out'].includes(r.conclusion));
  const pending = [...latest.values()].filter((r) => r.status !== 'completed').length;
  if (pending) notes.push(`${pending} workflow(s) still running on head ${pull.head.sha.slice(0, 8)}.`);
  if (queue) {
    notes.push(
      `Latest merge-queue run ${queue.id}: ${queue.conclusion ?? queue.status}, ${ago(queue.created_at)} ago.`,
    );
    if (queue.conclusion === 'failure' && !runs.some((r) => r.id === queue.id)) runs.push(queue);
  }
  const jobs = (await Promise.all(runs.slice(0, 6).map((r) => jobsOfRun(repo, r.id)))).flat();
  return { jobs, notes };
}

async function failures(a) {
  const budget = new Budget(a.max ?? 12000);
  if (a.path) {
    if (!path.isAbsolute(a.path)) throw new PackError('path must be absolute.');
    const stat = await fs.stat(a.path).catch(() => undefined);
    if (!stat?.isFile()) throw new PackError('No file at path.');
    if (stat.size > 64 << 20) throw new PackError('Log is larger than 64 MB.');
    render(budget, `LOG ${path.basename(a.path)}`, await fs.readFile(a.path, 'utf8'), a);
    return budget.toString();
  }
  const repo = repoName(a.repo);
  let jobs;
  let notes = [];
  if (a.job) jobs = [{ id: a.job, name: 'job' }];
  else if (a.run) jobs = await jobsOfRun(repo, a.run);
  else if (a.pr) ({ jobs, notes } = await jobsOfPull(repo, a.pr));
  else throw new PackError('Give one of pr, run, job or path.');
  for (const n of notes) budget.add(n);
  if (!jobs.length) return budget.toString() + '\nNo failed jobs.';
  await renderLogs(budget, await failedLogs(repo, jobs.slice(0, 12)), a, { repo });
  if (jobs.length > 12) budget.note(`[${jobs.length - 12} more failed jobs not read]`);
  return budget.toString();
}

await serve({ failures });
