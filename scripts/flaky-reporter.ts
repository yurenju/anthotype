// The Playwright reporter that leaves the tests that failed at least once for
// record-flaky.ts. Only used in CI. worker/flaky-reporter.ts is the same for Vitest.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { FullConfig, Reporter, Suite, TestCase } from '@playwright/test/reporter';
import type { RetriedTest } from './flaky.ts';
import { root } from './tools.ts';

const relative = (file: string) => path.relative(root, file).replaceAll('\\', '/');

function describe(test: TestCase): RetriedTest[] {
  const outcome = test.outcome();
  if (outcome !== 'flaky' && outcome !== 'unexpected') return [];
  // The first entries are the run, the project and the file.
  const [, project = '', , ...titles] = test.titlePath();
  return [
    {
      outcome: outcome === 'flaky' ? 'flaky' : 'failed',
      name: [relative(test.location.file), ...titles].join(' > '),
      project,
      seconds: test.results.reduce((sum, { duration }) => sum + duration, 0) / 1000,
      errors: test.results.flatMap(({ errors }) =>
        errors.map(({ message, value, location }) => ({
          // Playwright colors its errors.
          message: stripVTControlCharacters(message ?? value ?? ''),
          at: location ? `${relative(location.file)}:${location.line}` : '',
        })),
      ),
    },
  ];
}

export default class FlakyReporter implements Reporter {
  #suite: Suite | undefined;

  onBegin(_config: FullConfig, suite: Suite): void {
    this.#suite = suite;
  }

  onEnd(): void {
    const folder = path.join(root, 'out/flaky');
    mkdirSync(folder, { recursive: true });
    const tests = this.#suite?.allTests().flatMap(describe) ?? [];
    writeFileSync(path.join(folder, 'browser.json'), JSON.stringify(tests, null, 2));
  }

  printsToStdio(): boolean {
    return false;
  }
}
