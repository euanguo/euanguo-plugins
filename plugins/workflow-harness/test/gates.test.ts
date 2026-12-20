import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error - gate script is plain ESM without type declarations
import { BUDGETS, inspect } from "../scripts/check-structure.mjs";

/**
 * The two permanent gates are only worth their salt if they reject the things
 * they claim to reject. Every case below is a synthetic plugin root that would
 * slip past a gate written as prose, plus the real plugin as the positive case.
 */

const PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const fixtures: string[] = [];

function makeFixture(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "workflow-harness-gate-"));
  fixtures.push(root);
  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = path.join(root, relativePath);
    mkdirSync(path.dirname(absolutePath), { recursive: true });
    writeFileSync(absolutePath, content, "utf8");
  }
  return root;
}

function runGate(
  script: "check-structure.mjs" | "check-boundaries.mjs",
  root?: string,
) {
  const args = [path.join(PLUGIN_ROOT, "scripts", script)];
  if (root) args.push("--root", root);
  return spawnSync(process.execPath, args, { encoding: "utf8" });
}

function lines(count: number, prefix = "export const value"): string {
  return Array.from({ length: count }, (_, index) => `${prefix}${index} = 1;`).join(
    "\n",
  );
}

after(() => {
  for (const root of fixtures) rmSync(root, { recursive: true, force: true });
});

describe("check-structure.mjs", () => {
  it("passes on the real plugin", () => {
    const result = runGate("check-structure.mjs");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\[check-structure\] Passed/u);
  });

  it("rejects any production file over 500 lines", () => {
    const root = makeFixture({ "lib/oversized.ts": `${lines(501)}\n` });
    const result = runGate("check-structure.mjs", root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /501 lines exceeds the 500-line/u);
    assert.match(result.stderr, /lib\/oversized\.ts/u);
  });

  it("rejects a controlPlane partition over its budget even when every file is legal", () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 36; index += 1) {
      files[`lib/slice-${index}.ts`] = `${lines(500)}\n`;
    }
    const result = runGate("check-structure.mjs", makeFixture(files));
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /partition "controlPlane": 18000 lines exceeds/u);
    assert.doesNotMatch(result.stderr, /per-file wall/u);
  });

  it("rejects a host partition over its budget even when every file is legal", () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 12; index += 1) {
      files[`host/slice-${index}.ts`] = `${lines(500)}\n`;
    }
    const result = runGate("check-structure.mjs", makeFixture(files));
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /partition "host": 6000 lines exceeds/u);
    assert.doesNotMatch(result.stderr, /per-file wall/u);
  });

  it("rejects a ui partition over its budget even when every file is legal", () => {
    const files: Record<string, string> = { "app.tsx": `${lines(500)}\n` };
    for (let index = 0; index < 10; index += 1) {
      files[`hooks/slice-${index}.ts`] = `${lines(500)}\n`;
    }
    const result = runGate("check-structure.mjs", makeFixture(files));
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /partition "ui": 5500 lines exceeds/u);
    assert.doesNotMatch(result.stderr, /per-file wall/u);
  });

  it("pins the Wave 3 four-partition budgets", () => {
    assert.deepEqual(BUDGETS, { controlPlane: 10_400, host: 5_500, ui: 5_000, total: 20_500 });
  });

  it("keeps the other partition at zero on the real plugin", () => {
    const report = inspect(PLUGIN_ROOT);
    assert.equal(report.totals.other, 0);
    assert.ok(report.rows.every((row: { partition: string }) => row.partition !== "other"));
  });

  it("does not count mirrors, build output, or tests against the wall", () => {
    const root = makeFixture({
      "bb-ui/components/ui/card.tsx": `${lines(900)}\n`,
      "dist/bundle.js": `${lines(900)}\n`,
      "test/fixture.test.ts": `${lines(900)}\n`,
      "lib/small.ts": `${lines(3)}\n`,
    });
    const result = runGate("check-structure.mjs", root);
    assert.equal(result.status, 0, result.stderr);
  });
});

describe("check-boundaries.mjs", () => {
  it("passes on the real plugin", () => {
    const result = runGate("check-boundaries.mjs");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\[check-boundaries\] Passed/u);
  });

  it("rejects kernel/ importing the BB plugin SDK", () => {
    const root = makeFixture({
      "kernel/engine.ts": [
        'import type { BbPluginApi } from "@get-bb/plugin-sdk";',
        "export type Engine = BbPluginApi;",
      ].join("\n"),
    });
    const result = runGate("check-boundaries.mjs", root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /kernel\/engine\.ts:1/u);
    assert.match(result.stderr, /@get-bb\/plugin-sdk/u);
  });

  it("rejects lib/ importing a node builtin", () => {
    const root = makeFixture({
      "lib/io.ts": 'import { readFileSync } from "node:fs";\nexport const read = readFileSync;',
    });
    const result = runGate("check-boundaries.mjs", root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /node:fs/u);
  });

  it("rejects components/ importing kernel/ and the SDK root entry", () => {
    const root = makeFixture({
      "components/panel.tsx": [
        'import { plan } from "../kernel/engine.ts";',
        'import type { BbPluginApi } from "@get-bb/plugin-sdk";',
        "export const Panel = () => plan;",
        "export type Api = BbPluginApi;",
      ].join("\n"),
    });
    const result = runGate("check-boundaries.mjs", root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /components\/ imports kernel\/engine\.ts/u);
    assert.match(result.stderr, /@get-bb\/plugin-sdk root entry/u);
  });

  it("rejects raw form controls in components/", () => {
    const root = makeFixture({
      "components/panel.tsx":
        'export const Panel = () => <button type="button">Run</button>;',
    });
    const result = runGate("check-boundaries.mjs", root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /raw <button>/u);
  });

  it("accepts @bb-ui primitives in components/", () => {
    const root = makeFixture({
      "components/panel.tsx": [
        'import { Button } from "@bb-ui/button";',
        "export const Panel = () => <Button>Run</Button>;",
      ].join("\n"),
    });
    const result = runGate("check-boundaries.mjs", root);
    assert.equal(result.status, 0, result.stderr);
  });

  it("rejects a circular import", () => {
    const root = makeFixture({
      "lib/a.ts": 'import { b } from "./b.ts";\nexport const a = () => b;',
      "lib/b.ts": 'import { a } from "./a.ts";\nexport const b = () => a;',
    });
    const result = runGate("check-boundaries.mjs", root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /circular dependency: lib\/a\.ts -> lib\/b\.ts -> lib\/a\.ts/u);
  });
});
