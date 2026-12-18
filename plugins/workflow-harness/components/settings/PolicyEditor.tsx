import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import type { GateTier, HumanGateKind } from "../../lib/domain-types.ts";
import type { GateCommands, GlobalPolicy, ProjectPolicy } from "../../lib/policy.ts";
import type { PolicyBundle, WorkflowActionState } from "../../hooks/use-workflow-data.ts";
import { GATE_KIND_LABELS, gateCommandsText, parseGateCommands } from "../../hooks/catalog-logic.ts";

/**
 * The hard policy layer, editable on both scopes.
 *
 * "全局配置" edits the global floor itself (verified client only); a live BB
 * project adds a monotonic overlay, three tiers of gate commands with
 * one-click host detection, and a clearly flagged relaxation unlock. Every
 * loosening move is shown in red instead of being silently merged.
 */
const GATE_KINDS: readonly HumanGateKind[] = [
  "approve_graph", "approval", "clarification", "p0_waiver", "dispute", "delivery_signoff", "input_form",
];
const TIERS: readonly { tier: GateTier; label: string; hint: string }[] = [
  { tier: "fast", label: "快速检查", hint: "每次改动都跑：lint、类型检查、单测" },
  { tier: "milestone", label: "里程碑门禁", hint: "合并或交付前跑：集成测试、构建" },
  { tier: "holdout", label: "最终留存验收", hint: "收敛前跑：端到端、验收脚本" } ];
const CAP_FIELDS = [
  { key: "maxTotalNodes", label: "节点总量上限" },
  { key: "maxFanoutWidth", label: "扇出宽度上限" },
  { key: "maxLoopVisits", label: "回环次数上限" },
  { key: "maxCostUsd", label: "成本上限（USD）" },
  { key: "maxActiveDurationMin", label: "活跃时长上限（分钟）" }] as const;

type NumberDraft = Readonly<Record<string, string>>;
interface GateDraft { readonly fast: string; readonly milestone: string; readonly holdout: string }
interface Draft {
  readonly numbers: NumberDraft;
  readonly protectedGlobs: readonly string[];
  readonly uiOnlyGateKinds: readonly HumanGateKind[];
  readonly allowRelaxation: boolean;
  readonly gates: GateDraft;
}

/** One draft shape and one factory: the global floor and an overlay differ only in `allowRelaxation`. */
function draftOf(policy: ProjectPolicy | GlobalPolicy | null): Draft {
  return { numbers: numbersFrom(policy ?? {}), protectedGlobs: [...(policy?.protectedGlobs ?? [])], uiOnlyGateKinds: [...(policy?.uiOnlyGateKinds ?? [])], allowRelaxation: policy !== null && "allowRelaxation" in policy && policy.allowRelaxation === true, gates: draftGates(policy?.gates) };
}

function draftGates(gates: GateCommands | undefined): GateDraft {
  return { fast: gateCommandsText(gates?.fast), milestone: gateCommandsText(gates?.milestone), holdout: gateCommandsText(gates?.holdout) };
}
function gatesOf(draft: GateDraft): GateCommands {
  const gates: GateCommands = {};
  for (const { tier } of TIERS) {
    const commands = parseGateCommands(draft[tier]);
    if (commands.length > 0) gates[tier] = commands;
  }
  return gates;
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
function numbersFrom(source: Partial<Record<string, unknown>>): NumberDraft {
  const numbers: Record<string, string> = {};
  for (const field of CAP_FIELDS) {
    const value = source[field.key];
    numbers[field.key] = typeof value === "number" ? String(value) : "";
  }
  return numbers;
}
function overlayOf(draft: Draft): ProjectPolicy {
  const overlay: Record<string, unknown> = { ...numbersOf(draft.numbers) };
  if (draft.protectedGlobs.length > 0) overlay["protectedGlobs"] = [...draft.protectedGlobs];
  if (draft.uiOnlyGateKinds.length > 0) overlay["uiOnlyGateKinds"] = [...draft.uiOnlyGateKinds];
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
    maxTotalNodes: numbers["maxTotalNodes"] ?? fallback.maxTotalNodes,
    maxFanoutWidth: numbers["maxFanoutWidth"] ?? fallback.maxFanoutWidth,
    maxLoopVisits: numbers["maxLoopVisits"] ?? fallback.maxLoopVisits,
    maxCostUsd: numbers["maxCostUsd"] ?? fallback.maxCostUsd,
    maxActiveDurationMin: numbers["maxActiveDurationMin"] ?? fallback.maxActiveDurationMin,
    protectedGlobs: [...draft.protectedGlobs],
    uiOnlyGateKinds: [...draft.uiOnlyGateKinds],
    gates: gatesOf(draft.gates) };
}

export function PolicyEditor({
  bundle, projectId, repoPath, hostId = null, actions }: {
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
  const applied = relaxations.filter((warning) => warning.applied);
  const toggle = <T,>(list: readonly T[], value: T): readonly T[] =>
    list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];

  const saveGlobal = async () => {
    setNotice(null);
    const next = globalOf(globalDraft, bundle.global);
    if (next === null) {
      setNotice("五项上限都要填一个有效数字");
      return;
    }
    const result = await actions.updateGlobalPolicy(next);
    if (result) setNotice("全局底线已保存");
  };

  const saveProject = async () => {
    setNotice(null);
    if (projectId === null) {
      setNotice("先在顶部选择一个项目");
      return;
    }
    const result = await actions.updatePolicy(projectId, overlayOf(draft));
    if (result) {
      setNotice(result.effective.relaxationWarnings.length === 0
        ? "已保存并保持一致收紧"
        : `已保存，其中 ${result.effective.relaxationWarnings.length} 项被提示`);
    }
  };

  const detect = async () => {
    if (repoPath === null) {
      setNotice("这个项目还没有可用的工作区路径");
      return;
    }
    setDetecting(true);
    setNotice(null);
    const result = await actions.detectGates(repoPath, hostId);
    setDetecting(false);
    if (!result) return;
    setDraft((current) => ({
      ...current,
      gates: {
        fast: gateCommandsText(result.fast), milestone: gateCommandsText(result.milestone),
        holdout: gateCommandsText(result.holdout) } }));
    setDetectedFrom(result.detectedFrom);
    const total = result.fast.length + result.milestone.length + result.holdout.length;
    setNotice(total === 0 ? "没有从该仓库的文件里识别出门禁命令" : `已填入 ${total} 条门禁命令`);
  };

  const editingGlobal = projectId === null;
  const active = editingGlobal ? globalDraft : draft;
  const patchActive = (patchBody: Partial<Draft>) =>
    editingGlobal ? setGlobalDraft({ ...globalDraft, ...patchBody }) : setDraft({ ...draft, ...patchBody });

  return (
    <div className="min-w-0 space-y-2">
      {!editingGlobal && relaxations.length > 0 ? (
        <Alert variant={applied.length > 0 ? "destructive" : "default"}>
          <AlertTitle>{applied.length > 0 ? "项目策略显式放宽了全局底线" : "有放宽请求被拒绝"}</AlertTitle>
          <AlertDescription>
            {relaxations.map((warning) => (
              <p key={`${warning.field}:${warning.requested}`} className="text-xs">
                {warning.field}: 请求 {warning.requested} →{" "}
                {warning.applied ? `生效 ${warning.effective}` : `被全局 ${warning.effective} 覆盖`}
              </p>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}

      {editingGlobal ? null : (
        <div className="rounded-lg border border-border p-3">
          <p className="text-xs font-semibold text-foreground">全局底线（继承，只读）</p>
          <div className="mt-1 flex min-w-0 flex-wrap gap-1">
            {CAP_FIELDS.map((field) => (
              <Pill key={field.key} variant="outline" size="sm">{field.label} ≤ {String(bundle.global[field.key])}</Pill>
            ))}
            <Pill variant="outline" size="sm">门禁命令 {Object.keys(bundle.global.gates).length} 层</Pill>
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            门禁种类：{bundle.global.uiOnlyGateKinds.map((kind) => GATE_KIND_LABELS[kind]).join("、") || "（空）"}
          </p>
        </div>
      )}

      <div className="space-y-2 rounded-lg border border-border p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <p className="text-xs font-semibold text-foreground">
            {editingGlobal ? "全局底线（所有项目的默认上限）" : "项目收紧覆盖"}
          </p>
          {editingGlobal ? null : <Badge variant="outline" className="ml-auto">单调收紧为默认</Badge>}
        </div>

        {editingGlobal ? (
          <GateTierEditor gates={active.gates} onChange={(gates) => patchActive({ gates })} />
        ) : (
          <div className="space-y-1.5 rounded-md border border-border px-2 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <p className="text-[11px] font-medium text-foreground">三档门禁命令（一行一条）</p>
              <Button type="button" size="sm" variant="outline" className="ml-auto"
                disabled={detecting || actions.pending !== null} onClick={() => void detect()}>
                {detecting ? "检测中…" : "自动检测项目门禁"}
              </Button>
            </div>
            <GateTierEditor gates={active.gates} onChange={(gates) => patchActive({ gates })} />
            {detectedFrom.length > 0 ? (
              <p className="text-[11px] text-muted-foreground">识别来源：{detectedFrom.join("、")}</p>
            ) : null}
          </div>
        )}

        <CapGrid numbers={active.numbers} placeholder={editingGlobal ? "必填" : "继承"}
          onChange={(numbers) => patchActive({ numbers })} />
        <GlobEditor globs={active.protectedGlobs} glob={glob} onGlob={setGlob}
          onChange={(protectedGlobs) => patchActive({ protectedGlobs })} />
        <GateKindToggle kinds={active.uiOnlyGateKinds}
          {...(editingGlobal ? {} : { label: "本项目额外要求界面确认的门禁" })}
          onToggle={(kind) => patchActive({ uiOnlyGateKinds: toggle(active.uiOnlyGateKinds, kind) })} />

        {editingGlobal ? null : (
          <div className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-destructive/30 px-2 py-1.5">
            <span className="min-w-0 text-[11px] text-destructive">
              允许本项目放宽全局底线（每一项放宽都会被记录下来并标红）
            </span>
            <Switch checked={active.allowRelaxation} aria-label="允许放宽"
              onCheckedChange={(checked) => patchActive({ allowRelaxation: checked })} />
          </div>
        )}

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" disabled={actions.pending !== null}
            onClick={() => void (editingGlobal ? saveGlobal() : saveProject())}>
            {editingGlobal ? "保存全局底线" : "保存项目策略"}
          </Button>
          {notice ? <span className="text-xs text-muted-foreground">{notice}</span> : null}
          {actions.error ? <span className="text-xs text-destructive">{actions.error}</span> : null}
          {editingGlobal ? <Badge variant="outline" className="ml-auto">只有客户端能改全局底线</Badge> : null}
        </div>
      </div>
    </div>
  );
}

function CapGrid({ numbers, onChange, placeholder }: {
  readonly numbers: NumberDraft;
  readonly onChange: (numbers: NumberDraft) => void;
  readonly placeholder: string;
}) {
  return (
    <div className="grid min-w-0 gap-2 @min-[34rem]:grid-cols-3">
      {CAP_FIELDS.map((field) => (
        <div key={field.key} className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
          <span className="block truncate">{field.label}</span>
          <Input value={numbers[field.key] ?? ""} aria-label={field.label} inputMode="decimal"
            placeholder={placeholder} onChange={(event) => onChange({ ...numbers, [field.key]: event.target.value })} />
        </div>
      ))}
    </div>
  );
}

function GateTierEditor({ gates, onChange }: {
  readonly gates: GateDraft;
  readonly onChange: (gates: GateDraft) => void;
}) {
  return (
    <div className="grid min-w-0 gap-2 @min-[34rem]:grid-cols-3">
      {TIERS.map(({ tier, label, hint }) => (
        <div key={tier} className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
          <span className="block truncate">{label}</span>
          <Textarea rows={2} value={gates[tier]} aria-label={label} placeholder={hint} onChange={(event) => onChange({ ...gates, [tier]: event.target.value })} />
        </div>
      ))}
    </div>
  );
}

function GlobEditor({ globs, glob, onGlob, onChange }: {
  readonly globs: readonly string[];
  readonly glob: string;
  readonly onGlob: (value: string) => void;
  readonly onChange: (globs: readonly string[]) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-[11px] text-muted-foreground">受保护的 glob（这些路径改动会被拦下）</p>
      <div className="flex min-w-0 flex-wrap gap-1">
        {globs.map((entry) => (
          <span key={entry} className="inline-flex min-w-0 items-center gap-0.5">
            <Pill variant="outline" size="sm">{entry}</Pill>
            <Button type="button" size="sm" variant="ghost" aria-label={`移除 glob ${entry}`} onClick={() => onChange(globs.filter((item) => item !== entry))}>
              移除
            </Button>
          </span>
        ))}
      </div>
      <Input value={glob} aria-label="新增受保护 glob" placeholder="例如 docs/**，回车添加"
        onChange={(event) => onGlob(event.target.value)}
        onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        const value = glob.trim();
        if (!value || globs.includes(value)) return;
        onChange([...globs, value]);
        onGlob("");
        }} />
    </div>
  );
}

function GateKindToggle({ kinds, label = "要求界面确认的门禁种类", onToggle }: {
  readonly kinds: readonly HumanGateKind[];
  readonly label?: string;
  readonly onToggle: (kind: HumanGateKind) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {GATE_KINDS.map((kind) => (
          <Button key={kind} type="button" size="sm" variant={kinds.includes(kind) ? "secondary" : "outline"} onClick={() => onToggle(kind)}>
            {GATE_KIND_LABELS[kind]}
          </Button>
        ))}
      </div>
    </div>
  );
}
