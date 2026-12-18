import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { Switch } from "@bb-ui/switch";
import type { HumanGateKind } from "../../lib/domain-types.ts";
import type { GlobalPolicy, ProjectPolicy } from "../../lib/policy.ts";
import type { PolicyBundle, WorkflowActionState } from "../../hooks/use-workflow-data.ts";

/**
 * The hard policy layer.
 *
 * The global floor is read-only here; the project overlay starts from it, and a
 * project that loosens a cap is flagged in red with the exact field it touched.
 */

const GATE_KINDS: readonly HumanGateKind[] = [
  "approve_graph",
  "approval",
  "clarification",
  "p0_waiver",
  "dispute",
  "delivery_signoff",
  "input_form",
];

const CAP_FIELDS = [
  { key: "maxTotalNodes", label: "节点总量上限" },
  { key: "maxFanoutWidth", label: "扇出宽度上限" },
  { key: "maxLoopVisits", label: "回环次数上限" },
  { key: "maxCostUsd", label: "成本上限（USD）" },
  { key: "maxActiveDurationMin", label: "活跃时长上限（分钟）" },
] as const;

interface OverlayDraft {
  readonly numbers: Record<string, string>;
  readonly protectedGlobs: readonly string[];
  readonly uiOnlyGateKinds: readonly HumanGateKind[];
  readonly allowRelaxation: boolean;
}

function draftFrom(project: ProjectPolicy | null): OverlayDraft {
  const numbers: Record<string, string> = {};
  for (const field of CAP_FIELDS) {
    const value = project?.[field.key];
    numbers[field.key] = typeof value === "number" ? String(value) : "";
  }
  return {
    numbers,
    protectedGlobs: [...(project?.protectedGlobs ?? [])],
    uiOnlyGateKinds: [...(project?.uiOnlyGateKinds ?? [])],
    allowRelaxation: project?.allowRelaxation === true,
  };
}

function overlayOf(draft: OverlayDraft): ProjectPolicy {
  const overlay: Record<string, unknown> = {};
  for (const field of CAP_FIELDS) {
    const raw = draft.numbers[field.key]?.trim();
    if (!raw) continue;
    const value = Number(raw);
    if (Number.isFinite(value)) overlay[field.key] = value;
  }
  if (draft.protectedGlobs.length > 0) overlay["protectedGlobs"] = [...draft.protectedGlobs];
  if (draft.uiOnlyGateKinds.length > 0) overlay["uiOnlyGateKinds"] = [...draft.uiOnlyGateKinds];
  if (draft.allowRelaxation) overlay["allowRelaxation"] = true;
  return overlay as ProjectPolicy;
}

export function PolicyEditor({
  bundle,
  global,
  projectId,
  actions,
}: {
  readonly bundle: PolicyBundle;
  readonly global: GlobalPolicy;
  readonly projectId: string;
  readonly actions: WorkflowActionState;
}) {
  const [target, setTarget] = useState(projectId);
  const [draft, setDraft] = useState<OverlayDraft>(() => draftFrom(bundle.project));
  const [glob, setGlob] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setDraft(draftFrom(bundle.project));
  }, [bundle.project]);

  const relaxations = bundle.effective.relaxationWarnings;
  const applied = relaxations.filter((warning) => warning.applied);

  const save = async () => {
    setNotice(null);
    if (!target.trim()) {
      setNotice("需要项目 ID");
      return;
    }
    const result = await actions.updatePolicy(target.trim(), overlayOf(draft));
    if (result) {
      setNotice(
        result.effective.relaxationWarnings.length === 0
          ? "已保存并保持一致收紧"
          : `已保存，其中 ${result.effective.relaxationWarnings.length} 项被提示`,
      );
    }
  };

  return (
    <div className="min-w-0 space-y-3">
      {applied.length > 0 ? (
        <Alert variant="destructive">
          <AlertTitle>项目策略显式放宽了全局底线</AlertTitle>
          <AlertDescription>
            {applied.map((warning) => (
              <p key={`${warning.field}:${warning.requested}`} className="text-xs">
                {warning.field}: 请求 {warning.requested} → 生效 {warning.effective}
              </p>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}
      {relaxations.length > applied.length ? (
        <Alert>
          <AlertTitle>有放宽请求被拒绝</AlertTitle>
          <AlertDescription>
            {relaxations
              .filter((warning) => !warning.applied)
              .map((warning) => (
                <p key={`${warning.field}:${warning.requested}`} className="text-xs">
                  {warning.field}: 请求 {warning.requested} 被全局 {warning.effective} 覆盖
                </p>
              ))}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="rounded-lg border border-border p-3">
        <p className="text-xs font-semibold text-foreground">全局底线（只读）</p>
        <div className="mt-1 flex min-w-0 flex-wrap gap-1">
          {CAP_FIELDS.map((field) => (
            <Pill key={field.key} variant="outline" size="sm">
              {field.label} ≤ {String(global[field.key])}
            </Pill>
          ))}
          <Pill variant="outline" size="sm">
            门禁命令 {Object.keys(global.gates).length} 层
          </Pill>
        </div>
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          受保护 glob：{global.protectedGlobs.join("、") || "（空）"}
        </p>
        <p className="text-[11px] text-muted-foreground">
          ui_only 门禁：{global.uiOnlyGateKinds.join("、") || "（空）"}
        </p>
      </div>

      <div className="space-y-2 rounded-lg border border-border p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <p className="text-xs font-semibold text-foreground">项目收紧覆盖</p>
          <Input
            value={target}
            aria-label="项目 ID"
            placeholder="项目 ID"
            className="ml-auto w-48"
            onChange={(event) => setTarget(event.target.value)}
          />
        </div>

        <div className="grid min-w-0 gap-2 @min-[34rem]:grid-cols-3">
          {CAP_FIELDS.map((field) => (
            <div key={field.key} className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
              <span className="block truncate">{field.label}</span>
              <Input
                value={draft.numbers[field.key] ?? ""}
                aria-label={field.label}
                inputMode="decimal"
                placeholder="继承"
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    numbers: { ...draft.numbers, [field.key]: event.target.value },
                  })
                }
              />
            </div>
          ))}
        </div>

        <div className="space-y-1">
          <p className="text-[11px] text-muted-foreground">追加受保护 glob</p>
          <div className="flex min-w-0 flex-wrap gap-1">
            {draft.protectedGlobs.map((entry) => (
              <span key={entry} className="inline-flex min-w-0 items-center gap-0.5">
                <Pill variant="outline" size="sm">
                  {entry}
                </Pill>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`移除 glob ${entry}`}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      protectedGlobs: draft.protectedGlobs.filter((item) => item !== entry),
                    })
                  }
                >
                  移除
                </Button>
              </span>
            ))}
          </div>
          <Input
            value={glob}
            aria-label="新增受保护 glob"
            placeholder="例如 docs/**，回车添加"
            onChange={(event) => setGlob(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              const value = glob.trim();
              if (!value || draft.protectedGlobs.includes(value)) return;
              setDraft({ ...draft, protectedGlobs: [...draft.protectedGlobs, value] });
              setGlob("");
            }}
          />
        </div>

        <div className="space-y-1">
          <p className="text-[11px] text-muted-foreground">追加 ui_only 门禁种类</p>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {GATE_KINDS.map((kind) => {
              const on = draft.uiOnlyGateKinds.includes(kind);
              return (
                <Button
                  key={kind}
                  type="button"
                  size="sm"
                  variant={on ? "secondary" : "outline"}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      uiOnlyGateKinds: on
                        ? draft.uiOnlyGateKinds.filter((entry) => entry !== kind)
                        : [...draft.uiOnlyGateKinds, kind],
                    })
                  }
                >
                  {kind}
                </Button>
              );
            })}
          </div>
        </div>

        <div className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-destructive/30 px-2 py-1.5">
          <span className="min-w-0 text-[11px] text-destructive">
            允许本项目放宽全局底线（会写进 relaxationWarnings 并标红）
          </span>
          <Switch
            checked={draft.allowRelaxation}
            onCheckedChange={(checked) => setDraft({ ...draft, allowRelaxation: checked })}
            aria-label="允许放宽"
          />
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" disabled={actions.pending !== null} onClick={() => void save()}>
            保存项目策略
          </Button>
          {notice ? <span className="text-xs text-muted-foreground">{notice}</span> : null}
          {actions.error ? <span className="text-xs text-destructive">{actions.error}</span> : null}
          <Badge variant="outline" className="ml-auto">
            单调收紧为默认
          </Badge>
        </div>
      </div>
    </div>
  );
}
