// Removes leftover test artifacts across the polyrepo: tmp dirs, optional Postgres scratch, optional Docker pgtest servers.
// Usage:
//   node scripts/cleanup-test.mjs [--repo <name>|all] [--dry-run] [--min-age-minutes N]
//   node scripts/cleanup-test.mjs --postgres [--force] [--pg-url <url>]
//   node scripts/cleanup-test.mjs --docker [--force]
// Defaults: all repos' tmp prefixes, min age 30 minutes, no Postgres/Docker unless flagged.
import os from 'node:os';
import {
  cleanDockerPgtest,
  cleanPostgresScratch,
  cleanTmpDirs,
  DEFAULT_MIN_AGE_MS,
  prefixesForRepos,
  REPO_TMP_PREFIXES,
  tally,
} from './lib/cleanup.mjs';
import { arg, context, has, isMain } from './lib/repos.mjs';

const pgUrlFromEnv = (env = process.env) => env.PG_TEST_URL || env.PG_TEST_ADMIN_URL || env.DATABASE_URL || '';

/**
 * @param {{
 *   repos?: string[],
 *   dryRun?: boolean,
 *   minAgeMs?: number,
 *   postgres?: boolean,
 *   docker?: boolean,
 *   force?: boolean,
 *   pgUrl?: string,
 *   tmpdir?: string,
 *   quiet?: boolean,
 * }} options
 */
export function cleanupTest(options = {}) {
  const repos = options.repos?.length ? options.repos : Object.keys(REPO_TMP_PREFIXES);
  const dryRun = options.dryRun === true;
  const minAgeMs = options.minAgeMs ?? DEFAULT_MIN_AGE_MS;
  const force = options.force === true;
  const tmpdir = options.tmpdir ?? os.tmpdir();
  const prefixes = prefixesForRepos(repos);

  const tmp = cleanTmpDirs({ tmpdir, prefixes, minAgeMs, dryRun });
  const postgres =
    options.postgres === true ? cleanPostgresScratch({ url: options.pgUrl || pgUrlFromEnv(), dryRun, force }) : [];
  const docker = options.docker === true ? cleanDockerPgtest({ dryRun, force }) : [];

  return {
    repos,
    dryRun,
    minAgeMs,
    tmp,
    postgres,
    docker,
    summary: {
      tmp: tally(tmp),
      postgres: tally(postgres),
      docker: tally(docker),
    },
  };
}

function printSection(title, rows, quiet) {
  if (quiet) return;
  const counts = tally(rows);
  const parts = Object.entries(counts)
    .map(([action, n]) => `${action}=${n}`)
    .join(' ');
  console.log(`${title}: ${parts || 'nothing'}`);
  for (const row of rows) {
    if (row.action === 'skipped-young') continue;
    const name = row.path ?? row.name ?? '';
    const detail = row.detail ? ` (${row.detail})` : '';
    console.log(`  ${row.action.padEnd(16)} ${row.kind ? `${row.kind} ` : ''}${name}${detail}`);
  }
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const { manifest } = context(argv);
  const repoArg = arg(argv, '--repo') ?? 'all';
  const known = new Set(manifest.repositories.map((repo) => repo.name));
  for (const name of Object.keys(REPO_TMP_PREFIXES)) known.add(name);
  let repos;
  if (repoArg === 'all') repos = [...known];
  else if (!known.has(repoArg)) {
    console.error(`unknown repo ${repoArg}; known: ${[...known].sort().join(', ')}`);
    process.exit(2);
  } else repos = [repoArg];

  const minutes = arg(argv, '--min-age-minutes');
  const minAgeMs = minutes === null ? DEFAULT_MIN_AGE_MS : Math.max(0, Number(minutes) * 60_000);
  if (Number.isNaN(minAgeMs)) {
    console.error('--min-age-minutes must be a number');
    process.exit(2);
  }

  const result = cleanupTest({
    repos,
    dryRun: has(argv, '--dry-run'),
    minAgeMs,
    postgres: has(argv, '--postgres'),
    docker: has(argv, '--docker'),
    force: has(argv, '--force'),
    pgUrl: arg(argv, '--pg-url') || pgUrlFromEnv(),
    quiet: has(argv, '--quiet'),
  });

  if (!has(argv, '--quiet')) {
    console.log(
      `cleanup-test repos=${result.repos.sort().join(',')} dryRun=${result.dryRun} minAgeMs=${result.minAgeMs}`,
    );
  }
  printSection('tmp', result.tmp, has(argv, '--quiet'));
  if (has(argv, '--postgres')) printSection('postgres', result.postgres, has(argv, '--quiet'));
  if (has(argv, '--docker')) printSection('docker', result.docker, has(argv, '--quiet'));

  const failed =
    result.tmp.some((row) => row.action === 'failed') ||
    result.postgres.some((row) => row.action === 'failed') ||
    result.docker.some((row) => row.action === 'failed');
  if (failed) process.exit(1);
}
