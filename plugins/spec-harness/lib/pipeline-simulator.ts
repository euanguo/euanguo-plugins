import type {
  EfficiencyConfig,
  P0WaiverPolicy,
  ParallelIsolationMode,
  Track,
} from "./schemas.ts";

export type SimulationScenarioId = "happy" | "gate_fail" | "dispute" | "p0_waiver";

export interface SimulatedFlowNode {
  readonly id: string;
  readonly label: string;
  readonly sublabel: string;
  readonly tone: "default" | "active" | "success" | "warning" | "danger" | "muted";
  readonly badge?: string;
  readonly skipped?: boolean;
  readonly lane: "spine" | "branch";
  readonly anchorId?: string;
  readonly branchTag?: string;
  readonly explanation: string;
  readonly controlledBy: string;
}

export interface SimulatedGhostBranch {
  readonly anchorId: string;
  readonly targetScenario: SimulationScenarioId;
  readonly label: string;
}

export interface SimulatedFlowResult {
  readonly nodes: readonly SimulatedFlowNode[];
  readonly ghostBranches: readonly SimulatedGhostBranch[];
  readonly estimatedThreads: number;
  readonly humanStops: number;
  readonly tokenTier: "低（省额）" | "中（平衡）" | "高（冷审）";
  readonly tokenHint: string;
  readonly summaryLine: string;
}

export const SIMULATION_SCENARIOS: ReadonlyArray<{
  readonly id: SimulationScenarioId;
  readonly label: string;
}> = [
  { id: "happy", label: "顺风一次过" },
  { id: "gate_fail", label: "门禁首败" },
  { id: "dispute", label: "P1 误报申诉" },
  { id: "p0_waiver", label: "P0 豁免拦截" },
];

const SIM_TRACK_LABELS: Record<Track, string> = {
  lite: "Lite 轻量轨",
  standard: "Standard 标准轨",
  strict: "Strict 严苛轨",
};

export function buildSimulatedFlow(params: {
  readonly efficiency: EfficiencyConfig;
  readonly track: Track;
  readonly scenario: SimulationScenarioId;
  readonly p0WaiverPolicy?: P0WaiverPolicy;
  readonly parallelReviewers?: number;
  readonly parallelIsolation?: ParallelIsolationMode;
  readonly autoApprovePlan?: boolean;
}): SimulatedFlowResult {
  const {
    efficiency,
    track,
    scenario,
    p0WaiverPolicy = "human_ui_only",
    parallelReviewers = 2,
    parallelIsolation = "auto",
    autoApprovePlan = false,
  } = params;

  const isLite = track === "lite";
  const isStrict = track === "strict";
  const hasSeparatePreflight = isStrict && efficiency.strictSeparatePreflight;
  const hasWarmFix =
    efficiency.warmWorkerFixMode === "first_failure" &&
    efficiency.warmWorkerFixMaxAttempts > 0 &&
    (isLite || parallelIsolation !== "in_place");
  const inPlaceDisablesWarmFix =
    !isLite &&
    parallelIsolation === "in_place" &&
    efficiency.warmWorkerFixMode === "first_failure" &&
    efficiency.warmWorkerFixMaxAttempts > 0;
  const hasIncrementalReuse =
    efficiency.reviewReuseMode === "incremental_reuse" &&
    efficiency.reviewMaxReuseRounds > 0;
  const hasSplitArbitration =
    !isLite &&
    parallelReviewers > 1 &&
    efficiency.reviewArbitrationMode === "split_and_dispute";
  const arbitrationEnabled = efficiency.reviewArbitrationMode !== "off";
  const hasSimplify =
    (isStrict && efficiency.simplifyPolicy !== "off") ||
    (track === "standard" && efficiency.simplifyPolicy === "always");

  const diffDesc =
    efficiency.reviewDiffMode === "index_only"
      ? "始终按波次索引按需读"
      : efficiency.reviewDiffMode === "inline_full"
        ? `全量内联 (≤${Math.round(efficiency.reviewDiffInlineMaxBytes / 1000)}KB)`
        : `≤${Math.round(efficiency.reviewDiffInlineMaxBytes / 1000)}KB 内联 / 超限索引`;

  const panelDesc = isLite
    ? "1 位异构盲审"
    : efficiency.reviewReverifyPanelMode === "full_panel"
      ? `${parallelReviewers} 位全员盲审`
      : efficiency.reviewReverifyPanelMode === "raising_plus_one"
        ? `首轮 ${parallelReviewers} 位 · 复验提错+1`
        : `首轮 ${parallelReviewers} 位 · 复验单主审`;

  const isolationDesc = isLite
    ? "单波直写"
    : parallelIsolation === "in_place"
      ? "同目录无重叠并行"
      : parallelIsolation === "worktree"
        ? "隔离 Worktree 并行"
        : "自动隔离 / 同目录按需";

  const nodes: SimulatedFlowNode[] = [];

  if (isStrict) {
    nodes.push({
      id: "spec_review",
      label: "规格盲审",
      sublabel: "只读审 OpenSpec",
      tone: "default",
      lane: "spine",
      explanation:
        "Strict 轨在写代码前先由独立只读线程核对 OpenSpec 契约、边界和仓库事实，避免带错开工。",
      controlledBy: "交付轨 = Strict 严苛轨",
    });
    nodes.push({
      id: "preflight",
      label: hasSeparatePreflight ? "独立冷探路" : "探路已并入 Plan",
      sublabel: hasSeparatePreflight ? "多开 1 个探路线程" : "省 1 次全仓冷读",
      tone: hasSeparatePreflight ? "active" : "muted",
      skipped: !hasSeparatePreflight,
      lane: "spine",
      badge: hasSeparatePreflight ? "独立" : "已合并",
      explanation: hasSeparatePreflight
        ? "开启「Strict 独立预检探路」后，会先单独派发只读 Preflight 线程摸底，再进 Plan。"
        : "默认关闭独立预检：把仓库摸底合并进单轮 Plan，直接省掉 1 次全仓冷启动和上下文复读。",
      controlledBy: "Strict 轨独立运行预检探路",
    });
  }

  if (!isLite) {
    nodes.push({
      id: "plan",
      label: "Plan 拆波",
      sublabel: autoApprovePlan ? "拆完自动放行" : "暂停审阅 DAG",
      tone: autoApprovePlan ? "default" : "warning",
      lane: "spine",
      badge: autoApprovePlan ? "免停" : "停 1 次",
      explanation: autoApprovePlan
        ? "已开启自动放行：Plan 生成无环 Wave DAG 后立即派发写线程，中途不暂停。"
        : "默认在生成 Wave DAG 后暂停 1 次，让你确认波次依赖和改动范围后再开始消耗写 Token。",
      controlledBy: "Plan 拆波后默认自动放行",
    });
  }

  nodes.push({
    id: "waves",
    label: isLite ? "单波实现" : "并行波次开发",
    sublabel: isolationDesc,
    tone: "default",
    lane: "spine",
    explanation: isLite
      ? "Lite 轨跳过独立 Plan，直接按单波快速实现并提交验证。"
      : `按无环 DAG 并发推进波次（当前隔离策略：${isolationDesc}），每个切片严守允许修改路径。`,
    controlledBy: "并行波次隔离策略 & 最大写并发数",
  });

  const hasParentMilestoneCheckpoint =
    !isLite && efficiency.parentMilestoneReviewMode === "checkpoint";
  const hasParentMilestoneAdvisory =
    !isLite && efficiency.parentMilestoneReviewMode === "advisory";
  const hasParentDeliverySignOff =
    efficiency.parentDeliverySignOff === "always" ||
    (!isLite && efficiency.parentDeliverySignOff === "non_lite");

  nodes.push({
    id: "host_gate",
    label: "Host 硬门禁",
    sublabel: "快检 + Anti-Goodhart",
    tone: scenario === "gate_fail" ? "danger" : "success",
    lane: "spine",
    badge: "零 Token",
    explanation:
      "Host 本地执行编译/单测与静态 Diff 防作弊扫描，任何预设下绝不弱化或跳过。",
    controlledBy: "零信任底线（不可关闭）",
  });

  if (hasParentMilestoneCheckpoint || hasParentMilestoneAdvisory) {
    nodes.push({
      id: "parent_milestone",
      label: hasParentMilestoneCheckpoint ? "主线程架构复核" : "主线程按风险巡检",
      sublabel: hasParentMilestoneCheckpoint
        ? "波次完工停靠 · 核大方向"
        : "零风险静默 · 有信号才巡检",
      tone: hasParentMilestoneCheckpoint ? "warning" : "active",
      lane: "spine",
      badge: hasParentMilestoneCheckpoint ? "复核闸口" : "按风险触发",
      explanation: hasParentMilestoneCheckpoint
        ? "全波次完工后暂停并向主线程推送精简架构摘要（越界清单+告警），主线程放行并注入盲审焦点，或直接打回整改。"
        : "顺畅无风险波次全程静默不打扰；仅当波次出现越界申报、Diff Guard 警告、Scope Judge 或重规划信号时，零阻塞推送精简简报供主线程追加盲审焦点或叫停整改。",
      controlledBy: "主线程里程碑架构复核策略",
    });
  }

  if (scenario === "gate_fail") {
    nodes.push({
      id: "gate_recovery",
      label: hasWarmFix ? "唤醒原 Worker 热修" : "新开冷修复线程",
      sublabel: hasWarmFix
        ? `热上下文就地修 (上限 ${efficiency.warmWorkerFixMaxAttempts} 次)`
        : inPlaceDisablesWarmFix
          ? "同目录并行不启用热修，走冷修复"
          : "不复用原线程，防惯性",
      tone: hasWarmFix ? "active" : "warning",
      lane: "branch",
      anchorId: "host_gate",
      branchTag: "首败回路",
      badge: hasWarmFix ? "热修" : "冷起",
      explanation: hasWarmFix
        ? `首次未过门禁时直接唤醒原 Worker 热线程就地修（最多 ${efficiency.warmWorkerFixMaxAttempts} 次），省掉整轮冷读；若重复失败仍会切新线程并触发 2-Strike 熔断。`
        : inPlaceDisablesWarmFix
          ? "当前并行隔离策略为「同目录无 Worktree 并行 (in_place)」：为防止多切片在同一目录交叉污染基线，门禁失败不复用原 Worker 热修，直接按安全边界恢复并由冷上下文修复。"
          : "每次门禁失败都销毁上下文重开全新的 Remediation 线程，完全消除上下文惯性，但耗时与 Token 更高。",
      controlledBy: inPlaceDisablesWarmFix
        ? "并行波次隔离策略 (in_place) & 门禁首败策略"
        : "波次门禁首次失败修复策略",
    });
  }

  nodes.push({
    id: "review",
    label: "异构盲审",
    sublabel: `${panelDesc} · ${hasIncrementalReuse ? "增量复用" : "每轮冷审"}`,
    tone: scenario === "dispute" || scenario === "p0_waiver" ? "warning" : "default",
    lane: "spine",
    badge: hasIncrementalReuse ? "复用" : "冷审",
    explanation: `Diff 投喂：${diffDesc}。Round 2+ ${
      hasIncrementalReuse
        ? `默认复用原审查线程并只投喂增量 Delta（上限 ${efficiency.reviewMaxReuseRounds} 轮 / ${
            efficiency.reviewReuseMaxDeltaBytes === 0
              ? "不限大小"
              : `${Math.round(efficiency.reviewReuseMaxDeltaBytes / 1000)}KB`
          }），超限自动逃生回退冷审。`
        : "每轮都会起全新冷上下文线程独立全量重审。"
    }`,
    controlledBy: "盲审复用策略 / 复验面板范围 / Diff 投喂方式",
  });

  if (scenario === "dispute") {
    if (!arbitrationEnabled) {
      nodes.push({
        id: "no_arb",
        label: "无仲裁 · 直接修复",
        sublabel: "全按审查意见硬改再复验",
        tone: "warning",
        lane: "branch",
        anchorId: "review",
        branchTag: "关闭仲裁",
        badge: "未开启仲裁",
        explanation:
          "当前关闭了 Review 单轮仲裁：即使出现疑似误报或面板分歧，也必须由 Remediation 修改代码后再走一轮复验。",
        controlledBy: "Review 误报/分歧单轮仲裁时机 = 关闭",
      });
    } else if (hasSplitArbitration) {
      nodes.push({
        id: "split_arb",
        label: "主线程单轮仲裁",
        sublabel: "双审分歧即直接裁决",
        tone: "active",
        lane: "branch",
        anchorId: "review",
        branchTag: "双审分歧",
        badge: "省 1 轮修复",
        explanation:
          "异构双审出现一 PASS 一 FAIL 分歧时，不急着派 Remediation，直接唤醒主线程单轮定案：误报立即豁免入账，真 Bug 才派修复。",
        controlledBy: "Review 仲裁时机 = 双审分歧即先仲裁",
      });
    } else {
      nodes.push({
        id: "rem_dispute",
        label: "Remediation 举证申诉",
        sublabel: "查证后单条限申诉 1 次",
        tone: "default",
        lane: "branch",
        anchorId: "review",
        branchTag: "误报举证",
        explanation:
          "Remediation 先查代码与测试，确认是误报或违背既定决策后才附证据发起申诉（物理限 1 次，禁扯皮）。",
        controlledBy: "Review 仲裁时机 = 仅申诉/僵局时仲裁",
      });
      nodes.push({
        id: "parent_arb",
        label: "主线程单轮定案",
        sublabel: "维持原判 或 豁免写入决策",
        tone: "active",
        lane: "branch",
        anchorId: "review",
        branchTag: "误报举证",
        badge: "防复报",
        explanation:
          "主线程结合前期讨论背景一锤定音：P1/P2 豁免自动写入「已裁决豁免清单」透传下轮盲审防复报；驳回则锁死禁止二次申诉。",
        controlledBy: "Review 单轮仲裁闭环",
      });
    }
  }

  if (scenario === "p0_waiver") {
    nodes.push({
      id: "p0_guard",
      label: "P0 人类豁免锁",
      sublabel:
        p0WaiverPolicy === "human_ui_only"
          ? "物理拦截 · 必须工作台/侧栏点确认"
          : "工作台确认或主对话明确授权",
      tone: "danger",
      lane: "branch",
      anchorId: "review",
      branchTag: "发现 P0",
      badge: "人类硬锁",
      explanation:
        p0WaiverPolicy === "human_ui_only"
          ? "最高安全护栏：任何 AI 线程（含主线程与线程内 CLI）调用豁免 P0 都会被 Host 物理拦截，必须你本人在工作台或侧栏二次确认才放行。"
          : "允许你在工作台确认，或在主对话明确口头授权后由主线程带确认标记执行（仍禁止静默豁免）。",
      controlledBy: "P0 高危豁免护栏策略",
    });
  }

  if (!isLite) {
    nodes.push({
      id: "simplify",
      label: hasSimplify ? "审后精简 Simplify" : "跳过精简",
      sublabel: !hasSimplify
        ? "不额外起线程"
        : efficiency.simplifyPolicy === "always"
          ? "每次必跑"
          : `≥${efficiency.simplifyMinChangedLines} 行或 ≥${efficiency.simplifyMinChangedFiles} 文件触发`,
      tone: hasSimplify ? "default" : "muted",
      skipped: !hasSimplify,
      lane: "spine",
      badge: hasSimplify
        ? efficiency.simplifyPolicy === "always"
          ? "必跑"
          : "按体量"
        : "跳过",
      explanation: hasSimplify
        ? "盲审通过后仅对本次 Diff 做行为等价化简（绝不弱化安全检查或测试）。"
        : "当前配置跳过 Simplify，盲审通过后直奔里程碑验收与归档提交，进一步提速。",
      controlledBy: "盲审通过后 Simplify 精简策略",
    });
  }

  if (hasParentDeliverySignOff) {
    nodes.push({
      id: "parent_signoff",
      label: "主线程交付终验",
      sublabel: "对照原始需求 & P0/P1 总验收",
      tone: "active",
      lane: "spine",
      badge: "终验签收",
      explanation:
        "盲审与里程碑门禁通过后、归档提交前，自动唤醒主线程对照原始业务意图核验是否正规根治；签收后立即归档，发现伪修复直接打回整改。",
      controlledBy: "主线程交付终验签收策略",
    });
  }

  nodes.push({
    id: "archive",
    label: "归档 & 本地提交",
    sublabel: "绝不执行 git push",
    tone: "success",
    lane: "spine",
    explanation:
      "Host 原子归档 OpenSpec 变更并执行本地 git commit，推送与建 PR 始终由你决定。",
    controlledBy: "Host 本地提交底线",
  });

  const ghostBranches: SimulatedGhostBranch[] =
    scenario === "happy"
      ? [
          {
            anchorId: "host_gate",
            targetScenario: "gate_fail",
            label: "↺ 门禁首败时下挂修复回路",
          },
          {
            anchorId: "review",
            targetScenario: "dispute",
            label: "↳ 分歧 / P0 时下挂仲裁与人类锁",
          },
        ]
      : [];

  const baseThreads = isLite ? 2 : isStrict ? (hasSeparatePreflight ? 7 : 6) : 5;
  const scenarioDelta =
    scenario === "gate_fail"
      ? hasWarmFix
        ? 0
        : 1
      : scenario === "dispute"
        ? !arbitrationEnabled
          ? 2
          : hasSplitArbitration
            ? 0
            : 1
        : scenario === "p0_waiver"
          ? 1
          : 0;
  const simplifyDelta = !isLite && !hasSimplify ? -1 : 0;
  const estimatedThreads = Math.max(2, baseThreads + scenarioDelta + simplifyDelta);

  const humanStops =
    (isLite || autoApprovePlan ? 0 : 1) + (scenario === "p0_waiver" ? 1 : 0);

  const tokenScore =
    (hasIncrementalReuse ? 0 : 2) +
    (hasWarmFix ? 0 : 1) +
    (efficiency.reviewDiffMode === "index_only"
      ? 0
      : efficiency.reviewDiffMode === "auto"
        ? 1
        : 2) +
    (hasSimplify && efficiency.simplifyPolicy === "always" ? 1 : 0);

  const tokenTier: SimulatedFlowResult["tokenTier"] =
    tokenScore <= 1 ? "低（省额）" : tokenScore <= 3 ? "中（平衡）" : "高（冷审）";

  const activeStepLabels = nodes
    .filter((n) => !n.skipped)
    .map((n) => n.label)
    .join(" → ");

  return {
    nodes,
    ghostBranches,
    estimatedThreads,
    humanStops,
    tokenTier,
    tokenHint: `${diffDesc} · ${hasIncrementalReuse ? "复验复用原线程" : "每轮冷上下文"}`,
    summaryLine: `${SIM_TRACK_LABELS[track]} · ${activeStepLabels}`,
  };
}
