// Small helpers shared by the scripts. Node built-ins only: setup.ts runs
// before anything is installed.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const root = path.resolve(import.meta.dirname, '..');
export const wasmBindgen = path.join(root, '.tools/bin/wasm-bindgen');
/** From `root`. */
export const wrangler = 'worker/node_modules/.bin/wrangler';

/** `output` is `stdout` together with what went to stderr. */
interface Result {
  code: number;
  output: string;
  stdout: string;
}

/** Runs a command and resolves to its exit code and output. */
export function run(command: string, args: string[]): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, output, stdout }));
  });
}

/** Like `run`, but prints the output and exits when the command fails. */
export async function runOrExit(command: string, args: string[]): Promise<string> {
  const { code, output } = await run(command, args);
  if (code !== 0) {
    console.error(`${command} ${args.join(' ')} failed with exit code ${code}\n${output}`);
    process.exit(1);
  }
  return output;
}

/** The version of a crate in Cargo.lock. */
export function lockedVersion(crate: string): string {
  const lock = readFileSync(path.join(root, 'Cargo.lock'), 'utf8');
  const version = lock.match(new RegExp(`name = "${crate}"\\nversion = "([^"]+)"`))?.[1];
  if (!version) throw new Error(`${crate} is not in Cargo.lock`);
  return version;
}

/** An installed Chromium, or undefined. Set ANTHOTYPE_CHROMIUM to choose one. */
export function findChromium(): string | undefined {
  const candidates = [process.env.ANTHOTYPE_CHROMIUM];
  try {
    const { chromium } = createRequire(import.meta.url)('@playwright/test');
    candidates.push(chromium.executablePath());
  } catch {
    // Playwright is not installed yet.
  }
  // Where the Claude Code cloud container keeps it.
  candidates.push('/opt/pw-browsers/chromium');
  return candidates.find((file) => file && existsSync(file));
}
