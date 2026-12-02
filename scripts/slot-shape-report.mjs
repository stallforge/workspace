// Runs every slot suite of the registry on its reference plugin and prints a JSON report; a slot whose suite reports the shape
// result as not run is "pending". Usage: node scripts/slot-shape-report.mjs --sdk <plugin-sdk folder> --contracts <contracts folder>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { arg, isMain } from './lib/repos.mjs';

export function summarizeSuite(slot, outcome) {
  const results = outcome?.results ?? [];
  return {
    slot,
    ok: outcome?.ok === true,
    pending: results.some((item) => item.id === 'shape' && item.status === 'not_run'),
    failed: results.filter((item) => item.status === 'fail').map((item) => item.id),
  };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const sdk = path.resolve(arg(argv, '--sdk') ?? '../plugin-sdk');
  const contracts = path.resolve(arg(argv, '--contracts') ?? '../contracts');
  const names = JSON.parse(fs.readFileSync(path.join(contracts, 'slots.json'), 'utf8')).slots.map((slot) => slot.name);
  const { runSlotSuite } = await import(pathToFileURL(path.join(sdk, 'src/slot-suite.mjs')).href);
  const { referenceDir } = await import(pathToFileURL(path.join(sdk, 'tools/lib/reference.mjs')).href);
  const slots = [];
  for (const name of names) slots.push(summarizeSuite(name, await runSlotSuite(name, referenceDir(sdk, name))));
  console.log(JSON.stringify({ slots }, null, 2));
  process.exit(slots.every((item) => item.ok && !item.pending) ? 0 : 1);
}
