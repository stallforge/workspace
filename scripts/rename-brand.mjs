// Renames the product by changing the brand module in the contracts repository and the scope field in repos.json.
// No other file is touched. Metadata files that still carry the old name (package manifests, README, changelog,
// rules text) are only listed, for the owner to edit by hand. The project has no domain, so there is no domain field.
// Usage: node scripts/rename-brand.mjs --display <Name> --slug <slug> --scope <@scope> [--cli <name>]
//        [--apply] [--root <folder>] [--manifest <file>]   (without --apply nothing is written)
import fs from 'node:fs';
import path from 'node:path';
import { applyBrand, arg, BRAND_FILE, BRAND_KEYS, context, has, isMain, listFiles, parseBrand } from './lib/repos.mjs';

export const RULES = {
  displayName: /^[A-Z][A-Za-z0-9 ]{1,40}$/,
  slug: /^[a-z][a-z0-9-]{1,40}$/,
  packageScope: /^@[a-z][a-z0-9-]{1,40}$/,
  cliName: /^[a-z][a-z0-9-]{1,40}$/,
};

const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function planRename({ root, manifest, manifestFile, next }) {
  for (const key of BRAND_KEYS) {
    if (!RULES[key].test(next[key] ?? '')) throw new Error(`${key} is not valid`);
  }
  const contracts = manifest.repositories.find((repo) => repo.name === 'contracts');
  const brandFile = path.join(root, contracts.dir, BRAND_FILE);
  const oldText = fs.readFileSync(brandFile, 'utf8');
  const old = parseBrand(oldText);
  const brandText = applyBrand(oldText, next);
  if (
    JSON.stringify(parseBrand(brandText)) !== JSON.stringify(Object.fromEntries(BRAND_KEYS.map((k) => [k, next[k]])))
  ) {
    throw new Error('the brand module could not be rewritten cleanly');
  }
  const manifestText = fs
    .readFileSync(manifestFile, 'utf8')
    .replace(/^([ \t]*"scope":[ \t]*")[^"]*(")/m, (_m, a, b) => `${a}${next.packageScope}${b}`);
  if (JSON.parse(manifestText).scope !== next.packageScope) throw new Error('could not rewrite the scope field');
  const skip = [relative(root, brandFile), relative(root, manifestFile)];
  return { brandFile, brandText, manifestFile, manifestText, leftovers: findLeftovers({ root, manifest, old, skip }) };
}

// Folders with no remote (the planning documents) are not scanned.
export function findLeftovers({ root, manifest, old, skip }) {
  const words = BRAND_KEYS.map((key) => old[key].toLowerCase().replace(/^@/, ''));
  const pattern = new RegExp([...new Set(words)].map(escapeRegex).join('|'), 'i');
  const hits = [];
  for (const repo of manifest.repositories) {
    const dir = path.join(root, repo.dir);
    if (repo.remote === null || !fs.existsSync(dir)) continue;
    for (const file of listFiles(dir)) {
      const rel = `${repo.dir}/${file}`;
      if (skip.includes(rel) || file.startsWith('.local/')) continue;
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      if (!text.includes('\u0000') && pattern.test(text)) hits.push(rel);
    }
  }
  return hits;
}

export function applyRename(plan) {
  fs.writeFileSync(plan.brandFile, plan.brandText);
  fs.writeFileSync(plan.manifestFile, plan.manifestText);
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const { root, manifest, manifestFile } = context(argv);
  const slug = arg(argv, '--slug');
  const next = {
    displayName: arg(argv, '--display'),
    slug,
    packageScope: arg(argv, '--scope'),
    cliName: arg(argv, '--cli') ?? slug,
  };
  const plan = planRename({ root, manifest, manifestFile, next });
  if (has(argv, '--apply')) {
    applyRename(plan);
    console.log(`changed ${plan.brandFile} and ${plan.manifestFile}`);
  } else {
    console.log('dry run: nothing was written. Add --apply to change the brand module and the scope field.');
  }
  if (plan.leftovers.length > 0) {
    console.log(`metadata files that still carry the old name, edit them by hand:\n  ${plan.leftovers.join('\n  ')}`);
  }
}
