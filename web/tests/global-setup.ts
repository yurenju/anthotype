import { findMismatch } from '../../scripts/chromium.ts';

export default async function warnAboutChromium(): Promise<void> {
  const warning = await findMismatch();
  if (warning) console.warn(warning);
}
