import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../server.ts';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setupServerPlugin({
  hosts = [{ id: 'host-1', name: 'mac-mini', status: 'connected' }],
  onUsageLimits,
  onReadAuthStateStamp,
} = {}) {
  let envProviderId = null;
  let envResolver = null;
  let cliRegistration = null;
  let usageHandlers = null;
  const usageCalls = [];

  const ready = plugin({
    pluginId: 'antigravity-cli',
    settings: { define() { return { get: async () => ({}), onChange() {} }; } },
    ...(onReadAuthStateStamp
      ? {
          hosts: {
            experimental_client() {
              return {
                async call(method, _input, callOptions) {
                  if (method === 'readAuthStateStamp') {
                    const stamp = await onReadAuthStateStamp(callOptions?.hostId);
                    return { stamp };
                  }
                  throw new Error(`Unexpected host RPC: ${method}`);
                },
              };
            },
          },
        }
      : {}),
    providers: {
      register() { return { dispose() {} }; },
      experimental_contributeEnv(providerId, resolver) {
        envProviderId = providerId;
        envResolver = resolver;
      },
    },
    cli: {
      register(registration) {
        cliRegistration = registration;
      },
    },
    rpc: {
      register(_contract, handlers) {
        if (handlers['provider-usage.v1.getResource']) usageHandlers = handlers;
      },
    },
    sdk: {
      hosts: {
        async list() { return hosts; },
        async get({ hostId }) {
          const found = hosts.find(h => h.id === hostId);
          if (!found) throw Object.assign(new Error('Not found'), { status: 404 });
          return found;
        },
      },
      providers: {
        async list() {
          return [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }];
        },
      },
      system: {
        async usageLimits(args) {
          usageCalls.push(args);
          if (onUsageLimits) return onUsageLimits(args, usageCalls.length);
          return {
            'antigravity-cli': {
              status: 'ok',
              accountEmail: null,
              planLabel: null,
              windows: [
                {
                  label: 'Gemini 5h',
                  usedPercent: usageCalls.length === 1 ? 95 : 5,
                  resetsAt: '2026-12-01T00:00:00.000Z',
                  kind: 'custom',
                  model: null,
                },
              ],
            },
          };
        },
      },
    },
  });

  return {
    ready,
    get envProviderId() { return envProviderId; },
    get envResolver() { return envResolver; },
    get cli() { return cliRegistration; },
    get usageHandlers() { return usageHandlers; },
    usageCalls,
  };
}

test('reload-auth emits unique non-secret markers, supports --host scoping, and keeps --help side-effect free', async () => {
  const ctx = setupServerPlugin({
    hosts: [
      { id: 'host-a', name: 'mac-studio', status: 'connected' },
      { id: 'host-b', name: 'linux-box', status: 'connected' },
    ],
  });
  await ctx.ready;

  assert.equal(ctx.envProviderId, 'antigravity-cli');
  assert.equal(ctx.cli.name, 'antigravity-cli');
  assert.equal(ctx.cli.rendersHelp, true);

  const envA = { threadId: 'thr_1', projectId: 'proj_1', hostId: 'host-a' };
  const envB = { threadId: 'thr_2', projectId: 'proj_1', hostId: 'host-b' };
  assert.deepEqual(await ctx.envResolver(envA), []);
  assert.deepEqual(await ctx.envResolver(envB), []);

  // --help must succeed without advancing markers.
  const helpResult = await ctx.cli.run(['reload-auth', '--help'], {});
  assert.equal(helpResult.exitCode, 0);
  assert.match(helpResult.stdout ?? '', /reload-auth/);
  assert.deepEqual(await ctx.envResolver(envA), []);

  // Host-scoped reload affects only host-a, leaving host-b untouched.
  const hostReload = await ctx.cli.run(['reload-auth', '--host', 'mac-studio', '--json'], {});
  assert.equal(hostReload.exitCode, 0);
  const parsedHost = JSON.parse(hostReload.stdout ?? '{}');
  assert.equal(parsedHost.ok, true);
  assert.equal(parsedHost.epoch, 1);
  assert.equal(parsedHost.hostId, 'host-a');
  assert.equal(parsedHost.envVar, 'BB_ANTIGRAVITY_AUTH_EPOCH');
  assert.match(parsedHost.marker, /^1-[0-9a-f]{8}$/);

  const contribA1 = await ctx.envResolver(envA);
  assert.equal(contribA1.length, 1);
  assert.equal(contribA1[0].name, 'BB_ANTIGRAVITY_AUTH_EPOCH');
  assert.equal(contribA1[0].value, parsedHost.marker);
  assert.deepEqual(await ctx.envResolver(envB), [], 'host-scoped reload must not touch other hosts');

  // Unknown or blank --host fails cleanly without widening to all hosts.
  const badHost = await ctx.cli.run(['reload-auth', '--host', 'nonexistent', '--json'], {});
  assert.notEqual(badHost.exitCode, 0);
  const blankHost = await ctx.cli.run(['reload-auth', '--host', '   ', '--json'], {});
  assert.notEqual(blankHost.exitCode, 0);
  assert.deepEqual(await ctx.envResolver(envB), [], 'blank --host must not widen reload to other hosts');

  // Plain status surfaces host-scoped markers when no global reload has occurred yet.
  const plainStatus = await ctx.cli.run(['status'], {});
  assert.equal(plainStatus.exitCode, 0);
  assert.match(plainStatus.stdout ?? '', /host-scoped markers active/i);
  assert.match(plainStatus.stdout ?? '', new RegExp(`host-a=${parsedHost.marker}`));

  // Global reload emits a new unique marker for both hosts.
  const globalReload = await ctx.cli.run(['reload-auth', '--json'], {});
  assert.equal(globalReload.exitCode, 0);
  const parsedGlobal = JSON.parse(globalReload.stdout ?? '{}');
  assert.notEqual(parsedGlobal.marker, parsedHost.marker);
  assert.equal((await ctx.envResolver(envA))[0].value, parsedGlobal.marker);
  assert.equal((await ctx.envResolver(envB))[0].value, parsedGlobal.marker);

  const statusHostA = await ctx.cli.run(['status', '--host', 'host-a', '--json'], {});
  assert.equal(statusHostA.exitCode, 0);
  assert.deepEqual(JSON.parse(statusHostA.stdout ?? '{}').activeEnvContribution, {
    BB_ANTIGRAVITY_AUTH_EPOCH: parsedGlobal.marker,
  });
});

test('generation-aware usage invalidation prevents an inflight old-account fetch from refilling the cache and forces refresh', async () => {
  const firstFetch = deferred();
  const ctx = setupServerPlugin({
    hosts: [
      { id: 'host-a', name: 'mac-studio', status: 'connected' },
      { id: 'host-b', name: 'linux-box', status: 'connected' },
    ],
    onUsageLimits(args, callIndex) {
      if (args.hostId === 'host-a' && callIndex === 1) return firstFetch.promise;
      return Promise.resolve({
        'antigravity-cli': {
          status: 'ok',
          accountEmail: null,
          planLabel: null,
          windows: [
            {
              label: 'Gemini 5h',
              usedPercent: args.hostId === 'host-a' ? 5 : 42,
              resetsAt: '2026-12-01T00:00:00.000Z',
              kind: 'custom',
              model: null,
            },
          ],
        },
      });
    },
  });
  await ctx.ready;

  const resourceA = JSON.stringify(['host-a', 'antigravity-cli']);
  const resourceB = JSON.stringify(['host-b', 'antigravity-cli']);

  // Start fetch #1 on host-a (still inflight), and prime host-b cache.
  const inflightOldA = ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: false });
  const primeB = await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceB, refresh: false });
  assert.equal(primeB.usage.windows[0].usedPercent, 42);

  // Wait until fetch #1 actually reached usageLimits.
  while (ctx.usageCalls.filter(c => c.hostId === 'host-a').length < 1) {
    await new Promise(r => setTimeout(r, 5));
  }

  // Trigger host-a reload while fetch #1 is still pending.
  assert.equal((await ctx.cli.run(['reload-auth', '--host', 'host-a', '--json'], {})).exitCode, 0);

  // Start post-reload fetch #2 on host-a BEFORE fetch #1 resolves.
  const postReloadA = ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: false });

  // Now resolve the stale fetch #1 with Account A's 95% quota.
  firstFetch.resolve({
    'antigravity-cli': {
      status: 'ok',
      accountEmail: null,
      planLabel: null,
      windows: [{ label: 'Gemini 5h', usedPercent: 95, resetsAt: '2026-12-01T00:00:00.000Z', kind: 'custom', model: null }],
    },
  });

  const oldResult = await inflightOldA;
  assert.equal(oldResult.usage.windows[0].usedPercent, 95);

  // Post-reload fetch must NOT reuse the stale 95% response and must force refresh=true past BB's memo.
  const freshResult = await postReloadA;
  assert.equal(freshResult.usage.windows[0].usedPercent, 5);
  const hostACalls = ctx.usageCalls.filter(c => c.hostId === 'host-a');
  assert.equal(hostACalls.length, 2);
  assert.equal(hostACalls[1].refresh, true, 'post-reload fetch must force refresh=true past BB server memo');

  // Subsequent non-refresh read on host-a uses the fresh 5% cache (never the stale 95%).
  const cachedAfter = await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: false });
  assert.equal(cachedAfter.usage.windows[0].usedPercent, 5);
  assert.equal(ctx.usageCalls.filter(c => c.hostId === 'host-a').length, 2);

  // Host-b cache was NOT invalidated by host-a's scoped reload.
  const stillCachedB = await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceB, refresh: false });
  assert.equal(stillCachedB.usage.windows[0].usedPercent, 42);
  assert.equal(ctx.usageCalls.filter(c => c.hostId === 'host-b').length, 1);
});

test('usage cache auto-invalidates when host auth state stamp changes and discards stale inflight writes', async () => {
  const stamps = new Map([['host-a', 'file:100:1:29'], ['host-b', 'file:500:2:29']]);
  let hostAFetchCount = 0;
  let blockSecondFetch = deferred();
  let shouldBlock = false;
  let throwStamp = false;

  const ctx = setupServerPlugin({
    hosts: [
      { id: 'host-a', name: 'mac-studio', status: 'connected' },
      { id: 'host-b', name: 'linux-box', status: 'connected' },
    ],
    async onReadAuthStateStamp(hostId) {
      if (throwStamp) throw new Error('host rpc offline');
      return stamps.get(hostId) ?? null;
    },
    onUsageLimits(args) {
      if (args.hostId === 'host-a') {
        hostAFetchCount += 1;
        if (shouldBlock) {
          shouldBlock = false;
          return blockSecondFetch.promise;
        }
        const usedPercent = stamps.get('host-a') === 'file:100:1:29' ? 88 : stamps.get('host-a') === 'file:200:3:29' ? 12 : 4;
        return Promise.resolve({
          'antigravity-cli': {
            status: 'ok',
            accountEmail: null,
            planLabel: null,
            windows: [{ label: 'Gemini 5h', usedPercent, resetsAt: '2026-12-01T00:00:00.000Z', kind: 'custom', model: null }],
          },
        });
      }
      return Promise.resolve({
        'antigravity-cli': {
          status: 'ok',
          accountEmail: null,
          planLabel: null,
          windows: [{ label: 'Gemini 5h', usedPercent: 33, resetsAt: '2026-12-01T00:00:00.000Z', kind: 'custom', model: null }],
        },
      });
    },
  });
  await ctx.ready;

  const resourceA = JSON.stringify(['host-a', 'antigravity-cli']);
  const resourceB = JSON.stringify(['host-b', 'antigravity-cli']);

  // 1. Prime cache under stamp 1; repeated read hits cache without calling usageLimits again.
  assert.equal((await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: false })).usage.windows[0].usedPercent, 88);
  assert.equal((await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: false })).usage.windows[0].usedPercent, 88);
  assert.equal((await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceB, refresh: false })).usage.windows[0].usedPercent, 33);
  assert.equal(hostAFetchCount, 1);

  // 2. Host auth state stamp changes on host-a -> bypasses 60s cache and forces refresh=true automatically.
  stamps.set('host-a', 'file:200:3:29');
  const refreshedA = await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: false });
  assert.equal(refreshedA.usage.windows[0].usedPercent, 12);
  assert.equal(hostAFetchCount, 2);
  assert.equal(ctx.usageCalls.filter(c => c.hostId === 'host-a')[1].refresh, true);
  // host-b cache untouched.
  assert.equal((await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceB, refresh: false })).usage.windows[0].usedPercent, 33);
  assert.equal(ctx.usageCalls.filter(c => c.hostId === 'host-b').length, 1);

  // 3. Inflight race: auth stamp changes while a fetch is in flight -> stale result does not poison cache.
  shouldBlock = true;
  const inflightFetch = ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: true });
  while (hostAFetchCount < 3) await new Promise(r => setTimeout(r, 5));
  stamps.set('host-a', 'file:300:4:29');
  const concurrentPostSwitch = ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: false });
  blockSecondFetch.resolve({
    'antigravity-cli': {
      status: 'ok',
      accountEmail: null,
      planLabel: null,
      windows: [{ label: 'Gemini 5h', usedPercent: 99, resetsAt: '2026-12-01T00:00:00.000Z', kind: 'custom', model: null }],
    },
  });
  await inflightFetch;
  const freshAfterSwitch = await concurrentPostSwitch;
  assert.equal(freshAfterSwitch.usage.windows[0].usedPercent, 4);
  assert.equal(hostAFetchCount, 4);

  // 4. Fail-open when readHostAuthStamp errors -> serves cached observation cleanly without overwriting known stamp.
  throwStamp = true;
  const fallbackRead = await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: false });
  assert.equal(fallbackRead.usage.windows[0].usedPercent, 4);
  assert.equal(hostAFetchCount, 4);

  // 5. Refreshing while stamp RPC is failing must NOT erase the previously known stamp (or block detection once RPC recovers).
  assert.equal((await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: true })).usage.windows[0].usedPercent, 4);
  assert.equal(hostAFetchCount, 5);
  throwStamp = false;
  stamps.set('host-a', 'file:400:5:29');
  const recoveredRead = await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceA, refresh: false });
  assert.equal(recoveredRead.usage.windows[0].usedPercent, 4);
  assert.equal(hostAFetchCount, 6, 'recovery from unknown stamp to new stamp must trigger a fresh usage fetch');
});

test('usage cache skips readAuthStateStamp RPC on disconnected hosts and refreshes when initial unknown stamp resolves', async () => {
  let hostStatus = 'disconnected';
  let stampCalls = 0;
  let currentStamp = null;
  let usageFetches = 0;
  const ctx = setupServerPlugin({
    hosts: [{ id: 'host-off', name: 'offline-mac', status: 'disconnected' }],
    async onReadAuthStateStamp() {
      stampCalls += 1;
      return currentStamp;
    },
    onUsageLimits() {
      usageFetches += 1;
      return Promise.resolve({
        'antigravity-cli': {
          status: 'ok',
          accountEmail: null,
          planLabel: null,
          windows: [{ label: 'Gemini 5h', usedPercent: usageFetches === 1 ? 77 : 11, resetsAt: '2026-12-01T00:00:00.000Z', kind: 'custom', model: null }],
        },
      });
    },
  });
  await ctx.ready;
  const resourceOff = JSON.stringify(['host-off', 'antigravity-cli']);

  // Disconnected host must not pay the readAuthStateStamp RPC timeout.
  const disconnectedRes = await ctx.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceOff, refresh: false });
  assert.equal(disconnectedRes.usage.status, 'error');
  assert.equal(stampCalls, 0, 'disconnected host must skip readAuthStateStamp RPC');

  // Reconnect with initial unknown stamp (null), then stamp becomes known -> refreshes once to bind cache to real stamp.
  hostStatus = 'connected';
  const ctxOnline = setupServerPlugin({
    hosts: [{ id: 'host-on', name: 'online-mac', status: hostStatus }],
    async onReadAuthStateStamp() {
      return currentStamp;
    },
    onUsageLimits() {
      usageFetches += 1;
      return Promise.resolve({
        'antigravity-cli': {
          status: 'ok',
          accountEmail: null,
          planLabel: null,
          windows: [{ label: 'Gemini 5h', usedPercent: usageFetches === 1 ? 77 : 11, resetsAt: '2026-12-01T00:00:00.000Z', kind: 'custom', model: null }],
        },
      });
    },
  });
  await ctxOnline.ready;
  const resourceOn = JSON.stringify(['host-on', 'antigravity-cli']);
  assert.equal((await ctxOnline.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceOn, refresh: false })).usage.windows[0].usedPercent, 77);
  assert.equal(usageFetches, 1);

  currentStamp = 'file:999:9:29';
  assert.equal((await ctxOnline.usageHandlers['provider-usage.v1.getResource']({ resourceId: resourceOn, refresh: false })).usage.windows[0].usedPercent, 11);
  assert.equal(usageFetches, 2);
});
