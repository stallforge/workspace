// Prepares and verifies a lockstep release. It never pushes, never publishes and never reads a token.
// Usage: node scripts/release.mjs --version <x.y.z> [--mode dry-run|prepare|tag] [--group name=x.y.z] [--only a,b]
//   [--root <folder>] [--manifest <file>]
//   dry-run (default): runs every check and every test command, changes nothing, writes a receipt under .local/.
//   prepare: needs a receipt that matches the current heads; sets the version and makes one signed commit per repository.
//   tag: run on main after the owner merged; makes signed annotated tags and prints the push commands.
// Publishing is done by the publish workflow in each repository through npm trusted publishing.
import fs from 'node:fs';
import path from 'node:path';
import { groupOf, lockstepByGroup, parseGroupVersions, versionFor, versionStatus } from './lib/groups.mjs';
import { arg, context, git, isMain, runCommand, WORKSPACE_DIR } from './lib/repos.mjs';

export const RECEIPT_FILE = path.join(WORKSPACE_DIR, '.local', 'release-dry-run.json');
const TOKEN_TEXT = /NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/;
const LINK_SECTIONS = ['dependencies', 'optionalDependencies', 'peerDependencies'];

const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const allArgs = (argv, name) => {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === name && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      out.push(argv[i + 1]);
      i += 1;
    }
  }
  return out;
};

export function parseVersion(text) {
  const found = /^(\d+)\.(\d+)\.(\d+)$/.exec(text ?? '');
  return found ? found.slice(1).map(Number) : null;
}

export function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/);
  const heading = new RegExp(`^## \\[?${version.replace(/\./g, '\\.')}\\]?(\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return null;
  const next = lines.findIndex((line, i) => i > start && /^## /.test(line));
  return lines
    .slice(start + 1, next < 0 ? lines.length : next)
    .join('\n')
    .trim();
}

function fileLinks(pkg) {
  const found = [];
  for (const section of LINK_SECTIONS) {
    for (const [name, spec] of Object.entries(pkg?.[section] ?? {})) {
      if (typeof spec === 'string' && spec.startsWith('file:')) found.push(`${section}:${name}`);
    }
  }
  return found;
}

/** Package repos always; package-null repos only when their group has an explicit --group target (tag-only). */
export function releaseRepos(manifest, groupVersions = {}) {
  return manifest.repositories.filter((repo) => repo.package !== null || Object.hasOwn(groupVersions, groupOf(repo)));
}

function inspectRepos(root, manifest, version, mode, groupVersions = {}, only = null) {
  const checks = [];
  const add = (id, repo, ok, detail = '') => checks.push({ id, repo, ok, detail });
  let repos = releaseRepos(manifest, groupVersions);
  if (only !== null) {
    const unknown = only.filter((name) => !repos.some((repo) => repo.name === name));
    if (unknown.length > 0) throw new Error(`unknown repository in --only: ${unknown.join(', ')}`);
    repos = repos.filter((repo) => only.includes(repo.name));
  }
  const heads = {};
  const versionRows = [];
  const wantBranch = mode === 'tag' ? 'main' : manifest.branch;
  const wants = [...new Set(repos.map((repo) => versionFor(repo, version, groupVersions)))];
  for (const want of wants.length > 0 ? wants : [version]) {
    add('version-format', '-', parseVersion(want) !== null, 'the version must look like 0.2.0');
  }
  add('packages', '-', repos.length > 0, 'repos.json lists no package repository');
  for (const repo of repos) {
    const tagOnly = repo.package === null;
    const want = versionFor(repo, version, groupVersions);
    const dir = path.join(root, repo.dir);
    if (!fs.existsSync(path.join(dir, '.git'))) {
      add('folder', repo.name, false, `${repo.dir} is not a git repository`);
      continue;
    }
    heads[repo.dir] = git(dir, ['rev-parse', 'HEAD']).out;
    const branch = git(dir, ['branch', '--show-current']).out;
    add('branch', repo.name, branch === wantBranch, `on ${branch || 'no branch'}, expected ${wantBranch}`);
    add('clean', repo.name, git(dir, ['status', '--porcelain']).out === '', 'uncommitted or untracked files');
    const pkg = readJson(path.join(dir, 'package.json'));
    add('package-json', repo.name, pkg !== null, 'package.json is missing or not valid');
    if (pkg) {
      if (tagOnly) {
        add(
          'name',
          repo.name,
          typeof pkg.name === 'string' && pkg.name.startsWith(`${manifest.scope}/`),
          `the package name is ${pkg.name}`,
        );
      } else {
        add('name', repo.name, pkg.name === `${manifest.scope}/${repo.package}`, `the package name is ${pkg.name}`);
        add(
          'not-private',
          repo.name,
          pkg.private !== true,
          'package.json has private set; the owner clears it at the freeze gate',
        );
      }
      versionRows.push({ repo: repo.name, group: groupOf(repo), version: pkg.version });
      const tagged = git(dir, ['tag', '--list', `v${pkg.version}`]).out !== '';
      const status = versionStatus({ current: pkg.version, target: want, tagged });
      if (mode === 'tag') {
        add('version-set', repo.name, pkg.version === want, `package.json says ${pkg.version}, expected ${want}`);
      } else {
        const detail =
          status === 'first-release'
            ? `${pkg.version} equals ${want} (first release)`
            : status === 'ok'
              ? `${pkg.version} is below ${want}`
              : `${pkg.version} is not below ${want}`;
        add('version-newer', repo.name, status !== 'not-newer', detail);
      }
      if (mode === 'tag') {
        const links = fileLinks(pkg);
        add(
          'links-pinned',
          repo.name,
          links.length === 0,
          links.length === 0 ? '' : `file links remain; run node scripts/pin-links.mjs --repo ${repo.name}`,
        );
      }
    }
    const log = readText(path.join(dir, 'CHANGELOG.md'));
    const section = log === null || parseVersion(want) === null ? null : changelogSection(log, want);
    const detail = `CHANGELOG.md needs a section for ${want} with a Migration notes heading`;
    add('changelog', repo.name, section?.includes('### Migration notes'), detail);
    if (!tagOnly) {
      const flow = readText(path.join(dir, '.github', 'workflows', 'publish.yml'));
      const flowOk = flow !== null && /id-token:\s*write/.test(flow) && !TOKEN_TEXT.test(flow);
      add('publish-workflow', repo.name, flowOk, 'publish.yml must exist, request id-token write and name no token');
    }
    const npmrc = readText(path.join(dir, '.npmrc'));
    add('no-token-file', repo.name, npmrc === null || !TOKEN_TEXT.test(npmrc), '.npmrc holds a token');
    add(
      'signing',
      repo.name,
      git(dir, ['config', '--get', 'user.signingkey']).out !== '',
      'user.signingkey is not set',
    );
    add('tag-free', repo.name, git(dir, ['tag', '--list', `v${want}`]).out === '', `tag v${want} already exists`);
    if (mode === 'dry-run') {
      if (repo.test === null) add('tests', repo.name, false, 'no test command in repos.json');
      else {
        const ran = runCommand(repo.test, dir, { quiet: true });
        add(
          'tests',
          repo.name,
          ran.code === 0,
          `the test command exited with ${ran.code}${ran.error ? ` (${ran.error})` : ''}`,
        );
      }
    }
  }
  const badGroups = lockstepByGroup(versionRows);
  if (badGroups.length === 0) {
    add('lockstep', '-', true, versionRows.map((row) => `${row.group} ${row.version}`).join(', '));
  } else {
    for (const item of badGroups) {
      add('lockstep', '-', false, `group ${item.group} versions differ: ${JSON.stringify(item.versions)}`);
    }
  }
  return { checks, heads, repos };
}

function receiptCheck(file, version, heads, groupVersions, only) {
  const receipt = readJson(file);
  const same =
    receipt !== null &&
    receipt.version === version &&
    JSON.stringify(receipt.groups ?? {}) === JSON.stringify(groupVersions) &&
    JSON.stringify(receipt.only ?? null) === JSON.stringify(only) &&
    JSON.stringify(receipt.heads) === JSON.stringify(heads);
  return {
    id: 'receipt',
    repo: '-',
    ok: same,
    detail: 'run a dry run for this version first; the receipt must match the current heads',
  };
}

function prepareRepo(root, repo, version, result) {
  const dir = path.join(root, repo.dir);
  const file = path.join(dir, 'package.json');
  const current = readJson(file)?.version;
  if (current === version) {
    result.steps.push(`already at ${version} in ${repo.dir}`);
    return;
  }
  const bumped = fs
    .readFileSync(file, 'utf8')
    .replace(/^(\s*"version":\s*")[^"]*(")/m, (_m, a, b) => `${a}${version}${b}`);
  if (JSON.parse(bumped).version !== version) throw new Error(`could not set the version in ${repo.dir}`);
  fs.writeFileSync(file, bumped);
  const staged = ['package.json'];
  if (fs.existsSync(path.join(dir, 'package-lock.json'))) {
    const locked = runCommand(['npm', 'install', '--package-lock-only', '--ignore-scripts'], dir, { quiet: true });
    if (locked.code !== 0) throw new Error(`the lock file update failed in ${repo.dir}`);
    staged.push('package-lock.json');
  }
  git(dir, ['add', ...staged]);
  const made = git(dir, ['commit', '--quiet', '--signoff', '-S', '-m', `chore: release ${version}`]);
  if (made.code !== 0) throw new Error(`the commit failed in ${repo.dir}: ${made.err.split('\n')[0]}`);
  result.steps.push(`committed the version ${version} in ${repo.dir}`);
}

function tagRepo(root, repo, version, result) {
  const dir = path.join(root, repo.dir);
  const section = changelogSection(readText(path.join(dir, 'CHANGELOG.md')), version);
  // Keep markdown headings: git's default cleanup drops lines that start with '#'.
  const messageFile = path.join(dir, '.git', `release-tag-v${version}.msg`);
  fs.writeFileSync(messageFile, `Release ${version}\n\n${section}\n`);
  try {
    const made = git(dir, ['tag', '-s', '-a', '--cleanup=verbatim', `v${version}`, '-F', messageFile]);
    if (made.code !== 0) throw new Error(`the tag failed in ${repo.dir}: ${made.err.split('\n')[0]}`);
  } finally {
    fs.rmSync(messageFile, { force: true });
  }
  result.steps.push(`tagged v${version} in ${repo.dir}`);
}

export function runRelease({
  root,
  manifest,
  version,
  mode = 'dry-run',
  receiptFile = RECEIPT_FILE,
  groupVersions = {},
  only = null,
}) {
  if (!['dry-run', 'prepare', 'tag'].includes(mode)) throw new Error(`unknown mode ${mode}`);
  const { checks, heads, repos } = inspectRepos(root, manifest, version, mode, groupVersions, only);
  if (mode === 'prepare') checks.push(receiptCheck(receiptFile, version, heads, groupVersions, only));
  const failed = checks.filter((check) => !check.ok);
  const result = { ok: failed.length === 0, mode, version, checks, failed, steps: [] };
  if (!result.ok) {
    if (mode === 'dry-run') fs.rmSync(receiptFile, { force: true });
    return result;
  }
  try {
    if (mode === 'dry-run') {
      fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
      fs.writeFileSync(receiptFile, `${JSON.stringify({ version, groups: groupVersions, only, heads }, null, 2)}\n`);
      result.steps.push(
        `would set versions in: ${repos.map((repo) => `${repo.dir}@${versionFor(repo, version, groupVersions)}`).join(', ')}`,
      );
      result.steps.push(
        `would commit a release message in each that needs a bump, signed and signed off, on ${manifest.branch}`,
      );
      result.steps.push('then the owner merges each repository into main by pull request');
      result.steps.push('then run this script with --mode tag on main to make signed annotated tags');
      result.steps.push('then the owner pushes each tag in order; the publish workflow does the publishing');
    } else if (mode === 'prepare') {
      for (const repo of repos) prepareRepo(root, repo, versionFor(repo, version, groupVersions), result);
    } else {
      for (const repo of repos) tagRepo(root, repo, versionFor(repo, version, groupVersions), result);
      for (const repo of repos) {
        const want = versionFor(repo, version, groupVersions);
        result.steps.push(
          `git -C ${path.join(root, repo.dir)} push origin v${want}  (wait for the previous publish job first)`,
        );
      }
    }
  } catch (error) {
    result.ok = false;
    result.failed.push({
      id: mode,
      repo: '-',
      ok: false,
      detail: `${error.message}. Nothing was undone, so check each repository by hand`,
    });
  }
  return result;
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const { root, manifest } = context(argv);
  const onlyText = arg(argv, '--only');
  const result = runRelease({
    root,
    manifest,
    version: arg(argv, '--version'),
    mode: arg(argv, '--mode') ?? 'dry-run',
    groupVersions: parseGroupVersions(allArgs(argv, '--group')),
    only:
      onlyText === null
        ? null
        : onlyText
            .split(',')
            .map((name) => name.trim())
            .filter(Boolean),
  });
  for (const check of result.checks)
    console.log(`${check.ok ? 'ok  ' : 'FAIL'} ${check.id} ${check.repo}${check.ok ? '' : `: ${check.detail}`}`);
  for (const check of result.failed.filter((item) => !result.checks.includes(item)))
    console.log(`FAIL ${check.id}: ${check.detail}`);
  for (const step of result.steps) console.log(`  ${step}`);
  process.exit(result.ok ? 0 : 1);
}
