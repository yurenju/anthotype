import { findMismatch, requireChromium } from '../../scripts/chromium.ts';

export default async function checkChromium(): Promise<void> {
  requireChromium();
  const warning = await findMismatch();
  if (warning) console.warn(warning);
}
