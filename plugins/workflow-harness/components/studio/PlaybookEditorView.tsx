import { useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS } from "@bb-ui/coarse-pointer-sizing";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import type { BlockingSeverity, GateTier, PhaseKind, TierScope, WritableScope } from "../../lib/domain-types.ts";
import {
  compileLiveRoutingSkill, createEmptyPhaseDraft, movePhase, removePhase,
  validatePlaybookDraft, type PhaseDraft, type PlaybookDraft,
} from "../../hooks/studio-logic.ts";
import { PHASE_KIND_LABELS } from "../../hooks/cockpit-logic.ts";
import type {
  PolicyBundle, ProfileRecord, SkillPackSummaryView, WorkflowActionState,
} from "../../hooks/use-workflow-data.ts";
import { ConfirmActionDialog } from "../cockpit/WaiveAndSignoffDialogs.tsx";
import {
  NO_VALUE, SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS, TIER_SCOPE_LABELS, WRITABLE_SCOPES,
} from "../ui/catalog-pickers.tsx";
import { useRowIds } from "../ui/row-identity.ts";

/** Playbook editor with ordered phase editing and live compiled Routing Skill preview. */

const PHASE_KINDS: readonly PhaseKind[] = ["think", "build", "verify", "review", "deliver"];
const GATE_TIERS: readonly GateTier[] = ["fast", "milestone", "holdout"];
const SEVERITIES: readonly BlockingSeverity[] = ["P0", "P1", "P2"];
const HETERO_MODES = [
  { id: "prefer", label: "优先异构" },
  { id: "require", label: "强制异构" },
  { id: "none", label: "不限制" },
] as const;

export function PlaybookEditorView({
  initialDraft, originalScope, isNew, packs, profiles, policyBundle, projectKey, repoPath, actions, onBack, onSaved,
}: {
  readonly initialDraft: PlaybookDraft;
  readonly originalScope: TierScope;
  readonly isNew: boolean;
  readonly packs: readonly SkillPackSummaryView[];
  readonly profiles: readonly ProfileRecord[];
  readonly policyBundle: PolicyBundle | undefined;
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly actions: WorkflowActionState;
  readonly onBack: () => void;
  readonly onSaved: (id: string, scope: WritableScope) => void;
}) {
  const [draft, setDraft] = useState<PlaybookDraft>(initialDraft);
  const [notice, setNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const phaseRowIds = useRowIds(draft.phases.length);

  const isFork = !isNew && (originalScope === "builtin" || originalScope !== draft.scope);
  const canDelete = !isNew && originalScope !== "builtin";
  const preview = useMemo(
    () => compileLiveRoutingSkill(draft, packs, policyBundle?.effective ?? { uiOnlyLocks: ["p0_waiver", "policy_relaxation"], gates: {} }),
    [draft, packs, policyBundle?.effective],
  );
  const truncated = preview.markdown.endsWith("…");

  const patchPhase = (index: number, patch: Partial<PhaseDraft>) => {
    setDraft((cur) => ({
      ...cur,
      phases: cur.phases.map((p, i) => (i === index ? { ...p, ...patch } : p)),
    }));
  };

  const save = async () => {
    setNotice(null);
    setLocalError(null);
    const check = validatePlaybookDraft(draft);
    if (!check.spec) {
      setLocalError(check.error ?? "配置校验失败");
      return;
    }
    const result = await actions.call("playbook.save", {
      id: check.spec.id,
      scope: draft.scope,
      spec: check.spec,
      overwrite: true,
      ...(projectKey ? { projectKey } : {}),
      ...(repoPath ? { repoPath } : {}),
    });
    if (result) {
      setNotice(`已保存至 ${TIER_SCOPE_LABELS[draft.scope].label}`);
      onSaved(result.id, result.scope);
    }
  };

  const remove = async () => {
    if (originalScope === "builtin") return;
    const result = await actions.call("playbook.delete", {
      id: draft.id,
      scope: originalScope,
      ...(projectKey ? { projectKey } : {}),
      ...(repoPath ? { repoPath } : {}),
    });
    if (result?.deleted) {
      setConfirmDelete(false);
      onBack();
    }
  };

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2.5">
        <Button type="button" size="sm" variant="ghost" className="shrink-0" onClick={onBack}>← 画廊</Button>
        <div className="min-w-0 flex-1 basis-36">
          <Input value={draft.title} aria-label="工作流标题" placeholder="Playbook 标题"
            onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </div>
        <div className="min-w-0 flex-1 basis-32">
          <Input value={draft.id} aria-label="工作流 ID" placeholder="kebab-case-id"
            onChange={(e) => setDraft({ ...draft, id: e.target.value })} />
        </div>
        <div className="min-w-0 flex-1 basis-32 sm:flex-none sm:w-36">
          <Select value={draft.scope} onValueChange={(v) => setDraft({ ...draft, scope: v as WritableScope })}>
            <SelectTrigger aria-label="保存作用域" className={SELECT_TRIGGER_CLASS}>
              <SelectValue placeholder="作用域" />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {WRITABLE_SCOPES.map(({ scope }) => (
                <SelectItem key={scope} value={scope}>{TIER_SCOPE_LABELS[scope].label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" disabled={actions.pending !== null} onClick={() => void save()}>
            {isFork ? "Fork 到该层" : "保存"}
          </Button>
          {canDelete ? (
            <Button type="button" size="sm" variant="destructive" disabled={actions.pending !== null}
              onClick={() => setConfirmDelete(true)}>
              删除
            </Button>
          ) : null}
        </div>
      </div>

      {localError || actions.error || notice ? (
        <p className={`text-xs ${localError || actions.error ? "text-destructive" : "text-muted-foreground"}`}>
          {localError ?? actions.error ?? notice}
        </p>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="min-w-0 space-y-3">
          <div className="space-y-2 rounded-lg border border-border p-3">
            <div className="space-y-1">
              <span className="block text-[11px] font-medium text-muted-foreground">简介</span>
              <Input value={draft.description} aria-label="简介" placeholder="适用场景说明（可选）"
                onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </div>
            <div className="space-y-1">
              <span className="block text-[11px] font-medium text-muted-foreground">路由规则（写入 Compiled Routing Skill）</span>
              <Textarea rows={2} value={draft.routingRules} aria-label="路由规则"
                onChange={(e) => setDraft({ ...draft, routingRules: e.target.value })} />
            </div>
          </div>

          <div className="flex min-w-0 items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-foreground">阶段列表（{draft.phases.length}/12）</h3>
            <Button type="button" size="sm" variant="outline" disabled={draft.phases.length >= 12}
              onClick={() => setDraft((cur) => ({ ...cur, phases: [...cur.phases, createEmptyPhaseDraft(cur.phases.length + 1)] }))}>
              + 添加阶段
            </Button>
          </div>

          <div className="space-y-2">
            {draft.phases.map((phase, idx) => (
              <div key={phaseRowIds[idx] ?? idx} className="min-w-0 space-y-2 rounded-lg border border-border bg-card p-3">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Pill variant="outline" size="sm">#{idx + 1}</Pill>
                    <span className="truncate text-xs font-medium">{phase.title || phase.id}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button type="button" size="sm" variant="ghost" disabled={idx === 0}
                      onClick={() => setDraft((cur) => ({ ...cur, phases: movePhase(cur.phases, idx, -1) }))}>
                      上移
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={idx === draft.phases.length - 1}
                      onClick={() => setDraft((cur) => ({ ...cur, phases: movePhase(cur.phases, idx, 1) }))}>
                      下移
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={draft.phases.length <= 1}
                      onClick={() => setDraft((cur) => ({ ...cur, phases: removePhase(cur.phases, idx) }))}>
                      删除
                    </Button>
                  </div>
                </div>

                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="min-w-0 space-y-1">
                    <span className="block text-[11px] text-muted-foreground">阶段 ID</span>
                    <Input value={phase.id} aria-label={`阶段 ${idx + 1} ID`}
                      onChange={(e) => patchPhase(idx, { id: e.target.value })} />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <span className="block text-[11px] text-muted-foreground">标题</span>
                    <Input value={phase.title} aria-label={`阶段 ${idx + 1} 标题`}
                      onChange={(e) => patchPhase(idx, { title: e.target.value })} />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <span className="block text-[11px] text-muted-foreground">类型</span>
                    <Select value={phase.kind} onValueChange={(v) => patchPhase(idx, { kind: v as PhaseKind })}>
                      <SelectTrigger aria-label={`阶段 ${idx + 1} 类型`} className={SELECT_TRIGGER_CLASS}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className={SELECT_CONTENT_CLASS}>
                        {PHASE_KINDS.map((kind) => <SelectItem key={kind} value={kind}>{PHASE_KIND_LABELS[kind]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1">
                    <span className="block text-[11px] text-muted-foreground">绑定 Skill Pack</span>
                    <Select value={phase.skillPackId || NO_VALUE}
                      onValueChange={(v) => patchPhase(idx, { skillPackId: v === NO_VALUE ? "" : v })}>
                      <SelectTrigger aria-label={`阶段 ${idx + 1} 技能包`} className={SELECT_TRIGGER_CLASS}>
                        <SelectValue placeholder="不绑定" />
                      </SelectTrigger>
                      <SelectContent className={SELECT_CONTENT_CLASS}>
                        <SelectItem value={NO_VALUE}>不绑定</SelectItem>
                        {packs.map((pack) => <SelectItem key={`${pack.scope}:${pack.id}`} value={pack.id}>{pack.title} ({pack.id})</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="min-w-0 space-y-1">
                    <span className="block text-[11px] text-muted-foreground">门禁档位要求</span>
                    <Select value={phase.requireGateTier || NO_VALUE}
                      onValueChange={(v) => patchPhase(idx, { requireGateTier: v === NO_VALUE ? "" : v as GateTier })}>
                      <SelectTrigger aria-label={`阶段 ${idx + 1} 门禁`} className={SELECT_TRIGGER_CLASS}>
                        <SelectValue placeholder="无要求" />
                      </SelectTrigger>
                      <SelectContent className={SELECT_CONTENT_CLASS}>
                        <SelectItem value={NO_VALUE}>无要求</SelectItem>
                        {GATE_TIERS.map((tier) => <SelectItem key={tier} value={tier}>{tier}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1">
                    <span className="block text-[11px] text-muted-foreground">盲审席位（逗号分隔）</span>
                    <Input value={phase.reviewSeatsCsv} aria-label={`阶段 ${idx + 1} 盲审席位`}
                      placeholder="例如 blast-radius, simplicity"
                      onChange={(e) => patchPhase(idx, { reviewSeatsCsv: e.target.value })} />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <span className="block text-[11px] text-muted-foreground">盲审异构策略</span>
                    <Select value={phase.reviewHeterogeneity}
                      onValueChange={(v) => patchPhase(idx, { reviewHeterogeneity: v as PhaseDraft["reviewHeterogeneity"] })}>
                      <SelectTrigger aria-label={`阶段 ${idx + 1} 异构策略`} className={SELECT_TRIGGER_CLASS}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className={SELECT_CONTENT_CLASS}>
                        {HETERO_MODES.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {phase.reviewSeatsCsv.trim() ? (
                  <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="min-w-0 space-y-1">
                      <span className="block text-[11px] text-muted-foreground">盲审 Profile</span>
                      <Select value={phase.reviewProfile || NO_VALUE}
                        onValueChange={(v) => patchPhase(idx, { reviewProfile: v === NO_VALUE ? "" : v })}>
                        <SelectTrigger aria-label={`阶段 ${idx + 1} 盲审 Profile`} className={SELECT_TRIGGER_CLASS}>
                          <SelectValue placeholder="默认" />
                        </SelectTrigger>
                        <SelectContent className={SELECT_CONTENT_CLASS}>
                          <SelectItem value={NO_VALUE}>默认</SelectItem>
                          {profiles.map((p) => <SelectItem key={p.id} value={p.id}>{p.label} ({p.id})</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="min-w-0 space-y-1">
                      <span className="block text-[11px] text-muted-foreground">阻断严重度门槛</span>
                      <Select value={phase.reviewMinSeverity}
                        onValueChange={(v) => patchPhase(idx, { reviewMinSeverity: v as BlockingSeverity })}>
                        <SelectTrigger aria-label={`阶段 ${idx + 1} 阻断门槛`} className={SELECT_TRIGGER_CLASS}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className={SELECT_CONTENT_CLASS}>
                          {SEVERITIES.map((sev) => <SelectItem key={sev} value={sev}>{sev}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                ) : null}

                <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <label className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} inline-flex cursor-pointer items-center gap-1.5`}>
                    <Switch checked={phase.optional} aria-label="可选阶段" onCheckedChange={(c) => patchPhase(idx, { optional: c })} />
                    <span>可选</span>
                  </label>
                  <label className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} inline-flex cursor-pointer items-center gap-1.5`}>
                    <Switch checked={phase.requireZeroBlockingFindings} aria-label="要求阻断清零" onCheckedChange={(c) => patchPhase(idx, { requireZeroBlockingFindings: c })} />
                    <span>阻断清零</span>
                  </label>
                  <label className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} inline-flex cursor-pointer items-center gap-1.5`}>
                    <Switch checked={phase.requireHumanSignoff} aria-label="需界面签收" onCheckedChange={(c) => patchPhase(idx, { requireHumanSignoff: c })} />
                    <span>需签收</span>
                  </label>
                  <label className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} inline-flex cursor-pointer items-center gap-1.5`}>
                    <Switch checked={phase.allowMultiCommit} aria-label="允许多次提交" onCheckedChange={(c) => patchPhase(idx, { allowMultiCommit: c })} />
                    <span>多提交</span>
                  </label>
                </div>

                <div className="space-y-1">
                  <span className="block text-[11px] text-muted-foreground">阶段指引（guidance）</span>
                  <Textarea rows={2} value={phase.guidance} aria-label={`阶段 ${idx + 1} 指引`}
                    onChange={(e) => patchPhase(idx, { guidance: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <span className="block text-[11px] text-muted-foreground">出口提示（exitHint）</span>
                  <Input value={phase.exitHint} aria-label={`阶段 ${idx + 1} 出口提示`}
                    placeholder="完成判据简述（可选）"
                    onChange={(e) => patchPhase(idx, { exitHint: e.target.value })} />
                </div>
              </div>
            ))}
          </div>
        </div>

        <aside className="min-w-0 space-y-2 lg:sticky lg:top-0 lg:self-start">
          <div className="space-y-2.5 rounded-lg border border-border bg-card p-3">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
              <span className="text-xs font-semibold text-foreground">Routing Skill 实时预览</span>
              <Badge variant={truncated ? "destructive" : "secondary"}>{preview.bytes} / {preview.maxBytes} B</Badge>
            </div>
            <pre className="wh-scroll max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed text-foreground">
              {preview.markdown}
            </pre>
            <p className="pt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              {truncated ? "内容已按 1400 B 预算自动裁剪，建议精简阶段标题或路由规则。" : "编译结果与服务端下发给父线程的 Routing Skill 完全一致。"}
            </p>
          </div>
        </aside>
      </div>

      <ConfirmActionDialog
        open={confirmDelete}
        title="删除路由工作流"
        description={`从 ${TIER_SCOPE_LABELS[originalScope].label} 删除「${draft.title}」。`}
        confirmLabel="确认删除"
        pending={actions.pending === "playbook.delete"}
        onOpenChange={setConfirmDelete}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
