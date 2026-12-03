import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cleanupTest } from '../scripts/cleanup-test.mjs';
import {
  cleanDockerPgtest,
  cleanPostgresScratch,
  cleanTmpDirs,
  DOCKER_NAME_RE,
  matchesPrefix,
  PG_DATABASE_RE,
  PG_ROLE_RE,
  prefixesForRepos,
} from '../scripts/lib/cleanup.mjs';

test('prefix and name matchers only accept scratch patterns', () => {
  assert.equal(matchesPrefix('kernel-abc', ['kernel-']), true);
  assert.equal(matchesPrefix('not-kernel', ['kernel-']), false);
  assert.equal(PG_DATABASE_RE.test('rt_deadbeef'), true);
  assert.equal(PG_DATABASE_RE.test('db_abc123'), true);
  assert.equal(PG_DATABASE_RE.test('postgres'), false);
  assert.equal(PG_ROLE_RE.test('own_abc123'), true);
  assert.equal(PG_ROLE_RE.test('postgres'), false);
  assert.equal(DOCKER_NAME_RE.test('pgtest-18-abc12'), true);
  assert.equal(DOCKER_NAME_RE.test('postgres'), false);
  assert.ok(prefixesForRepos(['runtime', 'plugin-sdk']).includes('kernel-'));
  assert.ok(prefixesForRepos(['runtime', 'plugin-sdk']).includes('plugin-'));
});

test('cleanTmpDirs removes aged matching dirs and skips young ones', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cleanup-root-'));
  const oldDir = path.join(root, 'kernel-old');
  const youngDir = path.join(root, 'kernel-young');
  const other = path.join(root, 'other-keep');
  fs.mkdirSync(oldDir);
  fs.mkdirSync(youngDir);
  fs.mkdirSync(other);
  const now = Date.now();
  fs.utimesSync(oldDir, new Date(now - 3_600_000), new Date(now - 3_600_000));
  fs.utimesSync(youngDir, new Date(now - 1_000), new Date(now - 1_000));

  const dry = cleanTmpDirs({
    tmpdir: root,
    prefixes: ['kernel-'],
    minAgeMs: 60_000,
    dryRun: true,
    now,
  });
  assert.equal(dry.find((row) => row.path === oldDir)?.action, 'would-remove');
  assert.equal(dry.find((row) => row.path === youngDir)?.action, 'skipped-young');
  assert.ok(fs.existsSync(oldDir));

  const live = cleanTmpDirs({
    tmpdir: root,
    prefixes: ['kernel-'],
    minAgeMs: 60_000,
    dryRun: false,
    now,
  });
  assert.equal(live.find((row) => row.path === oldDir)?.action, 'removed');
  assert.equal(live.find((row) => row.path === youngDir)?.action, 'skipped-young');
  assert.equal(fs.existsSync(oldDir), false);
  assert.equal(fs.existsSync(youngDir), true);
  assert.equal(fs.existsSync(other), true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('cleanPostgresScratch drops matching names through the injected runner', () => {
  /** @type {string[]} */
  const sqls = [];
  const psql = (_url, sql) => {
    sqls.push(sql);
    if (sql.includes('SELECT datname')) return { code: 0, out: 'rt_aaaaaaaaaaaa\npostgres', err: '' };
    if (sql.includes('SELECT rolname')) return { code: 0, out: 'rt_bbbbbbbbbbbb\nown_cccccccccc', err: '' };
    return { code: 0, out: '', err: '' };
  };
  const rows = cleanPostgresScratch({ url: 'postgres://example', dryRun: false, force: false, psql });
  assert.ok(rows.some((row) => row.kind === 'database' && row.name === 'rt_aaaaaaaaaaaa' && row.action === 'removed'));
  assert.ok(rows.some((row) => row.kind === 'role' && row.name === 'own_cccccccccc' && row.action === 'removed'));
  assert.ok(sqls.some((sql) => sql.includes('DROP DATABASE IF EXISTS "rt_aaaaaaaaaaaa"')));
  assert.ok(sqls.some((sql) => sql.includes('DROP ROLE IF EXISTS "own_cccccccccc"')));
});

test('cleanDockerPgtest removes only pgtest containers', () => {
  /** @type {string[][]} */
  const calls = [];
  const docker = (args) => {
    calls.push(args);
    if (args[0] === 'ps') {
      return {
        code: 0,
        out: 'pgtest-18-abc12\tExited (0) 2 hours ago\nother\tUp 1 day\npgtest-16-def34\tUp 3 minutes',
        err: '',
      };
    }
    return { code: 0, out: '', err: '' };
  };
  const skipped = cleanDockerPgtest({ dryRun: false, force: false, docker });
  assert.equal(skipped.find((row) => row.name === 'pgtest-18-abc12')?.action, 'removed');
  assert.equal(skipped.find((row) => row.name === 'pgtest-16-def34')?.action, 'skipped-running');
  assert.ok(!skipped.some((row) => row.name === 'other'));

  const forced = cleanDockerPgtest({ dryRun: false, force: true, docker });
  assert.equal(forced.find((row) => row.name === 'pgtest-16-def34')?.action, 'removed');
  assert.ok(calls.some((args) => args[0] === 'rm' && args.includes('pgtest-18-abc12')));
});

test('cleanupTest wires repo prefixes without touching postgres by default', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cleanup-all-'));
  const target = path.join(root, 'plugin-leftover');
  fs.mkdirSync(target);
  fs.utimesSync(target, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
  const result = cleanupTest({
    repos: ['plugin-sdk'],
    tmpdir: root,
    minAgeMs: 60_000,
    dryRun: false,
    postgres: false,
    docker: false,
  });
  assert.equal(result.postgres.length, 0);
  assert.equal(result.docker.length, 0);
  assert.equal(fs.existsSync(target), false);
  fs.rmSync(root, { recursive: true, force: true });
});
