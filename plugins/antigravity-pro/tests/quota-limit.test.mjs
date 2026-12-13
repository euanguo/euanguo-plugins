import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createQuotaLimitTracker, parseQuotaNotice } from '../lib/quota-limit.ts';
import { sessionParams, setupFakeAgy, withHost } from './host-bridge-fixture.mjs';

const agentFixture = fileURLToPath(new URL('./fake-acp.mjs', import.meta.url));
const NOTICE = '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h53m16s.\n';
const RESET_MS = ((2 * 60 + 53) * 60 + 16) * 1000;

test('parseQuotaNotice reads agy quota notices and their reset time', () => {
  assert.deepEqual(parseQuotaNotice(NOTICE, 1_000), {
    message: NOTICE.trim(),
    resetsAtMs: 1_000 + RESET_MS,
  });
  assert.equal(parseQuotaNotice('⚠️ Model quota exceeded. Resets in 1d 2h', 0).resetsAtMs, 26 * 3_600_000);
  assert.equal(parseQuotaNotice('⚠ Individual quota reached.', 0).resetsAtMs, null);
  for (const ambiguous of [
    '⚠ Quota exceeded. Resets in 5ms.',
    '⚠ Quota exceeded. Resets in 2 months.',
    '⚠ Quota exceeded. Resets in 1st cycle.',
    '⚠ Quota exceeded. Resets in 2 hours 30 minutes.',
    '⚠ Quota exceeded. Resets in 2h 30 months.',
    `⚠ Quota exceeded. Resets in ${'9'.repeat(25)}d.`,
    `⚠ Quota exceeded. Resets in ${'9'.repeat(310)}s.`,
    '⚠ Quota exceeded. Resets in 366d.',
  ]) {
    const parsed = parseQuotaNotice(ambiguous, 1_700_000_000_000);
    assert.ok(parsed, ambiguous);
    assert.equal(parsed.resetsAtMs, null, ambiguous);
  }
  for (const text of [
    'Quota for Gemini is at 98%, it resets in 2h. Continuing.',
    '⚠ The build failed.',
    '⚠ Quota check passed.',
    `⚠ quota ${'x'.repeat(700)}`,
    '',
  ]) {
    assert.equal(parseQuotaNotice(text, 0), null, text);
  }
});

const text = value => ({ kind: 'item.textDelta', key: { channel: 'assistant' }, channel: 'agentMessage', text: value });
const close = { kind: 'item.textClose', key: { channel: 'assistant' }, channel: 'agentMessage' };
const boundary = { kind: 'turn.boundary', status: 'completed', claimIfIdle: true };

test('a turn that ends on the quota notice fails as a rate limit with the reported reset', () => {
  const tracker = createQuotaLimitTracker({ now: () => 5_000 });
  tracker.processDeltas('t', [{ kind: 'turn.open' }, text(NOTICE.slice(0, 10))]);
  const out = tracker.processDeltas('t', [text(NOTICE.slice(10)), close, boundary]);
  assert.deepEqual(out.slice(0, 2), [text(NOTICE.slice(10)), close]);
  assert.deepEqual(out[2], {
    kind: 'provider.rateLimits',
    rateLimits: {
      providerId: 'antigravity-pro', status: 'blocked', kind: 'subscription-window',
      windows: [{ providerKey: 'antigravity-quota', label: 'Antigravity quota', status: 'blocked', resetsAtMs: 5_000 + RESET_MS }],
      reachedReason: NOTICE.trim(), overageStatus: null, overageReason: null,
    },
  });
  assert.deepEqual(out[3], {
    kind: 'provider.error', message: NOTICE.trim(),
    errorInfo: { category: 'rate-limit', providerCode: 'quota_reached', httpStatusCode: 429 },
  });
  assert.deepEqual(out[4], { ...boundary, status: 'failed', error: { message: NOTICE.trim() } });

  // The next normal turn clears the blocked snapshot so a later failure never reads a stale reset.
  const next = tracker.processDeltas('t', [{ kind: 'turn.open' }, text('done'), close, boundary]);
  assert.equal(next.at(-2).rateLimits.status, 'allowed');
  assert.deepEqual(next.at(-1), boundary);
  const after = [{ kind: 'turn.open' }, text('done'), close, boundary];
  assert.equal(tracker.processDeltas('t', after), after);
});

test('quota text followed by more work, interrupted turns and other threads stay untouched', () => {
  const tracker = createQuotaLimitTracker({ now: () => 0 });
  const followed = [
    text(NOTICE), close,
    { kind: 'item.open', key: { channel: 'tool' }, item: { type: 'commandExecution' } },
    boundary,
  ];
  assert.equal(tracker.processDeltas('a', followed), followed);
  tracker.processDeltas('b', [text(NOTICE), close]);
  const other = [boundary];
  assert.equal(tracker.processDeltas('c', other), other);
  const interrupted = [{ ...boundary, status: 'interrupted' }];
  assert.equal(tracker.processDeltas('b', interrupted), interrupted);
});

test('a tool call that arrives already closed after the notice leaves the turn alone', () => {
  const tracker = createQuotaLimitTracker({ now: () => 0 });
  const closedTool = {
    kind: 'item.close', key: { providerItemId: 'call-1' }, status: 'completed',
    item: { type: 'commandExecution' },
  };
  const followed = [{ kind: 'turn.open' }, text(NOTICE), close, closedTool, boundary];
  assert.equal(tracker.processDeltas('t', followed), followed);
  const plan = { kind: 'item.close', key: { channel: 'plan-steps' }, status: 'completed', item: { type: 'planSteps', steps: [] } };
  const planned = [{ kind: 'turn.open' }, text(NOTICE), close, plan, boundary];
  assert.equal(tracker.processDeltas('t', planned), planned);
});

test('the tracker holds no state for idle threads, ended sessions or discarded threads', () => {
  const tracker = createQuotaLimitTracker({ now: () => 0 });
  for (let index = 0; index < 50; index += 1) {
    tracker.processDeltas(`done-${index}`, [{ kind: 'turn.open' }, text('done'), close, boundary]);
  }
  assert.equal(tracker.trackedThreadCount(), 0);

  tracker.processDeltas('ended', [{ kind: 'turn.open' }, text('partial')]);
  assert.equal(tracker.trackedThreadCount(), 1);
  tracker.processDeltas('ended', [{ kind: 'session.ended' }]);
  assert.equal(tracker.trackedThreadCount(), 0);

  tracker.processDeltas('stopped', [text(NOTICE)]);
  tracker.onThreadStop('stopped');
  assert.equal(tracker.trackedThreadCount(), 0);
  assert.equal(tracker.processDeltas('stopped', [boundary])[0], boundary);

  // A blocked thread is remembered until its next normal turn, or until it is discarded.
  tracker.processDeltas('blocked', [{ kind: 'turn.open' }, text(NOTICE), close, boundary]);
  assert.equal(tracker.trackedThreadCount(), 1);
  tracker.onThreadStop('blocked');
  const unblocked = tracker.processDeltas('blocked', [{ kind: 'turn.open' }, text('done'), close, boundary]);
  assert.ok(unblocked.some(delta => delta.rateLimits?.status === 'allowed'));
  assert.equal(tracker.trackedThreadCount(), 0);
  tracker.processDeltas('discarded', [{ kind: 'turn.open' }, text(NOTICE), close, boundary]);
  tracker.forgetThread('discarded');
  assert.equal(tracker.trackedThreadCount(), 0);

  // Blocked thread memory is capped even when stopped threads are never discarded.
  for (let index = 0; index < 600; index += 1) {
    tracker.processDeltas(`quota-${index}`, [{ kind: 'turn.open' }, text(NOTICE), close, boundary]);
  }
  assert.equal(tracker.trackedThreadCount(), 512);
});

test('the host bridge fails agy quota turns and leaves quota prose alone', { skip: process.platform === 'win32' }, async t => {
  const { root, env } = setupFakeAgy(t, agentFixture);
  const sessionUuid = '9a6a33d2-0afa-4caa-9e67-30de71f632d5';
  await withHost({ ...env, FAKE_ACP_SESSION_ID: sessionUuid }, async ({ call, messages, waitFor }) => {
    const params = sessionParams(root);
    const started = await call('thread/start', params);
    const providerThreadId = started.result?.providerThreadId;
    assert.equal(providerThreadId, sessionUuid, JSON.stringify(started));

    async function runTurn(clientRequestId, prompt) {
      const from = messages.length;
      const turn = await call('turn/start', { ...params, providerThreadId, clientRequestId, input: [{ type: 'text', text: prompt }] });
      assert.ok(turn.result, JSON.stringify(turn));
      await waitFor(message => messages.indexOf(message) >= from && message.params?.deltas?.some(delta => delta.kind === 'turn.boundary'));
      return messages.slice(from).flatMap(message => message.params?.deltas ?? []);
    }

    // Write an auto-compaction CHECKPOINT on the same turn as the quota notice to verify
    // synthetic compaction items do not clear the buffered quota notice.
    const transcriptDir = join(root, 'home', '.gemini', 'antigravity-cli', 'brain', sessionUuid, '.system_generated', 'logs');
    mkdirSync(transcriptDir, { recursive: true });
    writeFileSync(join(transcriptDir, 'transcript.jsonl'), '{"step_index":2,"type":"CHECKPOINT","status":"DONE"}\n');

    const before = Date.now();
    const failed = await runTurn('creq_23456789ab', 'quota-limit-test');
    assert.ok(failed.some(delta => delta.kind === 'context.compacted'), JSON.stringify(failed));
    assert.deepEqual(failed.slice(-3).map(delta => delta.kind), ['provider.rateLimits', 'provider.error', 'turn.boundary']);
    const [rateLimits, error, end] = failed.slice(-3);
    assert.equal(rateLimits.rateLimits.status, 'blocked');
    const resetsAtMs = rateLimits.rateLimits.windows[0].resetsAtMs;
    assert.ok(resetsAtMs >= before + RESET_MS && resetsAtMs <= Date.now() + RESET_MS, String(resetsAtMs));
    assert.equal(error.errorInfo.category, 'rate-limit');
    assert.equal(end.status, 'failed');

    const prose = await runTurn('creq_3456789abc', 'quota-prose-test');
    assert.ok(!prose.some(delta => delta.kind === 'provider.error'), JSON.stringify(prose));
    assert.equal(prose.at(-1).kind, 'turn.boundary');
    assert.equal(prose.at(-1).status, 'completed');
    assert.equal(prose.at(-2).rateLimits?.status, 'allowed');
  });
});
