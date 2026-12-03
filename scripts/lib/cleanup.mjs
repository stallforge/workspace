// Shared test-artifact cleanup: tmp dirs, Postgres scratch DBs/roles, and throwaway Docker servers.
// Safe defaults skip young tmp dirs and leave Postgres/Docker alone unless those flags are set.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Temp directory prefixes created by each repository's tests and tools. */
export const REPO_TMP_PREFIXES = Object.freeze({
  runtime: Object.freeze([
    'kernel-',
    'cutover-',
    'outbox-',
    'idem-',
    'crash-',
    'store-',
    'vault-',
    'audit-',
    'migrate-',
    'boot-',
    'serve-',
    'pins-',
    'boundaries-',
    'scope-check-',
    'writers-',
    'ctx-',
    'n1-repo-',
    'caps-',
    'probe-env-',
    'tool-check-',
    'data-backend-',
    'active-a-',
    'active-b-',
    'active-fail-',
    'tenancy-',
    'scoped-',
    'mode-',
    'settings-',
    'compose-secrets-',
    'worker-missing-',
    'pin-tool-',
    'probe-cutover-',
  ]),
  'database-postgres': Object.freeze(['pgb-', 'pg-tls-']),
  'plugin-sdk': Object.freeze(['plugin-', 'plugin-outer-']),
  contracts: Object.freeze(['shapes-', 'surface-', 'money-test-', 'bootstrap-', 'plan-ids-', 'brand-check-']),
  cli: Object.freeze(['suite-', 'author-']),
  'plugin-template': Object.freeze(['template-', 'plugin-tmpl-']),
  workspace: Object.freeze(['ws-sync-', 'ws-', 'ws-release-', 'ws-pin-', 'ws-freeze-']),
  planning: Object.freeze([]),
});

/** Scratch database name patterns left by runtime / database-postgres harnesses. */
export const PG_DATABASE_RE = /^(rt_|db_)[a-f0-9]+$/i;
/** Scratch role name patterns (runtime roles, owner roles). */
export const PG_ROLE_RE = /^(rt_|own_)[a-f0-9]+$/i;
/** Throwaway servers started by database-postgres test support. */
export const DOCKER_NAME_RE = /^pgtest-\d+-[a-f0-9]+$/i;

export const DEFAULT_MIN_AGE_MS = 30 * 60 * 1000;

/**
 * @param {string} name
 * @param {Iterable<string>} prefixes
 */
export function matchesPrefix(name, prefixes) {
  for (const prefix of prefixes) {
    if (prefix && name.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * @param {{
 *   tmpdir?: string,
 *   prefixes: string[],
 *   minAgeMs?: number,
 *   dryRun?: boolean,
 *   now?: number,
 * }} options
 */
export function cleanTmpDirs({
  tmpdir = os.tmpdir(),
  prefixes,
  minAgeMs = DEFAULT_MIN_AGE_MS,
  dryRun = false,
  now = Date.now(),
}) {
  /** @type {{ path: string, action: 'would-remove' | 'removed' | 'skipped-young' | 'failed', detail?: string }[]} */
  const results = [];
  if (!fs.existsSync(tmpdir)) return results;
  let entries = [];
  try {
    entries = fs.readdirSync(tmpdir, { withFileTypes: true });
  } catch (error) {
    results.push({ path: tmpdir, action: 'failed', detail: String(/** @type {Error} */ (error).message ?? error) });
    return results;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (!matchesPrefix(entry.name, prefixes)) continue;
    const full = path.join(tmpdir, entry.name);
    let ageMs = 0;
    try {
      const stat = fs.statSync(full);
      ageMs = Math.max(0, now - Number(stat.mtimeMs));
    } catch (error) {
      results.push({ path: full, action: 'failed', detail: String(/** @type {Error} */ (error).message ?? error) });
      continue;
    }
    if (ageMs < minAgeMs) {
      results.push({ path: full, action: 'skipped-young', detail: `${Math.floor(ageMs / 1000)}s old` });
      continue;
    }
    if (dryRun) {
      results.push({ path: full, action: 'would-remove' });
      continue;
    }
    try {
      fs.rmSync(full, { recursive: true, force: true });
      results.push({ path: full, action: 'removed' });
    } catch (error) {
      results.push({ path: full, action: 'failed', detail: String(/** @type {Error} */ (error).message ?? error) });
    }
  }
  return results;
}

/**
 * Runs `psql <url> -v ON_ERROR_STOP=1 -Atc <sql>`. Inject `runner` for tests.
 * @param {string} url
 * @param {string} sql
 * @param {(url: string, sql: string) => { code: number, out: string, err: string }} [runner]
 */
export function psqlAt(url, sql, runner = runPsql) {
  return runner(url, sql);
}

function runPsql(url, sql) {
  const result = spawnSync('psql', [url, '-v', 'ON_ERROR_STOP=1', '-Atc', sql], { encoding: 'utf8' });
  return {
    code: result.status ?? 1,
    out: (result.stdout ?? '').trim(),
    err: (result.stderr ?? '').trim(),
  };
}

/**
 * @param {{
 *   url: string,
 *   dryRun?: boolean,
 *   force?: boolean,
 *   psql?: typeof psqlAt,
 * }} options
 */
export function cleanPostgresScratch({ url, dryRun = false, force = false, psql = psqlAt }) {
  /** @type {{ kind: 'database' | 'role', name: string, action: string, detail?: string }[]} */
  const results = [];
  if (!url) return results;

  const listDb = psql(
    url,
    `SELECT datname FROM pg_database
     WHERE datallowconn AND NOT datistemplate
       AND datname ~ '^(rt_|db_)[a-f0-9]+$'
     ORDER BY 1`,
  );
  if (listDb.code !== 0) {
    results.push({ kind: 'database', name: '*', action: 'failed', detail: listDb.err || listDb.out || 'psql failed' });
    return results;
  }
  const databases = listDb.out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const name of databases) {
    if (!PG_DATABASE_RE.test(name)) continue;
    if (dryRun) {
      results.push({ kind: 'database', name, action: 'would-remove' });
      continue;
    }
    const quoted = name.replace(/"/g, '""');
    const soft = psql(url, `DROP DATABASE IF EXISTS "${quoted}"`);
    if (soft.code === 0) {
      results.push({ kind: 'database', name, action: 'removed' });
      continue;
    }
    if (!force) {
      results.push({ kind: 'database', name, action: 'failed', detail: soft.err || soft.out });
      continue;
    }
    const hard = psql(url, `DROP DATABASE IF EXISTS "${quoted}" WITH (FORCE)`);
    results.push({
      kind: 'database',
      name,
      action: hard.code === 0 ? 'removed-force' : 'failed',
      detail: hard.code === 0 ? undefined : hard.err || hard.out,
    });
  }

  const listRoles = psql(url, `SELECT rolname FROM pg_roles WHERE rolname ~ '^(rt_|own_)[a-f0-9]+$' ORDER BY 1`);
  if (listRoles.code !== 0) {
    results.push({
      kind: 'role',
      name: '*',
      action: 'failed',
      detail: listRoles.err || listRoles.out || 'psql failed',
    });
    return results;
  }
  const roles = listRoles.out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const name of roles) {
    if (!PG_ROLE_RE.test(name)) continue;
    if (dryRun) {
      results.push({ kind: 'role', name, action: 'would-remove' });
      continue;
    }
    const quoted = name.replace(/"/g, '""');
    psql(url, `REASSIGN OWNED BY "${quoted}" TO CURRENT_USER`);
    psql(url, `DROP OWNED BY "${quoted}"`);
    const dropped = psql(url, `DROP ROLE IF EXISTS "${quoted}"`);
    results.push({
      kind: 'role',
      name,
      action: dropped.code === 0 ? 'removed' : 'failed',
      detail: dropped.code === 0 ? undefined : dropped.err || dropped.out,
    });
  }
  return results;
}

/**
 * @param {{
 *   dryRun?: boolean,
 *   force?: boolean,
 *   docker?: (args: string[]) => { code: number, out: string, err: string },
 * }} options
 */
export function cleanDockerPgtest({ dryRun = false, force = false, docker = runDocker } = {}) {
  /** @type {{ name: string, action: string, detail?: string }[]} */
  const results = [];
  const listed = docker(['ps', '-a', '--format', '{{.Names}}\t{{.Status}}']);
  if (listed.code !== 0) {
    results.push({ name: '*', action: 'skipped', detail: listed.err || 'docker is not available' });
    return results;
  }
  for (const line of listed.out
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)) {
    const [name, ...statusParts] = line.split('\t');
    const status = statusParts.join('\t');
    if (!DOCKER_NAME_RE.test(name)) continue;
    const running = /^Up\b/i.test(status);
    if (running && !force) {
      results.push({ name, action: 'skipped-running', detail: status });
      continue;
    }
    if (dryRun) {
      results.push({ name, action: 'would-remove', detail: status });
      continue;
    }
    const removed = docker(['rm', '-f', '-v', name]);
    results.push({
      name,
      action: removed.code === 0 ? 'removed' : 'failed',
      detail: removed.code === 0 ? status : removed.err || removed.out,
    });
  }
  return results;
}

function runDocker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  return {
    code: result.status ?? 1,
    out: (result.stdout ?? '').trim(),
    err: (result.stderr ?? '').trim(),
  };
}

/**
 * @param {string[]} repoNames
 */
export function prefixesForRepos(repoNames) {
  const out = new Set();
  for (const name of repoNames) {
    for (const prefix of REPO_TMP_PREFIXES[name] ?? []) out.add(prefix);
  }
  return [...out];
}

/**
 * Summarize result rows into counts by action.
 * @param {Array<{ action: string }>} rows
 */
export function tally(rows) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const row of rows) {
    counts[row.action] = (counts[row.action] ?? 0) + 1;
  }
  return counts;
}
