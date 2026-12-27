/** The code of `pnpm dev:cloud` and the browser tests. Everyone can read it here. */
export const LOCAL_SETUP_CODE = 'local-setup-code-not-for-deployment';

const MIN_LENGTH = 24;
const MIN_DIFFERENT = 10;
// A random code never contains these words, a copied example does.
const EXAMPLES = /example|changeme|replace|your-|setup-?code|password|設定碼|範例/i;

const isLocal = (url: string): boolean =>
  ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

/**
 * The code that someone set for this Worker, or null when it would be too easy
 * to guess. Cloudflare never sends requests for localhost to a Worker, so the
 * public code only works on the machine of a developer.
 */
export function usableSetupCode(configured: string | undefined, url: string): string | null {
  const code = configured?.trim() ?? '';
  if (code === LOCAL_SETUP_CODE) return isLocal(url) ? code : null;
  const strong = code.length >= MIN_LENGTH && new Set(code).size >= MIN_DIFFERENT;
  return strong && !EXAMPLES.test(code) ? code : null;
}
