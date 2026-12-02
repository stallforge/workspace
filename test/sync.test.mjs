import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateManifest } from '../scripts/lib/repos.mjs';
import { syncAll } from '../scripts/sync.mjs';

// Keep the machine's own git settings (signing, hooks, templates) out of the tests.
process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_CONFIG_NOSYSTEM = '1';
for (const who of ['AUTHOR', 'COMMITTER']) {
  process.env[`GIT_${who}_NAME`] = 'tester';
  process.env[`GIT_${who}_EMAIL`] = 'tester@example.invalid';
}

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'sync.mjs');
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const read = (file) => fs.readFileSync(file, 'utf8');

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-sync-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const [root, origin, seed] = ['root', 'origin', 'seed'].map((name) => path.join(tmp, name));
  fs.mkdirSync(root);
  fs.mkdirSync(origin);
  execFileSync('git', ['init', '-q', '-b', 'active-dev', seed]);
  fs.writeFileSync(path.join(seed, 'a.txt'), 'one\n');
  git(seed, 'add', 'a.txt');
  git(seed, 'commit', '-q', '-m', 'first');
  const bare = path.join(origin, 'contracts.git');
  execFileSync('git', ['clone', '-q', '--bare', seed, bare]);
  const none = { install: null, test: null };
  const manifest = validateManifest({
    scope: '@acme',
    branch: 'active-dev',
    baseUrlEnv: 'TEST_BASE_URL',
    repositories: [
      { name: 'contracts', dir: 'contracts', remote: 'contracts.git', package: 'contracts', ...none },
      { name: 'docs', dir: 'docs', remote: null, package: null, ...none },
    ],
  });
  const env = { TEST_BASE_URL: pathToFileURL(origin).href };
  const upstream = (text) => {
    fs.writeFileSync(path.join(seed, 'a.txt'), text);
    git(seed, 'commit', '-q', '-am', 'more');
    git(seed, 'push', '-q', bare, 'active-dev');
  };
  const sync = (options = {}) =>
    Object.fromEntries(syncAll({ root, manifest, env, ...options }).map((item) => [item.name, item]));
  return { tmp, root, manifest, env, repo: path.join(root, 'contracts'), upstream, sync };
}

test('clones a missing repository on the working branch, skips one with no remote, then reports current', (t) => {
  const f = fixture(t);
  const first = f.sync();
  assert.equal(first.contracts.state, 'cloned');
  assert.equal(first.docs.state, 'skipped');
  assert.equal(git(f.repo, 'branch', '--show-current'), 'active-dev');
  assert.equal(f.sync().contracts.state, 'current');
});

test('a dry run clones nothing and clone-only never updates', (t) => {
  const f = fixture(t);
  assert.equal(f.sync({ dryRun: true }).contracts.state, 'would-clone');
  assert.equal(fs.existsSync(f.repo), false);
  f.sync();
  f.upstream('two\n');
  assert.equal(f.sync({ cloneOnly: true }).contracts.state, 'present');
  assert.equal(read(path.join(f.repo, 'a.txt')), 'one\n');
  assert.equal(f.sync({ dryRun: true }).contracts.state, 'would-update');
  assert.equal(read(path.join(f.repo, 'a.txt')), 'one\n');
});

test('fast-forwards a repository that has no local work', (t) => {
  const f = fixture(t);
  f.sync();
  f.upstream('two\n');
  assert.equal(f.sync().contracts.state, 'updated');
  assert.equal(read(path.join(f.repo, 'a.txt')), 'two\n');
});

test('leaves a repository with uncommitted changes alone', (t) => {
  const f = fixture(t);
  f.sync();
  fs.writeFileSync(path.join(f.repo, 'a.txt'), 'mine\n');
  f.upstream('two\n');
  const head = git(f.repo, 'rev-parse', 'HEAD');
  assert.equal(f.sync().contracts.state, 'dirty');
  assert.equal(read(path.join(f.repo, 'a.txt')), 'mine\n');
  assert.equal(git(f.repo, 'rev-parse', 'HEAD'), head);
});

test('reports ahead and diverged and never moves the head', (t) => {
  const f = fixture(t);
  f.sync();
  fs.writeFileSync(path.join(f.repo, 'b.txt'), 'local\n');
  git(f.repo, 'add', 'b.txt');
  git(f.repo, 'commit', '-q', '-m', 'local');
  const head = git(f.repo, 'rev-parse', 'HEAD');
  assert.equal(f.sync().contracts.state, 'ahead');
  f.upstream('two\n');
  assert.equal(f.sync().contracts.state, 'diverged');
  assert.equal(git(f.repo, 'rev-parse', 'HEAD'), head);
});

test('leaves another branch and a plain folder alone', (t) => {
  const f = fixture(t);
  f.sync();
  git(f.repo, 'checkout', '-q', '-b', 'other');
  assert.equal(f.sync().contracts.state, 'wrong-branch');
  assert.equal(git(f.repo, 'branch', '--show-current'), 'other');
  const plain = fixture(t);
  fs.mkdirSync(plain.repo);
  fs.writeFileSync(path.join(plain.repo, 'note.txt'), 'x');
  assert.equal(plain.sync().contracts.state, 'not-a-repo');
  assert.equal(read(path.join(plain.repo, 'note.txt')), 'x');
});

test('a folder with no remote is skipped when it is missing, when it is a plain folder and when it is a repository', (t) => {
  const f = fixture(t);
  const docs = path.join(f.root, 'docs');
  assert.equal(f.sync().docs.state, 'skipped');
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, 'note.txt'), 'x');
  assert.equal(f.sync().docs.state, 'skipped');
  assert.equal(read(path.join(docs, 'note.txt')), 'x');
  execFileSync('git', ['init', '-q', '-b', 'active-dev', docs]);
  assert.equal(f.sync().docs.state, 'skipped');
  assert.equal(f.sync({ cloneOnly: true }).docs.state, 'skipped');
});

test('reports a missing base URL and a URL with credentials as failed without echoing the secret', (t) => {
  const f = fixture(t);
  const missing = f.sync({ env: {} }).contracts;
  assert.equal(missing.state, 'failed');
  assert.match(missing.note, /TEST_BASE_URL/);
  // Built from parts at run time, so no file holds a credential-shaped URL as a literal.
  const secret = ['s3', 'cret'].join('');
  const withSecret = f.sync({
    env: { TEST_BASE_URL: ['https://', 'user', ':', secret, '@', 'example.invalid/org'].join('') },
  }).contracts;
  assert.equal(withSecret.state, 'failed');
  assert.equal(withSecret.note.includes(secret), false);
  assert.equal(fs.existsSync(f.repo), false);
});

test('the command exits 1 when something needs attention and 0 otherwise', (t) => {
  const f = fixture(t);
  const file = path.join(f.tmp, 'repos.json');
  fs.writeFileSync(file, JSON.stringify(f.manifest));
  const run = () =>
    spawnSync(process.execPath, [SCRIPT, '--root', f.root, '--manifest', file], {
      env: { ...process.env, ...f.env },
      encoding: 'utf8',
    });
  assert.equal(run().status, 0);
  fs.writeFileSync(path.join(f.repo, 'a.txt'), 'mine\n');
  const second = run();
  assert.equal(second.status, 1);
  assert.match(second.stderr, /never discards work/);
});

test('the sync script holds no destructive git call and never pushes', () => {
  const text = read(SCRIPT);
  const banned =
    /--force|--hard|\breset\b|\bclean\b|'push'|\bstash\b|\bcheckout\b|\brebase\b|--delete|rmSync|unlinkSync/;
  assert.equal(banned.test(text), false);
});
