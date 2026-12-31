import { memo, useId, useState } from "react";
import {
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import { ProviderGlyph, type ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import {
  ThreadLocation,
  ThreadStateGlyph,
} from "@/components/inbox/row-controls";
import { familyStatusColor } from "@/components/inbox/family-status";
import { ThreadRowMenu } from "@/components/inbox/thread-menu-items";
import { useHarborViewState } from "@/components/inbox/view-state-context";
import { ThreadRowLink } from "@/components/inbox/thread-row-link";
import { useTreeActions } from "@/components/inbox/tree-row-handlers-context";
import { Icon } from "@bb-ui/icon";
import { isBotThread } from "@/lib/domain/bots";
import {
  layoutHostVisibility,
  shouldShowHostBadge,
} from "@/lib/domain/host-identity";
import { useListAutoAnimate } from "@/hooks/use-list-auto-animate";
import { useThreadActions } from "@/hooks/use-thread-actions";
import {
  branchHoldsThread,
  threadDisplayTitle,
  threadIsWorking,
  type FamilyBranch,
} from "@/lib/domain/inbox";
import { familyStatusPresentation } from "@/lib/domain/family-status";
import type { FamilyStatusPresentation } from "@/lib/domain/family-status";
import type { HarborPreferences } from "@/lib/domain/preferences";
import { relativeTimeLabel } from "@/lib/domain/relative-time";
import {
  layoutRowStatusLabel,
  layoutStatusDisplay,
} from "@/lib/domain/status-slot";
import { resolveFamilyExpanded } from "@/lib/domain/thread-management";
import {
  findSidebarRowItemPlacement,
  isSidebarRowCompact,
  isSidebarRowItemVisible,
} from "@/lib/domain/thread-row-layout";
import { cn } from "@/lib/ui/utils";

export const ChildThreadRow = memo(function ChildThreadRow({
  thread,
  branches,
  provider,
  providerInfoById,
  activeThreadId,
  isActive,
  onNavigate,
  now,
  preferences,
}: {
  thread: PluginSidebarThread;
  branches: readonly FamilyBranch[];
  provider?: ProviderGlyphInfo;
  providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  activeThreadId: string | null;
  isActive: boolean;
  onNavigate: () => void;
  now: number;
  preferences: HarborPreferences;
}) {
  const title = threadDisplayTitle(thread);
  const { layout } = useSidebarThreadSplit(thread.id);
  const viewState = useHarborViewState();
  const attachNestedListAutoAnimateRef =
    useListAutoAnimate<HTMLUListElement>();
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  const listId = useId();
  const actions = useThreadActions();
  const { primaryHostId, distinctHostCount, hostsById } = useTreeActions();
  const needsYou =
    thread.hasPendingInteraction || thread.indicator === "waiting-for-input";
  const isFailed = thread.indicator === "unread-error";
  const isWorking = !needsYou && !isFailed && threadIsWorking(thread);
  const rowLayout = preferences.sidebarRowLayout;
  const detailed = !isSidebarRowCompact(rowLayout);
  const statusDisplay = layoutStatusDisplay(rowLayout);
  const rowStatusLabel = layoutRowStatusLabel(rowLayout);
  const showChildBranch =
    isSidebarRowItemVisible(rowLayout, "branch") &&
    Boolean(thread.environment?.branchName);
  const childHostId = thread.host?.id ?? null;
  const hostVis = layoutHostVisibility(rowLayout);
  const showChildHost =
    thread.host !== null &&
    shouldShowHostBadge({
      mode: hostVis.mode,
      hostId: childHostId,
      primaryHostId: primaryHostId ?? null,
      distinctHostCount: distinctHostCount ?? 0,
    });
  const childIsRemote =
    childHostId !== null &&
    (primaryHostId ?? null) !== null &&
    childHostId !== primaryHostId;
  const childHostMeta =
    childHostId !== null ? (hostsById?.[childHostId] ?? null) : null;
  const showChildLocationLine = detailed && (showChildBranch || showChildHost);
  const showChildTime = detailed && isSidebarRowItemVisible(rowLayout, "time");
  const showChildProvider =
    detailed && isSidebarRowItemVisible(rowLayout, "provider");
  const childrenPlacement = findSidebarRowItemPlacement(rowLayout, "children");
  const showChildTree =
    childrenPlacement.visible && (childrenPlacement.form ?? "tree") === "tree";
  const nestedExpanded =
    showChildTree &&
    (branches.some((branch) => branchHoldsThread(branch, activeThreadId)) ||
      resolveFamilyExpanded({
        childCount: branches.length,
        forceExpanded: false,
        override: viewState.familyOverride(thread.id) ?? expandedOverride,
        defaultExpanded: preferences.defaultChildrenExpanded,
      }));
  const showChildStatusFlag =
    (needsYou || isFailed || isWorking) &&
    (rowStatusLabel === "always" ||
      (rowStatusLabel === "smart" && statusDisplay === "off"));
  const showChildRail =
    showChildStatusFlag || showChildTime || showChildProvider;
  const needsYouRowTint = needsYou && !isActive && layout === null;

  return (
    <ThreadRowMenu thread={thread}>
      <li className="relative list-none py-px">
        <span
          aria-hidden
          className={cn(
            "absolute -left-3 top-1/2 h-px w-3 transition-colors duration-150 ease-out motion-reduce:transition-none",
            !isWorking && "bg-sidebar-border",
          )}
          style={
            isWorking
              ? { backgroundColor: "var(--harbor-status-working)" }
              : undefined
          }
        />
        <div
          className={cn(
            "group/child @container relative flex min-w-0 items-center gap-1.5 rounded-md px-1.5",
            // A minimum, not a fixed height: with details in the row the
            // title and the branch line are two lines, and a fixed `h-6` let
            // them paint over the next row instead of growing the row.
            "min-h-6 py-0.5",
            isActive ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
            !isActive && layout !== null && "bg-sidebar-accent/25",
          )}
          style={
            needsYouRowTint ? { backgroundColor: NEEDS_YOU_ROW_TINT } : undefined
          }
        >
          <ThreadRowLink
            thread={thread}
            active={isActive}
            onNavigate={onNavigate}
            ariaLabel={title}
            className="rounded-md"
          />
          {statusDisplay === "off" ? null : isBotThread(thread) &&
            preferences.botStatusDisplay === "badge" ? (
            <button
              type="button"
              onClick={(event) => {
                actions.open(thread.id, {
                  split: event.metaKey || event.ctrlKey,
                });
                onNavigate();
              }}
              className="pointer-events-auto relative z-10 inline-flex size-4 shrink-0 items-center justify-center rounded border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <ProviderGlyph
                threadId={thread.id}
                providerId={thread.providerId}
                provider={provider}
                interactive={false}
                className="size-3.5 shrink-0"
                iconClassName="size-3.5"
              />
              {needsYou || isFailed || isWorking || thread.isUnread ? (
                <span
                  aria-hidden
                  data-harbor-bot-status-badge={
                    needsYou
                      ? "needs-you"
                      : isFailed
                        ? "failed"
                        : isWorking
                          ? "working"
                          : "unread"
                  }
                  className={cn(
                    "absolute -top-0.5 -right-0.5 size-1.5 rounded-full ring-[1.5px] ring-sidebar",
                    isWorking && "animate-pulse motion-reduce:animate-none",
                  )}
                  style={{
                    backgroundColor: familyStatusColor(
                      familyStatusPresentation(
                        needsYou
                          ? "needs-you"
                          : isFailed
                            ? "failed"
                            : isWorking
                              ? "working"
                              : "unread",
                      ),
                    ),
                  }}
                />
              ) : null}
            </button>
          ) : (
            <ThreadStateGlyph
              thread={thread}
              onClick={(event) => {
                actions.open(thread.id, {
                  split: event.metaKey || event.ctrlKey,
                });
                onNavigate();
              }}
            />
          )}
          <div className="pointer-events-none relative min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              {isBotThread(thread) &&
              (preferences.botStatusDisplay === "separate" ||
                statusDisplay === "off") ? (
                <ProviderGlyph
                  threadId={thread.id}
                  providerId={thread.providerId}
                  provider={provider}
                  interactive={false}
                  className="size-3.5 shrink-0"
                  iconClassName="size-3.5"
                />
              ) : null}
              <span
                title={title}
                className={cn(
                  "min-w-0 flex-1 truncate text-xs",
                  needsYou || isFailed || thread.isUnread
                    ? "font-medium text-foreground"
                    : "text-foreground/90",
                )}
              >
                {title}
              </span>
            </div>
            {showChildLocationLine ? (
              <div className="mt-0.5 flex h-3.5 min-w-0 items-center gap-1.5 text-2xs">
                <ThreadLocation
                  thread={thread}
                  showBranch={showChildBranch}
                  showHost={showChildHost}
                  hostMeta={childHostMeta}
                  remoteHost={childIsRemote}
                  compactHost={hostVis.compact}
                />
              </div>
            ) : null}
          </div>
          {showChildRail ? (
            <div className="pointer-events-none relative z-10 flex shrink-0 items-center gap-1.5 leading-none">
              {showChildStatusFlag ? (
                <ChildStatusFlag
                  status={familyStatusPresentation(
                    needsYou ? "needs-you" : isFailed ? "failed" : "working",
                  )}
                />
              ) : null}
              {showChildTime ? (
                <span className="flex h-4 items-center font-mono tabular-nums text-2xs text-muted-foreground/60">
                  {relativeTimeLabel(thread.updatedAt, now)}
                </span>
              ) : null}
              {showChildProvider && !isBotThread(thread) ? (
                <ProviderGlyph
                  threadId={thread.id}
                  providerId={thread.providerId}
                  provider={provider}
                />
              ) : null}
            </div>
          ) : null}
          {showChildTree && branches.length > 0 ? (
            <NestedDisclosure
              label={title}
              count={branches.length}
              expanded={nestedExpanded}
              controls={listId}
              onToggle={() => {
                const next = !nestedExpanded;
                setExpandedOverride(next);
                viewState.setFamilyOverride(thread.id, next);
              }}
            />
          ) : null}
        </div>
        {showChildTree && branches.length > 0 ? (
          <ul
            id={listId}
            ref={attachNestedListAutoAnimateRef}
            aria-label={`Agents for ${title}`}
            className={cn(
              "ml-3 flex flex-col transition-colors duration-150 ease-out motion-reduce:transition-none",
              nestedExpanded && "border-l-[1.5px] border-sidebar-border pl-2",
            )}
          >
            {nestedExpanded
              ? branches.map((branch) => (
                  <ChildThreadRow
                    key={branch.thread.id}
                    thread={branch.thread}
                    branches={branch.children}
                    provider={providerInfoById.get(branch.thread.providerId)}
                    providerInfoById={providerInfoById}
                    activeThreadId={activeThreadId}
                    isActive={branch.thread.id === activeThreadId}
                    onNavigate={onNavigate}
                    now={now}
                    preferences={preferences}
                  />
                ))
              : null}
          </ul>
        ) : null}
      </li>
    </ThreadRowMenu>
  );
});

function ChildStatusFlag({ status }: { status: FamilyStatusPresentation }) {
  return (
    <span
      data-harbor-child-status={status.kind}
      className="shrink-0 rounded bg-current/10 px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-[0.08em]"
      style={{ color: familyStatusColor(status) }}
    >
      {status.label}
    </span>
  );
}

const NEEDS_YOU_ROW_TINT = `color-mix(in srgb, ${familyStatusColor(
  familyStatusPresentation("needs-you"),
)} 12%, transparent)`;

function NestedDisclosure({
  label,
  count,
  expanded,
  controls,
  onToggle,
}: {
  label: string;
  count: number;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const noun = `child thread${count === 1 ? "" : "s"}`;
  const label2 = `${expanded ? "Hide" : "Show"} ${count} ${noun}`;
  return (
    <button
      type="button"
      title={`${label2} for ${label}`}
      aria-label={`${label2} for ${label}`}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      className="pointer-events-auto relative z-10 mr-0.5 flex h-5 shrink-0 items-center gap-0.5 rounded px-1 font-mono text-2xs tabular-nums text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span>{count}</span>
      <Icon
        name={expanded ? "ChevronUp" : "ChevronDown"}
        className="size-3"
        aria-hidden
      />
    </button>
  );
}
