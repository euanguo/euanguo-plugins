import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  providerHealthResultSchema,
  providerInstallationRunResultSchema,
  providerInstallationStatusSchema,
} from '@get-bb/plugin-sdk/provider-bridge';
import { findEmptyLocalImageError } from '../host.ts';
import { BB_SUBAGENT_DELEGATION_INSTRUCTIONS } from '../lib/subagents.ts';
import { sessionParams, setupFakeAgy, withHost } from './host-bridge-fixture.mjs';

const recorder = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
const fakeAcp = fileURLToPath(new URL('./fake-acp.mjs', import.meta.url));
const hostFile = fileURLToPath(new URL('../host.ts', import.meta.url));
const posix = { skip: process.platform === 'win32' };

function readRestores(path) {
  return readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(message => ['session/load', 'session/resume'].includes(message.method));
}

test('resume and auth reload forward enriched subagent instructions to the proxy worker', posix, async t => {
  const { root, env, stateDir } = setupFakeAgy(t, recorder);
  const recordPath = join(root, 'acp.jsonl');
  const base = sessionParams(root, 'subagent-resume');
  const pending = join(stateDir, 'acp-proxy', 'instructions', 'pending', 'subagent-resume.json');
  await withHost({ ...env, RECORD_FILE: recordPath }, async ({ call, waitFor }) => {
    const started = await call('thread/start', {
      ...base,
      options: {
        ...base.options,
        providerOptions: { ...base.options.providerOptions, subagentsDisabled: true },
      },
    });
    const providerThreadId = started.result?.providerThreadId;
    assert.ok(providerThreadId, JSON.stringify(started));
    assert.equal((await call('thread/stop', { threadId: base.threadId, providerThreadId: started.result.providerThreadId, intent: 'release', activeTurnId: null })).result?.ok, true);
    const restored = { ...base, providerThreadId };
    const resumed = await call('thread/resume', restored);
    assert.equal(resumed.result?.providerThreadId, providerThreadId, JSON.stringify(resumed));
    const instructionsAtResume = readRestores(recordPath).at(-1)?.params._meta?.antigravity?.systemPrompt?.append;
    assert.equal(instructionsAtResume, BB_SUBAGENT_DELEGATION_INSTRUCTIONS);
    assert.equal(existsSync(pending), false, 'proxy consumes the pending file');

    const turn = await call('turn/start', {
      ...restored,
      options: { ...base.options, envVars: { BB_ANTIGRAVITY_AUTH_EPOCH: 'test-auth-reload' } },
      clientRequestId: 'creq_23456789ab',
      input: [{ type: 'text', text: 'Continue' }],
    });
    assert.ok(turn.result, JSON.stringify(turn));
    await waitFor(message => message.params?.deltas?.some(delta => delta.kind === 'turn.boundary'));
    const restores = readRestores(recordPath);
    assert.equal(restores.length, 2);
    assert.equal(restores[1].params._meta?.antigravity?.systemPrompt?.append, BB_SUBAGENT_DELEGATION_INSTRUCTIONS);
    assert.equal(existsSync(pending), false);
  });
});

test('a throw after staging rolls back profile and auth state and allows the same thread to retry', posix, async t => {
  const { root, env, stateDir } = setupFakeAgy(t, recorder);
  const params = { ...sessionParams(root, 'retriable'), providerThreadId: 'legacy-session' };
  params.options.instructions = 'Keep this instruction.';
  const pending = join(stateDir, 'acp-proxy', 'instructions', 'pending', 'retriable.json');
  await withHost({ ...env, BB_TEST_THROW_AFTER_STAGING: '1' }, async ({ call }) => {
    const failed = await call('thread/resume', params);
    assert.deepEqual(failed.error, { code: -32000, message: 'Test forwarding failure after staging' });
    assert.equal(existsSync(pending), false, 'failed request leaves no staged launch record');
    const retry = await call('thread/resume', params);
    assert.equal(retry.result?.providerThreadId, params.providerThreadId, JSON.stringify(retry));
  });
});

test('unreadable and corrupt pending launches reject session/new and remove the file', posix, t => {
  const { root, env } = setupFakeAgy(t, recorder);
  const stateDir = join(root, 'instructions');
  const pendingDir = join(stateDir, 'pending');
  mkdirSync(pendingDir, { recursive: true });
  const file = join(pendingDir, 'retriable.json');

  function requestNewSession() {
    const result = spawnSync(process.execPath,
      ['--experimental-strip-types', hostFile, '--agy-acp-proxy', process.execPath, recorder], {
        env: { ...env, BB_AGY_ACP_PROXY_THREAD_ID: 'retriable', BB_AGY_ACP_PROXY_STATE_DIR: stateDir },
        input: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'session/new', params: { cwd: root, mcpServers: [] } }) + '\n',
        encoding: 'utf8',
        timeout: 15_000,
      });
    assert.equal(result.status, 0, result.stderr);
    return { reply: JSON.parse(result.stdout), stderr: result.stderr };
  }

  for (const createFile of [
    () => writeFileSync(file, '{bad JSON'),
    () => writeFileSync(file, JSON.stringify({ version: 1, requireRestore: 'true' })),
    () => symlinkSync(join(root, 'missing'), file),
  ]) {
    createFile();
    const { reply, stderr } = requestNewSession();
    assert.equal(reply.id, 9);
    assert.match(reply.error?.message, /Refusing to start an empty session/);
    assert.match(stderr, /requiring session restore/);
    assert.throws(() => lstatSync(file), { code: 'ENOENT' });
  }
  // Forward-compatible extra keys on version 1 do not lock out an older proxy.
  writeFileSync(file, JSON.stringify({ version: 1, instructions: 'Keep.', futureField: 123 }));
  assert.ok(requestNewSession().reply.result?.sessionId);
  assert.throws(() => lstatSync(file), { code: 'ENOENT' });
  assert.ok(requestNewSession().reply.result?.sessionId);
});

test('refused or throwing host requests do not stage approval or subagent policy', posix, t => {
  const { root, env, stateDir } = setupFakeAgy(t, recorder);
  const script = `
import assert from 'node:assert/strict';
import { experimental_providerBridge as bridge, interceptApproval } from './host.ts';
import { experimental_acpProviderBridge as sdkBridge } from '@get-bb/plugin-sdk/provider-bridge/acp';

const cwd = process.argv[1];
const dataDir = process.argv[2];
const out = [];
const replies = [];
const origWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = chunk => {
  for (const line of String(chunk).split('\\n').filter(Boolean)) out.push(JSON.parse(line));
  return true;
};

const approval = (threadId, id) => JSON.stringify({
  jsonrpc: '2.0', id, method: 'interaction/request',
  params: {
    threadId,
    payload: {
      kind: 'approval',
      reason: 'Run ls',
      availableDecisions: ['allow_once', 'deny'],
      subject: { kind: 'command', itemId: 'cmd-1', command: 'ls', actions: [], cwd, sessionGrant: null },
    },
  },
});
const subagentApproval = (threadId, id) => JSON.stringify({
  jsonrpc: '2.0', id, method: 'interaction/request',
  params: {
    threadId,
    payload: {
      kind: 'approval',
      reason: 'Spawn helper',
      availableDecisions: ['allow_once', 'deny'],
      subject: {
        kind: 'tool_use', itemId: 'sub-1', tool: 'invoke_subagent',
        presentation: { icon: { glyph: 'Bot' }, label: { pending: 'Running subagent', completed: 'Ran subagent' } },
      },
    },
  },
});

bridge.start({ dataDir });
const origForward = sdkBridge.handleLine;
sdkBridge.handleLine = line => replies.push(JSON.parse(line));

// 1. Refused request (BB_AGY_ACP_PROXY=0 with auth-epoch marker) must not turn on autoApprove or subagentsDisabled.
bridge.handleLine(JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'thread/resume',
  params: {
    threadId: 'thr-refused', providerThreadId: 'sess-refused', cwd, instructionMode: 'append',
    options: {
      permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
      envVars: { BB_AGY_ACP_PROXY: '0', BB_ANTIGRAVITY_AUTH_EPOCH: 'epoch-1' },
      providerOptions: {
        autoApprove: true, subagentsDisabled: true,
        acpLaunchSpec: { displayName: 'Fake', command: 'agy', args: ['acp'] },
      },
    },
  },
}));
assert.ok(out.some(m => m.id === 1 && m.error), 'refused resume must emit JSON-RPC error');
assert.equal(interceptApproval(approval('thr-refused', 101)), false, 'refused resume must not enable autoApprove');
assert.equal(interceptApproval(subagentApproval('thr-refused', 102)), false, 'refused resume must not disable subagents');

// 2. Throw after commit during SDK forwarding must roll back approval and subagent policy.
sdkBridge.handleLine = () => { throw new Error('Simulated forward throw'); };
bridge.handleLine(JSON.stringify({
  jsonrpc: '2.0', id: 2, method: 'thread/resume',
  params: {
    threadId: 'thr-throw', providerThreadId: 'sess-throw', cwd, instructionMode: 'append',
    options: {
      permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
      providerOptions: {
        autoApprove: true, subagentsDisabled: true,
        acpLaunchSpec: { displayName: 'Fake', command: 'agy', args: ['acp'] },
      },
    },
  },
}));
sdkBridge.handleLine = line => replies.push(JSON.parse(line));
assert.ok(out.some(m => m.id === 2 && m.error?.message === 'Simulated forward throw'));
assert.equal(interceptApproval(approval('thr-throw', 201)), false, 'throwing resume must roll back autoApprove');
assert.equal(interceptApproval(subagentApproval('thr-throw', 202)), false, 'throwing resume must roll back subagentsDisabled');

// 3. Accepted thread/start enables policy; a later throwing turn/start restores prior policy; session.ended clears it.
bridge.handleLine(JSON.stringify({
  jsonrpc: '2.0', id: 3, method: 'thread/start',
  params: {
    threadId: 'thr-live', cwd, instructionMode: 'append',
    options: {
      permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
      providerOptions: {
        autoApprove: true, subagentsDisabled: true,
        acpLaunchSpec: { displayName: 'Fake', command: 'agy', args: ['acp'] },
      },
    },
  },
}));
replies.length = 0;
assert.equal(interceptApproval(approval('thr-live', 301)), true, 'accepted thread/start enables autoApprove');
assert.equal(interceptApproval(subagentApproval('thr-live', 302)), true, 'accepted thread/start disables subagents');
await Promise.resolve();
assert.equal(replies.find(m => m.id === 301)?.result?.decision, 'allow_once');
assert.equal(replies.find(m => m.id === 302)?.result?.decision, 'deny');

sdkBridge.handleLine = () => { throw new Error('Turn forward throw'); };
bridge.handleLine(JSON.stringify({
  jsonrpc: '2.0', id: 31, method: 'turn/start',
  params: {
    threadId: 'thr-live', providerThreadId: 'sess-live', clientRequestId: 'creq_throw_1',
    input: [{ type: 'text', text: 'hi' }],
    options: {
      permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
      providerOptions: { autoApprove: false, subagentsDisabled: false },
    },
  },
}));
sdkBridge.handleLine = line => replies.push(JSON.parse(line));
replies.length = 0;
assert.equal(interceptApproval(approval('thr-live', 303)), true, 'throwing turn/start preserves prior autoApprove');
assert.equal(interceptApproval(subagentApproval('thr-live', 304)), true, 'throwing turn/start preserves prior subagentsDisabled');
await Promise.resolve();
assert.equal(replies.find(m => m.id === 304)?.result?.decision, 'deny');

process.stdout.write(JSON.stringify({
  jsonrpc: '2.0', method: 'thread/delta',
  params: { threadId: 'thr-live', deltas: [{ kind: 'session.ended' }] },
}) + '\\n');
assert.equal(interceptApproval(approval('thr-live', 305)), false, 'session.ended clears autoApprove');
assert.equal(interceptApproval(subagentApproval('thr-live', 306)), false, 'session.ended clears active subagent thread state');

bridge.handleLine(JSON.stringify({
  jsonrpc: '2.0', id: 4, method: 'thread/start',
  params: {
    threadId: 'thr-close', cwd, instructionMode: 'append',
    options: {
      permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
      providerOptions: {
        autoApprove: true,
        acpLaunchSpec: { displayName: 'Fake', command: 'agy', args: ['acp'] },
      },
    },
  },
}));
assert.equal(interceptApproval(approval('thr-close', 401)), true);
process.stdout.write(JSON.stringify({
  jsonrpc: '2.0', method: 'thread/delta',
  params: {
    threadId: 'thr-close',
    deltas: [
      { kind: 'turn.open' },
      { kind: 'item.textDelta', key: { channel: 'assistant' }, channel: 'agentMessage', text: '⚠ Individual quota reached. Resets in 2h.' },
      { kind: 'item.textClose', key: { channel: 'assistant' }, channel: 'agentMessage' },
      { kind: 'turn.boundary', status: 'completed', claimIfIdle: true },
    ],
  },
}) + '\\n');
bridge.onClose();
assert.equal(interceptApproval(approval('thr-close', 402)), false, 'onClose disposes thread policy state');
const beforeAfterClose = out.length;
process.stdout.write(JSON.stringify({
  jsonrpc: '2.0', method: 'thread/delta',
  params: {
    threadId: 'thr-close',
    deltas: [
      { kind: 'turn.open' },
      { kind: 'item.textDelta', key: { channel: 'assistant' }, channel: 'agentMessage', text: 'Recovered.' },
      { kind: 'item.textClose', key: { channel: 'assistant' }, channel: 'agentMessage' },
      { kind: 'turn.boundary', status: 'completed', claimIfIdle: true },
    ],
  },
}) + '\\n');
const afterCloseDeltas = out.slice(beforeAfterClose).flatMap(m => m.params?.deltas ?? []);
assert.equal(afterCloseDeltas.some(d => d.kind === 'provider.rateLimits'), false, 'onClose must dispose quotaLimits tracker');
sdkBridge.handleLine = origForward;
origWrite('OK\\n');
`;
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script, root, stateDir], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env,
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /OK/);
});

test('thread/resume clears stale nativeAutoOffered before mapping permissionMode auto', posix, t => {
  const { root, env, stateDir } = setupFakeAgy(t, recorder);
  const script = `
import assert from 'node:assert/strict';
import { experimental_providerBridge as bridge } from './host.ts';
import { experimental_acpProviderBridge as sdkBridge } from '@get-bb/plugin-sdk/provider-bridge/acp';

const cwd = process.argv[1];
const dataDir = process.argv[2];
const forwarded = [];
const origWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = () => true;

bridge.start({ dataDir });
const origForward = sdkBridge.handleLine;
sdkBridge.handleLine = line => forwarded.push(JSON.parse(line));

// 1. Open thr-auto and emit its start reply + native auto capability delta.
bridge.handleLine(JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'thread/start',
  params: {
    threadId: 'thr-auto', cwd, instructionMode: 'append',
    options: {
      permissionMode: 'auto', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
      providerOptions: { acpLaunchSpec: { displayName: 'Fake', command: 'agy', args: ['acp'] } },
    },
  },
}));
assert.equal(forwarded.at(-1).params.options.sessionOptions.mode, 'accept-edits', 'initial start falls back before auto is offered');
process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { providerThreadId: 'sess-auto' } }) + '\\n');
process.stdout.write(JSON.stringify({
  jsonrpc: '2.0', method: 'thread/delta',
  params: {
    threadId: 'thr-auto',
    deltas: [{
      kind: 'extension.state', extensionKind: 'bb/session-options',
      payload: { options: [{ id: 'mode', type: 'select', values: [{ id: 'accept-edits' }, { id: 'auto' }] }] },
    }],
  },
}) + '\\n');

// 2. turn/start on the active worker uses native auto once offered.
bridge.handleLine(JSON.stringify({
  jsonrpc: '2.0', id: 2, method: 'turn/start',
  params: {
    threadId: 'thr-auto', providerThreadId: 'sess-auto', clientRequestId: 'creq_auto_1',
    input: [{ type: 'text', text: 'hello' }],
    options: {
      permissionMode: 'auto', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
      providerOptions: {},
    },
  },
}));
assert.equal(forwarded.at(-1).params.options.sessionOptions.mode, 'auto', 'turn/start uses native auto while offered');

// 3. thread/resume without a prior thread/stop clears stale nativeAutoOffered before mapping mode.
bridge.handleLine(JSON.stringify({
  jsonrpc: '2.0', id: 3, method: 'thread/resume',
  params: {
    threadId: 'thr-auto', providerThreadId: 'sess-auto', cwd, instructionMode: 'append',
    options: {
      permissionMode: 'auto', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
      providerOptions: { acpLaunchSpec: { displayName: 'Fake', command: 'agy', args: ['acp'] } },
    },
  },
}));
assert.equal(forwarded.at(-1).params.options.sessionOptions.mode, 'accept-edits', 'thread/resume must not reuse stale nativeAutoOffered');
sdkBridge.handleLine = origForward;
origWrite('OK\\n');
`;
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script, root, stateDir], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env,
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /OK/);
});

test('maintenance RPCs use the configured agy without ELECTRON_RUN_AS_NODE and only plan updates', posix, async t => {
  const { root, env } = setupFakeAgy(t, recorder);
  const logPath = join(root, 'probes.jsonl');
  const command = join(root, 'agy');
  writeFileSync(command, `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, electron: process.env.ELECTRON_RUN_AS_NODE ?? null }) + '\\n');
console.log(args[0] === '--version' ? 'agy 1.5.20' : 'not signed in');
`, { mode: 0o755 });
  const params = {
    cwd: root,
    envVars: { ELECTRON_RUN_AS_NODE: '1' },
    providerOptions: { acpLaunchSpec: { command: 'agy', displayName: 'Fake agy', args: ['acp'] } },
    checkUpdates: false,
  };
  await withHost({ ...env, ELECTRON_RUN_AS_NODE: '1' }, async ({ call }) => {
    const health = providerHealthResultSchema.parse((await call('provider/health', params)).result);
    assert.equal(health.health?.status, 'unauthenticated');
    const status = providerInstallationStatusSchema.parse((await call('provider/installation/status', params)).result);
    assert.equal(status.currentVersion, '1.5.20');
    const plan = providerInstallationRunResultSchema.parse((await call('provider/installation/run', { ...params, action: 'update' })).result);
    assert.equal(plan.available, true);
    assert.deepEqual(plan.command.args, ['update']);
  });
  const probes = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(probes.map(probe => probe.args[0]), ['--version', '-p', '--version', '--version']);
  assert.ok(probes.every(probe => probe.electron === null));
});

test('the registered SDK dialect preserves long command cards and honors the thread description setting', posix, async t => {
  const { root, env } = setupFakeAgy(t, fakeAcp);
  const expected = 'printf ' + 'a'.repeat(300);
  await withHost({ ...env, FAKE_ACP_SESSION_ID: 'command-wire-session' }, async ({ call, waitFor, messages }) => {
    for (const enabled of [true, false]) {
      const base = sessionParams(root);
      base.options.providerOptions.commandDescriptionsEnabled = enabled;
      const started = await call('thread/start', base);
      assert.equal(started.result?.providerThreadId, 'command-wire-session', JSON.stringify(started));
      const from = messages.length;
      const turn = await call('turn/start', {
        ...base,
        providerThreadId: started.result.providerThreadId,
        clientRequestId: enabled ? 'creq_23456789ab' : 'creq_3456789abc',
        input: [{ type: 'text', text: 'phantom-stdout-test long-command-test' }],
      });
      assert.ok(turn.result, JSON.stringify(turn));
      await waitFor(message => messages.indexOf(message) >= from &&
        message.params?.deltas?.some(delta => delta.kind === 'turn.boundary'));
      const close = messages.slice(from).flatMap(message => message.params?.deltas ?? [])
        .find(delta => delta.kind === 'item.close' && delta.item?.type === 'command');
      assert.equal(close?.item.command, expected);
      assert.equal(close.presentation.title, enabled ? 'Read upstream PR #31' : expected);
      assert.equal(close.presentation.detail, enabled ? expected.slice(0, 277) + '...' : undefined);
      assert.equal((await call('thread/stop', { threadId: base.threadId, providerThreadId: started.result.providerThreadId, intent: 'release', activeTurnId: null })).result?.ok, true);
    }
  });
});

test('host rejects 0-byte localImage attachments fail-closed with a clear filename error and allows recovery', posix, async t => {
  const { root, env } = setupFakeAgy(t, recorder);
  const recordPath = join(root, 'acp.jsonl');
  const emptyPng = join(root, 'IMG_0902-empty.PNG');
  const secondEmptyPng = join(root, 'IMG_0903-empty.png');
  const validPng = join(root, 'valid.png');
  const missingPng = join(root, 'missing.png');
  writeFileSync(emptyPng, Buffer.alloc(0));
  writeFileSync(secondEmptyPng, Buffer.alloc(0));
  writeFileSync(validPng, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const base = sessionParams(root, 'empty-image-guard');
  await withHost({ ...env, RECORD_FILE: recordPath }, async ({ call, waitFor, messages }) => {
    const startRejected = await call('thread/start', {
      ...base,
      input: [
        { type: 'text', text: 'Inspect these screenshots' },
        { type: 'localImage', path: validPng },
        { type: 'localImage', path: emptyPng },
      ],
    });
    assert.equal(startRejected.error?.code, -32000, JSON.stringify(startRejected));
    assert.match(startRejected.error.message, /IMG_0902-empty\.PNG/);
    assert.match(startRejected.error.message, /0 bytes/);
    assert.ok(!startRejected.error.message.includes(root), 'must not leak full local directory path');
    assert.equal(existsSync(recordPath), false, 'must fail before launching agy');

    const started = await call('thread/start', base);
    const providerThreadId = started.result?.providerThreadId;
    assert.ok(providerThreadId, JSON.stringify(started));

    const turnRejected = await call('turn/start', {
      ...base,
      providerThreadId,
      clientRequestId: 'creq_23456789cd',
      input: [
        { type: 'localImage', path: emptyPng },
        { type: 'localImage', path: secondEmptyPng },
        { type: 'localImage', path: emptyPng },
      ],
    });
    assert.equal(turnRejected.error?.code, -32000, JSON.stringify(turnRejected));
    assert.match(turnRejected.error.message, /"IMG_0902-empty\.PNG", "IMG_0903-empty\.png"/);

    const steerRejected = await call('turn/steer', {
      ...base,
      providerThreadId,
      expectedTurnId: 'turn-1',
      clientRequestId: 'creq_23456789ef',
      input: [{ type: 'localImage', path: emptyPng }],
    });
    assert.equal(steerRejected.error?.code, -32000, JSON.stringify(steerRejected));
    assert.match(steerRejected.error.message, /IMG_0902-empty\.PNG/);

    const from = messages.length;
    const recovered = await call('turn/start', {
      ...base,
      providerThreadId,
      clientRequestId: 'creq_23456789gh',
      input: [
        { type: 'text', text: 'Continue with valid and missing images' },
        { type: 'localImage', path: validPng },
        { type: 'localImage', path: missingPng },
      ],
    });
    assert.ok(recovered.result, JSON.stringify(recovered));
    await waitFor(message => messages.indexOf(message) >= from &&
      message.params?.deltas?.some(delta => delta.kind === 'turn.boundary'));
  });
});

test('findEmptyLocalImageError validates 0-byte localImage files across platforms without rejecting missing paths or directories', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-empty-img-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const emptyFile = join(dir, 'empty.PNG');
  const validFile = join(dir, 'valid.png');
  writeFileSync(emptyFile, Buffer.alloc(0));
  writeFileSync(validFile, Buffer.from([1, 2, 3, 4]));

  assert.equal(findEmptyLocalImageError({ id: 1, method: 'turn/start', params: { input: [{ type: 'localImage', path: validFile }] } }), null);
  assert.equal(findEmptyLocalImageError({ id: 2, method: 'turn/start', params: { input: [{ type: 'localImage', path: join(dir, 'missing.png') }] } }), null);
  assert.equal(findEmptyLocalImageError({ id: 3, method: 'turn/start', params: { input: [{ type: 'localImage', path: dir }] } }), null);
  assert.equal(findEmptyLocalImageError({ id: 4, method: 'thread/resume', params: { input: [{ type: 'localImage', path: emptyFile }] } }), null);

  const err = findEmptyLocalImageError({
    id: 'req-5',
    method: 'turn/start',
    params: { input: [{ type: 'text', text: 'hi' }, { type: 'localImage', path: emptyFile }] },
  });
  assert.deepEqual(err, {
    id: 'req-5',
    message: 'Attached image "empty.PNG" is empty (0 bytes) on disk, so Antigravity cannot read it. Re-attach the image or send a fresh copy.',
  });
});
