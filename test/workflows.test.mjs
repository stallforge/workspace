import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_ROOT, WORKSPACE_DIR } from '../scripts/lib/repos.mjs';

const read = (...parts) => fs.readFileSync(path.join(WORKSPACE_DIR, ...parts), 'utf8');
const CROSS = ['.github', 'workflows', 'cross-repo.yml'];
const PUBLISH = ['templates', 'publish.yml'];

const pinned = (text) => text.split('\n').filter((line) => /^\s*-?\s*uses:/.test(line));

test('every action in both workflows is pinned to a full commit SHA', () => {
  for (const file of [CROSS, PUBLISH]) {
    for (const line of pinned(read(...file))) assert.match(line, /uses:\s*[\w.-]+\/[\w./-]+@[0-9a-f]{40}\b/, line);
  }
});

test('the cross-repository workflow is reusable, read-only, hosted and runs sync then test-all', () => {
  const text = read(...CROSS);
  assert.match(text, /workflow_call:/);
  assert.match(text, /contents: read/);
  assert.match(text, /runs-on: ubuntu-latest/);
  assert.match(text, /scripts\/sync\.mjs[^\n]*--clone-only/);
  assert.match(text, /scripts\/test-all\.mjs[^\n]*--install/);
  assert.match(text, /26\.13\.0/);
  assert.match(text, /24\.15\.0/);
  assert.equal(/self-hosted|pull_request_target|repository_dispatch/.test(text), false);
  const secrets = [...text.matchAll(/secrets\.([A-Z_]+)/g)].map((found) => found[1]);
  assert.ok(secrets.length > 0 && secrets.every((name) => name === 'CROSS_REPO_READ_TOKEN'));
});

test('the publish template uses trusted publishing and holds no token', () => {
  const text = read(...PUBLISH);
  assert.match(text, /id-token: write/);
  assert.match(text, /npm publish/);
  assert.equal(/NPM_TOKEN|NODE_AUTH_TOKEN|_authToken|self-hosted/.test(text), false);
});

test('the publish template checks out the file-linked sibling before the install, so the SDK path can install', (t) => {
  const text = read(...PUBLISH);
  const clone = text.indexOf('git clone');
  assert.ok(clone > 0, 'a sibling clone step exists');
  assert.ok(clone < text.indexOf('npm ci --ignore-scripts\n'), 'the sibling is cloned before the install');
  assert.match(text, /--branch "\$GITHUB_REF_NAME"/);
  assert.match(text, /"\.\.\/\$name"/);
  // Run the very expression the step uses against a package that links to ../contracts, and one that links to nothing.
  const expression = /names=\$\(node -p "(.*)"\)/.exec(text)?.[1];
  assert.ok(expression, 'the sibling name expression was found');
  const names = (dependencies) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-publish-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: '@acme/x', version: '1.0.0', dependencies }),
    );
    return spawnSync(process.execPath, ['-p', expression], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  };
  assert.equal(names({ '@acme/contracts': 'file:../contracts' }), 'contracts');
  assert.equal(names({ ajv: '8.20.0' }), '');
});

const copies = [
  ['contracts', CROSS, CROSS],
  ['contracts', ['.github', 'workflows', 'publish.yml'], PUBLISH],
  ['plugin-sdk', ['.github', 'workflows', 'publish.yml'], PUBLISH],
];
for (const [repo, target, source] of copies) {
  const file = path.join(DEFAULT_ROOT, repo, ...target);
  const skip = fs.existsSync(file) ? false : `not run: ${repo}/${target.join('/')} was not found`;
  test(`${repo}/${target.join('/')} is identical to its source in workspace`, { skip }, () => {
    assert.equal(fs.readFileSync(file, 'utf8'), read(...source));
  });
}
