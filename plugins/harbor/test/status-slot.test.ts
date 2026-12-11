import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { familyTitleClass } from "../lib/domain/family-status.ts";
import {
  compactDurationLabel,
  resolveStatusSlot,
  threadStatus,
} from "../lib/domain/status-slot.ts";

const MINUTE = 60_000;
const NOW = 10_000_000;

function makeThread(
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id: "thr_1",
    projectId: "proj_a",
    title: "Test thread",
    titleFallback: null,
    displayTitle: "Test thread",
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
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: "/projects/proj_a/threads/thr_1",
    isHidden: false,
    environment: null,
    host: null,
    createdAt: NOW - 30 * MINUTE,
    updatedAt: NOW - 12 * MINUTE,
    lastReadAt: null,
    latestAttentionAt: NOW - 12 * MINUTE,
    experimental_statusChangedAt: NOW - 12 * MINUTE,
    experimental_workEnvironmentIds: [],
    ...overrides,
  };
}

describe("orthogonal status-slot resolution and title hierarchy", () => {
  it("formats compact elapsed durations without text prefix", () => {
    assert.equal(compactDurationLabel(undefined, NOW), "<1m");
    assert.equal(compactDurationLabel(NOW - 20_000, NOW), "<1m");
    assert.equal(compactDurationLabel(NOW - 5 * MINUTE, NOW), "5m");
    assert.equal(compactDurationLabel(NOW - 120 * MINUTE, NOW), "2h");
  });

  it("hides redundant status badges in smart mode when left status dot/icon is shown", () => {
    const unread = makeThread({ isUnread: true, indicator: "unread-success" });
    assert.equal(threadStatus(unread)?.label, "Unread");
    assert.deepEqual(
      resolveStatusSlot({
        thread: unread,
        now: NOW,
        workingStartedAt: undefined,
        statusDisplay: "dot",
        rowStatusLabel: "smart",
      }),
      {
        kind: "age",
        text: "12m",
        tooltip: null,
        ariaLabel: null,
        tone: "age",
      },
    );

    const working = makeThread({ indicator: "runtime" });
    assert.deepEqual(
      resolveStatusSlot({
        thread: working,
        now: NOW,
        workingStartedAt: NOW - 5 * MINUTE,
        statusDisplay: "dot",
        rowStatusLabel: "smart",
      }),
      {
        kind: "duration",
        text: "5m",
        tooltip: "Working · 5m",
        ariaLabel: "Working · 5m",
        tone: "primary",
      },
    );

    const waiting = makeThread({
      hasPendingInteraction: true,
      indicator: "waiting-for-input",
    });
    assert.deepEqual(
      resolveStatusSlot({
        thread: waiting,
        now: NOW,
        workingStartedAt: undefined,
        statusDisplay: "icon",
        rowStatusLabel: "smart",
      }),
      {
        kind: "age",
        text: "12m",
        tooltip: "Needs you · 12m",
        ariaLabel: "Needs you, 12m",
        tone: "waiting-age",
      },
    );

    const failed = makeThread({ indicator: "unread-error" });
    assert.deepEqual(
      resolveStatusSlot({
        thread: failed,
        now: NOW,
        workingStartedAt: undefined,
        statusDisplay: "dot",
        rowStatusLabel: "smart",
      }),
      {
        kind: "age",
        text: "12m",
        tooltip: "Failed · 12m",
        ariaLabel: "Failed, 12m",
        tone: "failed-age",
      },
    );

    const draft = makeThread({ indicator: "draft" });
    assert.equal(
      resolveStatusSlot({
        thread: draft,
        now: NOW,
        workingStartedAt: undefined,
        statusDisplay: "dot",
        rowStatusLabel: "smart",
      }).text,
      "Draft",
    );
  });

  it("falls back to readable labels in smart mode when left status marker is off", () => {
    const unread = makeThread({ isUnread: true, indicator: "unread-success" });
    assert.equal(
      resolveStatusSlot({
        thread: unread,
        now: NOW,
        workingStartedAt: undefined,
        statusDisplay: "off",
        rowStatusLabel: "smart",
      }).text,
      "Unread",
    );

    const working = makeThread({ indicator: "workflow" });
    assert.equal(
      resolveStatusSlot({
        thread: working,
        now: NOW,
        workingStartedAt: NOW - 4 * MINUTE,
        statusDisplay: "off",
        rowStatusLabel: "smart",
      }).text,
      "Workflow · 4m",
    );
  });

  it("honors explicit always and off overrides for rowStatusLabel", () => {
    const working = makeThread({ indicator: "runtime" });
    const unread = makeThread({ isUnread: true, indicator: "unread-success" });

    assert.equal(
      resolveStatusSlot({
        thread: unread,
        now: NOW,
        workingStartedAt: undefined,
        statusDisplay: "dot",
        rowStatusLabel: "always",
      }).text,
      "Unread",
    );
    assert.equal(
      resolveStatusSlot({
        thread: working,
        now: NOW,
        workingStartedAt: NOW - 5 * MINUTE,
        statusDisplay: "dot",
        rowStatusLabel: "always",
      }).text,
      "Working · 5m",
    );

    assert.deepEqual(
      resolveStatusSlot({
        thread: working,
        now: NOW,
        workingStartedAt: NOW - 5 * MINUTE,
        statusDisplay: "off",
        rowStatusLabel: "off",
      }),
      {
        kind: "age",
        text: "12m",
        tooltip: null,
        ariaLabel: null,
        tone: "age",
      },
    );
  });

  it("assigns distinct typographic contrast tiers without horizontal width cost", () => {
    assert.equal(familyTitleClass("unread"), "font-medium text-foreground");
    assert.equal(familyTitleClass("needs-you"), "font-medium text-foreground");
    assert.equal(familyTitleClass("failed"), "font-medium text-foreground");
    assert.equal(familyTitleClass("working"), "text-foreground");
    assert.equal(familyTitleClass("inactive"), "text-foreground/90");
    assert.equal(familyTitleClass("stale"), "text-muted-foreground");
  });
});
