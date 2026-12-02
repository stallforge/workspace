// Runs the install and test command of every repository listed in repos.json.
// A folder that is missing is reported as not run and counts as a failure. A repository with no test command is skipped.
// Usage: node scripts/test-all.mjs [--root <folder>] [--manifest <file>] [--install]
import fs from 'node:fs';
import path from 'node:path';
import { context, has, isMain, runCommand } from './lib/repos.mjs';

export const PASS_STATES = new Set(['passed', 'no-test']);

export function testAll({ root, manifest, install = false, quiet = false }) {
  return manifest.repositories.map((repo) => {
    const done = (state, note = '') => ({ name: repo.name, state, note });
    if (repo.test === null) return done('no-test', 'no test command is listed');
    const dir = path.join(root, repo.dir);
    if (!fs.existsSync(dir)) return done('not-run', `folder ${repo.dir} is missing`);
    if (install && repo.install !== null && runCommand(repo.install, dir, { quiet }).code !== 0) {
      return done('failed', 'install failed');
    }
    const ran = runCommand(repo.test, dir, { quiet });
    if (ran.code === 0) return done('passed');
    return done('failed', `test command exited with ${ran.code}${ran.error ? ` (${ran.error})` : ''}`);
  });
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const { root, manifest } = context(argv);
  const results = testAll({ root, manifest, install: has(argv, '--install') });
  for (const item of results) console.log(`${item.state.padEnd(8)} ${item.name}${item.note ? `  (${item.note})` : ''}`);
  if (results.some((item) => !PASS_STATES.has(item.state))) process.exit(1);
}
