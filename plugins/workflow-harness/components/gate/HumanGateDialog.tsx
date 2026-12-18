import { useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Pill } from "@bb-ui/pill";
import { Textarea } from "@bb-ui/textarea";
import type { HumanGateNodeSpec } from "../../lib/graph-ir.ts";
import type { ArtifactSummary } from "../../hooks/use-workflow-data.ts";

/**
 * One drawer for every human decision.
 *
 * Approval, clarification, P0 waiver, dispute, delivery sign-off, and input
 * forms all resolve here, because they all go through the same verified-client
 * RPC. A `ui_only` gate renders the lock notice first: chat and CLI callers are
 * refused by the server, so the notice is a fact about the contract, not a
 * warning the UI invented.
 */

export interface HumanGateDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly runId: string | null;
  readonly node: HumanGateNodeSpec | null;
  readonly artifacts: readonly ArtifactSummary[];
  /** Waive one artifact instead of resolving a gate node. */
  readonly waiveArtifactId?: string | null;
  readonly pending?: boolean;
  readonly error?: string | null;
  readonly onSubmit: (input: {
    readonly decision: "approve" | "reject" | "answer";
    readonly note?: string;
    readonly answers?: Readonly<Record<string, unknown>>;
  }) => Promise<boolean>;
  readonly onWaive: (artifactId: string, reason: string) => Promise<boolean>;
}

const GATE_LABELS: Record<HumanGateNodeSpec["gateKind"], string> = {
  approve_graph: "图审批",
  approval: "审批",
  clarification: "澄清回答",
  p0_waiver: "P0 豁免",
  dispute: "争议申诉",
  delivery_signoff: "交付签收",
  input_form: "表单输入",
};

function sourceLabel(source: HumanGateNodeSpec["payloadInputs"][number]["source"]): string {
  switch (source.kind) {
    case "run_input":
      return "运行输入";
    case "node_output":
      return `节点 ${source.nodeId} 的输出`;
    case "artifact":
      return `产物 ${source.artifactKind}`;
    case "git_diff":
      return "git diff";
    case "openspec_read":
      return "OpenSpec 变更";
    default:
      return "输入";
  }
}

export function HumanGateDialog({
  open,
  onOpenChange,
  runId,
  node,
  artifacts,
  waiveArtifactId = null,
  pending = false,
  error = null,
  onSubmit,
  onWaive,
}: HumanGateDialogProps) {
  const [note, setNote] = useState("");
  const [answers, setAnswers] = useState("{}");
  const [parseError, setParseError] = useState<string | null>(null);
  const waiving = waiveArtifactId !== null;
  const waived = artifacts.find((artifact) => artifact.artifactId === waiveArtifactId) ?? null;

  const openFindings = useMemo(
    () => artifacts.filter((artifact) => artifact.kind === "finding" && artifact.status === "open"),
    [artifacts],
  );
  const lockPolicy = waiving ? "ui_only" : (node?.policy ?? "ui_only");
  const needsAnswer =
    node !== null && (node.gateKind === "clarification" || node.gateKind === "input_form");

  const submit = async (decision: "approve" | "reject" | "answer") => {
    setParseError(null);
    let parsed: Record<string, unknown> | undefined;
    if (decision === "answer") {
      try {
        const value: unknown = JSON.parse(answers);
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          setParseError("回答必须是 JSON 对象");
          return;
        }
        parsed = value as Record<string, unknown>;
      } catch {
        setParseError("回答不是合法 JSON");
        return;
      }
    }
    const accepted = await onSubmit({
      decision,
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(parsed === undefined ? {} : { answers: parsed }),
    });
    if (accepted) {
      setNote("");
      onOpenChange(false);
    }
  };

  const approveWaiver = async () => {
    if (waiveArtifactId === null) return;
    const reason = note.trim();
    if (reason.length === 0) {
      setParseError("豁免必须写出理由");
      return;
    }
    const accepted = await onWaive(waiveArtifactId, reason);
    if (accepted) {
      setNote("");
      onOpenChange(false);
    }
  };

  const title = waiving ? "豁免一条 P0 finding" : `人工门禁：${node?.label ?? "待决事项"}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88dvh] min-w-0 flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader className="shrink-0">
          <DialogTitle className="min-w-0 truncate">{title}</DialogTitle>
          <DialogDescription>
            {waiving
              ? "P0 豁免只能在客户端完成，且必须留下理由。"
              : "决定由本客户端提交；线程与 CLI 无法代替人做这个决定。"}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {lockPolicy === "ui_only" ? (
            <Alert>
              <AlertTitle>UI-Only 安全锁 · 真实人类门禁</AlertTitle>
              <AlertDescription>
                服务器只接受来自本客户端的调用：聊天消息、`bb workflow-harness` CLI 与
                `wh_call` 工具都会被拒绝。这条锁在宿主侧校验，不是提示语。
              </AlertDescription>
            </Alert>
          ) : null}

          {waiving ? (
            <div className="space-y-1.5 rounded-md border border-destructive/30 bg-destructive/5 p-3">
              <p className="text-xs text-muted-foreground">目标产物</p>
              <p className="font-mono text-xs text-foreground">
                {waived?.artifactKey ?? waiveArtifactId}
              </p>
              <p className="text-xs text-muted-foreground">
                {waived ? `${waived.kind} · ${waived.status}` : "该产物记录尚未出现在本运行的产物列表里"}
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary">{GATE_LABELS[node?.gateKind ?? "approval"]}</Badge>
                <Badge variant="outline">{node?.gateKind}</Badge>
                <Badge variant={node?.policy === "ui_only" ? "default" : "outline"}>
                  策略 {node?.policy}
                </Badge>
                {node && node.payloadInputs.length === 0 ? (
                  <Badge variant="outline">无载荷绑定</Badge>
                ) : null}
              </div>

              {node && node.payloadInputs.length > 0 ? (
                <div className="space-y-1.5 rounded-md border border-border px-3 py-2">
                  <p className="text-xs font-medium text-muted-foreground">载荷绑定</p>
                  <ul className="space-y-1">
                    {node.payloadInputs.map((binding) => (
                      <li key={binding.as} className="flex min-w-0 items-center gap-1.5 text-xs">
                        <Pill variant="outline" size="sm">
                          {binding.as}
                        </Pill>
                        <span className="truncate text-muted-foreground">
                          ← {sourceLabel(binding.source)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {openFindings.length > 0 ? (
                <div className="space-y-1.5 rounded-md border border-border px-3 py-2">
                  <p className="text-xs font-medium text-muted-foreground">
                    本运行未关闭的 finding（{openFindings.length}）
                  </p>
                  <ul className="space-y-1">
                    {openFindings.slice(0, 8).map((artifact) => (
                      <li key={artifact.artifactId} className="min-w-0 text-xs">
                        <span className="font-mono text-foreground">{artifact.artifactKey}</span>
                        <span className="ml-1.5 text-muted-foreground">{artifact.kind}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {node?.formSchema ? (
                <div className="space-y-1 rounded-md border border-border px-3 py-2">
                  <p className="text-xs font-medium text-muted-foreground">表单结构</p>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-muted-foreground">
                    {JSON.stringify(node.formSchema, null, 2)}
                  </pre>
                </div>
              ) : null}

              {needsAnswer ? (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-foreground">结构化回答（JSON 对象）</p>
                  <Textarea
                    value={answers}
                    onChange={(event) => setAnswers(event.target.value)}
                    rows={4}
                    className="font-mono"
                    aria-label="结构化回答 JSON"
                  />
                </div>
              ) : null}
            </>
          )}

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-foreground">
              {waiving ? "豁免理由（必填）" : "决策备注（可选）"}
            </p>
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={3}
              aria-label={waiving ? "豁免理由" : "决策备注"}
              placeholder={waiving ? "写明为什么这条 P0 可以豁免，以及补救措施" : "写进审计流的一句话"}
            />
          </div>

          {parseError ? (
            <Alert variant="destructive">
              <AlertDescription>{parseError}</AlertDescription>
            </Alert>
          ) : null}
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </div>

        <DialogFooter className="shrink-0 pb-[env(safe-area-inset-bottom)]">
          {waiving ? (
            <>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={pending || runId === null}
                onClick={() => {
                  void approveWaiver();
                }}
              >
                {pending ? "提交中…" : "确认豁免"}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={pending || runId === null}
                onClick={() => {
                  void submit("reject");
                }}
              >
                拒绝
              </Button>
              {needsAnswer ? (
                <Button
                  type="button"
                  disabled={pending || runId === null}
                  onClick={() => {
                    void submit("answer");
                  }}
                >
                  {pending ? "提交中…" : "提交回答"}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending || runId === null}
                  onClick={() => onOpenChange(false)}
                >
                  取消
                </Button>
              )}
              {!needsAnswer ? (
                <Button
                  type="button"
                  disabled={pending || runId === null}
                  onClick={() => {
                    void submit("approve");
                  }}
                >
                  {pending ? "提交中…" : "批准"}
                </Button>
              ) : null}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
