import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders as useProviders,
  useBbNavigate,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import type {
  EvolveSettingsDto,
  KnowledgeHealthSnapshotDto,
  SkillHealthSummaryDto,
} from "../../lib/schemas/evolve.ts";
import { copyToClipboard } from "../../lib/ui/format.ts";
import {
  formatReasoningOptionLabel,
  resolveReasoningOptions,
  type ExecutionOptionsResponse,
} from "../../lib/ui/provider-options.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

export type GovernanceScopeKey =
  | "pending"
  | "health"
  | "consolidate"
  | "skills"
  | "workflow";

const DEFAULT_OPTION = "__default__";

export interface GovernanceLaunchContext {
  readonly scopes: ReadonlyArray<GovernanceScopeKey>;
  readonly title?: string;
  readonly health?: KnowledgeHealthSnapshotDto | null;
  readonly skillIssues?: ReadonlyArray<SkillHealthSummaryDto>;
  readonly focusSession?: {
    readonly id: string;
    readonly objective: string;
    readonly continuationAction?: string | null;
  } | null;
  readonly focusHint?: string;
}

interface GovernanceLaunchDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly detail: ProjectDetailData;
  readonly settings?: EvolveSettingsDto | null;
  readonly launchContext: GovernanceLaunchContext;
  readonly onSpawned?: () => void;
}

function buildGovernancePrompt(
  detail: ProjectDetailData,
  scopes: ReadonlySet<GovernanceScopeKey>,
  ctx: GovernanceLaunchContext,
): string {
  const { project, pendingCandidates, topics, episodicByTier, sessions } = detail;
  const lines: string[] = [
    `请作为「${project.displayName}」的 Evolve 知识治理协作者（projectKey: ${project.projectKey}），执行以下外置知识库治理任务：`,
    "",
    "【硬性零侵入约束】",
    "- 禁止在业务仓库根目录或 worktree 内创建 `.evolve/`、`wiki/`、`.codegraph/`、`AGENTS.md` 或修改仓库业务代码。",
    `- 全部读取与持久化操作必须通过 BB Evolve MCP 工具与外置目录完成（当前外置根：${project.evolveRoot}）。`,
    "",
  ];

  if (scopes.has("pending")) {
    lines.push(`【1. 待审候选分诊 (${pendingCandidates.length} 条)】`);
    if (pendingCandidates.length === 0) {
      lines.push("- 当前待审队列为空，如发现近期遗漏可顺便核查。\n");
    } else {
      for (const c of pendingCandidates.slice(0, 10)) {
        lines.push(`- [${c.kind}] ${c.title} (id=${c.id}, source=${c.source})`);
      }
      if (pendingCandidates.length > 10) {
        lines.push(`- （其余 ${pendingCandidates.length - 10} 条请从工作台或记忆待审全量遍历）`);
      }
      lines.push(
        "- 对每条候选给出明确裁决：批准入记忆 / 升格为 Rule Overlay / 沉淀升级为 Wiki 指南 / 忽略去重，并附简洁理由。",
        "",
      );
    }
  }

  if (scopes.has("health")) {
    const conflicts =
      ctx.health?.conflicts.filter(
        (c) => c.status === "open" || c.status === "contested",
      ) ?? [];
    const lintCount = ctx.health?.lintFindings.length ?? 0;
    const promotions = ctx.health?.promotionCandidates ?? [];
    lines.push("【2. 知识健康、冲突裁决与 Wiki 晋升】");
    lines.push(
      `- 未裁决冲突：${conflicts.length} 条；Lint 告警：${lintCount} 条；可晋升高频情景记忆：${promotions.length} 条。`,
    );
    for (const conf of conflicts.slice(0, 6)) {
      lines.push(
        `- 冲突 [${conf.relation}] ${conf.leftId} ↔ ${conf.rightId}: ${conf.reason}`,
      );
    }
    for (const promo of promotions.slice(0, 5)) {
      lines.push(
        `- 建议晋升 Wiki (reads=${promo.readCount}, scene=${promo.scene}): ${promo.snippet.slice(0, 120)}`,
      );
    }
    lines.push(
      "- 请对比相关 Wiki/Memory 条目原文后裁决冲突（supersedes / keep_both / merge）并记录 resolutionRationale；对可晋升记忆生成 Wiki 变更提案或升级建议。",
      "",
    );
  }

  if (scopes.has("consolidate")) {
    lines.push("【3. 工作记忆分层与 Fuzzy 主题聚簇】");
    lines.push(
      `- 当前分层：Hot=${episodicByTier?.hot ?? 0}, Warm=${episodicByTier?.warm ?? 0}, Fuzzy=${episodicByTier?.fuzzy ?? 0}, Deep=${episodicByTier?.deep ?? 0}；已有主题=${topics.slice(0, 6).map((t) => `#${t.topic}`).join(", ") || "无"}。`,
    );
    lines.push(
      "- 检查主题边界、低活跃条目降温、高质量 Fuzzy 概要节点精炼提纯，保持 P=-1 置顶约束独立。",
      "",
    );
  }

  if (scopes.has("skills")) {
    lines.push("【4. Skill 经验膨胀整理与规范校验】");
    if (ctx.skillIssues && ctx.skillIssues.length > 0) {
      for (const s of ctx.skillIssues.slice(0, 6)) {
        lines.push(
          `- Skill 「${s.skillName}」: inline=${s.inline}/total=${s.total}${s.consolidateRecommended ? " [建议聚簇去膨胀]" : ""}${s.reasons.length ? ` (${s.reasons.join("; ")})` : ""}`,
        );
      }
    } else {
      lines.push("- 检查本项目绑定的 Evolve Skills 是否有内联经验膨胀、失效条目或合约警告。");
    }
    lines.push(
      "- 需要自进化时请依据 `/workflow-evolve` 规范仅写入外置技能包或增量建议。",
      "",
    );
  }

  if (scopes.has("workflow")) {
    const focus = ctx.focusSession ?? sessions.find((s) => s.status === "open") ?? sessions[0];
    lines.push("【5. Workflow Session 续跑与闭环】");
    if (focus) {
      lines.push(
        `- 目标会话：${focus.id} — ${focus.objective}${focus.continuationAction ? ` (推荐动作: ${focus.continuationAction})` : ""}`,
      );
    }
    lines.push("- 使用 Evolve Session 工具检查未完成步骤、命中知识与封闭产出，并推进下一步验证。", "");
  }

  if (ctx.focusHint) {
    lines.push(`【补充上下文】\n${ctx.focusHint}\n`);
  }

  lines.push("最后请汇报：（1）执行的所有裁决/变更摘要；（2）是否新增/更新了 Wiki 或 Rule Overlay；（3）仍需人工确认的决策项。");
  return lines.join("\n").trim();
}

export function GovernanceLaunchDialog({
  open,
  onOpenChange,
  detail,
  settings,
  launchContext,
  onSpawned,
}: GovernanceLaunchDialogProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const providerDirectory = useProviders();

  const [selectedScopes, setSelectedScopes] = useState<Set<GovernanceScopeKey>>(
    () => new Set(launchContext.scopes.length > 0 ? launchContext.scopes : ["pending"]),
  );
  const [threadTitle, setThreadTitle] = useState("");
  const [promptText, setPromptText] = useState("");
  const [promptEdited, setPromptEdited] = useState(false);

  const [providerId, setProviderId] = useState<string>(DEFAULT_OPTION);
  const [modelId, setModelId] = useState<string>(DEFAULT_OPTION);
  const [reasoningLevel, setReasoningLevel] = useState<string>(DEFAULT_OPTION);
  const [catalogByProvider, setCatalogByProvider] = useState<
    Record<string, ExecutionOptionsResponse>
  >({});
  const [loadingProvider, setLoadingProvider] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  const routingProjectId = detail.project.bbProjectId ?? null;
  const routingEnvId =
    detail.project.worktrees.find((w) => w.environmentId)?.environmentId ?? null;

  const sortedProviders = useMemo(() => {
    return [...providerDirectory.providers].sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
    });
  }, [providerDirectory.providers]);

  const loadModels = useCallback(
    async (pid: string) => {
      if (!pid || pid === DEFAULT_OPTION || catalogByProvider[pid]) return;
      setLoadingProvider(pid);
      try {
        const res = await sdk.providers.models(
          routingProjectId
            ? { projectId: routingProjectId, providerId: pid }
            : routingEnvId
              ? { environmentId: routingEnvId, providerId: pid }
              : { providerId: pid },
        );
        setCatalogByProvider((prev) => ({ ...prev, [pid]: res }));
      } catch {
        // Non-blocking: user can still spawn with default model
      } finally {
        setLoadingProvider((curr) => (curr === pid ? null : curr));
      }
    },
    [catalogByProvider, routingEnvId, routingProjectId, sdk.providers],
  );

  const loadModelsRef = useRef(loadModels);
  loadModelsRef.current = loadModels;

  // Initialize fields cleanly only when the dialog transitions from closed -> open
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    const nextScopes = new Set<GovernanceScopeKey>(
      launchContext.scopes.length > 0 ? launchContext.scopes : ["pending"],
    );
    setSelectedScopes(nextScopes);
    setPromptEdited(false);
    setError(null);
    setCopied(false);
    setThreadTitle(
      launchContext.title ??
        `Evolve 治理 · ${detail.project.displayName}`,
    );
    setPromptText(buildGovernancePrompt(detail, nextScopes, launchContext));
    const initProvider = settings?.extractorProviderId ?? DEFAULT_OPTION;
    setProviderId(initProvider);
    setModelId(settings?.extractorModel ?? DEFAULT_OPTION);
    setReasoningLevel(settings?.extractorReasoningLevel ?? DEFAULT_OPTION);
    if (initProvider !== DEFAULT_OPTION) {
      void loadModelsRef.current(initProvider);
    }
  }, [detail, launchContext, open, settings]);

  const toggleScope = (key: GovernanceScopeKey) => {
    setSelectedScopes((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        if (next.size > 1) next.delete(key);
      } else {
        next.add(key);
      }
      if (!promptEdited) {
        setPromptText(buildGovernancePrompt(detail, next, launchContext));
      }
      return next;
    });
  };

  const activeCatalog =
    providerId !== DEFAULT_OPTION ? catalogByProvider[providerId] : undefined;
  const catalogModels = activeCatalog?.models ?? [];
  const defaultModel = useMemo(
    () => catalogModels.find((m) => m.isDefault) ?? null,
    [catalogModels],
  );
  const selectedModel = useMemo(
    () =>
      modelId === DEFAULT_OPTION
        ? null
        : catalogModels.find((m) => m.model === modelId || m.id === modelId) ?? null,
    [catalogModels, modelId],
  );
  const activeProviderMeta = useMemo(
    () => sortedProviders.find((p) => p.id === providerId) ?? null,
    [providerId, sortedProviders],
  );
  const reasoningOptions = useMemo(
    () =>
      providerId === DEFAULT_OPTION
        ? []
        : resolveReasoningOptions({
            provider: activeProviderMeta,
            selectedModel,
            defaultModel,
          }),
    [activeProviderMeta, defaultModel, providerId, selectedModel],
  );

  const handleSpawn = async () => {
    const cleanPrompt = promptText.trim();
    const cleanTitle = threadTitle.trim() || `Evolve 治理 · ${detail.project.displayName}`;
    if (!cleanPrompt) return;
    setBusy(true);
    setError(null);
    try {
      const res = await rpc.call("spawnGovernanceThread", {
        projectKey: detail.project.projectKey,
        title: cleanTitle.slice(0, 160),
        prompt: cleanPrompt,
        providerId: providerId === DEFAULT_OPTION ? null : providerId,
        model:
          providerId === DEFAULT_OPTION || modelId === DEFAULT_OPTION
            ? null
            : modelId,
        reasoningLevel:
          providerId === DEFAULT_OPTION || reasoningLevel === DEFAULT_OPTION
            ? null
            : reasoningLevel,
      });
      onSpawned?.();
      onOpenChange(false);
      navigate.toThread(res.threadId, { split: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const scopeItems: ReadonlyArray<{
    readonly key: GovernanceScopeKey;
    readonly label: string;
    readonly countHint?: number;
  }> = [
    {
      key: "pending",
      label: "待审分诊",
      countHint: detail.pendingCandidates.length,
    },
    {
      key: "health",
      label: "冲突与健康治理",
      countHint: detail.unresolvedConflictsCount,
    },
    {
      key: "consolidate",
      label: "记忆分层与 Fuzzy 聚簇",
    },
    {
      key: "skills",
      label: "Skill 膨胀检查",
    },
    {
      key: "workflow",
      label: "Workflow 会话续跑",
      countHint: detail.sessions.filter((s) => s.status === "open").length,
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" data-bb-plugin="evolve">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">
            派发 Agent 协作治理线程
          </DialogTitle>
          <DialogDescription className="text-xs">
            聚合本项目待治理维度生成结构化指令，以可见 BB 线程启动并通过只读/外置 MCP 协同治理（绝不修改业务仓库代码）。
          </DialogDescription>
        </DialogHeader>

        <ScrollArea viewportProps={{ className: "max-h-[68vh] pr-1" }}>
          <div className="space-y-3 text-xs">
            {error ? (
              <Alert variant="destructive">
                <Icon name="AlertCircle" className="size-4" />
                <AlertTitle className="text-xs">派发失败</AlertTitle>
                <AlertDescription className="text-xs">{error}</AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <Label className="text-xs">线程标题</Label>
              <Input
                value={threadTitle}
                onChange={(e) => setThreadTitle(e.target.value)}
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs">组合治理范围</Label>
                {promptEdited ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => {
                      setPromptEdited(false);
                      setPromptText(
                        buildGovernancePrompt(detail, selectedScopes, launchContext),
                      );
                    }}
                  >
                    <Icon name="RotateCcw" className="mr-1 size-3" />
                    重新生成指令
                  </Button>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2 rounded-md border border-border/80 bg-muted/20 p-2.5">
                {scopeItems.map((item) => {
                  const checked = selectedScopes.has(item.key);
                  const checkboxId = `evolve-gov-scope-${item.key}`;
                  return (
                    <Label
                      key={item.key}
                      htmlFor={checkboxId}
                      className="flex cursor-pointer items-center gap-1.5 rounded border border-border/60 bg-background px-2 py-1 text-[11px] font-normal"
                    >
                      <Checkbox
                        id={checkboxId}
                        checked={checked}
                        onCheckedChange={() => toggleScope(item.key)}
                      />
                      <span>{item.label}</span>
                      {item.countHint !== undefined && item.countHint > 0 ? (
                        <Badge
                          variant="secondary"
                          className="evolve-tabular px-1 py-0 text-[10px]"
                        >
                          {item.countHint}
                        </Badge>
                      ) : null}
                    </Label>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">
                  供应商 (Provider)
                </Label>
                <Select
                  value={providerId}
                  onValueChange={(val) => {
                    setProviderId(val);
                    setModelId(DEFAULT_OPTION);
                    setReasoningLevel(DEFAULT_OPTION);
                    if (val !== DEFAULT_OPTION) {
                      void loadModels(val);
                    }
                  }}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value={DEFAULT_OPTION} className="text-xs">
                      跟随项目/提炼默认
                    </SelectItem>
                    {sortedProviders.map((p) => (
                      <SelectItem key={p.id} value={p.id} className="text-xs">
                        <div className="flex items-center gap-1.5">
                          <ProviderIcon
                            providerKind="agent"
                            provider={p}
                            className="size-3.5 shrink-0"
                          />
                          <span>{p.displayName}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">
                  模型 (Model)
                </Label>
                <Select
                  value={providerId === DEFAULT_OPTION ? DEFAULT_OPTION : modelId}
                  disabled={providerId === DEFAULT_OPTION}
                  onValueChange={(val) => {
                    setModelId(val);
                    setReasoningLevel(DEFAULT_OPTION);
                  }}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue
                      placeholder={
                        loadingProvider === providerId
                          ? "加载模型中..."
                          : "跟随供应商默认"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value={DEFAULT_OPTION} className="text-xs">
                      跟随供应商默认
                    </SelectItem>
                    {catalogModels.map((m) => (
                      <SelectItem key={m.model} value={m.model} className="text-xs">
                        {m.displayName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">
                  思考强度
                </Label>
                <Select
                  value={
                    providerId === DEFAULT_OPTION
                      ? DEFAULT_OPTION
                      : reasoningLevel
                  }
                  disabled={
                    providerId === DEFAULT_OPTION ||
                    reasoningOptions.length === 0
                  }
                  onValueChange={setReasoningLevel}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="跟随模型默认" />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value={DEFAULT_OPTION} className="text-xs">
                      跟随模型默认
                    </SelectItem>
                    {reasoningOptions.map((opt) => (
                      <SelectItem key={opt.id} value={opt.id} className="text-xs">
                        {formatReasoningOptionLabel(opt.id, opt.label)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">任务指令正文（支持启动前手调）</Label>
              <Textarea
                rows={10}
                value={promptText}
                onChange={(e) => {
                  setPromptEdited(true);
                  setPromptText(e.target.value);
                }}
                className="font-mono text-[11px] leading-relaxed"
              />
            </div>
          </div>
        </ScrollArea>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            onClick={() =>
              void copyToClipboard(promptText).then((ok) => {
                if (ok) {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }
              })
            }
          >
            <Icon name={copied ? "Check" : "Copy"} className="mr-1.5 size-3.5" />
            {copied ? "已复制指令" : "复制指令"}
          </Button>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="h-8 text-xs"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              size="sm"
              className="h-8 text-xs"
              disabled={busy || !promptText.trim()}
              onClick={() => void handleSpawn()}
            >
              <Icon
                name={busy ? "Loading" : "Play"}
                className={busy ? "mr-1.5 size-3.5 animate-spin" : "mr-1.5 size-3.5"}
              />
              {busy ? "创建线程中..." : "派发 BB 线程并前往"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
