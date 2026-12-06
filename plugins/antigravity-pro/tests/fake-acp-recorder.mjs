// What: a minimal fake ACP agent that records every message it receives, for the proxy process test.
// Why: proves the proxy, run as a separate process, rewrites what agy receives.
// Design notes: appends each received line to the file named in RECORD_FILE; answers only what the test needs.
import { appendFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';

const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const bridgeTest = Boolean(process.env.AGY_TEST_SPAWNS);
const sessionId = bridgeTest ? '9a6a33d2-0afa-4caa-9e67-30de71f632d5' : 'rec-session';
function flag(name, fallback) {
  const index = process.argv.indexOf(name, 2);
  return (index >= 0 ? process.argv[index + 1] : undefined) ?? fallback;
}
const geminiDir = resolve(homedir(), flag('--gemini-dir', '.gemini'));
const appData = flag('--app-data-dir', 'antigravity-cli');
const appDataDir = isAbsolute(appData) ? appData : join(geminiDir, appData);
let stepIndex = 0;
let prompts = 0;
let forkCount = 0;
let pendingSteerPromptId = null;
if (bridgeTest) appendFileSync(process.env.AGY_TEST_SPAWNS, appDataDir + '\n');

createInterface({ input: process.stdin }).on('line', line => {
  if (process.env.RECORD_FILE) appendFileSync(process.env.RECORD_FILE, line + '\n');
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    const nativeCaps = process.env.AGY_TEST_NATIVE_CAPS === '1';
    send({ jsonrpc: '2.0', id: m.id, result: {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        ...(nativeCaps ? {
          sessionCapabilities: { resume: {}, close: {}, load: {}, fork: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } },
        } : {}),
      },
      _meta: { electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null },
    } });
  }
  if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId } });
  if (m.method === 'session/fork') {
    forkCount += 1;
    send({ jsonrpc: '2.0', id: m.id, result: { sessionId: `forked-session-${forkCount}` } });
  }
  if (['session/resume', 'session/load'].includes(m.method)) {
    if (process.env.AGY_TEST_FAIL_RESUME === '1') {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32002, message: 'trajectory not found' } });
    } else {
      send({ jsonrpc: '2.0', id: m.id, result: {} });
    }
  }
  if (m.method === 'session/close') send({ jsonrpc: '2.0', id: m.id, result: {} });
  if (m.method === 'session/cancel' && pendingSteerPromptId !== null) {
    const id = pendingSteerPromptId;
    pendingSteerPromptId = null;
    send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
    return;
  }
  if (m.method === 'session/prompt') {
    if (process.env.AGY_TEST_STEER_STREAM === '1') {
      if (++prompts === 1) {
        pendingSteerPromptId = m.id;
        send({ jsonrpc: '2.0', method: 'session/update', params: {
          sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'half written reply' } },
        } });
      } else {
        send({ jsonrpc: '2.0', method: 'session/update', params: {
          sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fresh reply after steer' } },
        } });
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
      }
      return;
    }
    if (bridgeTest && (++stepIndex === 1 || m.params.prompt.some(block => block.text === 'auto-checkpoint'))) {
      const path = join(appDataDir, 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, JSON.stringify({
        type: 'CHECKPOINT', status: 'DONE', step_index: stepIndex, input_tokens: 50000, output_tokens: 2000,
      }) + '\n');
      send({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId, update: { sessionUpdate: 'usage_update', used: 20000, size: 100000 },
      } });
    }
    send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
  }
});
