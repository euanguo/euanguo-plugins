import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  emptyPlanSnapshot,
  emptyThreadTelemetrySnapshot,
  isNativeSubagentActive,
  isNativeSubagentKilled,
  telemetryRpcContract,
} from "../lib/telemetry-contract.ts";
import { swarmRpcContract } from "../lib/swarm-contract.ts";
import {
  swarmClientRpcContract,
  telemetryClientRpcContract,
} from "../components/ui-rpc-contracts.ts";
import {
  alignMilestonesToOutline,
  buildSidebarBadgePills,
  countActiveBackgroundItems,
  formatCacheRate,
  formatCompactNumber,
  formatPlanCardHeader,
  formatShortModelName,
  formatToolCallForTimeline,
} from "../lib/telemetry-format.ts";
import { ARTIFACTS_TAB_REF } from "../components/ui-telemetry-hooks.ts";

test("telemetry-format formats numbers, models, plans, tool cards, sidebar pills, and rail alignments cleanly", () => {
  assert.equal(formatCompactNumber(12500), "12.5k");
  assert.equal(formatCompactNumber(1500000), "1.5M");
  assert.equal(formatCacheRate(0.842), "84.2%");
  assert.equal(formatShortModelName("gemini-3-flash"), "flash");

  const plan = emptyPlanSnapshot();
  plan.total = 4;
  plan.doneCount = 3;
  plan.inProgressCount = 1;
  plan.activeStepTitle = "Verify tests";
  assert.equal(formatPlanCardHeader(plan, true).isActive, true);
  assert.match(formatPlanCardHeader(plan, true).title, /3\/4 · Verify tests/);

  const bbTool = formatToolCallForTimeline(
    "bbtools_thread_wait",
    { arguments: { threadId: "thr_abc12345" }, output: "Timed out waiting for thr_abc12345" },
    "completed",
  );
  assert.equal(bbTool?.kind, "bbThread");
  assert.equal(bbTool?.isWaitTimeout, true);
  assert.deepEqual(bbTool?.targetThreadIds, ["thr_abc12345"]);

  const sched = formatToolCallForTimeline(
    "schedule",
    { arguments: { CronExpression: "*/5 * * * *", Prompt: "Check status" } },
    "completed",
  );
  assert.equal(sched?.kind, "schedule");
  assert.match(sched?.scheduleKind ?? "", /Cron/);

  const pills = buildSidebarBadgePills({
    threadId: "thr_1",
    planDone: 2,
    planTotal: 5,
    planActive: true,
    planFailed: 0,
    activeBgCount: 2,
    activeRetryAttempt: 1,
    cacheHitRate: 0.9,
    pendingFeedback: true,
  });
  assert.equal(pills.length, 2);
  assert.equal(pills[0].text, "Retry #1");
  assert.equal(pills[1].text, "2/5");

  const aligned = alignMilestonesToOutline(
    [
      { id: "m1", kind: "plan", title: "Plan ready", detail: null, seq: 15, createdAt: null, turnId: null },
      { id: "m2", kind: "plan", title: "Plan ready", detail: null, seq: 18, createdAt: null, turnId: null },
    ],
    [{ id: "u1", messageSeq: 12 }],
    [{ id: "a1", messageSeq: 25 }],
  );
  assert.equal(aligned.length, 1);
  assert.equal(aligned[0].messageSeq, 12);

  assert.equal(
    ARTIFACTS_TAB_REF.experimental_target.validate({ section: "artifacts", selectArtifact: "__plan__" }),
    true,
  );
  assert.equal(
    ARTIFACTS_TAB_REF.experimental_target.validate({ section: "invalid" }),
    false,
  );
  const snap = emptyThreadTelemetrySnapshot("thr_x", "antigravity-pro");
  snap.subagents = [
    {
      conversationId: "s_idle",
      typeName: "self",
      role: "Standby Subagent",
      state: "SUBAGENT_STATE_ALIVE",
      spawnStepIndex: 1,
      title: null,
      stepCount: 25,
      workspaceUris: [],
      notFullyIdle: false,
      killed: false,
    },
    {
      conversationId: "s_active",
      typeName: "research",
      role: "Running Subagent",
      state: "SUBAGENT_STATE_ALIVE",
      spawnStepIndex: 2,
      title: null,
      stepCount: 3,
      workspaceUris: [],
      notFullyIdle: true,
      killed: false,
    },
    {
      conversationId: "s_killed",
      typeName: "self",
      role: "Killed Subagent",
      state: "SUBAGENT_STATE_KILLED",
      spawnStepIndex: 3,
      title: null,
      stepCount: 9,
      workspaceUris: [],
      notFullyIdle: false,
      killed: false,
    },
  ];
  assert.equal(isNativeSubagentActive(snap.subagents[0]), false);
  assert.equal(isNativeSubagentActive(snap.subagents[1]), true);
  assert.equal(isNativeSubagentKilled(snap.subagents[2]), true);
  assert.equal(countActiveBackgroundItems(snap).activeSubagents, 1);
  assert.ok(snap.updatedAt > 0);
});

test("compiled dist/app.js registers all P0/P1/P2 BB plugin slots cleanly", async (t) => {
  const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  if (!fs.existsSync(path.join(pluginRoot, "dist", "app.js"))) {
    t.skip("dist/app.js not built (run `bb plugin build .` locally)");
    return;
  }
  const prevRuntime = globalThis.__bbPluginRuntime;
  t.after(() => {
    globalThis.__bbPluginRuntime = prevRuntime;
  });

  const noopComponent = () => null;
  const noopHook = () => ({});
  const captured = {
    contentScripts: [],
    composerCustomizations: [],
    appOverlays: [],
    tabs: [],
    timelineRenderers: [],
    threadInfoRows: [],
    threadContextCardRows: [],
    threadContextSegments: [],
    threadRowMetadata: [],
    messageMetadata: [],
    threadRails: [],
  };

  globalThis.__bbPluginRuntime = {
    react: {
      default: {},
      Children: { count: () => 0, toArray: () => [], map: () => [] },
      Component: class {},
      Fragment: Symbol("Fragment"),
      cloneElement: noopComponent,
      createContext: (def) => ({ Provider: noopComponent, Consumer: noopComponent, _currentValue: def }),
      createElement: noopComponent,
      forwardRef: (fn) => fn,
      isValidElement: () => false,
      memo: (c) => c,
      useCallback: (fn) => fn,
      useContext: () => ({}),
      useEffect: () => {},
      useId: () => "id",
      useLayoutEffect: () => {},
      useMemo: (fn) => fn(),
      useReducer: (_r, init) => [init, () => {}],
      useRef: (init) => ({ current: init }),
      useState: (init) => [init, () => {}],
    },
    reactDom: {
      flushSync: (fn) => fn?.(),
      createPortal: () => null,
    },
    jsxRuntime: {
      jsx: noopComponent,
      jsxs: noopComponent,
      Fragment: Symbol("Fragment"),
    },
    classVarianceAuthority: {
      cva: () => () => "",
    },
    clsx: {
      clsx: (...args) => args.filter(Boolean).join(" "),
    },
    tailwindMerge: {
      twMerge: (...args) => args.filter(Boolean).join(" "),
    },
    radixTooltip: {
      Provider: noopComponent,
      Root: noopComponent,
      Trigger: noopComponent,
      Content: noopComponent,
      Portal: noopComponent,
    },
    pluginSdkApp: {
      default: {},
      Markdown: noopComponent,
      experimental_CollapsibleStackCard: noopComponent,
      experimental_DetailRow: noopComponent,
      experimental_Icon: noopComponent,
      experimental_ImageLightbox: noopComponent,
      experimental_SourceCode: noopComponent,
      experimental_ThreadContextCardRow: noopComponent,
      experimental_lazy: (loader) => loader,
      experimental_useAppPanel: noopHook,
      experimental_useConversationOutline: noopHook,
      experimental_useFixedTabTarget: noopHook,
      experimental_useRpcKeyedQuery: noopHook,
      experimental_useRpcQuery: noopHook,
      experimental_useSidebarThreads: noopHook,
      experimental_useTabVisible: () => true,
      experimental_useThread: noopHook,
      experimental_useTimelineViewport: noopHook,
      useBbNavigate: noopHook,
      useComposer: noopHook,
      useRealtimeConnectionState: () => "connected",
      useRpc: noopHook,
      useSettings: noopHook,
      definePluginApp(setup) {
        return { setup };
      },
    },
  };

  const mod = await import(`../dist/app.js?test=${Date.now()}`);
  const appDef = mod.default;
  appDef.setup({
    contentScripts: { register: (reg) => captured.contentScripts.push(reg) },
    composer: { customize: (reg) => captured.composerCustomizations.push(reg) },
    slots: {
      experimental_appOverlay: (reg) => captured.appOverlays.push(reg),
      experimental_tab: (reg) => captured.tabs.push(reg),
      experimental_timelineRenderer: (reg) => captured.timelineRenderers.push(reg),
      experimental_threadInfoRow: (reg) => captured.threadInfoRows.push(reg),
      experimental_threadContextCardRow: (reg) => captured.threadContextCardRows.push(reg),
      experimental_threadContextSegment: (reg) => captured.threadContextSegments.push(reg),
      experimental_threadRowMetadata: (reg) => captured.threadRowMetadata.push(reg),
      experimental_messageMetadata: (reg) => captured.messageMetadata.push(reg),
      experimental_threadRail: (reg) => captured.threadRails.push(reg),
    },
  });

  assert.ok(captured.appOverlays.some((item) => item.id === "error-status-sync"));
  assert.ok(captured.contentScripts.some((item) => item.id === "error-status"));
  assert.ok(captured.composerCustomizations.some((item) => item.id === "antigravity-plan"));
  assert.ok(captured.tabs.some((tab) => tab.id === "swarm"));
  const artifactsTab = captured.tabs.find((tab) => tab.id === "artifacts");
  assert.ok(artifactsTab);
  assert.equal(artifactsTab.availability, "fixed");
  assert.ok(artifactsTab.experimental_target);
  assert.ok(captured.timelineRenderers.some((item) => item.kind === "tool"));
  assert.ok(captured.threadInfoRows.some((item) => item.id === "antigravity-telemetry"));
  assert.ok(captured.threadContextCardRows.some((item) => item.id === "antigravity-telemetry"));
  assert.ok(captured.threadContextSegments.some((item) => item.id === "swarm"));
  assert.ok(captured.threadContextSegments.some((item) => item.id === "antigravity-attention"));
  assert.ok(captured.threadContextSegments.some((item) => item.id === "antigravity-runtime"));
  assert.ok(captured.threadRowMetadata.some((item) => item.id === "antigravity-telemetry"));
  assert.ok(captured.messageMetadata.some((item) => item.id === "antigravity-telemetry"));
  assert.ok(captured.threadRails.some((item) => item.id === "antigravity-milestones"));
});

test("client RPC contracts match server contracts and keep zod out of compiled browser bundles", async () => {
  assert.deepEqual(
    Object.keys(swarmClientRpcContract).sort(),
    Object.keys(swarmRpcContract).sort(),
  );
  assert.deepEqual(
    Object.keys(telemetryClientRpcContract).sort(),
    Object.keys(telemetryRpcContract).sort(),
  );

  const validThread = await telemetryClientRpcContract.getThreadTelemetry.input["~standard"].validate({
    threadId: "thr_example",
  });
  assert.deepEqual(validThread, { value: { threadId: "thr_example" } });
  const invalidThread = await telemetryClientRpcContract.getThreadTelemetry.input["~standard"].validate({
    threadId: "",
  });
  assert.ok("issues" in invalidThread && invalidThread.issues.length > 0);
  assert.deepEqual(
    swarmClientRpcContract.getSwarmBoard.tags({ threadId: "thr_example" }),
    swarmRpcContract.getSwarmBoard.tags({ threadId: "thr_example" }),
  );
  assert.deepEqual(
    telemetryClientRpcContract.listThreadsBadgeTelemetry.keyTags("thr_example"),
    telemetryRpcContract.listThreadsBadgeTelemetry.keyTags("thr_example"),
  );

  const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const distDir = path.join(pluginRoot, "dist");
  const metaPath = path.join(distDir, "app.meta.json");
  if (!fs.existsSync(metaPath)) return;
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const browserFiles = ["app.js", ...(meta.chunks ?? [])];
  for (const rel of browserFiles) {
    const content = fs.readFileSync(path.join(distDir, rel), "utf8");
    assert.equal(
      /ZodError|zod\/v4/.test(content),
      false,
      `Unexpected zod runtime bundle leaked into ${rel}`,
    );
  }
});
