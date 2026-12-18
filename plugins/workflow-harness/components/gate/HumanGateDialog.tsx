import { useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bb-ui/dialog";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import type { HumanGateNodeSpec } from "../../lib/graph-ir.ts";
import type { ArtifactSummary } from "../../hooks/use-workflow-data.ts";

/**
 * One drawer for every human decision: approval, clarification, P0 waiver,
 * dispute, delivery sign-off, and input forms all resolve here, because they all
 * go through the same verified-client RPC. A `ui_only` gate renders the lock
 * notice first: chat and CLI callers are refused by the server, so the notice is
 * a fact about the contract, not a warning the UI invented. A gate that carries
 * a JSON-schema `formSchema` renders real text / switch / enum fields instead of
 * forcing the person to hand-write JSON, and a new target resets the form.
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
  approve_graph: "图审批", approval: "审批", clarification: "澄清回答",
  p0_waiver: "P0 豁免", dispute: "争议申诉", delivery_signoff: "交付签收", input_form: "表单输入",
};

function sourceLabel(source: HumanGateNodeSpec["payloadInputs"][number]["source"]): string {
  switch (source.kind) {
    case "run_input": return "运行输入";
    case "node_output": return `节点 ${source.nodeId} 的输出`;
    case "artifact": return `产物 ${source.artifactKind}`;
    case "git_diff": return "git diff";
    case "openspec_read": return "OpenSpec 变更";
    default: return "输入";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

type FieldKind = "text" | "boolean" | "enum";

interface FormField {
  readonly name: string;
  readonly label: string;
  readonly kind: FieldKind;
  readonly options: readonly string[];
}

/** The form schema is JSON Schema; only flat scalar fields are rendered. */
function formFieldsOf(schema: unknown): FormField[] {
  const properties = asRecord(asRecord(schema)?.["properties"]);
  if (!properties) return [];
  const fields: FormField[] = [];
  for (const [name, raw] of Object.entries(properties).slice(0, 12)) {
    const spec = asRecord(raw);
    if (!spec) continue;
    const label = typeof spec["title"] === "string" ? spec["title"] : name;
    if (spec["type"] === "boolean") fields.push({ name, label, kind: "boolean", options: [] });
    else if (Array.isArray(spec["enum"])) {
      const options = spec["enum"].filter((entry): entry is string => typeof entry === "string");
      if (options.length > 0) fields.push({ name, label, kind: "enum", options });
    } else if (typeof spec["type"] === "string") fields.push({ name, label, kind: "text", options: [] });
  }
  return fields;
}

function FormFieldRow({
  field, value, onChange,
}: {
  readonly field: FormField;
  readonly value: string | boolean | undefined;
  readonly onChange: (value: string | boolean) => void;
}) {
  if (field.kind === "boolean") {
    return (
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs text-foreground">{field.label}</span>
        <Switch checked={value === true} onCheckedChange={onChange} aria-label={field.label} />
      </div>
    );
  }
  if (field.kind === "enum") {
    return (
      <Select value={typeof value === "string" ? value : ""} onValueChange={onChange}>
        <SelectTrigger aria-label={field.label}><SelectValue placeholder={field.label} /></SelectTrigger>
        <SelectContent>
          {field.options.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
        </SelectContent>
      </Select>
    );
  }
  return (
    <Input value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)}
      aria-label={field.label} placeholder={field.label} />
  );
}

export function HumanGateDialog({
  open, onOpenChange, runId, node, artifacts, waiveArtifactId = null,
  pending = false, error = null, onSubmit, onWaive,
}: HumanGateDialogProps) {
  const waiving = waiveArtifactId !== null;
  const waived = artifacts.find((artifact) => artifact.artifactId === waiveArtifactId) ?? null;
  const fields = useMemo(() => formFieldsOf(node?.formSchema), [node?.formSchema]);
  /**
   * A different gate, form schema, or waiver target is a different decision:
   * keying the draft state on them makes switching targets start clean without
   * a reset effect that could paint one frame of the previous target's values.
   */
  interface GateForm { readonly key: string; readonly note: string; readonly answers: string; readonly values: Record<string, string | boolean>; readonly error: string | null }
  const targetKey = `${runId ?? ""}:${node?.id ?? ""}:${waiveArtifactId ?? ""}:${fields.map((field) => field.name).join(",")}`;
  const [form, setForm] = useState<GateForm>({ key: "", note: "", answers: "{}", values: {}, error: null });
  const current: GateForm = form.key === targetKey ? form : { key: targetKey, note: "", answers: "{}", values: {}, error: null };
  const update = (patch: Partial<Omit<GateForm, "key">>) => setForm({ ...current, ...patch });

  const openFindings = useMemo(
    () => artifacts.filter((artifact) => artifact.kind === "finding" && artifact.status === "open"),
    [artifacts],
  );
  const lockPolicy = waiving ? "ui_only" : (node?.policy ?? "ui_only");
  const needsAnswer = node !== null && (node.gateKind === "clarification" || node.gateKind === "input_form");

  const structuredAnswers = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const field of fields) {
      const value = current.values[field.name];
      if (field.kind === "boolean") out[field.name] = value === true;
      else if (typeof value === "string" && value.trim() !== "") out[field.name] = value;
    }
    return out;
  };

  const submit = async (decision: "approve" | "reject" | "answer") => {
    update({ error: null });
    let parsed: Record<string, unknown> | undefined;
    if (decision === "answer") {
      if (fields.length > 0) parsed = structuredAnswers();
      else {
        try {
          const value: unknown = JSON.parse(current.answers);
          if (asRecord(value) === null) {
            update({ error: "回答必须是 JSON 对象" });
            return;
          }
          parsed = value as Record<string, unknown>;
        } catch {
          update({ error: "回答不是合法 JSON" });
          return;
        }
      }
    }
    const accepted = await onSubmit({
      decision,
      ...(current.note.trim() ? { note: current.note.trim() } : {}),
      ...(parsed === undefined ? {} : { answers: parsed }),
    });
    if (accepted) onOpenChange(false);
  };

  const approveWaiver = async () => {
    if (waiveArtifactId === null) return;
    const reason = current.note.trim();
    if (reason.length === 0) {
      update({ error: "豁免必须写出理由" });
      return;
    }
    if (await onWaive(waiveArtifactId, reason)) onOpenChange(false);
  };

  const title = waiving ? "豁免一条 P0 finding" : `人工门禁：${node?.label ?? "待决事项"}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88dvh] min-w-0 flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader className="shrink-0">
          <DialogTitle className="min-w-0 truncate">{title}</DialogTitle>
          <DialogDescription>
            {waiving ? "P0 豁免只能在客户端完成，且必须留下理由。" : "决定由本客户端提交；线程与 CLI 无法代替人做这个决定。"}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {lockPolicy === "ui_only" ? (
            <Alert>
              <AlertTitle>UI-Only 安全锁 · 真实人类门禁</AlertTitle>
              <AlertDescription>
                服务器只接受来自本客户端的调用：聊天消息、`bb workflow-harness` CLI 与 `wh_call` 工具都会被拒绝。这条锁在宿主侧校验，不是提示语。
              </AlertDescription>
            </Alert>
          ) : null}

          {waiving ? (
            <div className="space-y-1.5 rounded-md border border-destructive/30 bg-destructive/5 p-3">
              <p className="text-xs text-muted-foreground">目标产物</p>
              <p className="break-all font-mono text-xs text-foreground">{waived?.artifactKey ?? waiveArtifactId}</p>
              <p className="text-xs text-muted-foreground">
                {waived ? `${waived.kind} · ${waived.status}` : "该产物记录尚未出现在本运行的产物列表里"}
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary">{GATE_LABELS[node?.gateKind ?? "approval"]}</Badge>
                <Badge variant="outline">{node?.gateKind}</Badge>
                <Badge variant={node?.policy === "ui_only" ? "default" : "outline"}>策略 {node?.policy}</Badge>
                {node && node.payloadInputs.length === 0 ? <Badge variant="outline">无载荷绑定</Badge> : null}
              </div>

              {node && node.payloadInputs.length > 0 ? (
                <p className="min-w-0 text-xs leading-5 text-muted-foreground">
                  载荷：
                  {node.payloadInputs.map((binding) => (
                    <span key={binding.as} className="mr-2 inline-flex items-center gap-1">
                      <Pill variant="outline" size="sm">{binding.as}</Pill>
                      ← {sourceLabel(binding.source)}
                    </span>
                  ))}
                </p>
              ) : null}

              {openFindings.length > 0 ? (
                <p className="min-w-0 text-xs leading-5 text-muted-foreground">
                  本运行未关闭的 finding（{openFindings.length}）：
                  <span className="font-mono">{openFindings.slice(0, 8).map((artifact) => artifact.artifactKey).join("、")}</span>
                </p>
              ) : null}

              {needsAnswer && fields.length > 0 ? (
                <div className="space-y-2 rounded-md border border-border px-3 py-2">
                  <p className="text-xs font-medium text-muted-foreground">表单输入</p>
                  {fields.map((field) => (
                    <FormFieldRow key={field.name} field={field} value={current.values[field.name]}
                      onChange={(next) => update({ values: { ...current.values, [field.name]: next } })} />
                  ))}
                </div>
              ) : null}

              {needsAnswer && fields.length === 0 ? (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-foreground">结构化回答（JSON 对象）</p>
                  <Textarea value={current.answers} onChange={(event) => update({ answers: event.target.value })}
                    rows={4} className="font-mono" aria-label="结构化回答 JSON" />
                </div>
              ) : null}
            </>
          )}

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-foreground">{waiving ? "豁免理由（必填）" : "决策备注（可选）"}</p>
            <Textarea value={current.note} onChange={(event) => update({ note: event.target.value })} rows={3}
              aria-label={waiving ? "豁免理由" : "决策备注"}
              placeholder={waiving ? "写明为什么这条 P0 可以豁免，以及补救措施" : "写进审计流的一句话"} />
          </div>

          {current.error ? <Alert variant="destructive"><AlertDescription>{current.error}</AlertDescription></Alert> : null}
          {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
        </div>

        <DialogFooter className="shrink-0 pb-[env(safe-area-inset-bottom)]">
          {waiving ? (
            <>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
              <Button type="button" variant="destructive" disabled={pending || runId === null}
                onClick={() => void approveWaiver()}>
                {pending ? "提交中…" : "确认豁免"}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" disabled={pending || runId === null}
                onClick={() => void submit("reject")}>
                拒绝
              </Button>
              {needsAnswer ? (
                <Button type="button" disabled={pending || runId === null} onClick={() => void submit("answer")}>
                  {pending ? "提交中…" : "提交回答"}
                </Button>
              ) : (
                <>
                  <Button type="button" variant="outline" disabled={pending || runId === null}
                    onClick={() => onOpenChange(false)}>
                    取消
                  </Button>
                  <Button type="button" disabled={pending || runId === null} onClick={() => void submit("approve")}>
                    {pending ? "提交中…" : "批准"}
                  </Button>
                </>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
