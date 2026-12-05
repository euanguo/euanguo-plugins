import { createInterface } from 'node:readline';

const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
let promptId;
const sessionId = process.env.FAKE_ACP_SESSION_ID || 'fake-session';

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    reply(m.id, { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'fake', version: '1' } });
  }
  if (m.method === 'session/new') reply(m.id, { sessionId });
  if (['session/load', 'session/resume', 'session/close'].includes(m.method)) reply(m.id, {});
  if (m.method === 'session/prompt') {
    promptId = m.id;
    const promptText = Array.isArray(m.params?.prompt) ? m.params.prompt.map((p) => p.text || '').join('\n') : '';
    if (promptText.includes('quota-limit-test') || promptText.includes('quota-prose-test')) {
      const notice = promptText.includes('quota-prose-test')
        ? 'Quota for Gemini is at 98%, it resets in 2h. Continuing.'
        : '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h53m16s.\n';
      for (const text of [notice.slice(0, 12), notice.slice(12)]) {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
        });
      }
      reply(promptId, { stopReason: 'end_turn' });
      return;
    }
    if (promptText.includes('phantom-stdout-test')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'phantom-call-1',
            title: 'run_command',
            kind: 'execute',
            status: 'in_progress',
            rawInput: {
              CommandLine: promptText.includes('long-command-test') ? 'printf ' + 'a'.repeat(300) : 'gh pr view 31',
              toolSummary: 'Read upstream PR #31',
            },
          },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'phantom-call-1',
            status: 'completed',
            content: [
              {
                type: 'content',
                content: {
                  type: 'text',
                  text: 'Command exited with code 0.\n\nCommand output:\nTool is running as a background task with task id: fake/phantom-1\nTask logs are available at: /tmp/phantom.log\n',
                },
              },
            ],
            rawOutput: {
              exit_code: 0,
              output:
                'Command exited with code 0.\n\nCommand output:\nTool is running as a background task with task id: fake/phantom-1\nTask logs are available at: /tmp/phantom.log\n',
            },
          },
        },
      });
      for (const [sessionUpdate, text] of [
        ['agent_message_chunk', 'phantom-before-thought'],
        ['agent_thought_chunk', 'phantom-reasoning'],
        ['agent_message_chunk', 'phantom-checked'],
      ]) {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } },
        });
      }
      reply(promptId, { stopReason: 'end_turn' });
      return;
    }
    if (promptText.includes('orphan-command-test')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'orphan-call-1',
            title: 'run_command',
            kind: 'execute',
            status: 'in_progress',
            rawInput: { CommandLine: 'npm run e2e', toolSummary: 'Run e2e suite' },
          },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'orphan-started' } } },
      });
      reply(promptId, { stopReason: 'end_turn' });
      setTimeout(() => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'orphan-call-1',
              status: 'completed',
              content: [
                {
                  type: 'content',
                  content: { type: 'text', text: 'Command exited with code 0.\n\nCommand output:\n42 passed\n' },
                },
              ],
              rawOutput: { exit_code: 0, output: 'Command exited with code 0.\n\nCommand output:\n42 passed\n' },
            },
          },
        });
      }, 150);
      return;
    }
    if (promptText.includes('sandbox-escape-test')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'escape-tool',
            title: 'run_command',
            kind: 'execute',
            status: 'in_progress',
            rawInput: { CommandLine: 'sudo true', BypassSandbox: true },
          },
        },
      });
      send({
        jsonrpc: '2.0',
        id: 300,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: {
            toolCallId: 'escape-tool',
            title: 'run_command',
            kind: 'execute',
            rawInput: { CommandLine: 'sudo true', BypassSandbox: true },
          },
          options: [
            { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
            { optionId: 'no', name: 'Deny', kind: 'reject_once' },
          ],
        },
      });
      return;
    }
    if (promptText.includes('subagent-test')) {
      send({
        jsonrpc: '2.0',
        id: 200,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: {
            toolCallId: 'sub-tool',
            title: 'invoke_subagent',
            kind: 'other',
            rawInput: { TypeName: 'research', Role: 'Researcher', Prompt: 'hi' },
          },
          options: [
            { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
            { optionId: 'no', name: 'Deny', kind: 'reject_once' },
          ],
        },
      });
      return;
    }
    send({
      jsonrpc: '2.0',
      id: 100,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: { toolCallId: 'tool', title: 'Run command', kind: 'execute' },
        options: [
          { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
          { optionId: 'no', name: 'Deny', kind: 'reject_once' },
        ],
      },
    });
  }
  if ((m.id === 100 || m.id === 200 || m.id === 300) && m.result) {
    if (m.id === 300) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'escape-tool',
            status: 'failed',
            content: [{ type: 'content', content: { type: 'text', text: 'Command denied by user.' } }],
          },
        },
      });
    }
    if (m.id === 100) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'bg-call-1',
            title: 'run_command',
            kind: 'execute',
            status: 'in_progress',
            rawInput: {
              CommandLine: 'bun run release:prod:check',
              toolSummary: 'Dry-run release check',
              BypassSandbox: true,
            },
          },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'bg-call-1',
            status: 'completed',
            content: [
              {
                type: 'content',
                content: {
                  type: 'text',
                  text: `Tool is running as a background task with task id: ${sessionId}/task-1\nTask Description: Dry-run release check\n`,
                },
              },
            ],
          },
        },
      });
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(m.result) } } },
    });
    reply(promptId, { stopReason: 'end_turn' });
  }
});
