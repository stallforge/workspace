// Puts every repository in its own folder side by side. It never forces anything.
// Usage: node scripts/sync.mjs [--root <folder>] [--manifest <file>] [--dry-run] [--clone-only]
// Repositories with no remote in repos.json are skipped. Missing ones are cloned on the working branch. Existing ones are
// only fast-forwarded when they have no local changes, sit on the working branch and have no commits of their own.
// Anything else is reported and left alone.
// The base URL comes from the environment variable named in repos.json and must carry no credentials.
import fs from 'node:fs';
import path from 'node:path';
import { checkBaseUrl, context, git, has, isMain, remoteUrl } from './lib/repos.mjs';

export const OK_STATES = new Set([
  'cloned',
  'updated',
  'would-clone',
  'would-update',
  'current',
  'ahead',
  'present',
  'skipped',
]);

const firstLine = (text) => text.split('\n')[0];

function updateExisting({ dir, branch, dryRun, cloneOnly }) {
  if (!fs.existsSync(path.join(dir, '.git'))) return ['not-a-repo', 'the folder exists but is not a git repository'];
  if (cloneOnly) return ['present', 'not updated in clone-only mode'];
  if (git(dir, ['status', '--porcelain']).out !== '') return ['dirty', 'has uncommitted changes'];
  const current = git(dir, ['branch', '--show-current']).out;
  if (current !== branch) return ['wrong-branch', `on ${current || 'a detached head'}, expected ${branch}`];
  if (git(dir, ['remote', 'get-url', 'origin']).code !== 0) return ['no-remote', 'no remote named origin'];
  const fetched = git(dir, ['fetch', '--quiet', 'origin', branch]);
  if (fetched.code !== 0) return ['fetch-failed', firstLine(fetched.err)];
  const counts = git(dir, ['rev-list', '--left-right', '--count', `HEAD...origin/${branch}`]).out.split(/\s+/);
  const [ahead, behind] = counts.map(Number);
  if (Number.isNaN(ahead) || Number.isNaN(behind)) return ['failed', 'could not compare with origin'];
  if (ahead > 0 && behind > 0) return ['diverged', `${ahead} local and ${behind} upstream commits`];
  if (ahead > 0) return ['ahead', `${ahead} local commits not pushed`];
  if (behind === 0) return ['current', ''];
  if (dryRun) return ['would-update', `${behind} commits behind`];
  const merged = git(dir, ['merge', '--quiet', '--ff-only', `origin/${branch}`]);
  return merged.code === 0 ? ['updated', `${behind} commits`] : ['failed', firstLine(merged.err)];
}

export function syncAll({ root, manifest, env = process.env, dryRun = false, cloneOnly = false }) {
  return manifest.repositories.map((repo) => {
    const dir = path.join(root, repo.dir);
    const done = ([state, note = '']) => ({ name: repo.name, dir: repo.dir, state, note });
    // A folder with no remote (the planning documents) is never touched, whether or not it exists or is a git repository.
    if (repo.remote === null) return done(['skipped', 'no remote is configured for this folder']);
    if (fs.existsSync(dir)) return done(updateExisting({ dir, branch: manifest.branch, dryRun, cloneOnly }));
    let url;
    try {
      url = remoteUrl(checkBaseUrl(env[manifest.baseUrlEnv], manifest.baseUrlEnv), repo);
    } catch (error) {
      return done(['failed', error.message]);
    }
    if (dryRun) return done(['would-clone']);
    const cloned = git(root, ['clone', '--quiet', '--branch', manifest.branch, '--', url, repo.dir]);
    return cloned.code === 0 ? done(['cloned']) : done(['failed', firstLine(cloned.err)]);
  });
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const { root, manifest } = context(argv);
  const results = syncAll({ root, manifest, dryRun: has(argv, '--dry-run'), cloneOnly: has(argv, '--clone-only') });
  for (const item of results)
    console.log(`${item.state.padEnd(13)} ${item.name}${item.note ? `  (${item.note})` : ''}`);
  const bad = results.filter((item) => !OK_STATES.has(item.state));
  if (bad.length > 0) {
    console.error(`${bad.length} need attention. This script never discards work, so resolve them by hand.`);
    process.exit(1);
  }
}
