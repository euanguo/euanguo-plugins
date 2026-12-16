import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import type { RunDetail } from "../../lib/schemas.ts";

export interface ParentOversightPanelProps {
  readonly detail: RunDetail;
  readonly busy: string | null;
  readonly compact?: boolean;
  readonly onRunAction: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}

export function ParentOversightPanel({
  detail,
  busy,
  compact = false,
  onRunAction,
}: ParentOversightPanelProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const { run, waves } = detail;

  const isMilestonePending =
    run.status === "waiting_approval" &&
    run.parentOversightStatus === "awaiting_milestone_review";
  const isDeliveryPending =
    run.status === "waiting_approval" &&
    run.parentOversightStatus === "awaiting_delivery_signoff";
  const focusItems = run.parentReviewFocus ?? [];

  const [note, setNote] = useState("");
  const [focusDraft, setFocusDraft] = useState("");
  const [showRemForm, setShowRemForm] = useState(false);
  const [remSeverity, setRemSeverity] = useState<"P0" | "P1">("P1");
  const [remFile, setRemFile] = useState("");
  const [remTitle, setRemTitle] = useState("");
  const [remDetail, setRemDetail] = useState("");
  const [remFix, setRemFix] = useState("");

  if (!isMilestonePending && !isDeliveryPending && focusItems.length === 0) {
    return null;
  }

  const declaredOutOfScope = waves.flatMap((w) =>
    (w.outOfScopeJustifications ?? []).map((j) => ({
      waveKey: w.waveKey || `w${w.seq}`,
      ...j,
    })),
  );

  const handleRequestRemediation = async () => {
    if (!remTitle.trim() || !remDetail.trim()) return;
    await onRunAction("oversight-remediation", () =>
      rpc.call("requestParentRemediation", {
        runId: run.id,
        summary: note.trim() || undefined,
        findings: [
          {
            severity: remSeverity,
            file: remFile.trim() || null,
            title: remTitle.trim(),
            detail: remDetail.trim(),
            fix: remFix.trim() || undefined,
          },
        ],
      }),
    );
    setShowRemForm(false);
    setRemFile("");
    setRemTitle("");
    setRemDetail("");
    setRemFix("");
    setNote("");
  };

  return (
    <div className="space-y-3">
      {isMilestonePending || isDeliveryPending ? (
        <Card className="sh-surface-warning">
          <CardHeader className={compact ? "p-3 pb-2" : "pb-3"}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-1.5 text-sm">
                <Icon name="ShieldCheck" className="size-4" />
                {isDeliveryPending
                  ? "主线程最终交付终验待签收"
                  : "主线程里程碑架构复核待放行"}
              </CardTitle>
              <Pill variant="secondary" size="sm" className="sh-badge-warning">
                {isDeliveryPending ? "归档前终验" : "盲审前复核"}
              </Pill>
            </div>
            <CardDescription>
              {isDeliveryPending
                ? "盲审与门禁已全部通过。确认原始需求与架构质量无凑数/绕过后签收，立即归档并创建本地提交；若发现问题可直接打回整改。"
                : "全部波次已合入完成。可快速核对越界改动与架构大方向，放行进入异构盲审（可附带必查清单），或直接打回整改。"}
            </CardDescription>
          </CardHeader>
          <CardContent className={compact ? "space-y-2.5 p-3 pt-0" : "space-y-3 pt-0"}>
            {declaredOutOfScope.length > 0 ? (
              <div className="space-y-1 rounded-md border border-border/80 bg-background/90 p-2.5 text-xs">
                <div className="font-medium text-foreground">
                  已申报越界架构修改 ({declaredOutOfScope.length})
                </div>
                <ul className="space-y-1 text-muted-foreground">
                  {declaredOutOfScope.slice(0, 6).map((item) => (
                    <li key={`${item.waveKey}:${item.file}`} className="sh-wrap-safe">
                      <span className="font-mono text-foreground">{item.file}</span>{" "}
                      <span>
                        ({item.waveKey}/{item.category}) — {item.reason}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor={`sh-oversight-note-${run.id}`} className="text-xs">
                {isDeliveryPending ? "签收说明（可选）" : "架构复核说明（可选）"}
              </Label>
              <Input
                id={`sh-oversight-note-${run.id}`}
                placeholder={
                  isDeliveryPending
                    ? "例如：全部 P0/P1 均通过正规分层修复，无脏绕过"
                    : "例如：整体分层清晰，进入双模型盲审"
                }
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>

            {isMilestonePending ? (
              <div className="space-y-1.5">
                <Label htmlFor={`sh-oversight-focus-${run.id}`} className="text-xs">
                  向盲审追加必查架构焦点（可选，每行一条）
                </Label>
                <Textarea
                  id={`sh-oversight-focus-${run.id}`}
                  rows={2}
                  placeholder="例如：核查只读门禁脚本未被改成自动重编译"
                  value={focusDraft}
                  onChange={(e) => setFocusDraft(e.target.value)}
                />
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2">
              {isDeliveryPending ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() =>
                    void onRunAction("oversight-approve-delivery", async () => {
                      await rpc.call("approveParentDelivery", {
                        runId: run.id,
                        note: note.trim() || undefined,
                      });
                      setNote("");
                    })
                  }
                >
                  <Icon name="Check" />
                  签收并归档提交
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => {
                    const extraFocus = focusDraft
                      .split("\n")
                      .map((line) => line.trim())
                      .filter((line) => line.length >= 4);
                    void onRunAction("oversight-approve-milestone", async () => {
                      await rpc.call("approveParentMilestone", {
                        runId: run.id,
                        note: note.trim() || undefined,
                        ...(extraFocus.length > 0 ? { reviewFocus: extraFocus } : {}),
                      });
                      setNote("");
                      setFocusDraft("");
                    });
                  }}
                >
                  <Icon name="Check" />
                  放行进入盲审
                </Button>
              )}

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => setShowRemForm((v) => !v)}
              >
                <Icon name="AlertTriangle" />
                {showRemForm ? "取消打回" : "发现问题 · 打回整改"}
              </Button>
            </div>

            {showRemForm ? (
              <div className="space-y-2 rounded-md border border-border bg-background/90 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={remSeverity}
                    onValueChange={(v) => setRemSeverity(v as "P0" | "P1")}
                  >
                    <SelectTrigger className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent data-bb-plugin="spec-harness">
                      <SelectItem value="P0">P0</SelectItem>
                      <SelectItem value="P1">P1</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    className="min-w-0 flex-1"
                    placeholder="涉及文件路径（可选，如 scripts/check-artifacts.ts）"
                    value={remFile}
                    onChange={(e) => setRemFile(e.target.value)}
                  />
                </div>
                <Input
                  placeholder="缺陷标题（必填）"
                  value={remTitle}
                  onChange={(e) => setRemTitle(e.target.value)}
                />
                <Textarea
                  rows={2}
                  placeholder="问题描述与架构违规根因（必填）"
                  value={remDetail}
                  onChange={(e) => setRemDetail(e.target.value)}
                />
                <Input
                  placeholder="整改指导（可选）"
                  value={remFix}
                  onChange={(e) => setRemFix(e.target.value)}
                />
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busy !== null || !remTitle.trim() || !remDetail.trim()}
                    onClick={() => void handleRequestRemediation()}
                  >
                    提交阻塞项并进入整改
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {focusItems.length > 0 && run.status !== "completed" ? (
        <div className="rounded-lg border border-border bg-card px-3 py-2 text-xs">
          <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
            <Icon name="Target" className="size-3.5 text-primary" />
            <span>主线程置顶必查架构焦点 ({focusItems.length})</span>
          </div>
          <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
            {focusItems.map((item) => (
              <li key={item} className="sh-wrap-safe">
                {item}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
