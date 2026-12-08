// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadPluginApp,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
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
    cleanup();
  });

  it("registers command, composer popup, action, plusMenu, icon, and settings section", async () => {
    const app = await loadPluginApp(() => import("../app.tsx"));
    expect(app.composerCommands.map((c) => c.id)).toContain(
      "open-spawn-picker",
    );
    expect(app.composerCustomizations[0]?.experimental_popups?.[0]?.id).toBe(
      "spawn-target-picker",
    );
    expect(app.composerCustomizations[0]?.plusMenu?.[0]?.id).toBe(
      "open-spawn-target-picker",
    );
    expect(app.settingsSections[0]?.id).toBe("spawn-target-settings");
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
});
