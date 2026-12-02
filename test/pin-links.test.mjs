import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateManifest } from '../scripts/lib/repos.mjs';
import { findLinks, pinLinks } from '../scripts/pin-links.mjs';

function tree(t, siblingOverrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, pkg) => {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  };
  put('libs', { name: '@acme/libs', version: '0.2.0', ...siblingOverrides });
  put('tool', {
    name: '@acme/tool',
    version: '0.1.0',
    dependencies: { '@acme/libs': 'file:../libs', left: '1.0.0' },
    devDependencies: { '@acme/libs-dev': 'file:../libs' },
  });
  const repo = (name, pkg) => ({
    name,
    dir: name,
    remote: `${name}.git`,
    package: pkg,
    install: null,
    test: null,
  });
  const manifest = validateManifest({
    scope: '@acme',
    branch: 'active-dev',
    baseUrlEnv: 'TEST_BASE_URL',
    repositories: [repo('libs', 'libs'), repo('tool', 'tool')],
  });
  return { root, manifest, tool: manifest.repositories[1] };
}
const read = (f) => JSON.parse(fs.readFileSync(path.join(f.root, 'tool', 'package.json'), 'utf8'));

test('links are replaced by the exact published version, other dependencies stay, and a link with a foreign name is a problem', (t) => {
  const f = tree(t);
  assert.equal(findLinks(read(f)).length, 2);
  const out = pinLinks({ root: f.root, manifest: f.manifest, repo: f.tool });
  assert.deepEqual(
    out.problems.map((x) => x.includes('@acme/libs-dev')),
    [true],
  );
  assert.equal(read(f).dependencies['@acme/libs'], 'file:../libs', 'nothing is written while a problem exists');
  const pkg = read(f);
  delete pkg.devDependencies;
  fs.writeFileSync(path.join(f.root, 'tool', 'package.json'), JSON.stringify(pkg));
  const done = pinLinks({ root: f.root, manifest: f.manifest, repo: f.tool });
  assert.deepEqual(done.problems, []);
  assert.deepEqual(done.remaining, []);
  assert.deepEqual(read(f).dependencies, { '@acme/libs': '0.2.0', left: '1.0.0' });
});

test('a version that is not on the registry, and a private sibling, stop the pin and change nothing', (t) => {
  const f = tree(t);
  const pkg = read(f);
  delete pkg.devDependencies;
  fs.writeFileSync(path.join(f.root, 'tool', 'package.json'), JSON.stringify(pkg));
  const before = fs.readFileSync(path.join(f.root, 'tool', 'package.json'), 'utf8');
  const missing = pinLinks({ root: f.root, manifest: f.manifest, repo: f.tool, published: () => false });
  assert.match(missing.problems[0], /not on the registry yet/);
  assert.equal(fs.readFileSync(path.join(f.root, 'tool', 'package.json'), 'utf8'), before);
  const g = tree(t, { private: true });
  const gpkg = JSON.parse(fs.readFileSync(path.join(g.root, 'tool', 'package.json'), 'utf8'));
  delete gpkg.devDependencies;
  fs.writeFileSync(path.join(g.root, 'tool', 'package.json'), JSON.stringify(gpkg));
  assert.match(pinLinks({ root: g.root, manifest: g.manifest, repo: g.tool }).problems[0], /private/);
});
