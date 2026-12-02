import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeSuite } from '../scripts/slot-shape-report.mjs';

test('summarizeSuite marks pending only for a shape result that is not run', () => {
  assert.deepEqual(summarizeSuite('cache', { ok: true, results: [{ id: 'shape', status: 'pass' }] }), {
    slot: 'cache',
    ok: true,
    pending: false,
    failed: [],
  });
  assert.deepEqual(summarizeSuite('cache', { ok: true, results: [{ id: 'shape', status: 'not_run' }] }), {
    slot: 'cache',
    ok: true,
    pending: true,
    failed: [],
  });
  assert.deepEqual(
    summarizeSuite('tax', {
      ok: false,
      results: [
        { id: 'shape', status: 'pass' },
        { id: 'call', status: 'fail' },
      ],
    }),
    { slot: 'tax', ok: false, pending: false, failed: ['call'] },
  );
  assert.deepEqual(summarizeSuite('pay', { ok: true, results: [{ id: 'call', status: 'pass' }] }), {
    slot: 'pay',
    ok: true,
    pending: false,
    failed: [],
  });
});
