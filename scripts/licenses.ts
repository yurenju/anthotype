// Writes web/public/licenses.txt: the license of every Rust crate inside the
// WebAssembly files. Fails when a license does not allow that.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root, runOrExit } from './tools.ts';

interface Package {
  name: string;
  version: string;
  license: string | null;
  repository: string | null;
  manifest_path: string;
}

const crates = ['anthotype-web-engine', 'anthotype-web-decoder'];
const target = ['--target', 'wasm32-unknown-unknown'];
const tree = await runOrExit('cargo', [
  ...['tree', ...crates.flatMap((name) => ['-p', name]), ...target],
  ...['--edges', 'normal', '--prefix', 'none', '--format', '{p}'],
]);
const used = new Set(tree.split('\n').map((line) => line.split(' ').slice(0, 2).join(' ')));
const metadata = await runOrExit('cargo', [
  ...['metadata', '--format-version', '1', '--filter-platform', 'wasm32-unknown-unknown'],
]);
const packages: Package[] = JSON.parse(metadata.slice(metadata.indexOf('{'))).packages;

const sections = [
  `anthotype is MIT licensed. Its source code: https://github.com/yurenju/anthotype

It contains rawler, which is under the LGPL 2.1. To use it with a changed
rawler, get the source code above, point the "rawler" dependency in
crates/raw/Cargo.toml to your version and run "pnpm build".`,
];
for (const { name, version, license, repository, manifest_path } of packages) {
  if (!used.has(`${name} v${version}`) || name.startsWith('anthotype')) continue;
  // GPL is only fine as one of several choices. rawler is the one exception
  // that spec #2 made, for the LGPL.
  const choices = (license ?? 'unknown').split(/ OR |\//);
  if (name !== 'rawler' && choices.every((choice) => /GPL|unknown/.test(choice))) {
    console.error(`${name} ${version} has the license ${license}, which may not be shipped`);
    process.exit(1);
  }
  const folder = path.dirname(manifest_path);
  const texts = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|notice)/i.test(entry.name))
    .map((entry) => readFileSync(path.join(folder, entry.name), 'utf8').trim());
  sections.push([`${name} ${version} (${license})\n${repository ?? ''}`, ...texts].join('\n\n'));
}
const folder = path.join(root, 'web/public');
mkdirSync(folder, { recursive: true });
writeFileSync(path.join(folder, 'licenses.txt'), sections.join(`\n\n${'='.repeat(78)}\n\n`));
