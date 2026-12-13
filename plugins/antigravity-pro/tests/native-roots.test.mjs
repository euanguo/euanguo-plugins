import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAntigravityPluginSkillRoots } from '../lib/native-roots.ts';

test('discovers enabled user and ancestor workspace plugin skill roots and skips disabled ones', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-native-roots-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const home = join(root, 'home');
  const geminiConfig = join(home, '.gemini', 'config');
  const userPlugins = join(geminiConfig, 'plugins');
  const repoRoot = join(root, 'repo');
  const nestedCwd = join(repoRoot, 'packages', 'app');

  mkdirSync(join(repoRoot, '.git'), { recursive: true });
  mkdirSync(nestedCwd, { recursive: true });

  // Config enables disabled-by-manifest plugin and disables enabled-by-manifest plugin
  mkdirSync(geminiConfig, { recursive: true });
  writeFileSync(
    join(geminiConfig, 'config.json'),
    JSON.stringify({
      plugins: {
        'user-disabled': { enabled: false },
        'manifest-disabled': { enabled: true },
      },
    }),
  );

  // User plugin 1: enabled
  mkdirSync(join(userPlugins, 'user-ok', 'skills'), { recursive: true });
  writeFileSync(join(userPlugins, 'user-ok', 'plugin.json'), JSON.stringify({ name: 'user-ok' }));

  // User plugin 2: disabled in config.json
  mkdirSync(join(userPlugins, 'user-disabled', 'skills'), { recursive: true });
  writeFileSync(join(userPlugins, 'user-disabled', 'plugin.json'), JSON.stringify({ name: 'user-disabled' }));

  // User plugin 3: disabled in manifest, re-enabled in config.json (legacy .gemini-plugin/plugin.json)
  mkdirSync(join(home, '.gemini', 'plugins', 'manifest-disabled', '.gemini-plugin'), { recursive: true });
  mkdirSync(join(home, '.gemini', 'plugins', 'manifest-disabled', 'skills'), { recursive: true });
  writeFileSync(
    join(home, '.gemini', 'plugins', 'manifest-disabled', '.gemini-plugin', 'plugin.json'),
    JSON.stringify({ disabled: true }),
  );

  // Project plugin at repo root under .agents/plugins
  mkdirSync(join(repoRoot, '.agents', 'plugins', 'proj-ok', '.antigravity-plugin'), { recursive: true });
  mkdirSync(join(repoRoot, '.agents', 'plugins', 'proj-ok', 'skills'), { recursive: true });
  writeFileSync(
    join(repoRoot, '.agents', 'plugins', 'proj-ok', '.antigravity-plugin', 'plugin.json'),
    JSON.stringify({ name: 'proj-ok' }),
  );

  // Nested dir without manifest should be ignored
  mkdirSync(join(nestedCwd, '.agent', 'plugins', 'no-manifest', 'skills'), { recursive: true });

  const resolved = resolveAntigravityPluginSkillRoots({
    cwd: nestedCwd,
    homeDir: home,
    env: {},
  });

  assert.deepEqual(resolved.skills, [
    {
      origin: 'project',
      path: join(repoRoot, '.agents', 'plugins', 'proj-ok', 'skills'),
      shape: 'skills',
      recursive: false,
    },
    {
      origin: 'user',
      path: join(geminiConfig, 'plugins', 'user-ok', 'skills'),
      shape: 'skills',
      recursive: false,
    },
    {
      origin: 'user',
      path: join(home, '.gemini', 'plugins', 'manifest-disabled', 'skills'),
      shape: 'skills',
      recursive: false,
    },
  ]);
});

test('respects BB_ANTIGRAVITY_GEMINI_DIR profile override when resolving plugin config and roots', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-native-roots-profile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const customGemini = join(root, 'custom-gemini');
  mkdirSync(join(customGemini, 'config', 'plugins', 'custom-plugin', 'skills'), { recursive: true });
  writeFileSync(join(customGemini, 'config', 'plugins', 'custom-plugin', 'plugin.json'), JSON.stringify({ name: 'custom-plugin' }));

  const resolved = resolveAntigravityPluginSkillRoots({
    cwd: null,
    homeDir: join(root, 'unused-home'),
    env: { BB_ANTIGRAVITY_GEMINI_DIR: customGemini },
  });

  assert.deepEqual(resolved.skills, [
    {
      origin: 'user',
      path: join(customGemini, 'config', 'plugins', 'custom-plugin', 'skills'),
      shape: 'skills',
      recursive: false,
    },
  ]);
});
