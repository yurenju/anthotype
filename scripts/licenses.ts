// Writes web/public/licenses.txt: the license of every Rust crate inside the
// WebAssembly files and of every npm package inside the page or the Worker. Fails when a
// license does not allow that.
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

const crates = ['web-engine', 'web-decoder', 'web-heic', 'web-hash'].map((n) => `anthotype-${n}`);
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

// Crates that were published without their license file, and where the same
// text is: a crate of the same project, or the plain Apache license.
const textsOf: Record<string, [crate: string, file: string]> = {
  'alloc-stdlib': ['alloc-no-stdlib', 'LICENSE'],
  'uuid-rng-internal': ['uuid', 'LICENSE-MIT'],
  profiling: ['uuid', 'LICENSE-APACHE'],
};

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const licenseFiles = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|notice)/i.test(entry.name))
    .map((entry) => path.join(folder, entry.name));

function licenseTexts({ name, manifest_path }: Package): string[] {
  const files = licenseFiles(path.dirname(manifest_path));
  const [crate, file] = textsOf[name] ?? [];
  const other = packages.find((candidate) => candidate.name === crate);
  if (files.length === 0 && other && file) {
    files.push(path.join(path.dirname(other.manifest_path), file));
  }
  if (files.length === 0) fail(`${name} has no license file. Add it to textsOf.`);
  return files.map((file) => readFileSync(file, 'utf8').trim());
}

/** GPL is only fine as one of several choices. */
const mayShip = (license: string): boolean =>
  license.split(' AND ').every((part) => {
    return part.split(/ OR |\//).some((choice) => !/GPL|unknown/.test(choice));
  });

const sections = [
  `anthotype is MIT licensed. Its source code: https://github.com/yurenju/anthotype

It contains rawler, which is under the LGPL 2.1. To use it with a changed
rawler, get the source code above, point the "rawler" dependency in
crates/raw/Cargo.toml to your version and run "pnpm build".`,
];
for (const crate of packages) {
  const { name, version, license, repository } = crate;
  if (!used.has(`${name} v${version}`) || name.startsWith('anthotype')) continue;
  // rawler is the one exception that spec #2 made, for the LGPL.
  if (name !== 'rawler' && !mayShip(license ?? 'unknown')) {
    fail(`${name} ${version} has the license ${license}, which may not be shipped`);
  }
  const title = `${name} ${version} (${license})\n${repository ?? ''}`;
  sections.push([title, ...licenseTexts(crate)].join('\n\n'));
}

interface NpmPackage {
  name: string;
  versions: string[];
  paths: string[];
  license: string;
  homepage?: string;
}
const workspace = ['@anthotype/web', '@anthotype/worker'].flatMap((name) => ['--filter', name]);
const npm: Record<string, NpmPackage[]> = JSON.parse(
  await runOrExit('pnpm', ['licenses', 'list', '--prod', '--json', ...workspace]),
);
for (const { name, versions, paths, license, homepage } of Object.values(npm).flat()) {
  // Types are gone after the build.
  if (name.startsWith('@types/') || name === 'csstype') continue;
  if (!mayShip(license)) fail(`${name} has the license ${license}, which may not be shipped`);
  const texts = licenseFiles(paths[0] as string).map((file) => readFileSync(file, 'utf8').trim());
  if (texts.length === 0) fail(`${name} has no license file.`);
  sections.push([`${name} ${versions[0]} (${license})\n${homepage ?? ''}`, ...texts].join('\n\n'));
}

const folder = path.join(root, 'web/public');
mkdirSync(folder, { recursive: true });
writeFileSync(path.join(folder, 'licenses.txt'), sections.join(`\n\n${'='.repeat(78)}\n\n`));
