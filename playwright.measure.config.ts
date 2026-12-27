// Measurements, which are no tests and never run by themselves.
import config from './playwright.config.ts';

export default {
  ...config,
  testIgnore: [],
  projects: config.projects
    ?.filter(({ name }) => name === 'phone' || name === 'desktop')
    .map(({ name, use }) => ({ name, use, testMatch: '**/*.measure.ts' })),
};
