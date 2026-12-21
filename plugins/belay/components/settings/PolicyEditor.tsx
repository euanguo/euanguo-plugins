import { useEffect, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import { BASE_PROTECTED_GLOBS, type GateTier } from "../../belay-core/domain/index.ts";
import type {
  AutoArchiveSeatsPolicy,
  GateRequirementTier,
} from "../../belay-core/domain/index.ts";
import type { BelayGlobalPolicy, BelayProjectPolicy, BlockingSeverity } from "../../lib/bb-policy.ts";
import type { BelayActionState, BelayPolicyBundleView } from "../../hooks/use-belay-data.ts";
import {
  BLOCKING_SEVERITY_OPTIONS,
  NO_VALUE,
  SELECT_CONTENT_CLASS,
  SELECT_TRIGGER_CLASS,
  gateCommandsText,
  parseDetectedGates,
  parseGateCommands,
} from "../ui/catalog-pickers.tsx";

/** Monotonic Belay policy editor: projects can only tighten global floors. */

const FLOOR_GLOB_SET = new Set<string>(BASE_PROTECTED_GLOBS);
const TIERS: readonly { readonly tier: GateTier; readonly label: string; readonly hint: string }[] = [
  { tier: "fast", label: "快速检查", hint: "每次改动都跑：lint、类型检查、单测" },
  { tier: "milestone", label: "里程碑门禁", hint: "交付前跑：集成测试、构建" },
  { tier: "holdout", label: "最终验收", hint: "收敛前跑：端到端、验收脚本" },
];

const GATE_TIER_CHOICES: readonly { readonly value: GateRequirementTier; readonly label: string }[] = [
  { value: "none", label: "不要求" },
  { value: "fast", label: "快速" },
  { value: "milestone", label: "里程碑" },
];

const ARCHIVE_CHOICES: readonly { readonly value: AutoArchiveSeatsPolicy; readonly label: string }[] = [
  { value: "all", label: "全部归档" },
  { value: "clean_only", label: "仅干净轮" },
  { value: "never", label: "从不归档" },
];

const TRI_STATE_CHOICES = [
  { value: "on", label: "开启" },
  { value: "off", label: "关闭" },
] as const;

function parseGateTier(raw: string, fallback: GateRequirementTier): GateRequirementTier {
  return raw === "none" || raw === "fast" || raw === "milestone" ? raw : fallback;
}

function parseArchivePolicy(raw: string, fallback: AutoArchiveSeatsPolicy): AutoArchiveSeatsPolicy {
  return raw === "all" || raw === "clean_only" || raw === "never" ? raw : fallback;
}

interface GateDraft {
  readonly fast: string;
  readonly milestone: string;
  readonly holdout: string;
}

interface PolicyDraft {
  readonly protectedGlobs: readonly string[];
  readonly protectedBranches: readonly string[];
  readonly requireSignoff: boolean;
  readonly minBlockingSeverity: BlockingSeverity | "";
  readonly maxDeferredDebtPerBranch: string;
  readonly softTimeoutMin: string;
  readonly hardTimeoutMin: string;
  readonly minSeatCount: string;
  readonly minDistinctVendorFamilies: string;
  readonly commitGateTier: string;
  readonly finishGateTier: string;
  readonly requireAcceptanceScenarios: string;
  readonly autoArchiveReviewSeats: string;
  readonly notifyParentOnAsyncSettle: string;
  readonly gates: GateDraft;
}

function draftOf(policy: BelayGlobalPolicy | BelayProjectPolicy | null): PolicyDraft {
  return {
    protectedGlobs: [...(policy?.protectedGlobs ?? [])],
    protectedBranches: [...(policy?.protectedBranches ?? [])],
    requireSignoff: policy?.requireSignoff === true,
    minBlockingSeverity: policy?.minBlockingSeverity ?? "",
    maxDeferredDebtPerBranch:
      policy?.maxDeferredDebtPerBranch !== undefined ? String(policy.maxDeferredDebtPerBranch) : "",
    softTimeoutMin: policy?.softTimeoutMin !== undefined ? String(policy.softTimeoutMin) : "",
    hardTimeoutMin: policy?.hardTimeoutMin !== undefined ? String(policy.hardTimeoutMin) : "",
    minSeatCount: policy?.minSeatCount !== undefined ? String(policy.minSeatCount) : "",
    minDistinctVendorFamilies:
      policy?.minDistinctVendorFamilies !== undefined
        ? String(policy.minDistinctVendorFamilies)
        : "",
    commitGateTier: policy?.commitGateTier ?? "",
    finishGateTier: policy?.finishGateTier ?? "",
    requireAcceptanceScenarios:
      policy?.requireAcceptanceScenarios === undefined
        ? ""
        : policy.requireAcceptanceScenarios
          ? "on"
          : "off",
    autoArchiveReviewSeats: policy?.autoArchiveReviewSeats ?? "",
    notifyParentOnAsyncSettle:
      policy?.notifyParentOnAsyncSettle === undefined
        ? ""
        : policy.notifyParentOnAsyncSettle
          ? "on"
          : "off",
    gates: {
      fast: gateCommandsText(policy?.gates?.fast),
      milestone: gateCommandsText(policy?.gates?.milestone),
      holdout: gateCommandsText(policy?.gates?.holdout),
    },
  };
}

function parseOptionalInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number.parseInt(trimmed, 10);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

function toProjectOverlay(
  draft: PolicyDraft,
  existing?: BelayProjectPolicy | null,
): BelayProjectPolicy {
  const fast = parseGateCommands(draft.gates.fast);
  const milestone = parseGateCommands(draft.gates.milestone);
  const holdout = parseGateCommands(draft.gates.holdout);
  const maxDebt = parseOptionalInt(draft.maxDeferredDebtPerBranch);
  const softMin = parseOptionalInt(draft.softTimeoutMin);
  const hardMin = parseOptionalInt(draft.hardTimeoutMin);
  const minSeatCount = parseOptionalInt(draft.minSeatCount);
  const minDistinctVendorFamilies = parseOptionalInt(draft.minDistinctVendorFamilies);
  return {
    ...(draft.protectedGlobs.length > 0 ? { protectedGlobs: [...draft.protectedGlobs] } : {}),
    ...(draft.protectedBranches.length > 0 ? { protectedBranches: [...draft.protectedBranches] } : {}),
    ...(draft.requireSignoff ? { requireSignoff: true } : {}),
    ...(draft.minBlockingSeverity ? { minBlockingSeverity: draft.minBlockingSeverity } : {}),
    ...(maxDebt !== undefined ? { maxDeferredDebtPerBranch: maxDebt } : {}),
    ...(softMin !== undefined && softMin >= 1 ? { softTimeoutMin: softMin } : {}),
    ...(hardMin !== undefined && hardMin >= 1 ? { hardTimeoutMin: hardMin } : {}),
    ...(minSeatCount !== undefined && minSeatCount >= 1 && minSeatCount <= 6
      ? { minSeatCount }
      : {}),
    ...(minDistinctVendorFamilies !== undefined &&
    minDistinctVendorFamilies >= 1 &&
    minDistinctVendorFamilies <= 6
      ? { minDistinctVendorFamilies }
      : {}),
    ...(existing?.maxDisproveRoundsPerFinding !== undefined
      ? { maxDisproveRoundsPerFinding: existing.maxDisproveRoundsPerFinding }
      : {}),
    ...(existing?.allowAutoCloseDisprovedP1 !== undefined
      ? { allowAutoCloseDisprovedP1: existing.allowAutoCloseDisprovedP1 }
      : {}),
    ...(existing?.producers !== undefined ? { producers: existing.producers } : {}),
    ...(draft.commitGateTier
      ? { commitGateTier: draft.commitGateTier as GateRequirementTier }
      : {}),
    ...(draft.finishGateTier
      ? { finishGateTier: draft.finishGateTier as GateRequirementTier }
      : {}),
    ...(draft.requireAcceptanceScenarios ? { requireAcceptanceScenarios: true } : {}),
    ...(draft.autoArchiveReviewSeats
      ? { autoArchiveReviewSeats: draft.autoArchiveReviewSeats as AutoArchiveSeatsPolicy }
      : {}),
    ...(draft.notifyParentOnAsyncSettle
      ? { notifyParentOnAsyncSettle: draft.notifyParentOnAsyncSettle === "on" }
      : {}),
    ...(fast.length > 0 || milestone.length > 0 || holdout.length > 0
      ? { gates: { ...(fast.length > 0 ? { fast } : {}), ...(milestone.length > 0 ? { milestone } : {}), ...(holdout.length > 0 ? { holdout } : {}) } }
      : {}),
  };
}

function toGlobalPolicy(draft: PolicyDraft, fallback: BelayGlobalPolicy): BelayGlobalPolicy | null {
  const maxDebt = parseOptionalInt(draft.maxDeferredDebtPerBranch);
  const softMin = parseOptionalInt(draft.softTimeoutMin);
  const hardMin = parseOptionalInt(draft.hardTimeoutMin);
  const minSeatCount = parseOptionalInt(draft.minSeatCount);
  const minDistinctVendorFamilies = parseOptionalInt(draft.minDistinctVendorFamilies);
  if (
    maxDebt === undefined ||
    softMin === undefined ||
    softMin < 1 ||
    hardMin === undefined ||
    hardMin < 1 ||
    minSeatCount === undefined ||
    minSeatCount < 1 ||
    minSeatCount > 6 ||
    minDistinctVendorFamilies === undefined ||
    minDistinctVendorFamilies < 1 ||
    minDistinctVendorFamilies > 6
  ) {
    return null;
  }
  return {
    protectedGlobs: [...new Set([...BASE_PROTECTED_GLOBS, ...draft.protectedGlobs])],
    protectedBranches: draft.protectedBranches.length > 0 ? [...draft.protectedBranches] : [...fallback.protectedBranches],
    requireSignoff: draft.requireSignoff,
    minBlockingSeverity: draft.minBlockingSeverity || fallback.minBlockingSeverity,
    maxDeferredDebtPerBranch: maxDebt,
    softTimeoutMin: Math.min(softMin, hardMin),
    hardTimeoutMin: hardMin,
    minSeatCount,
    minDistinctVendorFamilies,
    maxDisproveRoundsPerFinding: fallback.maxDisproveRoundsPerFinding,
    allowAutoCloseDisprovedP1: fallback.allowAutoCloseDisprovedP1,
    commitGateTier: parseGateTier(draft.commitGateTier, fallback.commitGateTier),
    finishGateTier: parseGateTier(draft.finishGateTier, fallback.finishGateTier),
    requireAcceptanceScenarios:
      draft.requireAcceptanceScenarios === "on" ||
      (draft.requireAcceptanceScenarios !== "off" && fallback.requireAcceptanceScenarios),
    autoArchiveReviewSeats: parseArchivePolicy(
      draft.autoArchiveReviewSeats,
      fallback.autoArchiveReviewSeats,
    ),
    notifyParentOnAsyncSettle:
      draft.notifyParentOnAsyncSettle === ""
        ? fallback.notifyParentOnAsyncSettle
        : draft.notifyParentOnAsyncSettle === "on",
    gates: {
      fast: parseGateCommands(draft.gates.fast),
      milestone: parseGateCommands(draft.gates.milestone),
      holdout: parseGateCommands(draft.gates.holdout),
    },
    producers: fallback.producers,
  };
}

export function PolicyEditor({
  bundle,
  projectId,
  repoPath,
  hostId = null,
  actions,
}: {
  readonly bundle: BelayPolicyBundleView;
  readonly projectId: string | null;
  readonly repoPath: string | null;
  readonly hostId?: string | null;
  readonly actions: BelayActionState;
}) {
  const [projectDraft, setProjectDraft] = useState<PolicyDraft>(() => draftOf(bundle.project));
  const [globalDraft, setGlobalDraft] = useState<PolicyDraft>(() => draftOf(bundle.global));
  const [projectDirty, setProjectDirty] = useState(false);
  const [globalDirty, setGlobalDirty] = useState(false);
  const [globInput, setGlobInput] = useState("");
  const [branchInput, setBranchInput] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [detectedSources, setDetectedSources] = useState<readonly string[]>([]);
  const [detecting, setDetecting] = useState(false);

  // Reset unsaved drafts only when project scope changes, never on unrelated realtime refetches.
  const prevProjectIdRef = useState<{ current: string | null }>({ current: projectId })[0];
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    setProjectDirty(false);
    setProjectDraft(draftOf(bundle.project));
    setGlobInput("");
    setBranchInput("");
  }, [projectId, bundle.project, prevProjectIdRef]);

  useEffect(() => {
    if (!projectDirty) setProjectDraft(draftOf(bundle.project));
  }, [bundle.project, projectDirty]);

  useEffect(() => {
    if (!globalDirty) setGlobalDraft(draftOf(bundle.global));
  }, [bundle.global, globalDirty]);

  const editingGlobal = projectId === null;
  const active = editingGlobal ? globalDraft : projectDraft;
  const patchActive = (patch: Partial<PolicyDraft>) => {
    if (editingGlobal) {
      setGlobalDirty(true);
      setGlobalDraft({ ...globalDraft, ...patch });
    } else {
      setProjectDirty(true);
      setProjectDraft({ ...projectDraft, ...patch });
    }
  };

  const commitPendingChips = (draft: PolicyDraft): PolicyDraft => {
    const pendingGlob = globInput.trim();
    const pendingBranch = branchInput.trim();
    const protectedGlobs =
      pendingGlob && !FLOOR_GLOB_SET.has(pendingGlob) && !draft.protectedGlobs.includes(pendingGlob)
        ? [...draft.protectedGlobs, pendingGlob]
        : draft.protectedGlobs;
    const protectedBranches =
      pendingBranch && !draft.protectedBranches.includes(pendingBranch)
        ? [...draft.protectedBranches, pendingBranch]
        : draft.protectedBranches;
    return { ...draft, protectedGlobs, protectedBranches };
  };

  const save = async () => {
    setNotice(null);
    if (editingGlobal) {
      const committed = commitPendingChips(globalDraft);
      const next = toGlobalPolicy(committed, bundle.global);
      if (!next) {
        setNotice("请填写有效的债务上限、超时分钟数（>= 1）与席位底线（1–6）。");
        return;
      }
      if (await actions.updateGlobalPolicy(next)) {
        setGlobalDraft(committed);
        setGlobInput("");
        setBranchInput("");
        setGlobalDirty(false);
        setNotice("全局策略底线已保存。");
      }
      return;
    }
    const committed = commitPendingChips(projectDraft);
    const result = await actions.updatePolicy(projectId, toProjectOverlay(committed, bundle.project));
    if (result) {
      setProjectDraft(committed);
      setGlobInput("");
      setBranchInput("");
      setProjectDirty(false);
      setNotice("项目策略已保存（保持单调收紧）。");
    }
  };

  const detect = async () => {
    if (!repoPath) {
      setNotice("当前项目没有可用工作区路径。");
      return;
    }
    setDetecting(true);
    setNotice(null);
    const result = await actions.detectGates(repoPath, hostId);
    setDetecting(false);
    if (!result) return;
    const parsed = parseDetectedGates(result);
    patchActive({
      gates: {
        fast: gateCommandsText(parsed.fast),
        milestone: gateCommandsText(parsed.milestone),
        holdout: gateCommandsText(parsed.holdout),
      },
    });
    setDetectedSources(parsed.sources);
    setNotice(`已检测 ${parsed.fast.length + parsed.milestone.length + parsed.holdout.length} 条门禁命令。`);
  };

  const customGlobs = active.protectedGlobs.filter((entry) => !FLOOR_GLOB_SET.has(entry));

  return (
    <div className="min-w-0 space-y-2">
      <div className="min-w-0 space-y-3 overflow-hidden rounded-lg border border-border p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <p className="text-xs font-semibold text-foreground">{editingGlobal ? "全局底线策略" : "项目策略覆盖"}</p>
          {editingGlobal ? null : <Badge variant="outline" className="ml-auto">单调收紧（仅可更严）</Badge>}
        </div>

        <div className="space-y-1.5 rounded-md border border-border px-2.5 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <p className="text-[11px] font-medium text-foreground">三档门禁命令（一行一条）</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={detecting || !repoPath}
              onClick={() => void detect()}
            >
              {detecting ? "检测中…" : "自动检测门禁"}
            </Button>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-2 @min-[34rem]:grid-cols-3">
            {TIERS.map(({ tier, label, hint }) => (
              <div key={tier} className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
                <span className="block truncate">{label}</span>
                <Textarea
                  rows={2}
                  value={active.gates[tier]}
                  aria-label={label}
                  placeholder={hint}
                  onChange={(e) => patchActive({ gates: { ...active.gates, [tier]: e.target.value } })}
                />
              </div>
            ))}
          </div>
          {detectedSources.length > 0 ? (
            <p className="text-[11px] text-muted-foreground">检测来源：{detectedSources.join("、")}</p>
          ) : null}
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-2 @min-[28rem]:grid-cols-2 @min-[48rem]:grid-cols-4">
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">最小阻断等级</span>
            <Select
              value={active.minBlockingSeverity || NO_VALUE}
              onValueChange={(value) =>
                patchActive({ minBlockingSeverity: value === NO_VALUE ? "" : (value as BlockingSeverity) })
              }
            >
              <SelectTrigger aria-label="最小阻断等级" className={SELECT_TRIGGER_CLASS}>
                <SelectValue placeholder="继承全局" />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {editingGlobal ? null : (
                  <SelectItem value={NO_VALUE}>继承全局（{bundle.global.minBlockingSeverity}）</SelectItem>
                )}
                {BLOCKING_SEVERITY_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">单分支债务上限</span>
            <Input
              value={active.maxDeferredDebtPerBranch}
              aria-label="单分支债务上限"
              inputMode="numeric"
              placeholder={editingGlobal ? "必填" : `继承（${bundle.global.maxDeferredDebtPerBranch}）`}
              onChange={(e) => patchActive({ maxDeferredDebtPerBranch: e.target.value })}
            />
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">盲审软超时（分钟）</span>
            <Input
              value={active.softTimeoutMin}
              aria-label="盲审软超时"
              inputMode="numeric"
              placeholder={editingGlobal ? "必填" : `继承（${bundle.global.softTimeoutMin}）`}
              onChange={(e) => patchActive({ softTimeoutMin: e.target.value })}
            />
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">盲审硬超时（分钟）</span>
            <Input
              value={active.hardTimeoutMin}
              aria-label="盲审硬超时"
              inputMode="numeric"
              placeholder={editingGlobal ? "必填" : `继承（${bundle.global.hardTimeoutMin}）`}
              onChange={(e) => patchActive({ hardTimeoutMin: e.target.value })}
            />
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">最少盲审席位数</span>
            <Input
              value={active.minSeatCount}
              aria-label="最少盲审席位数"
              inputMode="numeric"
              placeholder={editingGlobal ? "必填（1–6）" : `继承（${bundle.global.minSeatCount}）`}
              onChange={(e) => patchActive({ minSeatCount: e.target.value })}
            />
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">最少异构家族数</span>
            <Input
              value={active.minDistinctVendorFamilies}
              aria-label="最少异构家族数"
              inputMode="numeric"
              placeholder={editingGlobal ? "必填（1–6）" : `继承（${bundle.global.minDistinctVendorFamilies}）`}
              onChange={(e) => patchActive({ minDistinctVendorFamilies: e.target.value })}
            />
          </div>
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-2 @min-[28rem]:grid-cols-2 @min-[48rem]:grid-cols-3">
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">提交门禁档位</span>
            <Select
              value={active.commitGateTier || NO_VALUE}
              onValueChange={(value) => patchActive({ commitGateTier: value === NO_VALUE ? "" : value })}
            >
              <SelectTrigger aria-label="提交门禁档位" className={SELECT_TRIGGER_CLASS}>
                <SelectValue placeholder="继承全局" />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {editingGlobal ? null : (
                  <SelectItem value={NO_VALUE}>继承全局（{bundle.global.commitGateTier}）</SelectItem>
                )}
                {GATE_TIER_CHOICES.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">收尾门禁档位</span>
            <Select
              value={active.finishGateTier || NO_VALUE}
              onValueChange={(value) => patchActive({ finishGateTier: value === NO_VALUE ? "" : value })}
            >
              <SelectTrigger aria-label="收尾门禁档位" className={SELECT_TRIGGER_CLASS}>
                <SelectValue placeholder="继承全局" />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {editingGlobal ? null : (
                  <SelectItem value={NO_VALUE}>继承全局（{bundle.global.finishGateTier}）</SelectItem>
                )}
                {GATE_TIER_CHOICES.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">盲审席位归档</span>
            <Select
              value={active.autoArchiveReviewSeats || NO_VALUE}
              onValueChange={(value) =>
                patchActive({ autoArchiveReviewSeats: value === NO_VALUE ? "" : value })
              }
            >
              <SelectTrigger aria-label="盲审席位归档" className={SELECT_TRIGGER_CLASS}>
                <SelectValue placeholder="继承全局" />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {editingGlobal ? null : (
                  <SelectItem value={NO_VALUE}>继承全局（{bundle.global.autoArchiveReviewSeats}）</SelectItem>
                )}
                {ARCHIVE_CHOICES.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">强制验收场景</span>
            <Select
              value={active.requireAcceptanceScenarios || NO_VALUE}
              onValueChange={(value) =>
                patchActive({ requireAcceptanceScenarios: value === NO_VALUE ? "" : value })
              }
            >
              <SelectTrigger aria-label="强制验收场景" className={SELECT_TRIGGER_CLASS}>
                <SelectValue placeholder="继承全局" />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {editingGlobal ? null : (
                  <SelectItem value={NO_VALUE}>
                    继承全局（{bundle.global.requireAcceptanceScenarios ? "开启" : "关闭"}）
                  </SelectItem>
                )}
                {TRI_STATE_CHOICES.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1 text-[11px] text-muted-foreground">
            <span className="block truncate">异步结算唤醒父线程</span>
            <Select
              value={active.notifyParentOnAsyncSettle || NO_VALUE}
              onValueChange={(value) =>
                patchActive({ notifyParentOnAsyncSettle: value === NO_VALUE ? "" : value })
              }
            >
              <SelectTrigger aria-label="异步结算唤醒父线程" className={SELECT_TRIGGER_CLASS}>
                <SelectValue placeholder="继承全局" />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {editingGlobal ? null : (
                  <SelectItem value={NO_VALUE}>
                    继承全局（{bundle.global.notifyParentOnAsyncSettle ? "开启" : "关闭"}）
                  </SelectItem>
                )}
                {TRI_STATE_CHOICES.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1">
          <p className="text-[11px] text-muted-foreground">受保护路径 glob（内置底线不可移除）</p>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {BASE_PROTECTED_GLOBS.map((floor) => (
              <Badge key={floor} variant="secondary" className="font-mono">{floor} · 底线</Badge>
            ))}
            {customGlobs.map((entry) => (
              <span key={entry} className="inline-flex max-w-full min-w-0 items-center rounded border border-border bg-background pl-2 pr-0.5 text-xs">
                <span className="min-w-0 truncate font-mono">{entry}</span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                  aria-label={`移除受保护路径 ${entry}`}
                  onClick={() => patchActive({ protectedGlobs: active.protectedGlobs.filter((x) => x !== entry) })}
                >
                  <Icon name="X" className="size-3" aria-hidden="true" />
                </Button>
              </span>
            ))}
          </div>
          <Input
            value={globInput}
            aria-label="新增受保护 glob"
            placeholder="例如 .github/**，回车添加"
            onChange={(e) => setGlobInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              const next = globInput.trim();
              if (!next || FLOOR_GLOB_SET.has(next) || active.protectedGlobs.includes(next)) return;
              patchActive({ protectedGlobs: [...active.protectedGlobs, next] });
              setGlobInput("");
            }}
          />
        </div>

        <div className="space-y-1">
          <p className="text-[11px] text-muted-foreground">受保护分支</p>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {active.protectedBranches.map((branch) => (
              <span key={branch} className="inline-flex max-w-full min-w-0 items-center rounded border border-border bg-background pl-2 pr-0.5 text-xs">
                <span className="min-w-0 truncate font-mono">{branch}</span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                  aria-label={`移除受保护分支 ${branch}`}
                  onClick={() => patchActive({ protectedBranches: active.protectedBranches.filter((x) => x !== branch) })}
                >
                  <Icon name="X" className="size-3" aria-hidden="true" />
                </Button>
              </span>
            ))}
          </div>
          <Input
            value={branchInput}
            aria-label="新增受保护分支"
            placeholder="例如 release/*，回车添加"
            onChange={(e) => setBranchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              const next = branchInput.trim();
              if (!next || active.protectedBranches.includes(next)) return;
              patchActive({ protectedBranches: [...active.protectedBranches, next] });
              setBranchInput("");
            }}
          />
        </div>

        <div className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2">
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-medium text-foreground">交付前必须人工签收（仅限界面）</p>
            <p className="text-[11px] text-muted-foreground">
              {editingGlobal
                ? "开启后所有项目都必须在界面批准签收才能完成会话。"
                : "项目仅可收紧为开启；若全局已开启则不可在此关闭。"}
            </p>
          </div>
          <Switch
            checked={editingGlobal ? active.requireSignoff : bundle.global.requireSignoff || active.requireSignoff}
            disabled={!editingGlobal && bundle.global.requireSignoff}
            aria-label="交付前必须人工签收"
            onCheckedChange={(checked) => patchActive({ requireSignoff: checked })}
          />
        </div>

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
