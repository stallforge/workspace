// Replaces the `file:../<folder>` dependencies of one package repository by the exact version of the sibling package, after
// checking that the version is on the registry. It never publishes and never reads a token.
// Usage: node scripts/pin-links.mjs --repo <name> [--root <folder>] [--manifest <file>] [--check] [--skip-registry]
//   --check lists the links that remain and exits 1 when there are any; without it the package file and the lock file are updated.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { arg, context, has, isMain, runCommand } from './lib/repos.mjs';

const SECTIONS = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'];
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

export function findLinks(pkg) {
  const found = [];
  for (const section of SECTIONS) {
    for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
      if (typeof spec === 'string' && spec.startsWith('file:')) found.push({ section, name, spec });
    }
  }
  return found;
}

export function pinLinks({ root, manifest, repo, published = () => true, write = true }) {
  const dir = path.join(root, repo.dir);
  const file = path.join(dir, 'package.json');
  const pkg = readJson(file);
  if (pkg === null) throw new Error(`${repo.dir}/package.json is missing or not valid`);
  const changes = [];
  const problems = [];
  for (const link of findLinks(pkg)) {
    const target = path.resolve(dir, link.spec.slice('file:'.length));
    const sibling = manifest.repositories.find((item) => path.resolve(root, item.dir) === target);
    const siblingPkg = sibling === undefined ? null : readJson(path.join(target, 'package.json'));
    if (siblingPkg === null || siblingPkg.name !== link.name) {
      problems.push(`${link.name}: ${link.spec} does not point at a sibling repository with that package name`);
    } else if (siblingPkg.private === true) {
      problems.push(`${link.name}: the sibling ${sibling.name} is private and cannot be a published dependency`);
    } else if (!published(siblingPkg.name, siblingPkg.version)) {
      problems.push(`${siblingPkg.name}@${siblingPkg.version} is not on the registry yet; publish it first`);
    } else {
      pkg[link.section][link.name] = siblingPkg.version;
      changes.push({ ...link, version: siblingPkg.version });
    }
  }
  if (problems.length === 0 && write && changes.length > 0) fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
  return { changes, problems, remaining: findLinks(readJson(file)) };
}

const onRegistry = (name, version) =>
  spawnSync('npm', ['view', `${name}@${version}`, 'version'], { encoding: 'utf8' }).stdout.trim() === version;

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const { root, manifest } = context(argv);
  const repo = manifest.repositories.find((item) => item.name === arg(argv, '--repo'));
  if (repo === undefined) {
    console.error('usage: node scripts/pin-links.mjs --repo <name> [--check] [--skip-registry]');
    process.exit(2);
  }
  if (has(argv, '--check')) {
    const remaining = findLinks(readJson(path.join(root, repo.dir, 'package.json')));
    for (const link of remaining) console.log(`link  ${link.section}  ${link.name}  ${link.spec}`);
    process.exit(remaining.length === 0 ? 0 : 1);
  }
  const outcome = pinLinks({
    root,
    manifest,
    repo,
    published: has(argv, '--skip-registry') ? () => true : onRegistry,
  });
  for (const item of outcome.changes) console.log(`pinned  ${item.name}  ${item.spec} -> ${item.version}`);
  for (const text of outcome.problems) console.log(`FAIL  ${text}`);
  if (outcome.problems.length === 0 && outcome.changes.length > 0) {
    // A full install (not --package-lock-only) so a former file: link becomes a registry tarball in the lockfile.
    const locked = runCommand(['npm', 'install', '--ignore-scripts'], path.join(root, repo.dir), {
      quiet: true,
    });

    if (locked.code !== 0) {
      console.log('FAIL  the lock file update failed');
      process.exit(1);
    }
    console.log('lock file updated');
  }
  if (outcome.changes.length === 0 && outcome.problems.length === 0) console.log('nothing to pin');
  process.exit(outcome.problems.length === 0 ? 0 : 1);
}
