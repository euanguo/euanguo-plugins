import { useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Textarea } from "@bb-ui/textarea";
import { useRpc, type PluginPendingInteractionProps } from "@get-bb/plugin-sdk/app";
import { toRpcMethodName } from "../../lib/contracts.ts";
import { gateKindLabel } from "../ui/catalog-pickers.tsx";

/**
 * Inline gate card for `bb.ui.requestInput` requests whose renderer is
 * `workflow-harness-gate`. The card resolves the gate through the same
 * verified-client RPC the full dialog uses, then submits the decision so bb
 * closes the waiting form. An unknown payload renders a read-only notice.
 */
interface GatePayload {
  readonly runId: string;
  readonly nodeId: string;
  readonly visitIndex?: number;
  readonly gateKind?: string;
  readonly policy?: string;
  readonly label?: string;
  readonly title?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readPayload(value: unknown): GatePayload | null {
  const record = asRecord(value);
  if (!record) return null;
  const runId = typeof record["runId"] === "string" ? record["runId"] : "";
  const nodeId = typeof record["nodeId"] === "string" ? record["nodeId"] : "";
  if (!runId || !nodeId) return null;
  return {
    runId,
    nodeId,
    ...(typeof record["visitIndex"] === "number" ? { visitIndex: record["visitIndex"] } : {}),
    ...(typeof record["gateKind"] === "string" ? { gateKind: record["gateKind"] } : {}),
    ...(typeof record["policy"] === "string" ? { policy: record["policy"] } : {}),
    ...(typeof record["label"] === "string" ? { label: record["label"] } : {}),
    ...(typeof record["title"] === "string" ? { title: record["title"] } : {}) };
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return typeof error === "string" && error.trim() ? error : "门禁提交失败";
}

export function PendingGateCard({ interaction, submit, cancel }: PluginPendingInteractionProps) {
  const rpc = useRpc();
  const payload = readPayload(interaction.payload);
  const [note, setNote] = useState("");
  const [answers, setAnswers] = useState("{}");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!payload) {
    return (
      <div className="min-w-0 space-y-2 rounded-lg border border-border p-3">
        <p className="text-xs font-medium text-foreground">{interaction.title}</p>
        <Alert>
          <AlertDescription className="text-xs">
            这个请求没有 runId / nodeId，本插件无法把它当作门禁处理。请关闭后在 Workflow Harness 面板处理。
          </AlertDescription>
        </Alert>
        <Button type="button" size="sm" variant="outline" onClick={() => void cancel()}>
          关闭
        </Button>
      </div>
    );
  }

  const needsAnswer = payload.gateKind === "clarification" || payload.gateKind === "input_form";

  const decide = async (decision: "approve" | "reject" | "answer") => {
    setBusy(true);
    setError(null);
    try {
      const base = {
        runId: payload.runId,
        nodeId: payload.nodeId,
        ...(payload.visitIndex === undefined ? {} : { visitIndex: payload.visitIndex }),
        ...(note.trim() ? { note: note.trim() } : {}) };
      if (decision === "answer") {
        let parsed: unknown = {};
        try {
        parsed = JSON.parse(answers);
        } catch {
        setError("回答不是合法 JSON");
        return;
        }
        if (asRecord(parsed) === null) {
        setError("回答必须是 JSON 对象");
        return;
        }
        await rpc.call(toRpcMethodName("gate.answer"), { ...base, answers: parsed } as never);
      } else {
        const action = decision === "approve" ? "gate.approve" : "gate.reject";
        await rpc.call(toRpcMethodName(action), base as never);
      }
      await submit({ decision, runId: payload.runId, nodeId: payload.nodeId });
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-0 space-y-2 rounded-lg border border-border p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <p className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {payload.label ?? interaction.title}
        </p>
        {payload.gateKind ? <Badge variant="secondary">{gateKindLabel(payload.gateKind)}</Badge> : null}
        {payload.policy ? (
          <Badge variant="outline">{payload.policy === "ui_only" ? "仅限界面确认" : "允许会话确认"}</Badge>
        ) : null}
      </div>
      <p className="min-w-0 truncate font-mono text-[11px] text-subtle-foreground">{payload.runId} · {payload.nodeId}</p>
      <Input value={note} onChange={(event) => setNote(event.target.value)}
        aria-label="决策备注" placeholder="决策备注（可选）" />
      {needsAnswer ? (
        <Textarea value={answers} onChange={(event) => setAnswers(event.target.value)} rows={3}
          className="font-mono" aria-label="结构化回答 JSON" placeholder='{"question_id": "answer"}' />
      ) : null}
      {error ? <Alert variant="destructive"><AlertDescription className="text-xs">{error}</AlertDescription></Alert> : null}
      <div className="flex min-w-0 flex-wrap gap-1.5">
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void cancel()}>取消</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void decide("reject")}>拒绝</Button>
        {needsAnswer ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void decide("answer")}>
            {busy ? "提交中…" : "提交回答"}
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={busy} onClick={() => void decide("approve")}>
            {busy ? "提交中…" : "批准"}
          </Button>
        )}
      </div>
    </div>
  );
}
