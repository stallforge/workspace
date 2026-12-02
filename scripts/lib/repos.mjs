// Shared helpers for the workspace scripts: manifest, safe git calls, base URL check, command runner.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const WORKSPACE_DIR = path.resolve(here, '..', '..');
export const DEFAULT_ROOT = path.resolve(WORKSPACE_DIR, '..');
export const MANIFEST_FILE = path.join(WORKSPACE_DIR, 'repos.json');
export const BRAND_FILE = 'src/brand/index.mjs';
export const BRAND_KEYS = ['displayName', 'slug', 'packageScope', 'cliName'];

const PLAIN = /^[a-z0-9][a-z0-9._-]*$/;
const isCommand = (value) => Array.isArray(value) && value.length > 0 && value.every((x) => typeof x === 'string' && x);

export function validateManifest(manifest) {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('repos.json must be an object');
  const problems = [];
  const bad = (field, rule) => problems.push(`${field}: ${rule}`);
  if (!/^@[a-z0-9][a-z0-9-]*$/.test(manifest.scope ?? '')) bad('scope', 'must look like @name');
  if (!PLAIN.test(manifest.branch ?? '')) bad('branch', 'must be a branch name');
  if (!/^[A-Z][A-Z0-9_]*$/.test(manifest.baseUrlEnv ?? '')) bad('baseUrlEnv', 'must be an environment variable name');
  if (!Array.isArray(manifest.repositories) || manifest.repositories.length === 0) {
    bad('repositories', 'must be a non-empty list');
  }
  const seen = { name: new Set(), dir: new Set() };
  (Array.isArray(manifest.repositories) ? manifest.repositories : []).forEach((repo, i) => {
    const at = `repositories[${i}]`;
    for (const key of ['name', 'dir']) {
      if (!PLAIN.test(repo?.[key] ?? '')) bad(`${at}.${key}`, 'must be a plain folder-style name');
      else if (seen[key].has(repo[key])) bad(`${at}.${key}`, 'must be unique');
      else seen[key].add(repo[key]);
    }
    if (repo?.remote !== null && !/^[a-z0-9][a-z0-9._-]*\.git$/.test(repo?.remote ?? '')) {
      bad(`${at}.remote`, 'must be null or look like name.git');
    }
    if (repo?.package !== null && !PLAIN.test(repo?.package ?? ''))
      bad(`${at}.package`, 'must be null or a plain name');
    for (const key of ['install', 'test']) {
      if (repo?.[key] !== null && !isCommand(repo?.[key])) bad(`${at}.${key}`, 'must be null or a list of strings');
    }
  });
  if (problems.length > 0) throw new Error(`repos.json is not valid:\n${problems.join('\n')}`);
  return manifest;
}

export function loadManifest(file = MANIFEST_FILE) {
  return validateManifest(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export const arg = (argv, name) => {
  const at = argv.indexOf(name);
  return at >= 0 && argv[at + 1] && !argv[at + 1].startsWith('--') ? argv[at + 1] : null;
};
export const has = (argv, name) => argv.includes(name);
export const isMain = (metaUrl) => path.resolve(process.argv[1] ?? '') === fileURLToPath(metaUrl);

export function context(argv) {
  const root = arg(argv, '--root');
  const file = arg(argv, '--manifest');
  const manifestFile = file ? path.resolve(file) : MANIFEST_FILE;
  return { root: root ? path.resolve(root) : DEFAULT_ROOT, manifestFile, manifest: loadManifest(manifestFile) };
}

// The error text never repeats the value, because the value may hold a secret.
export function checkBaseUrl(value, envName = 'the base URL variable') {
  if (!value) throw new Error(`set ${envName} to the URL of the folder that holds the repositories`);
  const trimmed = value.replace(/\/+$/, '');
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:/.test(trimmed)) {
    if (!trimmed.startsWith('git@')) throw new Error(`${envName} must not carry credentials`);
    return trimmed;
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`${envName} is not a valid URL`);
  }
  if (!['https:', 'ssh:', 'file:'].includes(url.protocol)) throw new Error(`${envName} must use https, ssh or file`);
  if (url.search || url.hash) throw new Error(`${envName} must be a plain folder URL`);
  const sshUser = url.protocol === 'ssh:' && url.username === 'git' && url.password === '';
  if ((url.username || url.password) && !sshUser) throw new Error(`${envName} must not carry credentials`);
  return trimmed;
}

export const remoteUrl = (base, repo) => `${base}/${repo.remote}`;

// Never prompts, so a missing credential fails fast instead of hanging.
export function git(dir, args) {
  const result = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C' },
  });
  return { code: result.status ?? 1, out: (result.stdout ?? '').trim(), err: (result.stderr ?? '').trim() };
}

// A command is a list of strings and runs without a shell.
export function runCommand(argv, cwd, { quiet = false } = {}) {
  const result = spawnSync(argv[0], argv.slice(1), { cwd, stdio: quiet ? 'pipe' : 'inherit' });
  return { code: result.status ?? 1, error: result.error?.message ?? null };
}

export function listFiles(root, dir = root, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(root, full, out);
    else if (entry.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'));
  }
  return out.sort();
}

export function parseBrand(text) {
  const brand = {};
  for (const key of BRAND_KEYS) {
    const found = new RegExp(`^[ \\t]*${key}:[ \\t]*'([^']*)'`, 'm').exec(text);
    if (!found) throw new Error(`the brand module has no ${key} line`);
    brand[key] = found[1];
  }
  return brand;
}

export function applyBrand(text, next) {
  let out = text;
  for (const key of BRAND_KEYS) {
    out = out.replace(new RegExp(`^([ \\t]*${key}:[ \\t]*')[^']*(')`, 'm'), (_m, a, b) => `${a}${next[key]}${b}`);
  }
  return out;
}
