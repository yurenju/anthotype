import { cloudUrl } from '../../playwright.config.ts';
import { test as base } from './fixtures.ts';

/**
 * For tests that need the Worker with its database and file storage. Those
 * start empty with every run of Playwright, but tests of one run share them.
 */
export const test = base.extend({ baseURL: cloudUrl });
