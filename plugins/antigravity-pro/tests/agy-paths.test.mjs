import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { resolveAgyAppDataDir, resolveAgyProfile } from '../lib/agy-paths.ts';

test('resolveAgyProfile and resolveAgyAppDataDir honor default, relative, and absolute flags', () => {
  const home = '/Users/example';
  assert.deepEqual(resolveAgyProfile(['acp'], home), {
    geminiDir: join(home, '.gemini'),
    appDataDir: join(home, '.gemini', 'antigravity-cli'),
  });
  assert.equal(
    resolveAgyAppDataDir(['acp', '--gemini-dir', '.gemini-work', '--app-data-dir=custom'], home),
    join(home, '.gemini-work', 'custom'),
  );
  assert.equal(
    resolveAgyAppDataDir(['acp', '--gemini_dir=/work/.gemini', '--app_data_dir', '/work/agy-data'], home),
    '/work/agy-data',
  );
});
