import './isolate-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBucketWindowLabel,
  normalizeAntigravityUsageOutput,
  readAntigravityProviderUsage,
  registerAntigravityUsageSource,
} from '../lib/usage.ts';
import { readAntigravityHealth } from '../lib/maintenance.ts';
import { experimental_providerBridge } from '../host.ts';
import { experimental_PluginRpcRefusal } from '@get-bb/plugin-sdk';
import { providerUsageResultSchema } from '@get-bb/plugin-sdk/provider-bridge';

const SAMPLE_USAGE_JSON = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  response: '',
  command: {
    name: 'usage',
    data: {
      description: 'Within each group, models share a weekly limit and a 5-hour limit.',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini Flash, Gemini Pro',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.9584503769874573,
              reset_time: '2026-11-11T18:50:51Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.9029293060302734,
              reset_time: '2026-11-05T15:30:15Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          description: 'Models within this group: Claude Opus, Claude Sonnet, GPT-OSS',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.16722920536994934,
              reset_time: '2026-11-11T22:11:24Z',
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.4976448118686676,
              reset_time: '2026-11-05T16:20:13Z',
            },
          ],
        },
        {
          name: 'Gemini 4 Argon',
          description: 'For paid Pro plans, Argon quota is separate.',
          buckets: [
            {
              id: 'gemini-argon-wtu-weekly',
              name: 'Gemini 4 Argon Weekly Limit',
              window: 'weekly',
              remaining_fraction: 0.6540166735649109,
              reset_time: '2026-11-11T20:39:54Z',
            },
          ],
        },
      ],
    },
  },
});

test('normalizes Antigravity per-model quota groups into BB usage windows', () => {
  const result = normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON);
  const parsed = providerUsageResultSchema.parse(result);
  assert.equal(parsed.supported, true);
  assert.equal(parsed.usage.status, 'ok');
  assert.deepEqual(parsed.usage.windows, [
    {
      label: 'Gemini 5h',
      usedPercent: 10,
      resetsAt: '2026-11-05T15:30:15.000Z',
      kind: 'custom',
      model: null,
    },
    {
      label: 'Gemini 7d',
      usedPercent: 4,
      resetsAt: '2026-11-11T18:50:51.000Z',
      kind: 'custom',
      model: null,
    },
    {
      label: 'Claude/GPT 5h',
      usedPercent: 50,
      resetsAt: '2026-11-05T16:20:13.000Z',
      kind: 'custom',
      model: null,
    },
    {
      label: 'Claude/GPT 7d',
      usedPercent: 83,
      resetsAt: '2026-11-11T22:11:24.000Z',
      kind: 'custom',
      model: null,
    },
    {
      label: 'Argon 7d',
      usedPercent: 35,
      resetsAt: '2026-11-11T20:39:54.000Z',
      kind: 'custom',
      model: null,
    },
  ]);
});

test('formats bucket window labels concisely', () => {
  assert.equal(formatBucketWindowLabel('Gemini Models', { name: 'Weekly Limit Remaining', window: 'weekly' }), 'Gemini 7d');
  assert.equal(formatBucketWindowLabel('Claude and GPT models', { name: 'Five Hour Limit Remaining', window: '5h' }), 'Claude/GPT 5h');
  assert.equal(formatBucketWindowLabel('Gemini 4 Argon', { name: 'Gemini 4 Argon Weekly Limit', window: 'weekly' }), 'Argon 7d');
  assert.equal(formatBucketWindowLabel(null, { name: 'Daily Limit', window: 'daily' }), '1d');
});

test('skips disabled buckets and treats omitted remaining_fraction on active buckets as 100% used', () => {
  const json = JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                reset_time: '2026-11-11T22:11:24Z',
              },
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                disabled: true,
                remaining_fraction: 0.14,
              },
            ],
          },
        ],
      },
    },
  });
  const result = normalizeAntigravityUsageOutput(json);
  assert.equal(result.usage.status, 'ok');
  assert.deepEqual(result.usage.windows, [
    {
      label: 'Claude/GPT 7d',
      usedPercent: 100,
      resetsAt: '2026-11-11T22:11:24.000Z',
      kind: 'custom',
      model: null,
    },
  ]);
});

test('handles missing executable, unauthenticated, expired, and malformed usage responses', async () => {
  const notInstalled = await readAntigravityProviderUsage({
    resolveCommand: () => null,
  });
  assert.deepEqual(notInstalled, { supported: true, usage: { status: 'not_installed' } });

  const unauth = await readAntigravityProviderUsage({
    resolveCommand: () => '/usr/bin/agy',
    execFile: async () => {
      throw Object.assign(new Error('You are currently not signed in.'), { stdout: '', stderr: '' });
    },
  });
  assert.deepEqual(unauth, { supported: true, usage: { status: 'unauthenticated' } });

  const expired = await readAntigravityProviderUsage({
    resolveCommand: () => '/usr/bin/agy',
    execFile: async () => {
      throw Object.assign(new Error('OAuth session expired: invalid_grant'), { stdout: '', stderr: '' });
    },
  });
  assert.deepEqual(expired, { supported: true, usage: { status: 'expired' } });

  const malformed = normalizeAntigravityUsageOutput('not json');
  assert.equal(malformed.supported, true);
  assert.equal(malformed.usage.status, 'error');
});

test('recognizes authentication failures in usage output', () => {
  assert.equal(normalizeAntigravityUsageOutput('Not signed in').usage.status, 'unauthenticated');
  assert.equal(normalizeAntigravityUsageOutput(JSON.stringify({ status: 'ERROR', error: 'token expired' })).usage.status, 'expired');
});

test('returns error when command resolution throws', async () => {
  const result = await readAntigravityProviderUsage({
    resolveCommand: () => { throw new Error('resolution failed'); },
  });
  assert.equal(result.usage.status, 'error');
});

test('responds to provider/usage JSON-RPC requests', async () => {
  const originalWrite = process.stdout.write;
  try {
    experimental_providerBridge.start();
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No usage response')), 5000);
      process.stdout.write = chunk => {
        clearTimeout(timer);
        resolve(String(chunk));
        return true;
      };
      experimental_providerBridge.handleLine(JSON.stringify({
        jsonrpc: '2.0', id: 42, method: 'provider/usage',
        params: { providerOptions: { acpLaunchSpec: { displayName: 'Missing', command: 'missing-antigravity-test-command', args: [], env: {} } } },
      }));
    });
    const parsed = JSON.parse(await response);
    assert.equal(parsed.jsonrpc, '2.0');
    assert.equal(parsed.id, 42);
    assert.deepEqual(providerUsageResultSchema.parse(parsed.result), { supported: true, usage: { status: 'not_installed' } });
  } finally {
    process.stdout.write = originalWrite;
  }
});

test('registers discoverable provider-usage.v1 RPC handlers and returns host usage', async () => {
  let registeredContract;
  let registeredHandlers;
  let registeredOptions;

  const mockBb = {
    pluginId: 'antigravity-pro',
    rpc: {
      register(contract, handlers, options) {
        registeredContract = contract;
        registeredHandlers = handlers;
        registeredOptions = options;
      },
    },
    sdk: {
      hosts: {
        list: async () => [{ id: 'host_1', name: 'Primary Machine', status: 'connected' }],
        get: async ({ hostId }) => ({ id: hostId, name: 'Primary Machine', status: 'connected' }),
      },
      providers: {
        list: async () => [
          {
            id: 'antigravity-pro',
            pluginId: 'antigravity-pro',
            displayName: 'Antigravity Pro',
          },
        ],
      },
      system: {
        usageLimits: async () => ({
          'antigravity-pro': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage,
        }),
      },
    },
  };

  registerAntigravityUsageSource(mockBb);
  assert.ok(registeredContract);
  assert.equal(registeredOptions?.experimental_discoverable, true);

  const listResult = await registeredHandlers['provider-usage.v1.listResources']({});
  assert.equal(listResult.resources.length, 1);
  assert.equal(listResult.resources[0].providerId, 'antigravity-pro');
  assert.equal(listResult.resources[0].scope.kind, 'host');

  const getResult = await registeredHandlers['provider-usage.v1.getResource']({
    resourceId: listResult.resources[0].id,
    refresh: true,
  });
  assert.equal(getResult.usage.status, 'ok');
  assert.equal(getResult.usage.windows.length, 5);
  assert.equal(getResult.usage.windows[0].label, 'Gemini 5h');
  assert.equal(getResult.usage.windows[1].label, 'Gemini 7d');
});

test('evicts cached usage when the provider is removed', async () => {
  let handlers;
  let enabled = true;
  let collections = 0;
  const bb = {
    pluginId: 'antigravity-pro',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: { get: async () => ({ id: 'host_1', name: 'Machine', status: 'connected' }) },
      providers: { list: async () => enabled ? [{ id: 'antigravity-pro', pluginId: 'antigravity-pro' }] : [] },
      system: { usageLimits: async () => {
        collections++;
        return { 'antigravity-pro': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage };
      } },
    },
  };
  registerAntigravityUsageSource(bb);
  const getResource = handlers['provider-usage.v1.getResource'];
  const resourceId = JSON.stringify(['host_1', 'antigravity-pro']);
  assert.equal((await getResource({ resourceId, refresh: true })).usage.status, 'ok');
  enabled = false;
  await assert.rejects(getResource({ resourceId, refresh: true }), /no longer exists/);
  enabled = true;
  await getResource({ resourceId, refresh: false });
  assert.equal(collections, 2);
});

test('rejects /usage payload if model generation occurred (num_turns > 0 or non-zero token usage)', () => {
  const base = JSON.parse(SAMPLE_USAGE_JSON);
  const resTurns = normalizeAntigravityUsageOutput(JSON.stringify({ ...base, num_turns: 1 }));
  assert.equal(resTurns.usage.status, 'error');
  const resTokens = normalizeAntigravityUsageOutput(JSON.stringify({ ...base, num_turns: 0, usage: { input_tokens: 12 } }));
  assert.equal(resTokens.usage.status, 'error');
});

test('usage RPC returns experimental_PluginRpcRefusal for invalid, missing, and disposed states', async () => {
  let handlers;
  const disposeHooks = [];
  const bb = {
    pluginId: 'antigravity-pro',
    rpc: { register(_contract, registered) { handlers = registered; } },
    onDispose(fn) { disposeHooks.push(fn); },
    sdk: {
      hosts: {
        list: async () => [{ id: 'host_sample01', name: 'Sample Machine', status: 'connected' }],
        get: async ({ hostId }) => {
          if (hostId === 'host_missing') {
            throw Object.assign(new Error('not found'), { status: 404 });
          }
          return { id: hostId, name: 'Sample Machine', status: 'connected' };
        },
      },
      providers: {
        list: async () => [{ id: 'antigravity-pro', pluginId: 'antigravity-pro', displayName: 'Antigravity Pro' }],
      },
      system: {
        usageLimits: async () => ({
          'antigravity-pro': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage,
        }),
      },
    },
  };
  registerAntigravityUsageSource(bb, { retryDelaysMs: [1, 2] });
  const getResource = handlers['provider-usage.v1.getResource'];
  const ctx = { experimental_signal: new AbortController().signal };

  await assert.rejects(
    () => getResource({ resourceId: '{malformed', refresh: false }, ctx),
    (err) => err instanceof experimental_PluginRpcRefusal && err.code === 'invalid',
  );
  await assert.rejects(
    () => getResource({ resourceId: JSON.stringify(['only-one']), refresh: false }, ctx),
    (err) => err instanceof experimental_PluginRpcRefusal && err.code === 'invalid',
  );
  await assert.rejects(
    () => getResource({ resourceId: JSON.stringify(['host_missing', 'antigravity-pro']), refresh: false }, ctx),
    (err) =>
      err instanceof experimental_PluginRpcRefusal &&
      err.code === 'not_found' &&
      /no longer exists/.test(err.message),
  );

  for (const fn of disposeHooks) fn();
  await assert.rejects(
    () => getResource({ resourceId: JSON.stringify(['host_sample01', 'antigravity-pro']), refresh: false }, ctx),
    (err) => err instanceof experimental_PluginRpcRefusal && err.code === 'conflict',
  );
});

test('usage listResources retries ECONNRESET and degrades to cached resources without crashing', async () => {
  let handlers;
  let mode = 'ok';
  let listCalls = 0;
  const resetErr = () =>
    Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect ECONNRESET 127.0.0.1:38886'), { code: 'ECONNRESET' }),
    });
  const bb = {
    pluginId: 'antigravity-pro',
    log: { debug() {} },
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => {
          listCalls += 1;
          if (mode === 'retry-once' && listCalls === 1) throw resetErr();
          if (mode === 'down') throw resetErr();
          return [{ id: 'host_sample01', name: 'Sample Machine', status: 'connected' }];
        },
        get: async ({ hostId }) => ({ id: hostId, name: 'Sample Machine', status: 'connected' }),
      },
      providers: {
        list: async () => [{ id: 'antigravity-pro', pluginId: 'antigravity-pro', displayName: 'Antigravity Pro' }],
      },
      system: {
        usageLimits: async () => ({
          'antigravity-pro': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage,
        }),
      },
    },
  };
  registerAntigravityUsageSource(bb, { retryDelaysMs: [1, 2] });
  const listResources = handlers['provider-usage.v1.listResources'];

  const first = await listResources({}, { experimental_signal: new AbortController().signal });
  assert.equal(first.resources.length, 1);

  mode = 'retry-once';
  listCalls = 0;
  const retried = await listResources({}, { experimental_signal: new AbortController().signal });
  assert.equal(listCalls, 2);
  assert.equal(retried.resources.length, 1);

  mode = 'down';
  listCalls = 0;
  const degraded = await listResources({}, { experimental_signal: new AbortController().signal });
  assert.equal(listCalls, 3);
  assert.equal(degraded.resources.length, 1);
  assert.equal(degraded.resources[0].scope.hostId, 'host_sample01');
});

test('usage getResource coalesces lookupHost, readAuthStamp, and usageLimits for concurrent calls', async () => {
  let handlers;
  let hostGetCalls = 0;
  let authStampCalls = 0;
  let usageCalls = 0;
  const bb = {
    pluginId: 'antigravity-pro',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        get: async ({ hostId }) => {
          hostGetCalls += 1;
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { id: hostId, name: 'Sample Machine', status: 'connected' };
        },
      },
      providers: {
        list: async () => [{ id: 'antigravity-pro', pluginId: 'antigravity-pro', displayName: 'Antigravity Pro' }],
      },
      system: {
        usageLimits: async () => {
          usageCalls += 1;
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { 'antigravity-pro': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage };
        },
      },
    },
  };
  registerAntigravityUsageSource(bb, {
    retryDelaysMs: [1, 2],
    readHostAuthStamp: async () => {
      authStampCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return 'stamp_v1';
    },
  });
  const getResource = handlers['provider-usage.v1.getResource'];
  const resourceId = JSON.stringify(['host_sample01', 'antigravity-pro']);

  const results = await Promise.all([
    getResource({ resourceId, refresh: true }, { experimental_signal: new AbortController().signal }),
    getResource({ resourceId, refresh: true }, { experimental_signal: new AbortController().signal }),
    getResource({ resourceId, refresh: true }, { experimental_signal: new AbortController().signal }),
  ]);
  assert.equal(hostGetCalls, 1);
  assert.equal(authStampCalls, 2); // 1 pre-fetch + 1 post-fetch inside the single-flight load
  assert.equal(usageCalls, 1);
  for (const res of results) assert.equal(res.usage.status, 'ok');
});

test('readAntigravityProviderUsage single-flights concurrent identical probes', async () => {
  let execCalls = 0;
  const execFile = async () => {
    execCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 15));
    return { stdout: SAMPLE_USAGE_JSON, stderr: '' };
  };
  const resolveCommand = () => '/usr/bin/agy';
  const results = await Promise.all([
    readAntigravityProviderUsage({ command: 'agy', cwd: '/Users/example', env: {}, execFile, resolveCommand }),
    readAntigravityProviderUsage({ command: 'agy', cwd: '/Users/example', env: {}, execFile, resolveCommand }),
    readAntigravityProviderUsage({ command: 'agy', cwd: '/Users/example', env: {}, execFile, resolveCommand }),
  ]);
  assert.equal(execCalls, 1);
  for (const res of results) assert.equal(res.usage.status, 'ok');
});

test('readAntigravityProviderUsage and readAntigravityHealth isolate caller aborts and never fake ready on disposeSignal', async () => {
  const resolveCommand = () => '/usr/bin/agy';

  // 1. readAntigravityProviderUsage: Caller A abort does not abort shared execFile or Caller B.
  let usageExecCalls = 0;
  let usageExecSignalAborted = false;
  let releaseUsage;
  const usageStarted = new Promise((resolve) => { releaseUsage = resolve; });
  let unblockUsage;
  const usageGate = new Promise((resolve) => { unblockUsage = resolve; });
  const usageExec = async (_cmd, _args, opts) => {
    usageExecCalls += 1;
    releaseUsage();
    await usageGate;
    usageExecSignalAborted = Boolean(opts?.signal?.aborted);
    return { stdout: SAMPLE_USAGE_JSON, stderr: '' };
  };
  const acUsageA = new AbortController();
  const usageA = readAntigravityProviderUsage({
    command: 'agy',
    cwd: '/Users/example',
    env: {},
    signal: acUsageA.signal,
    execFile: usageExec,
    resolveCommand,
  });
  const usageB = readAntigravityProviderUsage({
    command: 'agy',
    cwd: '/Users/example',
    env: {},
    execFile: usageExec,
    resolveCommand,
  });
  await usageStarted;
  acUsageA.abort();
  await assert.rejects(() => usageA, (err) => err instanceof Error && err.name === 'AbortError');
  unblockUsage();
  const resUsageB = await usageB;
  assert.equal(usageExecCalls, 1);
  assert.equal(usageExecSignalAborted, false);
  assert.equal(resUsageB.usage.status, 'ok');

  // 2. readAntigravityHealth: Caller A abort does not affect Caller B.
  let healthUsageCalls = 0;
  let releaseHealth;
  const healthStarted = new Promise((resolve) => { releaseHealth = resolve; });
  let unblockHealth;
  const healthGate = new Promise((resolve) => { unblockHealth = resolve; });
  const healthExec = async (_cmd, args, opts) => {
    if (args.includes('--version')) return { stdout: '1.5.15\n', stderr: '' };
    healthUsageCalls += 1;
    releaseHealth();
    await healthGate;
    if (opts?.signal?.aborted) {
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    }
    return { stdout: SAMPLE_USAGE_JSON, stderr: '' };
  };
  const acHealthA = new AbortController();
  const healthA = readAntigravityHealth({
    command: 'agy',
    cwd: '/Users/example',
    env: {},
    signal: acHealthA.signal,
    execFile: healthExec,
    resolveCommand,
  });
  const healthB = readAntigravityHealth({
    command: 'agy',
    cwd: '/Users/example',
    env: {},
    execFile: healthExec,
    resolveCommand,
  });
  await healthStarted;
  acHealthA.abort();
  await assert.rejects(() => healthA, (err) => err instanceof Error && err.name === 'AbortError');
  unblockHealth();
  const resHealthB = await healthB;
  assert.equal(healthUsageCalls, 1);
  assert.equal(resHealthB.health.status, 'ready');

  // 3. readAntigravityHealth: disposeSignal abort MUST reject instead of fabricating status: "ready".
  const disposeAc = new AbortController();
  const disposeExec = async (_cmd, args) => {
    if (args.includes('--version')) return { stdout: '1.5.15\n', stderr: '' };
    disposeAc.abort();
    throw Object.assign(new Error('aborted during shutdown'), { name: 'AbortError' });
  };
  await assert.rejects(
    () =>
      readAntigravityHealth({
        command: 'agy',
        cwd: '/Users/example',
        env: {},
        disposeSignal: disposeAc.signal,
        execFile: disposeExec,
        resolveCommand,
      }),
    (err) => err instanceof Error && err.name === 'AbortError',
  );
});
