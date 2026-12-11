import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import {
  activeWorkspaceConflictIds,
  classifyHostDeviceKind,
  inferPrimaryHostId,
  shortHostLabel,
  shouldShowHostBadge,
} from "../lib/domain/host-identity.ts";
import type { WorkspacePaths } from "../lib/domain/workspace.ts";

function thread(
  id: string,
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id,
    projectId: "proj_a",
    title: id,
    titleFallback: null,
    displayTitle: id,
    parentThreadId: null,
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: `/projects/proj_a/threads/${id}`,
    isHidden: false,
    environment: null,
    host: null,
    createdAt: 0,
    updatedAt: 0,
    lastReadAt: null,
    latestAttentionAt: 0,
    experimental_statusChangedAt: 0,
    experimental_workEnvironmentIds: [],
    ...overrides,
  };
}

describe("host identity & conflict detection", () => {
  it("classifies laptop, desktop, cloud, and server archetypes cleanly", () => {
    assert.equal(classifyHostDeviceKind({ name: "MacBook-Pro" }), "laptop");
    assert.equal(classifyHostDeviceKind({ name: "home-studio" }), "desktop");
    assert.equal(classifyHostDeviceKind({ name: "dev-mac-mini" }), "desktop");
    assert.equal(
      classifyHostDeviceKind({
        name: "builder",
        hostMeta: { type: "ephemeral", machineProviderId: null },
      }),
      "cloud",
    );
    assert.equal(
      classifyHostDeviceKind({
        name: "box",
        hostMeta: { type: "persistent", machineProviderId: "cloud-vm" },
      }),
      "cloud",
    );
    assert.equal(classifyHostDeviceKind({ name: "build-node-1" }), "server");
  });

  it("prefers explicit serverHostId, else falls back to highest-weighted persistent host", () => {
    const paths: WorkspacePaths = {
      environments: {},
      projects: {
        p1: { projectId: "p1", sourcePath: "/repo/a", sourceHostId: "host_studio" },
        p2: { projectId: "p2", sourcePath: "/repo/b", sourceHostId: "host_laptop" },
      },
      hosts: {
        host_studio: { id: "host_studio", name: "studio", type: "persistent" },
        host_laptop: { id: "host_laptop", name: "laptop", type: "persistent" },
        host_cloud: { id: "host_cloud", name: "cloud-vm", type: "ephemeral" },
      },
    };
    const threads = [
      thread("t1", { host: { id: "host_laptop", name: "laptop", experimental_icon: "Laptop" } }),
      thread("t2", { host: { id: "host_laptop", name: "laptop", experimental_icon: "Laptop" } }),
      thread("t3", { host: { id: "host_cloud", name: "cloud-vm", experimental_icon: "Cloud" } }),
      thread("t4", { host: { id: "host_cloud", name: "cloud-vm", experimental_icon: "Cloud" } }),
      thread("t5", { host: { id: "host_cloud", name: "cloud-vm", experimental_icon: "Cloud" } }),
    ];

    const fromServer = inferPrimaryHostId({
      threads,
      paths,
      hosts: paths.hosts,
      serverHostId: "host_studio",
    });
    assert.equal(fromServer.primaryHostId, "host_studio");
    assert.equal(fromServer.distinctHostCount, 3);

    const byWeight = inferPrimaryHostId({
      threads,
      paths,
      hosts: paths.hosts,
      serverHostId: null,
    });
    assert.equal(byWeight.primaryHostId, "host_laptop");
  });

  it("enforces remote-only, always, and off host badge policies", () => {
    assert.equal(
      shouldShowHostBadge({
        mode: "off",
        hostId: "host_2",
        primaryHostId: "host_1",
        distinctHostCount: 2,
      }),
      false,
    );
    assert.equal(
      shouldShowHostBadge({
        mode: "always",
        hostId: "host_1",
        primaryHostId: "host_1",
        distinctHostCount: 1,
      }),
      true,
    );
    assert.equal(
      shouldShowHostBadge({
        mode: "remote-only",
        hostId: "host_1",
        primaryHostId: "host_1",
        distinctHostCount: 1,
      }),
      false,
    );
    assert.equal(
      shouldShowHostBadge({
        mode: "remote-only",
        hostId: "host_1",
        primaryHostId: "host_1",
        distinctHostCount: 2,
      }),
      false,
    );
    assert.equal(
      shouldShowHostBadge({
        mode: "remote-only",
        hostId: "host_2",
        primaryHostId: "host_1",
        distinctHostCount: 2,
      }),
      true,
    );
  });

  it("detects workspaces with two or more active/waiting non-archived threads", () => {
    const conflicts = activeWorkspaceConflictIds([
      thread("w1", {
        indicator: "runtime",
        environment: { id: "env_shared" } as PluginSidebarThread["environment"],
      }),
      thread("w2", {
        hasPendingInteraction: true,
        environment: { id: "env_shared" } as PluginSidebarThread["environment"],
      }),
      thread("idle_only", {
        indicator: "runtime",
        environment: { id: "env_single" } as PluginSidebarThread["environment"],
      }),
      thread("idle_2", {
        indicator: "none",
        environment: { id: "env_single" } as PluginSidebarThread["environment"],
      }),
      thread("archived_worker", {
        indicator: "runtime",
        isArchived: true,
        environment: { id: "env_single" } as PluginSidebarThread["environment"],
      }),
    ]);

    assert.equal(conflicts.has("env_shared"), true);
    assert.equal(conflicts.has("env_single"), false);
  });

  it("detects conflicts across secondary experimental_workEnvironmentIds without self-conflicting", () => {
    const conflicts = activeWorkspaceConflictIds([
      thread("server_a", {
        indicator: "runtime",
        environment: null,
        experimental_workEnvironmentIds: ["env_primary", "env_secondary", "env_primary"],
      }),
      thread("worker_b", {
        indicator: "runtime",
        environment: { id: "env_secondary" } as PluginSidebarThread["environment"],
      }),
    ]);

    assert.equal(conflicts.has("env_secondary"), true);
    assert.equal(conflicts.has("env_primary"), false);
  });

  it("formats short host labels without leaking domain suffix", () => {
    assert.equal(shortHostLabel("studio"), "studio");
    assert.equal(shortHostLabel("example-host.local"), "example-host");
    assert.equal(shortHostLabel("very-long-workstation-name"), "very-long-wor…");
  });
});
