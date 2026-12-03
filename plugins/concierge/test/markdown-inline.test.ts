import assert from "node:assert/strict";
import test from "node:test";
import {
  parseInlineTokens,
  parseMarkdownBlocks,
  stripMarkdownForPreview,
} from "../lib/domain/markdown-inline.ts";
import { formatUnifiedPatch } from "../lib/domain/soul-interview.ts";

test("parseMarkdownBlocks separates headings, lists, paragraphs, and code fences", () => {
  const blocks = parseMarkdownBlocks(
    [
      "## Summary",
      "First **bold** line with `code`.",
      "- Alpha item",
      "- Beta item",
      "```json",
      '{"ok": true}',
      "```",
    ].join("\n"),
  );

  assert.equal(blocks.length, 4);
  assert.deepEqual(blocks[0], { type: "heading", level: 2, text: "Summary" });
  assert.deepEqual(blocks[1], {
    type: "paragraph",
    text: "First **bold** line with `code`.",
  });
  assert.deepEqual(blocks[2], {
    type: "list",
    ordered: false,
    items: ["Alpha item", "Beta item"],
  });
  assert.deepEqual(blocks[3], {
    type: "code",
    language: "json",
    code: '{"ok": true}',
  });
});

test("parseInlineTokens parses inline code, strong, em, and links", () => {
  const tokens = parseInlineTokens(
    "Result **passed** via `concierge_remember` at https://example.com/docs.",
  );
  assert.deepEqual(tokens, [
    { type: "text", value: "Result " },
    { type: "strong", value: "passed" },
    { type: "text", value: " via " },
    { type: "code", value: "concierge_remember" },
    { type: "text", value: " at " },
    {
      type: "link",
      label: "https://example.com/docs",
      href: "https://example.com/docs",
    },
    { type: "text", value: "." },
  ]);
});

test("stripMarkdownForPreview cleans raw markdown tokens for sidebar snippets", () => {
  const preview = stripMarkdownForPreview(
    '**1.** `wtk_07ebefef` done:\n```json\n{"ok":true}\n```\nSee [report](https://example.com)',
  );
  assert.equal(preview, "1. wtk_07ebefef done: See report");
});

test("formatUnifiedPatch builds valid unified diff headers and hunks", () => {
  const patch = formatUnifiedPatch("Line A\nOld Rule", "Line A\nNew Rule", "soul.md");
  assert.ok(patch.includes("--- a/soul.md"));
  assert.ok(patch.includes("+++ b/soul.md"));
  assert.ok(patch.includes("@@ -1,2 +1,2 @@"));
  assert.ok(patch.includes("-Old Rule"));
  assert.ok(patch.includes("+New Rule"));
});
