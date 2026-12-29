// The Vitest reporter that leaves the tests that failed at least once for
// scripts/record-flaky.ts. Only used in CI.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Reporter, TestCase, TestModule } from 'vitest/node';
import type { RetriedTest } from '../scripts/flaky.ts';
import { root } from '../scripts/tools.ts';

const relative = (file: string) => path.relative(root, file).replaceAll('\\', '/');

function describe(test: TestCase): RetriedTest[] {
  const { state, errors = [] } = test.result();
  const diagnostic = test.diagnostic();
  if (state !== 'failed' && !diagnostic?.flaky) return [];
  return [
    {
      outcome: state === 'failed' ? 'failed' : 'flaky',
      name: `${relative(test.module.moduleId)} > ${test.fullName}`,
      project: 'worker',
      seconds: (diagnostic?.duration ?? 0) / 1000,
      // A test that passed in the end keeps the errors of its first try.
      errors: errors.map(({ message, stacks }) => {
        const place = stacks?.find(({ file }) => !file.includes('node_modules'));
        return { message, at: place ? `${relative(place.file)}:${place.line}` : '' };
      }),
    },
  ];
}

export default class FlakyReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]): void {
    const folder = path.join(root, 'out/flaky');
    mkdirSync(folder, { recursive: true });
    const tests = modules.flatMap((module) => [...module.children.allTests()].flatMap(describe));
    writeFileSync(path.join(folder, 'worker.json'), JSON.stringify(tests, null, 2));
  }
}
