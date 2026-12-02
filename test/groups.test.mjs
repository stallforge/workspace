import assert from 'node:assert/strict';
import test from 'node:test';
import { groupOf, lockstepByGroup, parseGroupVersions, versionFor, versionStatus } from '../scripts/lib/groups.mjs';

test('group versions parse strictly and fall back to the default version', () => {
  assert.deepEqual(parseGroupVersions(['tools=0.1.0', 'platform=0.2.0']), { tools: '0.1.0', platform: '0.2.0' });
  for (const bad of ['tools', 'tools=1.0', 'Tools=1.0.0', '=1.0.0'])
    assert.throws(() => parseGroupVersions([bad]), /group version/);
  assert.equal(groupOf({ name: 'a' }), 'platform');
  assert.equal(versionFor({ name: 'a' }, '0.2.0', { tools: '0.1.0' }), '0.2.0');
  assert.equal(versionFor({ name: 'b', group: 'tools' }, '0.2.0', { tools: '0.1.0' }), '0.1.0');
});

test('lockstep is judged inside each group only', () => {
  const ok = [
    { repo: 'a', group: 'platform', version: '0.2.0' },
    { repo: 'b', group: 'platform', version: '0.2.0' },
    { repo: 'c', group: 'tools', version: '0.1.0' },
  ];
  assert.deepEqual(lockstepByGroup(ok), []);
  const bad = [...ok, { repo: 'd', group: 'tools', version: '0.1.1' }];
  assert.deepEqual(lockstepByGroup(bad), [{ group: 'tools', versions: { c: '0.1.0', d: '0.1.1' } }]);
});

test('a version equal to the current one is a first release only while it was never tagged', () => {
  assert.equal(versionStatus({ current: '0.1.0', target: '0.2.0', tagged: false }), 'ok');
  assert.equal(versionStatus({ current: '0.2.0', target: '0.2.0', tagged: false }), 'first-release');
  assert.equal(versionStatus({ current: '0.2.0', target: '0.2.0', tagged: true }), 'not-newer');
  assert.equal(versionStatus({ current: '0.3.0', target: '0.2.0', tagged: false }), 'not-newer');
});
