import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANTIGRAVITY_THREAD_ERROR_STATUS,
  createThreadErrorRowStatusController,
  isFailedProviderThread,
} from '../lib/thread-error-status.ts';

test('isFailedProviderThread matches only visible, active-lifecycle error threads for the target provider', () => {
  assert.equal(
    isFailedProviderThread({ id: 't1', providerId: 'antigravity-pro', status: 'error' }, 'antigravity-pro'),
    true,
  );
  assert.equal(
    isFailedProviderThread({ id: 't2', providerId: 'claude-code', status: 'error' }, 'antigravity-pro'),
    false,
  );
  assert.equal(
    isFailedProviderThread({ id: 't3', providerId: 'antigravity-pro', status: 'idle' }, 'antigravity-pro'),
    false,
  );
  assert.equal(
    isFailedProviderThread({ id: 't4', providerId: 'antigravity-pro', status: 'error', isHidden: true }, 'antigravity-pro'),
    false,
  );
  assert.equal(
    isFailedProviderThread({ id: 't5', providerId: 'antigravity-pro', status: 'error', isArchived: true }, 'antigravity-pro'),
    false,
  );
});

test('controller marks failed antigravity-pro threads, clears on recovery, and avoids redundant writes', () => {
  const calls = [];
  const controller = createThreadErrorRowStatusController('antigravity-pro');
  const detach = controller.attachSetter((threadId, status) => {
    calls.push([threadId, status]);
  });

  controller.syncThreads([
    { id: 'thr_1', providerId: 'antigravity-pro', status: 'error' },
    { id: 'thr_2', providerId: 'claude-code', status: 'error' },
    { id: 'thr_3', providerId: 'antigravity-pro', status: 'idle' },
  ]);
  assert.deepEqual(calls, [['thr_1', ANTIGRAVITY_THREAD_ERROR_STATUS]]);

  // Re-syncing the same failed set should not emit redundant status writes.
  calls.length = 0;
  controller.syncThreads([
    { id: 'thr_1', providerId: 'antigravity-pro', status: 'error' },
    { id: 'thr_3', providerId: 'antigravity-pro', status: 'active' },
  ]);
  assert.deepEqual(calls, []);

  // Recovering thr_1 clears its status while marking newly failed thr_3.
  controller.syncThreads([
    { id: 'thr_1', providerId: 'antigravity-pro', status: 'active' },
    { id: 'thr_3', providerId: 'antigravity-pro', status: 'error' },
  ]);
  assert.deepEqual(calls, [
    ['thr_1', null],
    ['thr_3', ANTIGRAVITY_THREAD_ERROR_STATUS],
  ]);

  // Detaching the content script clears all currently applied statuses.
  calls.length = 0;
  detach();
  assert.deepEqual(calls, [['thr_3', null]]);
});

test('controller reconciles when syncThreads arrives before attachSetter and clears on overlay unmount', () => {
  const calls = [];
  const controller = createThreadErrorRowStatusController('antigravity-pro');

  controller.syncThreads([
    { id: 'thr_early', providerId: 'antigravity-pro', status: 'error' },
  ]);

  const detach = controller.attachSetter((threadId, status) => {
    calls.push([threadId, status]);
  });
  assert.deepEqual(calls, [['thr_early', ANTIGRAVITY_THREAD_ERROR_STATUS]]);

  calls.length = 0;
  controller.clear();
  assert.deepEqual(calls, [['thr_early', null]]);

  calls.length = 0;
  detach();
  assert.deepEqual(calls, []);
});
