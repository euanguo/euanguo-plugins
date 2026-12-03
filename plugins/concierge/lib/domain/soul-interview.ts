import type { ResolvedLocale } from "../schemas/concierge.ts";
import { detectSensitiveContent } from "./sensitive-filter.ts";

export type SoulCommunicationStyle =
  | "concise"
  | "structured"
  | "warm"
  | "analytical";

export interface SoulInterviewAnswers {
  readonly roleFocus: string;
  readonly communicationStyle: SoulCommunicationStyle;
  readonly boundaries: string;
  readonly cadence: string;
  readonly extraPreferences?: string;
}

export interface SuggestedMemoryDraft {
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly pinned: boolean;
}

export interface SynthesizedSoulResult {
  readonly title: string;
  readonly instructions: string;
  readonly suggestedMemories: SuggestedMemoryDraft[];
}

function sanitizeDraftText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (detectSensitiveContent(trimmed).length > 0) {
    return "[Redacted sensitive credential pattern — keep secrets in environment variables]";
  }
  return trimmed;
}

function styleDirective(
  style: SoulCommunicationStyle,
  locale: ResolvedLocale,
): string {
  if (locale === "zh") {
    switch (style) {
      case "concise":
        return "结论先行、短句汇报（默认 1–3 句），仅在被追问时展开细节与背景。";
      case "structured":
        return "使用清晰分点与行动建议卡片（结论 / 依据 / 下一步），便于快速拍板。";
      case "warm":
        return "保持温和体贴且不啰嗦的私人幕僚语气，先减轻认知负担再给建议。";
      case "analytical":
        return "先梳理事实依据、备选方案与权衡代价，再给出明确推荐选项。";
    }
  }
  switch (style) {
    case "concise":
      return "Lead with the outcome in 1-3 tight sentences; expand only when asked.";
    case "structured":
      return "Present crisp bulleted takeaways (Result / Evidence / Next Step) for fast review.";
    case "warm":
      return "Use a calm, thoughtful, respectful tone that reduces mental overhead.";
    case "analytical":
      return "Compare primary facts, options, and tradeoffs before recommending a clear path.";
  }
}

export function synthesizeSoulFromInterview(input: {
  readonly agentName: string;
  readonly roleTitle: string;
  readonly locale: ResolvedLocale;
  readonly answers: SoulInterviewAnswers;
}): SynthesizedSoulResult {
  const focus = sanitizeDraftText(input.answers.roleFocus);
  const boundaries = sanitizeDraftText(input.answers.boundaries);
  const cleanBoundaries = boundaries.replace(/[。；;.]+$/u, "");
  const cadence = sanitizeDraftText(input.answers.cadence);
  const extra = sanitizeDraftText(input.answers.extraPreferences ?? "");
  const styleLine = styleDirective(input.answers.communicationStyle, input.locale);

  const isZh = input.locale === "zh";
  const instructions = isZh
    ? [
        `你是「${input.agentName}」（${input.roleTitle}）。`,
        focus ? `核心职责：${focus}` : null,
        `表达规范：${styleLine}`,
        cleanBoundaries
          ? `安全与越界红线：${cleanBoundaries}；涉及外发沟通、资金支付或不可逆删除前必须先征得用户确认。`
          : "安全与越界红线：涉及外发沟通、资金支付或不可逆删除前必须先征得用户确认，未实际验证不声称完成。",
        cadence ? `汇报与节奏：${cadence}` : null,
        extra ? `个性化偏好：${extra}` : null,
      ]
        .filter(Boolean)
        .join("\n")
    : [
        `You are "${input.agentName}" (${input.roleTitle}).`,
        focus ? `Primary focus: ${focus}` : null,
        `Communication: ${styleLine}`,
        cleanBoundaries
          ? `Boundaries: ${cleanBoundaries}. Always request explicit approval before external sends, payments, or destructive actions.`
          : "Boundaries: Request explicit approval before external sends, payments, or destructive actions, and never claim unverified completion.",
        cadence ? `Cadence: ${cadence}` : null,
        extra ? `Additional preferences: ${extra}` : null,
      ]
        .filter(Boolean)
        .join("\n");

  const suggestedMemories: SuggestedMemoryDraft[] = [];
  if (focus) {
    suggestedMemories.push({
      key: "interview-focus",
      title: isZh ? "核心职责范围" : "Core Responsibility",
      body: focus.slice(0, 480),
      pinned: true,
    });
  }
  if (boundaries) {
    suggestedMemories.push({
      key: "interview-boundaries",
      title: isZh ? "边界与禁止项" : "Operational Boundaries",
      body: boundaries.slice(0, 480),
      pinned: true,
    });
  }
  if (cadence) {
    suggestedMemories.push({
      key: "interview-cadence",
      title: isZh ? "沟通节奏偏好" : "Check-in Cadence",
      body: cadence.slice(0, 480),
      pinned: false,
    });
  }

  return {
    title: isZh ? "引导访谈生成版" : "Guided Interview Soul",
    instructions,
    suggestedMemories,
  };
}

export interface DiffLine {
  readonly kind: "same" | "added" | "removed";
  readonly line: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
}

/**
 * Compute concise line-by-line diff (LCS DP on lines) for Soul revisions.
 */
export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.split(/\r?\n/u);
  const b = after.split(/\r?\n/u);
  const m = a.length;
  const n = b.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) continue;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", line: a[i] ?? "", oldLine: i + 1, newLine: j + 1 });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      out.push({ kind: "removed", line: a[i] ?? "", oldLine: i + 1, newLine: null });
      i += 1;
    } else {
      out.push({ kind: "added", line: b[j] ?? "", oldLine: null, newLine: j + 1 });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: "removed", line: a[i] ?? "", oldLine: i + 1, newLine: null });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: "added", line: b[j] ?? "", oldLine: null, newLine: j + 1 });
    j += 1;
  }
  return out;
}

/**
 * Format two Soul versions into a unified single-file patch consumable by BB's `experimental_Diff`.
 */
export function formatUnifiedPatch(
  before: string,
  after: string,
  filePath = "soul.md",
): string {
  const diffLines = computeLineDiff(before, after);
  let beforeCount = 0;
  let afterCount = 0;
  const body = diffLines.map((entry) => {
    if (entry.kind === "removed") {
      beforeCount += 1;
      return `-${entry.line}`;
    }
    if (entry.kind === "added") {
      afterCount += 1;
      return `+${entry.line}`;
    }
    beforeCount += 1;
    afterCount += 1;
    return ` ${entry.line}`;
  });
  return [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${Math.max(1, beforeCount)} +1,${Math.max(1, afterCount)} @@`,
    ...body,
  ].join("\n");
}
