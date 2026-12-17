import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const compileWorkDir = mkdtempSync(path.join(tmpdir(), "sh-gate-card-ssr-"));
const compiledOutDir = path.join(compileWorkDir, "out");
const STUB_PREFIX = "sh-gate-card-stub:";

function compileStatusBadges(): void {
  mkdirSync(compiledOutDir, { recursive: true });
  const tsConfigPath = path.join(compileWorkDir, "tsconfig.json");
  writeFileSync(
    tsConfigPath,
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        lib: ["ES2022", "DOM"],
        types: ["node"],
        typeRoots: [path.join(pluginRoot, "node_modules/@types")],
        rootDir: pluginRoot,
        paths: {
          "@bb-ui/*": [path.join(pluginRoot, "bb-ui/components/ui/*")],
          "@/*": [path.join(pluginRoot, "*")],
        },
        noEmit: false,
        rewriteRelativeImportExtensions: true,
        skipLibCheck: true,
        verbatimModuleSyntax: false,
        outDir: compiledOutDir,
      },
      include: [path.join(pluginRoot, "components/shared/status-badges.tsx")],
    }),
  );
  execFileSync(path.join(pluginRoot, "node_modules/.bin/tsc"), ["-p", tsConfigPath], {
    cwd: pluginRoot,
    encoding: "utf8",
  });
  writeFileSync(path.join(compiledOutDir, "package.json"), '{"type":"module"}\n');
  symlinkSync(
    path.join(pluginRoot, "node_modules"),
    path.join(compiledOutDir, "node_modules"),
    "dir",
  );
}

function resolveCompiledFile(basePath: string): string | null {
  const normalizedBase = basePath.replace(/\.(?:tsx|ts|js)$/, "");
  for (const candidate of [`${normalizedBase}.js`, path.join(normalizedBase, "index.js")]) {
    if (existsSync(candidate)) return pathToFileURL(candidate).href;
  }
  return null;
}

compileStatusBadges();

after(() => {
  rmSync(compileWorkDir, { recursive: true, force: true });
});

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@bb-ui/")) {
      return { url: `${STUB_PREFIX}${specifier}`, shortCircuit: true };
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file://")
    ) {
      const parentFs = fileURLToPath(context.parentURL);
      if (parentFs.startsWith(compiledOutDir)) {
        const resolved = resolveCompiledFile(path.resolve(path.dirname(parentFs), specifier));
        if (resolved !== null) return nextResolve(resolved, context);
      }
    }
    if (context.parentURL?.startsWith(STUB_PREFIX)) {
      return nextResolve(specifier, {
        ...context,
        parentURL: pathToFileURL(path.join(pluginRoot, "package.json")).href,
      });
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(STUB_PREFIX)) {
      return {
        format: "module",
        shortCircuit: true,
        source: stubModuleFor(url.slice(STUB_PREFIX.length)),
      };
    }
    return nextLoad(url, context);
  },
});

function stubModuleFor(id: string): string {
  if (id === "@bb-ui/card") {
    return `
import { createElement } from "react";
export function Card({ className, children, ...rest }) {
  return createElement("div", { "data-bb-card": "", className, ...rest }, children);
}
export function CardHeader({ className, children, ...rest }) {
  return createElement("div", { "data-bb-card-header": "", className, ...rest }, children);
}
export function CardTitle({ className, children, ...rest }) {
  return createElement("h3", { "data-bb-card-title": "", className, ...rest }, children);
}
export function CardDescription({ className, children, ...rest }) {
  return createElement("p", { "data-bb-card-description": "", className, ...rest }, children);
}
export function CardContent({ className, children, ...rest }) {
  return createElement("div", { "data-bb-card-content": "", className, ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/pill") {
    return `
import { createElement } from "react";
export function Pill({ className, children, ...rest }) {
  return createElement("span", { "data-bb-pill": "", className, ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/button") {
    return `
import { createElement } from "react";
export function Button({ className, children, ...rest }) {
  return createElement("button", { "data-bb-button": "", className, ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/collapsible") {
    return `
import { createElement } from "react";
export function Collapsible({ className, children, defaultOpen: _defaultOpen, ...rest }) {
  return createElement("div", { "data-bb-collapsible": "", className, ...rest }, children);
}
export function CollapsibleTrigger({ className, children, asChild: _asChild, ...rest }) {
  return createElement("span", { "data-bb-collapsible-trigger": "", className, ...rest }, children);
}
export function CollapsibleContent({ className, children, ...rest }) {
  return createElement("div", { "data-bb-collapsible-content": "", className, ...rest }, children);
}
`;
  }
  return "export {};\n";
}

const NOW = 1_700_000_000_000;

type GateCardModule = {
  readonly GateResultCard: (props: {
    readonly title: string;
    readonly summary: Record<string, unknown> | null;
    readonly obligation?: Record<string, unknown> | null;
  }) => unknown;
};

async function loadGateCard(): Promise<GateCardModule> {
  const compiled = path.join(compiledOutDir, "components/shared/status-badges.js");
  return (await import(pathToFileURL(compiled).href)) as GateCardModule;
}

function summary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "fast",
    passed: false,
    treeTampered: false,
    executedCount: 0,
    beforeFingerprint: null,
    afterFingerprint: null,
    results: [],
    ranAt: NOW,
    ...overrides,
  };
}

function result(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "gate_unit",
    name: "Unit",
    command: "npm test",
    passed: false,
    required: true,
    exitCode: 1,
    durationMs: 12,
    timedOut: false,
    outputTail: "AssertionError: failed",
    ...overrides,
  };
}

function renderCard(
  mod: GateCardModule,
  value: Record<string, unknown> | null,
  obligation?: Record<string, unknown> | null,
): string {
  return renderToStaticMarkup(
    createElement(mod.GateResultCard as never, {
      title: "最新 Fast Gate 报告",
      summary: value,
      obligation,
    }),
  );
}

describe("GateResultCard SSR rendering", () => {
  it("legacy passed:true with zero executed checks renders warning tone (未执行), never green", async () => {
    const mod = await loadGateCard();
    const html = renderCard(
      mod,
      summary({ passed: true, executedCount: 0, results: [], unconfigured: undefined }),
    );
    assert.doesNotMatch(html, /sh-surface-success/);
    assert.doesNotMatch(html, /sh-badge-success/);
    assert.match(html, /未执行/);
    assert.match(html, /零项不计为通过/);
    assert.match(html, /sh-surface-warning/);
  });

  it("distinguishes 未配置, 不适用, 通过, 失败, and 工作区被篡改", async () => {
    const mod = await loadGateCard();

    const unconfigured = renderCard(
      mod,
      summary({ passed: false, unconfigured: true, executedCount: 0 }),
    );
    assert.match(unconfigured, /未配置/);
    assert.match(unconfigured, /sh-surface-warning/);
    assert.match(unconfigured, /sh-badge-warning/);
    assert.doesNotMatch(unconfigured, /sh-surface-success|sh-badge-success/);

    const notApplicable = renderCard(
      mod,
      summary({ notApplicableReason: "no holdout slots configured" }),
    );
    assert.match(notApplicable, /不适用/);
    assert.match(notApplicable, /no holdout slots configured/);
    assert.match(notApplicable, /sh-badge-info/);
    assert.doesNotMatch(notApplicable, /未配置|sh-surface-success|sh-badge-success/);

    const notApplicableByObligation = renderCard(
      mod,
      summary({ unconfigured: true }),
      { kind: "fast", required: false, reason: "declared N/A", source: "declared", updatedAt: NOW },
    );
    assert.match(notApplicableByObligation, /不适用/);
    assert.match(notApplicableByObligation, /declared N\/A/);
    assert.doesNotMatch(notApplicableByObligation, /未配置/);

    const passed = renderCard(
      mod,
      summary({
        passed: true,
        executedCount: 1,
        results: [result({ passed: true, exitCode: 0, outputTail: "" })],
      }),
    );
    assert.match(passed, /通过 1 项/);
    assert.match(passed, /sh-surface-success/);
    assert.match(passed, /sh-badge-success/);

    const failed = renderCard(
      mod,
      summary({
        passed: false,
        executedCount: 1,
        results: [result()],
      }),
    );
    assert.match(failed, /失败 1 项/);
    assert.match(failed, /sh-surface-danger/);
    assert.match(failed, /sh-badge-danger/);
    assert.match(failed, /AssertionError: failed/);

    const tampered = renderCard(
      mod,
      summary({
        passed: true,
        treeTampered: true,
        executedCount: 1,
        results: [result({ passed: true, exitCode: 0 })],
      }),
    );
    assert.match(tampered, /工作区被篡改/);
    assert.match(tampered, /sh-surface-danger/);
    assert.match(tampered, /sh-badge-danger/);
    assert.doesNotMatch(tampered, /sh-surface-success|sh-badge-success/);
  });

  it("keeps optional failure output visible as warning without turning the card red", async () => {
    const mod = await loadGateCard();
    const html = renderCard(
      mod,
      summary({
        passed: true,
        executedCount: 2,
        results: [
          result({ id: "req", name: "Required", passed: true, exitCode: 0, outputTail: "" }),
          result({
            id: "opt",
            name: "Optional lint",
            required: false,
            passed: false,
            exitCode: 1,
            outputTail: "optional lint warning output",
          }),
        ],
      }),
    );
    assert.match(html, /通过 2 项/);
    assert.match(html, /sh-surface-success/);
    assert.match(html, /可选检查未通过/);
    assert.match(html, /optional lint warning output/);
    assert.doesNotMatch(html, /sh-surface-danger|sh-badge-danger/);
  });

  it("renders null summary as 尚未执行 without success/danger tone", async () => {
    const mod = await loadGateCard();
    const html = renderCard(mod, null);
    assert.match(html, /尚未执行/);
    assert.doesNotMatch(html, /sh-surface-success|sh-surface-danger|sh-badge-success|sh-badge-danger/);
  });
});
