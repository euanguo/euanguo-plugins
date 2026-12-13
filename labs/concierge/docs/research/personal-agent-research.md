# BB Personal Agent 旗舰插件：双底座深度横评、生态能力审计与重构架构蓝图

> 调研日期：2026-12-03  
> 工作流会话：Evolve Topic Session `sess_mx7ks539_cf5m`（`ew-blueprint` 探索阶段）  
> 目标：在 `euanguo-plugins` 下构建高完成度、高可用性、全量基于 [`packages/bb-ui`](../../../../packages/bb-ui/README.md) 通用组件底座的 BB Personal Agent 旗舰插件——取长补短、严格去重、解决原底座工程与权限痛点，并为 Personal Agent 场景打造独立的高质感 UX。

> [!IMPORTANT]
> **最终落地决策（已实施于 [`plugins/concierge/`](../../PLUGIN_OVERVIEW.md)）**：  
> - **插件命名与路径**：`Concierge`（`plugins/concierge`）；  
> - **架构与 UX**：采用**融合重构架构**（`agents` 调度内核 + `pals` SQLite / Today / L0–L3 治理骨架 + 全量 [`packages/bb-ui`](../../../../packages/bb-ui/README.md)）+ **方案 A「平静幕僚台（Command & Desk）」** + **混合双态主聊**（默认 IM 卡片流 ↔ 一键原地切换原生 `<ThreadChat />`）；  
> - **严格零跨插件耦合**：Concierge 完全独立，**不探测、不读取、不依赖任何其他 BB 兄弟插件**；记忆由 Concierge 自有 SQLite（最多 32 块精选记忆 + 敏感信息红线过滤）承载，凭证通过标准本地环境变量 / OS Keychain 引导（详见 [`plugins/concierge/docs/ARCHITECTURE.md`](../ARCHITECTURE.md)）。

---

## 一、背景、目标与一期范围边界

现有的 BB Personal Agent 生态插件普遍呈现“各做对一小块、但整体仍显粗糙”的状态：有的调度引擎扎实但 UI 大量手搓且权限写死（`denya/bb-plugin-agents`）；有的审批与看板很稳但缺多 Worker 并发调度且重心偏 GitHub PR 运维（`serjdrej/bb-pals`）；有的在人设访谈、人类阻塞待办、个人数据源方面各有绝活，但各自孤立、缺乏统一抽象甚至存在隐含平台依赖。

因此，本项目的目标不是再堆一个实验插件，而是采用与 `Harbor`（见 [`sidebar-plugins-research.md`](../../../../plugins/harbor/docs/research/sidebar-plugins-research.md)）和 `Evolve`（见 [`plugins/evolve/docs/ARCHITECTURE.md`](../../../../plugins/evolve/docs/ARCHITECTURE.md)）一致的**吸收重构策略**，落地以下 **5 项硬约束**：

1. **左栏独立入口 + 开发侧栏零污染**：
   - 只占用 `app.slots.navPanel`（左栏独立图标 + `experimental_sidebar` 专属助理侧边栏），绝不抢占 `experimental_threadList`；
   - 后台工作线程与根会话默认全量 `visibility: "hidden"`，默认不向普通开发线程注入杂乱标记（仅提供可关闭的调试透视开关）。
2. **混合双态主聊天视口（IM 卡片流 ↔ 原生 `<ThreadChat />`）**：
   - 默认主态为轻量 **IM 前台卡片流**（1–3 行短回复、任务进度胶囊、行内审批/草稿卡、人类待办卡、Agent 间互问折叠行）；
   - 支持任意时刻**一键原地切换 / 滑出底层真实原生 `<ThreadChat />`**（涵盖前台会话与任意后台 Worker），完整享受 BB 原生 `genui`、`canvas`、`FileLink` 与工具时间线，不丢失阅读位置。
3. **全 Provider 开放与成本可控路由**：
   - 彻底解除原 `denya/bb-plugin-agents` 的权限模式封锁（如禁 `full` 导致仅支持 `full` 的本地 `pi` Provider 直接报错）与写代码 Provider 白名单硬编码；
   - 支持 BB Catalog 内所有可用 Provider（Claude Code、Codex、Antigravity、Pi 等）按角色/任务类型自由路由、成本分级与限额自动回退。
4. **一期必含核心范围**：
   - 多 Agent 前台总管 + 并发隐藏 Worker 调度内核 + Agent 间受控互问；
   - **Today 指挥中心** + **L0–L3 分级自主权**与决策日志 + **Human Tasks（人类阻塞待办）**；
   - **人设引导（AI 访谈式建角 + 模板 + 版本历史）** + **精选记忆整合**（Agent 专属 SQLite 最多 32 块精选记忆 + 敏感凭证红线过滤，零跨插件依赖）；
   - **个人数据源与简报引擎**（RSS/Atom、日历、邮件、Notion、本地 Markdown/Obsidian Vault + 万能 MCP/CLI 源）；
   - **全量迁移至 `packages/bb-ui` 通用组件底座**（零漂移校验 + 浮层与皮肤兼容）+ **中英双语 `i18n`**。
5. **一期明确排除（仅预留扩展契约）**：
   - **暂不内建外部 IM 通道**（Telegram / 飞书 / Discord / 微信等），但服务端内核明确预留统一的 `Ingress / Outbox / EventWake` 网关接口，供二期平滑挂载；
   - **零跨插件耦合与凭证安全**：Concierge 保持独立闭环，不探测、不读取、不依赖其他 BB 兄弟插件；外部凭证引导用户通过标准本地环境变量 / OS Keychain 配置，明文粘贴实时告警拦截；
   - **不做脆弱逆向桥接**：排除依赖闭源桌面逆向协议或 Chrome 非官方抓取的第三方 Bot 连接器。

---

## 二、双底座源码级深度横评：`denya/bb-plugin-agents` vs `serjdrej/bb-pals`

在拍板内核底座之前，我们对生态中最接近完整 Personal Agent 形态的两大 MIT 开源底座进行了源码级审计：

### 2.1 核心工程指标与架构总览

| 对比维度 | `denya/bb-plugin-agents` (`v0.5.17`) | `serjdrej/bb-pals` (`v0.8.1`) | 工程启示 |
| :--- | :--- | :--- | :--- |
| **仓库体量与活跃度** | 934 commits · 119 个 `lib/` 非测模块 · 190 测试文件 · `server.ts` 2,338 行 · `contract.ts` 67 个 RPC · `ui/` 24 文件 10,436 行 | 68 commits · ~43 个根目录模块化 TS 服务 · `components/` 37 个前端文件 · 33 个测试文件 | `agents` 运行时边界打磨极深；`pals` 服务切分更干净清晰 |
| **核心隐喻与调度模型** | **“前台总管 + 后台多 Worker 协同”**：1 个轻量前台聊天窗不亲自干脏活，自动并发拆活给多模型隐藏 Worker，支持 Agent 间互问与结果汇总 | **“常驻 Pal + Today 运维台”**：每个 Pal 对应 1 个隐藏根聊天 + 从 Inbox 触发单项 `work-launch` 线程，缺前台并发拆活与 Agent 互问 | **调度灵魂必须取 `agents`** |
| **持久化与存储结构** | 纯平面文件（`~/.bb/agents/` 下 JSON / JSONL / MD 扫盘，无数据库）；单一插件写入队列防冲突 | **BB 原生 SQLite**（`bb.storage.database()` + `storageMigrations`）：`assistant_profiles`、`assistant_inbox_items`、`assistant_memory_blocks`、`assistant_work_launches`、`assistant_decisions` 等 | **跨 Agent 聚合查询（Today/简报/审批/待办）必须取 `pals` 的 SQLite 骨架**，辅以可读 Markdown 导出备份 |
| **上下文控制与防腐烂** | 极精细：32,000 字符上限的 Seed 注入、`128K` token 自动滚动重启（`reset.ts`）并回填 `IDENTITY.md` + `STATE.md` + 最近 12 条消息 | 依赖手动或修改 SOP 后触发 BB `clearContext` 刷新，并用 `session-freshness.ts` 检测是否需要重置 | **`agents` 的自动上下文滚动机制明显更成熟** |
| **安全与自主权模型** | `lib/ask.ts` 污点传播（Taint Tracking）+ 三大绝对禁令 + `resultCheck.ts` 二模检验 + Send Check；**缺陷**：`lib/permission.ts` 禁 `full` 致 `pi` 报错，`lib/tasks.ts` 写死 `CODE_PROVIDERS = ["codex", "claude-code"]` | **L0–L3 四级分级自主权**（L0 观察 / L1 提议 / L2 worktree 诊断带 tripwire 守卫 / L3 限时审批执行）、静默时段（Quiet Hours）、每日预算、配额下限（`quotaFloorPct`）、紧急暂停与决策日志 | **取 `pals` 的 L0–L3 + 预算/静默时段/审计日志，融合 `agents` 污点传播 + 解除 Provider 硬锁死** |
| **主聊天视口** | 自研 2,951 行 `ui/Chat.tsx`（含复杂滚动锚点状态机 `chatScroll.ts`、卡片渲染与折叠协作栈 `PeerStack.tsx`） | 直接复用 BB 原生 `<ThreadChat variant="full" />`，并注入行内审批卡片渲染器（`ActionApprovalRenderer`） | **混合双态吸收两者优势：日常 IM 卡片流 + 原地展开 `<ThreadChat />`** |
| **人设与记忆系统** | 手写纯文本 `IDENTITY.md`（16K 上限）+ `notes.json`（单条 500 字，总计 15K）+ 可选 Hindsight 共享记忆 | 6 套多语言内置模板 + `AssistantBuilder` 构造器 + **32 块精选记忆**（pinned/active 开关，3K/8K UTF-16 预算，修订计数） | **取 `pals` 精选块 + 模板构造器，再吸收 `souls` 访谈与版本历史** |
| **UI 组件体系与 i18n** | 仅引用 `components/ui/` 中 `button`/`icon`/`input` 3 个组件；实测 `ui/` 残留 **155 个原生 `<button>`**、18 个 `<input>`、3 个 `<select>`、4 个 `<textarea>`、6 处 `fixed inset-0` 与手写 `createPortal` `Menu.tsx`；纯英文硬编码 | 零 `@bb-ui` 依赖，纯手写 `panel.css` + `PanelUi.tsx`（自定义 SVG 图标、`<details>` 菜单、手算坐标 Tooltip）；具备完整 `i18n.ts` + `server-i18n.ts` 双语架构 | **两套前端均需推倒，100% 重建在 `packages/bb-ui` 上，沿用 `pals` 的双向 i18n 模式** |

### 2.2 为什么 `denya/bb-plugin-agents` 用起来“仍觉得一般”？（源码根因诊断）

1. **巨石服务端与单文件耦合**：`server.ts` 高达 2,338 行，承担了 HTTP/RPC 处理、工具注册、事件监听、调度启动、状态投影与路由拼装；平面文件无索引导致要做跨 Agent 的“全局今日看板（Today）”、“待审批中心”或“简报时间线”时只能全盘扫 JSON。
2. **UI 工程欠账与手搓感**：虽然仓库引入了 `components.json` 和 12 个旧版 shadcn 文件，但业务 UI（10,436 行）几乎没走标准组件库，导致大量原生 `<button>`、`Menu.tsx` 手算位置、以及 6 处 `fixed inset-0` 硬遮罩，难以对齐 BB 宿主叠层规范与 `chatgpt-skin` 等主题皮肤。
3. **Provider 与权限硬编码锁死**：
   - `lib/permission.ts` 无差别将 `full` 强降为 `accept-edits` 并在 Provider 仅声明 `full`（例如本机 `pi`）时直接拒绝拉起线程；
   - `lib/tasks.ts` 将 `CODE_PROVIDERS` 硬编码为 `["codex", "claude-code"]`，导致无法用其他合规 Provider 或自定义路由执行工作区修改任务。
4. **缺少全局运营与人机协同闭环**：`Overview.tsx` 仅仅是分组通讯录；缺乏“今天需要我关注什么”的全局分诊视图、缺乏类似 `bb-pals` 的 L0–L3 自主权策略护栏、缺乏 `human-tasks` 的结构化人类阻塞清单、也没有引导式人设生成。

### 2.3 底座选型对比：1 套主推融合架构 vs 2 套备选方案

| 策略选项 | 核心做法 | 优点 | 缺点与代价 |
| :--- | :--- | :--- | :--- |
| **方案 1：融合重构架构（强烈推荐）** | 抽取 `agents` 久经考验的**纯函数调度内核与不变量**（拆活队列、128K 滚动、污点隔离、Worker 校验、Fallback、Probe 游标），落入 `pals` 式 **SQLite 关系库 + 模块化 Service 分层 + Today/L0-L3/i18n 治理骨架**，前端 100% 基于 `packages/bb-ui` 重写 | 兼得最强“前台多 Worker 调度体验”与最稳“SQLite 跨 Agent 聚合 / L0-L3 / 简报数据源治理”，无巨石包袱，UI 一次到位 | 需要先做清晰的多模块重构设计（约增加 1 个波次的设计与数据表建模工作量） |
| **方案 2：纯 `agents` 渐进改造** | Fork `denya/bb-plugin-agents`，打补丁放开 `pi`/`CODE_PROVIDERS`，逐个替换 155 处原生按钮为 `@bb-ui/*`，硬加 JSON 存储的 Today 与数据源 | 起步最快，可直接复用现有 67 个 RPC 和 119 个 `lib/` | 继续背负 2,338 行 `server.ts` 与纯文件无索引扫盘天花板，后续加 Today/简报/审批日志会越来越重 |
| **方案 3：纯 `bb-pals` 扩充调度** | 以 `serjdrej/bb-pals` 为主代码库，迁移 `panel.css` 到 `packages/bb-ui`，再把 `agents` 的并发拆活与互问引擎嫁接进去 | SQLite Schema 与 L0–L3 审批链现成，代码量较小 | 仍需补全整套前端 IM 卡片流与多 Worker 并发、128K 滚动、Fallback、Probe 引擎，工作量并不比方案 1 小，且原生偏 Git 运维语境 |

---

## 三、全生态 16+ Personal Agent 插件源码级功能与可用性审计

为避免“盲目抄功能把坑也抄进来”，我们对生态中 16+ 相关插件逐一审视源码与架构边界，按**真实可用性**给出吸收策略：

### 3.1 领域 1：指挥中心与多 Agent 编排

| 插件 / 项目 | 源码核心机制 | 可用性评估 | 吸收决策 |
| :--- | :--- | :---: | :--- |
| **`denya/bb-plugin-agents`** | 前台 32K 轻上下文 + 128K 滚动；并发 Worker 队列 + `fallback.ts` 限额切模型；`watchdog.ts` 巡检卡死；`ask.ts`/`exchange.ts` 防循环（Pair 限流 + 最大深度 3）；`probes.ts` 无模型光标与去重环；`resultCheck.ts` 二模复核 | ★★★★★ | **核心内核吸收**：重构抽离上述全部调度与安全不变量为独立领域模块 |
| **`serjdrej/bb-pals`** | SQLite `storageMigrations`；`TodayPanel`（Studio 卡片 + Pulse 团队表/横向时间轴）；L0–L3 自主权闸门（静默时段 + 日预算 + 配额下限 + `decision_log`）；`emergencyPause` 全局急停 | ★★★★★ | **核心骨架吸收**：吸收 SQLite 事务模型、Today 双视角、L0–L3 策略与决策日志 |
| **`jjanousek/bb-plugins-public`** (`chief-of-staff`, `chief-of-comms`, `faces`) | 1. **For you 单焦点队列**：只放需要人类拍板的高优项，带操作按钮；<br>2. Worker 统一结尾协议 `Done: / Open: / Need:` 供上层免全文汇总；<br>3. `chief-of-comms` 左列表 + 右“原始会话 vs AI 草稿并排校对”；<br>4. `faces` 为线程分配稳定辨识度头像 | ★★★★☆ | **协议与交互吸收**：吸收 `Done/Open/Need` 极简回报信封与“For you”队列模型 |
| **`ChaningJang/bb-plugin-assistant`** | 单一严格串行 Heartbeat（防重入锁）+ **`bb assistant preflight` 沙盒探针**（先在目标环境实测数据源命令是否因目录/沙盒权限拒绝，再允许启用定时任务） | ★★★★☆ | **高可用保障吸收**：强吸收 `preflight` 自检机制，彻底解决“定时简报在后台静默报错”的顽疾 |
| **`brsbl/bb-plugins`** (`inline-action-cards`, `coordinator-mode`, `delegation`) | 1. `inline-action-cards`：在消息中以 `::action{id=...}` 嵌入可原地编辑的邮件回复草稿、多选决策卡，提交后记住决定与结果闭环；<br>2. `coordinator-mode`：三列式权限边界（自主做 / 先问我 / 永不做）+ `"catch me up"` 按需增量简报；<br>3. `delegation` 自动解析用户 `AGENTS.md` 中的模型路由规则 | ★★★★★ | **重磅交互吸收**：行内决策/草稿编辑卡是 IM 卡片流的最佳形态；三列权限列与“自动继承用户全局 `AGENTS.md` 路由表”直接消除重复配置 |

### 3.2 领域 2：人格、冷启动与记忆体系

| 插件 / 项目 | 源码核心机制 | 可用性评估 | 吸收决策 |
| :--- | :--- | :---: | :--- |
| **`MacHatter1/bb-plugin-souls`** | 4–7 轮 **AI 访谈式创建人设** → 生成可编辑预览卡确认；**人格修订历史与版本回滚**（支持锁死版本或跟随最新）；上下文压缩后通过 `souls_get` 自动完整恢复；可复用专家团队（Team Roster + 任务期临时雇佣用完即归档） | ★★★★★ | **全部精华吸收**：替代 `agents` 原始的 16K 纯文本 `IDENTITY.md` 盲写体验 |
| **`olsonjeffery/bb-plugin-personas`** | 每个 Persona 可挂载多个可组合 Prompt 池，直接挂接外部便签作为动态指令源；内置机械结束条件与常见卡顿 nudge | ★★★☆☆ | **借鉴结构不跨插件耦合**：吸收动态背景规则注入理念，统一由 Concierge 自有 SQLite 精选记忆块承载，不探测或依赖外部插件 |
| **`prakashchokalingam/bb-plugin-bots`** | 极简命名 Bot 双栏视图，无 `visibility: 'hidden'`，缺路由/记忆/调度 | ★★☆☆☆ | **不采用**：仅作界面极简基线参考 |
| **与外部插件解耦决策（零跨插件依赖）** | 早期调研曾考虑与其他记忆/笔记插件联动，最终拍板取消全部跨插件耦合以保证独立封装与零隐式依赖 | — | **最终落地架构**：Concierge **不探测、不读取、不依赖任何兄弟插件**，统一由自有 SQLite **Agent 专属精选记忆**（上限 32 块、单块 500 字符、含 API Key/密码/银行卡号红线拦截）与 Soul 修订历史承载全部人格与长期记忆 |

### 3.3 领域 3：人机协同与无人值守审批

| 插件 / 项目 | 源码核心机制 | 可用性评估 | 吸收决策 |
| :--- | :--- | :---: | :--- |
| **`kvaliotti/bb-plugin-human-tasks`** | 1. 6 类人类阻塞待办（`access` / `setup` / `payment` / `review` / `communicate` / `physical`）；<br>2. 支持阻塞原线程或挂起在待办中心，**人类勾选完成并附注后自动唤醒原 Agent 续跑**，Agent 核验不通过可附带原因打回；<br>3. 检测到粘贴类密钥文本时实时警告并引导走 BB `secrets`；<br>4. **“我来做 / 让 Agent 自己办”双按钮**：若选择让 Agent 办，Agent 记录赋权路径供后续同类任务复用 | ★★★★★ | **核心人机闭环吸收**：与 Today 看板深度融合，彻底解决“Agent 卡在要登录/要建 Key/要确认后杳无音信”的断点 |
| **`architawr/bb-plugin-approval-reviewer`** | 1. 三层规则引擎（`Always deny` / `Deny unless I ask` / `Always allow`），对 `&&`/`\|`/`;`/`$(...)` 等复合命令逐段拆解防绕过；<br>2. **隔离审查**：二号模型只读用户原话（屏蔽 Agent 诱导输出）+ 预读被调用本地脚本源码（过滤 `.env` 与密钥），维持 20 次热线程降低延迟；<br>3. 支持最多 5 级限额自动回退模型 | ★★★★★ | **自动审批内核吸收**：大幅减少 L2/L3 后台 Worker 跑一半停在权限确认的问题 |
| **`nudger` / `jev-please-proceed`** | 检测 Agent 无意义的礼貌性停顿（“需要我继续吗？”），调用轻量决策模型判断是否自动发“继续” | ★★★☆☆ | **轻量借鉴**：用插件内 Watchdog + BB 既有低成本轻量模型（不绑定第三方专有决策 API Key）实现安全续推 |

### 3.4 领域 4：个人数据源与简报（一期重点，含真实可用性排雷）

这是用户最关心的一期高感知场景，源码核查中发现两个极具价值的**“排雷真相”**：

| 插件 / 项目 | 源码真相与隐藏坑点 | 真实可用性 | 吸收与重构策略 |
| :--- | :--- | :---: | :--- |
| **`Bayathy/bb-plugin-rss`** | 纯本机服务端抓取 RSS 2.0 / 1.0 / Atom，支持 `ETag`/`Last-Modified` 条件 GET、SQLite 存储、关键词自动推送看板与一键开聊深挖 | ★★★★★ | **一期原生内建**：零第三方授权门槛，本地稳如磐石 |
| **`briandecoded/alphaos-notion`** | Notion Token 只读接入，支持页面/数据库表格原生展示、Composer `@` 提及自动注入上下文、`::notion` 行内卡片 | ★★★★☆ | **一期原生内建**：Token 配置简单，只读安全无误删风险 |
| **`brsbl/bb-plugins`** (`calendar`, `email-inbox`, `digests`) | 1. `calendar`：7 天滚动日程 + 改期/取消感知 + 赛前 10 分钟强提醒；<br>2. `email-inbox`：多 Gmail 账号只读摘要，精准分级（紧急 / 需回复 / 是非决策 / 仅计数）并自动折叠招聘/推销邮件；<br>3. `digests`：直接复用 BB Browser 已登录会话抓站点/邮件生成简报，并实现 **`Keep unread` 未读状态恢复日志**防误标已读 | ★★★★☆ | **核心协议吸收**：复用其“分级摘要结构”、“只读+草稿不误发”、“`Keep unread` 状态恢复”与“复用 BB Browser 登录态”四条关键设计 |
| **`notpritam/bb-plugin-mailroom`** | 平静邮件阅读台：HTML 沙盒渲染、默认阻断远程追踪图片、所有回复只生成草稿不自动发 | ★★★★☆ | **安全与视觉吸收**：作为插件内嵌邮件/简报预览器的标准安全边界 |
| **`steveafrost/bb-plugin-pulse`** | ⚠️ **源码排雷**：当前版本插件**自身不再负责抓取数据**，它只是 iPhone App `pulse-ios` 写入 iCloud `snapshot.json` 的被动镜像看板；Mac 本地旧抓取代码已被标记为 Legacy 停用 | ★★☆☆☆（原件强依赖 iOS App） | **只吸收 UI 分类协议，不依赖 iPhone 镜像**：吸收其 **Now / Next / Later / Nice to Know** 四象限时间地平线、跨轮次持久化 `Done/Snooze/Dismiss`、以及每条自带最多 3 个一键草稿/开启线程动作 |
| **`mattwynne/pa-bb`** | ⚠️ **源码排雷**：`icloud` 和 `obsidian` 依赖 **Linux Docker + rclone + Linux 桌面 seccomp**，`google-workspace` 依赖 `uvx` + 自建 Google OAuth Client，并非在 macOS 上全自动开箱即用 | ★★☆☆☆（跨平台耦合） | **吸收抽象，本地化重做**：借鉴其按 GTD Projects/Areas 组织个人知识库的理念，在 macOS BB 上直接支持**读取本地 Obsidian / Markdown Vault 文件夹**、**macOS 原生提醒/日历导出或 ICS/CalDAV**、与 OAuth/IMAP/BB Browser 并存 |

### 3.5 领域 5：二期预留与明确剔除清单

- **二期预留扩展口**（审计对象：`telegram-projects`, `ainurminibaev/bb-personal-assistant`, `bitcomplete/bb-plugins` (`slack`), `docomoz/bb-plugin-voice-buddy`）：
  - 一期**不引入**这些通道的外部依赖与 UI，但在核心层抽象出 `ExternalChannelPort`（`onInboundMessage` → 路由到目标 Agent 前台；`deliverResult` → 回传卡片文本/附件/审批按键），确保二期接飞书 / Telegram / Slack / 语音悬浮球时不改核心调度代码。
- **明确剔除项**：
  - `tobi/bb-bots-sidebar`：76KB 前端死绑 `slots.experimental_threadList`，违背“不占开发侧栏”底线；仅吸收其 `@agent` 语义互呼思路；
  - `bb-plugin-grok-bot` / `grok-bot-panel` / `muse`：依赖闭源桌面逆向或浏览器 Cookie 抓取，不在重构范围；
  - 市场大量基础通知、纯用量条、基础记忆浏览器插件：与 BB 原生底座和 `evolve` 重叠，直接剔除。

---

## 四、目标融合架构蓝图（分层、双存储与核心机制）

### 4.1 总体分层架构

```mermaid
flowchart TB
  subgraph UI["Frontend Workbench (@bb-ui/* + Personal Agent UX)"]
    Nav["左栏 navPanel + 专属 Agent/Today 侧栏 + 徽章"]
    Stage["主舞台：Today 指挥中心 | 混合双态聊天 (IM 卡片流 ↔ 原生 ThreadChat) | 简报与人类待办"]
    Drawer["按需右侧抽屉 / 详情页 (记忆 / 定时任务 / 产线文件 / 人设版本 / 设置)"]
  end

  subgraph RPC["Typed Contract & Coalesced Realtime"]
    Contract["Zod Typed RPC + 标签化实时失效合并 (useCoalescedRealtime)"]
  end

  subgraph Core["Modular Server Core (职责解耦)"]
    Orch["Orchestrator & Dispatch<br/>前台 32K/128K 滚动 · 并发 Worker 队列 · 全 Provider 路由 & Fallback · Probe 游标"]
    Gov["Autonomy & Human-in-the-Loop<br/>L0-L3 闸门 · 静默/预算 · 三层审批与二模审查 · Human Tasks 唤醒"]
    Soul["Soul & Memory Manager<br/>AI 访谈式建角 · 版本历史 · 32 块精选记忆 · 敏感信息拦截 · Evolve/Notes 桥"]
    Brief["Briefing & Source Engine<br/>RSS/Atom · Calendar · Email(只读/草稿) · Notion · 本地 Vault · MCP/CLI + Preflight"]
    Ingress["Channel Port Seam (二期预留)<br/>Ingress / Outbox / EventWake 契约"]
  end

  subgraph Storage["持久化与 BB 运行时隔离"]
    DB["BB SQLite (bb.storage.database)<br/>索引 · 事务 · 乐观锁 revision · 去重键"]
    Mirror["可读文件镜像 (~/.bb/<plugin>/)<br/>IDENTITY.md / 产线 Artifacts / 导出快照"]
    Threads["BB Hidden Threads (visibility: hidden)<br/>前台会话线程 + 后台多模型 Worker 线程"]
  end

  UI <--> RPC <--> Core
  Orch --> Threads
  Orch & Gov & Soul & Brief --> DB
  Soul & Orch --> Mirror
```

### 4.2 核心 SQLite 数据模型（替换纯扫盘 JSON）

1. **助理与人格层**：
   - `agent_sections`（分组、手动排序、折叠态）
   - `agents`（`id`, `slug`, `name`, `avatar_json`, `section_id`, `role_kind`, `autonomy_level` L0–L3, `front_desk_provider/model`, `worker_provider/model`, `root_thread_id`, `status`, `paused`, `revision`）
   - `agent_soul_revisions`（人格版本快照、访谈记录来源、diff 摘要、当前激活版本号）
   - `agent_memory_blocks`（精选记忆块：`key`, `title`, `body`, `pinned`, `active`, `local_only`, `source`, `revision`）
2. **对话与多 Worker 调度层**：
   - `chat_entries`（前台 IM 时间线卡片：用户消息、助理短答、Worker 结果卡、审批卡、人类待办卡、Agent 互问折叠组、简报推送卡）
   - `worker_tasks`（绑定隐藏 `thread_id`、任务类型、状态机、路由来源、Fallback 记录、二模校验结论、Token/耗时统计）
   - `agent_exchanges`（Agent 间互问记录、问/答方向、污点级别、防循环链计数）
   - `matters`（长周期事项线索关联）
3. **治理、审批与人类待办层**：
   - `autonomy_policies`（全局与单 Agent 的安静时段、日任务上限、配额最低保护线、`always_allow` / `deny_unless_asked` / `always_deny` 规则）
   - `approval_requests`（待批动作、风险摘要、二模预审意见、过期时间、批复状态）
   - `decision_log`（全部 L0–L3 与外发草稿的不可篡改审计轨迹）
   - `human_tasks`（`kind`: access/setup/payment/review/communicate/physical, `blocking`, 关联 `agent_id` & `worker_thread_id`, 步骤清单, `status`: pending/snoozed/delegated_to_agent/done/returned）
4. **数据源与简报引擎层**：
   - `data_sources`（`kind`: rss / calendar / email / notion / local_vault / mcp_cli, 配置参数、加密凭据引用、同步间隔、`preflight_status`、最后错误信息）
   - `briefing_items`（**Now / Next / Later / Nice to Know** 四象限分级、`dedupe_key`、来源引用、预设 1–3 个一键草稿/开线程动作、状态：`open / snoozed / done / dismissed`）
   - `source_cursors`（无模型 Probe 的增量游标、`ETag`、防重环与未读还原日志）

### 4.3 混合双态主聊天机制（精确契约）

- **默认态（IM 卡片流）**：
  - 前台聊天窗通过精简 Seed（≤ 32K 字符）和 `128K` 自动滚动重建保持秒回与低成本；
  - 所有操作在卡片流内完成：**行内决定与草稿编辑卡**（参考 `inline-action-cards`，改好邮件草稿直接点确定或存草稿）、**Human Task 阻塞卡**（点“已完成”或“让 Agent 尝试自行搞定”）、**Worker 折叠进度条**、**Agent 互问单行折叠摘要**。
- **展开态（原生 `<ThreadChat />` 原地切换 / 滑出）**：
  - 前台聊天头部与每一张 Worker 结果卡均提供 **「原生视图 / Native Thread」** 切换按钮；
  - 点击后在不离开当前插件页面、不切换回开发侧栏的前提下，直接渲染 BB SDK 原生 `<ThreadChat threadId={...} variant="full" />`——用户可直接交互 `genui` 图表/表格/表单、`canvas` 画板、Diff 查看、终端或手动干预该线程，再一键返回 IM 卡片流。

### 4.4 一期 4+1 数据源引擎与安全防线

| 数据源类型 | 一期接入方式（无需依赖 Docker / iOS App） | 安全与防误操作护栏 |
| :--- | :--- | :--- |
| **1. RSS / Atom 订阅** | 服务端定时抓取 + `ETag`/`Last-Modified` 条件 GET，正文抽取入 SQLite | 纯本地 HTTP GET，支持关键词过滤后转入 Today「Nice to Know / Next」或唤醒对应助理 |
| **2. 日历（Calendar）** | 支持 **ICS 订阅 URL / CalDAV / macOS 本机日历读取 / Google Calendar 只读 OAuth** | 默认严格只读；提前 10 分钟提醒、感知改期/取消，自动生成会前准备提示 |
| **3. 邮件（Email）** | 支持 **Gmail 只读 OAuth / 通用 IMAP 只读 / 复用 BB Browser 已登录邮箱会话** | 绝不自动发邮件！所有回复仅生成**本地可编辑草稿卡**或写入邮件客户端 Drafts；若走浏览器抓取，强制执行 `Keep unread` 逐封还原审计日志 |
| **4. Notion & 本地知识库** | Notion Integration Token 只读 + **本机 Obsidian / Markdown Vault 目录直读**（兼容 iCloud Drive 本机文件夹，无须 Linux rclone） | 严格区分只读工作区；支持 Composer `@` 提及注入与定时扫描新增/待办 |
| **5. 万能 MCP / CLI 源** | 允许把本机已有的任何只读 CLI（如 `gh`、`gog`、本地脚本）或 MCP 工具注册为数据源，并**强制先跑 `preflight` 沙盒探测** | 参考 `bb-plugin-assistant`：定时运行前先验证在目标环境能跑通且不被沙盒拒绝，才允许开启无人值守定时巡检 |

---

## 五、Personal Agent 场景专属 UI/UX 范式提案（基于 `packages/bb-ui` 底座）

### 5.1 核心设计原则

- **工程底座 100% 用 `packages/bb-ui`，交互体验 0% 照搬代码侧栏**：
  - 全部按钮、输入、弹出菜单、弹窗、确认框、选择器、开关、头像、标签、滚动容器均通过 `<plugin>/bb-ui.json` 从根目录 [`packages/bb-ui`](../../../../packages/bb-ui/README.md) 镜像生成，并接受 `node scripts/sync-bb-ui.mjs --check` 零漂移校验，天然继承 BB 主题色板、`data-radix-*` 钩子与 `chatgpt-skin` 皮肤兼容；
  - 同时复用 Harbor 中经过实战验证的**纯底层 UI 基础设施**（`overlayCoordinator` 浮层互斥、`overlay-layers.ts` 严格 z-index 分层、`useCoalescedRealtime` 防抖刷新）；
  - **拒绝代码 IDE 的高密度树状压迫感**：Personal Agent 面对的是“日程、邮件、决策、长期事务、思考对话”，需要**平静感（Calmness）、呼吸感（Comfortable Reading Measure `max-w-3xl`）、单焦点决策流、低噪声状态表达与手机端单手可用性**。

### 5.2 三套 Personal Agent 专属 UX 布局方案（供拍板）

| 方案 | 空间结构与第一屏落点 | 交互节奏与代表灵感 | 优劣权衡 |
| :--- | :--- | :--- | :--- |
| **方案 A：平静幕僚台（Command & Desk · 推荐）** | **左栏（240px）**：顶部 3 个清晰总控入口（`Today 指挥台`、`Briefings 简报`、`Routines 巡检`）+ 下方带头像、状态环与未读角的分组助理列表。<br>**主区**：在 **Today 单焦点决策流**（Urgent 审批 / Human Tasks / Now-Next-Later 简报）与 **居中的舒适阅读宽 IM 混合对话流（`max-w-3xl`）** 之间平顺切换。<br>**右栏**：默认收起，仅在点击“查看任务 / 记忆 / 原生线程”时按需展开右侧工作抽屉。 | 融合了 `bb-plugin-agents` 的极简对话流与 `Mailroom / Pulse` 的平静留白感；日常打开进 Today 清零待办，点进助理立刻沉浸沟通。 | **最均衡、桌面/手机均可无缝自适配**；左栏同时承载总控导航与助理通讯录，需要克制信息密度。 |
| **方案 B：信使优先（Messenger First）** | **左栏**：纯通讯录体验——置顶 `Chief / 幕僚长` + 按最近消息与待办红点排序的助理列表（像 Telegram / Grok Bot）。<br>**主区**：打开直接是当前助理对话；Today 简报与人类阻塞待办主要以置顶轻胶囊条 + 对话内交互卡片形态送达；全局看板作为次级视图切出。 | 极致的“打开即聊 / 随口派活”对话心智，几乎没有看板切换感，手机 Web 体验最好。 | 跨多个助理、多个数据源的全局待办与 L3 审批聚合感知弱于方案 A，高事务量时容易分散在多个对话气泡里。 |
| **方案 C：双栏个人仪表盘（Today Studio + 侧滑快聊）** | **左栏**：精简图标或折叠窄栏。<br>**主区常驻双栏桌面**：左侧 60% 常驻个人今日简报、日程时间线、Human Tasks 与审批闸门；右侧 40% 为助理团队脉搏（谁在运行 / 谁空闲 / 最近产出），点击任一助理在主区或宽抽屉滑出混合双态对话。 | 最强“个人指挥中心 / 老板桌面”掌控感，晨间一屏看尽天下事再批量点兵派活。 | 长时间深度和单一助理连续对话时，双栏仪表盘不如居中单栏聊天专注；小屏/手机端仍需折叠为单列流。 |

### 5.3 拟定 `bb-ui.json` 全量组件订阅清单

经核验 [`packages/bb-ui/manifest.json`](../../../../packages/bb-ui/manifest.json)，新插件可直接订阅以下完整原语闭包，彻底清零手写原生 `<button>`、`createPortal` 菜单与 `fixed inset-0` 遮罩：

```json
{
  "outDir": "bb-ui",
  "items": [
    "accordion",
    "action-menu-items",
    "alert",
    "alert-dialog",
    "avatar",
    "badge",
    "button",
    "card",
    "checkbox",
    "collapsible",
    "confirm-delete-dialog",
    "context-menu",
    "delayed-loading",
    "dialog",
    "drawer",
    "dropdown-menu",
    "empty-state",
    "hover-card",
    "icon",
    "inline-rename",
    "input",
    "label",
    "message-time",
    "option-display",
    "overflow-fade",
    "pill",
    "popover",
    "progress",
    "radio-group",
    "rename-dialog",
    "scroll-area",
    "select",
    "separator",
    "settings-section",
    "sheet",
    "shortcut-pill",
    "skeleton",
    "switch",
    "table",
    "tabs",
    "textarea",
    "toggle",
    "toggle-group",
    "tooltip",
    "truncate-start",
    "use-dialog-state",
    "use-scroll-overflow-state"
  ]
}
```

---

## 六、待拍板决策点与后续 `ew-orchestrate` 路线图

### 6.1 进入 `ew-plan` 前需确认的 4 个问题

1. **底座架构拍板**：确认采用 **融合重构架构（`agents` 调度内核 + `pals` SQLite/Today/L0-L3 治理骨架 + 全量 `packages/bb-ui` 重建）**，还是倾向另外两条备选路线？
2. **Personal Agent UX 范式拍板**：在 **方案 A（平静幕僚台）**、**方案 B（信使优先）**、**方案 C（双栏个人仪表盘）** 中选择主方向（或指明具体微调）。
3. **新插件命名与路径**：在 `plugins/<id>/` 下采用哪个语义化命名（例如 `concierge` / `steward` / `atelier` / `chief` / `personal-agents`）？
4. **一期数据源首批接通顺序**：一期 4+1 数据源（RSS、日历、邮件、Notion / 本地 Vault、MCP/CLI）中，最优先跑通哪几项以支撑首批真机验证？

### 6.2 拍板后的分波次实施路线（`ew-plan` → `ew-execute` → `ew-verify` → `ew-review`）

1. **Wave 1A — 工程脚手架与存储底座**：创建 `plugins/<id>/`、`bb-ui.json` 镜像与 `--check` 单测、SQLite Schema & Migrations、中英双语 `i18n` 框架、模块化 Server 骨架与底层浮层协调器。
2. **Wave 1B — 多 Agent 调度内核与混合双态聊天**：移植并重构无硬编码限制的调度器（支持 `pi`/`full`/任意 Provider、128K 上下文滚动、并发隐藏 Worker、限额回退、二模验证、Agent 互问与污点追踪）+ 混合双态 IM 卡片流 ↔ 原生 `<ThreadChat />` 切换。
3. **Wave 1C — 治理、人设与人机闭环**：落地 Today 指挥中心、L0–L3 自主权与二模审批层、Human Tasks（阻塞待办 + 自动续跑 + 本地环境变量 / OS Keychain 凭证就绪检测）、AI 访谈式人设引导 / LCS Diff / 版本历史 / 32 块精选记忆（零跨插件耦合）。
4. **Wave 1D — 一期个人数据源与简报引擎**：落地 `preflight` 沙盒自检、RSS/Atom、日历、只读/草稿邮件、Notion/本地 Vault、MCP/CLI 适配器与 Now/Next/Later 简报流，预留二期 `Ingress / Outbox` 接口。
5. **Wave 1E — 端到端验证、UI 审查与安全脱敏**：补齐单元/集成测试、`bb plugin build` 构建验证、`sync-bb-ui.mjs --check` 与 `check-sanitization.mjs` 全量门禁。


---

## 七、Part 2：市面 Personal Agent Web 桌面端与移动端交互架构调研 & BB 原生 UI 适配矩阵

> 修订日期：2026-12-03（v2 体验与原生组件对齐升级）  
> 核心决策：**默认聊天视图切换为 BB 原生线程视图（`preferredChatMode: "native"`）**；保留 IM 卡片流作为高频摘要次级态；基于市面主流 Personal Agent 产品范式全面重构桌面端与移动端 UX，并在**能用尽用、不适合不用**原则下最大化复用 BB Host 原生组件与 `@bb-ui/*` 响应式原语。

### 7.1 市面主流 Personal Agent Web 桌面端范式横评

| 代表产品 | 核心桌面端形态 | 对 Concierge 桌面端重构的关键启发 |
| :--- | :--- | :--- |
| **ChatGPT Web / Claude.ai** | 可折叠左侧情景侧栏（带置顶、右键/长按重命名、对话状态点）+ 中央居中单栏阅读测度 + 右侧按需 Artifacts/Canvas 抽屉 | 聊天必须**直奔主题**（默认进入原汁原味的流式线程视口）；重命名/置顶/归档应支持侧栏右键与快速下拉；冷启动空态用 1 组轻量 Starter Prompts + 语音输入直达首轮对话 |
| **Manus / Devin / OpenAI Operator** | **Thread-First + 实时后台执行监控**（折叠计划/步骤胶囊、右侧可检视沙盒/Worker 线程、关键外发动作即时中断确认） | 即使切换到 BB 原生 `<ThreadChat />`，顶部仍须保留**轻量注意力条**展示正在运行的隐藏 Worker 与待拍板审批，支持一键右侧抽屉实时检视后台 Worker 线程与停止控制 |
| **Lindy / Perplexity Assistant** | 指挥台（Today/Tasks）与对话分离但互通；外链可直接跳转处理；草稿与审批结果可审计对比 | Today 与 Agent 聊天共享实时审批与 Human Tasks 状态；人设调整提供可读 **Unified Diff** 与一键回滚，杜绝黑盒修改 |

### 7.2 移动端（375px–430px 触控屏）Web & PWA 交互工程规范

v1 版本在桌面端表现稳健，但在真机移动端存在“右侧 512px 抽屉与手势冲突”、“侧栏操作按钮仅 hover 显形致触屏失灵”、“固定宽度表单控件（`w-72`/`grid-cols-3`）横向撑破视口”以及“冷启动空态死胡同”四类问题。结合 2025–2026 移动端 Agent UX 实践，v2 按以下规范重构：

1. **双场景底部架构（非聊天页 Bottom Bar + 聊天页沉浸全屏）**：
   - 在 `Today` / `Briefings` / `Routines` 页面底部固定拇指热区 **Mobile Bottom Nav Bar**（`min-h-[48px]` + `env(safe-area-inset-bottom)` 留白），收纳 `Today`、`助理切换（底部抽屉）`、`简报`、`巡检` 4 个高频入口；
   - 一旦进入具体 **助理聊天页（`route.view === "agent"`）**，自动隐藏底部 Nav Bar，将 100% 底部拇指空间让位于 `<ThreadChat />` 或冷启动输入区，避免软键盘弹起时被双层底栏挤压。
2. **Vaul Bottom Sheet 替代右侧滑出抽屉**：
   - 移动端彻底放弃 `side="right"` 全高抽屉（避免与 iOS Safari / Android 边缘右滑返回手势冲突，且顶部 tabs 离单手拇指太远），统一封装 `ResponsiveInspector`：桌面（`>=768px`）使用 `@bb-ui/sheet` 右抽屉，紧凑视口（`<=767px`）自动降级为 `@bb-ui/drawer`（Vaul 底部抽屉，含拖拽把手、固定 Header 与 `min-h-0 flex-1` 内部滚动）。
3. **<=52px 单行紧凑聊天顶栏 + 折叠注意力胶囊**：
   - 移动端聊天顶栏压缩为单行：返回 Today 按钮（36px 触控热区） + 可点击的身份胶囊（点按直达人设与记忆底抽屉） + 一键模式切换与 `...` 操作菜单；
   - 原生线程视图下的待审批/活跃 Worker/阻塞待办在移动端折叠为**高对比单行注意力条**，点按后从底部弹出审批/Worker 专属动作抽屉，实现单手一键 Approve / Deny / Stop。
4. **触控可发现性与防误触**：
   - 所有依赖悬停显示的行内按钮必须应用 `@bb-ui/hover-reveal`（`[@media(hover:none)]:opacity-100`）与 `COARSE_POINTER_*` 尺寸类，确保触屏设备上直接可见且命中面积足够；
   - 所有危险删除操作（助理、数据源、定时巡检）统一走 `@bb-ui/confirm-delete-dialog`，杜绝单点误删；
   - 弹窗严格遵循“固定 Header / `max-h-[62dvh]` 滚动 Body / 固定 Footer”并在窄屏全部折叠为单列布局。

### 7.3 BB 原生 SDK (`@get-bb/plugin-sdk/app`) & `@bb-ui/*` 适配决策矩阵（能用尽用，不适合不用）

| 能力领域 | BB 原生 SDK / `@bb-ui/*` 能力 | Concierge v2 决策 | 取舍与工程理由 |
| :--- | :--- | :---: | :--- |
| **默认主聊天视图 & Worker 检视** | `ThreadChat` (`@get-bb/plugin-sdk/app`) | **全面采用（升为默认）** | 原生提供流式工具时间线、`genui`、`canvas`、斜杠指令、附件与语音发送框；IM 对话流保留为一键切换的次级视图 |
| **Markdown 渲染** | `Markdown` (`@get-bb/plugin-sdk/app`) | **全面替代自研** | 废弃自写 `ConciergeMarkdown` 组件，改用 BB 原生 `Markdown` 获得代码高亮、文件链接与一致排版（仅保留纯文本 `stripMarkdownForPreview` 用于侧栏摘要） |
| **语音输入文本框** | `experimental_VoiceInputTextarea` | **采用** | 直接接入 BB 宿主麦克风权限、实时录音条与转写服务，替代冷启动与 IM 流里的纯静态 `<Textarea>`，大幅提升移动端单手输入效率 |
| **Provider / 模型选择器** | `experimental_ProviderModelPicker` + `experimental_ProviderIcon` | **混合封装采用** | `ConciergeModelSelector` 保留「自动 / 跟随默认」切换以支持多角色路由，一旦切换为「指定模型」即挂载 BB 原生可搜索 Provider/Model/Reasoning 选择器与真实 Provider 图标 |
| **人设版本 Diff** | `experimental_Diff` (`@get-bb/plugin-sdk/app`) | **全面替代自研** | 将 LCS 行对比输出标准化 unified diff 传给 `experimental_Diff`，自动享有一致高亮、行号与 BB 代码主题 |
| **外链 / 剪贴板 / 错误提示 / 标题同步** | `UrlLink`、`experimental_copyToClipboard`、`experimental_showErrorToast`、`navPanel.experimental_usePageTitle` | **全面采用** | 彻底替换裸 `<a>` 和 `navigator.clipboard?.writeText(...)`，解决移动端与跨源环境下复制失效，并让 BB 共享标题栏实时显示当前助理名 |
| **线程实时状态图标** | `experimental_useThread` + `experimental_ThreadStatusGlyph` | **辅助增强采用** | 当助理已有 `rootThreadId` 时挂载 BB 线程状态图标，其余无线程/暂停/待审批态保留清晰的语义圆点与徽章 |
| **响应式与触控原语** | `useIsCompactViewport`、`usePointerCoarse`、`coarse-pointer-sizing`、`hover-reveal`、`Drawer` + `Sheet`、`OverflowFade`、`MessageTime`、`ActionMenuItem`、`ContextMenu`、`RenameDialog`、`ConfirmDeleteDialog`、`DelayedLoading`、`SettingsSection`、`Pill` | **全面采用** | 直接复用 BB 官方响应式断点（`767px`）、Vaul 软键盘避让底抽屉、粗指针触控高度、右键+下拉复用菜单、防闪烁 Loading 与设置表单布局 |
| **原生新线程大卡片框** | `experimental_NewThreadComposer` | **明确不采用** | 会把开发向的 `Project` / `Worktree` / `Branch` / `Permission` 选择器暴露到私人助理冷启动界面，破坏 Personal Agent 隐藏根线程隔离心智；改用 Concierge 专属轻冷启动页 + `experimental_VoiceInputTextarea` |
| **原生线程菜单** | `experimental_ThreadActionsMenu` | **明确不采用** | Concierge 侧栏对象是“个人助理（Soul/暂停/自主等级/删除记忆）”而非普通 Git 开发线程，使用 `@bb-ui/action-menu-items` + `ContextMenu`/`DropdownMenu` 语义更精准 |
