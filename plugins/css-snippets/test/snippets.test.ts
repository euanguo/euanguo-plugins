import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_SNIPPETS,
  MAX_SNIPPET_CSS_LENGTH,
  MAX_SNIPPET_NAME_LENGTH,
} from "../lib/constants.ts";
import {
  checkCssBalance,
  composeCss,
  createDefaultConfig,
  formatCssCodeFence,
  moveSnippet,
  moveSource,
  normalizeConfig,
  normalizeSnapshot,
  normalizeSnippets,
  normalizeSourceOverrides,
  normalizeSources,
  orderSnippets,
} from "../lib/snippets.ts";
import type { CssSnippet, CssSnippetSource, ResolvedCssSource } from "../lib/types.ts";

const NOW = 1_700_000_000_000;

function snippet(overrides: Partial<CssSnippet> & { id: string }): CssSnippet {
  return {
    name: overrides.id,
    css: "",
    enabled: true,
    order: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

test("normalizeSnippets ignores anything that is not a snippet list", () => {
  assert.deepEqual(normalizeSnippets(undefined, NOW), []);
  assert.deepEqual(normalizeSnippets("nope", NOW), []);
  assert.deepEqual(normalizeSnippets([null, 42, "x"], NOW), []);
});

test("normalizeSnippets re-derives order from array position", () => {
  const result = normalizeSnippets(
    [
      { id: "a", name: "A", css: "a{}", enabled: true, order: 99 },
      { id: "b", name: "B", css: "b{}", enabled: false, order: 0 },
    ],
    NOW,
  );
  assert.deepEqual(
    result.map((entry) => [entry.id, entry.order]),
    [
      ["a", 0],
      ["b", 1],
    ],
  );
  assert.equal(result[1].enabled, false);
});

test("normalizeSnippets repairs duplicate and missing ids", () => {
  const result = normalizeSnippets(
    [
      { id: "dup", name: "one", css: "" },
      { id: "dup", name: "two", css: "" },
      { name: "three", css: "" },
    ],
    NOW,
  );
  const ids = result.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids[0], "dup");
});

test("normalizeSnippets clamps name, css and list length", () => {
  const long = normalizeSnippets(
    [
      {
        id: "a",
        name: "n".repeat(MAX_SNIPPET_NAME_LENGTH + 40),
        css: "c".repeat(MAX_SNIPPET_CSS_LENGTH + 40),
      },
    ],
    NOW,
  )[0];
  assert.equal(long.name.length, MAX_SNIPPET_NAME_LENGTH);
  assert.equal(long.css.length, MAX_SNIPPET_CSS_LENGTH);

  const many = normalizeSnippets(
    Array.from({ length: MAX_SNIPPETS + 5 }, (_, index) => ({
      id: `s${index}`,
      name: `s${index}`,
      css: "",
    })),
    NOW,
  );
  assert.equal(many.length, MAX_SNIPPETS);
});

test("normalizeConfig defaults the master switch to on", () => {
  assert.equal(createDefaultConfig(NOW).enabled, true);
  assert.equal(normalizeConfig({ enabled: false }, NOW).enabled, false);
  assert.equal(normalizeConfig(null, NOW).enabled, true);
});

test("moveSnippet swaps neighbours and renumbers, ignoring the ends", () => {
  const list = [
    snippet({ id: "a", order: 0 }),
    snippet({ id: "b", order: 1 }),
    snippet({ id: "c", order: 2 }),
  ];

  const up = moveSnippet(list, "b", -1, NOW + 1);
  assert.deepEqual(
    orderSnippets(up).map((entry) => entry.id),
    ["b", "a", "c"],
  );
  assert.deepEqual(
    orderSnippets(up).map((entry) => entry.order),
    [0, 1, 2],
  );

  assert.deepEqual(
    orderSnippets(moveSnippet(list, "a", -1, NOW)).map((entry) => entry.id),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    orderSnippets(moveSnippet(list, "c", 1, NOW)).map((entry) => entry.id),
    ["a", "b", "c"],
  );
});

test("composeCss respects the master switch, per-snippet switch and order", () => {
  const base = createDefaultConfig(NOW);
  const config = {
    ...base,
    snippets: [
      snippet({ id: "second", name: "Second", css: "b{color:red}", order: 1 }),
      snippet({ id: "first", name: "First", css: "a{color:blue}", order: 0 }),
      snippet({ id: "off", name: "Off", css: "c{}", enabled: false, order: 2 }),
    ],
  };

  const css = composeCss(config);
  assert.ok(css.indexOf("a{color:blue}") < css.indexOf("b{color:red}"));
  assert.ok(!css.includes("c{}"));
  assert.ok(css.includes("/* First */"));

  assert.equal(composeCss({ ...config, enabled: false }), "");
  assert.equal(composeCss({ ...base, snippets: [] }), "");
  assert.equal(
    composeCss({
      ...base,
      snippets: [snippet({ id: "x", css: "   " })],
    }),
    "",
  );
});

test("composeCss cannot be broken out of by a snippet name", () => {
  const css = composeCss({
    ...createDefaultConfig(NOW),
    snippets: [
      snippet({ id: "evil", name: "a */ body{display:none} /*", css: "p{}" }),
    ],
  });
  assert.equal(css.match(/\*\//g)?.length, 1);
});

test("checkCssBalance catches the paste mistakes people actually make", () => {
  assert.deepEqual(checkCssBalance("a { color: red }"), { ok: true });
  assert.deepEqual(checkCssBalance("a { content: \"}\" }"), { ok: true });
  assert.deepEqual(checkCssBalance("/* } */ a {}"), { ok: true });
  assert.equal(checkCssBalance("a { color: red").ok, false);
  assert.equal(checkCssBalance("a { } }").ok, false);
  assert.equal(checkCssBalance("a { content: \"x }").ok, false);
  assert.equal(checkCssBalance("a { } /* open").ok, false);
});

test("normalizeSources, normalizeSourceOverrides and normalizeSnapshot handle legacy payloads", () => {
  assert.deepEqual(normalizeSources("bad", NOW), []);
  const sources = normalizeSources(
    [
      { id: "a", path: "  /tmp/a  ", label: "A", enabled: true, watch: false, order: 9 },
      { id: "a", path: "/tmp/b", label: "", enabled: false },
      { id: "skip", path: "   " },
    ],
    NOW,
  );
  assert.equal(sources.length, 2);
  assert.equal(sources[0].path, "/tmp/a");
  assert.equal(sources[0].watch, false);
  assert.equal(sources[0].order, 0);
  assert.notEqual(sources[0].id, sources[1].id);
  assert.equal(sources[1].enabled, false);

  assert.deepEqual(normalizeSourceOverrides({ "a::1": false, "b::2": "yes", "": true }), {
    "a::1": false,
  });

  const legacySnapshot = normalizeSnapshot(
    { version: 1, enabled: true, snippets: [{ id: "l1", name: "L1", css: ".l{}" }], updatedAt: NOW },
    NOW,
  );
  assert.equal(legacySnapshot.sources.length, 0);
  assert.deepEqual(legacySnapshot.config.sources, []);
  assert.equal(legacySnapshot.config.snippets.length, 1);
});

test("moveSource reorders and composeCss orders external sources before local snippets", () => {
  const srcList: CssSnippetSource[] = [
    { id: "s1", path: "/a", label: "One", enabled: true, watch: true, order: 0, createdAt: NOW, updatedAt: NOW },
    { id: "s2", path: "/b", label: "Two", enabled: true, watch: true, order: 1, createdAt: NOW, updatedAt: NOW },
  ];
  const moved = moveSource(srcList, "s2", -1, NOW + 1);
  assert.deepEqual(moved.map((s) => [s.id, s.order]), [["s2", 0], ["s1", 1]]);

  const resolved: ResolvedCssSource[] = [
    {
      id: "s2",
      path: "/b",
      resolvedPath: "/b",
      label: "Two",
      kind: "directory",
      enabled: true,
      watch: true,
      order: 0,
      manifests: ["/b/m.json"],
      warnings: [],
      error: null,
      snippets: [
        {
          key: "s2::k1",
          sourceId: "s2",
          sourceLabel: "Two",
          manifestPath: "/b/m.json",
          cssFilePath: null,
          id: "k1",
          name: "Ext */ Evil",
          description: "",
          css: ".ext { color: green }",
          defaultEnabled: true,
          enabled: true,
          error: null,
        },
        {
          key: "s2::k2",
          sourceId: "s2",
          sourceLabel: "Two",
          manifestPath: "/b/m.json",
          cssFilePath: null,
          id: "k2",
          name: "Broken",
          description: "",
          css: ".broken {}",
          defaultEnabled: true,
          enabled: true,
          error: "missing",
        },
      ],
    },
    {
      id: "s1",
      path: "/a",
      resolvedPath: "/a",
      label: "One",
      kind: "file",
      enabled: false,
      watch: true,
      order: 1,
      manifests: [],
      warnings: [],
      error: null,
      snippets: [
        {
          key: "s1::k3",
          sourceId: "s1",
          sourceLabel: "One",
          manifestPath: "/a",
          cssFilePath: null,
          id: "k3",
          name: "DisabledSource",
          description: "",
          css: ".off {}",
          defaultEnabled: true,
          enabled: true,
          error: null,
        },
      ],
    },
  ];
  const cfg = {
    ...createDefaultConfig(NOW),
    snippets: [snippet({ id: "local", name: "Local", css: ".local { color: red }", order: 0 })],
  };
  const css = composeCss(cfg, resolved);
  assert.ok(css.indexOf(".ext { color: green }") < css.indexOf(".local { color: red }"));
  assert.ok(!css.includes(".broken {}"));
  assert.ok(!css.includes(".off {}"));
  assert.equal(css.match(/\*\//g)?.length, 2);
});

test("formatCssCodeFence chooses a fence longer than embedded backtick runs", () => {
  assert.equal(formatCssCodeFence(".a { color: red; }\n"), "```css\n.a { color: red; }\n```");
  assert.equal(
    formatCssCodeFence("/* ``` */\n.a {}"),
    "````css\n/* ``` */\n.a {}\n````",
  );
});
