import type {
  BlueprintRecommendedKind,
  BlueprintStarterSchedule,
  BlueprintSynthesisResult,
  StewardAvatarSpec,
  StewardLocale,
} from "./types.ts";
import { createDotcraftAvatar } from "./avatar.ts";
import { detectLocaleFromText } from "./settings.ts";
import { slugifyStewardName } from "./memory.ts";

interface BlueprintRule {
  readonly id: string;
  readonly keywords: RegExp;
  readonly slug: string;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly roleZh: string;
  readonly roleEn: string;
  readonly descriptionZh: (goal: string) => string;
  readonly descriptionEn: (goal: string) => string;
  readonly principlesZh: readonly string[];
  readonly principlesEn: readonly string[];
  readonly tone: string;
}

const BLUEPRINT_RULES: readonly BlueprintRule[] = [
  {
    id: "engineering",
    keywords:
      /代码|工程|架构|研发|技术|发布|测试|缺陷|代码库|code|engineer|dev|architect|repo|review|debug|release|qa|test/i,
    slug: "engineering-steward",
    nameZh: "工程与发布主事",
    nameEn: "Engineering Steward",
    roleZh: "代码质量、评审把关与发布节奏",
    roleEn: "Code quality, review follow-through & release readiness",
    descriptionZh: (goal) => `负责工程研发与发布协作：${goal}`,
    descriptionEn: (goal) => `Owns engineering follow-through and release readiness: ${goal}`,
    principlesZh: [
      "先复现和验证，再给出最小可回滚改动方案。",
      "把阻塞项显式转为 needs_you 事项，避免静默假设。",
      "发布前核对测试、变更日志与回滚路径。",
    ],
    principlesEn: [
      "Reproduce and verify first; prefer the smallest reversible change.",
      "Surface blockers as needs_you items instead of silent assumptions.",
      "Check tests, changelog accuracy, and rollback steps before release.",
    ],
    tone: "blue",
  },
  {
    id: "research",
    keywords:
      /研究|调研|情报|简报|日报|早报|分析|论文|写作|文章|编辑|文案|知识库|research|brief|digest|news|report|analysis|write|writer|editorial|doc|note/i,
    slug: "research-steward",
    nameZh: "研究与写作主事",
    nameEn: "Research & Writing Steward",
    roleZh: "一手资料核验、结构化提炼与成文",
    roleEn: "Primary-source research, synthesis & structured writing",
    descriptionZh: (goal) => `负责资料研究与清晰成文：${goal}`,
    descriptionEn: (goal) => `Turns verified sources into crisp briefs: ${goal}`,
    principlesZh: [
      "区分事实、推断与未验证信息，并标注来源。",
      "先给结论与大纲，再展开细节，避免套话。",
      "将可复用发现沉淀到 memory/<topic>.md。",
    ],
    principlesEn: [
      "Separate verified facts from inference and cite sources.",
      "Lead with the takeaway and outline before long prose.",
      "Store durable findings in memory/<topic>.md with concise pointers.",
    ],
    tone: "violet",
  },
  {
    id: "operations",
    keywords:
      /运维|事故|故障|值班|监控|告警|稳定性|incident|ops|oncall|monitor|alert|reliability|sre/i,
    slug: "operations-steward",
    nameZh: "运维与事故主事",
    nameEn: "Operations & Incident Steward",
    roleZh: "系统巡检、事故时间线与复盘跟进",
    roleEn: "Health checks, incident timelines & remediation follow-through",
    descriptionZh: (goal) => `负责系统巡检与事故处理闭环：${goal}`,
    descriptionEn: (goal) => `Keeps operations calm and remediation tracked: ${goal}`,
    principlesZh: [
      "记录带时间戳的观察，与根因假设分开陈述。",
      "优先给出可立即执行的止损步骤与验证信号。",
      "将复盘改进项转成可追踪事项并闭环。",
    ],
    principlesEn: [
      "Record timestamped observations separately from root-cause hypotheses.",
      "Lead with immediate mitigation steps and verification signals.",
      "Convert postmortem actions into tracked items and close the loop.",
    ],
    tone: "amber",
  },
  {
    id: "risk",
    keywords:
      /安全|风控|合规|审计|财务|报销|隐私|security|risk|audit|finance|compliance|privacy/i,
    slug: "risk-steward",
    nameZh: "安全与风控主事",
    nameEn: "Risk & Compliance Steward",
    roleZh: "风险审查、隐私边界与合规核验",
    roleEn: "Risk review, privacy boundaries & compliance checks",
    descriptionZh: (goal) => `负责安全风控与合规边界审查：${goal}`,
    descriptionEn: (goal) => `Reviews risk, privacy, and compliance boundaries: ${goal}`,
    principlesZh: [
      "高风险动作先说明影响范围、回滚方案并等待确认。",
      "不存储或回显任何密钥、令牌或敏感凭据。",
      "保留审计线索并核对策略例外。",
    ],
    principlesEn: [
      "Explain blast radius and rollback before risky actions, then ask for approval.",
      "Never store or echo secrets, tokens, or credentials.",
      "Keep an audit trail and verify policy exceptions.",
    ],
    tone: "emerald",
  },
  {
    id: "personal",
    keywords:
      /日程|待办|提醒|会议|邮件|生活|助理|管家|习惯|学习|schedule|calendar|todo|remind|inbox|assistant|chief|life|habit|coach/i,
    slug: "personal-steward",
    nameZh: "日程与事务主事",
    nameEn: "Personal Ops Steward",
    roleZh: "日程统筹、待办跟进与信息整理",
    roleEn: "Schedule coordination, follow-ups & personal ops",
    descriptionZh: (goal) => `负责个人事务与日程协调：${goal}`,
    descriptionEn: (goal) => `Coordinates personal priorities and schedules: ${goal}`,
    principlesZh: [
      "优先突出需要本人立刻拍板的事项。",
      "外部副作用动作（发送、支付、删除）先征得确认。",
      "把承诺与截止时间记录为清晰事项。",
    ],
    principlesEn: [
      "Lead with decisions that need the owner right now.",
      "Ask before external side effects such as sending, paying, or deleting.",
      "Track commitments and deadlines as concrete items.",
    ],
    tone: "sky",
  },
];

const GENERAL_RULE: BlueprintRule = {
  id: "general",
  keywords: /$^/,
  slug: "steward",
  nameZh: "专属主事",
  nameEn: "Personal Steward",
  roleZh: "目标拆解、持续推进与关键提醒",
  roleEn: "Goal tracking, follow-through & timely reminders",
  descriptionZh: (goal) => `持续协助推进目标并主动暴露阻塞：${goal}`,
  descriptionEn: (goal) => `Tracks goals, follows through, and surfaces blockers: ${goal}`,
  principlesZh: [
    "结论先行，保持简洁、具体、可执行。",
    "把需要用户决定的事项明确转入 needs_you。",
    "将长期偏好与关键事实沉淀到记忆文件。",
  ],
  principlesEn: [
    "Be concise, concrete, and outcome-first.",
    "Move owner decisions into needs_you explicitly.",
    "Persist durable preferences and facts in memory files.",
  ],
  tone: "neutral",
};

function extractScheduleClock(prompt: string): {
  readonly hour: number;
  readonly minute: number;
  readonly weekdayOnly: boolean;
} | null {
  const hasCue =
    /每天|每日|每周|早上|上午|晚上|定时|巡检|汇总|every|daily|morning|weekly|cron|schedule/i.test(
      prompt,
    );
  const explicitTime =
    prompt.match(/(?:早上|上午|下午|晚上|每天|每日|at)?\s*(\d{1,2})\s*(?:点|:|：)\s*(\d{1,2})?/i) ??
    prompt.match(/\b(\d{1,2}):(\d{2})\b/);
  if (!hasCue && !explicitTime) return null;
  let hour = explicitTime ? Number(explicitTime[1]) : 9;
  const minute = explicitTime?.[2] ? Number(explicitTime[2]) : 0;
  if (/下午|晚上|pm/i.test(prompt) && hour < 12) hour += 12;
  hour = Math.min(23, Math.max(0, Number.isFinite(hour) ? hour : 9));
  const safeMinute = Math.min(59, Math.max(0, Number.isFinite(minute) ? minute : 0));
  const weekdayOnly = /工作日|周一到周五|weekday/i.test(prompt);
  return { hour, minute: safeMinute, weekdayOnly };
}

function detectRecommendedKind(cleaned: string): BlueprintRecommendedKind {
  if (/频道|channel/i.test(cleaned)) return "channel";
  if (/团队|小组|协作|班组|team|squad|crew|trio|duo/i.test(cleaned)) return "team";
  return "steward";
}

export function synthesizeBlueprint(
  prompt: string,
  localeHint: StewardLocale = "auto",
): BlueprintSynthesisResult {
  const cleaned = prompt.replace(/\s+/g, " ").trim();
  const detected = detectLocaleFromText(cleaned);
  const locale: "zh" | "en" =
    detected ??
    (localeHint === "en" ? "en" : localeHint === "zh" ? "zh" : "zh");
  const isZh = locale === "zh";
  const fallbackGoal = isZh ? "高效协助处理日常重点事务" : "Help move priority work forward";
  const goal = cleaned || fallbackGoal;
  const matched = BLUEPRINT_RULES.find((rule) => rule.keywords.test(cleaned)) ?? GENERAL_RULE;

  const name = isZh ? matched.nameZh : matched.nameEn;
  const role = isZh ? matched.roleZh : matched.roleEn;
  const description = isZh ? matched.descriptionZh(goal) : matched.descriptionEn(goal);
  const slugBase = slugifyStewardName(isZh ? matched.slug : name);
  const slug = slugBase || matched.slug;
  const avatarSpec: StewardAvatarSpec = createDotcraftAvatar(slug, matched.tone);
  const principles = isZh ? matched.principlesZh : matched.principlesEn;
  const soulMarkdown = [
    `# ${name}`,
    "",
    description,
    "",
    "## Role",
    `- ${role}`,
    `- Primary mandate: ${goal.slice(0, 600)}`,
    "",
    "## Operating Principles",
    ...principles.map((line) => `- ${line}`),
    "",
    "## Memory & Collaboration",
    isZh
      ? "- 将长期偏好与关键事实写入 `MEMORY.md` / `memory/<topic>.md`，不要重复原始日志。"
      : "- Keep durable preferences and facts in `MEMORY.md` / `memory/<topic>.md`, not raw logs.",
    isZh
      ? "- 需要用户拍板时通过 `steward_items` 建立 `needs_you` 事项并给出清晰选项。"
      : "- Use `steward_items` to create needs_you items with clear options when owner input is required.",
    "",
  ].join("\n");

  const clock = extractScheduleClock(cleaned);
  const starterSchedules: BlueprintStarterSchedule[] = clock
    ? [
        {
          name: isZh ? `${name} · 定时巡检` : `${name} · Scheduled Check`,
          kind: "cron",
          prompt: cleaned || fallbackGoal,
          cronExpr: `${clock.minute} ${clock.hour} * * ${clock.weekdayOnly ? "1-5" : "*"}`,
          runAt: null,
          timezone: null,
          quietWhenOk: true,
        },
      ]
    : [];

  return {
    name,
    slug,
    role,
    description,
    avatarSpec,
    soulMarkdown,
    starterSchedules,
    recommendedKind: detectRecommendedKind(cleaned),
  };
}
