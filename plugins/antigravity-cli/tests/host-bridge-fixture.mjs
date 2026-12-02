import assert from 'node:assert/strict';
import { threadDeltaNotificationParamsSchema } from '@get-bb/plugin-sdk/provider-bridge';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const hostFixture = fileURLToPath(import.meta.url);

if (process.argv[1] === hostFixture) {
  if (process.env.AGY_TEST_SPAWNS && !process.env.BB_ANTIGRAVITY_TASK_STATE_DIR?.trim()) {
    throw new Error('host fixture requires BB_ANTIGRAVITY_TASK_STATE_DIR for fake agy sessions');
  }
  const { experimental_providerBridge: bridge } = await import('../host.ts');
  bridge.start(process.env.BB_TEST_DATA_DIR ? { dataDir: process.env.BB_TEST_DATA_DIR } : undefined);
  const input = createInterface({ input: process.stdin });
  if (process.env.BB_TEST_THROW_AFTER_STAGING === '1') {
    const { experimental_acpProviderBridge: sdkBridge } = await import('@get-bb/plugin-sdk/provider-bridge/acp');
    const forward = sdkBridge.handleLine;
    sdkBridge.handleLine = function (line) {
      if (JSON.parse(line).method === 'thread/resume') {
        sdkBridge.handleLine = forward;
        throw new Error('Test forwarding failure after staging');
      }
      return forward.call(this, line);
    };
  }
  input.on('line', line => bridge.handleLine(line));
  input.on('close', () => bridge.onClose());
}

export function assertThreadDeltas(message) {
  const parsed = threadDeltaNotificationParamsSchema.safeParse(message.params);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  for (const [index, delta] of parsed.data.deltas.entries()) {
    if ('presentation' in delta) {
      assert.deepEqual(message.params.deltas[index].presentation, delta.presentation,
        'Wire presentation must contain only SDK fields');
    }
  }
}

export async function withHost(env, run) {
  const child = spawn(process.execPath, ['--experimental-strip-types', hostFixture], {
    env, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  const messages = [];
  let stderr = '';
  let id = 0;
  let outputError;
  child.stderr.on('data', chunk => { stderr += chunk; });
  createInterface({ input: child.stdout }).on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.method === 'thread/delta') assertThreadDeltas(message);
      messages.push(message);
    } catch (error) {
      outputError ??= error;
    }
  });
  async function waitFor(predicate) {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (outputError) throw outputError;
      const message = messages.find(predicate);
      if (message) return message;
      if (child.exitCode !== null || child.signalCode !== null) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (outputError) throw outputError;
    assert.fail(`Bridge did not respond. Stderr: ${stderr}\nMessages: ${JSON.stringify(messages)}`);
  }
  function reply(id, result) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  }
  async function call(method, params) {
    const requestId = ++id;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, id: requestId, params }) + '\n');
    return waitFor(message => message.id === requestId && !message.method);
  }
  try {
    assert.ok((await call('initialize', { protocolVersion: 1, client: { name: 'test', version: '1' } })).result);
    await run({ call, reply, messages, waitFor });
  } finally {
    child.stdin.end();
    const timeout = setTimeout(() => child.kill(), 3000);
    await closed;
    clearTimeout(timeout);
  }
  if (outputError) throw outputError;
}

export function setupFakeAgy(t, agentFixture) {
  const root = mkdtempSync(join(tmpdir(), 'agy-host-bridge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  mkdirSync(home);
  const spawns = join(root, 'spawns');
  writeFileSync(spawns, '');
  const agy = join(root, 'agy');
  // The host resolves the real executable from PATH. The fixture records launches before reading ACP input.
  writeFileSync(agy, `#!/bin/sh\nexec "${process.execPath}" "${agentFixture}" "$@"\n`, { mode: 0o755 });
  const stateDir = join(root, 'state');
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, PATH: root + delimiter + process.env.PATH,
    BB_ANTIGRAVITY_TASK_STATE_DIR: stateDir, BB_TEST_DATA_DIR: stateDir, AGY_TEST_SPAWNS: spawns,
  };
  delete env.BB_ANTIGRAVITY_GEMINI_DIR;
  delete env.BB_ANTIGRAVITY_APP_DATA_DIR;
  delete env.BB_AGY_ACP_PROXY;
  return { root, env, stateDir, launches: () => readFileSync(spawns, 'utf8').trim().split('\n').filter(Boolean) };
}

export function sessionParams(cwd, threadId = 'thread') {
  return {
    threadId, cwd, instructionMode: 'append',
    options: {
      permissionMode: 'accept-edits', permissionScope: 'workspace',
      approvalReviewer: 'user', permissionEscalation: 'ask',
      providerOptions: { acpLaunchSpec: { displayName: 'Fake agy', command: 'agy', args: ['acp'] } },
    },
  };
}
