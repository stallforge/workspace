// Runs Biome over the workspace tree except the owner-edited gates file (out of band for format).
import { spawnSync } from 'node:child_process';
import { isMain, WORKSPACE_DIR } from './lib/repos.mjs';

const PATHS = [
  'scripts',
  'test',
  'templates',
  '.github',
  '.cursor',
  '.husky',
  'biome.json',
  'package.json',
  'repos.json',
  'commitlint.config.cjs',
  'README.md',
  'DCO',
  '.gitignore',
  'freeze/OWNER-ACTIONS.md',
];

if (isMain(import.meta.url)) {
  const write = process.argv.includes('--write');
  const result = spawnSync('npx', ['biome', 'check', ...(write ? ['--write'] : []), ...PATHS], {
    cwd: WORKSPACE_DIR,
    stdio: 'inherit',
  });
  process.exit(result.status ?? 1);
}
