import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '../scripts/lib/repos.mjs';
import { changelogSection, compareVersions, parseVersion, runRelease } from '../scripts/release.mjs';

process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_CONFIG_NOSYSTEM = '1';
for (const who of ['AUTHOR', 'COMMITTER']) {
  process.env[`GIT_${who}_NAME`] = 'tester';
  process.env[`GIT_${who}_EMAIL`] = 'tester@example.invalid';
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'scripts', 'release.mjs');
const TEMPLATE = fs.readFileSync(path.join(HERE, '..', 'templates', 'publish.yml'), 'utf8');
const skipSigning =
  spawnSync('ssh-keygen', ['-h']).error?.code === 'ENOENT' ? 'not run: ssh-keygen is not installed' : false;
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const CHANGELOG =
  '# Changelog\n\n## Unreleased\n\n## 0.2.0\n\nAdded the sync command.\n\n### Migration notes\n\nNone.\n';

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-release-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const key = path.join(tmp, 'key');
  if (!skipSigning) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', key]);
  const root = path.join(tmp, 'root');
  const pass = ['node', '-e', 'process.exit(0)'];
  const make = (name) => ({ name, dir: name, remote: `${name}.git`, package: name, install: null, test: pass });
  const manifest = validateManifest({
    scope: '@acme',
    branch: 'active-dev',
    baseUrlEnv: 'TEST_BASE_URL',
    repositories: [make('contracts'), make('plugin-sdk')],
  });
  for (const item of manifest.repositories) {
    const dir = path.join(root, item.dir);
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'active-dev', dir]);
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      `${JSON.stringify({ name: `@acme/${item.name}`, version: '0.1.0', type: 'module' }, null, 2)}\n`,
    );
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG);
    fs.writeFileSync(path.join(dir, '.github', 'workflows', 'publish.yml'), TEMPLATE);
    for (const [name, value] of [
      ['user.signingkey', skipSigning ? 'unused' : key],
      ['gpg.format', 'ssh'],
      ['commit.gpgsign', 'false'],
    ]) {
      git(dir, 'config', name, value);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start');
  }
  const dir = (name) => path.join(root, name);
  const put = (name, file, change) => {
    const full = path.join(dir(name), file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, change(fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : ''));
    git(dir(name), 'add', '-A');
    git(dir(name), 'commit', '-q', '-m', 'change');
  };
  const receipt = path.join(tmp, 'receipt.json');
  const run = (options = {}) => runRelease({ root, manifest, version: '0.2.0', receiptFile: receipt, ...options });
  return { tmp, root, manifest, dir, put, receipt, run };
}

test('version helpers and the changelog section reader', () => {
  assert.deepEqual(parseVersion('0.2.10'), [0, 2, 10]);
  assert.equal(parseVersion('1.2'), null);
  assert.equal(compareVersions([0, 2, 0], [0, 10, 0]), -1);
  assert.match(changelogSection(CHANGELOG, '0.2.0'), /Migration notes/);
  assert.equal(changelogSection(CHANGELOG, '0.3.0'), null);
});

test('a dry run changes nothing and writes a receipt tied to the current heads', (t) => {
  const f = fixture(t);
  const heads = Object.fromEntries(
    f.manifest.repositories.map((item) => [item.dir, git(f.dir(item.dir), 'rev-parse', 'HEAD')]),
  );
  const result = f.run();
  assert.equal(result.ok, true, JSON.stringify(result.failed));
  assert.deepEqual(JSON.parse(fs.readFileSync(f.receipt, 'utf8')), {
    version: '0.2.0',
    groups: {},
    only: null,
    heads,
  });
  for (const item of f.manifest.repositories) {
    assert.equal(git(f.dir(item.dir), 'status', '--porcelain'), '');
    assert.equal(git(f.dir(item.dir), 'tag', '--list'), '');
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir(item.dir), 'package.json'), 'utf8')).version, '0.1.0');
  }
});

const failing = [
  ['lockstep', (f) => f.put('plugin-sdk', 'package.json', (x) => x.replace('0.1.0', '0.1.1'))],
  ['clean', (f) => fs.writeFileSync(path.join(f.dir('contracts'), 'junk.txt'), 'x')],
  ['not-private', (f) => f.put('contracts', 'package.json', (x) => x.replace('"type"', '"private": true,\n  "type"'))],
  ['changelog', (f) => f.put('contracts', 'CHANGELOG.md', () => '# Changelog\n\n## Unreleased\n')],
  ['changelog', (f) => f.put('contracts', 'CHANGELOG.md', (x) => x.replace('### Migration notes', '### Notes'))],
  ['publish-workflow', (f) => f.put('contracts', '.github/workflows/publish.yml', (x) => `${x}\n# NPM_TOKEN\n`)],
  ['publish-workflow', (f) => f.put('contracts', '.github/workflows/publish.yml', () => 'name: publish\n')],
  ['no-token-file', (f) => f.put('contracts', '.npmrc', () => '//registry.example.invalid/:_authToken=x\n')],
  ['signing', (f) => git(f.dir('contracts'), 'config', '--unset', 'user.signingkey')],
  ['tag-free', (f) => git(f.dir('contracts'), 'tag', 'v0.2.0')],
  ['branch', (f) => git(f.dir('contracts'), 'checkout', '-q', '-b', 'other')],
  [
    'tests',
    (f) => {
      f.manifest.repositories[0].test = ['node', '-e', 'process.exit(3)'];
    },
  ],
  ['folder', (f) => fs.rmSync(path.join(f.dir('plugin-sdk'), '.git'), { recursive: true, force: true })],
];
failing.forEach(([id, change], index) => {
  test(`a dry run fails on ${id} (case ${index}), names it and removes any old receipt`, (t) => {
    const f = fixture(t);
    change(f);
    fs.writeFileSync(f.receipt, '{}');
    const result = f.run();
    assert.equal(result.ok, false);
    assert.ok(
      result.failed.some((check) => check.id === id),
      JSON.stringify(result.failed),
    );
    assert.equal(fs.existsSync(f.receipt), false);
  });
});

test('a version that is badly formed or not newer fails', (t) => {
  const f = fixture(t);
  assert.ok(f.run({ version: '1.2' }).failed.some((check) => check.id === 'version-format'));
  // Equal to the current version is a first release until tagged; tag it first so the rule fails.
  git(f.dir('contracts'), 'tag', 'v0.1.0');
  git(f.dir('plugin-sdk'), 'tag', 'v0.1.0');
  assert.ok(f.run({ version: '0.1.0' }).failed.some((check) => check.id === 'version-newer'));
});

function addRepo(f, name, { group, version }) {
  const dir = path.join(f.root, name);
  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'active-dev', dir]);
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ name: `@acme/${name}`, version, type: 'module' }, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG.replace('## 0.2.0', `## ${version}`));
  fs.writeFileSync(path.join(dir, '.github', 'workflows', 'publish.yml'), TEMPLATE);
  for (const [key, value] of [
    ['user.signingkey', 'unused'],
    ['gpg.format', 'ssh'],
    ['commit.gpgsign', 'false'],
  ])
    git(dir, 'config', key, value);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'start');
  f.manifest.repositories.push({
    name,
    dir: name,
    remote: `${name}.git`,
    package: name,
    group,
    install: null,
    test: ['node', '-e', 'process.exit(0)'],
  });
}
const atTarget = (f, name, version) =>
  f.put(name, 'package.json', (x) => x.replace(/"version": "[^"]*"/, `"version": "${version}"`));

test('two groups release at different versions, and a version already at its target passes as a first release', (t) => {
  const f = fixture(t);
  atTarget(f, 'contracts', '0.2.0');
  atTarget(f, 'plugin-sdk', '0.2.0');
  addRepo(f, 'cli', { group: 'tools', version: '0.1.0' });
  const result = f.run({ groupVersions: { tools: '0.1.0' } });
  assert.equal(result.ok, true, JSON.stringify(result.failed));
  assert.ok(result.checks.some((check) => check.id === 'version-newer' && check.detail.includes('first release')));
});

test('a tag-only repository joins when its group is named and refuses a file link', (t) => {
  const f = fixture(t);
  const dir = path.join(f.root, 'runtime');
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'active-dev', dir]);
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ name: '@acme/runtime', version: '0.1.0', private: true, type: 'module' }, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG);
  for (const [key, value] of [
    ['user.signingkey', 'unused'],
    ['gpg.format', 'ssh'],
    ['commit.gpgsign', 'false'],
  ])
    git(dir, 'config', key, value);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'start');
  f.manifest.repositories.push({
    name: 'runtime',
    dir: 'runtime',
    remote: 'runtime.git',
    package: null,
    group: 'runtime',
    install: null,
    test: ['node', '-e', 'process.exit(0)'],
  });
  const ok = f.run({ groupVersions: { runtime: '0.2.0' } });
  assert.equal(ok.ok, true, JSON.stringify(ok.failed));
  assert.ok(ok.checks.some((check) => check.repo === 'runtime' && check.id === 'version-newer'));
  assert.equal(
    ok.checks.some((check) => check.repo === 'runtime' && check.id === 'publish-workflow'),
    false,
  );
  assert.equal(
    ok.checks.some((check) => check.repo === 'runtime' && check.id === 'not-private'),
    false,
  );

  atTarget(f, 'contracts', '0.2.0');
  atTarget(f, 'plugin-sdk', '0.2.0');
  atTarget(f, 'runtime', '0.2.0');
  f.put('runtime', 'package.json', (x) =>
    x.replace('"type"', '"dependencies": { "@acme/contracts": "file:../contracts" },\n  "type"'),
  );
  for (const name of ['contracts', 'plugin-sdk', 'runtime']) git(f.dir(name), 'checkout', '-q', '-b', 'main');
  const tagged = f.run({ mode: 'tag', groupVersions: { runtime: '0.2.0' } });
  assert.ok(
    tagged.failed.some((check) => check.id === 'links-pinned' && check.repo === 'runtime'),
    JSON.stringify(tagged.failed),
  );
});

test('a different version inside one group fails lockstep, and an existing tag turns a first release into not-newer', (t) => {
  const f = fixture(t);
  atTarget(f, 'contracts', '0.2.0');
  atTarget(f, 'plugin-sdk', '0.2.1');
  assert.ok(f.run().failed.some((check) => check.id === 'lockstep'));
  atTarget(f, 'plugin-sdk', '0.2.0');
  git(f.dir('contracts'), 'tag', 'v0.2.0');
  assert.ok(f.run().failed.some((check) => check.id === 'version-newer'));
});

test('--only limits the repositories examined and an unknown name is an error', (t) => {
  const f = fixture(t);
  atTarget(f, 'contracts', '0.2.0');
  const result = f.run({ only: ['contracts'] });
  assert.equal(result.ok, true, JSON.stringify(result.failed));
  assert.ok(result.checks.every((check) => check.repo === '-' || check.repo === 'contracts'));
  assert.throws(() => f.run({ only: ['nope'] }), /unknown repository/);
});

test('tag mode refuses a package that still has a file link, and prepare makes no commit for a repository already at its target', {
  skip: skipSigning,
}, (t) => {
  const f = fixture(t);
  atTarget(f, 'contracts', '0.2.0');
  atTarget(f, 'plugin-sdk', '0.2.0');
  f.put('plugin-sdk', 'package.json', (x) =>
    x.replace('"type"', '"dependencies": { "@acme/contracts": "file:../contracts" },\n  "type"'),
  );
  const heads = () => git(f.dir('contracts'), 'rev-parse', 'HEAD');
  assert.equal(f.run().ok, true);
  const before = heads();
  assert.equal(f.run({ mode: 'prepare' }).ok, true);
  assert.equal(heads(), before, 'no commit for a repository already at its target');
  git(f.dir('contracts'), 'checkout', '-q', '-b', 'main');
  git(f.dir('plugin-sdk'), 'checkout', '-q', '-b', 'main');
  const tagged = f.run({ mode: 'tag' });
  assert.ok(tagged.failed.some((check) => check.id === 'links-pinned' && check.repo === 'plugin-sdk'));
});

test('prepare refuses without a receipt and with a stale receipt', (t) => {
  const f = fixture(t);
  assert.ok(f.run({ mode: 'prepare' }).failed.some((check) => check.id === 'receipt'));
  assert.equal(f.run().ok, true);
  f.put('contracts', 'extra.txt', () => 'later\n');
  const stale = f.run({ mode: 'prepare' });
  assert.ok(stale.failed.some((check) => check.id === 'receipt'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir('contracts'), 'package.json'), 'utf8')).version, '0.1.0');
});

test('prepare commits the version signed and signed off, tag makes signed annotated tags on main, and nothing is pushed', {
  skip: skipSigning,
}, (t) => {
  const f = fixture(t);
  const bare = path.join(f.tmp, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  git(f.dir('contracts'), 'remote', 'add', 'origin', bare);
  assert.equal(f.run().ok, true);
  const prepared = f.run({ mode: 'prepare' });
  assert.equal(prepared.ok, true, JSON.stringify(prepared.failed));
  for (const item of f.manifest.repositories) {
    const dir = f.dir(item.dir);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '0.2.0');
    assert.match(git(dir, 'log', '-1', '--format=%B'), /chore: release 0\.2\.0[\s\S]*Signed-off-by:/);
    assert.match(git(dir, 'cat-file', 'commit', 'HEAD'), /gpgsig/);
    assert.equal(git(dir, 'diff', '--name-only', 'HEAD~1', 'HEAD'), 'package.json');
  }
  assert.ok(f.run({ mode: 'tag' }).failed.some((check) => check.id === 'branch'));
  for (const item of f.manifest.repositories) git(f.dir(item.dir), 'checkout', '-q', '-b', 'main');
  const tagged = f.run({ mode: 'tag' });
  assert.equal(tagged.ok, true, JSON.stringify(tagged.failed));
  for (const item of f.manifest.repositories) {
    const dir = f.dir(item.dir);
    assert.equal(git(dir, 'cat-file', '-t', 'v0.2.0'), 'tag');
    assert.match(git(dir, 'cat-file', 'tag', 'v0.2.0'), /BEGIN SSH SIGNATURE/);
    assert.match(git(dir, 'tag', '-n9', '--list', 'v0.2.0'), /Migration notes/);
  }
  const pushes = tagged.steps.filter((step) => step.includes(' push origin v0.2.0'));
  assert.equal(pushes.length, 2);
  assert.ok(pushes[0].includes('contracts') && pushes[1].includes('plugin-sdk'));
  assert.equal(git(bare, 'for-each-ref'), '');
  assert.ok(f.run({ mode: 'tag' }).failed.some((check) => check.id === 'tag-free'));
});

test('the command line defaults to a dry run and exits 1 when a check fails', (t) => {
  const f = fixture(t);
  f.put('contracts', 'CHANGELOG.md', () => '# Changelog\n');
  const file = path.join(f.tmp, 'repos.json');
  fs.writeFileSync(file, JSON.stringify(f.manifest));
  const out = spawnSync(process.execPath, [SCRIPT, '--version', '0.2.0', '--root', f.root, '--manifest', file], {
    encoding: 'utf8',
  });
  assert.equal(out.status, 1);
  assert.match(out.stdout, /FAIL changelog contracts/);
});

test('the release script never pushes, never publishes, never forces and never reads the environment', () => {
  const text = fs.readFileSync(SCRIPT, 'utf8');
  assert.equal(
    /--force|--hard|\breset\b|'push'|\brebase\b|process\.env|\[\s*'publish'|'npm',\s*'publish'/.test(text),
    false,
  );
});
