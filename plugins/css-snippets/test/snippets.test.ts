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
  moveSnippet,
  normalizeConfig,
  normalizeSnippets,
  orderSnippets,
} from "../lib/snippets.ts";
import type { CssSnippet } from "../lib/types.ts";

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
