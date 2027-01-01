export type GuideCategoryId =
  | "start"
  | "frame"
  | "understand"
  | "build"
  | "verify"
  | "ship";

export type RelationKind = "compare" | "calls" | "next" | "parent";

export interface SkillRelation {
  targetId: string;
  kind: RelationKind;
  note: string;
}

export interface GuideCategory {
  id: GuideCategoryId;
  label: string;
  shortLabel: string;
  description: string;
}

export interface SkillGuideEntry {
  id: string;
  name: string;
  category: GuideCategoryId;
  /** 用大白话说清楚它是干嘛的 */
  summary: string;
  /** 具体的使用场景 */
  scenario: string;
  /** 触发后它大概率会做什么 */
  likelyActions: string[];
  /** 副作用或平台差异提醒（可空） */
  caveat?: string;
  /** 和其他 Skill 的关系 */
  relations: SkillRelation[];
  /** 可直接插入/复制的示例提示词 */
  examplePrompt: string;
  /** 是否默认仅手动触发（来自 SKILL.md disable-model-invocation） */
  manualOnly: boolean;
  /** 检索关键词 */
  keywords: string[];
}

export interface PlaybookGuideEntry {
  id: string;
  title: string;
  triggerPhrase: string;
  summary: string;
  note?: string;
}

export interface PrincipleGuideEntry {
  id: string;
  title: string;
  summary: string;
  whenToUse: string;
}

export const EXTRA_PSTACK_KNOWN_IDS = [
  "ketchup-video",
  "make-bot-ui",
] as const;

export const GUIDE_CATEGORIES: readonly GuideCategory[] = [
  {
    id: "start",
    label: "起手与路由",
    shortLabel: "起手",
    description: "第一次配模型、不知道选哪个 Skill、或者想让它按流程把事做完。",
  },
  {
    id: "frame",
    label: "想清楚与改写提示词",
    shortLabel: "定方向",
    description: "动手前先对齐目标、把任务问深、或者先把模块结构画出来。",
  },
  {
    id: "understand",
    label: "搞懂代码与进度",
    shortLabel: "查明白",
    description: "看懂代码怎么跑、为什么这样写、补上下文，或者把上一段话翻成人话。",
  },
  {
    id: "build",
    label: "写代码、并行与审查",
    shortLabel: "动手审",
    description: "写测试、多路对比、扇出并行、挑毛病找盲点、查改动爆炸半径。",
  },
  {
    id: "verify",
    label: "验证与形式化",
    shortLabel: "做验证",
    description: "给项目造自动化验收脚本、证明竞态或不变量、核实性能数据。",
  },
  {
    id: "ship",
    label: "复杂任务与沉淀",
    shortLabel: "管长程",
    description: "跨模块长任务、留决策记录、去 AI 味、把踩坑经验固化成规则或 Skill。",
  },
];

export const RELATION_KIND_LABELS: Record<RelationKind, string> = {
  compare: "易混对比",
  calls: "会配合",
  next: "常见衔接",
  parent: "总控入口",
};

export const SKILL_GUIDE_ENTRIES: readonly SkillGuideEntry[] = [
  // ── 1. 起手与路由 (3) ──
  {
    id: "poteto-help",
    name: "poteto-help",
    category: "start",
    summary: "pstack 导览台，只告诉你该用哪个 Skill 和怎么开口，不动手干活。",
    scenario: "忘了某个 Skill 名字、不确定该挑哪一个，或者刚装完想问怎么配。",
    likelyActions: [
      "结合你问的问题查路由表，推荐对应的 Skill、Playbook 或 Principle。",
      "给你一条能直接复制发送的示例提示词，并附源文件参考链接。",
      "顺带检查本机是否缺模型配置（pstack-models）或验收脚本。",
    ],
    caveat: "它故意不直接开工，省得一上来就烧子线程 token。",
    relations: [
      { targetId: "poteto-mode", kind: "next", note: "选完直接开工就换它" },
      { targetId: "setup-pstack", kind: "next", note: "想改各角色模型或省额度" },
    ],
    examplePrompt: "/poteto-help 我想审一个高风险小改动，该用哪个 skill？",
    manualOnly: true,
    keywords: ["帮助", "导航", "选哪个", "怎么用", "help", "guide", "pstack"],
  },
  {
    id: "poteto-mode",
    name: "poteto-mode",
    category: "start",
    summary: "总控工作模式，自动给任务挑一份流程清单并一路按步骤调其他 Skill。",
    scenario: "遇到正经开发、排障、重构或收尾 PR，想严谨做完而不是随便写一版。",
    likelyActions: [
      "把你的任务匹配到 22 个内置 Playbook 之一，并把步骤写进待办。",
      "按步骤调用 architect、swarm、interrogate、unslop 等配套 Skill 并要求实测证明。",
      "优先用你在 setup-pstack 里配好的角色模型派子线程。",
    ],
    caveat: "BB 里没有 Cursor 的 Custom Mode，新任务通常要重新带 /poteto-mode；开子线程会多耗额度。",
    relations: [
      { targetId: "poteto-help", kind: "compare", note: "help 只指路，mode 真干活" },
      { targetId: "setup-pstack", kind: "calls", note: "按这里的配置选角色模型" },
      { targetId: "figure-it-out", kind: "compare", note: "没有现成 Playbook 的大活改用它" },
    ],
    examplePrompt: "/poteto-mode 给 acme-app 的登录接口补超时重试，并跑定向测试验证。",
    manualOnly: true,
    keywords: ["总控", "模式", "流程", "严谨", "playbook", "mode"],
  },
  {
    id: "setup-pstack",
    name: "setup-pstack",
    category: "start",
    summary: "角色模型配置向导，决定写代码、盲审、并行各自用哪个模型和预算。",
    scenario: "刚装好 pstack、想省额度，或者切换了可用的模型池。",
    likelyActions: [
      "检查当前可用模型，问你预算档位和每个角色要绑哪个模型。",
      "把配置写入用户规则的 pstack-models 段（不同 BB 安装可能放在 AGENTS.md 或自定义指令插件里）。",
      "顺便问你要不要生成项目的验证 Skill 和形式化验证 Skill。",
    ],
    caveat: "少数会自动从自然语言触发的 Skill；改完只对新开的对话生效。",
    relations: [
      { targetId: "poteto-mode", kind: "parent", note: "它和各并行 Skill 都读这份配置" },
      { targetId: "create-verification-skill", kind: "next", note: "配完常接着给项目建验收脚本" },
    ],
    examplePrompt: "/setup-pstack 帮我按省额度档位重配各角色模型。",
    manualOnly: false,
    keywords: ["配置", "模型", "预算", "额度", "省钱", "pstack-models", "setup"],
  },

  // ── 2. 想清楚与改写提示词 (4) ──
  {
    id: "in-your-own-words",
    name: "in-your-own-words",
    category: "frame",
    summary: "让 AI 用自己的话复述你的目标和问题，确认没听歪。",
    scenario: "刚讲完一段复杂背景或语音转写完需求，怕它理解偏了就开改。",
    likelyActions: [
      "提炼它认为你要达成的目标、约束和真正要解的问题。",
      "只做对齐复述，不急着改文件或跑命令。",
    ],
    relations: [
      { targetId: "sharpen", kind: "next", note: "对齐后再把提示词写深" },
      { targetId: "bro", kind: "compare", note: "bro 是把 AI 的长回复翻回人话" },
    ],
    examplePrompt: "/in-your-own-words",
    manualOnly: true,
    keywords: ["复述", "确认理解", "对齐目标", "听懂了吗", "restate"],
  },
  {
    id: "sharpen",
    name: "sharpen",
    category: "frame",
    summary: "只帮你把提示词改得更深更专业，不加需求范围，也不直接干活。",
    scenario: "觉得自己的提问太浅、缺验收标准，发出去怕 AI 只给平庸答案。",
    likelyActions: [
      "补上资深从业者会盯的关键输入、方法和外部验证标准。",
      "返回一版改写后的提示词供你复制发送，本身不执行原任务。",
    ],
    caveat: "不会帮你写代码或跑查询，拿回提示词后要自己再发一次。",
    relations: [
      { targetId: "reframe", kind: "compare", note: "reframe 偏重教专业术语和跨领域借词" },
      { targetId: "poteto-mode", kind: "next", note: "把改写好的提示词交给它执行" },
    ],
    examplePrompt: "/sharpen 帮我优化这句需求：给 orders 模块加一个防重提交校验。",
    manualOnly: true,
    keywords: ["提示词", "写深", "优化提问", "prompt", "sharpen"],
  },
  {
    id: "reframe",
    name: "reframe",
    category: "frame",
    summary: "帮你找准业内术语并从邻近领域借概念，再重写你的需求描述。",
    scenario: "知道自己想解决什么痛点，但不知道这问题叫什么、搜什么资料。",
    likelyActions: [
      "列出能准确描述你需求的专业词，以及相邻领域的类似解法词汇。",
      "核查引用的外部来源后，用这些词重写一段更精准的描述。",
    ],
    relations: [
      { targetId: "sharpen", kind: "compare", note: "sharpen 补方法和验收，reframe 补概念和词汇" },
    ],
    examplePrompt: "/reframe 我想做一个改动前先算影响面、改完自动跑反例验证的东西。",
    manualOnly: true,
    keywords: ["术语", "专业词", "跨领域", "重述", "reframe", "vocabulary"],
  },
  {
    id: "architect",
    name: "architect",
    category: "frame",
    summary: "动手写实现前，先把类型、函数签名和模块边界定下来。",
    scenario: "需求跨多个文件或模块边界，直接写容易锁死在别扭的结构里。",
    likelyActions: [
      "先画出数据结构、接口签名和模块职责拆分，避免过早堆抽象。",
      "在实现填充过程中持续核对边界有没有走样。",
    ],
    relations: [
      { targetId: "poteto-mode", kind: "parent", note: "大功能开发时常被它先调起来" },
      { targetId: "arena", kind: "compare", note: "真拿不准方案时，用 arena 并行试几版对比" },
    ],
    examplePrompt: "/architect 先设计一下导出任务的队列接口和模块边界，暂不写实现。",
    manualOnly: true,
    keywords: ["架构", "类型设计", "签名", "模块边界", "design", "architect"],
  },

  // ── 3. 搞懂代码与进度 (6) ──
  {
    id: "how",
    name: "how",
    category: "understand",
    summary: "讲清楚一段代码现在怎么跑，以及新代码该放在哪一层。",
    scenario: "要改一个不熟的模块，或者纠结“这段逻辑归哪个包管”。",
    likelyActions: [
      "只读追踪入口、调用链、运行流程和模块归属。",
      "给出有代码位置依据的心智模型和落点建议，不改代码。",
    ],
    relations: [
      { targetId: "why", kind: "compare", note: "how 讲怎么跑，why 讲为什么这样设计" },
      { targetId: "teach", kind: "parent", note: "teach 会合用 how 和 why 再用人话讲透" },
    ],
    examplePrompt: "/how src/auth.ts 的会话续期流程是怎么走的？",
    manualOnly: true,
    keywords: ["怎么工作", "调用链", "放哪", "归属", "walkthrough", "how"],
  },
  {
    id: "why",
    name: "why",
    category: "understand",
    summary: "深挖代码为什么长成现在这样、当初为什么选这个方案。",
    scenario: "看到一段奇怪的兼容逻辑、魔法数字或历史折中，想弄清缘由再动。",
    likelyActions: [
      "查 git 历史、提交说明、注释和文档，还原当时的取舍和阈值来源。",
      "返回带引用依据的结论，区分哪些是有意约束、哪些是历史包袱。",
    ],
    relations: [
      { targetId: "how", kind: "compare", note: "how 看当前运行，why 看设计动机和历史" },
      { targetId: "teach", kind: "parent", note: "teach 会把 why 的依据揉进通俗解释里" },
    ],
    examplePrompt: "/why 这里的重试上限为什么定成 3 次而不是 5 次？",
    manualOnly: true,
    keywords: ["为什么", "历史原因", "设计取舍", "阈值", "git blame", "why"],
  },
  {
    id: "teach",
    name: "teach",
    category: "understand",
    summary: "把一个子系统或一次改动用大白话彻底讲明白，让你真懂。",
    scenario: "接手陌生代码库，或者看完一串改动还是云里雾里。",
    likelyActions: [
      "按需组合 how 和 why 去摸清运行逻辑和设计缘由。",
      "把两部分织成一份连贯、通俗的讲解。",
    ],
    relations: [
      { targetId: "how", kind: "calls", note: "靠它查运行流程" },
      { targetId: "why", kind: "calls", note: "靠它查设计原因" },
      { targetId: "bro", kind: "compare", note: "bro 只把上一条回复重说得更白话" },
    ],
    examplePrompt: "/teach 把这次结算流程重构的改动彻底给我讲明白。",
    manualOnly: true,
    keywords: ["教我", "讲透", "入门", "通俗解释", "teach", "explain"],
  },
  {
    id: "recall",
    name: "recall",
    category: "understand",
    summary: "跨最近多次聊天和记录，帮你拼回某个主题的近期上下文。",
    scenario: "隔了几天回来接着做某件事，忘了上次做到哪、踩过什么坑。",
    likelyActions: [
      "翻当前项目下的近期对话历史、现场状态和共享记录。",
      "输出一份紧凑的“当前进度简报”，方便直接续做。",
    ],
    relations: [
      { targetId: "ketchup", kind: "compare", note: "recall 跨多次历史，ketchup 只看当前对话" },
    ],
    examplePrompt: "/recall 我最近在 acme-app 导出功能上做到哪了？",
    manualOnly: true,
    keywords: ["回忆", "续做", "近期工作", "上下文", "recall", "catch up"],
  },
  {
    id: "ketchup",
    name: "ketchup",
    category: "understand",
    summary: "汇总当前对话自你上一句话以来发生了什么，并列出等你拍板的项。",
    scenario: "挂机或切换去做别的事，回来看到一长串工具输出懒得从头翻。",
    likelyActions: [
      "用大白话和小图总结这一轮干了什么、改了什么。",
      "把所有卡着等你决定的问题单列出来，信息补全到不用翻上文也能选。",
    ],
    relations: [
      { targetId: "recall", kind: "compare", note: "ketchup 只看本会话，recall 跨历史会话" },
      { targetId: "bro", kind: "compare", note: "bro 只重述最后一条回复" },
    ],
    examplePrompt: "/ketchup",
    manualOnly: true,
    keywords: ["总结进度", "漏看了", "待拍板", "这一轮改了啥", "ketchup"],
  },
  {
    id: "bro",
    name: "bro",
    category: "understand",
    summary: "把上一条回复去掉黑话，用人话重新说一遍。",
    scenario: "AI 刚回了一堆缩写和架构词，不想费劲解码。",
    likelyActions: [
      "不重新查仓库、不改代码，只改写上一条消息。",
      "用直白口语保留关键结论。",
    ],
    relations: [
      { targetId: "teach", kind: "compare", note: "teach 会去查源码讲透，bro 只翻最后一条" },
      { targetId: "ketchup", kind: "compare", note: "ketchup 总结一段对话和待决项" },
    ],
    examplePrompt: "/bro",
    manualOnly: true,
    keywords: ["人话", "大白话", "去黑话", "再说一遍", "bro", "plain"],
  },

  // ── 4. 写代码、并行与审查 (7) ──
  {
    id: "tdd",
    name: "tdd",
    category: "build",
    summary: "先写会红的回归测试，再写最小修复把它变绿。",
    scenario: "明确要求测试驱动，或者 bug 刚好有便宜好跑的本地单测入口。",
    likelyActions: [
      "先补一条能复现问题的失败测试并跑红确认。",
      "再改最少代码让测试变绿；若测试太重或路径不明会主动跳过。",
    ],
    caveat: "没明确要求或测试成本太高时，按规范不硬上 TDD。",
    relations: [
      { targetId: "poteto-mode", kind: "parent", note: "Bug fix 流程里按需调用" },
    ],
    examplePrompt: "/tdd 先给日期解析空值 bug 补一条失败单测，再修掉它。",
    manualOnly: true,
    keywords: ["测试驱动", "回归测试", "先红后绿", "tdd", "failing test"],
  },
  {
    id: "typescript-best-practices",
    name: "typescript-best-practices",
    category: "build",
    summary: "按严格 TypeScript 规范写和审 .ts / .tsx 代码。",
    scenario: "新写或改造 TS 模块，想杜绝 any、松散断言和非法状态。",
    likelyActions: [
      "用更严格的类型收窄、判别联合和边界校验替代散落的运行时防御。",
      "检查改动里的 TS 习惯，指出可以靠类型直接防住的 bug。",
    ],
    relations: [
      { targetId: "no-comments", kind: "next", note: "写完送审前常再跑一遍去冗余注释" },
    ],
    examplePrompt: "/typescript-best-practices 检查 src/state.ts 的类型设计有没有漏洞。",
    manualOnly: true,
    keywords: ["TS", "类型安全", "typescript", "tsx"],
  },
  {
    id: "arena",
    name: "arena",
    category: "build",
    summary: "给多个并行选手同一份题目各自写一版，挑最好的底子再嫁接亮点。",
    scenario: "非平凡的设计、文案或代码方案，担心只跑一次就锁死在一般解。",
    likelyActions: [
      "按同一份 brief 并行派 N 个候选线程各自出方案。",
      "评审挑出一个胜出底稿，把其他版本的强项合并进去。",
    ],
    caveat: "会同时跑多个子线程并做交叉评审，token 消耗明显高于单次运行。",
    relations: [
      { targetId: "swarm", kind: "compare", note: "arena 做同题多稿融合，swarm 把活拆片并行" },
      { targetId: "setup-pstack", kind: "calls", note: "读 arena runners 和 cross-judge 配置" },
    ],
    examplePrompt: "/arena 给这个筛选器交互出 2 套实现思路，挑最好的融合。",
    manualOnly: true,
    keywords: ["竞技场", "多方案", "赛马", "择优融合", "arena"],
  },
  {
    id: "swarm",
    name: "swarm",
    category: "build",
    summary: "把一批独立子任务扇出给多个并行 worker，收齐后汇总成一份报告。",
    scenario: "全仓扫隐患、分文件审查、批量核查，或者并行竞速验证。",
    likelyActions: [
      "把任务拆成互不打架的切片，并行派 worker 跑完。",
      "收齐所有结果、去重核实，只给你一份汇总结论。",
    ],
    caveat: "并行写文件需要各自独立 worktree；会同时消耗较多模型额度。",
    relations: [
      { targetId: "arena", kind: "compare", note: "swarm 是拆分分工，arena 是同题比拼" },
      { targetId: "setup-pstack", kind: "calls", note: "读 swarm workers 模型配置" },
    ],
    examplePrompt: "/swarm 并行检查 src/ 下所有 API 路由有没有漏参数校验，汇总一份报告。",
    manualOnly: true,
    keywords: ["并行", "扇出", "批量扫描", "分片", "swarm"],
  },
  {
    id: "interrogate",
    name: "interrogate",
    category: "build",
    summary: "派不同模型当反派来挑刺打假，只有真跑出复现的问题才算数。",
    scenario: "核心改动或方案准备合入前，想找盲点、边缘漏洞和逻辑硬伤。",
    likelyActions: [
      "按配置的评审席位多模型独立审查 diff 或设计。",
      "逼评审真跑命令或测试证伪，剔除没证据的臆测，保留实锤缺陷。",
    ],
    caveat: "会派多个评审子线程，耗时和额度比普通 review 高。",
    relations: [
      { targetId: "blast-radius", kind: "compare", note: "interrogate 审 diff 本身，blast-radius 查 diff 外会波及什么" },
      { targetId: "setup-pstack", kind: "calls", note: "读 interrogate reviewers 评审模型列表" },
    ],
    examplePrompt: "/interrogate 狠狠挑一下当前未提交 diff 的并发和边界问题。",
    manualOnly: true,
    keywords: ["对抗审查", "盲审", "挑刺", "多模型 review", "interrogate"],
  },
  {
    id: "blast-radius",
    name: "blast-radius",
    category: "build",
    summary: "专门查一个小改动在 diff 之外可能弄坏什么，并跑真代码证明安全。",
    scenario: "改动只有几行但心虚，怕改了公共函数、配置或协议引发连锁故障。",
    likelyActions: [
      "顺着调用方、契约、配置和持久化状态往外追踪波及范围。",
      "挑出“改动之所以安全全靠的那个前提”，真跑代码证明它成立或不成立。",
    ],
    relations: [
      { targetId: "interrogate", kind: "compare", note: "blast-radius 盯着 diff 外面，interrogate 盯着 diff 里面" },
    ],
    examplePrompt: "/blast-radius 看看改这个默认超时值会波及哪些调用方。",
    manualOnly: true,
    keywords: ["爆炸半径", "影响面", "连锁反应", "小改动", "blast-radius"],
  },
  {
    id: "no-comments",
    name: "no-comments",
    category: "build",
    summary: "找一个没写过这段代码的审查员清理冗余注释，把靠注释叮嘱的约束改成代码。",
    scenario: "代码写完了准备送审，发现到处是废话注释或“注意别改这里”的口头警告。",
    likelyActions: [
      "派独立角色审注释，标出重复代码字面意思或已过时的注释。",
      "删掉废注释，并对值得保留的约束建议改用类型、lint 或测试来卡住。",
    ],
    relations: [
      { targetId: "no-prose", kind: "compare", note: "no-comments 管代码注释，no-prose 管规则文档和 Skill 文案" },
      { targetId: "unslop", kind: "compare", note: "unslop 管给人读的文章去 AI 味" },
    ],
    examplePrompt: "/no-comments 清理当前分支新增文件里的多余注释。",
    manualOnly: true,
    keywords: ["删注释", "废话注释", "comment sicko", "no-comments"],
  },

  // ── 5. 验证与形式化 (6) ──
  {
    id: "create-verification-skill",
    name: "create-verification-skill",
    category: "verify",
    summary: "给当前项目生成一份“像用户一样真跑一遍应用”的本地验证 Skill。",
    scenario: "项目还没脚本化的验收方式，每次改完只能靠 AI 嘴上说“应该没问题”。",
    likelyActions: [
      "摸清项目怎么启动、怎么操作界面/CLI/接口。",
      "生成一份项目内验证 Skill 和脚本入口，供后续改动照着实测。",
    ],
    relations: [
      { targetId: "maintain-verification-skill", kind: "next", note: "功能变了用它把验证 Skill 同步回现状" },
      { targetId: "create-formal-verification-skill", kind: "compare", note: "普通交互验收用它，竞态和不变量用形式化那个" },
    ],
    examplePrompt: "/create-verification-skill 给这个 CLI 项目生成一套端到端验证 skill。",
    manualOnly: true,
    keywords: ["验收脚本", "端到端", "控制脚本", "control skill", "verify"],
  },
  {
    id: "maintain-verification-skill",
    name: "maintain-verification-skill",
    category: "verify",
    summary: "定期体检项目的验证 Skill 和功能清单，修掉和现网代码脱节的地方。",
    scenario: "项目迭代了一阵，验证脚本跑不过、功能表过时，怀疑测的是假流程。",
    likelyActions: [
      "并行读源码核对每个功能现状，再真开一次会话把功能走一遍。",
      "把证实过期或写错的地方汇总成修正。",
    ],
    relations: [
      { targetId: "create-verification-skill", kind: "parent", note: "先有创建，后有维护" },
    ],
    examplePrompt: "/maintain-verification-skill 体检一下现有的项目验证 skill。",
    manualOnly: true,
    keywords: ["维护验证", "验证过时", "audit verify", "maintain"],
  },
  {
    id: "create-formal-verification-skill",
    name: "create-formal-verification-skill",
    category: "verify",
    summary: "给最容易出大事、单测又难覆盖的并发或状态机造形式化验证 Skill。",
    scenario: "遇到竞态、重试、解析器、锁或必须恒成立的业务不变量。",
    likelyActions: [
      "挑出最值得证明的核心属性和合适的验证工具（如 TLA+、Lean 4、模型检测）。",
      "生成项目本地的形式化验证 Skill 和最小可跑模型。",
    ],
    caveat: "需要本机具备对应验证工具链（如 TLC / Lean），缺少时会报出来。",
    relations: [
      { targetId: "maintain-formal-verification-skill", kind: "next", note: "相关代码改过后用它查漂移" },
      { targetId: "statechart", kind: "next", note: "跑完模型想用图看反例路径就换它" },
    ],
    examplePrompt: "/create-formal-verification-skill 给订单重试状态机建一个竞态模型检查 skill。",
    manualOnly: true,
    keywords: ["形式化验证", "模型检查", "竞态", "不变量", "TLA+", "Lean"],
  },
  {
    id: "maintain-formal-verification-skill",
    name: "maintain-formal-verification-skill",
    category: "verify",
    summary: "代码改过后，同步更新形式化模型并判断报错是“模型过期”还是“真 bug”。",
    scenario: "上次验证通过后，相关状态机或并发逻辑被合并/重构过。",
    likelyActions: [
      "找出上次同步 commit 之后改动了受检代码的提交。",
      "更新模型和属性并重跑，明确标注每个失败属于模型漂移还是代码缺陷。",
    ],
    relations: [
      { targetId: "create-formal-verification-skill", kind: "parent", note: "维护它生成出来的模型" },
      { targetId: "statechart", kind: "calls", note: "遇到反例时可视化最短违例路径" },
    ],
    examplePrompt: "/maintain-formal-verification-skill 重构后模型还跟代码一致吗？",
    manualOnly: true,
    keywords: ["维护形式化", "模型漂移", "model drift", "formal"],
  },
  {
    id: "statechart",
    name: "statechart",
    category: "verify",
    summary: "运行 TLA+ 或 Lean 4 验证，把结果画成 Mermaid 状态图和反例路径。",
    scenario: "形式化校验失败了，或者想用人能看懂的图汇报证明缺口。",
    likelyActions: [
      "调用 TLC 检查 TLA+ 模型，或检查 Lean 4 证明并梳理引理树和未证缺口。",
      "渲染出最短违例路径或证明依赖图。",
    ],
    caveat: "依赖本机安装 TLC 或 Lean 4 工具。",
    relations: [
      { targetId: "create-formal-verification-skill", kind: "parent", note: "配合形式化模型使用" },
    ],
    examplePrompt: "/statechart 检查 specs/Retry.tla 并画出最短违例路径。",
    manualOnly: true,
    keywords: ["状态图", "Mermaid", "TLA+", "TLC", "Lean 4", "statechart"],
  },
  {
    id: "benchmark-checklist",
    name: "benchmark-checklist",
    category: "verify",
    summary: "在汇报或采信任何性能数字前，逐项核查是不是测歪了。",
    scenario: "刚跑完基准测试准备报“快了 40%”，或者怀疑某个性能回归数字不靠谱。",
    likelyActions: [
      "检查瓶颈点、预热/限流、样本误差、可复现性，以及测试到底有没有真干活。",
      "标出哪些结论站得住、哪些数字不能信。",
    ],
    relations: [
      { targetId: "poteto-mode", kind: "parent", note: "Perf issue 流程里用来把关测量结果" },
    ],
    examplePrompt: "/benchmark-checklist 帮我审核这组接口延迟对比数据靠不靠谱。",
    manualOnly: true,
    keywords: ["基准测试", "性能数字", "压测", "可信度", "benchmark"],
  },

  // ── 6. 复杂任务与沉淀 (8) ──
  {
    id: "figure-it-out",
    name: "figure-it-out",
    category: "ship",
    summary: "遇到没有现成套路的大工程，先量身定一套可审计的作战手册再推进。",
    scenario: "跨模块迁移、大改造，或者你要离开一会儿、回来要按证据验收的长任务。",
    likelyActions: [
      "按任务风险定出核验 rigor、假设循环和关键决策节点。",
      "持续记录每步结论与依据，方便你事后复盘抽查。",
    ],
    relations: [
      { targetId: "poteto-mode", kind: "compare", note: "常规任务用 poteto-mode，套不进现有 Playbook 的大活改用它" },
      { targetId: "show-me-your-work", kind: "calls", note: "长跑时常配一份 TSV 决策日志" },
    ],
    examplePrompt: "/figure-it-out 规划并推进这次存储层从 JSON 到 SQLite 的迁移。",
    manualOnly: true,
    keywords: ["大工程", "迁移", "可审计", "无现成流程", "figure-it-out"],
  },
  {
    id: "show-me-your-work",
    name: "show-me-your-work",
    category: "ship",
    summary: "在长跑或无人值守任务里记一份 TSV 决策流水，方便回来审核。",
    scenario: "准备放着 AI 连续跑很多步，回头想快速看清它每次为什么这么选。",
    likelyActions: [
      "维护一张 TSV 表，每做一次决定记一行：做了什么、为什么、证据、结果。",
      "默认留本地，需要给评审员看依据时再随分支提交。",
    ],
    relations: [
      { targetId: "figure-it-out", kind: "parent", note: "常跟大任务和无人值守流程搭配" },
    ],
    examplePrompt: "/show-me-your-work 这一轮重构过程帮我留一份决策记录。",
    manualOnly: true,
    keywords: ["决策日志", "TSV", "审计轨迹", "无人值守", "trail"],
  },
  {
    id: "unslop",
    name: "unslop",
    category: "ship",
    summary: "删掉文字里的 AI 套话和八股味，让表达更像真人写的。",
    scenario: "英文或通用稿件、回复、说明读着假大空、套路重。",
    likelyActions: [
      "揪出空泛形容词、机械排比、升华收尾等 AI 写作痕迹并改直白。",
      "保留原意和事实，不瞎编细节。",
    ],
    relations: [
      { targetId: "technical-writing", kind: "compare", note: "unslop 删 AI 味，technical-writing 管文档结构规范" },
      { targetId: "no-comments", kind: "compare", note: "no-comments 清理的是代码里的注释" },
    ],
    examplePrompt: "/unslop 把这份发布说明润色得干净直白一些。",
    manualOnly: true,
    keywords: ["去AI味", "润色", "删套话", "unslop", "writing"],
  },
  {
    id: "technical-writing",
    name: "technical-writing",
    category: "ship",
    summary: "按专业技术写作标准起草或审核文档、RFC、README、PR 和提交说明。",
    scenario: "要写给团队长期查阅的设计文档、使用手册或对外 PR 描述。",
    likelyActions: [
      "按 Diátaxis 结构理顺教程、操作指南、参考与解释。",
      "按简洁句式和明确主语打磨句子，去掉含混指示。",
    ],
    relations: [
      { targetId: "unslop", kind: "calls", note: "结构定好后可再扫一遍去 AI 味" },
    ],
    examplePrompt: "/technical-writing 帮我按规范重写这份 PR 描述。",
    manualOnly: true,
    keywords: ["技术文档", "RFC", "README", "PR描述", "commit", "docs"],
  },
  {
    id: "automate-me",
    name: "automate-me",
    category: "ship",
    summary: "总结你的工作习惯和偏好，生成一份属于你自己的个人 mode Skill。",
    scenario: "每次新开对话都要重复叮嘱同一批偏好、风格和验收要求。",
    likelyActions: [
      "可选参考你近期的对话记录，提炼可复用的个人工作流和风格。",
      "起草或更新一个个人 `-mode` Skill，并经过 unslop 瘦身。",
    ],
    relations: [
      { targetId: "reflect", kind: "compare", note: "automate-me 捏个人总模式，reflect 只把刚结束的会话沉淀进现有 Skill" },
    ],
    examplePrompt: "/automate-me 根据我的习惯起草一个个人 mode skill。",
    manualOnly: true,
    keywords: ["个人模式", "工作习惯", "偏好", "automate-me", "personal"],
  },
  {
    id: "reflect",
    name: "reflect",
    category: "ship",
    summary: "复盘刚聊完的会话，把值得记住的经验转成对现有 Skill 的具体修改。",
    scenario: "一轮活刚干完，中途纠正过好几次或者发现某个 Skill 漏了关键提醒。",
    likelyActions: [
      "从当前对话里捞出长期有用的教训和做法。",
      "逐条映射到具体某个现有 Skill 的改动建议，等你点头再落盘。",
    ],
    relations: [
      { targetId: "correct", kind: "compare", note: "reflect 改 Skill 文本，correct 优先用代码/类型/lint 封死重复犯错" },
      { targetId: "automate-me", kind: "compare", note: "automate-me 偏整体个人风格定制" },
    ],
    examplePrompt: "/reflect 总结这轮排查的教训，看看该补进哪个 skill。",
    manualOnly: true,
    keywords: ["复盘", "沉淀", "更新skill", "反思", "reflect"],
  },
  {
    id: "correct",
    name: "correct",
    category: "ship",
    summary: "找出 AI 在这个仓库里反复犯的错，按“结构 → 类型 → lint → 测试 → 文档”封死。",
    scenario: "同一个坑已经被纠正两遍了，不想下次再靠提示词赌它记住。",
    likelyActions: [
      "定位重复犯错的根因，优先用架构、类型、带修复提示的 lint 或测试拦住。",
      "真拿历史上的错例跑一遍，证明新护栏确实能拦下来。",
    ],
    relations: [
      { targetId: "no-prose", kind: "compare", note: "correct 从具体重复错误出发，no-prose 自上而下瘦身整份规则文档" },
      { targetId: "reflect", kind: "compare", note: "reflect 沉淀经验到 Skill，correct 优先写进硬护栏" },
    ],
    examplePrompt: "/correct 把“忘记跑 ui 同步校验”这个反复出现的问题彻底卡住。",
    manualOnly: true,
    keywords: ["防复发", "护栏", "反复犯错", "lint", "correct"],
  },
  {
    id: "no-prose",
    name: "no-prose",
    category: "ship",
    summary: "审计现有长篇规则和 Skill 文案，能用代码检查替代的替换掉，废话靠盲测删。",
    scenario: "AGENTS.md、规则文件或 Skill 越写越长，怀疑 AI 根本记不住也不管用。",
    likelyActions: [
      "扫出所有能变成类型、lint、脚本或测试的文字规则并建议下沉。",
      "对剩下的文字做盲删对照（ablation），删掉没影响的就真删。",
    ],
    relations: [
      { targetId: "correct", kind: "compare", note: "no-prose 审计瘦身存量规则，correct 从新犯的错补硬护栏" },
      { targetId: "no-comments", kind: "compare", note: "no-comments 管代码注释，no-prose 管给 AI 读的规则散文" },
    ],
    examplePrompt: "/no-prose 审计一下这份 AGENTS.md，看看哪些规则能下沉成校验脚本。",
    manualOnly: true,
    keywords: ["删废话", "规则瘦身", "盲删", "ablation", "no-prose"],
  },
];

export const PLAYBOOK_GUIDE_ENTRIES: readonly PlaybookGuideEntry[] = [
  { id: "feature", title: "Feature", triggerPhrase: "use /poteto-mode to build ...", summary: "新功能标准流程：摸清模块、定计划、派开发、审核并实测验收。" },
  { id: "bug-fix", title: "Bug fix", triggerPhrase: "use /poteto-mode to fix ...", summary: "修 bug 流程：定位根因、最小修复、跑复现验证。" },
  { id: "refactoring", title: "Refactoring", triggerPhrase: "use /poteto-mode to refactor ...", summary: "重构流程：锁住对外契约不变，只换内部结构并验证行为一致。" },
  { id: "investigation", title: "Investigation", triggerPhrase: "use /poteto-mode to investigate ...", summary: "只读调查：查清事实给带引用结论，不改仓库。" },
  { id: "prototype", title: "Prototype", triggerPhrase: "use /poteto-mode to prototype ...", summary: "一次性的验证原型：用可丢弃代码敲定设计分叉，正式实现再走 Feature。" },
  { id: "multi-phase-plan", title: "Multi-phase plan", triggerPhrase: "use /poteto-mode to write a plan for ...", summary: "多阶段/堆叠 PR 规划：只写逐条可勾验的清单，不直接实现。" },
  { id: "perf-issue", title: "Perf issue", triggerPhrase: "use /poteto-mode to fix slow ...", summary: "性能问题：先测量再改，拿数据对比说话，不靠猜。" },
  { id: "hillclimb", title: "Hillclimb", triggerPhrase: "use /poteto-mode to optimize metric ...", summary: "围绕单一指标持续迭代冲分，保住评测真实性。" },
  { id: "runtime-forensics", title: "Runtime forensics", triggerPhrase: "use /poteto-mode to diagnose live ...", summary: "线上/运行态取证：给活进程插桩抓证据，只出诊断结论。" },
  { id: "trace-forensics", title: "Trace forensics", triggerPhrase: "use /poteto-mode to analyze trace ...", summary: "离线产物取证：从已有日志/trace/抓取包里查根因。" },
  { id: "visual-parity", title: "Visual parity", triggerPhrase: "use /poteto-mode to match baseline ...", summary: "像素级视觉对齐：以基准图为唯一真源，用图像 diff 校验。" },
  { id: "authoring-a-skill", title: "Authoring a skill", triggerPhrase: "/poteto-mode write a skill for ...", summary: "编写或改造 Skill：强调作者口吻与真实触发验证。", note: "原模板引用了 Cursor 内置 create-skill，在 BB 里可搭配 skill-creator 或 skill-craft。" },
  { id: "eval", title: "Eval", triggerPhrase: "run the eval playbook", summary: "盲测实验：设计对照、盲跑、汇总结果（小改动跳过）。" },
  { id: "opening-a-pr", title: "Opening a PR", triggerPhrase: "open a PR", summary: "收尾提 PR：基于干净 worktree 整理成小而可合并的提交。" },
  { id: "babysit", title: "Babysit", triggerPhrase: "babysit this pr", summary: "盯 PR 到可合并状态就停；除非你明确让 merge，否则绝不擅自合入。" },
  { id: "shipping", title: "Shipping", triggerPhrase: "land the stack", summary: "把已经通过验证的 PR 栈按根顺序稳妥合入。" },
  { id: "session-pickup", title: "Session pickup", triggerPhrase: "take over this branch", summary: "接手某个分支或旧会话：先读已有轨迹，不重复做已完成的活。" },
  { id: "pause-safely", title: "Pause safely", triggerPhrase: "pause safely", summary: "干净暂停：留好冷启动可接手的检查点。" },
  { id: "autonomous-run", title: "Autonomous run", triggerPhrase: "run until done", summary: "无人值守单任务：先定可判定通过的终止条件，一直跑到满足。" },
  { id: "autopilot-full", title: "Autopilot-full", triggerPhrase: "full autopilot on this queue", summary: "全自动队列：独立核验、过关即合入。" },
  { id: "autopilot-stack", title: "Autopilot-stack", triggerPhrase: "autopilot, don't merge", summary: "和 Autopilot-full 相同，但验绿即停、不执行 merge。" },
  { id: "worktree-cleanup", title: "Worktree cleanup", triggerPhrase: "clean up worktrees", summary: "审计并清理无用 worktree 和残留产物释放磁盘。" },
];

export const PRINCIPLE_GUIDE_ENTRIES: readonly PrincipleGuideEntry[] = [
  { id: "principle-attack-the-premise", title: "质疑前提", summary: "同前提连挂两次，先验前提本身别再堆补丁。", whenToUse: "同一检查连修两次还失败" },
  { id: "principle-boundary-discipline", title: "边界收敛", summary: "校验集中在系统入口边界，内部保持纯函数和可信类型。", whenToUse: "接 CLI、配置、网络、外部 API" },
  { id: "principle-build-the-lever", title: "先造杠杆", summary: "能写脚本/工具一次做对并留给评审复跑的，别手工重复。", whenToUse: "批量编辑、迁移、核验" },
  { id: "principle-encode-lessons-in-structure", title: "教训进结构", summary: "同一条叮嘱写第二遍时，改成 lint、类型、标志或脚本。", whenToUse: "反复纠正同一类问题" },
  { id: "principle-exhaust-the-design-space", title: "穷尽设计空间", summary: "没先例的新交互先做 2–3 个原型并排比，再定案。", whenToUse: "无先例的 UI 或架构分叉" },
  { id: "principle-explain-the-number", title: "解释数字", summary: "汇报加速或回归前，先弄清瓶颈并排除测错东西。", whenToUse: "跑完基准或引用指标前" },
  { id: "principle-fix-root-causes", title: "修根因", summary: "顺着症状追到最早出错的位置修，别靠兜底遮丑。", whenToUse: "排障修复" },
  { id: "principle-foundational-thinking", title: "数据结构先行", summary: "动手前先定核心类型、骨架顺序和并发共享边界。", whenToUse: "写新逻辑之前" },
  { id: "principle-guard-the-context-window", title: "守住上下文", summary: "大输出和扇出扫描丢给子线程，主线程只留摘要。", whenToUse: "上下文变长或要批量扫文件" },
  { id: "principle-laziness-protocol", title: "懒人极简", summary: "偏向删代码和最小改动，克制新增抽象层。", whenToUse: "重构、评估 diff 大小" },
  { id: "principle-make-operations-idempotent", title: "操作幂等", summary: "崩溃重启或重试后再跑一遍，也能收敛到同一终态。", whenToUse: "命令、生命周期步骤、循环" },
  { id: "principle-migrate-callers-then-delete-legacy-apis", title: "迁完即删旧接口", summary: "同一波次迁完所有调用方并删旧 API，不留兼容壳。", whenToUse: "替换内部接口" },
  { id: "principle-minimize-reader-load", title: "降低阅读负担", summary: "少几层跳转和隐状态，合掉单调用包装。", whenToUse: "审查难读代码" },
  { id: "principle-model-the-domain", title: "建模领域", summary: "用状态机、表或注册表代替散落的 if/else。", whenToUse: "分支繁多或跨文件重复假设形状" },
  { id: "principle-outcome-oriented-execution", title: "结果导向", summary: "有明确阶段边界的重写直奔目标态，不养过渡代码。", whenToUse: "计划好的重写或迁移" },
  { id: "principle-prove-it-works", title: "真跑证明", summary: "用真实产物、运行输出和存储值说话，不拿“能编译”当完成。", whenToUse: "宣称完成之前" },
  { id: "principle-redesign-from-first-principles", title: "第一性重设计", summary: "加新需求时当它第一天就在设计里一样重塑，不硬贴补丁。", whenToUse: "给老设计塞新需求" },
  { id: "principle-separate-before-serializing-shared-state", title: "先拆分再加锁", summary: "能各写各的就别共享；必须单写者时再结构化串行。", whenToUse: "并发写同一文件/分支/状态" },
  { id: "principle-sequence-verifiable-units", title: "拆成可验单元", summary: "多步工作切成每步结束都能自证的小块按序交付。", whenToUse: "批量改造、堆叠提交" },
  { id: "principle-subtract-before-you-add", title: "先减后加", summary: "先删死代码和冗余校验，再在干净底子上加新东西。", whenToUse: "新增、重构或重写前" },
  { id: "principle-test-behavior-not-implementation", title: "测行为不测实现", summary: "断言用户可观察的结果，内部重排不影响测试。", whenToUse: "编写或审核测试" },
  { id: "principle-type-system-discipline", title: "类型纪律", summary: "让非法状态无法表示，入口解析外部数据，变体穷尽。", whenToUse: "设计类型与函数签名" },
];

export const SKILL_GUIDE_BY_ID: ReadonlyMap<string, SkillGuideEntry> = new Map(
  SKILL_GUIDE_ENTRIES.map((entry) => [entry.id, entry]),
);

export const KNOWN_SKILL_IDS: readonly string[] = SKILL_GUIDE_ENTRIES.map(
  (entry) => entry.id,
);
