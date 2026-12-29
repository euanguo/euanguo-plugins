import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { getSidebarPreset } from "../lib/domain/sidebar-presets.ts";
import {
  MAX_SIDEBAR_PRESETS,
  customPresetIdSchema,
  saveSidebarPresetInputSchema,
  type SidebarPresetSnapshot,
} from "../lib/schemas/sidebar-preset.ts";
import {
  SIDEBAR_PRESETS_KV_KEY,
  createSidebarPresetStore,
  resolveStoredSidebarPresets,
} from "../lib/stores/sidebar-preset-store.ts";

function makeSnapshot(mode: "threads" | "workspaces" | "focus" = "focus"): SidebarPresetSnapshot {
  const base = getSidebarPreset("work-cockpit");
  return {
    sidebarMode: mode,
    blocks: {
      ...base.appearance,
      sidebarRowLayout:
        mode === "focus"
          ? {
              top: ["pin", "title:truncate", "spacer", "time:smart"],
              middle: [],
              bottom: [],
              hidden: ["status:dot"],
              keep: [],
            }
          : {},
    },
    viewOrder: null,
  };
}

function createKvHarness(initial?: unknown) {
  const store = new Map<string, unknown>();
  if (initial !== undefined) {
    store.set(SIDEBAR_PRESETS_KV_KEY, initial);
  }
  const bb = {
    storage: {
      kv: {
        async get<T>(key: string) {
          return store.get(key) as T | undefined;
        },
        async set(key: string, value: unknown) {
          store.set(key, value);
        },
      },
    },
  } as unknown as BbPluginApi;
  return { store, bb };
}

describe("sidebar preset store & schemas", () => {
  it("validates custom preset ids and rejects reserved built-ins or unsafe ids", () => {
    assert.equal(customPresetIdSchema.safeParse("work-cockpit").success, false);
    assert.equal(customPresetIdSchema.safeParse("clean-slate").success, false);
    assert.equal(customPresetIdSchema.safeParse("focus-stream").success, false);
    assert.equal(customPresetIdSchema.safeParse("workspace-board").success, false);
    assert.equal(customPresetIdSchema.safeParse("clean-workspaces").success, false);
    assert.equal(customPresetIdSchema.safeParse("__proto__").success, false);
    assert.equal(customPresetIdSchema.safeParse("custom-focus").success, true);

    assert.equal(
      saveSidebarPresetInputSchema.safeParse({
        name: "bad\u0000name",
        snapshot: makeSnapshot(),
      }).success,
      false,
    );
  });

  it("tolerates corrupt KV payloads and deduplicates invalid entries", () => {
    assert.deepEqual(resolveStoredSidebarPresets("not-an-array"), []);

    const validSnapshot = makeSnapshot();
    const validItem = {
      id: "custom-one",
      name: "One",
      description: "",
      snapshot: validSnapshot,
      createdAt: 1,
      updatedAt: 1,
    };
    const resolved = resolveStoredSidebarPresets([
      { invalid: true },
      validItem,
      { ...validItem },
      { ...validItem, id: "work-cockpit", name: "Reserved" },
    ]);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]?.id, "custom-one");

    const {
      sidebarRowLayout: _omitted,
      sidebarSectionLayout: _sectionOmitted,
      dedupeWorktreeRows: _dedupeOmitted,
      workspaceRowLayout: _wsLayout,
      workspaceGlyphMode: _wsGlyph,
      workspaceActionsVisibility: _wsActions,
      workspaceHostScope: _wsHostScope,
      workspaceHostStyle: _wsHostStyle,
      workspaceShowBranch: _wsBranch,
      workspaceShowPullRequest: _wsPr,
      workspaceShowDiff: _wsDiff,
      workspaceShowLastActive: _wsLastActive,
      workspaceShowConflict: _wsConflict,
      diffDisplayMode: _diffMode,
      ...minimalBlocks
    } = validSnapshot.blocks;
    const normalizedResolved = resolveStoredSidebarPresets([
      {
        ...validItem,
        id: "custom-minimal",
        snapshot: {
          ...validSnapshot,
          blocks: {
            ...minimalBlocks,
          },
        },
      },
      {
        ...validItem,
        id: "custom-legacy-off",
        snapshot: {
          ...validSnapshot,
          blocks: {
            ...minimalBlocks,
            workspaceShowQuickActions: false,
          },
        },
      },
      {
        ...validItem,
        id: "custom-explicit-wins",
        snapshot: {
          ...validSnapshot,
          blocks: {
            ...minimalBlocks,
            workspaceShowQuickActions: false,
            workspaceActionsVisibility: "hover",
          },
        },
      },
      {
        ...validItem,
        id: "custom-array-blocks",
        snapshot: {
          ...validSnapshot,
          blocks: [],
        },
      },
      {
        ...validItem,
        id: "custom-null-snapshot",
        snapshot: null,
      },
    ]);
    assert.equal(normalizedResolved.length, 3);
    assert.deepEqual(normalizedResolved[0]?.snapshot.blocks.sidebarRowLayout, {});
    assert.deepEqual(
      normalizedResolved[0]?.snapshot.blocks.sidebarSectionLayout,
      {},
    );
    assert.equal(normalizedResolved[0]?.snapshot.blocks.dedupeWorktreeRows, true);
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceRowLayout, "two-line");
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceGlyphMode, "separate");
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceActionsVisibility, "always");
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceHostScope, "remote-only");
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceHostStyle, "icon");
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceShowBranch, false);
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceShowPullRequest, true);
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceShowDiff, true);
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceShowLastActive, true);
    assert.equal(normalizedResolved[0]?.snapshot.blocks.workspaceShowConflict, true);
    assert.equal(normalizedResolved[0]?.snapshot.blocks.diffDisplayMode, "full");
    assert.equal(normalizedResolved[1]?.id, "custom-legacy-off");
    assert.equal(normalizedResolved[1]?.snapshot.blocks.workspaceActionsVisibility, "off");
    assert.equal(normalizedResolved[2]?.id, "custom-explicit-wins");
    assert.equal(normalizedResolved[2]?.snapshot.blocks.workspaceActionsVisibility, "hover");
  });

  it("supports serialized create, unique slugging, update, rename, delete, and max cap", async () => {
    const { bb } = createKvHarness();
    const store = createSidebarPresetStore(bb);

    assert.deepEqual(await store.list(), []);

    const [first, second] = await Promise.all([
      store.save({
        name: "My Focus!",
        description: "Minimal review mode",
        snapshot: makeSnapshot("focus"),
      }),
      store.save({
        name: "My Focus!",
        description: "Duplicate name copy",
        snapshot: makeSnapshot("threads"),
      }),
    ]);

    assert.equal(first.preset.id, "custom-my-focus");
    assert.equal(second.preset.id, "custom-my-focus-2");
    assert.equal((await store.list()).length, 2);

    const updated = await store.save({
      id: first.preset.id,
      name: "My Focus Updated",
      snapshot: makeSnapshot("workspaces"),
    });
    assert.equal(updated.preset.id, first.preset.id);
    assert.equal(updated.preset.createdAt, first.preset.createdAt);
    assert.equal(updated.preset.snapshot.sidebarMode, "workspaces");

    const renamed = await store.rename({
      id: first.preset.id,
      name: "Workspace View",
      description: "Renamed description",
    });
    assert.ok(renamed !== null);
    assert.equal(renamed.preset.name, "Workspace View");
    assert.equal(renamed.preset.description, "Renamed description");
    assert.equal(
      await store.rename({ id: "custom-missing", name: "Nope" }),
      null,
    );

    const removed = await store.remove(second.preset.id);
    assert.equal(removed.deleted, true);
    assert.equal(removed.presets.length, 1);

    const missingRemove = await store.remove("custom-missing");
    assert.equal(missingRemove.deleted, false);

    // Fill up to MAX_SIDEBAR_PRESETS and ensure the next save rejects cleanly.
    for (let i = 1; i < MAX_SIDEBAR_PRESETS; i += 1) {
      await store.save({
        name: `Preset ${i}`,
        snapshot: makeSnapshot("focus"),
      });
    }
    await assert.rejects(
      store.save({
        name: "Overflow",
        snapshot: makeSnapshot("focus"),
      }),
      /Cannot save more than/,
    );
  });
});
