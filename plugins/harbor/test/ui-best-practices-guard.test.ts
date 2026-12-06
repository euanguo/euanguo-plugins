import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function walkSourceFiles(dirs: readonly string[]): string[] {
  const files: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
        files.push(fullPath);
      }
    }
  };
  for (const rel of dirs) {
    visit(path.join(pluginRoot, rel));
  }
  return files.sort();
}

function relPath(fullPath: string): string {
  return path.relative(pluginRoot, fullPath).replaceAll(path.sep, "/");
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/[^\n]*/gm, "");
}

describe("Harbor BB UI & platform integration guardrails", () => {
  const uiFiles = walkSourceFiles(["app", "components"]);
  const frontendFiles = walkSourceFiles(["app", "components", "hooks", "lib"]);

  it("never renders raw native <select>, <table>, <pre>, or <label> in app/components", () => {
    const violations: string[] = [];
    for (const file of uiFiles) {
      const code = stripComments(readFileSync(file, "utf8"));
      if (/<select\b/.test(code)) violations.push(`${relPath(file)}: raw <select>`);
      if (/<table\b/.test(code)) violations.push(`${relPath(file)}: raw <table>`);
      if (/<pre\b/.test(code)) violations.push(`${relPath(file)}: raw <pre>`);
      if (/<label\b/.test(code)) violations.push(`${relPath(file)}: raw <label>`);
    }
    assert.deepEqual(violations, []);
  });

  it("only allows raw <input> when type=\"color\" (swatch picker)", () => {
    const violations: string[] = [];
    for (const file of uiFiles) {
      const code = stripComments(readFileSync(file, "utf8"));
      for (const match of code.matchAll(/<input\b[^>]{0,200}/g)) {
        if (!/type=["']color["']/.test(match[0])) {
          violations.push(`${relPath(file)}: non-color raw <input>: ${match[0].trim()}`);
        }
      }
    }
    assert.deepEqual(violations, []);
  });

  it("never rolls manual navigator.clipboard or execCommand('copy') in frontend code", () => {
    const violations: string[] = [];
    for (const file of frontendFiles) {
      const code = stripComments(readFileSync(file, "utf8"));
      if (/navigator\.clipboard/.test(code) || /execCommand\s*\(\s*["']copy["']/.test(code)) {
        violations.push(relPath(file));
      }
    }
    assert.deepEqual(violations, []);
  });

  it("never sets fixed single-line height h-7/h-8/h-9/h-10 on <TabsList>", () => {
    const violations: string[] = [];
    for (const file of uiFiles) {
      const code = stripComments(readFileSync(file, "utf8"));
      for (const match of code.matchAll(/<TabsList\b[^>]*>/g)) {
        const tag = match[0];
        if (/\bh-(?:7|8|9|10)\b/.test(tag) && !/\bh-auto\b/.test(tag)) {
          violations.push(`${relPath(file)}: fixed height <TabsList> without h-auto`);
        }
      }
    }
    assert.deepEqual(violations, []);
  });

  it("keeps child-overlay dismissal guards in PopoverContent for nested Select popovers", () => {
    const popoverSrc = readFileSync(path.join(pluginRoot, "components/ui/popover.tsx"), "utf8");
    assert.match(popoverSrc, /isChildOverlayTarget/);
    assert.match(popoverSrc, /data-radix-select-content/);
    assert.match(popoverSrc, /onPointerDownOutside/);
    assert.match(popoverSrc, /onInteractOutside/);
  });
});
