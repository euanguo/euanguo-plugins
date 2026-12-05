import './isolate-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../server.ts';
import { applyAntigravityDefaults } from '../host.ts';
import { experimental_acpLaunchSpecSchema } from '@get-bb/plugin-sdk/provider-bridge/acp';

test('registers a native ACP provider with per-session isolation, permissionCli, fork, compaction, and extended reasoning levels', async () => {
  const declarations = [];
  await plugin({
    settings: {
      define(descriptors) {
        assert.equal(descriptors.command.default, 'agy');
        assert.equal(descriptors.processPerSession.default, true);
        assert.equal(descriptors.agentTurnQuietSeconds.default, 30);
        assert.equal(descriptors.autoOpenSwarmBoard.default, true);
        assert.equal(descriptors.acceptEditsApproval.default, 'ask');
        assert.equal(descriptors.sandbox.default, false);
        assert.equal(descriptors.subagentsDisabled.default, false);
        assert.equal(descriptors.commandDescriptionsEnabled.default, true);
        assert.equal(descriptors.enabled.default, true);
        return { get: async () => ({ enabled: true }), onChange() {} };
      },
    },
    providers: { register(value) { declarations.push(value); return { dispose() {} }; } },
  });
  assert.equal(declarations.length, 1);
  const provider = declarations[0];
  assert.equal(provider.id, 'antigravity-pro');
  assert.equal(provider.icon, './assets/provider.svg');
  assert.deepEqual(provider.composerActions, ['plan']);
  assert.equal(provider.completedTurnDisplay, 'flat');
  assert.equal(provider.experimental_resolvesNativeRoots, true);
  const spec = experimental_acpLaunchSpecSchema.parse(provider.experimental_bridgeOptions.acpLaunchSpec);
  assert.equal(spec.command, 'agy');
  assert.deepEqual(spec.args, ['acp', '--disable-telemetry']);
  assert.deepEqual(spec.env, {});
  assert.equal(spec.cwd, undefined);
  assert.deepEqual(spec.permissionCli, { full: ['--dangerously-skip-permissions'], insertAfterArgs: 1 });
  assert.deepEqual(provider.capabilities.permissionModes, ['accept-edits', 'auto', 'full']);
  assert.deepEqual(provider.capabilities.reasoningLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(provider.capabilities.fork, 'tip');
  assert.equal(provider.capabilities.supportsManualCompaction, true);
  assert.equal(provider.capabilities.supportsNativeUserQuestion, true);
  assert.deepEqual(provider.maintenance, { health: true, usage: true, installation: true });
  assert.equal(provider.experimental_bridgeOptions.acpDialect, 'antigravity-pro');
});

test('deriveProviderOptions handles sandbox, processPerSession, custom command, acceptEditsApproval, and quiet timeout', async () => {
  let provider;
  await plugin({
    settings: { define() { return { get: async () => ({ enabled: true }), onChange() {} }; } },
    providers: { register(value) { provider = value; return { dispose() {} }; } },
  });
  for (const sandbox of [undefined, false, true, 'true']) {
    const options = provider.deriveProviderOptions({ settings: { sandbox } });
    const spec = experimental_acpLaunchSpecSchema.parse(options.acpLaunchSpec);
    assert.deepEqual(spec.args, [
      'acp',
      '--disable-telemetry',
      '--process-per-session',
      ...(sandbox === true ? ['--sandbox'] : []),
    ]);
    assert.equal(spec.command, 'agy');
    assert.deepEqual(spec.env, {});
    assert.equal(options.acpDialect, 'antigravity-pro');
    assert.equal(options.agentTurnQuietSeconds, 30);
  }
  const custom = provider.deriveProviderOptions({
    settings: { command: ' /opt/bin/agy ', processPerSession: false, agentTurnQuietSeconds: 45, sandbox: true },
  });
  assert.equal(custom.acpLaunchSpec.command, '/opt/bin/agy');
  assert.deepEqual(custom.acpLaunchSpec.args, ['acp', '--disable-telemetry', '--sandbox']);
  assert.equal(custom.agentTurnQuietSeconds, 45);
  assert.equal(provider.deriveProviderOptions({ settings: { agentTurnQuietSeconds: 999 } }).agentTurnQuietSeconds, 300);
  assert.equal(provider.deriveProviderOptions({ settings: { agentTurnQuietSeconds: 1 } }).agentTurnQuietSeconds, 5);

  assert.deepEqual(
    {
      ask: provider.deriveProviderOptions({ settings: { acceptEditsApproval: 'ask' } }),
      sandbox: provider.deriveProviderOptions({ settings: { acceptEditsApproval: 'auto-in-sandbox' } }),
      all: provider.deriveProviderOptions({ settings: { acceptEditsApproval: 'auto-all' } }),
      legacyAuto: provider.deriveProviderOptions({ settings: { autoApprove: true } }),
    },
    {
      ask: {
        ...provider.deriveProviderOptions({ settings: { acceptEditsApproval: 'ask' } }),
        autoApprove: false,
        promptOnSandboxEscape: true,
      },
      sandbox: {
        ...provider.deriveProviderOptions({ settings: { acceptEditsApproval: 'auto-in-sandbox' } }),
        autoApprove: true,
        promptOnSandboxEscape: true,
      },
      all: {
        ...provider.deriveProviderOptions({ settings: { acceptEditsApproval: 'auto-all' } }),
        autoApprove: true,
        promptOnSandboxEscape: false,
      },
      legacyAuto: {
        ...provider.deriveProviderOptions({ settings: { autoApprove: true } }),
        autoApprove: true,
        promptOnSandboxEscape: true,
      },
    },
  );

  for (const subagentsDisabled of [undefined, false, true, 'true']) {
    assert.equal(
      provider.deriveProviderOptions({ settings: { subagentsDisabled } }).providerSubagentsEnabled,
      subagentsDisabled !== true,
    );
  }
  for (const commandDescriptionsEnabled of [undefined, false, true, 'false']) {
    assert.equal(
      provider.deriveProviderOptions({ settings: { commandDescriptionsEnabled } }).commandDescriptionsEnabled,
      commandDescriptionsEnabled !== false,
    );
  }
  assert.ok(provider.experimental_nativeSkillRoots.user.includes('.gemini/antigravity-cli/skills'));
  assert.ok(provider.experimental_nativeSkillRoots.project.some((entry) => typeof entry === 'object' && entry.path === '.agents/skills'));
});

test('applyAntigravityDefaults strips additionalWorkspaceWriteRoots and enforces antigravity-pro dialect', () => {
  for (const oldDialect of [undefined, 'acp', 'antigravity']) {
    const input = {
      jsonrpc: '2.0',
      id: 1,
      method: 'thread/start',
      params: {
        threadId: 'thr_1',
        options: {
          providerOptions: {
            ...(oldDialect ? { acpDialect: oldDialect } : {}),
            additionalWorkspaceWriteRoots: ['/tmp/thread-storage'],
          },
        },
      },
    };
    const { parsed } = applyAntigravityDefaults(JSON.stringify(input), input);
    const providerOptions = parsed.params.options.providerOptions;
    assert.equal(providerOptions.acpDialect, 'antigravity-pro');
    assert.equal('additionalWorkspaceWriteRoots' in providerOptions, false);
  }
});
