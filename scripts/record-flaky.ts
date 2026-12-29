// `pnpm flaky` lists the open issues about flaky tests. In CI, `--record
// <folder>` writes down what the reporters have left there. Uses `gh api`.
// Recording never fails: it must not keep a pull request or a deployment.
import { spawn } from 'node:child_process';
import { appendFileSync, globSync, readFileSync } from 'node:fs';
import { type Action, decide, type FlakyIssue, rank, type RetriedTest } from './flaky.ts';

const repository = `repos/${process.env.GITHUB_REPOSITORY ?? '{owner}/{repo}'}`;

function github(path: string, method = 'GET', body?: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const args = ['api', '-X', method, `${repository}/${path}`, ...(body ? ['--input', '-'] : [])];
    const child = spawn('gh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (errors += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`gh api ${method} ${path} failed: ${errors.trim()}`));
      else resolve(output ? JSON.parse(output) : null);
    });
    child.stdin.end(body ? JSON.stringify(body) : '');
  });
}

async function everything<T>(path: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const separator = path.includes('?') ? '&' : '?';
    const items = (await github(`${path}${separator}per_page=100&page=${page}`)) as T[];
    all.push(...items);
    if (items.length < 100) return all;
  }
}

interface GitHubIssue {
  number: number;
  title: string;
  state: 'open' | 'closed';
  body: string | null;
  labels: { name: string }[];
  pull_request?: object;
}

const flakyIssues = async (state: 'open' | 'all') =>
  (await everything<GitHubIssue>(`issues?labels=flaky&state=${state}`)).filter(
    (issue) => !issue.pull_request,
  );

async function carryOut(action: Action): Promise<void> {
  switch (action.kind) {
    case 'open': {
      const { title, body, labels, record } = action;
      const { number } = (await github('issues', 'POST', { title, body, labels })) as GitHubIssue;
      await github(`issues/${number}/comments`, 'POST', { body: record });
      return;
    }
    case 'reopen':
      await github(`issues/${action.issue}`, 'PATCH', { state: 'open' });
      return;
    case 'comment':
      await github(`issues/${action.issue}/comments`, 'POST', { body: action.body });
      return;
    case 'triage-again':
      await github(`issues/${action.issue}/labels`, 'POST', { labels: ['needs-triage'] });
      await github(`issues/${action.issue}/labels/ready-for-agent`, 'DELETE');
  }
}

const warn = (error: unknown) =>
  console.log(`::warning title=Flaky tests::${String(error).replaceAll('\n', ' ')}`);

async function record(folder: string): Promise<void> {
  const tests = globSync('**/*.json', { cwd: folder }).flatMap(
    (file) => JSON.parse(readFileSync(`${folder}/${file}`, 'utf8')) as RetriedTest[],
  );
  console.log(`${tests.length} tests have failed at least once.`);
  if (tests.length === 0) return;
  const { GITHUB_REPOSITORY, GITHUB_RUN_ID, BRANCH, COMMIT, GITHUB_STEP_SUMMARY } = process.env;
  const run = {
    url: `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
    branch: BRANCH ?? '',
    commit: COMMIT ?? '',
  };
  const issues: FlakyIssue[] = (await flakyIssues('all')).map((issue) => ({
    ...issue,
    body: issue.body ?? '',
    labels: issue.labels.map(({ name }) => name),
  }));
  const { actions, summary } = decide(tests, run, issues);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
  // In order, because an issue is opened again before the comment.
  for (const action of actions) await carryOut(action).catch(warn);
}

async function list(): Promise<void> {
  const issues = await Promise.all(
    (await flakyIssues('open')).map(async ({ number, title }) => ({
      number,
      title,
      comments: await everything<{ created_at: string; body: string }>(`issues/${number}/comments`),
    })),
  );
  if (issues.length === 0) console.log('No open issues about flaky tests.');
  for (const { number, title, recent, failed, total } of rank(issues, new Date())) {
    console.log(
      `#${number} ${title}\n  last 14 days: ${recent}, ${failed} of them also failed the retry; in all: ${total}`,
    );
  }
}

const [option, folder] = process.argv.slice(2);
if (option === '--record' && folder) await record(folder).catch(warn);
else if (option === undefined) await list();
else {
  console.error('Usage: node scripts/record-flaky.ts [--record <folder>]');
  process.exitCode = 1;
}
