import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAgyAuthStateStamp } from '../lib/auth-state.ts';

test('readAgyAuthStateStamp tracks acp-auth-state.json metadata without reading contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-auth-state-'));
  try {
    assert.equal(readAgyAuthStateStamp(undefined), undefined);
    assert.equal(readAgyAuthStateStamp('   '), undefined);
    assert.equal(readAgyAuthStateStamp(root), 'absent');

    const cacheDir = join(root, 'cache');
    mkdirSync(cacheDir, { recursive: true });
    const stateFile = join(cacheDir, 'acp-auth-state.json');

    writeFileSync(stateFile, JSON.stringify({ methodId: 'secret-marker-should-not-leak' }), { mode: 0o600 });
    const stamp1 = readAgyAuthStateStamp(root);
    assert.ok(stamp1 && stamp1.startsWith('file:'), `expected file stamp, got ${stamp1}`);
    assert.ok(!stamp1.includes('secret-marker'), 'stamp must never expose file contents');

    // Rewriting via atomic rename (new inode / mtime) changes the stamp.
    const tmpFile = join(cacheDir, 'acp-auth-state.json.tmp');
    writeFileSync(tmpFile, JSON.stringify({ methodId: 'secret-marker-should-not-leak' }), { mode: 0o600 });
    utimesSync(tmpFile, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
    renameSync(tmpFile, stateFile);
    const stamp2 = readAgyAuthStateStamp(root);
    assert.ok(stamp2 && stamp2.startsWith('file:'));
    assert.notEqual(stamp2, stamp1, 'atomic replace must advance the metadata stamp');

    // Deleting the auth state file (e.g. /logout) transitions back to absent.
    unlinkSync(stateFile);
    assert.equal(readAgyAuthStateStamp(root), 'absent');

    // Non-file entries (e.g. a directory at that path) return undefined rather than throwing.
    mkdirSync(stateFile);
    assert.equal(readAgyAuthStateStamp(root), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('host.handlers.readAuthStateStamp respects BB_ANTIGRAVITY_GEMINI_DIR and BB_ANTIGRAVITY_APP_DATA_DIR', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-host-auth-stamp-'));
  try {
    const geminiDir = join(root, 'custom-gemini');
    const appDataDir = join(geminiDir, 'alt-app');
    mkdirSync(join(appDataDir, 'cache'), { recursive: true });
    writeFileSync(join(appDataDir, 'cache', 'acp-auth-state.json'), '{"methodId":"google-login"}\n', { mode: 0o600 });

    const out = execFileSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '-e',
        'const { experimental_createHostEntryHarness } = await import("@get-bb/plugin-sdk/testing/host"); const { default: host } = await import("./host.ts"); const harness = experimental_createHostEntryHarness(host); try { console.log(JSON.stringify(await harness.experimental_call("readAuthStateStamp", {}))); } finally { await harness.experimental_dispose(); }',
      ],
      {
        cwd: join(import.meta.dirname, '..'),
        env: {
          ...process.env,
          HOME: root,
          USERPROFILE: root,
          BB_ANTIGRAVITY_GEMINI_DIR: geminiDir,
          BB_ANTIGRAVITY_APP_DATA_DIR: 'alt-app',
        },
        encoding: 'utf8',
      },
    );
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.stamp, readAgyAuthStateStamp(appDataDir));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
