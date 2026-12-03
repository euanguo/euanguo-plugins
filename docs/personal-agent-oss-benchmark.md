# 开源 Personal Agent 标杆产品深度横评与 Concierge v3 演进蓝图

> 调研日期：2026-12-04 · 主仓库对照：[`plugins/concierge/`](../plugins/concierge/PLUGIN_OVERVIEW.md)  
> 调研覆盖 `openbot`、`agentes`（含同音与同赛道代表项目）以及 2026 年最具代表性的开源 Personal Agent / Agent OS 桌面与 Web 工作台，并对开源 Agent 拟人化/活体头像库进行协议、体积与交互实测对比。

---

## 一、调研范围与对象映射（含语音/简称映射说明）

由于开源生态中同时存在同名双项目与相近音项目，先对标杆清单做精确映射（均以 GitHub 一手源码/文档与 npm registry 核验为准）：

| 用户提及 / 赛道归属 | 对应一级开源项目 | Stars / 许可 | 技术栈与定位 | 一手信源 |
| :--- | :--- | :--- | :--- | :--- |
| **`openbot` (桌面版)** | **`nightly-labs/openbot`** | ~13.9k · PolyForm Noncommercial 1.0.0 | Electron + SolidJS + Bun/SQLite + Cloudflare Workers，Local-first AI 队友协作桌面与移动端 | [GitHub](https://github.com/nightly-labs/openbot) / [openbot.run](https://openbot.run) |
| **`openbot` (企业/模板)** | **`CopilotKit/OpenBot`** | ~14.6k · MIT (+ CopilotKit Intelligence 独立许可) | React/Vite + Hono + Postgres + K8s，基于 AG-UI / A2UI / MCP Apps 的可自托管员工工作台 | [GitHub](https://github.com/CopilotKit/OpenBot) |
| **`agentes` → Computer Use** | **`simular-ai/Agent-S`** (`AgentS`) | ~13.1k · Apache-2.0 | 本机带审批 / 本机 Linux VM+Ollama 沙盒 / 云电脑三档桌面端 | [GitHub](https://github.com/simular-ai/AgentS) |
| **`agentes` → 沙盒电脑** | **`agent0ai/agent-zero`** | ~20.0k · Custom/OSS | 自带 Linux 容器 + 内嵌实时浏览器/桌面 Canvas + 网页标注 Annotate + Time Travel 快照 | [GitHub](https://github.com/agent0ai/agent-zero) |
| **`agentes` → 多 Harness 大脑** | **`agentis-labs/agentis`** | Apache-2.0 | Node/TypeScript 自托管看板，跨 Claude Code/Codex/Cursor/Hermes/OpenClaw/本地模型保持统一 Brain | [GitHub](https://github.com/agentis-labs/agentis) |
| **`agentes` → 语音/随身 OS** | **`Synapsr/AgentOS`** | MIT | macOS App + iPhone/Watch 伴侣，手机/耳机语音与带截图的 `Stop / Go ahead` 审批收据 | [GitHub](https://github.com/Synapsr/AgentOS) |
| **`agentes` → 协作工作台** | **`openagents-org/openagents`** | ~4.5k · Apache-2.0 | 人机混排线程 + 共享浏览器接管 + 手机端审批/跟进 | [GitHub](https://github.com/openagents-org/openagents) |
| **`agentes` → 文档与收件箱流** | **`craft-ai-agents/craft-agents-oss`** | ~7.3k · Apache-2.0 | Claude Agent SDK + Pi SDK 双底座，邮件/工单 Inbox 状态流、文档中心与自动化 | [GitHub](https://github.com/craft-ai-agents/craft-agents-oss) |
| **`agentes` → 视觉桌面参考** | **`bytedance/UI-TARS-desktop`** (`Agent TARS`) | ~39.6k · Apache-2.0（已归档） | 原生 GUI VLM + DOM 混合浏览器代理，事件流驱动 Context & UI | [GitHub](https://github.com/bytedance/UI-TARS-desktop) |
| **个人幕僚标杆 (Gateway)** | **`openclaw/openclaw`** | ~395.6k · MIT | 本地 Gateway + Control UI + Mac 菜单栏伴侣 `Option-Space` + 20+ IM 通道 + Live Canvas + 多设备 Nodes | [GitHub](https://github.com/openclaw/openclaw) |
| **自进化学习标杆** | **`NousResearch/hermes-agent`** | ~268k · MIT | 闭环自我进化（任务后沉淀/改写 `SKILL.md`）+ FTS5 跨会话回忆 + Hermes Desktop 右侧并排预览 | [GitHub](https://github.com/NousResearch/hermes-agent) |
| **AI 团队组织治理** | **`paperclipai/paperclip`** | ~119k · MIT | “如果 OpenClaw 是员工，Paperclip 就是公司”：目标树 + 工单线程 + Artifacts 划词批注 + Skill Studio Evals + 预算护栏 | [GitHub](https://github.com/paperclipai/paperclip) |
| **三层记忆与中文多通道** | **`agentscope-ai/CoPaw`** (`QwenPaw`) | ~38.3k · Apache-2.0 | ReMe 三层记忆（可链接 Markdown 知识库）+ 统一文件工作区 + Tool/File Guard + Advisor 大小模型协同 | [GitHub](https://github.com/agentscope-ai/CoPaw) |
| **消费级团队美学** | **`lobehub/lobe-chat`** (`LobeHub`) | ~86.3k · LobeHub OSS | `Day 1 → Month 3` 成长叙事、4 种 Team 拓扑、Pages 长文协同、Resource Library | [GitHub](https://github.com/lobehub/lobe-chat) |
| **跨客户端 Cowork** | **`different-ai/openwork`** | ~24.6k · MIT（核心） | Claude Cowork 开源替代，内置 OpenCode，用单一 OpenWork MCP 统一挂载 Skills/外部连接 | [GitHub](https://github.com/different-ai/openwork) |
| **跨平台桌面参考** | **`block/goose`** / **`CherryHQ/cherry-studio`** | ~57.2k Apache-2.0 / ~54.0k AGPL-3.0 | Goose（Rust `oi-kit` 状态机 + ACP）；Cherry Studio（Quick Assistant 划词浮窗、分离置顶窗、多模型对比） | [Goose](https://github.com/block/goose) / [Cherry Studio](https://github.com/CherryHQ/cherry-studio) |

---

## 二、维度一：交互逻辑深度拆解（为什么它们像“活团队”而不像“CRUD 表单”）

### 1. 创建与招募：从“填 8 个表单框”到“一句话描述 / 一键雇佣班底”
- **Prompt 驱动创建（OpenBot）**：`nightly-labs/openbot` 通过 `FirstAgentSetup` 与内置 `openbot.create_agent` 工具，让用户在普通对话里用一句话描述想要的同事（如“帮我盯 GitHub PR 并写发布周报的助手”），Agent 自动生成角色、人设指令、预设工具并让用户在保存前分节审查（section review）与微调头像，而不是一上来弹出沉重表单。
- **即用团队模板与目标牵引（Paperclip）**：Paperclip 提供 **Ready-Made Teams**，一次预览并安装整支角色协同班底（含预设岗位、Skills、Routines）；且新任务直接挂载到上级目标（Goal Ancestry），执行者永远知道“为什么做”，而不只是一个孤立标题。
- **从零起步平滑接管（Agent Zero）**：Agent Zero 允许在欢迎页先直接发第一条消息，系统在发现尚未配模型时再弹出向导，配置完点击 Continue 自动恢复刚才那句话的执行；并支持从 Pi、Hermes Agent、Claude Code 一键迁移历史会话与工作上下文。

### 2. 会话拓扑与状态流转：从“1v1 私聊孤岛”到“频道 + 工单收件箱”
- **多 Agent 协同群聊频道（OpenBot Channels & OpenAgents）**：
  - OpenBot 将 **Channels** 作为一等公民放在侧栏（见 `docs/architecture/channels-and-messaging.md`）：一个频道拥有主持人（Host）、目标描述、多位 AI 成员、指定负责人（Lead）。每条被指派任务都绑定独立 `projection_threads`（**不覆盖、不污染每位助理原有的私聊线程**），频道聊天流里直接显示“谁接手了哪个子任务、何时转交给谁”，停掉任务卡后可直接在卡片上选 **Continue / Reassign / Cancel**。
  - LobeHub 进一步显式建模四种多 Agent 团队拓扑：**Sequential（串行流水线）/ Parallel（并行分治）/ Iterative（迭代润色）/ Debate（对抗辩论）**。
- **邮件/工单式多会话 Inbox（Craft Agents & Paperclip）**：
  - Craft Agents 摒弃无结构聊天列表，把每个会话做成带状态的收件箱条目：**Inbox / Archive**、**Flag（星标加急）**，以及可自定义工作流状态 **Todo → In Progress → Needs Review → Done**；支持跨状态触发事件驱动 Automations。
  - OpenBot 侧栏自带全主机全局 **Tasks** 视图，任何后台任务只要等待用户审批、回答问题或需要接管浏览器，自动跃迁进 **Needs you（需要你）** 状态并冒泡到任务卡片和顶部状态指示。

### 3. 人机协同（HITL）与沉浸式接管闭环
- **共享浏览器接管（OpenBot / OpenAgents / Agent Zero）**：Agent 遇到需要登录、2FA、人机确认或表单终审时，不干等超时，而是将标签页标记为需要人手，用户直接在工作区右侧浏览器视图点一下“接管操作”，登录后交回继续跑。
- **网页要素点选标注与文档划词批注（Agent Zero Annotate & Paperclip Artifacts）**：
  - Agent Zero 的内置 Browser 支持 **Annotate 模式**：用户在网页上直接点选任意 DOM 元素留批注（“把这段改成三列卡片”），批注连同截图与选择器上下文直喂给 Agent。
  - Paperclip 对 Agent 产出的文档 Artifacts 支持**划词定位评论**（如同 Google Docs / Notion Comment），让复审不再需要大段复制粘贴引用。
- **附现场视觉证据的二选一审批收据（Synapsr AgentOS）**：每次高风险请求弹卡只呈现三个要素：**问题一句话 + Agent 此刻看到的现场截图 + 两个大按钮（`Stop` / `Go ahead`）**，且每次决定都会留存可回溯的 Receipt。

### 4. 生成式 UI 与直觉时间排程
- **A2UI / Live Canvas（CopilotKit OpenBot & OpenClaw）**：Agent 回复不只是纯 Markdown，还能按结构吐出表单、对比表、确认组件，直接在对话气泡内完成一次微交互。
- **日历画布点选排程（OpenBot `RoutineCalendarCreateCard`）**：用户不用手写 Cron 表达式。在 Schedule 月/日视图的空白日格上点一下或右键，直接在鼠标处弹出创建卡片（默认填好选中日期的 09:00 或当天整点，支持 One-time 或 Weekly），保存后立刻落进日历；且定时任务发出的消息会在对话流中标出“Scheduled / Routine run”，避免与用户手动发问混淆。

---

## 三、维度二：桌面端逻辑与空间架构深度拆解

对比主流项目的桌面窗口，可以归纳为 4 种核心桌面架构范式（尤其是 OpenBot 的布局工程实践非常扎实）：

### 1. OpenBot (`nightly-labs/openbot`) 的四层桌面空间骨架
根据其官方架构文档（`docs/architecture/structure.md`、`docs/web-client.md`、`docs/architecture/agents.md`、`docs/architecture/channels-and-messaging.md`）与近期工程 PR：
1. **最左双轨导航（`ServerRail` + 可钉选 `PageRail`）**：
   - `ServerRail` 切换本机与远端自托管主机（支持 WebRTC P2P / Tailscale / Worker 隧道）；
   - `PageRail` 顶部固定 `Agents`，下方由用户自行 Pin 常用功能页（`Tasks`、`Schedule`、`Workflows`、`Usage`、`Marketplace` 等，默认 Pin `Usage`，未 Pin 的收在 `More`），桌面与 Web 共用同一份 `WorkspaceFrame`。
2. **中左可嵌套 3 级文件夹侧栏（`Sidebar`）**：
   - 团队/助理与 `#Channels` 混排在同一分组体系内，支持 **最多 3 层嵌套文件夹（`SIDEBAR_FOLDER_LEVELS`）**，滚动时父级文件夹头 `Parent / Name` 吸顶（sticky）；
   - 频道行旁展示最多 4 枚成员小头像缩略图。
3. **主视口：会话头部的任务标签页 + 零卡顿流式对话**：
   - 主区顶部把当前助理关联的进行中/已完成任务做成一个个 **Thread Tabs**，点任务卡无需切换路由即可在当前语境下审阅或停止；
   - PR `#16837` 专门披露了一项关键桌面性能优化：在超长图文流式输出时，避免在容器祖先上使用宽泛的 `:has()` 选择器（曾导致 Chromium 单次敲键触发 5.4 万节点全量重排），改用构建 Markdown token 时打 `data-holds-table` 属性与 sibling 选择器，将按键延迟从 81ms 压回 8ms。
4. **右侧随行工作台（`BrowserView` / `Live Canvas` / `AgentSettingsPanel`）+ 画中画弹窗**：
   - 右栏直接承载嵌入式持久化浏览器、Workflow / 实时画布以及可保持草稿宽度的侧边设置面板；
   - 支持 Electron `WebContentsView` 画中画（`browser-pip`）与独立聊天子窗（`chatWindows`），当主窗口出现遮罩层（Modal Overlay）时主动隐藏原生置顶 BrowserView 防止原生层遮挡 UI 弹窗（`native-browser-page.ts`）；连续 3 次启动崩溃自动弹出独立零依赖诊断恢复窗（`start-recovery-window.ts`）。

### 2. 其他 3 种典型桌面交互模式对比
- **Hermes Desktop / Agent Zero —— 「左对话 + 右侧实时视口（Side-by-side Canvas）」**：右侧并排内嵌工作目录文件浏览器、Markdown 协同编辑器、网页快照或 Linux 桌面 VNC，左侧一句话指令，右侧实时看到文件变动或网页标注。
- **Craft Agents —— 「类 Linear / 邮件客户端三栏（Workspace → Inbox 状态队列 → 对话与 Multi-File Diff 窗口）」**：把会话升级成带生命周期状态的待办对象，天然适应一天并发处理 10+ 项异步杂务的节奏。
- **OpenClaw Mac App / Cherry Studio —— 「全局伴侣召唤 + 轻量浮窗」**：Mac 菜单栏常驻 + `Option-Space` 全局呼出 Quick Chat（OpenClaw），或划词翻译/摘要与独立置顶小窗（Cherry Studio），降低触发 Personal Agent 的启动摩擦。

### 3. BB 宿主边界 vs Concierge 插件内功分工
BB 桌面本身已经原生提供最左侧 App 图标轨（`Sidebar navigation`）、可分栏面板、`Toggle right panel`、`<ThreadChat />`、GenUI、Canvas、Browser Automation、`cua-driver`（Computer Use）。  
因此 Concierge **不需要也不应该再造一套宿主页轨或嵌套 Electron 窗口**；Concierge 真正缺失且该在自身主视图内补全的是：
1. **左-中-右协调的「幕僚长宽屏工作台（Desk Workspace）」**：当桌面宽度 `>= 1024px` 时，打破当前只剩单栏 `max-w-3xl` 对话的单一格局，把右侧拆成可收起/可切换的 **Live Desk 辅助工作区**（展示本助理关联的 Artifacts/Workspace 文件、后台 Worker 进度卡、关联简报与人工待办、数据源快照）。
2. **跨助理任务收件箱（Global Tasks / Needs You）**：不必点进每个助理才能看见谁在等拍板或哪条后台跑偏。
3. **日历排程视图与用量面板**：把 `Routines` 的 Cron 字符串升级成可读排班日历，把 Token / 配额可视化。

---

## 四、维度三：核心能力与功能版图对比矩阵

| 核心能力维度 | OpenBot (Nightly / CopilotKit) | OpenClaw / Hermes / Paperclip | CoPaw / Craft Agents / Agent Zero | Concierge 当前现状与差距判断 |
| :--- | :--- | :--- | :--- | :--- |
| **建助理方式** | Prompt 一句话生成 + 分节预览 | Paperclip Ready-Made Teams | Agent Zero 首句直发 + 导入迁移 | **弱项**：仅模板+多字段表单 Dialog，缺 Prompt 生成与整组招募 |
| **视觉身份与头像** | `bloub` 2.5D 活体呼吸表情 + 上传 + 颜料盘 | OpenClaw 吉祥物 / Paperclip 角色头像 | 静态 Icon / 自定义图像 | **极弱**：纯 Emoji + 纯色圆圈，无生命态与统一家族美学 |
| **多 Agent 协作形态** | `#Channels` 群聊 + 显式派单 + 共享文件夹 | Paperclip 组织架构图 + 目标向上溯源 | LobeHub 4 种拓扑 / CoPaw ACP | **较弱**：后台有 `concierge_ask_agent` 传话但前端无群聊频道，感官仍像单兵 |
| **全局任务收件箱** | 全局 Tasks 页 + `Needs you` 状态队列 | Paperclip 原子任务签出锁 + 看板 | Craft Inbox（Todo/Review/Done） | **弱项**：仅有 `Today` 的审批/HumanTask，缺跨助理 Worker 任务全局看板 |
| **右栏并发画布 / 产物预览** | 右侧嵌入式 Browser + Workflow Canvas | Hermes 右侧文件浏览/网页并排；Paperclip Artifacts 批注 | Agent Zero Linux 桌面 + Markdown 共编 | **缺失**：桌面端 `1440px` 右半边纯空白，仅抽屉式 Sheet |
| **日程与定时自动化** | Calendar 日格点选建任务 + 回合来源标记 | OpenClaw Heartbeat + Cron 推送 | Craft 事件流驱动触发器 | **较弱**：仅 Cron 表达式列表，无日历视图，也无“定时回合徽标” |
| **记忆与自进化能力** | 每 Agent 独立记忆与表格（Native Tables） | Hermes 任务后自动生成/打磨 Skill；FTS5 召回 | CoPaw ReMe 可链接 Markdown 知识库 | **中等**：有 Soul 版本 Diff 与 32 条手工记忆块，缺自动提炼沉淀闭环 |
| **用量与成本护栏** | PageRail 常驻 Usage 环 + 模型切换不丢魂 | Paperclip 公司/员工/项目三级预算停机 | CoPaw Advisor 大小模型协同 | **极弱**：仅每日自主运行次数限制，缺 Token/花费统计与模型预设组 |
| **文件与安全回滚** | `~/Agents/<id>` + `~/Shared` 交换区 | Paperclip Artifacts 存储；CoPaw Tool/File Guard | Agent Zero Time Travel 快照回滚 | **缺失**：暂无文件工作区面板与快照回滚 |
| **Browser / OS 接管** | 内嵌浏览器接管 + `cua-driver` | OpenClaw Nodes 跨设备动作 + Canvas | Agent Zero Browser 元素 Annotate | **未串联**：BB 宿主已有 `browser-automation` 与 `cua-driver`，Concierge 尚未协同串联 |
| **多端与审批体验** | 桌面 + Web + iOS/Android 一致 | OpenClaw 20+ IM + Mac `Option-Space` | AgentOS 带截图二选一审批收据 | **中等**：v2 已打通 Mobile 390px 底栏与 Vaul 抽屉，尚未做 `channel-port` 外接 |

---

## 五、维度四：为什么现在“太普通” + 开源好看头像库深度评测与选型

### A. 为什么 Concierge v2 仍然觉得“太普通”？
从产品体感到界面观感，主要有 5 个结构性原因（不是调一两个 CSS 圆角能解决的）：
1. **人格视觉毫无呼吸感**：每个助理只是一个 Unicode Emoji（🧭）塞进纯色圆形 `AvatarFallback`，静止不动、风格割裂、与系统暗色界面缺乏融合，第一眼就像普通的 Todo 标签或分类文件夹，而不是“活着的私人幕僚”。
2. **空间利用停留在单栏 Chatbot**：在 1440px 宽屏桌面端，切进原生线程后除了顶部 1 行 Header，整个主画面几乎等同于普通 BB 开发者对话窗口；用户看不到助理的工作台文件、正在跑的多个子任务产物、也不好同时拉几位助理进一个专题桌讨论。
3. **建人与排程过度工程化**：新建助理靠填表单，定时任务靠填 Cron 表达式，完全没有 OpenBot“说一句话配好一位队友”或日历点两下定巡检的流畅感。
4. **缺少消费级的“完成感与成长感”**：没有任务收件箱（`Needs you` / `Needs Review`）、没有 Token 账单仪表盘、没有从“每次被你修改/审批拒绝”里自动长出新记忆和技能的成长反馈。
5. **与 BB 强项（Browser / GenUI / Canvas / Cua）各自孤立**：宿主的强武器还没有变成 Concierge 幕僚手里的招牌工具与卡片。

---

### B. 开源好看头像库横向实测对比（基于 npm v2026-12 实时查询与版权审计）

针对 React 18/19 + TypeScript + Vite/Browser 插件环境（无 SolidJS、需严格满足 MIT / CC0 / Apache-2.0 可商用清洁授权），对市面上 7 类主流开源方案实测排查如下：

| 头像库 / 方案 | npm 最新版 & 协议 | 体积 & 技术依赖 | 美学风格与状态动效 | 优点与在 BB 插件中踩坑点评估 |
| :--- | :--- | :--- | :--- | :--- |
| **`open-bot-avatar`** ★ 主推默认方案 | `0.5.2` · **MIT**（作者 Dominik Scholz，周下载 ~7.1 万） | unpacked ~1.3MB（按需只取核心渲染器 + Gallery SVG 路径则极轻）；**零依赖**，原生 Canvas/静态 SVG | **22 种立体萌系小物件角色**（`cat/ghost/mug/rocket/brain/shield/star/lightbulb/sprout/bunny/witch-hat/controller` 等）+ 3 种材质（`flat` / `fluffy` 毛绒 / `glass` 玻璃）+ 任意品牌色 + **6 大 Agent 原生工作态**（`idle / thinking / working / waiting / blocked / done`）与变形眉眼 | **完美契合 Concierge**！同一套家族语言、自带立体光影质感，且原生把 `thinking`（三点跳动）、`working`（彩色光带环绕+扫视）、`waiting`（微斜眯眼等待）、`blocked`（感叹号提醒）、`done`（胜利庆祝环）画活了；还内置 `still` 模式供小尺寸列表使用。无 React 版本冲突（通过 `useEffect + mountAvatar` 30 行即可封装）。 |
| **`@dicebear/core` + `@dicebear/styles`** ★ 主推写实/插画扩充 | `11.2.0` · 核心 **MIT**；69 套风格中 **50 套 CC0 1.0** | core ~14–30KB gz；**仅静态 JSON 按需导入单套 style**，纯离线 SVG，无需外连 API | 最推荐用于“拟人化人物助理”的 4 套 CC0 风格：**`notionists`**（Notion 风手绘黑白简约小人，极具高级编辑感）、**`lorelei`**（清新矢量头像）、**`open-peeps`**（手绘半身人物）、**`thumbs`** / **`gaze`** | 极佳解决“想把某位助理捏成具体小人（如财务顾问/研究员/文案搭档）”的需求；`CC0 1.0` 零版权负担。切记只按需 import `notionists.json` / `lorelei.json` 等单风格（完整 `@dicebear/styles` unpacked 10.5MB，严禁全量打包）。 |
| **`awesome-agent-avatars`** | `0.1.0` · **MIT**（Stitchable AI） | 核心引擎 **24.1KB gz**，无依赖；支持 React | 把 DiceBear (`micah/avataaars/gaze`)、`react-nice-avatar` 或微软 Fluent 3D Emoji 套上 **58 种 Agent 动作状态** + 2.5D 视差鼠标跟随 + 道具配件（戴耳机/捧笔记本/拿终端） | 思路极惊艳，适合把“人物插画风格”也动起来；但 `0.1.0` 较新、社区体量极小（Stars 1），建议作为补充参考或按需借鉴状态机，不直接把核心视觉押注于单个新库，或者仅作为扩展引擎。 |
| **`facehash`** | `0.1.0` · **MIT**（Cossistant，周下载 ~5.1 万） | ~3KB gz（unpacked 98KB），纯 CSS/DOM，支持 Tailwind | 极简线性大眼几何笑脸（带柔光渐变底、鼠标 3D 倾斜、可眨眼 `enableBlink`） | 极轻巧、极具现代 SaaS 科技极客感（类似 Vercel/Linear 风）；注意 package.json 将 `next >= 15` 写进了 `peerDependencies`（尽管源码可独立跑 React），接入插件打包前需确认无 `next` 运行时导入。适合做兜底指纹脸或默认种子头像。 |
| **`boring-avatars`** | `2.0.4` · **MIT**（Stars ~6.5k） | unpacked ~28.7KB，极小纯 React SVG | 6 套抽象几何图案（`marble / beam / pixel / sunset / ring / bauhaus`） | 体积几乎为零、极简高级；适合作为 **群聊频道封面 / 分组徽章 / 工作区项目识别图**，不太适合表现具体助理角色。 |
| **`@norbert_bodziony/bloub`**（OpenBot 同款） | `0.7.0` · **MIT** | `peerDependencies` 锁死 `solid-js ^2.0.0-rc.0` | 13 种软萌无锐角形状（`ghost/jellyfish/octopus/onigiri` 等）+ 毛绒/扁平 | **不建议直接安装**：它是 SolidJS 原生包；但应该直接吸收 OpenBot PR `#3152` / `#10820` 的**两大铁律**：(1) 解耦“形状 × 配色 × 友好默认表情（绝不把生气/崩溃脸当常态）”；(2) 通过 `IntersectionObserver` 在滚出视口或标签页失焦时暂停动画循环，`<=20px` 小图标只渲染静态剪影 glyph。 |
| ⚠️ **版权避坑红线（切勿踩雷）** | — | — | Grok Bot 形象、`@aora-bot/react`（商业限制条款 + 强制 React 19）、`agent-robot-avatar`（保留角色形象权） | OpenProgram 架构文档已明确点名避坑：**不能抄袭闭源或保留角色权的机器人立绘**，否则对公开开源仓库构成侵权风险。 |

### C. Concierge 下一代 `AgentAvatar` 选型定案建议
**最优雅的“双引擎 + 四模式”组合架构（全部 MIT / CC0 清洁可商用、100% 离线本地渲染、零外部 CDN 泄漏风险）：**
1. **默认主推态 —— `kind: "bot"`（基于 `open-bot-avatar` MIT）**：
   - 将所有内置模板角色与新建助理默认切换为极具质感的立体小助手角色（如幕僚长 → `compass`/`shield`/`owl` 风格的 `shield` / `star` / `rocket` / `lightbulb` / `brain` / `mug` / `cat` / `ghost`），支持 `glass`（玻璃磨砂）与 `fluffy`（绒感）材质切换和色板选择。
   - **状态直接打通**：直接绑定 Concierge 已有的 `agent.activity` + `agent.pendingApprovals` + `experimental_useThread` 运行态：
     - `idle` → 微呼吸、偶发眨眼环顾（遵循 `prefers-reduced-motion` 且离屏停止）；
     - `working` + 有思考流 → `thinking`（三点律动）或 `working`（流光环绕）；
     - `waiting` / `pendingApprovals > 0` → `blocked` / `waiting`（抬眼求确认提示）；
     - 任务刚收尾 → 短暂 `done` 庆祝圈。
2. **人物风插画态 —— `kind: "dicebear"`（`notionists` + `lorelei` + `open-peeps`，CC0 1.0）**：
   - 给喜欢“Notion 黑白极简手绘风”或“二次元/矢量人类助理形象”的用户提供无缝切换，且离线通过本地 JSON definition 生成确定性 SVG Data URI。
3. **极简几何 / 图片上传 / 兼容兜底 —— `kind: "facehash"` / `"upload"` (Data URL <= 256KB) / `"emoji"`**：
   - 保留现有 `avatarEmoji` 存量兼容；同时为未来群聊 `#Channels` 配上 `boring-avatars` 抽象徽章或成员拼贴头像。
4. **头像编辑器（Three-Axis Picker，参考 OpenBot PR `#3152`）**：
   - 将弹窗里简陋的 `64px Emoji 输入框` 升级成可点击的**头像工坊浮层**：顶部实时预览动态头像，下分 4 个 Tab（`Q 萌助手` / `手绘人物` / `极简图案` / `上传图片 & Emoji`），Q 萌助手 Tab 下按 **造型网格 × 8 套主题色 × 材质（Flat / Glass / Fluffy）** 自由组合或点击“随机换一款”。

---

## 六、维度五：Concierge v3 差异化跃升路线（哪些必做，哪些可以做得更好）

### 1. 必补的关键短板（决定产品是否告别“普通 Demo 感”）

| 优先级 | 改造模块 | 参考标杆精髓 | 落地形态与预期体验跃升 |
| :---: | :--- | :--- | :--- |
| **P0** | **活体人格头像系统 + 头像工坊** | `open-bot-avatar` + OpenBot PR #3152 + DiceBear `notionists`/`lorelei` | 彻底替换 Emoji 圆圈；头像随 `working/waiting/done/idle` 动起来，新建/抽屉均可三轴捏脸、选材质或传图。 |
| **P0** | **一句话对话建助理 + 幕僚班底预设** | OpenBot `FirstAgentSetup` + Paperclip `Ready-Made Teams` | 点击“新建助理”默认出现“说说你需要什么样的助理”（及一键雇佣“个人效率三人组 / 调研写手搭档”预设包）；填一句话后后台生成 Soul/职责/合适头像并展示可编辑预览卡片；详细参数折叠进“手动配置”。 |
| **P0** | **桌面宽屏右栏「幕僚工作台（Live Desk Pane）」** | Hermes Desktop Side-by-side + Agent Zero Canvas + OpenAgents | 宽屏（`>=1180px`）主聊天不再孤零零居左/居中，而是提供**可一键展开/固定宽度的右侧 Desk 面板**（默认在有产物/后台任务/简报上下文时亮起徽标或自动展开）：包含 **后台任务实时流 / 关联产物与 Workspace 文件预览（Diff/Markdown） / 关联待办与今日简报 / 结构化表格**，真正做到“左聊右盯、产出即看”。 |
| **P1** | **多 Agent 协同群聊频道（`#Channels`）** | OpenBot `#Channels` + `projection_threads` + LobeHub Team 拓扑 | 在侧栏增加 `# 协同频道` 分区，支持创建议题频道（如 `#周报与热点跟踪`、`#旅行攻略筹备`），拉多位助理入群并指定总协调人（Lead），每条派发子任务在频道内生成清晰交接卡与独立执行线程（**不污染各助理私聊**），卡片支持 `Continue / Reassign / Cancel`。 |
| **P1** | **全局 `Tasks / Needs You` 收件箱视图** | OpenBot `TasksPage` + Craft `Todo → In Progress → Needs Review → Done` | 将现有 `Today` 或侧栏扩展出全局任务收件箱：集中展示所有助理正在跑的任务、等待人工拍板/输入/浏览器接管的 `Needs You` 队列、以及最近完成待验收集装箱。 |
| **P1** | **Routines 日历排程视图 + 定时回合标识** | OpenBot `RoutineCalendarCreateCard` + 定时标记 | 为 `Routines` 增加月/周/日可视化排班，点击空白日期直接呼出浮层创建单次或周循环巡检；所有定时触发产生的消息在线程/IM 流带明确“⏰ 定时巡检自动触发”徽章。 |
| **P1** | **Token / 用量与预算看板** | OpenBot Usage Rings + Paperclip Budget Limits | 统计各助理、各模型（DeepSeek / Claude / Codex / Pi / 本地 Ollama 等）的调用频次与消耗趋势，在 `Today` 与侧栏展示配额预警，避免失控消耗或静默撞限。 |

---

### 2. 哪些地方 Concierge 可以比上述开源项目**做得更好**？（发挥 BB 平台独有红利）

1. **零外挂浏览器与 OS 操控闭环（碾压自建 Electron 壳成本）**：
   - OpenBot 和 Agent Zero 为了浏览器接管和桌面操控，不得不自己打包重型 WebContentsView、Docker Linux、Xvfb 或额外下载 `cua-driver`。
   - BB 宿主本身已经内置持久化 `browser-automation`、`cua-driver`（用户授权时）以及全套 `GenUI` 渲染器；Concierge 只需定义标准幕僚工具桥梁（且严守零跨插件探测，通过宿主标准能力/引导呈现），就能让助理在执行任务卡里直接回传 **实时交互式 GenUI 表单/决策矩阵（Decision）**、**带现场截图的二选一审批收据（`Stop / Go ahead`，借鉴 AgentOS 但零额外 App）**，甚至遇到网站要登录时在聊天内引导用户接管完成即续跑。
2. **比 Hermes / LobeHub 更透明安全的「可控自进化闭环」**：
   - 很多自学习 Agent 悄悄修改本地 Skill/Prompt，用户完全不知道性格变了。Concierge 已经拥有完整的 **Soul Revision 版本历史与 `<experimental_Diff>` 绿色增量对照 + 32 块精选记忆治理**；在此之上增加 **“从纠偏中成长（Lesson Proposals）”**：每次用户拒绝某项操作、附带批注或手动修改助理建议后，后台轻量提炼一条候选规则/记忆草案放进 `待确认`，用户一点“吸收进 Soul / 存为长期记忆”并自动产生一个带 Diff 的新版本号——既有 Hermes 的越用越聪明，又 100% 透明可回滚。
3. **“一句话换模型不丢魂 + 场景档位一键切换（Model Presets）”**：
   - 借鉴 OpenBot 的切换保上下文 + Agent Zero 的 Model Presets，在每个助理头部右侧直接放一个轻量档位胶囊（`日常轻量 · DeepSeek` / `深度推理` / `本地隐私`），结合 Concierge 已经打通的无白名单 `resolveDispatchTarget` 与成本守卫 `costGuardedProviders`，切换底层 Provider 后继续在同一隐藏根线程与记忆块上无缝续跑，比大多数绑死单一框架的个人 Agent 更自由。
4. **真正的「开发者工作区零污染」多面体架构**：
   - Agent Desk、Craft Agents、Paperclip、Agent Zero 多是独立大客户端或容器，导致用户要在代码 IDE 和生活助理间反复切应用；而 Concierge 运行在 BB 统一工作台中却严格维持 `visibility: "hidden"` 与侧栏零污染，共享同一套深浅主题、皮肤体系（`bb-ui`）与本地模型账号池——既有独立软件级别的沉浸体验，又免去再维护一套重复模型网关与连接器的负担。

---

## 七、建议的 Concierge v3 实施顺序（供拍板）

1. **Wave 3A（视觉与第一印象焕新）**：接入 `open-bot-avatar` + DiceBear `notionists/lorelei`（CC0）+ 头像工坊（形状×颜色×材质×状态联动）；改造 `新建助理` 为“一句话 Prompt 生成 + 团队预设一键招募”（保留表单折叠为高级模式）。
2. **Wave 3B（桌面宽屏工作台与任务收件箱）**：实装桌面端右栏 `Live Desk Pane`（Worker 实时详情 + 工作区产物/文件/Diff + 关联简报）；升级 `Today` / `Tasks` 为全局 `Needs You + 收件箱状态流`；加入 Routines 日历视图与 Usage 用量概览。
3. **Wave 3C（多 Agent 频道与可控进化闭环）**：上线 `#Channels` 多助理协同频道（`projection_threads` + 交接任务卡）；打通“纠偏提炼 → Soul Diff 候选升级”的成长闭环与带截图审批收据。
