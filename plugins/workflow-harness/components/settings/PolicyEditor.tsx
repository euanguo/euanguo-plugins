import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import type { GateTier, UiOnlyLockKind } from "../../lib/domain-types.ts";
import type { GateCommands, GlobalPolicy, ProjectPolicy } from "../../lib/policy-schema.ts";
import type { PolicyBundle, WorkflowActionState } from "../../hooks/use-workflow-data.ts";
import { gateCommandsText, parseGateCommands, UI_ONLY_LOCK_LABELS } from "../../hooks/catalog-logic.ts";

/** Hard policy editor adapted to v2 monotonic floor + opt-in UI-only locks. */

const UI_LOCKS: readonly UiOnlyLockKind[] = ["p0_waiver", "policy_relaxation", "delivery_signoff"];
const TIERS: readonly { tier: GateTier; label: string; hint: string }[] = [
  { tier: "fast", label: "快速检查", hint: "每次改动都跑：lint、类型检查、单测" },
  { tier: "milestone", label: "里程碑门禁", hint: "交付前跑：集成测试、构建" },
  { tier: "holdout", label: "最终验收", hint: "收敛前跑：端到端、验收脚本" },
];
const CAP_FIELDS = [
  { key: "maxReviewSeats", label: "盲审席位上限" },
  { key: "maxOpenWorktrees", label: "并发 Worktree 上限" },
  { key: "maxActiveDurationMin", label: "活跃时长上限（分钟）" },
  { key: "gateReuseMaxAgeMin", label: "同指纹复用上限（分钟）" },
] as const;

type NumberDraft = Readonly<Record<string, string>>;
interface GateDraft { readonly fast: string; readonly milestone: string; readonly holdout: string }
interface Draft {
  readonly numbers: NumberDraft;
  readonly protectedGlobs: readonly string[];
  readonly uiOnlyLocks: readonly UiOnlyLockKind[];
  readonly allowRelaxation: boolean;
  readonly gates: GateDraft;
}

function draftGates(gates: GateCommands | undefined): GateDraft {
  return {
    fast: gateCommandsText(gates?.fast),
    milestone: gateCommandsText(gates?.milestone),
    holdout: gateCommandsText(gates?.holdout),
  };
}
function gatesOf(draft: GateDraft): GateCommands {
  const gates: GateCommands = {};
  for (const { tier } of TIERS) {
    const commands = parseGateCommands(draft[tier]);
    if (commands.length > 0) gates[tier] = commands;
  }
  return gates;
}
function numbersFrom(source: Partial<Record<string, unknown>>): NumberDraft {
  const out: Record<string, string> = {};
  for (const field of CAP_FIELDS) {
    const value = source[field.key];
    out[field.key] = typeof value === "number" ? String(value) : "";
  }
  return out;
}
function numbersOf(draft: NumberDraft): Record<string, number> {
  const out: Record<string, number> = {};
  for (const field of CAP_FIELDS) {
    const raw = draft[field.key]?.trim();
    if (!raw) continue;
    const value = Number(raw);
    if (Number.isFinite(value)) out[field.key] = value;
  }
  return out;
}
function draftOf(policy: ProjectPolicy | GlobalPolicy | null): Draft {
  return {
    numbers: numbersFrom(policy ?? {}),
    protectedGlobs: [...(policy?.protectedGlobs ?? [])],
    uiOnlyLocks: [...(policy?.uiOnlyLocks ?? [])],
    allowRelaxation: policy !== null && "allowRelaxation" in policy && policy.allowRelaxation === true,
    gates: draftGates(policy?.gates),
  };
}
function overlayOf(draft: Draft): ProjectPolicy {
  const overlay: Record<string, unknown> = { ...numbersOf(draft.numbers) };
  if (draft.protectedGlobs.length > 0) overlay["protectedGlobs"] = [...draft.protectedGlobs];
  if (draft.uiOnlyLocks.length > 0) overlay["uiOnlyLocks"] = [...draft.uiOnlyLocks];
  const gates = gatesOf(draft.gates);
  if (Object.keys(gates).length > 0) overlay["gates"] = gates;
  if (draft.allowRelaxation) overlay["allowRelaxation"] = true;
  return overlay as ProjectPolicy;
}
function globalOf(draft: Draft, fallback: GlobalPolicy): GlobalPolicy | null {
  const numbers = numbersOf(draft.numbers);
  for (const field of CAP_FIELDS) {
    if (typeof numbers[field.key] !== "number") return null;
  }
  return {
    maxReviewSeats: numbers["maxReviewSeats"] ?? fallback.maxReviewSeats,
    maxOpenWorktrees: numbers["maxOpenWorktrees"] ?? fallback.maxOpenWorktrees,
    maxActiveDurationMin: numbers["maxActiveDurationMin"] ?? fallback.maxActiveDurationMin,
    gateReuseMaxAgeMin: numbers["gateReuseMaxAgeMin"] ?? fallback.gateReuseMaxAgeMin,
    protectedGlobs: [...draft.protectedGlobs],
    uiOnlyLocks: [...draft.uiOnlyLocks],
    blockTestDeletion: fallback.blockTestDeletion,
    gates: gatesOf(draft.gates),
  };
}

export function PolicyEditor({
  bundle, projectId, repoPath, hostId = null, actions,
}: {
  readonly bundle: PolicyBundle;
  readonly projectId: string | null;
  readonly repoPath: string | null;
  readonly hostId?: string | null;
  readonly actions: WorkflowActionState;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(bundle.project));
  const [globalDraft, setGlobalDraft] = useState<Draft>(() => draftOf(bundle.global));
  const [glob, setGlob] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [detectedFrom, setDetectedFrom] = useState<readonly string[]>([]);
  const [detecting, setDetecting] = useState(false);

  useEffect(() => setDraft(draftOf(bundle.project)), [bundle.project]);
  useEffect(() => setGlobalDraft(draftOf(bundle.global)), [bundle.global]);

  const relaxations = bundle.effective.relaxationWarnings;
  const applied = relaxations.filter((w) => w.applied);
  const toggle = <T,>(list: readonly T[], value: T): readonly T[] =>
    list.includes(value) ? list.filter((e) => e !== value) : [...list, value];

  const editingGlobal = projectId === null;
  const active = editingGlobal ? globalDraft : draft;
  const patchActive = (patch: Partial<Draft>) =>
    editingGlobal ? setGlobalDraft({ ...globalDraft, ...patch }) : setDraft({ ...draft, ...patch });

  const save = async () => {
    setNotice(null);
    if (editingGlobal) {
      const next = globalOf(globalDraft, bundle.global);
      if (!next) { setNotice("三项上限都要填写有效数字"); return; }
      if (await actions.updateGlobalPolicy(next)) setNotice("全局底线已保存");
      return;
    }
    const result = await actions.updatePolicy(projectId, overlayOf(draft));
    if (result) {
      setNotice(result.effective.relaxationWarnings.length === 0 ? "已保存并保持单调收紧" : `已保存，${result.effective.relaxationWarnings.length} 项存在放宽提示`);
    }
  };

  const detect = async () => {
    if (!repoPath) { setNotice("当前项目没有可用工作区路径"); return; }
    setDetecting(true);
    setNotice(null);
    const result = await actions.detectGates(repoPath, hostId);
    setDetecting(false);
    if (!result) return;
    setDraft((cur) => ({
      ...cur,
      gates: {
        fast: gateCommandsText(result.fast),
        milestone: gateCommandsText(result.milestone),
        holdout: gateCommandsText(result.holdout),
      },
    }));
    setDetectedFrom(result.detectedFrom);
    setNotice(`已检测 ${result.fast.length + result.milestone.length + result.holdout.length} 条门禁命令`);
  };

  return (
    <div className="min-w-0 space-y-2">
      {!editingGlobal && relaxations.length > 0 ? (
        <Alert variant={applied.length > 0 ? "destructive" : "default"}>
          <AlertTitle>{applied.length > 0 ? "项目策略显式放宽了全局底线" : "部分放宽请求被拒绝"}</AlertTitle>
          <AlertDescription>
            {relaxations.map((w) => (
              <p key={`${w.field}:${w.requested}`} className="text-xs">{w.field}: {w.message}</p>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="min-w-0 space-y-2 overflow-hidden rounded-lg border border-border p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <p className="text-xs font-semibold text-foreground">{editingGlobal ? "全局底线" : "项目策略覆盖"}</p>
          {editingGlobal ? null : <Badge variant="outline" className="ml-auto">默认单调收紧</Badge>}
        </div>

        <div className="space-y-1.5 rounded-md border border-border px-2 py-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <p className="text-[11px] font-medium text-foreground">三档门禁命令（一行一条）</p>
            {editingGlobal ? null : (
              <Button type="button" size="sm" variant="outline" className="ml-auto" disabled={detecting} onClick={() => void detect()}>
                {detecting ? "检测中…" : "自动检测"}
              </Button>
            )}
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-2 @min-[34rem]:grid-cols-3">
            {TIERS.map(({ tier, label, hint }) => (
              <div key={tier} className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
                <span className="block truncate">{label}</span>
                <Textarea rows={2} value={active.gates[tier]} aria-label={label} placeholder={hint}
                  onChange={(e) => patchActive({ gates: { ...active.gates, [tier]: e.target.value } })} />
              </div>
            ))}
          </div>
          {detectedFrom.length > 0 ? <p className="text-[11px] text-muted-foreground">来源：{detectedFrom.join("、")}</p> : null}
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-2 @min-[34rem]:grid-cols-3">
          {CAP_FIELDS.map((field) => (
            <div key={field.key} className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
              <span className="block truncate">{field.label}</span>
              <Input value={active.numbers[field.key] ?? ""} aria-label={field.label} inputMode="decimal"
                placeholder={editingGlobal ? "必填" : "继承"}
                onChange={(e) => patchActive({ numbers: { ...active.numbers, [field.key]: e.target.value } })} />
            </div>
          ))}
        </div>

        <div className="space-y-1">
          <p className="text-[11px] text-muted-foreground">受保护路径 glob</p>
          <div className="flex min-w-0 flex-wrap gap-1">
            {active.protectedGlobs.map((entry) => (
              <span key={entry} className="inline-flex max-w-full min-w-0 items-center gap-0.5">
                <Pill variant="outline" size="sm" className="min-w-0 max-w-full truncate">{entry}</Pill>
                <Button type="button" size="sm" variant="ghost" onClick={() => patchActive({ protectedGlobs: active.protectedGlobs.filter((x) => x !== entry) })}>移除</Button>
              </span>
            ))}
          </div>
          <Input value={glob} aria-label="新增受保护 glob" placeholder="例如 .github/**，回车添加"
            onChange={(e) => setGlob(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              const next = glob.trim();
              if (!next || active.protectedGlobs.includes(next)) return;
              patchActive({ protectedGlobs: [...active.protectedGlobs, next] });
              setGlob("");
            }} />
        </div>

        <div className="space-y-1">
          <p className="text-[11px] text-muted-foreground">仅限界面确认的高权锁（默认仅 P0 豁免与策略放宽）</p>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {UI_LOCKS.map((kind) => (
              <Button key={kind} type="button" size="sm" className="max-w-full whitespace-normal text-left"
                variant={active.uiOnlyLocks.includes(kind) ? "secondary" : "outline"}
                onClick={() => patchActive({ uiOnlyLocks: toggle(active.uiOnlyLocks, kind) })}>
                {UI_ONLY_LOCK_LABELS[kind]}
              </Button>
            ))}
          </div>
        </div>

        {editingGlobal ? null : (
          <div className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-destructive/30 px-2 py-1.5">
            <span className="min-w-0 text-[11px] text-destructive">允许本项目放宽全局底线（仅 UI 可开启）</span>
            <Switch checked={active.allowRelaxation} aria-label="允许放宽"
              onCheckedChange={(checked) => patchActive({ allowRelaxation: checked })} />
          </div>
        )}

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" disabled={actions.pending !== null} onClick={() => void save()}>
            {editingGlobal ? "保存全局底线" : "保存项目策略"}
          </Button>
          {notice ? <span className="text-xs text-muted-foreground">{notice}</span> : null}
          {actions.error ? <span className="text-xs text-destructive">{actions.error}</span> : null}
        </div>
      </div>
    </div>
  );
}
