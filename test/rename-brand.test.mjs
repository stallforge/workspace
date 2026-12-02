import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { listFiles, parseBrand, validateManifest } from '../scripts/lib/repos.mjs';
import { applyRename, planRename } from '../scripts/rename-brand.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'rename-brand.mjs');
const BRAND =
  "export const brand = Object.freeze({\n  displayName: 'Oldname',\n  slug: 'oldname',\n  packageScope: '@oldname',\n  cliName: 'oldname',\n});\nexport function brandLiterals(value = brand) {\n  return [value.slug];\n}\n";
const NEXT = { displayName: 'Newname', slug: 'newname', packageScope: '@newname', cliName: 'newname' };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-rename-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rest = { install: null, test: null };
  // The same four-entry list is written to disk and used in memory, so both pass validation.
  const manifest = validateManifest({
    scope: '@oldname',
    branch: 'active-dev',
    baseUrlEnv: 'REPOS_BASE_URL',
    repositories: [
      { name: 'docs', dir: 'docs-folder', remote: null, package: null, ...rest },
      { name: 'contracts', dir: 'contracts', remote: 'contracts.git', package: 'contracts', ...rest },
      { name: 'plugin-sdk', dir: 'plugin-sdk', remote: 'plugin-sdk.git', package: 'plugin-sdk', ...rest },
      { name: 'workspace', dir: 'workspace', remote: 'workspace.git', package: null, ...rest },
    ],
  });
  const files = {
    'contracts/src/brand/index.mjs': BRAND,
    'contracts/package.json': '{ "name": "@oldname/contracts" }\n',
    'contracts/src/other.mjs': 'export const x = 1;\n',
    'plugin-sdk/package.json': '{ "name": "@oldname/plugin-sdk" }\n',
    'workspace/README.md': 'Notes about oldname.\n',
    'workspace/package.json': '{ "name": "workspace" }\n',
    'docs-folder/readme.md': 'Planning text that says oldname many times.\n',
    'workspace/repos.json': `${JSON.stringify(manifest, null, 2)}\n`,
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return { root, manifest, manifestFile: path.join(root, 'workspace', 'repos.json') };
}

const snapshot = (root) =>
  Object.fromEntries(
    listFiles(root).map((file) => [
      file,
      createHash('sha256')
        .update(fs.readFileSync(path.join(root, file)))
        .digest('hex'),
    ]),
  );
const changed = (a, b) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => a[key] !== b[key]).sort();

test('apply changes only the brand module and the scope field, and lists the leftovers', (t) => {
  const f = fixture(t);
  const before = snapshot(f.root);
  const plan = planRename({ root: f.root, manifest: f.manifest, manifestFile: f.manifestFile, next: NEXT });
  assert.deepEqual(snapshot(f.root), before, 'planning writes nothing');
  applyRename(plan);
  assert.deepEqual(changed(before, snapshot(f.root)), ['contracts/src/brand/index.mjs', 'workspace/repos.json']);
  assert.deepEqual(parseBrand(fs.readFileSync(path.join(f.root, 'contracts/src/brand/index.mjs'), 'utf8')), NEXT);
  assert.match(
    fs.readFileSync(path.join(f.root, 'contracts/src/brand/index.mjs'), 'utf8'),
    /export function brandLiterals/,
  );
  const repos = JSON.parse(fs.readFileSync(f.manifestFile, 'utf8'));
  assert.equal(repos.scope, '@newname');
  assert.deepEqual({ ...repos, scope: '@oldname' }, f.manifest);
  assert.equal(repos.repositories.length, 4);
  assert.deepEqual(plan.leftovers, ['contracts/package.json', 'plugin-sdk/package.json', 'workspace/README.md']);
});

test('the command line writes nothing without --apply and exactly two files with it', (t) => {
  const f = fixture(t);
  const before = snapshot(f.root);
  const args = [
    '--root',
    f.root,
    '--manifest',
    f.manifestFile,
    '--display',
    'Newname',
    '--slug',
    'newname',
    '--scope',
    '@newname',
  ];
  const dry = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /dry run/);
  assert.deepEqual(snapshot(f.root), before);
  assert.equal(spawnSync(process.execPath, [SCRIPT, ...args, '--apply'], { encoding: 'utf8' }).status, 0);
  assert.deepEqual(changed(before, snapshot(f.root)), ['contracts/src/brand/index.mjs', 'workspace/repos.json']);
});

test('invalid names are rejected and nothing changes', (t) => {
  const f = fixture(t);
  const before = snapshot(f.root);
  const bad = [{ slug: "a'b" }, { packageScope: 'newname' }, { displayName: 'lower' }, { cliName: 'Bad Name' }];
  for (const override of bad) {
    assert.throws(
      () =>
        planRename({
          root: f.root,
          manifest: f.manifest,
          manifestFile: f.manifestFile,
          next: { ...NEXT, ...override },
        }),
      /is not valid/,
    );
  }
  assert.throws(() => parseBrand('export const brand = {};'), /has no displayName/);
  assert.deepEqual(snapshot(f.root), before);
});
