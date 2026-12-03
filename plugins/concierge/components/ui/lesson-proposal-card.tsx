import { useState } from "react";
import {
  experimental_Diff as NativeDiff,
  experimental_showErrorToast,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import { formatUnifiedPatch } from "../../lib/domain/soul-interview.ts";
import type { LessonProposalDto } from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { useConciergeLocale } from "./locale-context.tsx";

export function LessonProposalCard({
  proposal,
  currentSoulInstructions = "",
  onUpdated,
}: {
  proposal: LessonProposalDto;
  currentSoulInstructions?: string;
  onUpdated: () => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const [showDiff, setShowDiff] = useState(false);
  const [busy, setBusy] = useState(false);

  const afterText =
    proposal.targetKind === "soul_append"
      ? `${currentSoulInstructions.trim()}\n- ${proposal.proposedContent.trim()}`.trim()
      : proposal.proposedContent.trim();

  async function handleAccept() {
    setBusy(true);
    try {
      await rpc.call("acceptLessonProposal", { proposalId: proposal.id });
      onUpdated();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to accept lesson proposal",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDismiss() {
    setBusy(true);
    try {
      await rpc.call("dismissLessonProposal", { proposalId: proposal.id });
      onUpdated();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to dismiss lesson proposal",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="border-amber-500/35 bg-amber-500/5">
      <CardContent className="space-y-2 p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge className="concierge-badge-warning text-[10px]">
                {proposal.targetKind === "soul_append"
                  ? t("lessonTargetSoul")
                  : t("lessonTargetMemory")}
              </Badge>
              <span className="truncate text-xs font-semibold">
                {proposal.title}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {proposal.rationale}
            </p>
            {!showDiff ? (
              <p className="rounded bg-background/80 px-2 py-1.5 text-xs">
                {proposal.proposedContent}
              </p>
            ) : null}
          </div>
        </div>

        {showDiff ? (
          <div className="overflow-hidden rounded-md border border-border/70 bg-background">
            <div className="border-b border-border/60 bg-muted/40 px-2.5 py-1 text-[11px] font-mono text-muted-foreground">
              {proposal.targetKind === "soul_append" ? "soul.md" : "memory.md"}
            </div>
            <NativeDiff
              patch={formatUnifiedPatch(
                proposal.targetKind === "soul_append"
                  ? currentSoulInstructions
                  : "",
                afterText,
                proposal.targetKind === "soul_append" ? "soul.md" : "memory.md",
              )}
              path={proposal.targetKind === "soul_append" ? "soul.md" : "memory.md"}
              view="unified"
              overflow="wrap"
              showLineNumbers={false}
            />
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setShowDiff((prev) => !prev)}
          >
            {showDiff
              ? locale === "zh"
                ? "收起 Diff"
                : "Hide Diff"
              : t("lessonPreviewDiff")}
          </Button>
          {proposal.status === "pending" ? (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                disabled={busy}
                onClick={() => void handleDismiss()}
              >
                {t("lessonDismiss")}
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-7 text-xs"
                disabled={busy}
                onClick={() => void handleAccept()}
              >
                {t("lessonAccept")}
              </Button>
            </div>
          ) : (
            <Badge variant="secondary" className="text-[10px]">
              {proposal.status}
            </Badge>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
