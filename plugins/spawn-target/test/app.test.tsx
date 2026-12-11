// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadPluginApp,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { CompactViewportOverrideProvider } from "@bb-ui/hooks/use-compact-viewport";
import type {
  CatalogProviderEntry,
  SpawnTargetStateSnapshot,
} from "../lib/target-spec.ts";

const TEST_PROVIDERS: CatalogProviderEntry[] = [
  {
    id: "codex",
    displayName: "Codex",
    available: true,
    supportsServiceTier: true,
    fallbackReasoningLevels: [{ id: "high" }],
    fallbackServiceTiers: [{ id: "default" }, { id: "fast" }],
    modelLoadError: null,
    models: [
      {
        id: "auto/gpt-6.1-sol",
        model: "auto/gpt-6.1-sol",
        displayName: "GPT-6.1 Sol",
        description: "Primary coding",
        isDefault: true,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [
          { id: "medium" },
          { id: "high" },
          { id: "xhigh" },
        ],
        supportedServiceTiers: [{ id: "default" }, { id: "fast" }],
      },
    ],
  },
  {
    id: "antigravity-pro",
    displayName: "Antigravity Pro",
    available: true,
    supportsServiceTier: false,
    fallbackReasoningLevels: [{ id: "high" }],
    fallbackServiceTiers: [],
    modelLoadError: null,
    models: [
      {
        id: "gemini-4-neon",
        model: "gemini-4-neon",
        displayName: "Gemini 4 Neon",
        description: "Review",
        isDefault: true,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [{ id: "high" }, { id: "xhigh" }],
        supportedServiceTiers: [],
      },
    ],
  },
];

describe("spawn-target frontend app", () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
    cleanup();
  });

  it("registers command, composer popup, action, plusMenu, icon, and settings section", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    expect(app.composerCommands.map((c) => c.id)).toContain(
      "open-spawn-picker",
    );
    expect(app.composerCommands[0]?.scopes).toContain("threads");
    expect(app.composerCustomizations[0]?.scopes).toContain("threads");
    expect(app.composerCustomizations[0]?.experimental_popups?.[0]?.id).toBe(
      "spawn-target-picker",
    );
    expect(app.composerCustomizations[0]?.plusMenu?.[0]?.id).toBe(
      "open-spawn-target-picker",
    );
    expect(app.settingsSections[0]?.id).toBe("spawn-target-settings");
  });

  it("resolves catalog scope cleanly in multi-thread FollowUpComposer ('threads' scope)", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    const popupReg = app.composerCustomizations[0]!.experimental_popups![0]!;
    const catalogCalls: Array<Record<string, unknown>> = [];

    const slot = renderSlot(
      { component: popupReg.component },
      {},
      {
        pluginId: "spawn-target",
        context: { projectId: "proj_acme", threadId: "thr_a" },
        composer: {
          scope: {
            kind: "threads",
            threadIds: ["thr_a", "thr_b"],
            projectId: "proj_acme",
            environmentId: "env_shared",
          },
          selection: { providerId: "codex" },
        },
        rpc: {
          state_get: async () => ({
            presets: [],
            recents: [],
            settings: {
              mentionTrigger: "!",
              enableSpawnTool: true,
              defaultToolPermissionMode: "inherit",
              enforceStrictChildSpawn: true,
            },
          }),
          catalog_get: async (args: unknown) => {
            catalogCalls.push(args as Record<string, unknown>);
            return {
              providers: TEST_PROVIDERS,
              fetchedAt: "2026-01-01T00:00:00.000Z",
              scopeKey: "env:env_shared",
            };
          },
        },
      },
    );

    await waitFor(() => {
      expect(catalogCalls.length).toBeGreaterThan(0);
    });
    expect(catalogCalls[0]).toEqual({
      threadId: "thr_a",
      projectId: "proj_acme",
      environmentId: "env_shared",
      forceRefresh: false,
    });
    slot.lifecycle.unmount();
  });

  it("supports cascade selection, cross-provider search, continuous insert, and IME safety", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    const popupReg = app.composerCustomizations[0]!.experimental_popups![0]!;

    const state: SpawnTargetStateSnapshot = {
      presets: [
        {
          id: "stp_sol",
          alias: "sol",
          spec: {
            providerId: "codex",
            model: "auto/gpt-6.1-sol",
            reasoningLevel: "xhigh",
          },
          pinnedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      recents: [],
      settings: {
        mentionTrigger: "!",
        enableSpawnTool: true,
        defaultToolPermissionMode: "inherit",
        enforceStrictChildSpawn: true,
      },
    };

    const slot = renderSlot(
      { component: popupReg.component },
      {},
      {
        pluginId: "spawn-target",
        context: { projectId: "proj_acme", threadId: "thr_1" },
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_1",
            projectId: "proj_acme",
            environmentId: "env_main",
          },
          selection: {
            providerId: "codex",
          },
        },
        providers: {
          status: "ready",
          providers: TEST_PROVIDERS.map((p) => ({
            id: p.id,
            pluginId: p.id,
            displayName: p.displayName,
            available: p.available,
            capabilities: {
              modelCatalogScope: "workspace" as const,
              permissionModes: ["auto", "full"] as Array<
                "accept-edits" | "auto" | "full"
              >,
              supportsFork: true,
              supportsNativeUserQuestion: false,
              supportsServiceTier: p.supportsServiceTier,
              supportsSessionRewind: false,
              supportsThreadArchive: true,
              supportsThreadRename: true,
            },
            completedTurnDisplay: "collapse" as const,
            composerActions: [],
            logoUrl: null,
            maintenance: { health: false, installation: false, usage: false },
          })),
        },
        rpc: {
          state_get: async () => state,
          catalog_get: async () => ({
            providers: TEST_PROVIDERS,
            fetchedAt: "2026-01-01T00:00:00.000Z",
            scopeKey: "env:env_main",
          }),
          record_recent: async (input: unknown) => {
            const { spec } = input as {
              spec: SpawnTargetStateSnapshot["presets"][number]["spec"];
            };
            state.recents = [
              { spec, usedAt: "2026-01-01T00:01:00.000Z", count: 1 },
            ];
            return { recents: state.recents };
          },
          preset_toggle: async () => ({ presets: state.presets, pinned: true }),
        },
      },
    );

    await waitFor(() => {
      expect(screen.getByText("GPT-6.1 Sol")).toBeTruthy();
    });

    const searchInput = screen.getByLabelText("搜索供应商、模型和思考强度");

    // IME composition Enter must not insert or close prematurely.
    fireEvent.keyDown(searchInput, {
      key: "Enter",
      keyCode: 229,
      isComposing: true,
    });
    expect(slot.inspection.composer.draft.mentions).toHaveLength(0);

    // Search cross-provider for agy neon xhigh
    fireEvent.change(searchInput, { target: { value: "agy neon xh" } });
    await waitFor(() => {
      expect(screen.getByText("Gemini 4 Neon")).toBeTruthy();
    });

    // Continuous insert button inserts first pill without closing
    const contBtn = screen.getByRole("button", { name: "连插 (+)" });
    fireEvent.click(contBtn);

    await waitFor(() => {
      expect(slot.inspection.composer.draft.mentions).toHaveLength(1);
      expect(slot.inspection.composer.draft.mentions[0]).toMatchObject({
        kind: "plugin",
        provider: "target",
        label: "antigravity-pro · gemini-4-neon · xhigh",
      });
    });

    // Clear search and insert a second pill via Enter
    fireEvent.change(searchInput, { target: { value: "" } });
    await waitFor(() => {
      expect(screen.getByText("Codex")).toBeTruthy();
    });
    fireEvent.click(screen.getByText("Codex"));
    fireEvent.keyDown(searchInput, { key: "Enter" });

    await waitFor(() => {
      expect(slot.inspection.composer.draft.mentions).toHaveLength(2);
      expect(slot.inspection.composer.draft.mentions[1]).toMatchObject({
        kind: "plugin",
        provider: "target",
        label: "codex · gpt-6.1-sol · high",
      });
    });

    slot.lifecycle.unmount();
  });

  it("renders settings section and deletes pinned presets cleanly", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    const settingsReg = app.settingsSections[0]!;
    let presets = [
      {
        id: "stp_1",
        alias: "sol",
        label: "Refactor",
        spec: {
          providerId: "codex",
          model: "auto/gpt-6.1-sol",
          reasoningLevel: "xhigh",
        },
        pinnedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const slot = renderSlot(
      { component: settingsReg.component },
      {},
      {
        pluginId: "spawn-target",
        providers: { status: "ready", providers: [] },
        rpc: {
          state_get: async () => ({
            presets,
            recents: [],
            settings: {
              mentionTrigger: "!",
              enableSpawnTool: true,
              defaultToolPermissionMode: "inherit",
              enforceStrictChildSpawn: true,
            },
          }),
          catalog_get: async () => ({
            providers: TEST_PROVIDERS,
            fetchedAt: "2026-01-01T00:00:00.000Z",
            scopeKey: "default",
          }),
          preset_remove: async (input: unknown) => {
            const { id } = input as { id: string };
            presets = presets.filter((p) => p.id !== id);
            return { presets, removed: true };
          },
        },
      },
    );

    await waitFor(() => {
      expect(screen.getByText("codex · gpt-6.1-sol · xhigh")).toBeTruthy();
    });

    fireEvent.click(
      screen.getByLabelText("删除预设 codex · gpt-6.1-sol · xhigh"),
    );

    await waitFor(() => {
      expect(
        screen.queryByText("codex · gpt-6.1-sol · xhigh"),
      ).toBeNull();
    });

    slot.lifecycle.unmount();
    // Ensure render import doesn't go unused if needed elsewhere.
    expect(typeof render).toBe("function");
  });

  it("orders 3-pane columns and search by history and restores recent serviceTier", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    const popupReg = app.composerCustomizations[0]!.experimental_popups![0]!;

    const state: SpawnTargetStateSnapshot = {
      presets: [],
      recents: [
        {
          spec: {
            providerId: "codex",
            model: "auto/gpt-6.1-sol",
            reasoningLevel: "xhigh",
            serviceTier: "fast",
          },
          usedAt: "2026-01-03T00:00:00.000Z",
          count: 1,
        },
        {
          spec: {
            providerId: "antigravity-pro",
            model: "gemini-4-neon",
            reasoningLevel: "xhigh",
          },
          usedAt: "2026-01-02T00:00:00.000Z",
          count: 8,
        },
      ],
      settings: {
        mentionTrigger: "!",
        enableSpawnTool: true,
        defaultToolPermissionMode: "inherit",
        enforceStrictChildSpawn: true,
      },
    };

    const slot = renderSlot(
      { component: popupReg.component },
      {},
      {
        pluginId: "spawn-target",
        context: { projectId: "proj_acme", threadId: "thr_1" },
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_1",
            projectId: "proj_acme",
            environmentId: "env_main",
          },
          selection: {
            providerId: "codex",
          },
        },
        providers: {
          status: "ready",
          providers: TEST_PROVIDERS.map((p) => ({
            id: p.id,
            pluginId: p.id,
            displayName: p.displayName,
            available: p.available,
            capabilities: {
              modelCatalogScope: "workspace" as const,
              permissionModes: ["auto", "full"] as Array<
                "accept-edits" | "auto" | "full"
              >,
              supportsFork: true,
              supportsNativeUserQuestion: false,
              supportsServiceTier: p.supportsServiceTier,
              supportsSessionRewind: false,
              supportsThreadArchive: true,
              supportsThreadRename: true,
            },
            completedTurnDisplay: "collapse" as const,
            composerActions: [],
            logoUrl: null,
            maintenance: { health: false, installation: false, usage: false },
          })),
        },
        rpc: {
          state_get: async () => state,
          catalog_get: async () => ({
            providers: TEST_PROVIDERS,
            fetchedAt: "2026-01-01T00:00:00.000Z",
            scopeKey: "env:env_main",
          }),
          record_recent: async () => ({ recents: state.recents }),
          preset_toggle: async () => ({ presets: state.presets, pinned: false }),
        },
      },
    );

    await waitFor(() => {
      // Quick chip + footer preview pill both reflect restored xhigh · fast.
      expect(
        screen.getAllByText("codex · gpt-6.1-sol · xhigh · fast").length,
      ).toBeGreaterThanOrEqual(2);
    });

    // Col 1 lists Antigravity Pro (count 8) before Codex (count 1).
    const agyLabel = screen.getByText("Antigravity Pro");
    const codexLabel = screen.getByText("Codex");
    expect(
      agyLabel.compareDocumentPosition(codexLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Pressing Enter inserts the auto-restored reasoningLevel + serviceTier pill.
    const searchInput = screen.getByLabelText("搜索供应商、模型和思考强度");
    fireEvent.keyDown(searchInput, { key: "Enter" });
    await waitFor(() => {
      expect(slot.inspection.composer.draft.mentions[0]).toMatchObject({
        kind: "plugin",
        provider: "target",
        label: "codex · gpt-6.1-sol · xhigh · fast",
      });
    });

    // Cross-provider popup search displays recent history badge.
    fireEvent.change(searchInput, { target: { value: "gemini" } });
    await waitFor(() => {
      expect(screen.getByText("Gemini 4 Neon")).toBeTruthy();
      expect(screen.getAllByText("常用").length).toBeGreaterThanOrEqual(1);
    });

    slot.lifecycle.unmount();
  });

  it("defers outer chrome to host, keeps ScrollArea viewport block-constrained, and switches layout on narrow containers", async () => {
    let observedWidth = 720;
    let resizeCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () =>
        ({
          width: observedWidth,
          height: 360,
          top: 0,
          left: 0,
          right: observedWidth,
          bottom: 360,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    );

    const app = await loadPluginApp(() => import("../app.tsx"));
    const popupReg = app.composerCustomizations[0]!.experimental_popups![0]!;

    const slot = renderSlot(
      { component: popupReg.component },
      {},
      {
        pluginId: "spawn-target",
        context: { projectId: "proj_acme", threadId: "thr_1" },
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_1",
            projectId: "proj_acme",
            environmentId: "env_main",
          },
          selection: { providerId: "codex" },
        },
        rpc: {
          state_get: async () => ({
            presets: [],
            recents: [],
            settings: {
              mentionTrigger: "!",
              enableSpawnTool: true,
              defaultToolPermissionMode: "inherit",
              enforceStrictChildSpawn: true,
            },
          }),
          catalog_get: async () => ({
            providers: TEST_PROVIDERS,
            fetchedAt: "2026-01-01T00:00:00.000Z",
            scopeKey: "env:env_main",
          }),
        },
      },
    );

    await waitFor(() => {
      expect(screen.getByText("GPT-6.1 Sol")).toBeTruthy();
    });

    // Root container must not impose max-w-[660px] or duplicate border/shadow/bg-popover.
    const popupRoot = slot.container.firstElementChild as HTMLElement;
    expect(popupRoot.className).not.toContain("max-w-[660px]");
    expect(popupRoot.className).not.toContain("rounded-lg");
    expect(popupRoot.className).not.toContain("shadow-lg");
    expect(popupRoot.className).not.toContain("bg-popover");
    expect(screen.getByText("输入 ! 可直搜")).toBeTruthy();

    // Radix ScrollArea viewports must override display:table so long titles truncate cleanly.
    const viewports = Array.from(
      slot.container.querySelectorAll("[data-radix-scroll-area-viewport]"),
    );
    expect(viewports.length).toBe(3);
    for (const vp of viewports) {
      expect(vp.className).toContain("[&>div]:!block");
    }

    // Narrowing container below 540px switches to compact 3-step switcher and hides header badge.
    observedWidth = 460;
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
    });
    await waitFor(() => {
      expect(screen.getByText(/1\. 供应商/)).toBeTruthy();
      expect(screen.queryByText("输入 ! 可直搜")).toBeNull();
    });

    slot.lifecycle.unmount();
    vi.unstubAllGlobals();
  });

  it("keeps ArrowLeft/Right for text editing during search, provides listbox + scrollIntoView, and handles Escape anywhere", async () => {
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    const app = await loadPluginApp(() => import("../app.tsx"));
    const popupReg = app.composerCustomizations[0]!.experimental_popups![0]!;

    const slot = renderSlot(
      { component: popupReg.component },
      {},
      {
        pluginId: "spawn-target",
        context: { projectId: "proj_acme", threadId: "thr_1" },
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_1",
            projectId: "proj_acme",
            environmentId: "env_main",
          },
          selection: { providerId: "codex" },
        },
        rpc: {
          state_get: async () => ({
            presets: [],
            recents: [],
            settings: {
              mentionTrigger: "!",
              enableSpawnTool: true,
              defaultToolPermissionMode: "inherit",
              enforceStrictChildSpawn: true,
            },
          }),
          catalog_get: async () => ({
            providers: TEST_PROVIDERS,
            fetchedAt: "2026-01-01T00:00:00.000Z",
            scopeKey: "env:env_main",
          }),
        },
      },
    );

    await waitFor(() => {
      expect(screen.getByText("GPT-6.1 Sol")).toBeTruthy();
    });

    const searchInput = screen.getByLabelText("搜索供应商、模型和思考强度");
    searchInput.focus();

    // Empty query: plain ArrowRight steps reasoning (high -> xhigh).
    fireEvent.keyDown(searchInput, { key: "ArrowRight" });
    expect(screen.getByText("codex · gpt-6.1-sol · xhigh")).toBeTruthy();

    // Non-empty query: plain ArrowLeft/ArrowRight must NOT hijack text cursor movement.
    fireEvent.change(searchInput, { target: { value: "codex sol" } });
    await waitFor(() => {
      expect(screen.getByRole("listbox")).toBeTruthy();
    });
    const plainLeft = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      bubbles: true,
      cancelable: true,
    });
    searchInput.dispatchEvent(plainLeft);
    expect(plainLeft.defaultPrevented).toBe(false);
    // Still high (default for matched search hit), unchanged by plain ArrowLeft.
    expect(screen.getByText("codex · gpt-6.1-sol · high")).toBeTruthy();

    // Alt+ArrowRight still steps reasoning during active search.
    fireEvent.keyDown(searchInput, { key: "ArrowRight", altKey: true });
    expect(screen.getByText("codex · gpt-6.1-sol · xhigh")).toBeTruthy();

    // ArrowDown across search hits triggers scrollIntoView({ block: "nearest" }).
    fireEvent.change(searchInput, { target: { value: "g" } });
    await waitFor(() => {
      expect(screen.getAllByRole("option").length).toBeGreaterThanOrEqual(2);
    });
    scrollSpy.mockClear();
    fireEvent.keyDown(searchInput, { key: "ArrowDown" });
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });

    // Escape works even after focus moves to a button outside the search input.
    const refreshBtn = screen.getByRole("button", { name: "刷新" });
    refreshBtn.focus();
    const escEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    refreshBtn.dispatchEvent(escEvent);
    expect(escEvent.defaultPrevented).toBe(true);

    slot.lifecycle.unmount();
  });

  it("preserves manual effort/tier across continuous insert in search mode and handles delayed state_get", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    const popupReg = app.composerCustomizations[0]!.experimental_popups![0]!;

    const state: SpawnTargetStateSnapshot = {
      presets: [],
      recents: [
        {
          spec: {
            providerId: "codex",
            model: "auto/gpt-6.1-sol",
            reasoningLevel: "xhigh",
            serviceTier: "fast",
          },
          usedAt: "2026-01-03T00:00:00.000Z",
          count: 3,
        },
      ],
      settings: {
        mentionTrigger: "!",
        enableSpawnTool: true,
        defaultToolPermissionMode: "inherit",
        enforceStrictChildSpawn: true,
      },
    };

    const slot = renderSlot(
      { component: popupReg.component },
      {},
      {
        pluginId: "spawn-target",
        context: { projectId: "proj_acme", threadId: "thr_1" },
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_1",
            projectId: "proj_acme",
            environmentId: "env_main",
          },
          selection: { providerId: "codex" },
        },
        rpc: {
          // Deliberately resolve state_get AFTER catalog_get to verify race-free initial seeding.
          state_get: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return state;
          },
          catalog_get: async () => ({
            providers: TEST_PROVIDERS,
            fetchedAt: "2026-01-01T00:00:00.000Z",
            scopeKey: "env:env_main",
          }),
          record_recent: async (input: unknown) => {
            const { spec } = input as {
              spec: SpawnTargetStateSnapshot["recents"][number]["spec"];
            };
            state.recents = [
              { spec, usedAt: "2026-01-04T00:00:00.000Z", count: 1 },
              ...state.recents,
            ];
            return { recents: state.recents };
          },
        },
      },
    );

    // Once delayed state_get resolves, initial selection must reflect recent xhigh · fast.
    await waitFor(() => {
      expect(
        screen.getAllByText("codex · gpt-6.1-sol · xhigh · fast").length,
      ).toBeGreaterThanOrEqual(2);
    });

    // Search for Gemini, pick xhigh, and click 连插 (+) twice; recents update must not reset xhigh.
    const searchInput = screen.getByLabelText("搜索供应商、模型和思考强度");
    fireEvent.change(searchInput, { target: { value: "gemini" } });
    await waitFor(() => {
      expect(screen.getByText("Gemini 4 Neon")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "xhigh" }));
    expect(
      screen.getByText("antigravity-pro · gemini-4-neon · xhigh"),
    ).toBeTruthy();

    const contBtn = screen.getByRole("button", { name: "连插 (+)" });
    fireEvent.click(contBtn);

    // Wait a tick for async record_recent state update to flush, then insert a second time.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(
      screen.getByText("antigravity-pro · gemini-4-neon · xhigh"),
    ).toBeTruthy();

    fireEvent.click(contBtn);
    await waitFor(() => {
      expect(slot.inspection.composer.draft.mentions).toHaveLength(2);
      expect(slot.inspection.composer.draft.mentions[0]).toMatchObject({
        label: "antigravity-pro · gemini-4-neon · xhigh",
      });
      expect(slot.inspection.composer.draft.mentions[1]).toMatchObject({
        label: "antigravity-pro · gemini-4-neon · xhigh",
      });
    });

    slot.lifecycle.unmount();
  });

  it("renders composer action button with host-aligned coarse-pointer sizing and shrink-0", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    const actionReg = app.composerCustomizations[0]!.actions![0]!;
    const slot = renderSlot({ component: actionReg.component }, {});
    const btn = screen.getByRole("button", {
      name: "指定子线程模型 (Spawn Target)",
    });
    expect(btn.className).toContain("shrink-0");
    expect(btn.className).toContain("h-8");
    expect(btn.className).toContain("max-md:pointer-coarse:h-10");
    slot.lifecycle.unmount();
  });

  it("adds safe-area bottom padding only when compact drawer lacks bottom inset and lays out footer cleanly", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    const popupReg = app.composerCustomizations[0]!.experimental_popups![0]!;
    const Popup = popupReg.component;

    const commonRpc = {
      state_get: async () => ({
        presets: [],
        recents: [],
        settings: {
          mentionTrigger: "!" as const,
          enableSpawnTool: true,
          defaultToolPermissionMode: "inherit" as const,
          enforceStrictChildSpawn: true,
        },
      }),
      catalog_get: async () => ({
        providers: TEST_PROVIDERS,
        fetchedAt: "2026-01-01T00:00:00.000Z",
        scopeKey: "env:env_main",
      }),
    };

    // Case 1: Drawer has padding-bottom: 0px (stripped by host p-0) -> Footer applies safe-area fallback.
    const WrapperZero = () => (
      <div data-persistent-drawer-content="" style={{ paddingBottom: "0px" }}>
        <CompactViewportOverrideProvider isCompactViewport={true}>
          <Popup />
        </CompactViewportOverrideProvider>
      </div>
    );
    const slotZero = renderSlot(
      { component: WrapperZero },
      {},
      { pluginId: "spawn-target", rpc: commonRpc },
    );

    await waitFor(() => {
      expect(screen.getByText(/1\. 供应商/)).toBeTruthy();
    });
    const footerZero = slotZero.container.querySelector(
      "[data-spawn-target-footer]",
    ) as HTMLElement;
    expect(footerZero.className).toContain("flex-col");
    expect(footerZero.style.paddingBottom).toContain("--bb-safe-area-bottom");
    const popupEl = slotZero.container.querySelector(
      "[data-persistent-drawer-content] > div",
    ) as HTMLElement;
    expect(popupEl.className).toContain(
      "max-h-[calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-2rem)]",
    );
    slotZero.lifecycle.unmount();

    // Case 2: Drawer already enforces 34px bottom padding -> Footer avoids double safe-area padding.
    const WrapperPadded = () => (
      <div data-persistent-drawer-content="" style={{ paddingBottom: "34px" }}>
        <CompactViewportOverrideProvider isCompactViewport={true}>
          <Popup />
        </CompactViewportOverrideProvider>
      </div>
    );
    const slotPadded = renderSlot(
      { component: WrapperPadded },
      {},
      { pluginId: "spawn-target", rpc: commonRpc },
    );

    await waitFor(() => {
      expect(screen.getByText(/1\. 供应商/)).toBeTruthy();
    });
    const footerPadded = slotPadded.container.querySelector(
      "[data-spawn-target-footer]",
    ) as HTMLElement;
    expect(footerPadded.style.paddingBottom).toBe("");
    const popupPadded = slotPadded.container.querySelector(
      "[data-persistent-drawer-content] > div",
    ) as HTMLElement;
    expect(popupPadded.className).toContain(
      "max-h-[calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-2rem-var(--bb-safe-area-bottom,env(safe-area-inset-bottom,0px)))]",
    );
    slotPadded.lifecycle.unmount();
  });

  it("renders cached catalog instantly across thread switches without loading flash and merges realtime updates", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    const popupReg = app.composerCustomizations[0]!.experimental_popups![0]!;

    const baseState: SpawnTargetStateSnapshot = {
      presets: [],
      recents: [],
      settings: {
        mentionTrigger: "!",
        enableSpawnTool: true,
        defaultToolPermissionMode: "inherit",
        enforceStrictChildSpawn: true,
      },
    };

    // 1. Open popup on Thread 1 (env_1) to populate persistent client cache.
    const slot1 = renderSlot(
      { component: popupReg.component },
      {},
      {
        pluginId: "spawn-target",
        context: { projectId: "proj_acme", threadId: "thr_1" },
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_1",
            projectId: "proj_acme",
            environmentId: "env_1",
          },
          selection: { providerId: "codex" },
        },
        rpc: {
          state_get: async () => baseState,
          catalog_get: async () => ({
            providers: TEST_PROVIDERS,
            fetchedAt: "2026-01-01T00:00:00.000Z",
            scopeKey: "env:env_1",
          }),
        },
      },
    );

    await waitFor(() => {
      expect(screen.getByText("GPT-6.1 Sol")).toBeTruthy();
    });
    slot1.lifecycle.unmount();

    // 2. Switch to Thread 2 (env_2) with a slow backend RPC returning an updated model.
    let currentCatalogModel = "GPT-6.2 Sol";
    const slot2 = renderSlot(
      { component: popupReg.component },
      {},
      {
        pluginId: "spawn-target",
        context: { projectId: "proj_acme", threadId: "thr_2" },
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_2",
            projectId: "proj_acme",
            environmentId: "env_2",
          },
          selection: { providerId: "codex" },
        },
        rpc: {
          state_get: async () => baseState,
          catalog_get: async () => {
            await new Promise((r) => setTimeout(r, 40));
            return {
              providers: TEST_PROVIDERS.map((p) =>
                p.id === "codex"
                  ? {
                      ...p,
                      models: p.models.map((m) => ({
                        ...m,
                        displayName: currentCatalogModel,
                      })),
                    }
                  : p,
              ),
              fetchedAt: "2026-01-01T00:01:00.000Z",
              scopeKey: "env:env_2",
            };
          },
        },
      },
    );

    // Must render cached models synchronously on frame 1 with ZERO loading screen!
    expect(screen.queryByText("正在加载可用供应商与模型目录...")).toBeNull();
    expect(screen.getByText("GPT-6.1 Sol")).toBeTruthy();

    // Background catalog_get merges updated model cleanly.
    await waitFor(() => {
      expect(screen.getByText("GPT-6.2 Sol")).toBeTruthy();
    });

    // 3. Backend realtime `catalog-updated` refreshes silently without showing loading state.
    currentCatalogModel = "GPT-6.3 Sol";
    await slot2.behavior.emitRealtime("catalog-updated", {
      scopeKey: "env:env_2",
      fetchedAt: "2026-01-01T00:02:00.000Z",
    });

    await waitFor(() => {
      expect(screen.getByText("GPT-6.3 Sol")).toBeTruthy();
    });
    expect(screen.queryByText("正在加载可用供应商与模型目录...")).toBeNull();

    slot2.lifecycle.unmount();
  });
});
