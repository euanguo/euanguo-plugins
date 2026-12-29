import { useMemo, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  experimental_useQuestionFormHost,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Separator } from "@bb-ui/separator";
import { cn } from "../../../bb-ui/lib/utils.ts";
import {
  buildApprovalValue,
  formatApprovalActionLabel,
  formatBytes,
  formatDestinationLabel,
  parseApprovalPayload,
} from "../format.ts";

/**
 * Thread approval card (`pendingInteraction`, id: `"gangway-approval"`).
 * - Unfolded by default (AI-UX Iron Law #3)
 * - Escape NEVER commits approve/reject/cancel (AI-UX Iron Law #2)
 * - Submits `{ approved: true }` or `{ approved: false, fallbackIsolated: true }`
 *   aligned with `src/server/policy/approval.ts#isApprovedValue`.
 */
export function ApprovalCard({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const questionHost = experimental_useQuestionFormHost();
  const compact = questionHost.density === "compact";
  const payload = useMemo(
    () => parseApprovalPayload(interaction.payload),
    [interaction.payload],
  );
  const [pendingAction, setPendingAction] = useState<
    null | "approve" | "fallback" | "cancel"
  >(null);
  const [error, setError] = useState<string | null>(null);
  const busy = pendingAction !== null;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // AI-UX Iron Law #2: Escape ONLY releases focus; never denies or approves.
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      const target = event.target as HTMLElement | null;
      target?.blur?.();
    }
  }

  async function handleApprove() {
    if (busy) return;
    setPendingAction("approve");
    setError(null);
    try {
      await submit(buildApprovalValue("approve"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPendingAction(null);
    }
  }

  async function handleFallbackIsolated() {
    if (busy) return;
    setPendingAction("fallback");
    setError(null);
    try {
      await submit(buildApprovalValue("fallback_isolated"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPendingAction(null);
    }
  }

  async function handleCancel() {
    if (busy) return;
    setPendingAction("cancel");
    setError(null);
    try {
      await cancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPendingAction(null);
    }
  }

  if (!payload) {
    return (
      <Card data-question-form="true" onKeyDown={handleKeyDown}>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{interaction.title}</CardTitle>
          <CardDescription>未能识别的确认请求内容，请显式取消。</CardDescription>
        </CardHeader>
        <CardContent className="flex justify-end pt-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleCancel()}
          >
            取消
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-question-form="true" onKeyDown={handleKeyDown}>
      <CardHeader className={compact ? "pb-2" : "pb-3"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex min-w-0 items-center gap-2 text-sm font-medium">
            <Icon
              name="ShieldAlert"
              className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden="true"
            />
            <span className="truncate">
              {formatApprovalActionLabel(payload.action)}
            </span>
          </CardTitle>
          <Badge variant="secondary">待确认</Badge>
        </div>
        <CardDescription className="text-xs text-foreground">
          {payload.summary}
        </CardDescription>
      </CardHeader>

      <CardContent className={cn("space-y-3 pt-0", compact && "space-y-2.5")}>
        {/* Default unfolded decision context (AI-UX Iron Law #3) */}
        <div className="grid grid-cols-1 gap-2 rounded-md border border-border bg-muted/30 p-3 text-xs sm:grid-cols-2">
          <div>
            <span className="text-muted-foreground">流向：</span>
            <span className="font-medium text-foreground">
              {payload.sourceHostId} → {payload.targetHostId}
            </span>
          </div>
          <div>
            <span className="text-muted-foreground">写入方式：</span>
            <span className="font-medium text-foreground">
              {formatDestinationLabel(payload.destination)}
            </span>
          </div>
          <div>
            <span className="text-muted-foreground">预估线上流量：</span>
            <span className="font-medium tabular-nums text-foreground">
              {formatBytes(payload.estimatedWireBytes)}
            </span>
          </div>
          <div>
            <span className="text-muted-foreground">变更范围：</span>
            <span className="font-medium tabular-nums text-foreground">
              {payload.commitCount} 提交 · {payload.fileCount} 文件
            </span>
          </div>
        </div>

        {payload.reasons.length > 0 ? (
          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">需要确认的原因</p>
            <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
              {payload.reasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {payload.samplePaths.length > 0 ? (
          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">受影响路径样本</p>
            <div className="space-y-0.5 rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs text-muted-foreground">
              {payload.samplePaths.map((p) => (
                <div key={p} className="truncate">
                  {p}
                </div>
              ))}
              {payload.moreCount > 0 ? (
                <div className="pt-0.5 font-sans text-foreground">
                  + {payload.moreCount} more
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {payload.alternativeIsolatedOption ? (
          <p className="text-xs text-muted-foreground">
            安全替代方案：{payload.alternativeIsolatedOption}
          </p>
        ) : null}

        {error ? (
          <Alert variant="destructive">
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        ) : null}

        <Separator />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            按 Esc 仅收起焦点，不会提交拒绝或确认。
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void handleCancel()}
            >
              {pendingAction === "cancel" ? "正在取消…" : "取消"}
            </Button>
            {payload.alternativeIsolatedOption ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void handleFallbackIsolated()}
              >
                {pendingAction === "fallback" ? "正在切换…" : "改用隔离工作树"}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={busy}
              onClick={() => void handleApprove()}
            >
              {pendingAction === "approve" ? "正在确认…" : "确认继续"}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
