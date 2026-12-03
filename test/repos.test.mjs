import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace, writeWorkspace } from '../scripts/gen-workspace.mjs';
import { checkBaseUrl, DEFAULT_ROOT, loadManifest, validateManifest, WORKSPACE_DIR } from '../scripts/lib/repos.mjs';
import { testAll } from '../scripts/test-all.mjs';

const contractsTools = path.join(DEFAULT_ROOT, 'contracts', 'tools');
const noContracts = fs.existsSync(contractsTools) ? false : 'not run: the contracts folder is not next to workspace';
const tmpdir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-repos-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const none = { install: null, test: null };
const repo = (name, extra = {}) => ({ name, dir: name, remote: `${name}.git`, package: name, ...none, ...extra });
const base = { scope: '@acme', branch: 'active-dev', baseUrlEnv: 'TEST_BASE_URL' };

test('the real repos.json is valid, ordered and carries no credential', () => {
  const manifest = loadManifest();
  assert.deepEqual(
    manifest.repositories.map((item) => item.name),
    ['planning', 'contracts', 'plugin-sdk', 'runtime', 'database-postgres', 'plugin-template', 'cli', 'workspace'],
  );
  assert.equal(manifest.repositories[0].remote, null);
  const packages = Object.fromEntries(
    manifest.repositories.filter((entry) => entry.package !== null).map((entry) => [entry.name, entry]),
  );
  assert.deepEqual(Object.keys(packages).sort(), [
    'cli',
    'contracts',
    'database-postgres',
    'plugin-sdk',
    'plugin-template',
  ]);
  assert.equal(packages.contracts.group, 'platform');
  assert.equal(packages['plugin-sdk'].group, 'platform');
  assert.equal(packages['database-postgres'].group, 'plugins');
  assert.equal(packages['database-postgres'].package, 'database-postgres');
  assert.equal(packages.cli.group, 'tools');
  assert.equal(packages['plugin-template'].group, 'tools');
  assert.equal(packages.cli.package, 'cli');
  assert.equal(packages['plugin-template'].package, 'plugin-template');
  for (const item of Object.values(packages)) {
    assert.ok(item.install && item.test, `${item.name} needs install and test commands`);
  }
  assert.equal(/:\/\/[^"]*@/.test(fs.readFileSync(path.join(WORKSPACE_DIR, 'repos.json'), 'utf8')), false);
});

test('validateManifest rejects bad input with the field path', () => {
  const bad = [
    [{ ...base, repositories: [repo('a/b')] }, /repositories\[0\]\.name/],
    [{ ...base, repositories: [repo('a'), repo('b', { dir: 'a' })] }, /repositories\[1\]\.dir: must be unique/],
    [{ ...base, repositories: [repo('a', { remote: 'a' })] }, /remote/],
    [{ ...base, repositories: [repo('a', { test: 'npm test' })] }, /test: must be null or a list/],
    [{ ...base, scope: 'acme', repositories: [repo('a')] }, /scope/],
    [{ ...base, repositories: [] }, /repositories/],
  ];
  for (const [input, message] of bad) assert.throws(() => validateManifest(input), message);
});

test('checkBaseUrl accepts plain URLs and refuses credentials without echoing them', () => {
  for (const ok of [
    'https://example.invalid/org',
    'git@example.invalid:org',
    'file:///tmp/origin/',
    'ssh://git@example.invalid/org',
  ]) {
    assert.ok(checkBaseUrl(ok));
  }
  // Built from parts at run time, so no file holds a credential-shaped URL as a literal.
  const secret = ['s3', 'cret'].join('');
  const tail = 'example.invalid/org';
  const refused = [
    ['https://', 'user', ':', secret, '@', tail].join(''),
    ['https://', secret, '@', tail].join(''),
    `https://${tail}?token=${secret}`,
    ['deploy', '@', 'example.invalid:org'].join(''),
    'ftp://example.invalid/org',
    '',
    'not a url',
  ];
  for (const value of refused) {
    assert.throws(
      () => checkBaseUrl(value, 'VAR'),
      (error) => !error.message.includes(secret),
    );
  }
});

test('the workspace file lists every repository in order and has the neutral name', (t) => {
  const root = tmpdir(t);
  const manifest = validateManifest({
    ...base,
    repositories: [repo('planning', { remote: null, package: null }), repo('contracts')],
  });
  assert.deepEqual(buildWorkspace(manifest).folders, [
    { name: 'planning', path: 'planning' },
    { name: 'contracts', path: 'contracts' },
  ]);
  const made = writeWorkspace({ root, manifest });
  assert.equal(made.state, 'created');
  assert.equal(path.basename(made.file), 'polyrepo.code-workspace');
  assert.equal(writeWorkspace({ root, manifest }).state, 'unchanged');
});

test('an existing workspace file is kept once as a backup, and check mode never writes', (t) => {
  const root = tmpdir(t);
  const manifest = validateManifest({ ...base, repositories: [repo('contracts')] });
  const file = path.join(root, 'polyrepo.code-workspace');
  fs.writeFileSync(file, '{"folders":[]}\n');
  assert.equal(writeWorkspace({ root, manifest, check: true }).state, 'differs');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"folders":[]}\n');
  assert.equal(writeWorkspace({ root, manifest }).state, 'updated');
  assert.equal(fs.readFileSync(`${file}.previous`, 'utf8'), '{"folders":[]}\n');
  assert.equal(writeWorkspace({ root, manifest, check: true }).state, 'unchanged');
});

test('testAll reports passed, failed, not-run and no-test, and a failed install stops the repository', (t) => {
  const root = tmpdir(t);
  const cmd = (code) => ['node', '-e', `process.exit(${code})`];
  const manifest = validateManifest({
    ...base,
    repositories: [
      repo('good', { test: cmd(0) }),
      repo('bad', { test: cmd(3) }),
      repo('absent', { test: cmd(0) }),
      repo('docs', { remote: null, package: null }),
      repo('noinstall', { install: cmd(4), test: cmd(0) }),
    ],
  });
  for (const name of ['good', 'bad', 'noinstall']) fs.mkdirSync(path.join(root, name));
  const states = (install) =>
    Object.fromEntries(testAll({ root, manifest, install, quiet: true }).map((item) => [item.name, item.state]));
  assert.deepEqual(states(false), {
    good: 'passed',
    bad: 'failed',
    absent: 'not-run',
    docs: 'no-test',
    noinstall: 'passed',
  });
  assert.equal(states(true).noinstall, 'failed');
});

test('the rules, hook, commit config, Biome config and ignore file match the contracts copies byte for byte', {
  skip: noContracts,
}, async () => {
  const { BOOTSTRAP_FILES } = await import(pathToFileURL(path.join(contractsTools, 'bootstrap-repo.mjs')).href);
  for (const file of BOOTSTRAP_FILES) {
    const here = fs.readFileSync(path.join(WORKSPACE_DIR, file));
    assert.ok(
      here.equals(fs.readFileSync(path.join(DEFAULT_ROOT, 'contracts', file))),
      `${file} differs from contracts`,
    );
  }
});

const commitlint = path.join(WORKSPACE_DIR, 'node_modules', '.bin', 'commitlint');
test('commitlint rejects unsigned and badly formed messages and accepts a signed lowercase one', {
  skip: fs.existsSync(commitlint) ? false : 'not run: commitlint is not installed',
}, () => {
  const lint = (message) =>
    spawnSync(commitlint, ['--config', 'commitlint.config.cjs'], {
      cwd: WORKSPACE_DIR,
      input: message,
      encoding: 'utf8',
    }).status;
  const sign = '\n\nSigned-off-by: Test User <test@example.invalid>\n';
  assert.equal(lint(`chore: add sync script${sign}`), 0);
  assert.notEqual(lint('chore: add sync script\n'), 0);
  assert.notEqual(lint(`Bad Message${sign}`), 0);
  assert.notEqual(lint(`chore: Add sync script${sign}`), 0);
});

test('no brand literal outside the allowed files and no project numbers anywhere', { skip: noContracts }, async () => {
  const brandTool = await import(pathToFileURL(path.join(contractsTools, 'brand-check.mjs')).href);
  const idTool = await import(pathToFileURL(path.join(contractsTools, 'no-plan-ids.mjs')).href);
  // The contracts check bans the name in source files and keeps one metadata allow-list, which includes repos.json (it holds the scope).
  assert.deepEqual(brandTool.findBrandViolations(WORKSPACE_DIR), []);
  assert.deepEqual(idTool.findPlanIdViolations(WORKSPACE_DIR), []);
});
