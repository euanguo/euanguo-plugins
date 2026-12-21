import { z } from "zod";

export const BelayRecipeStepSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  tool: z.enum(["belay_session", "belay_verify", "belay_review", "belay_workspace"]),
  action: z.string().trim().min(1).max(64),
  guidance: z.string().trim().min(1).max(600),
});
export type BelayRecipeStep = z.infer<typeof BelayRecipeStepSchema>;

export const BelayRecipeSchema = z.strictObject({
  id: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,63}$/u),
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(320),
  prompt: z.string().trim().min(1).max(2000),
  steps: z.array(BelayRecipeStepSchema).min(1).max(10),
  requiredSkills: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
  recommendedSkills: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
  defaultSeatLenses: z.array(z.string().trim().min(1).max(64)).max(8).optional(),
});
export type BelayRecipe = z.infer<typeof BelayRecipeSchema>;

export const BUILTIN_BELAY_RECIPES: readonly BelayRecipe[] = [
  {
    id: "verified-delivery",
    title: "Verified Delivery",
    summary: "Session contract -> acceptance checks -> fast/milestone gates -> blind review -> guarded commit.",
    prompt: "Run a Belay verified delivery: initialize a session with acceptance scenarios, run gates, run blind review, resolve P0/P1 findings, and commit locally without pushing.",
    steps: [
      { id: "init", title: "Initialize session", tool: "belay_session", action: "init", guidance: "Create a session on the active branch and capture the base commit." },
      { id: "contract", title: "Register acceptance scenarios", tool: "belay_verify", action: "scenario_add", guidance: "Add flat PASS/FAIL/BLOCKED acceptance scenarios bound to registered producers." },
      { id: "gates", title: "Run gates", tool: "belay_verify", action: "gate_run", guidance: "Execute fast and milestone gates on the clean trusted config." },
      { id: "review", title: "Launch blind review", tool: "belay_review", action: "start", guidance: "Spawn read-only snapshot review seats; fix or dispute any P0/P1 findings." },
      { id: "commit", title: "Guarded commit & finish", tool: "belay_workspace", action: "commit", guidance: "Commit locally (no push) only after audit is verified, then finish the session." },
    ],
  },
  {
    id: "poteto-flow",
    title: "Poteto Flow 2.0（常规并发快慢分档）",
    summary: "行为优先、写集正交并发、light/heavy 快慢分档审查与门禁、减法实现、决策账本与洁净树交接。",
    prompt:
      "按 Poteto Flow 2.0 推进常规开发：默认 light 档（单席只读盲审 + fast 门禁）；跨 >=3 个模块或涉及授权/同步/存储/协议/不可逆删除时升 heavy 档（多席位只读盲审 + 收口 milestone 门禁）。先读真实代码，仅对实质歧义一次性抛出 <=4 个选择题拍板；功能行为优先，机械替换排后或走脚本 codemod；写集正交时拆 2–3 路并行并在合流后统一门禁与盲审；可按需搭配内置技能 poteto-daily-frame、poteto-daily-build、poteto-daily-review。用 belay_session(resume/decision_add) 续跑并记录不可逆取舍，用 belay_review(mode=\"disprove\") 反证高风险结论，交付前用 belay_workspace(verify_tree) 证明洁净树与预期 tree SHA 一致。低风险连续推进并附粗估 ETA，大阶段或高水位前落盘精简 HANDOFF；仅本地提交，禁止 push，禁止顺手清理无关文件注释。",
    recommendedSkills: ["poteto-daily-frame", "poteto-daily-build", "poteto-daily-review"],
    defaultSeatLenses: ["general", "security"],
    steps: [
      {
        id: "frame",
        title: "快速建模、定档与并发拆分",
        tool: "belay_session",
        action: "init",
        guidance:
          "配合内置技能 poteto-daily-frame（只读）：读真实代码后明确目标/非目标、light/heavy 分档、<=3 路正交写集切分与验收契约（belay_verify(scenario_add)），用 belay_session(decision_add) 固化不可逆取舍，仅对实质歧义一次性提 <=4 题拍板。",
      },
      {
        id: "implement",
        title: "减法实现与 fast 门禁",
        tool: "belay_verify",
        action: "gate_run",
        guidance:
          "配合内置技能 poteto-daily-build：先删死路径再做最小正确实现并补行为测试，不混入无关注释清理；并行泳道合流后统一跑 belay_verify(accept_run) 与 belay_verify(gate_run, tier='fast')。",
      },
      {
        id: "blind_review",
        title: "分级只读盲审（light 单席 / heavy 多席 + 反证）",
        tool: "belay_review",
        action: "start",
        guidance:
          "配合内置技能 poteto-daily-review：以 isolationMode='snapshot' 启动只读盲审（light 单席、heavy 多席）；对高风险结论用 mode=\"disprove\" 反证；仅 P0/P1 阻断放行，核实并排除快照权限假阳性，修复后复跑门禁与定向复审。",
      },
      {
        id: "deliver",
        title: "洁净树校验、本地提交与交接",
        tool: "belay_workspace",
        action: "commit",
        guidance:
          "light 档通过 fast 门禁即可 belay_workspace(commit) 本地提交；heavy 档或大阶段收口前补跑 milestone 门禁并用 belay_workspace(verify_tree) 校验洁净树；用 belay_session(resume) 生成续跑胶囊（禁止 push）。终态汇报提交 SHA、验证摘要与剩余 ETA，高水位时写 HANDOFF 后 belay_session(finish)。",
      },
    ],
  },
  {
    id: "release-story-hunt",
    title: "Story 路径实机抓虫 2.0（只读）",
    summary: "发布前按 User Story -> 用户路径 -> 功能路径，多席位只读并行实机运行、独立复跑定案并校验洁净树。",
    prompt:
      "执行只读发布前 Story 路径实机抓虫（全程禁止修改仓库文件、禁止提交与推送，所有产物与隔离数据落盘仓库外 $ARTIFACT_ROOT）。先阅读内置技能 story-path-hunt 及其 references/，从当前项目真实文档、规格、路由、接口与种子脚本建图并拆 <=6 条覆盖全部活跃载体（Web/Server/Mobile/CLI）的互不重叠 lane；通过 belay_review(start, isolationMode='snapshot') 一次派齐只读席位真机实跑并强制执行对抗数据与轻量压测；协调者逐条独立复跑 repro 后输出 REPORT.md 与 findings.json，停在人工 triage 前用 belay_workspace(verify_tree) 证明目标仓库仍为洁净树。",
    requiredSkills: ["story-path-hunt"],
    defaultSeatLenses: ["runtime-qa", "adversarial-data"],
    steps: [
      {
        id: "map",
        title: "建图：Story -> 用户路径 -> 功能路径",
        tool: "belay_session",
        action: "init",
        guidance:
          "初始化只读会话并阅读内置技能 story-path-hunt（含 references/phases.md）；从目标仓库真实文档、路由、接口与 E2E/种子脚本生成 $ARTIFACT_ROOT 下的 map.md、lanes.json（<=6 条）与 lanes/<seat>.md。",
      },
      {
        id: "hunt",
        title: "并行实机抓虫（多席位只读）",
        tool: "belay_review",
        action: "start",
        guidance:
          "一次派齐全部只读席位（isolationMode='snapshot'），附上 references/charter-template.md 共享 charter；真启动真操作（禁止 mock 替代），每条 lane 必做边界/规模对抗数据与轻量压测并写入 findings/<seat>.json。",
      },
      {
        id: "cross_check",
        title: "协调者复核：独立复跑、去重与定级",
        tool: "belay_review",
        action: "findings",
        guidance:
          "汇总 belay_review(findings) 与各 seat 产出，逐条独立复跑 repro（隔离端口/数据）；仅确定性失败保留为缺陷，按根因去重并校准 P0–P3，核验所有目标载体覆盖及 adversarial/perf 记录完整。",
      },
      {
        id: "report",
        title: "输出报告并停在人工 triage",
        tool: "belay_session",
        action: "finish",
        guidance:
          "落盘 $ARTIFACT_ROOT/REPORT.md 与 findings.json（Story 覆盖账本、P0–P3 缺陷与 repro 复跑结果、盲区、对抗数据与性能观察、0 open P0/P1 发布结论），确认仓库工作树干净（belay_workspace(verify_tree)）后停在人工 triage。",
      },
    ],
  },
  {
    id: "architect-arena",
    title: "架构多透镜竞技场",
    summary: "多席位架构方案对比：候选方案、失败模式、权衡与不可逆设计决策留痕。",
    prompt:
      "对一个架构选择运行 Belay 架构竞技场：先只读盘点约束与真实代码，给出 2–3 个候选方案；用 belay_review(start, mode='review') 派发 architecture 与 failure-modes 两类透镜的只读席位独立评审，按可验证标准对比权衡；对 one_way（不可逆）设计选择用 belay_session(decision_add, reversibility='one_way') 固化理由与证据，two_way 选择可先试验后回滚。全程禁止修改目标仓库，最终输出决策记录与风险清单。",
    defaultSeatLenses: ["architecture", "failure-modes"],
    steps: [
      {
        id: "frame",
        title: "只读盘点与候选方案",
        tool: "belay_session",
        action: "init",
        guidance:
          "初始化会话并阅读真实代码与约束，给出 2–3 个候选架构方案、各自边界与可验证对比标准，不修改仓库。",
      },
      {
        id: "arena",
        title: "多透镜只读评审",
        tool: "belay_review",
        action: "start",
        guidance:
          "以 isolationMode='snapshot' 派发 architecture 与 failure-modes 透镜席位，按候选方案逐项对比权衡、失败模式与可逆性。",
      },
      {
        id: "decide",
        title: "记录不可逆设计决策",
        tool: "belay_session",
        action: "decision_add",
        guidance:
          "对 one_way 选择用 belay_session(decision_add, reversibility='one_way') 记录选择、理由与证据引用；two_way 选择标注可回滚路径。",
      },
    ],
  },
  {
    id: "hillclimb-perf",
    title: "可度量性能爬坡",
    summary: "以 benchmarkRequirement 量化性能目标，accept_run 严守采样/离散度，死胡同用 decision_add 标记回滚。",
    prompt:
      "执行 Belay 性能爬坡：先建立可重复的基线与 benchmarkRequirement（metric、direction、minSamples、maxSpreadPct），每轮只做一个可回滚优化并用 belay_verify(accept_run) 校验达标；未达样本量或离散度即 BLOCKED，性能回退即 FAIL；对无效或回退的实验用 belay_session(decision_add, outcome='reverted') 记录死胡同，仅本地提交且禁止 push。",
    steps: [
      {
        id: "baseline",
        title: "建立基线与量化门禁",
        tool: "belay_verify",
        action: "scenario_add",
        guidance:
          "注册带 benchmarkRequirement 的验收场景（metric/direction/minSamples/maxSpreadPct），先跑一次基线并记录样本与离散度。",
      },
      {
        id: "optimize",
        title: "单点优化与量化验收",
        tool: "belay_verify",
        action: "accept_run",
        guidance:
          "每轮只做一个可回滚优化，运行注册 producer 并用 accept_run 的 benchmark 结果判定 faster/slower/unchanged/inconclusive。",
      },
      {
        id: "record",
        title: "死胡同回滚与决策留痕",
        tool: "belay_session",
        action: "decision_add",
        guidance:
          "对回退或 blocked 的实验用 belay_session(decision_add, outcome='reverted') 记录死胡同、指标与证据，避免后续重复尝试。",
      },
    ],
  },
  {
    id: "post-session-retro",
    title: "会话后复盘",
    summary: "复盘决策、债务与续跑胶囊，沉淀可复用的反模式与交接信息。",
    prompt:
      "对已结束或暂停的 Belay 会话做只读复盘：读取 decision_list 中的 accepted/reverted/blocked 决策与 one_way 选择，debt_list 中的未清债务，以及 belay_session(resume) 生成的续跑胶囊；总结哪些验证有效、哪些是死胡同、哪些债务需要下个会话承接，并输出简洁复盘记录。全程不修改仓库、不提交。",
    steps: [
      {
        id: "resume",
        title: "读取续跑胶囊",
        tool: "belay_session",
        action: "resume",
        guidance: "用 belay_session(resume) 读取有界续跑胶囊，确认会话状态、未决阻断与交接信息。",
      },
      {
        id: "decisions",
        title: "复盘决策账本",
        tool: "belay_session",
        action: "decision_list",
        guidance: "用 belay_session(decision_list) 检查 accepted/reverted/blocked 与 one_way 决策，标记重复死胡同与需长期保留的设计选择。",
      },
      {
        id: "debt",
        title: "盘点未清债务",
        tool: "belay_workspace",
        action: "debt_list",
        guidance: "用 belay_workspace(debt_list, onlyOpen=true) 列出跨会话债务，明确下个会话的承接项与到期风险。",
      },
    ],
  },
  {
    id: "tdd-bugfix",
    title: "TDD Bugfix",
    summary: "Checkpoint -> reproduce with failing scenario -> minimal fix -> gate + targeted review.",
    prompt: "Execute a Belay TDD bugfix: checkpoint HEAD, register a failing acceptance scenario reproducing the bug, implement the smallest fix, verify PASS + fast gate, and commit locally.",
    steps: [
      { id: "checkpoint", title: "Save checkpoint", tool: "belay_workspace", action: "checkpoint", guidance: "Record a non-mutating rollback checkpoint before editing." },
      { id: "repro", title: "Register reproduction scenario", tool: "belay_verify", action: "scenario_add", guidance: "Encode the bug reproduction as a strict acceptance scenario." },
      { id: "accept", title: "Verify fix PASS", tool: "belay_verify", action: "accept_run", guidance: "Run the registered producer and require PASS with zero drift." },
      { id: "gate", title: "Run fast gate", tool: "belay_verify", action: "gate_run", guidance: "Run the fast gate tier before committing." },
      { id: "commit", title: "Guarded local commit", tool: "belay_workspace", action: "commit", guidance: "Commit locally after Anti-Goodhart checks pass." },
    ],
  },
  {
    id: "blind-review",
    title: "Blind Review",
    summary: "Isolated snapshot blind review with hashed one-time seat tokens and 5-class rubric.",
    prompt: "Start a Belay blind review round against a detached read-only snapshot, summarize findings by severity (P0-P3), and never waive P0/P1 findings from the agent.",
    steps: [
      { id: "status", title: "Check session & audit", tool: "belay_session", action: "status", guidance: "Reuse the active session or initialize one for the target branch." },
      { id: "start", title: "Start snapshot review", tool: "belay_review", action: "start", guidance: "Launch independent seats with isolationMode='snapshot'." },
      { id: "findings", title: "Inspect findings", tool: "belay_review", action: "findings", guidance: "Review deduplicated P0-P3 findings and evidence before fixing or disputing." },
    ],
  },
  {
    id: "skill-audit",
    title: "Skill Audit",
    summary: "Discover and audit agentskills.io L1-L3 bundles for safety, push, and prompt-injection rules.",
    prompt: "Run a Belay agentskills.io skill audit on the active workspace and report any error/warn findings with concrete remediation steps.",
    steps: [
      { id: "list", title: "Discover skills", tool: "belay_session", action: "skills", guidance: "List discovered repo/global/builtin skill bundles via the host adapter." },
      { id: "audit", title: "Inspect safety audit", tool: "belay_verify", action: "audit", guidance: "Summarize audit status and highlight blocking skill findings." },
    ],
  },
];

export function findBuiltinRecipe(recipeId: string): BelayRecipe | null {
  return BUILTIN_BELAY_RECIPES.find((recipe) => recipe.id === recipeId) ?? null;
}
