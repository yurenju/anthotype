import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide, type FlakyIssue, rank, type RetriedTest, type Run, testMarker } from './flaky.ts';

const NAME = 'web/tests/ui/edit.spec.ts > crop > turns the photo';
const run: Run = {
  url: 'https://github.com/a/b/actions/runs/7',
  branch: 'claude/some-work',
  commit: 'abc1234',
};
const retried = (changes: Partial<RetriedTest> = {}): RetriedTest => ({
  outcome: 'flaky',
  name: NAME,
  project: 'desktop',
  seconds: 5.7,
  errors: [{ message: 'expected 2 to be 3', at: 'web/tests/ui/edit.spec.ts:21' }],
  ...changes,
});
const issue = (changes: Partial<FlakyIssue> = {}): FlakyIssue => ({
  number: 12,
  state: 'open',
  body: `${testMarker(NAME)}\n\nSomething`,
  labels: ['flaky', 'needs-triage'],
  ...changes,
});
const kinds = (actions: { kind: string }[]) => actions.map((action) => action.kind);

test('the first time, a flaky test gets an issue that can be found again', () => {
  const { actions, summary } = decide([retried()], run, []);
  assert.equal(actions.length, 1);
  const [action] = actions;
  assert.ok(action?.kind === 'open');
  assert.match(action.title, /turns the photo/);
  assert.deepEqual(action.labels, ['needs-triage', 'flaky']);
  for (const part of [run.url, run.branch, run.commit, 'desktop', 'expected 2 to be 3', ':21']) {
    assert.ok(action.record.includes(part), `${part} is missing`);
  }
  assert.match(summary, /turns the photo/);
  // The next run finds what this one has opened.
  const next = decide([retried()], run, [issue({ body: action.body })]);
  assert.deepEqual(kinds(next.actions), ['comment']);
});

test('one test in two sizes is one issue with one record', () => {
  const { actions } = decide([retried(), retried({ project: 'phone' })], run, []);
  assert.deepEqual(kinds(actions), ['open']);
  assert.ok(actions[0]?.kind === 'open' && /desktop[^]*phone/.test(actions[0].record));
});

test('an issue can be about several tests, and a similar name is another test', () => {
  const both = `${testMarker('other')}\n${testMarker(NAME)}`;
  assert.deepEqual(kinds(decide([retried()], run, [issue({ body: both })]).actions), ['comment']);
  const similar = issue({ body: testMarker(`${NAME} twice`) });
  assert.deepEqual(kinds(decide([retried()], run, [similar]).actions), ['open']);
});

test('a test that was fixed and comes back opens its issue again, for a new decision', () => {
  const closed = issue({ state: 'closed', labels: ['flaky', 'ready-for-agent'] });
  assert.deepEqual(kinds(decide([retried()], run, [closed]).actions), [
    'reopen',
    'comment',
    'triage-again',
  ]);
  const byHand = issue({ state: 'closed', labels: ['flaky', 'ready-for-human'] });
  assert.deepEqual(kinds(decide([retried()], run, [byHand]).actions), ['reopen', 'comment']);
});

test('an open issue goes before a closed one about the same test', () => {
  const issues = [issue({ number: 3, state: 'closed' }), issue({ number: 9 })];
  const { actions } = decide([retried()], run, issues);
  assert.ok(actions[0]?.kind === 'comment' && actions[0].issue === 9);
});

test('a test that fails twice is only noted where it is known, and changes no state', () => {
  const failed = retried({ outcome: 'failed' });
  assert.deepEqual(decide([failed], run, []), { actions: [], summary: '' });
  const { actions, summary } = decide([failed], run, [issue({ state: 'closed' })]);
  assert.deepEqual(kinds(actions), ['comment']);
  assert.match(summary, /#12/);
});

test('an error can neither end its code block nor fill the issue', () => {
  const message = ['```', '@somebody', ...Array.from({ length: 500 }, () => 'x'.repeat(500))];
  const errors = [{ message: message.join('\n'), at: '' }];
  const [action] = decide([retried({ errors })], run, [issue()]).actions;
  assert.ok(action?.kind === 'comment');
  assert.match(action.body, /\n````text\n```\n@somebody/);
  // GitHub refuses more than 65,536 characters.
  assert.ok(action.body.length < 10_000);
});

test('a long error hides neither its line nor the errors after it', () => {
  const long = Array.from({ length: 200 }, () => 'received something else').join('\n');
  const errors = [
    { message: long, at: 'a.spec.ts:21' },
    { message: 'the second try', at: 'a.spec.ts:34' },
  ];
  const [action] = decide([retried({ errors })], run, [issue()]).actions;
  assert.ok(action?.kind === 'comment');
  for (const part of ['a.spec.ts:21', 'the second try', 'a.spec.ts:34']) {
    assert.ok(action.body.includes(part), `${part} is missing`);
  }
});

test('a run whose failed jobs are started again counts once', () => {
  const body = (url: string) => {
    const [action] = decide([retried()], { ...run, url }, [issue()]).actions;
    return action?.kind === 'comment' ? action.body : '';
  };
  const comments = [body(run.url), body(run.url), body(`${run.url}8`)].map((text) => ({
    created_at: '2026-12-29T10:00:00Z',
    body: text,
  }));
  const [line] = rank([{ number: 1, title: 'a', comments }], new Date('2026-12-29T12:00:00Z'));
  assert.deepEqual([line?.recent, line?.total], [2, 2]);
});

test('the list begins with what happened most in the last 14 days, and ignores what people write', () => {
  const now = new Date('2026-12-29T12:00:00Z');
  const record = decide([retried()], run, [issue()]).actions[0];
  const failure = decide([retried({ outcome: 'failed' })], run, [issue()]).actions[0];
  assert.ok(record?.kind === 'comment' && failure?.kind === 'comment');
  const at = (day: string, body: string) => ({
    created_at: `2026-12-${day}T12:00:00Z`,
    // Each day has a run of its own.
    body: body.replace('/runs/7', `/runs/${day}`),
  });
  const lines = rank(
    [
      { number: 1, title: 'once', comments: [at('28', record.body), at('28', 'I saw it too')] },
      { number: 2, title: 'long ago', comments: [at('10', record.body), at('11', record.body)] },
      { number: 3, title: 'often', comments: [at('16', record.body), at('29', failure.body)] },
    ],
    now,
  );
  assert.deepEqual(lines, [
    { number: 3, title: 'often', recent: 2, failed: 1, total: 2 },
    { number: 1, title: 'once', recent: 1, failed: 0, total: 1 },
    { number: 2, title: 'long ago', recent: 0, failed: 0, total: 2 },
  ]);
});
