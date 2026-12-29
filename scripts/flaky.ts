// What to do about tests that failed in CI and passed on their retry: which
// issues labelled `flaky` to open, open again or comment on. Decides only;
// record-flaky.ts talks to GitHub. See docs/agents/flaky-tests.md.

/** A test that failed at least once in a run. */
export interface RetriedTest {
  /** `flaky` passed on its retry, `failed` did not. */
  outcome: 'flaky' | 'failed';
  /** File, groups and title. Without the project, so both sizes share an issue. */
  name: string;
  project: string;
  /** All tries together. */
  seconds: number;
  /** `at` is the file and line, or empty. */
  errors: { message: string; at: string }[];
}

export interface Run {
  url: string;
  branch: string;
  commit: string;
}

export interface FlakyIssue {
  number: number;
  state: 'open' | 'closed';
  body: string;
  labels: string[];
}

export type Action =
  | { kind: 'open'; title: string; body: string; labels: string[]; record: string }
  | { kind: 'reopen'; issue: number }
  | { kind: 'comment'; issue: number; body: string }
  /** From `ready-for-agent` back to `needs-triage`. */
  | { kind: 'triage-again'; issue: number };

/** Ties an issue to a test. An issue about several tests has one for each. */
export const testMarker = (name: string): string => `<!-- flaky-test: ${name} -->`;
/** Begins what CI writes, to count it apart from what people write. */
const recordMarker = (outcome: RetriedTest['outcome']) => `<!-- flaky-record: ${outcome} -->`;

function short(text: string): string {
  const lines = text.split('\n').slice(0, 30);
  return lines.join('\n').slice(0, 1500);
}

function codeBlock(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([ticks]) => ticks.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

function describeRecord(tests: RetriedTest[], outcome: RetriedTest['outcome'], run: Run): string {
  // Each cut by itself, so that a long one hides no line and no other error.
  const errors = tests
    .flatMap((test) => test.errors)
    .slice(0, 5)
    .map(({ message, at }) => (at ? `${short(message)}\n  at ${at}` : short(message)));
  return [
    recordMarker(outcome),
    outcome === 'flaky' ? 'CI 遇到一次：重試後才通過。' : 'CI 遇到一次：重試後仍失敗。',
    [
      `- CI：${run.url}`,
      `- 分支：\`${run.branch}\``,
      `- commit：${run.commit}`,
      ...tests.map((test) => `- ${test.project}：${test.seconds.toFixed(1)} 秒（含重試）`),
    ].join('\n'),
    codeBlock(errors.join('\n\n')),
  ].join('\n\n');
}

/** The issue about a test: an open one first, then the oldest. */
const issueAbout = (name: string, issues: FlakyIssue[]): FlakyIssue | undefined =>
  issues
    .filter((issue) => issue.body.includes(testMarker(name)))
    .toSorted(
      (a, b) => Number(b.state === 'open') - Number(a.state === 'open') || a.number - b.number,
    )[0];

/** `summary` is Markdown for the page of the run, and empty when there is nothing to say. */
export function decide(
  tests: RetriedTest[],
  run: Run,
  issues: FlakyIssue[],
): { actions: Action[]; summary: string } {
  const actions: Action[] = [];
  const lines: string[] = [];
  for (const outcome of ['flaky', 'failed'] as const) {
    const byName = Map.groupBy(
      tests.filter((test) => test.outcome === outcome),
      (test) => test.name,
    );
    for (const [name, group] of byName) {
      const known = issueAbout(name, issues);
      const record = describeRecord(group, outcome, run);
      if (outcome === 'failed') {
        // Without an issue it is most likely broken, and the run says so itself.
        if (!known) continue;
        actions.push({ kind: 'comment', issue: known.number, body: record });
        lines.push(`- \`${name}\`：重試後仍失敗，以前就不穩，見 #${known.number}`);
        continue;
      }
      lines.push(`- \`${name}\`：重試後才通過${known ? `，見 #${known.number}` : ''}`);
      if (!known) {
        actions.push({
          kind: 'open',
          title: `不穩的測試：${name}`.slice(0, 250),
          body: [
            testMarker(name),
            `\`${name}\` 在 CI 第一次失敗，重試後才通過。每次發生都會在下面留言。`,
            '怎麼處理見 `docs/agents/flaky-tests.md`。',
          ].join('\n\n'),
          labels: ['needs-triage', 'flaky'],
          record,
        });
        continue;
      }
      if (known.state === 'closed') actions.push({ kind: 'reopen', issue: known.number });
      actions.push({ kind: 'comment', issue: known.number, body: record });
      if (known.state === 'closed' && known.labels.includes('ready-for-agent')) {
        actions.push({ kind: 'triage-again', issue: known.number });
      }
    }
  }
  return { actions, summary: lines.length ? `## 不穩的測試\n\n${lines.join('\n')}\n` : '' };
}

interface Listed {
  number: number;
  title: string;
  comments: { created_at: string; body: string }[];
}

/**
 * Counts the runs that CI has recorded, most often in the last 14 days first.
 * Starting the failed jobs of a run again records the same results again.
 */
export function rank(issues: Listed[], now: Date) {
  const since = now.getTime() - 14 * 24 * 60 * 60 * 1000;
  return issues
    .map(({ number, title, comments }) => {
      const byRun = new Map(
        comments
          .filter(({ body }) => body.startsWith('<!-- flaky-record: '))
          .map((comment) => [/\/runs\/\d+/.exec(comment.body)?.[0], comment]),
      );
      const records = [...byRun.values()];
      const recent = records.filter(({ created_at }) => Date.parse(created_at) >= since);
      const failed = recent.filter(({ body }) => body.startsWith(recordMarker('failed')));
      return {
        number,
        title,
        recent: recent.length,
        failed: failed.length,
        total: records.length,
      };
    })
    .toSorted((a, b) => b.recent - a.recent || b.total - a.total);
}
