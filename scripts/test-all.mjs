// Runs the install and test command of every repository listed in repos.json.
// A folder that is missing is reported as not run and counts as a failure. A repository with no test command is skipped.
// Usage: node scripts/test-all.mjs [--root <folder>] [--manifest <file>] [--install] [--cleanup]
import fs from 'node:fs';
import path from 'node:path';
import { cleanupTest } from './cleanup-test.mjs';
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

function runCleanupPass(label, { quiet = false } = {}) {
  const result = cleanupTest({
    dryRun: false,
    minAgeMs: 0,
    postgres: Boolean(process.env.PG_TEST_URL || process.env.PG_TEST_ADMIN_URL),
    docker: true,
    force: true,
  });
  if (!quiet) {
    console.log(
      `cleanup (${label}): tmp removed=${result.summary.tmp.removed ?? 0} postgres removed=${(result.summary.postgres.removed ?? 0) + (result.summary.postgres['removed-force'] ?? 0)} docker removed=${result.summary.docker.removed ?? 0}`,
    );
  }
  return result;
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const { root, manifest } = context(argv);
  const doCleanup = has(argv, '--cleanup');
  if (doCleanup) runCleanupPass('before', { quiet: has(argv, '--quiet') });
  const results = testAll({ root, manifest, install: has(argv, '--install'), quiet: has(argv, '--quiet') });
  for (const item of results) console.log(`${item.state.padEnd(8)} ${item.name}${item.note ? `  (${item.note})` : ''}`);
  if (doCleanup) runCleanupPass('after', { quiet: has(argv, '--quiet') });
  if (results.some((item) => !PASS_STATES.has(item.state))) process.exit(1);
}
