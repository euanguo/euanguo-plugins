import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

type BoundaryViolation = {
  readonly file: string;
  readonly line: number;
  readonly message: string;
};

type BoundariesModule = {
  inspect: (root: string) => {
    readonly files: number;
    readonly imports: number;
    readonly violations: readonly BoundaryViolation[];
  };
};

const boundaries = (await import(
  new URL("../scripts/check-boundaries.mjs", import.meta.url).href
)) as BoundariesModule;

function writeFixture(root: string, relPath: string, content: string): void {
  const absPath = path.join(root, relPath);
  mkdirSync(path.dirname(absPath), { recursive: true });
  writeFileSync(absPath, content, "utf8");
}

describe("check-boundaries kernel isolation", () => {
  it("blocks belay-core/kernel imports of core/ and ports/", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "belay-boundaries-"));
    try {
      writeFixture(tmp, "belay-core/kernel/bad.ts", 'import { x } from "../core/index.ts";\n');
      const coreReport = boundaries.inspect(tmp);
      assert.equal(coreReport.violations.length, 1);
      assert.equal(coreReport.violations[0]?.file, "belay-core/kernel/bad.ts");
      assert.match(coreReport.violations[0]?.message ?? "", /belay-core\/core\//u);

      writeFixture(tmp, "belay-core/kernel/bad.ts", 'import { y } from "../ports/index.ts";\n');
      const portsReport = boundaries.inspect(tmp);
      assert.equal(portsReport.violations.length, 1);
      assert.equal(portsReport.violations[0]?.file, "belay-core/kernel/bad.ts");
      assert.match(portsReport.violations[0]?.message ?? "", /belay-core\/ports\//u);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("allows belay-core/kernel imports of domain/ and kernel/ siblings", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "belay-boundaries-"));
    try {
      writeFixture(tmp, "belay-core/domain/index.ts", "export type Sample = { readonly id: string };\n");
      writeFixture(
        tmp,
        "belay-core/kernel/good.ts",
        'import type { Sample } from "../domain/index.ts";\nimport { helper } from "./helper.ts";\n',
      );
      writeFixture(tmp, "belay-core/kernel/helper.ts", "export const helper = 1;\n");
      const report = boundaries.inspect(tmp);
      assert.deepEqual(report.violations, []);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
