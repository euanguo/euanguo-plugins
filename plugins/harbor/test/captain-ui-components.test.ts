import "react";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DEFAULT_CAPTAIN_SETTINGS } from "../lib/domain/captain.ts";
import type {
  CaptainMemberRecord,
  CaptainPendingInteractionSummary,
  CaptainRecord,
  CaptainSettings,
} from "../lib/domain/captain.ts";

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const compileWorkDir = realpathSync(mkdtempSync(path.join(tmpdir(), "harbor-captain-ui-")));
const compiledOutDir = path.join(compileWorkDir, "out");
const STUB_PREFIX = "harbor-captain-stub:";

const STUBBED_PACKAGES = new Set([
  "@get-bb/plugin-sdk/app",
  "@bb-ui/alert",
  "@bb-ui/badge",
  "@bb-ui/button",
  "@bb-ui/checkbox",
  "@bb-ui/collapsible",
  "@bb-ui/dialog",
  "@bb-ui/empty-state",
  "@bb-ui/icon",
  "@bb-ui/input",
  "@bb-ui/label",
  "@bb-ui/pill",
  "@bb-ui/scroll-area",
  "@bb-ui/select",
  "@bb-ui/switch",
  "@bb-ui/textarea",
  "sonner",
]);

function compileCaptainModules(): void {
  mkdirSync(compiledOutDir, { recursive: true });
  const tempTsConfigPath = path.join(compileWorkDir, "tsconfig.json");
  writeFileSync(
    tempTsConfigPath,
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
      include: [
        path.join(pluginRoot, "lib/ui/harbor-store.ts"),
        path.join(pluginRoot, "hooks/use-harbor-store.ts"),
        path.join(pluginRoot, "hooks/use-captain.ts"),
        path.join(pluginRoot, "components/captain/captain-requests-banner.tsx"),
        path.join(pluginRoot, "components/captain/captain-worker-banner.tsx"),
        path.join(pluginRoot, "components/captain/captain-composer-banners.tsx"),
        path.join(pluginRoot, "components/captain/captain-header-strip.tsx"),
        path.join(pluginRoot, "components/captain/captain-handoff-dialog.tsx"),
        path.join(pluginRoot, "components/captain/captain-panel.tsx"),
        path.join(pluginRoot, "components/captain/crew-board-view.tsx"),
        path.join(pluginRoot, "components/captain/captain-settings-section.tsx"),
        path.join(pluginRoot, "components/captain/captain-context-row.tsx"),
      ],
    }),
  );
  execFileSync(path.join(pluginRoot, "node_modules/.bin/tsc"), ["-p", tempTsConfigPath], {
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

compileCaptainModules();

after(() => {
  rmSync(compileWorkDir, { recursive: true, force: true });
});

function stubModuleFor(id: string): string {
  if (id === "@get-bb/plugin-sdk/app") {
    return `
import { createElement } from "react";
export function experimental_useSidebarThreads() { return { threads: [], projects: [] }; }
export function useRealtime() {}
export function useRealtimeConnectionState() { return "connected"; }
export function useRpc() { return { call: async () => ({}) }; }
export function useComposer() { return { scope: { kind: "thread", threadId: "thr_cap0001" } }; }
export function useSdk() { return { threads: { stop: async () => {}, update: async () => {} } }; }
export function useBbNavigate() { return { toThread: () => {} }; }
export function experimental_ThreadContextCardRow(props) {
  return createElement("div", { "data-context-row": props.label }, props.trailing);
}
export function experimental_DetailRow({ label, children }) {
  return createElement("div", { "data-detail-row": label }, children);
}
`;
  }
  if (id === "@bb-ui/button") {
    return `
import { createElement, forwardRef } from "react";
export const Button = forwardRef(function Button({ variant, size, asChild: _a, children, ...rest }, ref) {
  return createElement("button", { ref, "data-variant": variant ?? "default", "data-size": size ?? "default", ...rest }, children);
});
`;
  }
  if (id === "@bb-ui/badge") {
    return `
import { createElement } from "react";
export function Badge({ variant, children, ...rest }) {
  return createElement("span", { "data-badge": variant ?? "default", ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/pill") {
    return `
import { createElement } from "react";
export function Pill({ variant, size, children, ...rest }) {
  return createElement("span", { "data-pill": variant, "data-size": size, ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/input") {
    return `
import { createElement, forwardRef } from "react";
export const Input = forwardRef(function Input(props, ref) {
  return createElement("input", { ref, "data-bb-input": "", ...props });
});
`;
  }
  if (id === "@bb-ui/label") {
    return `
import { createElement } from "react";
export function Label({ children, ...rest }) {
  return createElement("span", { "data-bb-label": "", ...rest }, children);
}
`;
  }
  if (id === "@bb-ui/switch") {
    return `
import { createElement } from "react";
export function Switch({ checked, onCheckedChange: _on, ...rest }) {
  return createElement("button", { type: "button", role: "switch", "aria-checked": Boolean(checked), ...rest });
}
`;
  }
  if (id === "@bb-ui/checkbox") {
    return `
import { createElement } from "react";
export function Checkbox({ checked, onCheckedChange: _on, ...rest }) {
  return createElement("button", { type: "button", role: "checkbox", "aria-checked": Boolean(checked), ...rest });
}
`;
  }
  if (id === "@bb-ui/alert") {
    return `
import { createElement } from "react";
export function Alert({ children, ...rest }) { return createElement("div", { role: "alert", ...rest }, children); }
export function AlertTitle({ children, ...rest }) { return createElement("div", rest, children); }
export function AlertDescription({ children, ...rest }) { return createElement("div", rest, children); }
`;
  }
  if (id === "@bb-ui/collapsible") {
    return `
import { createElement } from "react";
export function Collapsible({ open, children }) { return createElement("div", { "data-collapsible-open": String(Boolean(open)) }, children); }
export function CollapsibleTrigger({ asChild, children }) { return asChild ? children : createElement("button", { type: "button" }, children); }
export function CollapsibleContent({ children }) { return createElement("div", { "data-collapsible-content": "" }, children); }
`;
  }
  if (id === "@bb-ui/empty-state") {
    return `
import { createElement } from "react";
export function EmptyStatePanel({ children, ...rest }) { return createElement("div", rest, children); }
export function EmptyState({ message }) { return createElement("div", null, message); }
`;
  }
  if (id === "@bb-ui/icon") {
    return `
import { createElement } from "react";
export function Icon({ name, ...rest }) { return createElement("svg", { "data-icon": name, ...rest }); }
`;
  }
  if (id === "sonner") {
    return `export const toast = { success() {}, error() {}, info() {} };`;
  }
  return `
import { createElement, Fragment } from "react";
const pass = ({ children, ...rest }) => createElement("div", rest, children);
export const Dialog = pass;
export const DialogContent = pass;
export const DialogHeader = pass;
export const DialogFooter = pass;
export const DialogTitle = pass;
export const DialogDescription = pass;
export const ScrollArea = pass;
export const Select = ({ children }) => createElement(Fragment, null, children);
export const SelectContent = pass;
export const SelectItem = pass;
export const SelectTrigger = pass;
export const SelectValue = () => null;
export const Textarea = (props) => createElement("textarea", props);
`;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (STUBBED_PACKAGES.has(specifier)) {
      return { url: `${STUB_PREFIX}${specifier}`, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const resolved = resolveCompiledFile(path.join(compiledOutDir, specifier.slice(2)));
      if (resolved !== null) return nextResolve(resolved, context);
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

const compiledImport = (rel: string) =>
  import(pathToFileURL(path.join(compiledOutDir, rel)).href);

const [
  { createIsolatedHarborStoreForTests, getHarborStore },
  { SIDEBAR_ALLOWED, resolveSidebarRealtimeScopes },
  { captainRequestFocusBus, formatCaptainPausedReason, truncateCaptainStatus },
  {
    CaptainRequestsBannerView,
    buildUserQuestionResolution,
    canSubmitUserQuestionAnswers,
    handleCaptainRequestKeyDown,
    isCaptainReloadCommitAllowed,
  },
  { CaptainWorkerBannerView },
  { CaptainHeaderStripView },
  {
    resolveCaptainDispatchTargets,
    resolveEffectiveDispatchTarget,
  },
  {
    CREW_GROUP_ORDER,
    GROUP_PREVIEW,
    buildCrewBoardGroups,
    classifyCrewMemberGroup,
  },
  {
    CaptainSettingsSectionView,
    parseBoundedCaptainInt,
    shouldShowCaptainTuningControls,
  },
  { CaptainContextCardRow, CaptainInfoRow },
] = await Promise.all([
  compiledImport("lib/ui/harbor-store.js"),
  compiledImport("hooks/use-harbor-store.js"),
  compiledImport("hooks/use-captain.js"),
  compiledImport("components/captain/captain-requests-banner.js"),
  compiledImport("components/captain/captain-worker-banner.js"),
  compiledImport("components/captain/captain-header-strip.js"),
  compiledImport("components/captain/captain-panel.js"),
  compiledImport("components/captain/crew-board-view.js"),
  compiledImport("components/captain/captain-settings-section.js"),
  compiledImport("components/captain/captain-context-row.js"),
]);

function makeCaptain(overrides: Partial<CaptainRecord> = {}): CaptainRecord {
  return {
    threadId: "thr_cap0001",
    scopeKind: "standalone",
    featureId: null,
    state: "active",
    statusText: "Coordinating acme-web and acme-api rollout",
    statusUpdatedAt: 1_700_000_000_000,
    maxConcurrency: 6,
    pausedReason: null,
    lastStoppedAt: null,
    breakerResetAt: null,
    promotedAt: 1_700_000_000_000,
    demotedAt: null,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeMember(
  crewThreadId: string,
  origin: "spawned" | "adopted" = "spawned",
  captainThreadId = "thr_cap0001",
): CaptainMemberRecord {
  return {
    crewThreadId,
    captainThreadId,
    origin,
    epoch: 1,
    state: "active",
    retryCount: 0,
    assignedAt: 1_700_000_000_000,
    releasedAt: null,
    updatedAt: 1_700_000_000_000,
  };
}

function makeThreadLike(
  id: string,
  projectId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    projectId,
    title: `Task ${id}`,
    titleFallback: null,
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    indicator: "none",
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    isArchived: false,
    updatedAt: 1_700_000_010_000,
    environment: { id: `env_${id}`, branchName: "feat/sample", name: null, path: null, isWorktree: true, providerId: null, workspaceDisplayKind: null },
    host: { id: "host_local", name: "local", experimental_icon: "Laptop" },
    ...overrides,
  };
}

function assertNoNestedButtons(html: string): void {
  let depth = 0;
  for (const match of html.matchAll(/<\/?button\b/gi)) {
    const tag = match[0].toLowerCase();
    if (tag === "<button") {
      depth += 1;
      assert.ok(depth <= 1, `Detected invalid nested <button> in HTML: ${html}`);
    } else {
      depth = Math.max(0, depth - 1);
    }
  }
}

describe("Harbor Captain store slice, realtime routing, and UI component kit", () => {
  it("keeps captain defaults disabled, preserves Object.is on unrelated deltas, and updates on captain scope", async () => {
    const store = createIsolatedHarborStoreForTests();
    assert.equal(store.getState().captain.settings.enabled, false);
    assert.equal(store.getState().captain.ready, false);

    const mockRpc = {
      async call(_method: string, input: { scopes?: readonly string[] }) {
        if (input.scopes?.length === 1 && input.scopes[0] === "groups") {
          return {
            groups: {
              groups: [{ id: "grp_core", name: "Core", position: 0, icon: "Folder" }],
              assignment: { proj_acme: "grp_core" },
            },
          };
        }
        return {
          captain: {
            settings: { ...DEFAULT_CAPTAIN_SETTINGS, enabled: true },
            captains: [makeCaptain()],
            members: [makeMember("thr_sample0001")],
            pendingCounts: { thr_cap0001: 2 },
            recentWakeLogs: [],
          },
        };
      },
    } as never;

    await store.refreshBootstrap(mockRpc, ["captain"]);
    const afterCaptain = store.getState();
    assert.equal(afterCaptain.captain.ready, true);
    assert.equal(afterCaptain.captain.settings.enabled, true);
    assert.equal(afterCaptain.captain.pendingCounts.thr_cap0001, 2);

    await store.refreshBootstrap(mockRpc, ["groups"]);
    const afterGroups = store.getState();
    assert.equal(Object.is(afterCaptain.captain, afterGroups.captain), true);
  });

  it("routes SIDEBAR_CHANNEL captain scope surgically without widening to full sidebar refresh", () => {
    assert.equal(SIDEBAR_ALLOWED.includes("captain"), true);
    assert.deepEqual(resolveSidebarRealtimeScopes({ scopes: ["captain"] }), ["captain"]);
    assert.deepEqual(resolveSidebarRealtimeScopes({ scopes: ["captain", "unknown"] }), ["captain"]);
    assert.deepEqual(resolveSidebarRealtimeScopes({}), [...SIDEBAR_ALLOWED]);
  });

  it("delivers queued focus targets within TTL, expires stale intents, and formats status/reasons cleanly", () => {
    captainRequestFocusBus.resetForTests();
    const seen: unknown[] = [];
    captainRequestFocusBus.focus(
      {
        captainThreadId: "thr_cap0001",
        crewThreadId: "thr_sample0001",
        interactionId: "int_001",
      },
      () => 1_000,
    );
    const unsubscribe = captainRequestFocusBus.subscribe(
      "thr_cap0001",
      (target: unknown) => {
        seen.push(target);
      },
      () => 5_000,
    );
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0], {
      captainThreadId: "thr_cap0001",
      crewThreadId: "thr_sample0001",
      interactionId: "int_001",
    });
    unsubscribe();

    // Expired unconsumed intent (>10s) must be dropped silently.
    const expiredSeen: unknown[] = [];
    captainRequestFocusBus.focus(
      {
        captainThreadId: "thr_cap0001",
        crewThreadId: "thr_sample0002",
        interactionId: "int_stale",
      },
      () => 10_000,
    );
    const unsubExpired = captainRequestFocusBus.subscribe(
      "thr_cap0001",
      (target: unknown) => {
        expiredSeen.push(target);
      },
      () => 21_000,
    );
    assert.equal(expiredSeen.length, 0);
    unsubExpired();

    assert.equal(truncateCaptainStatus("short", 35), "short");
    assert.equal(truncateCaptainStatus("a".repeat(40), 35)?.length, 35);
    assert.match(formatCaptainPausedReason("user_stopped"), /Stopped by you/i);
    assert.match(formatCaptainPausedReason("breaker_tripped"), /loop/i);
  });

  it("enforces Escape-never-denies and renders approval, user_question, and unsupported requests", () => {
    let folded = 0;
    assert.equal(handleCaptainRequestKeyDown("Escape", { onFold: () => { folded += 1; } }), true);
    assert.equal(folded, 1);
    assert.equal(handleCaptainRequestKeyDown("Enter", { onFold: () => { folded += 1; } }), false);
    assert.equal(folded, 1);

    const approvalItem: CaptainPendingInteractionSummary = {
      interactionId: "int_ap1",
      crewThreadId: "thr_sample0001",
      crewTitle: "acme-web build",
      kind: "approval",
      createdAt: 1_700_000_000_000,
      reason: "Needs permission to run test suite",
      command: "npm test",
      subjectKind: "command",
      availableDecisions: ["allow_once", "deny"],
      questions: [],
      unsupportedReason: null,
    };
    const approvalHtml = renderToStaticMarkup(
      createElement(CaptainRequestsBannerView, {
        items: [approvalItem],
        activeIndex: 0,
        folded: false,
        busyId: null,
        error: null,
        projectNameOf: () => "acme-web",
        crewTitleOf: () => "acme-web build",
        onChangeIndex: () => {},
        onToggleFold: () => {},
        onFold: () => {},
        onOpenCrew: () => {},
        onResolveApproval: () => {},
        onResolveQuestion: () => {},
      }),
    );
    assert.match(approvalHtml, /Esc folds card only/);
    assert.match(approvalHtml, /Allow once/);
    assert.match(approvalHtml, /Deny/);
    assert.equal(approvalHtml.includes("Allow for session"), false);
    assert.equal(approvalHtml.includes("<pre"), false);

    const questionItem: CaptainPendingInteractionSummary = {
      interactionId: "int_q1",
      crewThreadId: "thr_sample0002",
      crewTitle: "acme-api schema",
      kind: "user_question",
      createdAt: 1_700_000_000_001,
      reason: null,
      command: null,
      subjectKind: null,
      availableDecisions: [],
      questions: [
        {
          id: "q_env",
          prompt: "Target environment?",
          allowFreeText: true,
          multiSelect: true,
          required: true,
          options: [
            { label: "Staging", value: "staging" },
            { label: "Sandbox", value: "sandbox" },
          ],
        },
      ],
      unsupportedReason: null,
    };
    assert.equal(canSubmitUserQuestionAnswers(questionItem.questions, {}), false);
    assert.equal(
      canSubmitUserQuestionAnswers(questionItem.questions, {
        q_env: { selected: [], freeText: "preview-1" },
      }),
      true,
    );
    assert.deepEqual(
      buildUserQuestionResolution(questionItem.questions, {
        q_env: { selected: ["staging"], freeText: "preview-1" },
      }),
      {
        kind: "user_question",
        answers: { q_env: { selected: ["staging"], freeText: "preview-1" } },
      },
    );
    const questionHtml = renderToStaticMarkup(
      createElement(CaptainRequestsBannerView, {
        items: [questionItem],
        activeIndex: 0,
        folded: false,
        busyId: null,
        error: null,
        projectNameOf: () => "acme-api",
        crewTitleOf: () => "acme-api schema",
        onChangeIndex: () => {},
        onToggleFold: () => {},
        onFold: () => {},
        onOpenCrew: () => {},
        onResolveApproval: () => {},
        onResolveQuestion: () => {},
      }),
    );
    assert.match(questionHtml, /Target environment\?/);
    assert.match(questionHtml, /role="checkbox"/);
    assert.match(questionHtml, /data-bb-input=""/);
    assertNoNestedButtons(questionHtml);

    // Out-of-order reload & thread-switch race guard.
    assert.equal(
      isCaptainReloadCommitAllowed({
        requestSeq: 2,
        currentSeq: 2,
        requestCaptainId: "thr_cap0001",
        activeCaptainId: "thr_cap0001",
      }),
      true,
    );
    assert.equal(
      isCaptainReloadCommitAllowed({
        requestSeq: 1,
        currentSeq: 2,
        requestCaptainId: "thr_cap0001",
        activeCaptainId: "thr_cap0001",
      }),
      false,
    );
    assert.equal(
      isCaptainReloadCommitAllowed({
        requestSeq: 2,
        currentSeq: 2,
        requestCaptainId: "thr_cap0001",
        activeCaptainId: "thr_cap0002",
      }),
      false,
    );

    // Initial load failure with empty items renders a recovery strip with Retry.
    const emptyErrorHtml = renderToStaticMarkup(
      createElement(CaptainRequestsBannerView, {
        items: [],
        activeIndex: 0,
        folded: false,
        busyId: null,
        error: "RPC timeout loading crew requests",
        projectNameOf: () => null,
        crewTitleOf: () => "Crew thread",
        onChangeIndex: () => {},
        onToggleFold: () => {},
        onFold: () => {},
        onRetry: () => {},
        onOpenCrew: () => {},
        onResolveApproval: () => {},
        onResolveQuestion: () => {},
      }),
    );
    assert.match(emptyErrorHtml, /still running/i);
    assert.match(emptyErrorHtml, /RPC timeout loading crew requests/);
    assert.match(emptyErrorHtml, /Retry/);

    // Composer gate wrappers key lazy banners by threadId to isolate state across switches.
    const bannersSrc = readFileSync(
      path.join(pluginRoot, "components/captain/captain-composer-banners.tsx"),
      "utf8",
    );
    assert.match(bannersSrc, /<LazyCaptainRequestsBanner key=\{threadId\}/);
    assert.match(bannersSrc, /<LazyCaptainWorkerBanner key=\{threadId\}/);

    const unsupportedItem: CaptainPendingInteractionSummary = {
      interactionId: "int_u1",
      crewThreadId: "thr_sample0003",
      crewTitle: "acme-sdk release",
      kind: "unsupported",
      createdAt: 1_700_000_000_002,
      reason: null,
      command: null,
      subjectKind: "plugin",
      availableDecisions: [],
      questions: [],
      unsupportedReason: "Plugin interactions must be opened in the crew thread.",
    };
    const unsupportedHtml = renderToStaticMarkup(
      createElement(CaptainRequestsBannerView, {
        items: [unsupportedItem],
        activeIndex: 0,
        folded: false,
        busyId: null,
        error: null,
        projectNameOf: () => "acme-sdk",
        crewTitleOf: () => "acme-sdk release",
        onChangeIndex: () => {},
        onToggleFold: () => {},
        onFold: () => {},
        onOpenCrew: () => {},
        onResolveApproval: () => {},
        onResolveQuestion: () => {},
      }),
    );
    assert.match(unsupportedHtml, /Open in split/);
  });

  it("classifies, orders, filters, and auto-collapses CrewBoardView groups accurately", () => {
    assert.deepEqual(CREW_GROUP_ORDER, [
      "needsYou",
      "failed",
      "working",
      "waiting",
      "done",
      "stopped",
    ]);
    assert.equal(GROUP_PREVIEW, 8);

    const members = [
      makeMember("thr_needs", "spawned"),
      makeMember("thr_fail", "adopted"),
      makeMember("thr_work", "spawned"),
      makeMember("thr_wait", "adopted"),
      makeMember("thr_done", "spawned"),
      makeMember("thr_stop", "adopted"),
      makeMember("thr_extra1", "spawned"),
      makeMember("thr_extra2", "spawned"),
    ];
    const threadsById = new Map([
      ["thr_needs", makeThreadLike("thr_needs", "proj_web", { hasPendingInteraction: true })],
      ["thr_fail", makeThreadLike("thr_fail", "proj_api", { indicator: "unread-error" })],
      ["thr_work", makeThreadLike("thr_work", "proj_web", { status: "active" })],
      ["thr_wait", makeThreadLike("thr_wait", "proj_sdk", { queuedWork: "waiting" })],
      ["thr_done", makeThreadLike("thr_done", "proj_web", { isArchived: true })],
      ["thr_stop", makeThreadLike("thr_stop", "proj_api", { status: "idle" })],
      ["thr_extra1", makeThreadLike("thr_extra1", "proj_web", { status: "idle" })],
      ["thr_extra2", makeThreadLike("thr_extra2", "proj_web", { status: "idle" })],
    ]);
    const projectNames = new Map([
      ["proj_web", "acme-web"],
      ["proj_api", "acme-api"],
      ["proj_sdk", "acme-sdk"],
    ]);

    assert.equal(
      classifyCrewMemberGroup({
        thread: makeThreadLike("thr_off", "proj_sdk"),
        isOfflineHost: true,
      }),
      "waiting",
    );

    const board = buildCrewBoardGroups({
      members,
      threadsById,
      projectNames,
      now: 1_700_000_020_000,
    });
    assert.equal(board.totalCount, 8);
    assert.equal(board.distinctProjects, 3);
    assert.equal(board.showSearch, true);
    assert.equal(board.hasLiveWork, true);
    assert.deepEqual(
      board.groups.map((g: { id: string }) => g.id),
      ["needsYou", "failed", "working", "waiting", "done", "stopped"],
    );
    const byId = new Map(board.groups.map((g: { id: string; defaultCollapsed: boolean }) => [g.id, g]));
    assert.equal((byId.get("needsYou") as { defaultCollapsed: boolean }).defaultCollapsed, false);
    assert.equal((byId.get("failed") as { defaultCollapsed: boolean }).defaultCollapsed, true);
    assert.equal((byId.get("done") as { defaultCollapsed: boolean }).defaultCollapsed, true);
    assert.equal((byId.get("stopped") as { defaultCollapsed: boolean }).defaultCollapsed, true);

    const filtered = buildCrewBoardGroups({
      members,
      threadsById,
      projectNames,
      query: "acme-api",
      now: 1_700_000_020_000,
    });
    assert.equal(filtered.filteredCount, 2);
  });

  it("renders CaptainHeaderStrip 4-step paused recovery, WorkerBanner origin copy, and Settings zero-config baseline", () => {
    const pausedHtml = renderToStaticMarkup(
      createElement(CaptainHeaderStripView, {
        captain: makeCaptain({ state: "paused", pausedReason: "breaker_tripped" }),
        captainTitle: "Release Captain",
        memberCount: 3,
        busyAction: null,
        wakeLogs: [],
        wakeLogsOpen: false,
        wakeLogsLoading: false,
        wakeLogsError: null,
        onToggleWakeLogs: () => {},
        onHandoff: () => {},
        onStopAll: () => {},
        onResume: () => {},
      }),
    );
    assert.match(pausedHtml, /untouched/i);
    assert.match(pausedHtml, /feedback loop/i);
    assert.match(pausedHtml, /Resume/);
    assert.match(pausedHtml, /Wake history/);

    const adoptedWorkerHtml = renderToStaticMarkup(
      createElement(CaptainWorkerBannerView, {
        captainTitle: "Release Captain",
        origin: "adopted",
        busy: false,
        onRelease: () => {},
        onGoToCaptain: () => {},
      }),
    );
    assert.match(adoptedWorkerHtml, /Adopted · original parent kept/);
    assert.match(adoptedWorkerHtml, /Release/);
    assert.match(adoptedWorkerHtml, /Go to Captain/);

    const disabledSettings: CaptainSettings = { ...DEFAULT_CAPTAIN_SETTINGS, enabled: false };
    assert.equal(shouldShowCaptainTuningControls(disabledSettings), false);
    const offHtml = renderToStaticMarkup(
      createElement(CaptainSettingsSectionView, {
        settings: disabledSettings,
        agentTier: "read-only",
        busy: false,
        error: null,
        onPatch: async () => true,
      }),
    );
    assert.match(offHtml, /zero Captain subscriptions/i);
    assert.match(offHtml, /Read-only/i);
    assert.equal(offHtml.includes("Max concurrent crew"), false);

    const enabledSettings: CaptainSettings = { ...DEFAULT_CAPTAIN_SETTINGS, enabled: true };
    assert.equal(shouldShowCaptainTuningControls(enabledSettings), true);
    const onHtml = renderToStaticMarkup(
      createElement(CaptainSettingsSectionView, {
        settings: enabledSettings,
        agentTier: "full",
        busy: false,
        error: null,
        onPatch: async () => true,
      }),
    );
    assert.match(onHtml, /Coalesced/);
    assert.match(onHtml, /Manual/);
    assert.match(onHtml, /Max concurrent crew/);
    assert.equal(parseBoundedCaptainInt("99", 6, 1, 20), 20);
    assert.equal(parseBoundedCaptainInt("abc", 6, 1, 20), 6);
    assert.equal(parseBoundedCaptainInt("1e3", 6, 1, 20), 6);
    assert.equal(parseBoundedCaptainInt("3.7", 6, 1, 20), 6);
    assert.equal(parseBoundedCaptainInt("12ms", 6, 1, 20), 6);
    assert.equal(parseBoundedCaptainInt("-1", 6, 1, 20), 6);

    // Standalone lists all projects; Feature resolves normalized container path,
    // exposes Feature root + writable members with `directory`, excludes `ref`.
    const allProjects = [
      { id: "proj_web", name: "acme-web" },
      { id: "proj_api", name: "acme-api" },
    ];
    assert.deepEqual(
      resolveCaptainDispatchTargets({
        captain: { scopeKind: "standalone", featureId: null },
        projects: allProjects,
        features: [],
        homeProjects: {},
        featureMembers: [],
      }),
      [
        { key: "project:proj_web", label: "acme-web", projectId: "proj_web", directory: undefined },
        { key: "project:proj_api", label: "acme-api", projectId: "proj_api", directory: undefined },
      ],
    );

    const featureTargets = resolveCaptainDispatchTargets({
      captain: { scopeKind: "feature", featureId: "feat_1" },
      projects: allProjects,
      features: [
        {
          id: "feat_1",
          rootPath: "/repos/features/checkout-flow/",
          draftRootPath: null,
        },
      ],
      homeProjects: { "/repos/features": "proj_features" },
      featureMembers: [
        { featureId: "feat_1", role: "worktree", directory: "acme-web" },
        { featureId: "feat_1", role: "ref", directory: "acme-ref" },
        { featureId: "feat_other", role: "worktree", directory: "other-app" },
      ],
    });
    assert.deepEqual(featureTargets, [
      {
        key: "feature-root",
        label: "All repos (Feature root)",
        projectId: "proj_features",
        directory: undefined,
      },
      {
        key: "dir:acme-web",
        label: "acme-web",
        projectId: "proj_features",
        directory: "acme-web",
      },
    ]);

    // Draft fallback resolves homeProjectId via draftRootPath container.
    assert.deepEqual(
      resolveCaptainDispatchTargets({
        captain: { scopeKind: "feature", featureId: "feat_draft" },
        projects: allProjects,
        features: [
          {
            id: "feat_draft",
            rootPath: null,
            draftRootPath: "/repos/drafts/checkout-draft",
          },
        ],
        homeProjects: { "/repos/drafts": "proj_features" },
        featureMembers: [],
      }),
      [
        {
          key: "feature-root",
          label: "All repos (Feature root)",
          projectId: "proj_features",
          directory: undefined,
        },
      ],
    );

    // When rootPath exists before client homeProjects hydrates, omit projectId
    // so server resolves homeProjectId instead of locking the picker.
    assert.deepEqual(
      resolveCaptainDispatchTargets({
        captain: { scopeKind: "feature", featureId: "feat_1" },
        projects: allProjects,
        features: [{ id: "feat_1", rootPath: "/repos/features/checkout-flow", draftRootPath: null }],
        homeProjects: {},
        featureMembers: [{ featureId: "feat_1", role: "worktree", directory: "acme-web" }],
      }),
      [
        {
          key: "feature-root",
          label: "All repos (Feature root)",
          projectId: undefined,
          directory: undefined,
        },
        {
          key: "dir:acme-web",
          label: "acme-web",
          projectId: undefined,
          directory: "acme-web",
        },
      ],
    );

    assert.deepEqual(
      resolveCaptainDispatchTargets({
        captain: { scopeKind: "feature", featureId: "feat_missing" },
        projects: allProjects,
        features: [],
        homeProjects: {},
        featureMembers: [],
      }),
      [],
    );
    assert.deepEqual(
      resolveCaptainDispatchTargets({
        captain: { scopeKind: "feature", featureId: "feat_empty" },
        projects: allProjects,
        features: [{ id: "feat_empty", rootPath: null, draftRootPath: null }],
        homeProjects: {},
        featureMembers: [],
      }),
      [],
    );
    assert.equal(
      resolveEffectiveDispatchTarget("dir:deleted", featureTargets)?.key,
      "feature-root",
    );
    assert.equal(
      resolveEffectiveDispatchTarget("dir:acme-web", featureTargets)?.directory,
      "acme-web",
    );
    assert.equal(resolveEffectiveDispatchTarget("dir:acme-web", []), undefined);

    const globalStore = getHarborStore();
    const prevCaptain = globalStore.getState().captain;
    try {
      globalStore.setState((prev: Record<string, unknown>) => ({
        ...prev,
        captain: {
          settings: disabledSettings,
          captains: [makeCaptain()],
          members: [],
          pendingCounts: {},
          recentWakeLogs: [],
          ready: true,
        },
      }));
      const ctxHtml = renderToStaticMarkup(
        createElement(CaptainContextCardRow, { threadId: "thr_cap0001", environment: null }),
      );
      const infoHtml = renderToStaticMarkup(
        createElement(CaptainInfoRow, { threadId: "thr_cap0001", environment: null }),
      );
      assert.equal(ctxHtml, "");
      assert.equal(infoHtml, "");
    } finally {
      globalStore.setState((prev: Record<string, unknown>) => ({
        ...prev,
        captain: prevCaptain,
      }));
    }
  });
});
