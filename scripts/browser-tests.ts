// Fails when there are more browser tests than the limit. They are the slowest
// and least stable ones, so most things belong into a layer below.
import { run } from './tools.ts';

/** Only ever goes down. Ask the owner before raising it. */
export const LIMIT = 192;

/** What to do when this is too much. `list` is what `playwright test --list` prints. */
export function describeExcess(list: string, limit = LIMIT): string | undefined {
  const amount = Number(/^Total: (\d+) tests?/m.exec(list)?.[1]);
  if (Number.isNaN(amount)) return `The number of browser tests is missing in:\n${list}`;
  if (amount <= limit) return undefined;
  return (
    `There are ${amount} browser tests, and at most ${limit} are allowed. ` +
    'A test that runs in two sizes or on two backends counts twice. Test the behavior in a unit ' +
    'test instead, or replace other browser tests first. The rules are in CLAUDE.md (測試規則).'
  );
}

if (import.meta.main) {
  const { code, output } = await run('node_modules/.bin/playwright', ['test', '--list']);
  const problem = code === 0 ? describeExcess(output) : output;
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}
