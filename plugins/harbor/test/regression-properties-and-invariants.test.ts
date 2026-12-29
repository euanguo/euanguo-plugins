import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BbPluginApi, PluginSidebarProject, PluginSidebarThread } from "@get-bb/plugin-sdk";

import {
  APPEARANCE_DEFAULTS,
  APPEARANCE_KEYS,
  APPEARANCE_KV_KEY,
  type AppearanceValues,
} from "../lib/domain/appearance.ts";
import {
  FEATURE_FILTER_PRESETS,
  FEATURE_SORT_MODES,
} from "../lib/domain/feature-view.ts";
import { THREAD_FILTER_PRESETS } from "../lib/domain/thread-management.ts";
import { buildInboxView } from "../lib/domain/inbox-view.ts";
import type { OrganizationSections } from "../lib/domain/organization.ts";
import {
  CHILD_EXPANSION_OPTIONS,
  DIFF_DISPLAY_MODES,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_SCOPES,
  HOST_BADGE_STYLES,
  PALETTE_PRESET_OPTIONS,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  WORKSPACE_ACTIONS_VISIBILITIES,
  WORKSPACE_GLYPH_MODES,
  WORKSPACE_META_ALIGN_OPTIONS,
  WORKSPACE_OWNERSHIP_OPTIONS,
  WORKSPACE_ROW_LAYOUT_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
} from "../lib/domain/preferences.ts";
import type { ProjectSourceFacts, RepoIdentity } from "../lib/domain/repo-identity.ts";
import { classifyWorktreeTier, type WorkspaceEnvironmentDescriptor } from "../lib/domain/workspace.ts";
import { buildWorkspaceIndex } from "../lib/domain/workspace-index.ts";
import { inferWorkspaceOwnership } from "../lib/domain/workspace-ownership.ts";
import {
  nextWorkspaceTabStripCompact,
  WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH,
  WORKSPACE_TAB_STRIP_EXPAND_WIDTH,
} from "../lib/domain/workspace-tabs.ts";
import { appearancePatchSchema } from "../lib/schemas/settings.ts";
import { createAppearanceStore } from "../lib/stores/appearance-store.ts";
import {
  easedProgress,
  slideEdgesAt,
  slidingPillFrame,
  TAB_SHAPE_EASING,
  tabShapeFrame,
} from "../lib/ui/tab-strip-motion-math.ts";
import {
  decodeViewState,
  defaultViewState,
  type HarborViewState,
  readViewState,
  VIEW_STATE_STORAGE_KEY,
  type ViewStateStorage,
  writeViewState,
} from "../lib/ui/view-state.ts";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  const idx = Math.floor(rng() * items.length);
  const item = items[idx];
  if (item === undefined) throw new Error("Empty pick array");
  return item;
}

function makeFakeAppearanceBb(initial?: Record<string, unknown>): {
  bb: BbPluginApi;
  kv: Map<string, unknown>;
} {
  const kv = new Map<string, unknown>();
  if (initial !== undefined) kv.set(APPEARANCE_KV_KEY, initial);
  const bb = {
    storage: {
      kv: {
        get: async (key: string) => kv.get(key),
        set: async (key: string, value: unknown) => {
          kv.set(key, structuredClone(value));
        },
        delete: async (key: string) => {
          kv.delete(key);
        },
      },
    },
  } as unknown as BbPluginApi;
  return { bb, kv };
}

function alternateAppearanceRecord(rng: () => number): AppearanceValues {
  return {
    ...APPEARANCE_DEFAULTS,
    palettePreset: pick(rng, PALETTE_PRESET_OPTIONS.slice(1)),
    sidebarTextSize: pick(rng, SIDEBAR_TEXT_SIZE_OPTIONS.slice(1)),
    worktreeLabel: pick(rng, WORKTREE_LABEL_OPTIONS.slice(1)),
    defaultChildExpansion: pick(rng, CHILD_EXPANSION_OPTIONS.slice(1)),
    showQuickActions: false,
    pageSize: 12 + Math.floor(rng() * 40),
    autoProjectIcons: false,
    workspaceOwnership: pick(rng, WORKSPACE_OWNERSHIP_OPTIONS.slice(1)),
    showTitleAttention: true,
    showUnregisteredWorktrees: true,
    groupByRepository: true,
    featureBranchTemplate: "work/{slug}",
    featureDefaultBase: "develop",
    featureRowShowRepoCount: false,
    featureRowShowNewThread: false,
    featureRowShowHub: false,
    featureRowShowDisclosure: false,
    worktreeGrouping: pick(rng, WORKTREE_GROUPING_OPTIONS.slice(1)),
    showBulkSelectButton: false,
    showGroupManageButton: false,
    hideAllGroupTabWhenGrouped: true,
    headerWorkspaceTabs: pick(rng, HEADER_WORKSPACE_TABS_OPTIONS.slice(1)),
    enableHoverPreview: false,
    showGroupHeaders: false,
    groupShowIcon: false,
    groupShowRollup: false,
    projectBadgeDisplay: pick(rng, PROJECT_BADGE_DISPLAY_OPTIONS.slice(1)),
    projectShowRollup: false,
    projectShowQuickActions: false,
    showInactiveWorktrees: false,
    showFeatureLinkRow: false,
    workspaceRowLayout: pick(rng, WORKSPACE_ROW_LAYOUT_OPTIONS.slice(0, 1)),
    workspaceMetaAlign: pick(
      rng,
      WORKSPACE_META_ALIGN_OPTIONS.filter((v) => v !== "spread"),
    ),
    workspaceGlyphMode: pick(rng, WORKSPACE_GLYPH_MODES.slice(1)),
    workspaceActionsVisibility: pick(rng, WORKSPACE_ACTIONS_VISIBILITIES.slice(1)),
    workspaceHostScope: pick(rng, HOST_BADGE_SCOPES.slice(1)),
    workspaceHostStyle: pick(rng, HOST_BADGE_STYLES.slice(1)),
    workspaceShowBranch: false,
    workspaceShowThreadCount: false,
    workspaceShowPullRequest: false,
    workspaceShowDiff: false,
    workspaceShowLastActive: false,
    workspaceShowConflict: false,
    diffDisplayMode: pick(rng, DIFF_DISPLAY_MODES.slice(1)),
    dedupeWorktreeRows: false,
  };
}

describe("Property-based invariants & regressions (seeded PRNG >=200 cases)", () => {
  it("c7f3852: appearancePatchSchema and store.set preserve unrelated keys across 240 partial updates", async () => {
    const rng = mulberry32(0xc7f3852);
    const mutableKeys = APPEARANCE_KEYS.filter(
      (k) => k !== "sidebarRowLayout" && k !== "sidebarSectionLayout",
    );

    for (let trial = 0; trial < 240; trial += 1) {
      const base = alternateAppearanceRecord(rng);
      const patchKeyCount = 1 + (trial % 4);
      const chosenKeys = new Set<keyof AppearanceValues>();
      while (chosenKeys.size < patchKeyCount) {
        chosenKeys.add(pick(rng, mutableKeys));
      }

      const patch: Record<string, unknown> = {};
      for (const key of chosenKeys) {
        patch[key] = APPEARANCE_DEFAULTS[key];
      }

      const parsed = appearancePatchSchema.parse(patch) as Record<string, unknown>;
      assert.deepEqual(
        Object.keys(parsed).sort(),
        [...chosenKeys].map(String).sort(),
        `appearancePatchSchema injected omitted defaults at trial ${trial}`,
      );

      const { bb } = makeFakeAppearanceBb(structuredClone(base));
      const store = createAppearanceStore(bb);
      const updated = await store.set(patch);

      for (const key of APPEARANCE_KEYS) {
        if (chosenKeys.has(key)) {
          assert.deepEqual(updated[key], APPEARANCE_DEFAULTS[key]);
        } else {
          assert.deepEqual(
            updated[key],
            base[key],
            `Untouched key ${key} was overwritten during partial patch at trial ${trial}`,
          );
        }
      }
    }

    // Concurrent serialized partial updates must never clobber sibling keys.
    const { bb } = makeFakeAppearanceBb(structuredClone(alternateAppearanceRecord(rng)));
    const store = createAppearanceStore(bb);
    await Promise.all([
      store.set({ showQuickActions: true }),
      store.set({ autoProjectIcons: true }),
      store.set({ dedupeWorktreeRows: true }),
    ]);
    const finalRecord = await store.get();
    assert.equal(finalRecord.showQuickActions, true);
    assert.equal(finalRecord.autoProjectIcons, true);
    assert.equal(finalRecord.dedupeWorktreeRows, true);
    assert.equal(finalRecord.showTitleAttention, true);
  });

  it("DESIGN.md: buildInboxView enforces strict Groups / All / Ungrouped / Features scope isolation across 200 topologies", () => {
    const rng = mulberry32(0x5c09e1);
    const now = 1_750_000_000_000;

    for (let trial = 0; trial < 200; trial += 1) {
      const groupCount = Math.floor(rng() * 4);
      const groups = Array.from({ length: groupCount }, (_, i) => ({
        id: `grp_${i}`,
        name: `Group ${i}`,
        position: i,
        icon: "Folder" as const,
      }));
      const regularCount = 1 + Math.floor(rng() * 5);
      const featureProjCount = 1 + Math.floor(rng() * 2);
      const regularProjects: PluginSidebarProject[] = Array.from(
        { length: regularCount },
        (_, i) => ({
          id: `proj_${i}`,
          name: `acme-app-${i}`,
        }) as unknown as PluginSidebarProject,
      );
      const featureProjects: PluginSidebarProject[] = Array.from(
        { length: featureProjCount },
        (_, i) => ({
          id: `proj_feat_${i}`,
          name: `feature-root-${i}`,
        }) as unknown as PluginSidebarProject,
      );
      const projects = [...regularProjects, ...featureProjects];
      const featureProjectIds = featureProjects.map((p) => p.id);

      const assignment: Record<string, string> = {};
      for (const proj of regularProjects) {
        if (groupCount > 0 && rng() < 0.65) {
          assignment[proj.id] = pick(rng, groups).id;
        }
      }

      const envRecords: Record<string, WorkspaceEnvironmentDescriptor> = {};
      const projDescriptors: Record<string, { projectId: string; sourcePath: string; sourceHostId: string }> = {};
      const threads: PluginSidebarThread[] = [];
      for (const proj of projects) {
        const envId = `env_${proj.id}`;
        projDescriptors[proj.id] = {
          projectId: proj.id,
          sourcePath: `/Users/example/work/${proj.id}`,
          sourceHostId: "host_local",
        };
        envRecords[envId] = {
          id: envId,
          projectId: proj.id,
          hostId: "host_local",
          path: `/Users/example/work/${proj.id}`,
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          name: "main",
          providerId: "claude-code",
          workspaceDisplayKind: null,
        };
        threads.push({
          id: `thr_${proj.id}`,
          projectId: proj.id,
          environment: { id: envId, branchName: "main", isWorktree: false },
          providerId: "claude-code",
          title: `Work in ${proj.name}`,
          displayTitle: `Work in ${proj.name}`,
          href: `/projects/${proj.id}/threads/thr_${proj.id}`,
          indicator: "idle",
          hasPendingInteraction: false,
          isUnread: false,
          isPinned: false,
          createdAt: now - 10_000,
          updatedAt: now - 5_000,
          host: null,
          activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
        } as unknown as PluginSidebarThread);
      }

      const workspaceIndex = buildWorkspaceIndex({
        environments: envRecords,
        projects: projDescriptors,
      });
      const organization: OrganizationSections = {
        assignment,
        sections: groups,
      };
      const orgIds = new Set(groups.map((g) => g.id));

      const hasUngroupedRegular = regularProjects.some((p) => !(p.id in assignment));
      const scopeChoice =
        groupCount === 0
          ? ({ kind: "all" } as const)
          : rng() < 0.34
            ? ({ kind: "all" } as const)
            : rng() < 0.67
              ? ({ kind: "ungrouped" } as const)
              : ({ kind: "group", groupId: pick(rng, groups).id } as const);
      const surface = rng() < 0.25 ? ("features" as const) : ("projects" as const);

      const view = buildInboxView({
        threads,
        projects,
        parkedThreadIds: new Set(),
        shelfFor: () => "active",
        wakeAtFor: () => null,
        now,
        filterPreset: "all",
        searchQuery: "",
        selectedRootIds: new Set(),
        selectionMode: false,
        groupScope: scopeChoice,
        organization,
        organizationIds: orgIds,
        groups,
        viewPreferences: {
          organizationMode: "project",
          projectSort: "manual",
          threadSort: "updated-desc",
          worktreeSort: "manual",
        },
        projectOrder: {},
        familyOrder: {},
        workspaceOrder: {},
        paths: { environments: envRecords, projects: projDescriptors },
        repoFacts: { repoKeyByProject: {} },
        workspaceOwnership: undefined,
        workspaceIndex,
        sidebarMode: rng() < 0.5 ? "threads" : "workspaces",
        mergeRepos: false,
        features: featureProjects.map((fp, i) => ({
          id: `feat_${i}`,
          name: `Feature ${i}`,
          slug: `feature-${i}`,
          status: "active",
          rootPath: `/Users/example/features/feat-${i}`,
          createdAt: now - 20_000,
          updatedAt: now - 1_000,
          archivedAt: null,
          projectId: fp.id,
        })) as never,
        featureAdoptions: {},
        featureMeta: {},
        featureProjectIds,
        surface,
      });

      const renderedProjectIds = view.treeNodes.flatMap((g) =>
        g.projects.map((p) => p.project.id),
      );
      if (surface === "features") {
        assert.deepEqual(view.treeNodes, []);
        assert.deepEqual(view.projectGroups, []);
        continue;
      }

      // Feature container projects never leak into any Projects tree scope.
      for (const featProjId of featureProjectIds) {
        assert.ok(
          !renderedProjectIds.includes(featProjId),
          `Feature project ${featProjId} leaked into Projects tree at trial ${trial}`,
        );
      }

      const hasUngroupedTab = view.groupTabs.some((t) => t.scope.kind === "ungrouped");
      assert.equal(
        hasUngroupedTab,
        groupCount > 0 && hasUngroupedRegular,
        `Ungrouped tab contract mismatch at trial ${trial}`,
      );

      if (scopeChoice.kind === "group") {
        for (const pid of renderedProjectIds) {
          assert.equal(assignment[pid], scopeChoice.groupId);
        }
      } else if (scopeChoice.kind === "ungrouped") {
        for (const pid of renderedProjectIds) {
          assert.equal(assignment[pid], undefined);
        }
      }
    }
  });

  it("9fbdcfc / 95cbec5 / DESIGN.md: deduplicates multi-record worktrees and preserves tier conservation across 240 topologies", () => {
    const rng = mulberry32(0x9fbdcfc);
    const now = 1_750_000_000_000;

    for (let trial = 0; trial < 240; trial += 1) {
      const duplicateCount = 2 + (trial % 4);
      const repoPath = `/Users/example/work/acme-repo-${trial % 7}`;
      const wtPath = `/Users/example/work/acme-repo-${trial % 7}/.worktrees/wt-${trial}`;
      const projectIds = ["proj_owner", "proj_alien_1", "proj_alien_2"];

      const envIds = Array.from({ length: duplicateCount }, (_, i) => `env_dup_${trial}_${i}`);
      const environments: WorkspaceEnvironmentDescriptor[] = envIds.map((id, i) => ({
        id,
        projectId: projectIds[i % projectIds.length] ?? "proj_owner",
        hostId: "host_local",
        path: wtPath,
        isGitRepo: true,
        isWorktree: true,
        branchName: "feat/dedupe",
        name: null,
        providerId: "claude-code",
        workspaceDisplayKind: "managed-worktree",
      }));
      const sourceByProject = new Map<string, ProjectSourceFacts>([
        [
          "proj_owner",
          {
            projectId: "proj_owner",
            hostId: "host_local",
            path: repoPath,
            repoKey: `github.com/example/acme-${trial % 7}`,
            isGitRepository: true,
            repositoryRoot: repoPath,
            facts: null,
          },
        ],
      ]);
      const sourceRepoKeyByProject = new Map([
        ["proj_owner", `github.com/example/acme-${trial % 7}`],
      ]);
      const repoKey = `github.com/example/acme-${trial % 7}`;
      const repos: RepoIdentity[] = [
        {
          key: repoKey,
          kind: "git-remote",
          name: "acme",
          remoteUrl: `https://github.com/example/acme-${trial % 7}.git`,
          rootPath: repoPath,
          hostIds: ["host_local"],
          projectIds: projectIds.slice(0, duplicateCount),
          workspaces: [
            {
              key: `ws:host_local:${wtPath}`,
              hostId: "host_local",
              path: wtPath,
              rawPaths: [wtPath],
              aliases: [],
              environmentIds: envIds,
              projectIds: projectIds.slice(0, duplicateCount),
              repoKey,
              isMainWorktree: false,
              isLinkedWorktree: true,
              isNestedRepository: false,
              repositoryRoot: repoPath,
            },
          ],
          unseenWorktrees: [],
          diagnostics: [],
        },
      ];

      const ownership = inferWorkspaceOwnership({
        environments,
        repos,
        sourceByProject,
        sourceRepoKeyByProject,
      });
      const resolvedKeys = new Set(
        envIds.map((id) => ownership.byEnvironmentId[id]?.workspaceKey),
      );
      const resolvedOwners = new Set(
        envIds.map((id) => ownership.byEnvironmentId[id]?.ownerProjectId),
      );
      assert.equal(resolvedKeys.size, 1, "Duplicate environment records must collapse to 1 key");
      assert.equal(resolvedOwners.size, 1);
      assert.equal([...resolvedOwners][0], "proj_owner");

      const envRecordMap = Object.fromEntries(environments.map((e) => [e.id, e]));
      const index = buildWorkspaceIndex({
        environments: envRecordMap,
        projects: {
          proj_owner: {
            projectId: "proj_owner",
            sourcePath: repoPath,
            sourceHostId: "host_local",
          },
        },
        ownership: ownership.byEnvironmentId,
        repos,
      });
      const uniqueKeys = new Set(index.list.map((ws) => ws.key));
      assert.equal(uniqueKeys.size, index.list.length);
      assert.equal(
        index.list.filter((ws) => ws.path === wtPath).length,
        1,
        "Physical directory must yield one deduplicated Workspace row",
      );

      // Worktree two-tier conservation + active/named/PR/fresh protection.
      const wtSampleCount = 6;
      let primary = 0;
      let inactive = 0;
      for (let w = 0; w < wtSampleCount; w += 1) {
        const isCheckout = w === 0;
        const isActive = rng() < 0.25;
        const openFamilies = rng() < 0.3 ? 1 + Math.floor(rng() * 3) : 0;
        const hasOpenPr = rng() < 0.2;
        const alias = rng() < 0.25 ? `Named ${w}` : null;
        const inManual = rng() < 0.2;
        const fresh = rng() < 0.25;
        const tier = classifyWorktreeTier({
          ref: {
            kind: isCheckout ? "project-checkout" : "git-worktree",
            key: `ws:host_local:/Users/example/work/wt-${w}`,
            label: `wt-${w}`,
            alias,
            branch: `feat/${w}`,
            environmentId: `env_${w}`,
            environmentIds: [`env_${w}`],
            path: `/Users/example/work/wt-${w}`,
            hostId: "host_local",
            diagnostic: null,
            managed: true,
            createdAt: fresh ? now - 60_000 : now - 30 * 86_400_000,
            dangling: false,
            lastActiveAt: now - 30 * 86_400_000,
          },
          openFamilyCount: openFamilies,
          isActiveWorkspace: isActive,
          hasOpenPullRequest: hasOpenPr,
          inManualOrder: inManual,
          now,
        });
        if (isCheckout || isActive || openFamilies > 0 || hasOpenPr || alias !== null || inManual || fresh) {
          assert.equal(tier, "primary");
        }
        if (tier === "primary") primary += 1;
        else inactive += 1;
      }
      assert.equal(primary + inactive, wtSampleCount);
    }
  });

  it("9a479d7 / 2becce5 / 8fcbe07: guarantees tab strip hysteresis and monotonic WAAPI motion math across 240 inputs", () => {
    const rng = mulberry32(0x8fcbe07);

    // Zero or negative widths never perturb current mode.
    assert.equal(nextWorkspaceTabStripCompact(false, 0), false);
    assert.equal(nextWorkspaceTabStripCompact(true, -12), true);

    for (let trial = 0; trial < 240; trial += 1) {
      let compact = rng() < 0.5;
      for (let step = 0; step < 6; step += 1) {
        const width =
          step % 3 === 0
            ? WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH +
              Math.floor(rng() * (WORKSPACE_TAB_STRIP_EXPAND_WIDTH - WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH))
            : Math.floor(rng() * 1400);
        const next = nextWorkspaceTabStripCompact(compact, width);
        if (width <= 0) {
          assert.equal(next, compact);
        } else if (width < WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH) {
          assert.equal(next, true);
        } else if (width >= WORKSPACE_TAB_STRIP_EXPAND_WIDTH) {
          assert.equal(next, false);
        } else {
          assert.equal(next, compact, "Width inside [520, 560) hysteresis band must never flip");
        }
        compact = next;
      }

      // WAAPI geometry + bezier monotonicity invariants.
      const stripLeft = Math.floor(rng() * 100);
      const stripTop = Math.floor(rng() * 40);
      const rowBottom = stripTop + 36 + Math.floor(rng() * 12);
      const activeBox = {
        left: stripLeft + Math.floor(rng() * 400),
        top: stripTop + 4,
        width: 24 + Math.floor(rng() * 240),
        height: 28,
      };
      const clipBox =
        rng() < 0.5
          ? null
          : {
              left: stripLeft + 20,
              right: stripLeft + 360,
            };

      const pill = slidingPillFrame({ left: stripLeft, top: stripTop }, activeBox, clipBox);
      assert.ok(Number.isFinite(pill.left) && Number.isFinite(pill.width) && pill.width >= 0);

      const shape = tabShapeFrame(
        { left: stripLeft, top: stripTop, bottom: rowBottom },
        activeBox,
        clipBox,
      );
      assert.ok(shape.width >= 0 && shape.height >= 0 && shape.top >= 0);

      const duration = 190;
      const slide = {
        from: shape,
        to: { ...shape, left: shape.left + 90, width: Math.max(40, shape.width - 10) },
        startedAt: 1_000,
        timelineStartTime: null,
        duration,
        leftDelay: 25,
        rightDelay: 0,
        easing: TAB_SHAPE_EASING,
      };
      let prevEased = 0;
      for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
        const curEased = easedProgress(frac, TAB_SHAPE_EASING);
        assert.ok(curEased >= prevEased && curEased >= 0 && curEased <= 1);
        prevEased = curEased;

        const edges = slideEdgesAt(slide, frac * (duration + 25));
        assert.ok(edges !== null && edges.width >= 0 && edges.right >= edges.left);
      }
      assert.equal(slideEdgesAt(slide, duration + 30), null);
    }
  });

  it("DESIGN.md: bb.harbor.view-state.v2 round-trips 240 random states cleanly and resists corruption", () => {
    const rng = mulberry32(0x222222);

    for (let trial = 0; trial < 240; trial += 1) {
      const state: HarborViewState = {
        surface: rng() < 0.3 ? "features" : "projects",
        scope: rng() < 0.5 ? "__all__" : rng() < 0.5 ? "__ungrouped__" : `grp_${trial % 5}`,
        filter: pick(rng, THREAD_FILTER_PRESETS),
        featureFilter: pick(rng, FEATURE_FILTER_PRESETS),
        featureSort: pick(rng, FEATURE_SORT_MODES),
        pinnedFeatures: [`feat_${trial % 3}`],
        collapsedGroups: [`grp_${trial % 4}`],
        collapsedProjects: [`proj_${trial % 5}`],
        expandedWorkspaces: [`ws_${trial % 6}`],
        expandedFamilies: [`thr_exp_${trial % 5}`],
        collapsedFamilies: [`thr_col_${trial % 5}`],
        archivedProjects: [`proj_arch_${trial % 3}`],
        expandedFeatures: [`feat_${trial % 4}`],
        expandedInactiveProjects: [`proj_inact_${trial % 3}`],
        parkedFeaturesOpen: rng() < 0.5,
        snoozedOpen: rng() < 0.5,
        settledOpen: rng() < 0.5,
      };

      let rawStored: string | null = null;
      const storage: ViewStateStorage = {
        getItem: (key) => (key === VIEW_STATE_STORAGE_KEY ? rawStored : null),
        setItem: (key, value) => {
          assert.equal(key, VIEW_STATE_STORAGE_KEY);
          rawStored = value;
        },
      };

      assert.equal(writeViewState(state, storage), true);
      const restored = readViewState(storage);
      assert.deepEqual(restored, state);
    }

    assert.deepEqual(decodeViewState(null), defaultViewState());
    assert.deepEqual(decodeViewState("{not-json"), defaultViewState());
    assert.deepEqual(decodeViewState(JSON.stringify({ version: 1, surface: "features" })), defaultViewState());
  });
});
