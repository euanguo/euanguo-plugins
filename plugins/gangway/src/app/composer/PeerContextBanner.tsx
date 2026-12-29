import { useState } from "react";
import {
  experimental_showErrorToast,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { GANGWAY_ICON_NAME } from "../constants.ts";
import {
  formatPeerMentionLabel,
  stripPeerMentionsFromDraft,
} from "../format.ts";
import {
  setOptimisticThreadBinding,
  useGangwayDraftPeerMentions,
  useGangwayRpc,
  useGangwayThreadSummary,
  useGangwayTopology,
} from "../hooks/use-gangway-rpc.ts";

/**
 * Bare composer banner (`chrome: "bare"`).
 * Renders `null` (0 height, 0 visual noise) unless a sticky thread binding is
 * active or the draft holds at least one `gangway-peer` mention chip.
 */
export function PeerContextBanner() {
  const composer = useComposer();
  const rpc = useGangwayRpc();
  const threadId =
    composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const draftMentions = useGangwayDraftPeerMentions(composer);
  const summary = useGangwayThreadSummary(threadId, {
    enabled: Boolean(threadId),
  });
  const topology = useGangwayTopology({
    enabled: draftMentions.length > 0 || Boolean(summary.binding?.sticky),
  });
  const [removing, setRemoving] = useState(false);

  const stickyBinding = summary.binding?.sticky ? summary.binding : null;
  if (!stickyBinding && draftMentions.length === 0) {
    return null;
  }

  const resolveHostLabel = (hostId: string) =>
    topology.machines.find((m) => m.hostId === hostId)?.label ?? hostId;

  const primaryLabel = stickyBinding
    ? formatPeerMentionLabel(
        resolveHostLabel(stickyBinding.peerHostId),
        stickyBinding.peerBranch,
      )
    : draftMentions[0]!.label;

  const extraCount =
    (stickyBinding ? draftMentions.length : Math.max(0, draftMentions.length - 1));
  const isRefreshing = summary.isRefreshing || topology.isRefreshing;

  async function handleRefresh() {
    await Promise.all([
      topology.refresh(true),
      threadId ? summary.refresh(true) : Promise.resolve(),
    ]);
  }

  async function handleRemove() {
    setRemoving(true);
    try {
      if (draftMentions.length > 0) {
        composer.replace((current) => stripPeerMentionsFromDraft(current));
      }
      if (threadId && stickyBinding) {
        await rpc.call("threadPeerBindingSet", {
          threadId,
          binding: null,
        });
        setOptimisticThreadBinding(threadId, null);
      }
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "移除对端上下文失败",
      });
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <Icon
          name={GANGWAY_ICON_NAME}
          className="size-3.5 shrink-0 text-primary"
          aria-hidden="true"
        />
        <span className="truncate text-foreground">
          已挂载对端上下文：{primaryLabel}
        </span>
        {extraCount > 0 ? (
          <span className="shrink-0 text-muted-foreground">+{extraCount}</span>
        ) : null}
        {stickyBinding ? (
          <span className="shrink-0 text-muted-foreground">· 线程固定</span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isRefreshing || removing}
          onClick={() => void handleRefresh()}
        >
          {isRefreshing ? "刷新中" : "刷新"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={removing}
          onClick={() => void handleRemove()}
        >
          移除
        </Button>
      </div>
    </div>
  );
}
