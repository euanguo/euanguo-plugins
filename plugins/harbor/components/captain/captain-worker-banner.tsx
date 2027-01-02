/**
 * Crisp single-line banner rendered above a crew thread's composer showing its
 * Captain, assignment origin (`Spawned` vs `Adopted · original parent kept`),
 * and direct `[Release]` / `[Go to Captain]` actions.
 */
import { useMemo, useState } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { useCaptainMutations, useCaptainState } from "@/hooks/use-captain";
import type { CaptainMemberOrigin } from "@/lib/domain/captain";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { errorMessage } from "@/lib/domain/rpc-error";

export function CaptainWorkerBannerView({
  captainTitle,
  origin,
  busy,
  onRelease,
  onGoToCaptain,
}: {
  readonly captainTitle: string;
  readonly origin: CaptainMemberOrigin;
  readonly busy: boolean;
  readonly onRelease: () => void;
  readonly onGoToCaptain: () => void;
}) {
  return (
    <div
      data-harbor-captain-worker=""
      className="harbor-captain-border harbor-captain-surface mb-1.5 flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Icon
          name="Compass"
          className="harbor-captain-text size-3.5 shrink-0"
          aria-hidden
        />
        <span className="truncate font-medium text-foreground">{captainTitle}</span>
        <Badge variant="outline" className="harbor-captain-badge shrink-0 text-[11px]">
          {origin === "spawned" ? "Spawned" : "Adopted · original parent kept"}
        </Badge>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={onRelease}
        >
          {busy ? "Releasing…" : "Release"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onGoToCaptain}
        >
          Go to Captain
        </Button>
      </div>
    </div>
  );
}

export function CaptainWorkerBanner({
  crewThreadId,
}: {
  readonly crewThreadId: string;
}) {
  const captainState = useCaptainState();
  const mutations = useCaptainMutations();
  const { threads } = useSidebarThreads();
  const navigate = useBbNavigate();
  const [busy, setBusy] = useState(false);

  const member = captainState.memberOfThread(crewThreadId);
  const captainTitle = useMemo(() => {
    if (member === undefined) return "Captain";
    const row = threads.find((thread) => thread.id === member.captainThreadId);
    return row ? threadDisplayTitle(row) : "Captain";
  }, [member, threads]);

  if (!captainState.settings.enabled || member === undefined) return null;

  const handleRelease = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await mutations.release({
        captainThreadId: member.captainThreadId,
        crewThreadId: member.crewThreadId,
      });
      toast.success("Released from Captain crew.");
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not release crew thread."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <CaptainWorkerBannerView
      captainTitle={captainTitle}
      origin={member.origin}
      busy={busy}
      onRelease={() => void handleRelease()}
      onGoToCaptain={() => navigate.toThread(member.captainThreadId)}
    />
  );
}
