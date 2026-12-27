import assert from "node:assert/strict";
import test from "node:test";
import { isRemoteSourcePath } from "../lib/snippets.ts";
import type { CssSnippetSource } from "../lib/types.ts";
import { applyOverridesToSource } from "../server/manifest.ts";
import {
  assertSafeHttpsUrl,
  classifyRemoteUrl,
  isBlockedIpAddress,
  resolveRemoteCssSource,
} from "../server/remote-sources.ts";
import { createCssSnippetsStore } from "../server/store.ts";

const NOW = 1_700_000_000_000;
const PUBLIC_LOOKUP = async () => [{ address: "93.184.216.34", family: 4 }];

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

function fakeResponse(body: string, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: init.headers,
  });
}

test("isRemoteSourcePath distinguishes http(s) URLs from filesystem paths", () => {
  assert.equal(isRemoteSourcePath("https://github.com/org/repo/tree/main/snippets"), true);
  assert.equal(isRemoteSourcePath("http://example.com/a.json"), true);
  assert.equal(isRemoteSourcePath("/Users/example/snippets"), false);
  assert.equal(isRemoteSourcePath("~/snippets"), false);
});

test("isBlockedIpAddress rejects private, loopback, metadata, multicast, and mapped IPv6 addresses", () => {
  const ipv4 = (a: number, b: number, c: number, d: number) => `${a}.${b}.${c}.${d}`;
  for (const ip of [
    ipv4(127, 0, 0, 1),
    ipv4(10, 0, 0, 5),
    ipv4(172, 16, 0, 1),
    ipv4(172, 31, 255, 254),
    ipv4(192, 168, 1, 1),
    ipv4(169, 254, 169, 254),
    ipv4(100, 64, 0, 1),
    ipv4(0, 0, 0, 0),
    ipv4(224, 0, 0, 1),
    "::1",
    "::",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    `::ffff:${ipv4(127, 0, 0, 1)}`,
    "::ffff:7f00:0001",
    `::ffff:${ipv4(10, 0, 0, 1)}`,
  ]) {
    assert.equal(isBlockedIpAddress(ip), true, `expected blocked: ${ip}`);
  }
  for (const ip of ["93.184.216.34", "1.1.1.1", "2606:2800:220:1:248:1893:25c8:1946"]) {
    assert.equal(isBlockedIpAddress(ip), false, `expected allowed: ${ip}`);
  }
});

test("assertSafeHttpsUrl rejects http, credentials, localhost, internal suffixes, and private DNS resolutions", async () => {
  const privateSuffixHost = ["svc", "internal"].join(".");
  await assert.rejects(() => assertSafeHttpsUrl("http://example.com/a.json", PUBLIC_LOOKUP));
  await assert.rejects(() => assertSafeHttpsUrl("https://user:pass@example.com/a.json", PUBLIC_LOOKUP));
  await assert.rejects(() => assertSafeHttpsUrl("https://localhost/a.json", PUBLIC_LOOKUP));
  await assert.rejects(() => assertSafeHttpsUrl(`https://${privateSuffixHost}/a.json`, PUBLIC_LOOKUP));
  await assert.rejects(() => assertSafeHttpsUrl("https://127.0.0.1/a.json", PUBLIC_LOOKUP));
  await assert.rejects(() =>
    assertSafeHttpsUrl("https://rebind.example.com/a.json", async () => [
      { address: "169.254.169.254", family: 4 },
    ]),
  );
  const ok = await assertSafeHttpsUrl("https://example.com/presets.json", PUBLIC_LOOKUP);
  assert.equal(ok.href, "https://example.com/presets.json");
});

test("classifyRemoteUrl normalizes GitHub blob/tree URLs and rejects invalid shapes", () => {
  const blob = classifyRemoteUrl("https://github.com/example-org/sample-portal/blob/main/snippets/bb-presets.json");
  assert.equal(blob.error, null);
  assert.equal(blob.target?.kind, "manifest");
  if (blob.target?.kind === "manifest") {
    assert.equal(
      blob.target.url,
      "https://raw.githubusercontent.com/example-org/sample-portal/main/snippets/bb-presets.json",
    );
  }

  const badBlob = classifyRemoteUrl("https://github.com/example-org/sample-portal/blob/main/README.md");
  assert.equal(badBlob.target, null);
  assert.ok(badBlob.error);

  const tree = classifyRemoteUrl("https://github.com/example-org/sample-portal/tree/main/snippets");
  assert.equal(tree.error, null);
  assert.equal(tree.target?.kind, "github-dir");
  if (tree.target?.kind === "github-dir") {
    assert.equal(
      tree.target.apiUrl,
      "https://api.github.com/repos/example-org/sample-portal/contents/snippets?ref=main",
    );
    assert.equal(
      tree.target.allowedRootUrl,
      "https://raw.githubusercontent.com/example-org/sample-portal/main/snippets/",
    );
  }

  const root = classifyRemoteUrl("https://github.com/example-org/sample-portal");
  assert.equal(root.target, null);
  assert.ok(root.error);
});

test("resolveRemoteCssSource loads GitHub tree manifests and relative .css files while ignoring unrelated JSON", async () => {
  const responses = new Map<string, () => Response>([
    [
      "https://api.github.com/repos/example-org/sample-portal/contents/snippets?ref=main",
      () =>
        fakeResponse(
          JSON.stringify([
            { name: "package.json", path: "snippets/package.json", type: "file", download_url: "https://raw.githubusercontent.com/example-org/sample-portal/main/snippets/package.json" },
            { name: "bb-presets.json", path: "snippets/bb-presets.json", type: "file", download_url: "https://raw.githubusercontent.com/example-org/sample-portal/main/snippets/bb-presets.json" },
          ]),
        ),
    ],
    [
      "https://raw.githubusercontent.com/example-org/sample-portal/main/snippets/package.json",
      () => fakeResponse(JSON.stringify({ name: "unrelated" })),
    ],
    [
      "https://raw.githubusercontent.com/example-org/sample-portal/main/snippets/bb-presets.json",
      () =>
        fakeResponse(
          JSON.stringify({
            version: 1,
            enabled: true,
            snippets: [
              { id: "s-file", name: "From CSS", file: "./css/a.css", enabled: true },
              { id: "s-inline", name: "Inline", css: ".b { color: blue; }", enabled: false },
            ],
          }),
        ),
    ],
    [
      "https://raw.githubusercontent.com/example-org/sample-portal/main/snippets/css/a.css",
      () => fakeResponse(".a { color: red; }"),
    ],
  ]);

  const resolved = await resolveRemoteCssSource(
    makeSource({ id: "r1", path: "https://github.com/example-org/sample-portal/tree/main/snippets" }),
    { "r1::s-inline": true },
    {
      lookupFn: PUBLIC_LOOKUP,
      fetchFn: async (input) => {
        const key = String(input);
        const factory = responses.get(key);
        assert.ok(factory, `unexpected fetch: ${key}`);
        return factory();
      },
    },
  );

  assert.equal(resolved.kind, "url");
  assert.equal(resolved.error, null);
  assert.equal(resolved.manifests.length, 1);
  assert.equal(resolved.snippets.length, 2);
  assert.equal(resolved.snippets[0].css, ".a { color: red; }");
  assert.equal(resolved.snippets[1].defaultEnabled, false);
  assert.equal(resolved.snippets[1].enabled, true);

  const reApplied = applyOverridesToSource(resolved, makeSource({ id: "r1", path: resolved.path, label: "Custom" }), {
    "r1::s-file": false,
  });
  assert.equal(reApplied.label, "Custom");
  assert.equal(reApplied.snippets[0].enabled, false);
  assert.equal(reApplied.snippets[1].enabled, false);
});

test("resolveRemoteCssSource blocks SSRF redirects, traversal files, and oversized bodies", async () => {
  const traversal = await resolveRemoteCssSource(
    makeSource({ id: "r2", path: "https://example.com/dir/manifest.json" }),
    {},
    {
      lookupFn: PUBLIC_LOOKUP,
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith("manifest.json")) {
          return fakeResponse(
            JSON.stringify({
              version: 1,
              snippets: [
                { id: "up", name: "Up", file: "../secret.css" },
                { id: "abs", name: "Abs", file: "https://evil.example/a.css" },
                { id: "big", name: "Big", file: "./big.css" },
              ],
            }),
          );
        }
        if (url.endsWith("big.css")) {
          return fakeResponse("x".repeat(70 * 1024));
        }
        throw new Error(`unexpected: ${url}`);
      },
    },
  );
  assert.equal(traversal.error, null);
  assert.equal(traversal.snippets.length, 3);
  for (const snippet of traversal.snippets) {
    assert.ok(snippet.error, `expected error on ${snippet.id}`);
    assert.equal(snippet.css, "");
  }

  const ssrf = await resolveRemoteCssSource(
    makeSource({ id: "r3", path: "https://example.com/start.json" }),
    {},
    {
      lookupFn: PUBLIC_LOOKUP,
      fetchFn: async () =>
        fakeResponse("", {
          status: 302,
          headers: { location: "http://127.0.0.1:8080/admin" },
        }),
    },
  );
  assert.ok(ssrf.error?.includes("https://"));
});

test("store persists remote cache separately and prunes removed or repointed sources", () => {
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
  store.saveSources({
    sources: [
      { id: "s1", path: "https://example.com/a.json", label: "A", enabled: true, watch: false },
      { id: "s2", path: "https://example.com/b.json", label: "B", enabled: true, watch: false },
    ],
    sourceOverrides: {},
  });
  store.setRemoteCache({
    s1: {
      id: "s1",
      path: "https://example.com/a.json",
      resolvedPath: "https://example.com/a.json",
      label: "A",
      kind: "url",
      enabled: true,
      watch: false,
      order: 0,
      manifests: [],
      snippets: [],
      warnings: [],
      error: null,
      fetchedAt: NOW,
    },
    s2: {
      id: "s2",
      path: "https://example.com/b.json",
      resolvedPath: "https://example.com/b.json",
      label: "B",
      kind: "url",
      enabled: true,
      watch: false,
      order: 1,
      manifests: [],
      snippets: [],
      warnings: [],
      error: null,
      fetchedAt: NOW,
    },
  });
  assert.deepEqual(Object.keys(store.getRemoteCache()).sort(), ["s1", "s2"]);

  // Repoint s1 and remove s2 -> both cache entries pruned cleanly.
  store.saveSources({
    sources: [{ id: "s1", path: "https://example.com/a-v2.json", label: "A2", enabled: true, watch: false }],
    sourceOverrides: {},
  });
  assert.deepEqual(store.getRemoteCache(), {});
});
