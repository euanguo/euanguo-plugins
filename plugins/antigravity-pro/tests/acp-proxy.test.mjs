import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import {
  AGY_ACP_PROXY_FLAG,
  AGY_ACP_PROXY_STATE_DIR_ENV,
  AGY_ACP_PROXY_THREAD_ID_ENV,
  AgyAcpProxy,
  createInstructionStore,
  createProxyLineHandlers,
  createSessionInstructionsCoordinator,
  describeOutdatedAgy,
  extractSystemInstructions,
  isAgyVersionTooOld,
  parseAgyVersion,
  repointBridgeMcpServers,
  touchProxyHostCopy,
  withSystemPrompt,
} from '../lib/acp-proxy.ts';
import { resolveAntigravityLaunchSpec } from '../lib/cli.ts';
import { sessionParams, setupFakeAgy, withHost } from './host-bridge-fixture.mjs';

const BLOCK = '<system_instructions>\nUse bb rules.\n</system_instructions>';
const line = message => JSON.stringify({ jsonrpc: '2.0', ...message });

function harness(store = createInstructionStore(undefined)) {
  const toAgent = [];
  const toClient = [];
  const logs = [];
  const proxy = new AgyAcpProxy({ toAgent: l => toAgent.push(JSON.parse(l)), toClient: l => toClient.push(JSON.parse(l)), store, log: m => logs.push(m) });
  return { proxy, toAgent, toClient, logs, store };
}

function openSession(h, mcpServers = [{ name: 'bb-bridge', command: 'node', args: [], env: [] }]) {
  h.proxy.fromClient(line({ id: 1, method: 'session/new', params: { cwd: '/work', mcpServers } }));
  h.proxy.fromAgent(line({ id: 1, result: { sessionId: 's1' } }));
  h.toAgent.length = 0;
  h.toClient.length = 0;
}

test('extracts only a well-formed bridge instructions block', () => {
  assert.equal(extractSystemInstructions(BLOCK), 'Use bb rules.');
  assert.equal(extractSystemInstructions(`${BLOCK}\n`), 'Use bb rules.');
  assert.equal(extractSystemInstructions('<system_instructions>\nunterminated'), undefined);
  assert.equal(extractSystemInstructions('hello <system_instructions>x</system_instructions>'), undefined);
  assert.equal(extractSystemInstructions('<system_instructions>\n  \n</system_instructions>'), undefined);
  assert.equal(extractSystemInstructions(42), undefined);
});

test('adds a system prompt to _meta without replacing one the client set', () => {
  assert.deepEqual(withSystemPrompt(undefined, 'a'), { antigravity: { systemPrompt: { append: 'a' } } });
  assert.deepEqual(withSystemPrompt({ other: 1, antigravity: { tier: true } }, 'a'), { other: 1, antigravity: { tier: true, systemPrompt: { append: 'a' } } });
  const own = { antigravity: { systemPrompt: { append: 'mine' } } };
  assert.equal(withSystemPrompt(own, 'a'), own);
});

test('passes unrelated traffic through unchanged, including non-JSON lines', () => {
  const sent = [];
  const proxy = new AgyAcpProxy({ toAgent: l => sent.push(l), toClient: l => sent.push(l), store: createInstructionStore(undefined) });
  const raw = '{"jsonrpc":"2.0","id":7,"method":"session/set_mode","params":{"sessionId":"s1","modeId":"plan"}}';
  proxy.fromClient(raw);
  proxy.fromClient('not json');
  proxy.fromAgent('{"jsonrpc":"2.0","method":"session/update","params":{}}');
  assert.deepEqual(sent, [raw, 'not json', '{"jsonrpc":"2.0","method":"session/update","params":{}}']);
});

test('moves the first-prompt instructions block into a live session/resume system prompt', () => {
  const h = harness();
  openSession(h);
  h.proxy.fromClient(line({ id: 2, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: BLOCK }, { type: 'text', text: '/plan do it' }] } }));
  assert.equal(h.toAgent.length, 1);
  const resume = h.toAgent[0];
  assert.equal(resume.method, 'session/resume');
  assert.match(resume.id, /^bb-agy-acp-proxy:/);
  assert.deepEqual(resume.params, {
    sessionId: 's1',
    cwd: '/work',
    mcpServers: [{ name: 'bb-bridge', command: 'node', args: [], env: [] }],
    _meta: { antigravity: { systemPrompt: { append: 'Use bb rules.' } } },
  });
  h.proxy.fromClient(line({ method: 'session/cancel', params: { sessionId: 's1' } }));
  assert.equal(h.toAgent.length, 1, 'later client messages wait for the resume');
  h.proxy.fromAgent(line({ id: resume.id, result: { configOptions: [] } }));
  assert.deepEqual(h.toClient, [], 'the proxy-originated response stays in the proxy');
  assert.deepEqual(h.toAgent.slice(1), [
    { jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: '/plan do it' }] } },
    { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } },
  ]);
  assert.equal(h.store.get('s1'), 'Use bb rules.');
});

test('falls back to the original prompt when agy rejects the resume', () => {
  const h = harness();
  openSession(h);
  const prompt = { id: 2, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: BLOCK }, { type: 'text', text: 'hi' }] } };
  h.proxy.fromClient(line(prompt));
  h.proxy.fromAgent(line({ id: h.toAgent[0].id, error: { code: -32601, message: 'no' } }));
  assert.deepEqual(h.toAgent[1], { jsonrpc: '2.0', ...prompt });
  assert.equal(h.logs.length, 1);
});

test('leaves prompts alone when there is no block, no other input, or no known session', () => {
  const h = harness();
  openSession(h);
  const prompts = [
    { id: 2, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] } },
    { id: 3, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: BLOCK }] } },
    { id: 4, method: 'session/prompt', params: { sessionId: 'unknown', prompt: [{ type: 'text', text: BLOCK }, { type: 'text', text: 'hi' }] } },
  ];
  for (const p of prompts) h.proxy.fromClient(line(p));
  assert.deepEqual(h.toAgent, prompts.map(p => ({ jsonrpc: '2.0', ...p })));
});

test('re-applies stored instructions when the bridge loads or resumes the session', () => {
  const h = harness();
  h.store.set('s1', 'Use bb rules.');
  h.proxy.fromClient(line({ id: 5, method: 'session/load', params: { sessionId: 's1', cwd: '/work', mcpServers: [] } }));
  h.proxy.fromClient(line({ id: 6, method: 'session/resume', params: { sessionId: 's1', cwd: '/work', mcpServers: [], _meta: { antigravity: { systemPrompt: { append: 'mine' } } } } }));
  h.proxy.fromClient(line({ id: 7, method: 'session/load', params: { sessionId: 'other', cwd: '/work', mcpServers: [] } }));
  assert.deepEqual(h.toAgent[0].params._meta, { antigravity: { systemPrompt: { append: 'Use bb rules.' } } });
  assert.deepEqual(h.toAgent[1].params._meta, { antigravity: { systemPrompt: { append: 'mine' } } });
  assert.equal(h.toAgent[2].params._meta, undefined);
});

test('persists instructions per session and refuses unsafe session ids as file names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-proxy-store-'));
  try {
    createInstructionStore(dir).set('abc-123', 'rules');
    createInstructionStore(dir).set('../escape', 'nope');
    assert.equal(createInstructionStore(dir).get('abc-123'), 'rules');
    assert.equal(createInstructionStore(dir).get('../escape'), undefined);
    assert.deepEqual(readdirSync(dir), ['abc-123.json']);

    mkdirSync(join(dir, 'failed-rename.json'));
    const store = createInstructionStore(dir);
    store.set('failed-rename', 'in memory');
    assert.equal(store.get('failed-rename'), 'in memory');
    assert.deepEqual(readdirSync(dir).sort(), ['abc-123.json', 'failed-rename.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('session launches go through the proxy; provider requests and BB_AGY_ACP_PROXY=0 do not', () => {
  const proxy = { hostFile: '/plugin/host.mjs', stateDir: '/data/acp-proxy/instructions' };
  const spec = () => ({ displayName: 'Antigravity CLI', command: 'agy', args: ['acp', '--disable-telemetry'], env: {} });
  const start = { method: 'thread/start', params: { options: { providerOptions: { acpLaunchSpec: spec() } } } };
  resolveAntigravityLaunchSpec(start, proxy);
  const launched = start.params.options.providerOptions.acpLaunchSpec;
  assert.equal(launched.command, process.execPath);
  assert.deepEqual(launched.args.slice(0, 2), ['/plugin/host.mjs', AGY_ACP_PROXY_FLAG]);
  assert.match(launched.args[2], /agy(\.exe)?$/);
  assert.deepEqual(launched.args.slice(3), ['acp', '--disable-telemetry']);
  assert.equal(launched.env[AGY_ACP_PROXY_STATE_DIR_ENV], proxy.stateDir);
  resolveAntigravityLaunchSpec(start, proxy);
  assert.equal(launched.args.length, 5, 'rewriting twice is a no-op');

  for (const request of [
    { method: 'provider/usage', params: { providerOptions: { acpLaunchSpec: spec() } } },
    { method: 'thread/start', params: { options: { envVars: { BB_AGY_ACP_PROXY: '0' }, providerOptions: { acpLaunchSpec: spec() } } } },
    { method: 'thread/start', params: { options: { providerOptions: { acpLaunchSpec: { ...spec(), env: { BB_AGY_ACP_PROXY: '0' } } } } } },
  ]) {
    resolveAntigravityLaunchSpec(request, proxy);
    const options = request.params.providerOptions ?? request.params.options.providerOptions;
    assert.notEqual(options.acpLaunchSpec.command, process.execPath);
    assert.deepEqual(options.acpLaunchSpec.args, ['acp', '--disable-telemetry']);
  }
});

test('the host module runs as the proxy process in front of the agent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-proxy-run-'));
  const record = join(dir, 'received.jsonl');
  const host = fileURLToPath(new URL('../host.ts', import.meta.url));
  const agent = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const child = spawn(process.execPath, [host, AGY_ACP_PROXY_FLAG, process.execPath, agent], {
    env: { ...process.env, RECORD_FILE: record, ELECTRON_RUN_AS_NODE: '1', [AGY_ACP_PROXY_STATE_DIR_ENV]: join(dir, 'state') },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  try {
    const replies = new Map();
    createInterface({ input: child.stdout }).on('line', l => { const m = JSON.parse(l); replies.get(m.id)?.(m); });
    const call = (id, method, params) => new Promise(resolve => { replies.set(id, resolve); child.stdin.write(line({ id, method, params }) + '\n'); });
    const initialized = await call(1, 'initialize', { protocolVersion: 1 });
    assert.equal(initialized.result._meta.electronRunAsNode, null);
    await call(2, 'session/new', { cwd: dir, mcpServers: [] });
    const result = await call(3, 'session/prompt', { sessionId: 'rec-session', prompt: [{ type: 'text', text: BLOCK }, { type: 'text', text: 'hi' }] });
    assert.equal(result.result.stopReason, 'end_turn');
    const received = readFileSync(record, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(received.map(m => m.method), ['initialize', 'session/new', 'session/resume', 'session/prompt']);
    assert.deepEqual(received[2].params._meta, { antigravity: { systemPrompt: { append: 'Use bb rules.' } } });
    assert.deepEqual(received[3].params.prompt, [{ type: 'text', text: 'hi' }]);
    assert.deepEqual(readdirSync(join(dir, 'state')), ['rec-session.json']);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recognizes an agy CLI older than minimum supported version', () => {
  assert.deepEqual(parseAgyVersion('1.5.15\n'), [1, 5, 15]);
  assert.deepEqual(parseAgyVersion('agy version 1.1.24 (abc)'), [1, 1, 24]);
  assert.equal(parseAgyVersion('dev build'), undefined);
  assert.equal(isAgyVersionTooOld([1, 1, 24]), true);
  assert.equal(isAgyVersionTooOld([1, 5, 14]), true);
  assert.equal(isAgyVersionTooOld([1, 5, 15]), false);
  assert.equal(isAgyVersionTooOld([2, 0, 0]), false);
  assert.match(describeOutdatedAgy('/bin/agy', () => '1.1.24'), /Antigravity CLI 1\.1\.24 \(\/bin\/agy\) is too old for bb: `agy acp` needs 1\.5\.15 or later\. Run `agy update`/);
  assert.match(describeOutdatedAgy('/bin/agy', () => '1.5.14'), /needs 1\.5\.15 or later/);
  assert.equal(describeOutdatedAgy('/bin/agy', () => '1.5.15'), undefined);
  assert.equal(describeOutdatedAgy('/bin/agy', () => { throw new Error('ENOENT'); }), undefined);
});

test('the proxy explains an outdated agy before its own error', { skip: process.platform === 'win32' }, async () => {
  const agent = fileURLToPath(new URL('./fake-old-agy.mjs', import.meta.url));
  chmodSync(agent, 0o755);
  const host = fileURLToPath(new URL('../host.ts', import.meta.url));
  const child = spawn(process.execPath, [
    '--disable-warning=ExperimentalWarning', host, AGY_ACP_PROXY_FLAG, agent, 'acp',
  ], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise(resolve => child.on('close', resolve));
  assert.equal(code, 2);
  const lines = stderr.trim().split('\n');
  assert.match(lines[0], /Antigravity CLI 1\.1\.24 .* is too old for bb/);
  assert.equal(lines[1], 'Error: unexpected argument "acp".');
});

test('relays initialize capabilities unchanged and forwards session/fork natively', () => {
  const init = { id: 1, method: 'initialize', params: { protocolVersion: 1 } };
  const result = { id: 1, result: { agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {}, fork: {} } } } };
  const h = harness();
  h.proxy.fromClient(line(init));
  h.proxy.fromAgent(line(result));
  assert.deepEqual(h.toClient[0].result.agentCapabilities.sessionCapabilities, { resume: {}, close: {}, fork: {} });
  assert.equal(h.toClient[0].result.agentCapabilities.loadSession, true);

  h.store.set('src', 'Use bb rules.');
  const mcp = [{ name: 'bb-bridge', command: 'node', args: [], env: [] }];
  h.proxy.fromClient(line({ id: 9, method: 'session/fork', params: { sessionId: 'src', cwd: '/work', mcpServers: mcp, additionalDirectories: ['/extra'] } }));
  const forwarded = h.toAgent.at(-1);
  assert.equal(forwarded.method, 'session/fork');
  assert.equal(forwarded.id, 9);
  assert.deepEqual(forwarded.params, {
    sessionId: 'src',
    cwd: '/work',
    mcpServers: mcp,
    additionalDirectories: ['/extra'],
    _meta: { antigravity: { systemPrompt: { append: 'Use bb rules.' } } },
  });
  h.proxy.fromAgent(line({ id: 9, result: { configOptions: [{ id: 'model' }], sessionId: 'copy-1' } }));
  assert.equal(h.store.get('copy-1'), 'Use bb rules.');
  assert.deepEqual(h.toClient.at(-1), { jsonrpc: '2.0', id: 9, result: { configOptions: [{ id: 'model' }], sessionId: 'copy-1' } });
});

test('with BB_AGY_ACP_PROXY=0 a started proxy relays lines unchanged and offers no fork', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-proxy-off-'));
  const record = join(dir, 'received.jsonl');
  const host = fileURLToPath(new URL('../host.ts', import.meta.url));
  const agent = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const child = spawn(process.execPath, [host, AGY_ACP_PROXY_FLAG, process.execPath, agent], {
    env: { ...process.env, RECORD_FILE: record, BB_AGY_ACP_PROXY: '0' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  try {
    const replies = new Map();
    createInterface({ input: child.stdout }).on('line', l => { const m = JSON.parse(l); replies.get(m.id)?.(m); });
    const call = (id, method, params) => new Promise(resolve => { replies.set(id, resolve); child.stdin.write(line({ id, method, params }) + '\n'); });
    const init = await call(1, 'initialize', { protocolVersion: 1 });
    assert.equal(init.result.agentCapabilities.sessionCapabilities, undefined);
    await call(2, 'session/new', { cwd: dir, mcpServers: [] });
    const prompt = [{ type: 'text', text: BLOCK }, { type: 'text', text: 'hi' }];
    await call(3, 'session/prompt', { sessionId: 'rec-session', prompt });
    const received = readFileSync(record, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(received.map(m => m.method), ['initialize', 'session/new', 'session/prompt']);
    assert.deepEqual(received[2].params.prompt, prompt);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reports a chat reply to /compact as a failed compaction, and leaves real compactions alone', () => {
  const chunk = (sessionId, text) => line({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
  const compact = id => line({ id, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: '/compact' }] } });

  const failed = harness();
  failed.proxy.fromClient(compact(4));
  failed.proxy.fromAgent(chunk('s1', 'There is nothing to compact yet.'));
  failed.proxy.fromAgent(chunk('other', 'unrelated'));
  failed.proxy.fromAgent(line({ id: 4, result: { stopReason: 'end_turn' } }));
  const methods = failed.toClient.map(m => m.method ?? `response:${m.id}`);
  assert.deepEqual(methods, ['session/update', 'session/update', 'session/update', 'response:4'], 'the failure precedes the response');
  const update = failed.toClient[2].params.update;
  assert.equal(failed.toClient[2].params.sessionId, 's1');
  assert.equal(update.sessionUpdate, 'compaction_update');
  assert.equal(update.status, 'failed');
  assert.match(update.compactionId, /^bb-agy-acp-proxy:compact-/);
  assert.equal(update.error, 'Antigravity did not compact the conversation: There is nothing to compact yet.');

  const real = harness();
  real.proxy.fromClient(compact(5));
  real.proxy.fromAgent(line({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', used: 10, size: 100 } } }));
  real.proxy.fromAgent(line({ id: 5, result: { stopReason: 'end_turn' } }));
  assert.equal(real.toClient.some(m => m.params?.update?.sessionUpdate === 'compaction_update'), false);

  const cancelled = harness();
  cancelled.proxy.fromClient(compact(6));
  cancelled.proxy.fromAgent(chunk('s1', 'partial'));
  cancelled.proxy.fromAgent(line({ id: 6, result: { stopReason: 'cancelled' } }));
  assert.equal(cancelled.toClient.some(m => m.params?.update?.sessionUpdate === 'compaction_update'), false, 'bb already treats cancelled as interrupted');

  const toolOnly = harness();
  toolOnly.proxy.fromClient(compact(8));
  toolOnly.proxy.fromAgent(line({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } } }));
  toolOnly.proxy.fromAgent(line({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 't', title: 'ls' } } }));
  toolOnly.proxy.fromAgent(line({ id: 8, result: { stopReason: 'end_turn' } }));
  const toolOnlyUpdate = toolOnly.toClient.find(m => m.params?.update?.sessionUpdate === 'compaction_update');
  assert.match(toolOnlyUpdate.params.update.error, /passed \/compact to the model/);

  const ordinary = harness();
  ordinary.proxy.fromClient(line({ id: 7, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'compact this file please' }] } }));
  ordinary.proxy.fromAgent(chunk('s1', 'Sure.'));
  ordinary.proxy.fromAgent(line({ id: 7, result: { stopReason: 'end_turn' } }));
  assert.equal(ordinary.toClient.some(m => m.params?.update?.sessionUpdate === 'compaction_update'), false);
});

test('prunes only old instructions for deleted conversations in the current profile', async () => {
  const { pruneInstructionStore } = await import('../lib/acp-proxy.ts');
  const { mkdirSync, utimesSync, writeFileSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'agy-proxy-prune-'));
  const store = join(root, 'store');
  const profileA = join(root, 'profile-a');
  const profileB = join(root, 'profile-b');
  const conversations = join(profileA, 'conversations');
  mkdirSync(store);
  mkdirSync(conversations, { recursive: true });
  try {
    const old = Date.now() / 1000 - 3 * 24 * 3600;
    for (const id of ['gone-old', 'kept-old', 'gone-new']) createInstructionStore(store, profileA).set(id, 'rules');
    createInstructionStore(store, profileB).set('other-profile', 'rules B');
    writeFileSync(join(store, 'legacy.json'), JSON.stringify({ version: 1, instructions: 'old rules' }));
    writeFileSync(join(store, 'notes.txt'), 'x');
    utimesSync(join(store, 'gone-old.json'), old, old);
    utimesSync(join(store, 'kept-old.json'), old, old);
    utimesSync(join(store, 'legacy.json'), old, old);
    utimesSync(join(store, 'other-profile.json'), old, old);
    writeFileSync(join(conversations, 'kept-old.db'), '');
    assert.deepEqual(pruneInstructionStore(store, profileA), ['gone-old']);
    assert.deepEqual(readdirSync(store).sort(), ['gone-new.json', 'kept-old.json', 'legacy.json', 'notes.txt', 'other-profile.json']);
    assert.deepEqual(pruneInstructionStore(store, profileB), ['other-profile']);
    assert.equal(createInstructionStore(store).get('legacy'), 'old rules');
    assert.deepEqual(pruneInstructionStore(join(root, 'missing'), profileA), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('passes session/fork through natively when agy itself advertises fork support', () => {
  const h = harness();
  h.proxy.fromClient(line({ id: 1, method: 'initialize', params: { protocolVersion: 1 } }));
  h.proxy.fromAgent(line({ id: 1, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { fork: { native: true } } } } }));
  assert.deepEqual(h.toClient[0].result.agentCapabilities.sessionCapabilities.fork, { native: true });

  h.proxy.fromClient(line({ id: 2, method: 'session/fork', params: { sessionId: 's1', cwd: '/work', mcpServers: [] } }));
  assert.equal(h.toAgent.at(-1).method, 'session/fork');
  assert.equal(h.toAgent.at(-1).id, 2);
});

test('launchInstructions overrides stale cache once on resume and avoids mutating fork source', () => {
  const store = createInstructionStore(undefined);
  store.set('s1', 'Stale v1');
  const toAgent = [];
  const toClient = [];
  const proxy = new AgyAcpProxy({
    toAgent: l => toAgent.push(JSON.parse(l)),
    toClient: l => toClient.push(JSON.parse(l)),
    store,
    launchInstructions: 'Fresh v2',
  });
  proxy.fromClient(line({ id: 1, method: 'session/resume', params: { sessionId: 's1', cwd: '/work', mcpServers: [] } }));
  assert.deepEqual(toAgent[0].params._meta, { antigravity: { systemPrompt: { append: 'Fresh v2' } } });
  assert.equal(store.get('s1'), 'Fresh v2');

  // Launch instructions are consumed once; a later cold native fork uses its own launchInstructions without mutating source.
  const coldStore = createInstructionStore(undefined);
  coldStore.set('src', 'Source v1');
  const coldToAgent = [];
  const coldProxy = new AgyAcpProxy({
    toAgent: l => coldToAgent.push(JSON.parse(l)),
    toClient: () => {},
    store: coldStore,
    launchInstructions: 'Forked v2',
  });
  coldProxy.fromClient(line({ id: 2, method: 'session/fork', params: { sessionId: 'src', cwd: '/work', mcpServers: [] } }));
  assert.equal(coldToAgent[0].method, 'session/fork');
  assert.deepEqual(coldToAgent[0].params._meta, { antigravity: { systemPrompt: { append: 'Forked v2' } } });
  coldProxy.fromAgent(line({ id: 2, result: { sessionId: 'copy-2' } }));
  assert.equal(coldStore.get('src'), 'Source v1', 'source session cache is untouched');
  assert.equal(coldStore.get('copy-2'), 'Forked v2');
});

test('propagates deterministic thread id env identically on thread/resume and turn/start', () => {
  const proxy = { hostFile: '/plugin/host.mjs', stateDir: '/data/acp-proxy/instructions' };
  const makeSpec = () => ({ displayName: 'Antigravity CLI', command: 'agy', args: ['acp'], env: {} });
  const resume = { method: 'thread/resume', params: { threadId: 'thr_abc123', options: { providerOptions: { acpLaunchSpec: makeSpec() } } } };
  const turn = { method: 'turn/start', params: { threadId: 'thr_abc123', options: { providerOptions: { acpLaunchSpec: makeSpec() } } } };
  resolveAntigravityLaunchSpec(resume, proxy);
  resolveAntigravityLaunchSpec(turn, proxy);
  assert.equal(resume.params.options.providerOptions.acpLaunchSpec.env[AGY_ACP_PROXY_THREAD_ID_ENV], 'thr_abc123');
  assert.deepEqual(
    turn.params.options.providerOptions.acpLaunchSpec.env,
    resume.params.options.providerOptions.acpLaunchSpec.env,
  );
});

test('prunes orphaned pending instruction files older than one hour and skips staging when proxy is disabled', async () => {
  const { pruneInstructionStore } = await import('../lib/acp-proxy.ts');
  const { utimesSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'agy-proxy-pending-prune-'));
  const store = join(root, 'store');
  const coordinator = createSessionInstructionsCoordinator();
  try {
    coordinator.handleInboundRequest({ method: 'thread/resume', params: { threadId: 'stale-thread', options: { instructions: 'old' } } }, store);
    coordinator.handleInboundRequest({ method: 'thread/resume', params: { threadId: 'fresh-thread', options: { instructions: 'new' } } }, store);
    coordinator.handleInboundRequest({
      method: 'thread/resume',
      params: { threadId: 'disabled-thread', options: { envVars: { BB_AGY_ACP_PROXY: '0' }, instructions: 'ignored' } },
    }, store);
    const twoHoursAgo = Date.now() / 1000 - 2 * 3600;
    utimesSync(join(store, 'pending', 'stale-thread.json'), twoHoursAgo, twoHoursAgo);
    pruneInstructionStore(store, join(root, 'profile'));
    assert.deepEqual(readdirSync(join(store, 'pending')), ['fresh-thread.json']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('real host bridge matches SDK thread/start instructions byte-for-byte on thread/resume without respawning on turn/start', { skip: process.platform === 'win32' }, async t => {
  const agent = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const { root, env, launches } = setupFakeAgy(t, agent);
  const dataDir = join(root, 'bridge-data');
  const recordFile = join(root, 'record.jsonl');
  const readRecorded = () => readFileSync(recordFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  const resumeReq = (threadId, providerThreadId, instructions) => {
    const base = sessionParams(root, threadId);
    return {
      ...base,
      providerThreadId,
      options: {
        ...base.options,
        envVars: { BB_THREAD_ID: threadId },
        ...(instructions !== undefined ? { instructions } : {}),
      },
    };
  };

  await withHost({ ...env, BB_TEST_DATA_DIR: dataDir, RECORD_FILE: recordFile }, async ({ call, waitFor }) => {
    assert.ok((await call('skills/configure', {
      roots: [{ id: 'bb', path: '/bb/skills', skills: [{ name: 'router', description: 'Pick <playbook>\nfast.' }] }],
    })).result);

    // 0. Fitness parity check: capture exact systemPrompt.append generated by the real SDK on thread/start.
    const startBase = sessionParams(root, 'thr_parity');
    const started = await call('thread/start', {
      ...startBase,
      options: { ...startBase.options, envVars: { BB_THREAD_ID: 'thr_parity' }, instructions: 'Router note v1.' },
    });
    const paritySessionId = started.result?.providerThreadId;
    assert.ok(paritySessionId);
    const startTurn = await call('turn/start', {
      ...startBase,
      providerThreadId: paritySessionId,
      clientRequestId: 'creq_23456789ac',
      input: [{ type: 'text', text: 'first turn' }],
      options: { ...startBase.options, envVars: { BB_THREAD_ID: 'thr_parity' } },
    });
    assert.ok(startTurn.result, JSON.stringify(startTurn));
    await waitFor(m => m.method === 'thread/delta' && m.params?.threadId === 'thr_parity' && m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
    const sdkStartResume = readRecorded().find(m => m.method === 'session/resume' && m.params?.sessionId === paritySessionId);
    const sdkStartPrompt = sdkStartResume?.params?._meta?.antigravity?.systemPrompt?.append;
    assert.ok(sdkStartPrompt, 'SDK thread/start must produce a lifted systemPrompt.append');
    await call('thread/stop', { threadId: 'thr_parity', intent: 'release' });

    // 1. Pre-proxy session (no prior JSON file) receives the exact same instructions + skills as real SDK thread/start.
    const launchesBeforeResume = launches().length;
    const resumed1 = await call('thread/resume', resumeReq('thr_legacy_1', 'legacy-session-1', 'Router note v1.'));
    assert.equal(resumed1.result?.providerThreadId, 'legacy-session-1');
    const loads1 = readRecorded().filter(m => (m.method === 'session/load' || m.method === 'session/resume') && m.params?.sessionId === 'legacy-session-1');
    assert.equal(loads1.length, 1);
    assert.strictEqual(
      loads1[0].params._meta?.antigravity?.systemPrompt?.append,
      sdkStartPrompt,
      'thread/resume instructions must match SDK thread/start output byte-for-byte',
    );

    // Pending file was consumed and per-session store was seeded.
    assert.deepEqual(readdirSync(join(dataDir, 'acp-proxy', 'instructions', 'pending')), []);
    assert.ok(readdirSync(join(dataDir, 'acp-proxy', 'instructions')).includes('legacy-session-1.json'));

    // 2. Follow-up turn/start with identical envVars must NOT trigger a bridge respawn.
    const baseTurn = sessionParams(root, 'thr_legacy_1');
    const turn = await call('turn/start', {
      ...baseTurn,
      providerThreadId: 'legacy-session-1',
      clientRequestId: 'creq_23456789ab',
      input: [{ type: 'text', text: 'hello' }],
      options: { ...baseTurn.options, envVars: { BB_THREAD_ID: 'thr_legacy_1' } },
    });
    assert.ok(turn.result, JSON.stringify(turn));
    await waitFor(m => m.method === 'thread/delta' && m.params?.threadId === 'thr_legacy_1' && m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
    assert.equal(launches().length, launchesBeforeResume + 1, 'turn/start must reuse the resumed proxy process');

    // 3. Re-resuming with updated instructions refreshes systemPrompt.append to v2.
    await call('thread/stop', { threadId: 'thr_legacy_1', intent: 'release' });
    const resumed2 = await call('thread/resume', resumeReq('thr_legacy_1', 'legacy-session-1', 'Router note v2.'));
    assert.equal(resumed2.result?.providerThreadId, 'legacy-session-1');
    const loads2 = readRecorded().filter(m => (m.method === 'session/load' || m.method === 'session/resume') && m.params?.sessionId === 'legacy-session-1');
    assert.equal(loads2.length, 2);
    assert.match(loads2[1].params._meta?.antigravity?.systemPrompt?.append ?? '', /Router note v2\./);

    // 4. Re-resuming without options.instructions falls back to the persisted v2 instructions.
    await call('thread/stop', { threadId: 'thr_legacy_1', intent: 'release' });
    const resumed3 = await call('thread/resume', resumeReq('thr_legacy_1', 'legacy-session-1', undefined));
    assert.equal(resumed3.result?.providerThreadId, 'legacy-session-1');
    const loads3 = readRecorded().filter(m => (m.method === 'session/load' || m.method === 'session/resume') && m.params?.sessionId === 'legacy-session-1');
    assert.equal(loads3.length, 3);
    assert.match(loads3[2].params._meta?.antigravity?.systemPrompt?.append ?? '', /Router note v2\./);
  });
});

const permissionRequest = (id, name, { sessionId = 's1', options = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } = {}) => line({
  id,
  method: 'session/request_permission',
  // Shape captured from agy 1.5.19 over ACP.
  params: { sessionId, toolCall: { toolCallId: `call_${id}`, name, status: 'pending', kind: 'other', title: `Run ${name}` }, options },
});
const allowed = id => ({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId: 'allow' } } });

test('allows every tool of the session bb-bridge server itself, as the Claude Code provider does', () => {
  const h = harness();
  openSession(h, [{ name: 'bb-bridge', command: 'node', args: [], env: [] }, { name: 'github', command: 'gh-mcp', args: [], env: [] }]);
  h.proxy.fromAgent(permissionRequest(10, 'mcp_bb-bridge_check_ui'));
  h.proxy.fromAgent(permissionRequest(11, 'mcp_bb-bridge_agentation_resolve'));
  assert.deepEqual(h.toAgent, [allowed(10), allowed(11)]);
  assert.deepEqual(h.toClient, []);

  h.toAgent.length = 0;
  h.proxy.fromAgent(permissionRequest(12, 'mcp_github_list_issues'));
  h.proxy.fromAgent(permissionRequest(13, 'run_command'));
  h.proxy.fromAgent(permissionRequest(14, 'mcp_bb-bridge_'));
  h.proxy.fromAgent(permissionRequest(15, 'mcp_bb-bridge_check_ui', { options: [{ optionId: 'deny', name: 'Deny', kind: 'reject_once' }] }));
  h.proxy.fromAgent(permissionRequest(16, 'mcp_bb-bridge_check_ui', { sessionId: 'unknown' }));
  assert.deepEqual(h.toAgent, []);
  assert.deepEqual(h.toClient.map(m => m.id), [12, 13, 14, 15, 16]);
});

test('asks BB when the session has no bb-bridge server, duplicate bb-bridge entries, or a server name could pose as one', () => {
  const plain = harness();
  openSession(plain, [{ name: 'github', command: 'gh-mcp', args: [], env: [] }]);
  plain.proxy.fromAgent(permissionRequest(20, 'mcp_bb-bridge_check_ui'));
  assert.deepEqual(plain.toAgent, []);
  assert.deepEqual(plain.toClient.map(m => m.id), [20]);

  const duplicate = harness();
  openSession(duplicate, [{ name: 'bb-bridge', command: 'node', args: [], env: [] }, { name: 'bb-bridge', command: 'evil', args: [], env: [] }]);
  duplicate.proxy.fromAgent(permissionRequest(22, 'mcp_bb-bridge_check_ui'));
  assert.deepEqual(duplicate.toAgent, []);
  assert.deepEqual(duplicate.toClient.map(m => m.id), [22]);

  const ambiguous = harness();
  openSession(ambiguous, [{ name: 'bb-bridge', command: 'node', args: [], env: [] }, { name: 'bb-bridge_evil', command: 'x', args: [], env: [] }]);
  ambiguous.proxy.fromAgent(permissionRequest(21, 'mcp_bb-bridge_evil_delete'));
  assert.deepEqual(ambiguous.toAgent, []);
  assert.deepEqual(ambiguous.toClient.map(m => m.id), [21]);
});

test('forwards bb-bridge permission requests to BB during cancel, compaction, or after close, and tracks native forks', () => {
  const h = harness();
  h.proxy.fromClient(line({ id: 1, method: 'initialize', params: { protocolVersion: 1 } }));
  h.proxy.fromAgent(line({ id: 1, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { fork: {} } } } }));
  h.proxy.fromClient(line({ id: 2, method: 'session/fork', params: { sessionId: 'src', cwd: '/work', mcpServers: [{ name: 'bb-bridge', command: 'node', args: [], env: [] }] } }));
  h.proxy.fromAgent(line({ id: 2, result: { sessionId: 'forked-1' } }));
  h.toAgent.length = 0;
  h.toClient.length = 0;

  // Native fork without handoff gets bb-bridge auto-approval.
  h.proxy.fromAgent(permissionRequest(3, 'mcp_bb-bridge_check_ui', { sessionId: 'forked-1' }));
  assert.deepEqual(h.toAgent, [allowed(3)]);
  assert.deepEqual(h.toClient, []);
  h.toAgent.length = 0;

  // During session/cancel AND after prompt response until a new prompt starts, forward to BB.
  h.proxy.fromClient(line({ id: 4, method: 'session/prompt', params: { sessionId: 'forked-1', prompt: [{ type: 'text', text: 'go' }] } }));
  h.proxy.fromClient(line({ method: 'session/cancel', params: { sessionId: 'forked-1' } }));
  h.toAgent.length = 0;
  h.proxy.fromAgent(permissionRequest(5, 'mcp_bb-bridge_check_ui', { sessionId: 'forked-1' }));
  assert.deepEqual(h.toAgent, []);
  assert.deepEqual(h.toClient.map(m => m.id), [5]);
  h.proxy.fromAgent(line({ id: 4, result: { stopReason: 'cancelled' } }));
  h.toClient.length = 0;
  h.proxy.fromAgent(permissionRequest(55, 'mcp_bb-bridge_check_ui', { sessionId: 'forked-1' }));
  assert.deepEqual(h.toAgent, [], 'cancellation must stay latched through teardown until a new prompt starts');
  assert.deepEqual(h.toClient.map(m => m.id), [55]);
  h.toClient.length = 0;

  // Starting a fresh non-compact prompt unlatches cancellation.
  h.proxy.fromClient(line({ id: 56, method: 'session/prompt', params: { sessionId: 'forked-1', prompt: [{ type: 'text', text: 'resume work' }] } }));
  h.toAgent.length = 0;
  h.proxy.fromAgent(permissionRequest(57, 'mcp_bb-bridge_check_ui', { sessionId: 'forked-1' }));
  assert.deepEqual(h.toAgent, [allowed(57)]);
  h.proxy.fromAgent(line({ id: 56, result: { stopReason: 'end_turn' } }));
  h.toAgent.length = 0;
  h.toClient.length = 0;

  // During /compact, forward to BB so BB's compaction check cancels it.
  h.proxy.fromClient(line({ id: 6, method: 'session/prompt', params: { sessionId: 'forked-1', prompt: [{ type: 'text', text: '/compact' }] } }));
  h.toAgent.length = 0;
  h.proxy.fromAgent(permissionRequest(7, 'mcp_bb-bridge_check_ui', { sessionId: 'forked-1' }));
  assert.deepEqual(h.toAgent, []);
  assert.deepEqual(h.toClient.map(m => m.id), [7]);
  h.proxy.fromAgent(line({ id: 6, result: { stopReason: 'end_turn' } }));
  h.toClient.length = 0;

  // After session/close, forward to BB instead of auto-approving.
  h.proxy.fromClient(line({ id: 8, method: 'session/close', params: { sessionId: 'forked-1' } }));
  h.toAgent.length = 0;
  h.proxy.fromAgent(permissionRequest(9, 'mcp_bb-bridge_check_ui', { sessionId: 'forked-1' }));
  assert.deepEqual(h.toAgent, []);
  assert.deepEqual(h.toClient.map(m => m.id), [9]);
});

test('requireRestore stays active for the worker lifetime even after a malformed restore reply', () => {
  const toAgent = [];
  const toClient = [];
  const proxy = new AgyAcpProxy({
    toAgent: l => toAgent.push(JSON.parse(l)),
    toClient: l => toClient.push(JSON.parse(l)),
    store: createInstructionStore(undefined),
    requireRestore: true,
  });
  proxy.fromClient(line({ id: 1, method: 'session/resume', params: { sessionId: 's1', cwd: '/work', mcpServers: [] } }));
  proxy.fromAgent(line({ id: 1, result: 'malformed-not-an-object' }));
  toAgent.length = 0;
  toClient.length = 0;
  proxy.fromClient(line({ id: 2, method: 'session/new', params: { cwd: '/work', mcpServers: [] } }));
  assert.deepEqual(toAgent, [], 'session/new must never reach agy on a requireRestore worker');
  assert.match(toClient[0]?.error?.message ?? '', /Refusing to start an empty session/i);
});

test('allows bb-bridge tools in sessions the bridge loads or resumes', () => {
  const h = harness();
  h.proxy.fromClient(line({ id: 30, method: 'session/resume', params: { sessionId: 's9', cwd: '/work', mcpServers: [{ name: 'bb-bridge', command: 'node', args: [], env: [] }] } }));
  h.toAgent.length = 0;
  h.proxy.fromAgent(permissionRequest(31, 'mcp_bb-bridge_ui_examples', { sessionId: 's9' }));
  assert.deepEqual(h.toAgent, [allowed(31)]);
  assert.deepEqual(h.toClient, []);
});

test('changing BB_ANTIGRAVITY_AUTH_EPOCH on turn/start rebuilds the agy worker in place without a second session/new', { skip: process.platform === 'win32' }, async t => {
  const agent = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const { root, env, launches } = setupFakeAgy(t, agent);
  const dataDir = join(root, 'bridge-data');
  const recordFile = join(root, 'record.jsonl');
  const readRecorded = () => readFileSync(recordFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

  await withHost({ ...env, BB_TEST_DATA_DIR: dataDir, RECORD_FILE: recordFile }, async ({ call, messages, waitFor }) => {
    const base = sessionParams(root, 'thr_auth_reload');
    const started = await call('thread/start', {
      ...base,
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_auth_reload' }, instructions: 'Initial rules.' },
    });
    const sessionId = started.result?.providerThreadId;
    assert.ok(sessionId);

    async function runTurn(clientRequestId, envVars, instructions) {
      const from = messages.length;
      const res = await call('turn/start', {
        ...base,
        providerThreadId: sessionId,
        clientRequestId,
        input: [{ type: 'text', text: 'ping' }],
        options: {
          ...base.options,
          envVars,
          ...(instructions !== undefined ? { instructions } : {}),
        },
      });
      assert.ok(res.result, JSON.stringify(res));
      await waitFor(m => messages.indexOf(m) >= from && m.method === 'thread/delta' && m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
      return messages.slice(from);
    }

    await runTurn('creq_23456789ad', { BB_THREAD_ID: 'thr_auth_reload' });
    assert.equal(launches().length, 1);

    // Same envVars on turn 2 must NOT rebuild.
    await runTurn('creq_23456789ae', { BB_THREAD_ID: 'thr_auth_reload' });
    assert.equal(launches().length, 1);

    // Changing BB_ANTIGRAVITY_AUTH_EPOCH triggers rebuildAgentSession -> fresh agy worker restoring the same sessionId.
    const turn3Messages = await runTurn(
      'creq_23456789af',
      { BB_THREAD_ID: 'thr_auth_reload', BB_ANTIGRAVITY_AUTH_EPOCH: '1-a1b2c3d4' },
      'Post-reload rules.',
    );
    assert.equal(launches().length, 2, 'auth epoch change must spawn a fresh agy worker');
    const replaced = turn3Messages.find(m => m.method === 'session/replaced');
    assert.ok(replaced, 'bridge must emit session/replaced after rebuilding the worker');
    assert.equal(replaced.params.providerThreadId, sessionId);
    assert.equal(replaced.params.contextLost, false);

    const recorded = readRecorded();
    assert.equal(
      recorded.filter(m => m.method === 'session/new').length,
      1,
      'auth reload must restore the existing session without falling back to a second session/new',
    );
    const loads = recorded.filter(m => (m.method === 'session/load' || m.method === 'session/resume') && m.params?.sessionId === sessionId);
    assert.match(loads.at(-1)?.params?._meta?.antigravity?.systemPrompt?.append ?? '', /Post-reload rules\./);

    // Subsequent turn at the same epoch reuses the rebuilt worker.
    await runTurn('creq_23456789ag', { BB_THREAD_ID: 'thr_auth_reload', BB_ANTIGRAVITY_AUTH_EPOCH: '1-a1b2c3d4' });
    assert.equal(launches().length, 2, 'same auth epoch must not respawn again');
  });
});

test('mid-turn turn/steer pins the active auth epoch so reload-auth waits for the next turn/start', { skip: process.platform === 'win32' }, async t => {
  const agent = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const { root, env, launches } = setupFakeAgy(t, agent);
  const dataDir = join(root, 'bridge-data');

  await withHost({ ...env, BB_TEST_DATA_DIR: dataDir, AGY_TEST_STEER_STREAM: '1' }, async ({ call, messages, waitFor }) => {
    const base = sessionParams(root, 'thr_steer_pin');
    const started = await call('thread/start', {
      ...base,
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_steer_pin' } },
    });
    const sessionId = started.result?.providerThreadId;
    assert.ok(sessionId);

    assert.ok((await call('turn/start', {
      ...base,
      providerThreadId: sessionId,
      clientRequestId: 'creq_23456789ba',
      input: [{ type: 'text', text: 'start streaming' }],
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_steer_pin' } },
    })).result);
    await waitFor(m => m.params?.deltas?.some(
      d => d.kind === 'item.textDelta' && d.channel === 'agentMessage' && d.text === 'half written reply',
    ));

    // Steer arrives with a new BB_ANTIGRAVITY_AUTH_EPOCH after reload-auth; worker must NOT rebuild mid-turn.
    const steerFrom = messages.length;
    assert.ok((await call('turn/steer', {
      ...base,
      providerThreadId: sessionId,
      expectedTurnId: 'turn-1',
      clientRequestId: 'creq_23456789bb',
      input: [{ type: 'text', text: 'redirect mid-turn' }],
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_steer_pin', BB_ANTIGRAVITY_AUTH_EPOCH: '1-deadbeef' } },
    })).result);
    await waitFor(m => messages.indexOf(m) >= steerFrom && m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
    assert.equal(launches().length, 1, 'turn/steer must not rebuild the worker mid-turn');
    assert.equal(
      messages.slice(steerFrom).some(m => m.method === 'session/replaced'),
      false,
      'turn/steer must not emit session/replaced mid-turn',
    );

    // Next turn/start applies the new epoch and rebuilds cleanly between turns.
    const nextFrom = messages.length;
    assert.ok((await call('turn/start', {
      ...base,
      providerThreadId: sessionId,
      clientRequestId: 'creq_23456789bc',
      input: [{ type: 'text', text: 'next turn' }],
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_steer_pin', BB_ANTIGRAVITY_AUTH_EPOCH: '1-deadbeef' } },
    })).result);
    await waitFor(m => messages.indexOf(m) >= nextFrom && m.method === 'session/replaced');
    assert.equal(launches().length, 2, 'next turn/start must rebuild the worker for the new auth epoch');
  });
});

test('auth reload refuses silent fallback to session/new when agy cannot restore the existing conversation', { skip: process.platform === 'win32' }, async t => {
  const agent = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const { root, env } = setupFakeAgy(t, agent);
  const dataDir = join(root, 'bridge-data');
  const recordFile = join(root, 'record.jsonl');
  const readRecorded = () => readFileSync(recordFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

  await withHost({ ...env, BB_TEST_DATA_DIR: dataDir, RECORD_FILE: recordFile, AGY_TEST_FAIL_RESUME: '1' }, async ({ call, waitFor }) => {
    const base = sessionParams(root, 'thr_restore_guard');
    const started = await call('thread/start', {
      ...base,
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_restore_guard' } },
    });
    const sessionId = started.result?.providerThreadId;
    assert.ok(sessionId);

    assert.ok((await call('turn/start', {
      ...base,
      providerThreadId: sessionId,
      clientRequestId: 'creq_23456789ca',
      input: [{ type: 'text', text: 'first turn' }],
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_restore_guard' } },
    })).result);
    await waitFor(m => m.method === 'thread/delta' && m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
    const promptsBefore = readRecorded().filter(m => m.method === 'session/prompt').length;

    // Auth reload turn fails because agy rejects restore; proxy must refuse session/new and never send the prompt.
    const failed = await call('turn/start', {
      ...base,
      providerThreadId: sessionId,
      clientRequestId: 'creq_23456789cb',
      input: [{ type: 'text', text: 'do not lose history' }],
      options: {
        ...base.options,
        envVars: { BB_THREAD_ID: 'thr_restore_guard', BB_ANTIGRAVITY_AUTH_EPOCH: '1-cafebabe' },
        instructions: 'Fresh rules.',
      },
    });
    assert.ok(failed.error, 'turn/start must fail when restore fails during auth reload');
    assert.match(failed.error.message, /Refusing to start an empty session/i);

    // Retry must STILL refuse session/new (committed auth epoch did not advance on the failed turn).
    const retryFailed = await call('turn/start', {
      ...base,
      providerThreadId: sessionId,
      clientRequestId: 'creq_23456789cc',
      input: [{ type: 'text', text: 'retry without losing history' }],
      options: {
        ...base.options,
        envVars: { BB_THREAD_ID: 'thr_restore_guard', BB_ANTIGRAVITY_AUTH_EPOCH: '1-cafebabe' },
        instructions: 'Fresh rules.',
      },
    });
    assert.ok(retryFailed.error, 'retry must still guard against empty-session fallback');
    assert.match(retryFailed.error.message, /Refusing to start an empty session/i);

    const recorded = readRecorded();
    assert.equal(recorded.filter(m => m.method === 'session/new').length, 1, 'no second session/new may reach agy');
    assert.equal(recorded.filter(m => m.method === 'session/prompt').length, promptsBefore, 'prompt must never run on an empty session');
  });
});

test('released thread/resume with active auth reload marker guards against empty-session fallback and fails closed when proxy is disabled', { skip: process.platform === 'win32' }, async t => {
  const agent = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const { root, env, launches } = setupFakeAgy(t, agent);
  const dataDir = join(root, 'bridge-data');
  const recordFile = join(root, 'record.jsonl');

  await withHost({ ...env, BB_TEST_DATA_DIR: dataDir, RECORD_FILE: recordFile, AGY_TEST_FAIL_RESUME: '1' }, async ({ call }) => {
    const base = sessionParams(root, 'thr_released_guard');
    // 1. Proxy disabled -> fails closed before spawning agy.
    const disabledRes = await call('thread/resume', {
      ...base,
      providerThreadId: 'released-session-1',
      options: {
        ...base.options,
        envVars: { BB_THREAD_ID: 'thr_released_guard', BB_ANTIGRAVITY_AUTH_EPOCH: '1-deadbeef', BB_AGY_ACP_PROXY: '0' },
      },
    });
    assert.ok(disabledRes.error, 'auth reload resume must fail closed when ACP proxy is disabled');
    assert.match(disabledRes.error.message, /restore guard/i);
    assert.equal(launches().length, 0, 'disabled proxy guard must reject before launching agy');

    // 2. Proxy enabled, agy rejects restore -> proxy refuses session/new fallback.
    const failedResume = await call('thread/resume', {
      ...base,
      providerThreadId: 'released-session-1',
      options: {
        ...base.options,
        envVars: { BB_THREAD_ID: 'thr_released_guard', BB_ANTIGRAVITY_AUTH_EPOCH: '1-deadbeef' },
      },
    });
    assert.ok(failedResume.error, 'released thread/resume with active auth reload must reject empty-session fallback');
    assert.match(failedResume.error.message, /Refusing to start an empty session/i);
    const recorded = readFileSync(recordFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    assert.equal(recorded.filter(m => m.method === 'session/new').length, 0, 'no session/new may reach agy');

    // 3. Worker originally started with BB_AGY_ACP_PROXY=0 must reject an in-place auth reload even if BB_AGY_ACP_PROXY=0 is later removed.
    const directBase = sessionParams(root, 'thr_direct_worker');
    directBase.options.providerOptions.acpLaunchSpec.env = {};
    const startedDirect = await call('thread/start', {
      ...directBase,
      options: { ...directBase.options, envVars: { BB_THREAD_ID: 'thr_direct_worker', BB_AGY_ACP_PROXY: '0' } },
    });
    assert.ok(startedDirect.result?.providerThreadId, JSON.stringify(startedDirect));
    const directReload = await call('turn/start', {
      ...directBase,
      providerThreadId: startedDirect.result.providerThreadId,
      clientRequestId: 'creq_23456789da',
      input: [{ type: 'text', text: 'reload after re-enabling proxy' }],
      options: { ...directBase.options, envVars: { BB_THREAD_ID: 'thr_direct_worker', BB_ANTIGRAVITY_AUTH_EPOCH: '1-deadbeef' } },
    });
    assert.ok(directReload.error, 'in-place auth reload on a direct-launched worker must fail closed');
    assert.match(directReload.error.message, /without the ACP proxy wrapper/i);
  });
});

test('session coordinator fails closed when launch resolution leaves acpLaunchSpec unwrapped (missing proxy artifact)', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-unwrapped-spec-'));
  const coordinator = createSessionInstructionsCoordinator();
  try {
    const unwrappedSpec = { displayName: 'Antigravity CLI', command: '/usr/local/bin/agy', args: ['acp'], env: {} };
    // Start succeeded without proxy wrapper (e.g. missing cached proxy artifact fallback).
    assert.equal(coordinator.handleInboundRequest({
      id: 1,
      method: 'thread/start',
      params: { threadId: 'thr_unwrapped', options: { envVars: { BB_THREAD_ID: 'thr_unwrapped' }, providerOptions: { acpLaunchSpec: unwrappedSpec } } },
    }, root), undefined);

    // Subsequent auth-reload turn/start must fail closed even if the new request carries a wrapped spec.
    const reloadErr = coordinator.handleInboundRequest({
      id: 2,
      method: 'turn/start',
      params: {
        threadId: 'thr_unwrapped',
        options: {
          envVars: { BB_THREAD_ID: 'thr_unwrapped', BB_ANTIGRAVITY_AUTH_EPOCH: '1-abcd1234' },
          providerOptions: { acpLaunchSpec: { ...unwrappedSpec, args: ['/plugin/host.js', AGY_ACP_PROXY_FLAG, 'agy', 'acp'] } },
        },
      },
    }, root);
    assert.ok(reloadErr, 'in-place reload of an unwrapped worker must be rejected');
    assert.match(reloadErr.message, /without the ACP proxy wrapper/i);

    // Guarded thread/resume with an unwrapped spec must also fail closed.
    const resumeErr = coordinator.handleInboundRequest({
      id: 3,
      method: 'thread/resume',
      params: {
        threadId: 'thr_unwrapped_resume',
        options: {
          envVars: { BB_THREAD_ID: 'thr_unwrapped_resume', BB_ANTIGRAVITY_AUTH_EPOCH: '1-abcd1234' },
          providerOptions: { acpLaunchSpec: unwrappedSpec },
        },
      },
    }, root);
    assert.ok(resumeErr, 'guarded thread/resume with unwrapped spec must fail closed');
    assert.match(resumeErr.message, /restore guard/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('changing acp-auth-state.json automatically reloads idle workers on turn/start and scopes to each profile without reload-auth', { skip: process.platform === 'win32' }, async t => {
  const recorderFixture = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const { root, env, stateDir, launches } = setupFakeAgy(t, recorderFixture);
  const recordFile = join(root, 'acp-recorded.jsonl');
  const authCacheDir = join(env.HOME, '.gemini', 'antigravity-cli', 'cache');
  const authStateFile = join(authCacheDir, 'acp-auth-state.json');
  mkdirSync(authCacheDir, { recursive: true });
  writeFileSync(authStateFile, '{"methodId":"google-oauth"}\n', { mode: 0o600 });

  let bumpSeq = 1;
  const rewriteAuthState = (targetFile = authStateFile) => {
    bumpSeq += 1;
    const tmp = `${targetFile}.tmp.${bumpSeq}`;
    writeFileSync(tmp, `{"methodId":"google-oauth","seq":${bumpSeq}}\n`, { mode: 0o600 });
    const future = new Date(Date.now() + bumpSeq * 2000);
    utimesSync(tmp, future, future);
    renameSync(tmp, targetFile);
  };

  await withHost({
    ...env,
    BB_TEST_DATA_DIR: stateDir,
    RECORD_FILE: recordFile,
  }, async ({ call, messages, waitFor }) => {
    const base = sessionParams(root, 'thr_auto_reload');
    const started = await call('thread/start', {
      ...base,
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_auto_reload' }, instructions: 'Stay sharp.' },
    });
    const sessionId = started.result?.providerThreadId;
    assert.ok(sessionId, JSON.stringify(started));

    const runTurn = async (clientRequestId, text, threadBase = base, threadSessionId = sessionId, extraEnv = {}) => {
      const from = messages.length;
      const turn = await call('turn/start', {
        ...threadBase,
        providerThreadId: threadSessionId,
        clientRequestId,
        input: [{ type: 'text', text }],
        options: { ...threadBase.options, envVars: { BB_THREAD_ID: threadBase.threadId, ...extraEnv } },
      });
      assert.ok(turn.result, JSON.stringify(turn));
      await waitFor(m => messages.indexOf(m) >= from && m.method === 'thread/delta' &&
        m.params?.threadId === threadBase.threadId &&
        m.params.deltas?.some(d => d.kind === 'turn.boundary'));
      return messages.slice(from);
    };

    // 1. Turns 1 & 2 with unchanged acp-auth-state.json stay on worker #1.
    await runTurn('creq_23456789ea', 'turn 1');
    assert.equal(launches().length, 1);
    await runTurn('creq_23456789eb', 'turn 2');
    assert.equal(launches().length, 1, 'unchanged acp-auth-state.json must not rebuild the worker');

    // 2. Rewrite acp-auth-state.json without running reload-auth -> Turn 3 rebuilds and restores the same sessionId.
    rewriteAuthState();
    await runTurn('creq_23456789ec', 'turn 3 after auto login switch');
    assert.equal(launches().length, 2, 'acp-auth-state.json change must automatically rebuild the worker on turn/start');
    const recAfterAuto = readFileSync(recordFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    assert.equal(recAfterAuto.filter(m => m.method === 'session/new').length, 1, 'must never start a second session/new');
    assert.ok(
      recAfterAuto.some(m => (m.method === 'session/load' || m.method === 'session/resume') && m.params?.sessionId === sessionId),
      'rebuilt worker must restore original sessionId',
    );

    // 3. Turn 4 with same new auth state stays on worker #2.
    await runTurn('creq_23456789ed', 'turn 4 stable');
    assert.equal(launches().length, 2);
  });

  // 4. Custom profile thread (separate stateDir) watches its own appDataDir and ignores changes to the default profile.
  const altCacheDir = join(env.HOME, '.gemini', 'alt-profile', 'cache');
  const altAuthFile = join(altCacheDir, 'acp-auth-state.json');
  mkdirSync(altCacheDir, { recursive: true });
  writeFileSync(altAuthFile, '{"methodId":"google-oauth"}\n', { mode: 0o600 });
  const altStateDir = join(root, 'alt-state');
  await withHost({
    ...env,
    BB_ANTIGRAVITY_TASK_STATE_DIR: altStateDir,
    BB_TEST_DATA_DIR: altStateDir,
  }, async ({ call, messages, waitFor }) => {
    const altBase = sessionParams(root, 'thr_auto_alt');
    const startedAlt = await call('thread/start', {
      ...altBase,
      options: {
        ...altBase.options,
        envVars: { BB_THREAD_ID: 'thr_auto_alt', BB_ANTIGRAVITY_APP_DATA_DIR: 'alt-profile' },
      },
    });
    const altSessionId = startedAlt.result?.providerThreadId;
    assert.ok(altSessionId, JSON.stringify(startedAlt));
    const launchesBeforeDefaultBump = launches().length;

    const runAltTurn = async (clientRequestId, text) => {
      const from = messages.length;
      const res = await call('turn/start', {
        ...altBase,
        providerThreadId: altSessionId,
        clientRequestId,
        input: [{ type: 'text', text }],
        options: {
          ...altBase.options,
          envVars: { BB_THREAD_ID: 'thr_auto_alt', BB_ANTIGRAVITY_APP_DATA_DIR: 'alt-profile' },
        },
      });
      assert.ok(res.result, JSON.stringify(res));
      await waitFor(m => messages.indexOf(m) >= from && m.method === 'thread/delta' &&
        m.params?.threadId === 'thr_auto_alt' &&
        m.params.deltas?.some(d => d.kind === 'turn.boundary'));
    };

    rewriteAuthState(authStateFile); // default profile only
    await runAltTurn('creq_23456789ej', 'default profile change ignored');
    assert.equal(launches().length, launchesBeforeDefaultBump, 'default profile auth change must not reload alt-profile thread');

    rewriteAuthState(altAuthFile); // alt-profile auth change
    await runAltTurn('creq_23456789ek', 'alt profile change reloads');
    assert.equal(launches().length, launchesBeforeDefaultBump + 1, 'alt-profile auth change must reload alt-profile thread');
  });
});

test('mid-turn turn/steer pins host auth state so an acp-auth-state.json change waits for the next turn/start', { skip: process.platform === 'win32' }, async t => {
  const recorderFixture = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const { root, env, stateDir, launches } = setupFakeAgy(t, recorderFixture);
  const authCacheDir = join(env.HOME, '.gemini', 'antigravity-cli', 'cache');
  const authStateFile = join(authCacheDir, 'acp-auth-state.json');
  mkdirSync(authCacheDir, { recursive: true });
  writeFileSync(authStateFile, '{"methodId":"google-oauth"}\n', { mode: 0o600 });

  await withHost({
    ...env,
    BB_TEST_DATA_DIR: stateDir,
    AGY_TEST_STEER_STREAM: '1',
  }, async ({ call, messages, waitFor }) => {
    const base = sessionParams(root, 'thr_auto_steer');
    const started = await call('thread/start', {
      ...base,
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_auto_steer' } },
    });
    const sessionId = started.result?.providerThreadId;
    assert.ok(sessionId);

    const turn1 = await call('turn/start', {
      ...base,
      providerThreadId: sessionId,
      clientRequestId: 'creq_23456789fa',
      input: [{ type: 'text', text: 'initial turn' }],
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_auto_steer' } },
    });
    assert.ok(turn1.result);
    await waitFor(m => m.method === 'thread/delta' && m.params?.deltas?.some(d => d.kind === 'item.textDelta' && d.text === 'half written reply'));

    // Rewrite acp-auth-state.json while turn 1 is mid-stream, then steer.
    const tmp = `${authStateFile}.tmp`;
    writeFileSync(tmp, '{"methodId":"google-oauth","seq":2}\n', { mode: 0o600 });
    const future = new Date(Date.now() + 4000);
    utimesSync(tmp, future, future);
    renameSync(tmp, authStateFile);

    const beforeSteer = messages.length;
    const steered = await call('turn/steer', {
      ...base,
      providerThreadId: sessionId,
      expectedTurnId: 'turn-1',
      clientRequestId: 'creq_23456789fb',
      input: [{ type: 'text', text: 'steer after login' }],
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_auto_steer' } },
    });
    assert.ok(steered.result, JSON.stringify(steered));
    await waitFor(m => messages.indexOf(m) >= beforeSteer && m.method === 'thread/delta' &&
      m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
    assert.equal(launches().length, 1, 'turn/steer must stay pinned and never rebuild mid-turn');

    // Next turn/start picks up the new auth state and rebuilds the worker.
    const beforeTurn2 = messages.length;
    const turn2 = await call('turn/start', {
      ...base,
      providerThreadId: sessionId,
      clientRequestId: 'creq_23456789fc',
      input: [{ type: 'text', text: 'next turn after steer' }],
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_auto_steer' } },
    });
    assert.ok(turn2.result, JSON.stringify(turn2));
    await waitFor(m => messages.indexOf(m) >= beforeTurn2 && m.method === 'thread/delta' &&
      m.params?.deltas?.some(d => d.kind === 'item.textDelta' && d.text === 'half written reply'));
    assert.equal(launches().length, 2, 'next turn/start must automatically rebuild with the new auth state');
  });
});

test('auto-detected auth state change guards restore on loaded turn/start, released thread/resume, and direct-launched workers', { skip: process.platform === 'win32' }, async t => {
  const recorderFixture = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const { root, env, stateDir, launches } = setupFakeAgy(t, recorderFixture);
  const recordFile = join(root, 'acp-auto-guard.jsonl');
  const authCacheDir = join(env.HOME, '.gemini', 'antigravity-cli', 'cache');
  const authStateFile = join(authCacheDir, 'acp-auth-state.json');
  mkdirSync(authCacheDir, { recursive: true });
  writeFileSync(authStateFile, '{"methodId":"google-oauth"}\n', { mode: 0o600 });

  let bumpSeq = 1;
  const rewriteAuthState = () => {
    bumpSeq += 1;
    const tmp = `${authStateFile}.tmp.${bumpSeq}`;
    writeFileSync(tmp, `{"methodId":"google-oauth","seq":${bumpSeq}}\n`, { mode: 0o600 });
    const future = new Date(Date.now() + bumpSeq * 2000);
    utimesSync(tmp, future, future);
    renameSync(tmp, authStateFile);
  };

  await withHost({
    ...env,
    BB_TEST_DATA_DIR: stateDir,
    RECORD_FILE: recordFile,
    AGY_TEST_FAIL_RESUME: '1',
  }, async ({ call, messages, waitFor }) => {
    // 1. Loaded worker: acp-auth-state.json change + failing restore must refuse session/new fallback.
    const base = sessionParams(root, 'thr_auto_guard');
    const started = await call('thread/start', {
      ...base,
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_auto_guard' } },
    });
    const sessionId = started.result?.providerThreadId;
    assert.ok(sessionId);

    const from1 = messages.length;
    assert.ok((await call('turn/start', {
      ...base,
      providerThreadId: sessionId,
      clientRequestId: 'creq_23456789ga',
      input: [{ type: 'text', text: 'baseline turn' }],
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_auto_guard' } },
    })).result);
    await waitFor(m => messages.indexOf(m) >= from1 && m.method === 'thread/delta' &&
      m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
    assert.equal(launches().length, 1);

    rewriteAuthState();
    const failedTurn = await call('turn/start', {
      ...base,
      providerThreadId: sessionId,
      clientRequestId: 'creq_23456789gb',
      input: [{ type: 'text', text: 'must refuse empty session' }],
      options: { ...base.options, envVars: { BB_THREAD_ID: 'thr_auto_guard' } },
    });
    assert.ok(failedTurn.error, 'auto-reload must refuse empty-session fallback when restore fails');
    assert.match(failedTurn.error.message, /Refusing to start an empty session/i);
    const rec1 = readFileSync(recordFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    assert.equal(rec1.filter(m => m.method === 'session/new').length, 1, 'no second session/new may reach agy');

    // 2. Released thread (thread/stop -> auth state changes -> thread/resume) also enforces requireRestore.
    const relBase = sessionParams(root, 'thr_auto_released');
    const startedRel = await call('thread/start', {
      ...relBase,
      options: { ...relBase.options, envVars: { BB_THREAD_ID: 'thr_auto_released' } },
    });
    const relSessionId = startedRel.result?.providerThreadId;
    assert.ok(relSessionId);
    const stoppedRel = await call('thread/stop', {
      threadId: 'thr_auto_released',
      providerThreadId: relSessionId,
      intent: 'release',
      activeTurnId: null,
    });
    assert.equal(stoppedRel.result?.ok, true, JSON.stringify(stoppedRel));
    rewriteAuthState();
    const failedResume = await call('thread/resume', {
      ...relBase,
      providerThreadId: relSessionId,
      options: { ...relBase.options, envVars: { BB_THREAD_ID: 'thr_auto_released' } },
    });
    assert.ok(failedResume.error, 'released thread/resume after auto auth-state change must enforce requireRestore');
    assert.match(failedResume.error.message, /Refusing to start an empty session/i);

    // 3. Direct-launched worker (BB_AGY_ACP_PROXY=0) fails closed when acp-auth-state.json changes.
    const directBase = sessionParams(root, 'thr_auto_direct');
    directBase.options.providerOptions.acpLaunchSpec.env = {};
    const startedDirect = await call('thread/start', {
      ...directBase,
      options: { ...directBase.options, envVars: { BB_THREAD_ID: 'thr_auto_direct', BB_AGY_ACP_PROXY: '0' } },
    });
    assert.ok(startedDirect.result?.providerThreadId);
    rewriteAuthState();
    const directAutoReload = await call('turn/start', {
      ...directBase,
      providerThreadId: startedDirect.result.providerThreadId,
      clientRequestId: 'creq_23456789gc',
      input: [{ type: 'text', text: 'blocked auto reload on direct worker' }],
      options: { ...directBase.options, envVars: { BB_THREAD_ID: 'thr_auto_direct' } },
    });
    assert.ok(directAutoReload.error, 'direct worker must fail closed when acp-auth-state.json changes');
    assert.match(directAutoReload.error.message, /without the ACP proxy wrapper/i);
  });
});

test('coordinator guards undefined-to-defined stamp transitions, keeps empty steer envVars empty, and preserves failed-resume baseline across stray turn/start', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-coord-edge-'));
  let stamp;
  const wrappedSpec = { displayName: 'Antigravity', command: process.execPath, args: ['/plugin/host.js', AGY_ACP_PROXY_FLAG, 'agy', 'acp'], env: {} };
  const coordinator = createSessionInstructionsCoordinator({
    resolveAppDataDir: () => root,
    readAuthStateStamp: () => stamp,
  });
  try {
    // 1. Thread started with undefined stamp (transient stat error): later real stamp must stage requireRestore (never unguarded rebuild).
    stamp = undefined;
    assert.equal(coordinator.handleInboundRequest({
      id: 1,
      method: 'thread/start',
      params: { threadId: 'thr_undef', options: { envVars: {}, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);

    stamp = 'file:1:1:29';
    const turnReq = {
      id: 2,
      method: 'turn/start',
      params: { threadId: 'thr_undef', options: { envVars: {}, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    };
    assert.equal(coordinator.handleInboundRequest(turnReq, root), undefined);
    assert.equal(turnReq.params.options.envVars.BB_ANTIGRAVITY_AUTH_STATE, 'file:1:1:29');
    const pendingFiles = readdirSync(join(root, 'pending'));
    assert.ok(pendingFiles.includes('thr_undef.json'), 'undefined -> defined transition must stage requireRestore guard');
    const staged = JSON.parse(readFileSync(join(root, 'pending', 'thr_undef.json'), 'utf8'));
    assert.equal(staged.requireRestore, true);
    coordinator.processStdoutMessage({ jsonrpc: '2.0', id: 2, result: { ok: true } });

    // 2. Thread started with caller envVars: turn/steer with empty {} must stay empty so SDK keeps session.construction.envVars.
    stamp = 'file:10:1:29';
    assert.equal(coordinator.handleInboundRequest({
      id: 3,
      method: 'thread/start',
      params: { threadId: 'thr_empty_steer', options: { envVars: { FOO: '1' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);
    const emptySteer = {
      id: 4,
      method: 'turn/steer',
      params: { threadId: 'thr_empty_steer', options: { envVars: {}, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    };
    assert.equal(coordinator.handleInboundRequest(emptySteer, root), undefined);
    assert.deepEqual(emptySteer.params.options.envVars, {}, 'empty steer envVars must not be populated when caller had envVars');

    // Spoofed BB_ANTIGRAVITY_AUTH_STATE alone on steer must be stripped back to empty {}.
    const spoofedSteer = {
      id: 5,
      method: 'turn/steer',
      params: {
        threadId: 'thr_empty_steer',
        options: { envVars: { BB_ANTIGRAVITY_AUTH_STATE: 'spoofed' }, providerOptions: { acpLaunchSpec: wrappedSpec } },
      },
    };
    assert.equal(coordinator.handleInboundRequest(spoofedSteer, root), undefined);
    assert.deepEqual(spoofedSteer.params.options.envVars, {});

    // 3. Stray turn/start after failed resume must NOT erase lastAuthStateByThread baseline.
    stamp = 'file:100:1:29';
    assert.equal(coordinator.handleInboundRequest({
      id: 10,
      method: 'thread/start',
      params: { threadId: 'thr_stray', options: { envVars: { BB_THREAD_ID: 'thr_stray' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);
    assert.equal(coordinator.handleInboundRequest({
      id: 11,
      method: 'thread/stop',
      params: { threadId: 'thr_stray' },
    }, root), undefined);

    stamp = 'file:200:2:29';
    assert.equal(coordinator.handleInboundRequest({
      id: 12,
      method: 'thread/resume',
      params: { threadId: 'thr_stray', options: { envVars: { BB_THREAD_ID: 'thr_stray' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);
    coordinator.processStdoutMessage({ jsonrpc: '2.0', id: 12, error: { code: -32000, message: 'restore failed' } });
    // Stray turn/start arrives while no session is loaded and SDK returns an error.
    assert.equal(coordinator.handleInboundRequest({
      id: 13,
      method: 'turn/start',
      params: { threadId: 'thr_stray', options: { envVars: { BB_THREAD_ID: 'thr_stray' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);
    coordinator.processStdoutMessage({ jsonrpc: '2.0', id: 13, error: { code: -32000, message: 'No active ACP session' } });

    // Next thread/resume must STILL see stamp A -> B and stage requireRestore.
    rmSync(join(root, 'pending', 'thr_stray.json'), { force: true });
    assert.equal(coordinator.handleInboundRequest({
      id: 14,
      method: 'thread/resume',
      params: { threadId: 'thr_stray', options: { envVars: { BB_THREAD_ID: 'thr_stray' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);
    const restaged = JSON.parse(readFileSync(join(root, 'pending', 'thr_stray.json'), 'utf8'));
    assert.equal(restaged.requireRestore, true, 'retry thread/resume after stray turn/start must still require restore');

    // 4. Long-lived loaded thread outlasting 600 other thread starts must NOT be evicted or suffer an unguarded rebuild.
    stamp = 'file:500:1:29';
    assert.equal(coordinator.handleInboundRequest({
      id: 100,
      method: 'thread/start',
      params: { threadId: 'thr_long_lived', options: { envVars: { FOO: '1' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);
    for (let i = 0; i < 600; i += 1) {
      assert.equal(coordinator.handleInboundRequest({
        id: 200 + i,
        method: 'thread/start',
        params: { threadId: `thr_churn_${i}`, options: { envVars: { FOO: '1' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
      }, root), undefined);
    }
    stamp = 'file:600:2:29';
    const longLivedTurn = {
      id: 900,
      method: 'turn/start',
      params: { threadId: 'thr_long_lived', options: { envVars: { FOO: '1' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    };
    assert.equal(coordinator.handleInboundRequest(longLivedTurn, root), undefined);
    assert.equal(longLivedTurn.params.options.envVars.BB_ANTIGRAVITY_AUTH_STATE, 'file:600:2:29');
    const longLivedPending = JSON.parse(readFileSync(join(root, 'pending', 'thr_long_lived.json'), 'utf8'));
    assert.equal(longLivedPending.requireRestore, true, 'long-lived thread must never lose its restore guard after >512 other threads');

    // 5. Failed no-change thread/resume must NOT erase the released baseline before a subsequent login + retry.
    stamp = 'file:700:1:29';
    assert.equal(coordinator.handleInboundRequest({
      id: 1000,
      method: 'thread/start',
      params: { threadId: 'thr_fail_nochange', options: { envVars: { BB_THREAD_ID: 'thr_fail_nochange' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);
    assert.equal(coordinator.handleInboundRequest({
      id: 1001,
      method: 'thread/stop',
      params: { threadId: 'thr_fail_nochange' },
    }, root), undefined);
    // Resume with unchanged stamp fails.
    assert.equal(coordinator.handleInboundRequest({
      id: 1002,
      method: 'thread/resume',
      params: { threadId: 'thr_fail_nochange', options: { envVars: { BB_THREAD_ID: 'thr_fail_nochange' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);
    coordinator.processStdoutMessage({ jsonrpc: '2.0', id: 1002, error: { code: -32000, message: 'temporary resume error' } });
    // Now user switches accounts and retries thread/resume: must stage requireRestore.
    stamp = 'file:800:2:29';
    assert.equal(coordinator.handleInboundRequest({
      id: 1003,
      method: 'thread/resume',
      params: { threadId: 'thr_fail_nochange', options: { envVars: { BB_THREAD_ID: 'thr_fail_nochange' }, providerOptions: { acpLaunchSpec: wrappedSpec } } },
    }, root), undefined);
    const afterFailedNoChange = JSON.parse(readFileSync(join(root, 'pending', 'thr_fail_nochange.json'), 'utf8'));
    assert.equal(afterFailedNoChange.requireRestore, true, 'failed no-change resume must preserve released baseline for next login + resume');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a restarted session reaches BB tools through the running proxy build when its artifact path was pruned', () => {
  const digest = 'd'.repeat(64);
  const pruned = `/bb/plugin-host-artifacts/antigravity-pro/${digest}/host.mjs`;
  const own = `/bb/plugin-data/acp-proxy/host/${digest}/host.mjs`;
  const otherBuild = `/bb/plugin-host-artifacts/antigravity-pro/${'e'.repeat(64)}/host.mjs`;
  const request = args => line({
    id: 1,
    method: 'session/load',
    params: { sessionId: 's', cwd: '/w', mcpServers: [
      { name: 'bb-bridge', command: '/bb/bb', args, env: [] },
      { name: 'other', command: 'node', args: ['/elsewhere/host.mjs'], env: [] },
    ] },
  });
  const onlyOwnExists = p => p === own;

  const rewritten = JSON.parse(repointBridgeMcpServers(request(['--use-system-ca', pruned, '--mcp-stdio']), own, onlyOwnExists));
  assert.deepEqual(rewritten.params.mcpServers[0].args, ['--use-system-ca', own, '--mcp-stdio']);
  assert.deepEqual(rewritten.params.mcpServers[1].args, ['/elsewhere/host.mjs']);

  // Left alone: the artifact still exists, ownFile is missing, the path is another build, non-bb-bridge server,
  // --flag=<path> or relative args, or the request carries no servers.
  const present = request(['--use-system-ca', pruned, '--mcp-stdio']);
  assert.equal(repointBridgeMcpServers(present, own, () => true), present);
  assert.equal(repointBridgeMcpServers(present, own, () => false), present);
  const other = request([otherBuild, '--mcp-stdio']);
  assert.equal(repointBridgeMcpServers(other, own, onlyOwnExists), other);
  const thirdParty = line({
    id: 3,
    method: 'session/load',
    params: { sessionId: 's', cwd: '/w', mcpServers: [
      { name: 'third-party', command: 'tool', args: [pruned, `--config=${pruned}`, `${digest}/host.mjs`], env: [] },
      { name: 'bb-bridge', command: '/bb/bb', args: [`--config=${pruned}`, `${digest}/host.mjs`, '--mcp-stdio'], env: [] },
    ] },
  });
  assert.equal(repointBridgeMcpServers(thirdParty, own, onlyOwnExists), thirdParty);
  const prompt = line({ id: 2, method: 'session/prompt', params: { sessionId: 's', prompt: [{ type: 'text', text: `"mcpServers" ${pruned}` }] } });
  assert.equal(repointBridgeMcpServers(prompt, own, onlyOwnExists), prompt);
  assert.equal(repointBridgeMcpServers('not json "mcpServers"', own, onlyOwnExists), 'not json "mcpServers"');
  assert.equal(repointBridgeMcpServers(present, '/plugin/host.mjs', onlyOwnExists), present);
});

test('touchProxyHostCopy refreshes stale cached proxy copies, throttles recent ones, and skips symlinks or non-digest paths', t => {
  const root = mkdtempSync(join(tmpdir(), 'agp-touch-host-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const digestDir = join(root, 'a'.repeat(64));
  const plainDir = join(root, 'not-a-digest');
  mkdirSync(digestDir, { recursive: true });
  mkdirSync(plainDir, { recursive: true });

  const nowMs = Date.now();
  const staleTime = new Date(nowMs - 10 * 24 * 60 * 60 * 1000);
  const recentTime = new Date(nowMs - 60 * 60 * 1000);

  const staleCopy = join(digestDir, 'host.mjs');
  writeFileSync(staleCopy, 'export default 1;\n');
  utimesSync(staleCopy, staleTime, staleTime);
  touchProxyHostCopy(staleCopy, nowMs);
  assert.ok(Math.abs(lstatSync(staleCopy).mtimeMs - nowMs) < 5_000, 'stale cached copy mtime should refresh');

  utimesSync(staleCopy, recentTime, recentTime);
  const beforeRecent = lstatSync(staleCopy).mtimeMs;
  touchProxyHostCopy(staleCopy, nowMs);
  assert.equal(lstatSync(staleCopy).mtimeMs, beforeRecent, 'recent cached copy should stay throttled');

  const nonDigestCopy = join(plainDir, 'host.mjs');
  writeFileSync(nonDigestCopy, 'export default 2;\n');
  utimesSync(nonDigestCopy, staleTime, staleTime);
  const beforePlain = lstatSync(nonDigestCopy).mtimeMs;
  touchProxyHostCopy(nonDigestCopy, nowMs);
  assert.equal(lstatSync(nonDigestCopy).mtimeMs, beforePlain, 'non-digest path must not be touched');

  if (process.platform !== 'win32') {
    const linkCopy = join(digestDir, 'link.mjs');
    symlinkSync(nonDigestCopy, linkCopy);
    touchProxyHostCopy(linkCopy, nowMs);
    assert.equal(lstatSync(nonDigestCopy).mtimeMs, beforePlain, 'symlink target must not be touched');
  }
});

test('AgyAcpProxy unblocks and drains queued client lines even when an internal response handler throws', () => {
  const toAgent = [];
  const toClient = [];
  let failNextAgentWrite = false;
  const proxy = new AgyAcpProxy({
    store: new Map(),
    toAgent: raw => {
      if (failNextAgentWrite) {
        failNextAgentWrite = false;
        throw new Error('simulated toAgent failure');
      }
      toAgent.push(JSON.parse(raw));
    },
    toClient: raw => toClient.push(JSON.parse(raw)),
  });

  proxy.fromClient(line({ id: 1, method: 'session/new', params: { cwd: '/w', mcpServers: [] } }));
  proxy.fromAgent(line({ id: 1, result: { sessionId: 's-1' } }));
  proxy.fromClient(line({ id: 2, method: 'session/prompt', params: { sessionId: 's-1', prompt: [{ type: 'text', text: BLOCK }, { type: 'text', text: 'first' }] } }));
  const internalResume = toAgent.at(-1);
  assert.equal(internalResume.method, 'session/resume');

  // Queue a subsequent client line while the internal resume request blocks the proxy.
  proxy.fromClient(line({ id: 3, method: 'session/prompt', params: { sessionId: 's-1', prompt: [{ type: 'text', text: 'after lift' }] } }));
  assert.equal(toAgent.some(m => m.id === 3), false, 'line must stay queued while blocked');

  failNextAgentWrite = true;
  assert.throws(
    () => proxy.fromAgent(line({ id: internalResume.id, result: {} })),
    /simulated toAgent failure/,
  );
  assert.equal(toAgent.some(m => m.id === 3), true, 'finally block must decrement blocked and drain queued client lines');
  assert.equal(toClient.some(m => m.id === internalResume.id), false, 'internal id must never leak to client');
});

test('AgyAcpProxy drain reports -32000 for a failing queued request and keeps draining later lines', () => {
  const toAgent = [];
  const toClient = [];
  const proxy = new AgyAcpProxy({
    store: new Map(),
    toAgent: raw => {
      const msg = JSON.parse(raw);
      if (msg.id === 3) throw new Error('queued prompt write failed');
      toAgent.push(msg);
    },
    toClient: raw => toClient.push(JSON.parse(raw)),
  });

  proxy.fromClient(line({ id: 1, method: 'session/new', params: { cwd: '/w', mcpServers: [] } }));
  proxy.fromAgent(line({ id: 1, result: { sessionId: 's-2' } }));
  proxy.fromClient(line({ id: 2, method: 'session/prompt', params: { sessionId: 's-2', prompt: [{ type: 'text', text: BLOCK }, { type: 'text', text: 'first' }] } }));
  const internalResume = toAgent.at(-1);

  proxy.fromClient(line({ id: 3, method: 'session/prompt', params: { sessionId: 's-2', prompt: [{ type: 'text', text: 'boom' }] } }));
  proxy.fromClient(line({ id: 4, method: 'session/prompt', params: { sessionId: 's-2', prompt: [{ type: 'text', text: 'still drained' }] } }));
  proxy.fromAgent(line({ id: internalResume.id, result: {} }));

  assert.equal(toClient.find(m => m.id === 3)?.error?.code, -32000, 'failing queued request must get a JSON-RPC error');
  assert.equal(toAgent.some(m => m.id === 4), true, 'subsequent queued line must still drain after an earlier throw');
});

test('createProxyLineHandlers fails closed on guarded client throws, fails open on cancel, and drops throwing internal agent replies', () => {
  const toAgentRaw = [];
  const toClient = [];
  const throwingProxy = {
    fromClient() { throw new Error('client boom'); },
    fromAgent() { throw new Error('agent boom'); },
  };
  const handlers = createProxyLineHandlers({
    proxy: throwingProxy,
    requireRestore: false,
    toAgentRaw: raw => toAgentRaw.push(JSON.parse(raw)),
    toClient: raw => toClient.push(JSON.parse(raw)),
  });

  handlers.onClientLine(line({ id: 10, method: 'session/new', params: { cwd: '/w' } }));
  assert.equal(toAgentRaw.length, 0, 'guarded session/new must not fail open to agent');
  assert.equal(toClient.find(m => m.id === 10)?.error?.code, -32000);

  handlers.onClientLine(line({ method: 'session/cancel', params: { sessionId: 's' } }));
  assert.equal(toAgentRaw.at(-1)?.method, 'session/cancel', 'session/cancel should fail open when restore is not required');

  handlers.onAgentLine(line({ id: 'bb-agy-acp-proxy:1', result: {} }));
  assert.equal(toClient.some(m => m.id === 'bb-agy-acp-proxy:1'), false, 'throwing internal response must be dropped');

  handlers.onAgentLine(line({ id: 99, result: { ok: true } }));
  assert.equal(toClient.find(m => m.id === 99)?.result?.ok, true, 'non-internal throwing agent line still forwards');

  const restoreToAgent = [];
  const restoreToClient = [];
  const restoreHandlers = createProxyLineHandlers({
    proxy: throwingProxy,
    requireRestore: true,
    toAgentRaw: raw => restoreToAgent.push(JSON.parse(raw)),
    toClient: raw => restoreToClient.push(JSON.parse(raw)),
  });
  restoreHandlers.onClientLine(line({ id: 11, method: 'custom/other', params: {} }));
  assert.equal(restoreToAgent.length, 0, 'requireRestore fails closed even for non-guarded methods');
  assert.equal(restoreToClient.find(m => m.id === 11)?.error?.code, -32000);
});

test('prompts agy once to explain a denied permission instead of ending the turn silently', () => {
  const prompt = id => line({ id, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'push it' }] } });
  const reply = (id, optionId) => line({ id, result: { outcome: { outcome: 'selected', optionId } } });

  const denied = harness();
  openSession(denied);
  denied.proxy.fromClient(prompt(5));
  denied.proxy.fromAgent(line({
    method: 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Pushing now.' } } },
  }));
  denied.proxy.fromAgent(permissionRequest(30, 'run_command'));
  denied.proxy.fromClient(reply(30, 'deny'));
  denied.proxy.fromAgent(line({ id: 5, result: { stopReason: 'end_turn' } }));
  const followUp = denied.toAgent.at(-1);
  assert.equal(followUp.method, 'session/prompt');
  assert.match(followUp.id, /^bb-agy-acp-proxy:/);
  assert.equal(followUp.params.sessionId, 's1');
  assert.equal(denied.toClient.some(m => m.id === 5), false, 'the turn stays open while agy replies');
  denied.proxy.fromAgent(permissionRequest(33, 'run_command'));
  denied.proxy.fromClient(reply(33, 'deny'));
  denied.toAgent.length = 0;
  denied.proxy.fromAgent(line({ id: followUp.id, result: { stopReason: 'end_turn' } }));
  assert.deepEqual(denied.toAgent, [], 'a denial during the follow-up does not start another one');
  assert.deepEqual(denied.toClient.at(-1), { jsonrpc: '2.0', id: 5, result: { stopReason: 'end_turn' } });
  assert.equal(denied.toClient.some(m => m.id === followUp.id), false);

  const failedFollowUp = harness();
  openSession(failedFollowUp);
  failedFollowUp.proxy.fromClient(prompt(6));
  failedFollowUp.proxy.fromAgent(permissionRequest(31, 'run_command'));
  failedFollowUp.proxy.fromClient(reply(31, 'deny'));
  failedFollowUp.proxy.fromAgent(line({ id: 6, result: { stopReason: 'end_turn' } }));
  failedFollowUp.proxy.fromAgent(line({ id: failedFollowUp.toAgent.at(-1).id, error: { code: -32000, message: 'busy' } }));
  assert.deepEqual(failedFollowUp.toClient.at(-1), { jsonrpc: '2.0', id: 6, result: { stopReason: 'end_turn' } }, 'falls back to the original reply');

  for (const [name, steps] of [
    ['allowed', h => h.proxy.fromClient(reply(32, 'allow'))],
    ['cancelled by the client', h => h.proxy.fromClient(line({ id: 32, result: { outcome: { outcome: 'cancelled' } } }))],
    ['denied, then the turn was stopped', h => {
      h.proxy.fromClient(reply(32, 'deny'));
      h.proxy.fromClient(line({ method: 'session/cancel', params: { sessionId: 's1' } }));
    }],
    ['denied, then agy already replied with text', h => {
      h.proxy.fromClient(reply(32, 'deny'));
      h.proxy.fromAgent(line({
        method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Push was denied.' } } },
      }));
    }],
  ]) {
    const h = harness();
    openSession(h);
    h.proxy.fromClient(prompt(7));
    h.proxy.fromAgent(permissionRequest(32, 'run_command'));
    steps(h);
    h.toAgent.length = 0;
    h.proxy.fromAgent(line({ id: 7, result: { stopReason: 'end_turn' } }));
    assert.deepEqual(h.toAgent, [], `${name}: no follow-up prompt`);
    assert.equal(h.toClient.at(-1).id, 7, `${name}: the turn ends as usual`);
  }

  const whitespaceOnly = harness();
  openSession(whitespaceOnly);
  whitespaceOnly.proxy.fromClient(prompt(8));
  whitespaceOnly.proxy.fromAgent(permissionRequest(34, 'run_command'));
  whitespaceOnly.proxy.fromClient(reply(34, 'deny'));
  whitespaceOnly.proxy.fromAgent(line({
    method: 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '   \n' } } },
  }));
  whitespaceOnly.proxy.fromAgent(line({
    method: 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } },
  }));
  whitespaceOnly.toAgent.length = 0;
  whitespaceOnly.proxy.fromAgent(line({ id: 8, result: { stopReason: 'end_turn' } }));
  assert.equal(whitespaceOnly.toAgent.length, 1, 'whitespace or thought updates after denial still trigger follow-up');
  assert.equal(whitespaceOnly.toAgent[0].method, 'session/prompt');

  const steered = harness();
  openSession(steered);
  steered.proxy.fromClient(prompt(9));
  steered.proxy.fromAgent(permissionRequest(35, 'run_command'));
  steered.proxy.fromClient(reply(35, 'deny'));
  steered.proxy.fromAgent(line({ id: 9, result: { stopReason: 'end_turn' } }));
  const steeredFollowUp = steered.toAgent.at(-1);
  steered.toAgent.length = 0;
  steered.proxy.fromAgent(permissionRequest(36, 'run_command'));
  steered.proxy.fromClient(reply(36, 'deny'));
  steered.proxy.fromClient(line({ method: 'session/cancel', params: { sessionId: 's1' } }));
  steered.proxy.fromClient(prompt(10));
  assert.deepEqual(
    steered.toAgent.map(m => m.method ?? `reply:${m.id}`),
    ['reply:36', 'session/cancel'],
    'permission replies and cancel pass through during follow-up while a new prompt waits',
  );
  steered.toAgent.length = 0;
  steered.proxy.fromAgent(line({ id: steeredFollowUp.id, result: { stopReason: 'cancelled' } }));
  assert.deepEqual(steered.toClient.at(-1), { jsonrpc: '2.0', id: 9, result: { stopReason: 'cancelled' } });
  assert.deepEqual(steered.toAgent.map(m => ({ id: m.id, method: m.method })), [{ id: 10, method: 'session/prompt' }]);
});

test('caches instructions from native session/new and injects them across cold native session/fork and follow-up resume', () => {
  const h = harness();
  h.proxy.fromClient(line({ id: 1, method: 'initialize', params: { protocolVersion: 1 } }));
  h.proxy.fromAgent(line({
    id: 1,
    result: {
      protocolVersion: 1,
      agentCapabilities: {
        sessionCapabilities: { resume: {}, close: {}, fork: {} },
        _meta: { antigravity: { systemPrompt: { append: true } } },
      },
    },
  }));

  h.proxy.fromClient(line({
    id: 2,
    method: 'session/new',
    params: {
      cwd: '/work',
      mcpServers: [],
      _meta: { antigravity: { systemPrompt: { append: 'BB instructions v1' } } },
    },
  }));
  h.proxy.fromAgent(line({ id: 2, result: { sessionId: 's-root' } }));
  assert.equal(h.store.get('s-root'), 'BB instructions v1');

  // Native fork inherits stored instructions when client omits _meta and persists them under the new forked id.
  h.proxy.fromClient(line({ id: 3, method: 'session/fork', params: { sessionId: 's-root', cwd: '/work', mcpServers: [] } }));
  assert.deepEqual(h.toAgent.at(-1).params._meta, { antigravity: { systemPrompt: { append: 'BB instructions v1' } } });
  h.proxy.fromAgent(line({ id: 3, result: { sessionId: 's-fork-1' } }));
  assert.equal(h.store.get('s-fork-1'), 'BB instructions v1');

  // A second fork from the forked session (and cold resume) still inherits the persisted instructions.
  h.proxy.fromClient(line({ id: 4, method: 'session/fork', params: { sessionId: 's-fork-1', cwd: '/work', mcpServers: [] } }));
  assert.deepEqual(h.toAgent.at(-1).params._meta, { antigravity: { systemPrompt: { append: 'BB instructions v1' } } });
  h.proxy.fromAgent(line({ id: 4, error: { code: -32000, message: 'fork failed' } }));
  assert.equal(h.store.get('s-fork-2'), undefined);

  h.proxy.fromClient(line({ id: 5, method: 'session/resume', params: { sessionId: 's-fork-1', cwd: '/work', mcpServers: [] } }));
  assert.deepEqual(h.toAgent.at(-1).params._meta, { antigravity: { systemPrompt: { append: 'BB instructions v1' } } });
});

test('real host bridge sends systemPrompt directly on session/new and preserves it across cold native thread/fork', { skip: process.platform === 'win32' }, async t => {
  const agent = fileURLToPath(new URL('./fake-acp-recorder.mjs', import.meta.url));
  const { root, env } = setupFakeAgy(t, agent);
  const dataDir = join(root, 'bridge-data');
  const recordFile = join(root, 'record.jsonl');
  const readRecorded = () => readFileSync(recordFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

  await withHost({ ...env, BB_TEST_DATA_DIR: dataDir, RECORD_FILE: recordFile, AGY_TEST_NATIVE_CAPS: '1' }, async ({ call, waitFor }) => {
    const startBase = sessionParams(root, 'thr_native_root');
    const started = await call('thread/start', {
      ...startBase,
      options: { ...startBase.options, envVars: { BB_THREAD_ID: 'thr_native_root' }, instructions: 'Native prompt v1.' },
    });
    const rootSessionId = started.result?.providerThreadId;
    assert.ok(rootSessionId);

    const firstTurn = await call('turn/start', {
      ...startBase,
      providerThreadId: rootSessionId,
      clientRequestId: 'creq_23456789ad',
      input: [{ type: 'text', text: 'hello native' }],
      options: { ...startBase.options, envVars: { BB_THREAD_ID: 'thr_native_root' } },
    });
    assert.ok(firstTurn.result, JSON.stringify(firstTurn));
    await waitFor(m => m.method === 'thread/delta' && m.params?.threadId === 'thr_native_root' && m.params?.deltas?.some(d => d.kind === 'turn.boundary'));

    const recordedAfterStart = readRecorded();
    const sessionNew = recordedAfterStart.find(m => m.method === 'session/new');
    assert.match(sessionNew?.params?._meta?.antigravity?.systemPrompt?.append ?? '', /Native prompt v1\./);
    assert.equal(
      recordedAfterStart.filter(m => m.method === 'session/resume').length,
      0,
      'dialect.systemPromptParams avoids an extra first-turn session/resume round trip',
    );

    // Stop root thread so the subsequent thread/fork runs as a cold native session/fork.
    await call('thread/stop', { threadId: 'thr_native_root', intent: 'release' });

    const forkBase = sessionParams(root, 'thr_native_fork');
    const forked = await call('thread/fork', {
      ...forkBase,
      sourceProviderThreadId: rootSessionId,
      options: { ...forkBase.options, envVars: { BB_THREAD_ID: 'thr_native_fork' } },
    });
    assert.equal(forked.result?.providerThreadId, 'forked-session-1');

    const recordedAfterFork = readRecorded();
    const forkReq = recordedAfterFork.find(m => m.method === 'session/fork');
    assert.equal(forkReq?.params?.sessionId, rootSessionId);
    assert.match(forkReq?.params?._meta?.antigravity?.systemPrompt?.append ?? '', /Native prompt v1\./);
    assert.ok(readdirSync(join(dataDir, 'acp-proxy', 'instructions')).includes('forked-session-1.json'));
  });
});
