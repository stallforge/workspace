// Regenerates the Cursor workspace file in the parent folder from repos.json.
// The file has a neutral name, so a rename of the product never renames it.
// Usage: node scripts/gen-workspace.mjs [--root <folder>] [--manifest <file>] [--check]
import fs from 'node:fs';
import path from 'node:path';
import { context, has, isMain } from './lib/repos.mjs';

export const WORKSPACE_FILE = 'polyrepo.code-workspace';

export function buildWorkspace(manifest) {
  return { folders: manifest.repositories.map((repo) => ({ name: repo.name, path: repo.dir })), settings: {} };
}

export const renderWorkspace = (manifest) => `${JSON.stringify(buildWorkspace(manifest), null, 2)}\n`;

// state: unchanged, created, updated, or (check mode) differs, missing.
// An existing file that differs is copied once to <name>.previous before it is replaced.
export function writeWorkspace({ root, manifest, check = false }) {
  const file = path.join(root, WORKSPACE_FILE);
  const wanted = renderWorkspace(manifest);
  const present = fs.existsSync(file);
  if (present && fs.readFileSync(file, 'utf8') === wanted) return { file, state: 'unchanged' };
  if (check) return { file, state: present ? 'differs' : 'missing' };
  if (present && !fs.existsSync(`${file}.previous`)) fs.copyFileSync(file, `${file}.previous`);
  fs.writeFileSync(file, wanted);
  return { file, state: present ? 'updated' : 'created' };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const { root, manifest } = context(argv);
  const { file, state } = writeWorkspace({ root, manifest, check: has(argv, '--check') });
  console.log(`${state}: ${file}`);
  if (has(argv, '--check') && state !== 'unchanged') process.exit(1);
}
