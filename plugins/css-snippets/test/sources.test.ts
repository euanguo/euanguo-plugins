import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  composeCss,
  createDefaultConfig,
} from "../lib/snippets.ts";
import type { CssSnippetSource } from "../lib/types.ts";
import {
  computeSourcesFingerprint,
  expandSourcePath,
  resolveAllSources,
  resolveCssSource,
} from "../server/sources.ts";
import { createCssSnippetsStore } from "../server/store.ts";

const NOW = 1_700_000_000_000;
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_SNIPPETS_DIR = path.resolve(TEST_DIR, "../../../snippets");

function makeSource(overrides: Partial<CssSnippetSource> & { id: string; path: string }): CssSnippetSource {
  return {
    label: "",
    enabled: true,
    watch: true,
    order: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), "css-snippets-test-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("expandSourcePath expands ~ prefix", () => {
  assert.equal(expandSourcePath("~/foo/bar"), path.join(os.homedir(), "foo/bar"));
  assert.equal(expandSourcePath("~"), os.homedir());
  assert.equal(expandSourcePath("/abs/path"), "/abs/path");
});

test("resolveCssSource rejects relative and missing paths", () => {
  const rel = resolveCssSource(makeSource({ id: "s1", path: "relative/dir" }));
  assert.equal(rel.kind, "invalid");
  assert.ok(rel.error);

  const missing = resolveCssSource(
    makeSource({ id: "s2", path: path.join(os.tmpdir(), "definitely-does-not-exist-css-snippets") }),
  );
  assert.equal(missing.kind, "missing");
  assert.ok(missing.error);
});

test("resolveCssSource loads directory manifests with inline css and .css files, skipping unrelated json", () => {
  withTempDir((dir) => {
    mkdirSync(path.join(dir, "css"));
    mkdirSync(path.join(dir, "node_modules"));
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ignore-me" }));
    writeFileSync(
      path.join(dir, "node_modules", "ignored.json"),
      JSON.stringify({ version: 1, snippets: [{ name: "Skip", css: "a{}" }] }),
    );
    writeFileSync(path.join(dir, "css", "a.css"), ".a { color: red; }\n");
    writeFileSync(
      path.join(dir, "01-pack.json"),
      JSON.stringify({
        version: 1,
        enabled: true,
        snippets: [
          { id: "ext-a", name: "Ext A", description: "From file", file: "./css/a.css", enabled: true },
          { id: "ext-b", name: "Ext B", css: ".b { color: blue; }", enabled: false },
        ],
      }),
    );

    const resolved = resolveCssSource(makeSource({ id: "src1", path: dir }), {
      "src1::ext-b": true,
    });
    assert.equal(resolved.kind, "directory");
    assert.equal(resolved.error, null);
    assert.equal(resolved.manifests.length, 1);
    assert.equal(resolved.snippets.length, 2);
    assert.equal(resolved.snippets[0].css, ".a { color: red; }\n");
    assert.equal(resolved.snippets[0].enabled, true);
    assert.equal(resolved.snippets[0].description, "From file");
    assert.equal(resolved.snippets[1].defaultEnabled, false);
    assert.equal(resolved.snippets[1].enabled, true);
  });
});

test("resolveCssSource supports single JSON file and manifest-level enabled: false", () => {
  withTempDir((dir) => {
    const manifest = path.join(dir, "single.json");
    writeFileSync(path.join(dir, "x.css"), ".x { display: block; }");
    writeFileSync(
      manifest,
      JSON.stringify({
        version: 1,
        enabled: false,
        snippets: [{ id: "x", name: "X", file: "./x.css", enabled: true }],
      }),
    );

    const resolved = resolveCssSource(makeSource({ id: "s1", path: manifest }));
    assert.equal(resolved.kind, "file");
    assert.equal(resolved.error, null);
    assert.equal(resolved.snippets[0].defaultEnabled, false);
    assert.equal(resolved.snippets[0].enabled, false);
  });
});

test("resolveCssSource blocks escaping relative paths, escaping symlinks and non-css files", () => {
  withTempDir((outer) => {
    const root = path.join(outer, "pack");
    mkdirSync(root);
    writeFileSync(path.join(outer, "secret.css"), ".secret {}");
    writeFileSync(path.join(root, "note.txt"), "not css");
    symlinkSync(path.join(outer, "secret.css"), path.join(root, "escape.css"));
    writeFileSync(
      path.join(root, "bad.json"),
      JSON.stringify({
        version: 1,
        snippets: [
          { id: "trav", name: "Traversal", file: "../secret.css" },
          { id: "sym", name: "Symlink", file: "./escape.css" },
          { id: "txt", name: "NonCss", file: "./note.txt" },
        ],
      }),
    );

    const resolved = resolveCssSource(makeSource({ id: "s1", path: root }));
    assert.equal(resolved.snippets.length, 3);
    for (const item of resolved.snippets) {
      assert.ok(item.error, `expected error for ${item.id}`);
      assert.equal(item.css, "");
    }
  });
});

test("resolveCssSource derives deterministic fallback ids and reports invalid single-file JSON", () => {
  withTempDir((dir) => {
    const bad = path.join(dir, "bad.json");
    writeFileSync(bad, "{ not json");
    const badResolved = resolveCssSource(makeSource({ id: "b", path: bad }));
    assert.equal(badResolved.kind, "invalid");
    assert.ok(badResolved.error);

    const dirManifest = path.join(dir, "ok.json");
    writeFileSync(
      dirManifest,
      JSON.stringify({
        version: 1,
        snippets: [
          { name: "Same", css: ".one {}" },
          { name: "Same", css: ".two {}" },
        ],
      }),
    );
    const first = resolveCssSource(makeSource({ id: "d", path: dir }));
    const second = resolveCssSource(makeSource({ id: "d", path: dir }));
    assert.deepEqual(
      first.snippets.map((s) => s.id),
      second.snippets.map((s) => s.id),
    );
    assert.equal(new Set(first.snippets.map((s) => s.id)).size, 2);
    assert.ok(first.warnings.some((w) => w.includes("bad.json")));
  });
});

test("computeSourcesFingerprint reacts to content and override changes", () => {
  withTempDir((dir) => {
    writeFileSync(
      path.join(dir, "p.json"),
      JSON.stringify({ version: 1, snippets: [{ id: "k", name: "K", css: "a{color:red}" }] }),
    );
    const src = makeSource({ id: "s", path: dir });
    const fp1 = computeSourcesFingerprint(resolveAllSources([src], {}));
    const fp2 = computeSourcesFingerprint(resolveAllSources([src], {}));
    const fp3 = computeSourcesFingerprint(resolveAllSources([src], { "s::k": false }));
    assert.equal(fp1, fp2);
    assert.notEqual(fp1, fp3);
  });
});

test("store preserves sources/overrides on saveConfig and legacy importConfig, and prunes on saveSources", () => {
  const rows = new Map<string, { value: string; updated_at: number }>();
  const fakeDb = {
    prepare(sql: string) {
      if (sql.startsWith("SELECT")) {
        return { get: (key: string) => rows.get(key) };
      }
      return {
        run: (key: string, value: string, updatedAt: number) => {
          rows.set(key, { value, updated_at: updatedAt });
        },
      };
    },
  };
  const store = createCssSnippetsStore(fakeDb as never);

  const afterSources = store.saveSources({
    sources: [
      { id: "s1", path: "/tmp/a", label: "A", enabled: true, watch: true },
      { id: "s2", path: "/tmp/b", label: "B", enabled: true, watch: false },
    ],
    sourceOverrides: { "s1::x": false, "s2::y": true },
  });
  assert.equal(afterSources.sources?.length, 2);

  const afterConfig = store.saveConfig({
    enabled: true,
    snippets: [{ id: "l1", name: "Local", css: ".l{}", enabled: true }],
  });
  assert.equal(afterConfig.sources?.length, 2);
  assert.deepEqual(afterConfig.sourceOverrides, { "s1::x": false, "s2::y": true });

  const afterImport = store.importConfig(
    JSON.stringify({
      version: 1,
      enabled: true,
      snippets: [{ name: "Imported", css: ".i{}", enabled: true }],
    }),
  );
  assert.equal(afterImport.sources?.length, 2);
  assert.deepEqual(afterImport.sourceOverrides, { "s1::x": false, "s2::y": true });

  const afterDelete = store.saveSources({
    sources: [{ id: "s1", path: "/tmp/a", label: "A", enabled: true, watch: true }],
    sourceOverrides: { "s1::x": false, "s2::y": true },
  });
  assert.deepEqual(afterDelete.sourceOverrides, { "s1::x": false });
});

test("repository snippets/ pack resolves cleanly with both snippets and composes properly", () => {
  const resolved = resolveCssSource(makeSource({ id: "repo", path: REPO_SNIPPETS_DIR }));
  assert.equal(resolved.error, null);
  assert.deepEqual(resolved.warnings, []);
  assert.equal(resolved.kind, "directory");
  assert.equal(resolved.snippets.length, 2);
  assert.deepEqual(
    resolved.snippets.map((s) => s.id),
    ["user-message-full-width", "fix-collapsed-preview-and-sent-to-ellipsis"],
  );
  for (const item of resolved.snippets) {
    assert.equal(item.error, null);
    assert.ok(item.css.trim().length > 20);
  }
  const css = composeCss(createDefaultConfig(NOW), [resolved]);
  assert.ok(css.includes("user-message") || css.includes(".group\\/message"));
  assert.ok(css.includes("[data-markdown-preview]"));
});
