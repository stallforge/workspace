// Version groups for the lockstep release: repositories of one group share a version; groups are independent.
export const DEFAULT_GROUP = 'platform';
export const groupOf = (repo) => repo.group ?? DEFAULT_GROUP;

export function parseGroupVersions(values) {
  const out = {};
  for (const text of values) {
    const found = /^([a-z][a-z0-9-]*)=(\d+\.\d+\.\d+)$/.exec(text);
    if (found === null) throw new Error(`a group version must look like tools=0.1.0, got "${text}"`);
    out[found[1]] = found[2];
  }
  return out;
}

export const versionFor = (repo, version, groupVersions = {}) => groupVersions[groupOf(repo)] ?? version;

const triple = (text) => String(text).split('.').map(Number);
const compare = (a, b) => {
  const x = triple(a);
  const y = triple(b);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};

// versions: [{ repo: 'name', group: 'platform', version: '0.2.0' }]. Returns the groups whose members differ.
export function lockstepByGroup(versions) {
  const groups = new Map();
  for (const item of versions) {
    if (!groups.has(item.group)) groups.set(item.group, new Map());
    groups.get(item.group).set(item.repo, item.version);
  }
  return [...groups]
    .filter(([, members]) => new Set(members.values()).size > 1)
    .map(([group, members]) => ({ group, versions: Object.fromEntries(members) }));
}

// current below target: ok. Equal to target: ok only for a first release (no tag v<current> in that repository).
export function versionStatus({ current, target, tagged }) {
  const order = compare(current, target);
  if (order < 0) return 'ok';
  if (order === 0 && !tagged) return 'first-release';
  return 'not-newer';
}
