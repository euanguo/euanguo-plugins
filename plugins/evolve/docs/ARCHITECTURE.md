# BB Evolve Plugin (`plugins/evolve`) — 架构与交互设计规范

> **定位声明（Embed & Bridge，而非 Rewrite）**  
> 本插件是上游开源项目 [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow)（基准版本 `v0.8.3`）的 **BB 嵌入式桥接版本（BB Edition）**。  
> 核心原则是 **“完整内置上游仓库能力，通过 BB 插件机制桥接其运行时与存储逻辑，实现 100% 业务仓零侵入”** —— **不重写**上游的记忆存储、混合检索、Wiki、工作流状态机、Closeout 提炼与技能体系，而是在外围构建精准的 BB Bridge（工程识别、Worktree 路由、外置根重定向、生命周期钩子、CodeGraph 外部沙盒）与原生的 `@bb-ui/*` 可视化工作台。

---

## 1. 核心目标与边界约束

### 1.1 五大不可妥协约束

| 维度 | 约束定义 | 实现落点 |
| :--- | :--- | :--- |
| **零侵入业务仓（Zero-Intrusion）** | 禁止向任意业务项目或 Worktree 目录写入/修改/删除任何文件（不创建 `.evolve/`、`.codegraph/`、`wiki/`、`AGENTS.md`、`skills/`、不修改 `.git/info/exclude`、不产生业务仓 Git commit） | 所有上游 `root` 定向至 BB 外置项目库；Runtime Context 通过 BB `configure()` 内存态注入 |
| **内嵌上游内核（Embed, Don't Rewrite）** | 复用上游 `self-evolving-workflow` 的 `./memory`、`./wiki`、`./orchestrator`、`./code`、`.`、`./http` 与 `skills/` 资产 | 仅围绕“外置路径重定向 + BB 生命周期适配 + CodeGraph 外部沙盒 + BB UI”编写薄桥接层 |
| **全 Worktree 自动感知与项目级共享** | 业务项目主仓、BB 托管 worktree、Harbor Feature worktree、以及磁盘手工 `git worktree add` 派生目录均被识别为同一 `projectKey` | Host 侧执行 Git `commonDir` + `remoteUrl` 归一化；同一项目所有 Worktree 共享同一外置 `evolveRoot` |
| **Skill 无侵入自进化（Overlay + Bundled）** | 不往业务仓注入 `skills/`；保持上游技能可按 Git commit 钉扎与回放评估 | 插件内置上游 `skills/`；项目专属演进规则与 Skill 补丁落在外置 `<evolveRoot>` 私有 Git 仓中并合成为 Project Rule Overlays |
| **全套 BB UI + Harbor 工程底座** | 左侧主栏 `navPanel`（带 `experimental_sidebar` 与徽章）+ 线程右侧 `experimental_tab` 一期同步交付 | 引入 `packages/bb-ui` 全套组件（`sync-bb-ui.mjs` 同步），复用 Harbor 浮层协调、实时防抖、语义色调与 RPC 契约机制 |

---

## 2. 上游仓库复用清单 vs BB 桥接层职责切分

上游 [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) 的大多数核心模块天然将存储路径参数化在传入的 `root` 或 `dbPath` 上，这使我们可以**零修改或极薄包装地直接复用其引擎逻辑**：

### 2.1 直接内置复用的上游核心资产

1. **`./memory`（`MemoryStore`、混合检索引擎、`closeout`、`retrospective`）**
   - 直接复用 SQLite `memory.db` / `closeout.db` schema、词法 + FTS + 时间衰减 + 图谱关联（graph-hop）检索、中文分词（`@node-rs/jieba`）与遗忘/强化权重逻辑。
   - **桥接方式**：将构造函数目标路径从 `<businessRepo>/.evolve/memory.db` 重定向到 BB 外置 `<evolveRoot>/.evolve/memory.db`。
2. **`./wiki`（`Wiki`）**
   - 直接复用 `purpose.md`、`schema.md`、`entries/*.md` 编排、索引重建（`rebuildIndex`）、结构校验（`lint`）与上下文切片生成器。
   - **桥接方式**：`new Wiki(evolveRoot)`，自动将全部 Wiki 文件落在 `<evolveRoot>/wiki/`。
3. **`.` & `./orchestrator`（`KnowledgeStore`、`WorkflowStore`、`ContextEnvelope`、`workflow-skills`、`skill-replay`、`skill-learnings`）**
   - 直接复用多层级知识聚合、Topic Session & Workflow Run 状态机、上下文信封打包、`bindWorkflowSkill` Git commit 钉扎与技能回放比较。
   - **桥接方式**：把 `evolveRoot` 初始化为插件托管的外置私有 Git 仓（承载项目级 Overlays 与演进版 Skill），让上游 `WorkflowStore` 与 `bindWorkflowSkill` 面向 `evolveRoot` 执行真实 Git commit 钉扎而不污染业务仓。
4. **`./code`（`CodeGraph` & `@colbymchenry/codegraph`）**
   - 直接复用 AST 符号解析、调用图谱、Impact 影响分析、Dead Code 检出与图谱搜索。
   - **桥接方式**：通过 Host 侧“外置沙盒根 / 存储重定向桥接”（见第 4.4 节）使 `.codegraph/` 与任何 Git exclude 探测仅落在 BB Host 数据目录内，完全隔离业务仓。
5. **上游原生工作流资产（`skills/`、`workflows/index.json`、`agents/`、`rules/AGENTS.md`）**
   - 直接内置上游 `ew-orchestrate`、`ew-knowledge`、`ew-odyssey`、`ew-swarm`、`ew-impeccable`、`ew-prototype`、`ew-skill-design`、`workflow-evolve` 等技能包，通过 BB `manifest.bb.skills` + `bb.agents.configure` 暴露给各 Agent Provider。

### 2.2 BB 插件独占新增的模块（Thin Bridge + UI Workbench）

1. **`Export-First & Capability-Probed Upstream Loader`（`bridge/upstream-loader.ts` + `scripts/sync-upstream.mjs`）**：
   - 优先通过上游 `package.json` 的 `"exports"`（`.`、`./memory`、`./wiki`、`./code`）解析入口并再按能力签名探测可选子模块（`kb`、`closeout`、`workflowRuntime`、`workflowSkills`、`knowledgeLint`）；移除无运行时调用的内部耦合导入，并将能力可用状态透出至 `diagnostics.upstreamCapabilities`，提升上游版本升级兼容度。
2. **`Project & Worktree Identity Resolver`**：基于 BB `Project` / `Environment` + Host Git probe 统一解析 `(projectKey, worktreeKey)`。
3. **`External Evolve Root Manager`**：管理 `<pluginDataDir>/projects/<projectKey>/` 目录初始化、外置 `skills-repo` Git 提交与工作树索引清理。
4. **`BB Lifecycle & Agent Bridge`**：用 `bb.agents.configure`、`bb.agents.registerTool`、`bb.cli.register`、`bb.events.on` 替代上游侵入式的 `installSkills` / `configureMemory` / `AGENTS.md` / IDE hooks 注入。
5. **`Visual Workbench UI`**：使用 `@bb-ui/*` 与 Harbor 基础设施构建左侧 `navPanel`、`experimental_sidebar`、线程右侧 `experimental_tab` 与 `settingsSection`。

---

## 3. 整体分层架构

```mermaid
flowchart TB
  subgraph UI["Frontend Workbench (plugins/evolve/src/app) — @bb-ui/* + Harbor UI Core"]
    Nav["左栏 navPanel + experimental_sidebar + Badge<br/>(Project/Worktree 导航树 · 6 大视图 · Candidate 审批)"]
    Tab["线程右侧 experimental_tab<br/>(实时注入预览 · 快速检索 · 手动记一条 · 立即提炼)"]
    Settings["settingsSection & Command Palette"]
  end

  subgraph Bridge["BB Plugin Bridge (server.ts + host.ts)"]
    IdResolver["Project & Worktree Resolver<br/>(projectId + git commonDir + remoteUrl → projectKey)"]
    SyncCache["ProjectSyncIndexCache<br/>(供 configure() 同步读取)"]
    Hooks["BB Runtime Hooks<br/>(configure · registerTool · cli · events.on)"]
    OverlayGit["External Skills/Overlay Git Mgr"]
    CgSandbox["CodeGraph Host Sandbox Bridge"]
  end

  subgraph Upstream["Embedded Upstream: catlog22/self-evolving-workflow"]
    UMem["./memory (MemoryStore · search · closeout · retrospective)"]
    UWiki["./wiki (Wiki · entries · index · lint)"]
    UOrch["./orchestrator & . (WorkflowStore · KnowledgeStore · skill-replay)"]
    UCode["./code (CodeGraph)"]
    USkills["skills/ · workflows/index.json · rules/AGENTS.md"]
  end

  subgraph Storage["BB External Storage (业务仓 0 文件写入)"]
    EvolveRoot["<pluginDataDir>/projects/<projectKey>/<br/>├── .evolve/ (memory.db · workflow.db · closeout.db · sessions/ · runs/)<br/>├── wiki/ (purpose.md · schema.md · entries/*.md)<br/>├── overlays/rules.md & custom-skills/<br/>└── .git/ (插件私有 Git，专供 Skill commit 钉扎)"]
    PluginMeta["<pluginDataDir>/data.db (全局 projectKey 索引 · 偏好设置 · 捕获队列)"]
    CgData["<hostDataDir>/evolve-codegraph/<projectKey>/<worktreeKey>/<br/>└── .codegraph/ (外部代码图谱库，随 worktree 销毁清理)"]
  end

  UI <-->|"useRpc / useCoalescedRealtime (rpc-contract.ts)"| Bridge
  Bridge --> Upstream
  UMem & UWiki & UOrch --> EvolveRoot
  OverlayGit --> EvolveRoot
  SyncCache --> PluginMeta
  UCode <--> CgSandbox <--> CgData
```

---

## 4. 四大“桥接（Bridge）”核心机制详述

### 4.1 桥接一：Project & Worktree 统一识别、按项目启停与外置 `evolveRoot` 映射

**解决痛点**：用户在主仓库、BB 新建 Worktree、Harbor Feature Worktree 或终端 `git worktree add` 目录之间切换对话时，传统做法每个目录一份独立上下文或往业务目录写 `.evolve/`。本插件在零修改业务仓的前提下让它们**共享同一个 `projectKey` 与外置 `evolveRoot`**。

1. **三层识别优先级（Host 侧同步/缓存解析，借鉴 Harbor `lib/domain/repo-identity.ts`）**：
   - `git rev-parse --git-common-dir` 归一化绝对路径（天然把同一仓库的 main checkout 与任意 `git worktree` 折叠到同一个 `commonDir`）；
   - `git remote get-url origin` 归一化规范远端标识（`github.com/org/repo` 形式），用于跨本地克隆/迁移目录匹配；
   - 回退到 BB `context.project.id` 或规范化根目录路径哈希（支持纯本地非 Git 项目）。
   - 同时计算当前工作目录的 `worktreeKey = sha256(realpath(environment.path))`，标记 `isMainWorktree` 与当前分支名。
2. **外置根目录分发**：
   - 将解析结果写入 `data.db` 的 `project_registry` 表，并分配确定性的外置根目录：
     `evolveRoot = path.join(paths.dataDir, "projects", projectKey)`
   - 上游 `MemoryStore`、`Wiki`、`WorkflowStore`、`KnowledgeStore`、`closeout` 全量接收 `evolveRoot` 作为工程根目录参数。
   - **效果**：业务项目下连 `.evolve` 文件夹名都不会出现；所有 Worktree 读写的是同一个外置记忆库与 Wiki。

### 4.2 桥接二：零侵入运行时上下文注入、工具桥接与 Closeout 捕获

**解决痛点**：上游 CLI 通过 `evolve install` 向业务仓写入 `AGENTS.md` / `.claude/hooks.json` / `skills/`，并通过 IDE hook 在每回合拉起提炼。BB 插件全面用 SDK 生命周期能力“无形接管”；同时支持按项目维度显式启停（`activationMode: "all_except_excluded" | "allowlist"` + `isProjectEnabled()`），未开启项目返回 `{ tools: [], skills: [] }` 且跳过 Closeout 与侧栏展示。

1. **前置条件 —— 同步缓存驱动 `bb.agents.configure`**：
   - BB 的 `contributeInstructions(ctx)` 是**同步回调**（严禁异步 I/O，且单次贡献总长度上限为 **32,768 chars**）。
   - 因此插件维护 `ProjectSyncIndexCache`（内存 `Map<projectKey, SyncSnapshot>`）：每当外置库写入新记忆、Rule Overlay 变更、Topic Session 切换或检测到活跃项目时，立即刷新该项目的同步快照（并持久化摘要到 `data.db`，确保插件重启时 `init` 预热完成）。
   - `configure(ctx)` 在任意线程启动或发送消息时，根据 `ctx.project.id` 与 `ctx.environment.path` **O(1) 同步拼装 Evolve Context Envelope**（严格控在可配置预算如 ≤ 8,000 chars 内）：
     - 当前识别出的 `projectKey`、`worktree` 分支名及 `evolveRoot` 只读状态标记；
     - 已激活的 **Project Rule Overlays**（按优先级排序）；
     - 当前开放 **Topic Session / Run** 摘要与置顶约束（`constraints` / `pitfalls`）；
     - 引导 Agent 在需要深挖时主动调用 `evolve_*` 工具或内置 `ew-*` Skill。
2. **原生 Agent Tools（`bb.agents.registerTool`）与 CLI（`bb.cli.register("evolve", ...)`）**：
   - 将上游核心能力包装为标准结构化工具，供任意 Provider 调用（全部自动定位当前线程的 `evolveRoot` 与 `worktreeKey`，无需 Agent 猜路径）：
     - `evolve_recall`：调用上游 `MemoryStore.search` + `Wiki` 搜索本项目记忆与百科；
     - `evolve_record`：向本项目外置 `MemoryStore` 写入决策/约束/避坑记忆（支持直写或进入待审 Candidate）；
     - `evolve_wiki`：按主题读取/更新/校验外置 `Wiki`（`purpose.md` / `schema.md` / `entries/*`）；
     - `evolve_session`：驱动上游 `WorkflowStore` 创建/推进 `Topic Session` 与 `Workflow Run`；
     - `evolve_code`：通过 CodeGraph 沙盒查询符号定义、引用、Impact 影响面与结构概览；
     - `evolve_closeout`：手动或按需触发当前线程工作收获提炼。
   - 同时注册 `bb evolve ...` CLI 命令，直接透传到内置上游逻辑（方便终端与脚本/子线程复用，注意遵守 32 MiB 输出上限与参数校验）。
3. **无侵入事件捕获 & 按需后台提炼（Closeout）**：
   - 监听 BB 事件总线：
     - `thread.created` / `thread.active`：确保对应 `projectKey` 的外置 `evolveRoot` 初始化并预热 `ProjectSyncIndexCache`；记录线程与 Worktree 绑定。
     - `thread.idle` / `thread.archived`：**两阶段提炼策略**：
       1. **阶段 A（轻量确定性捕获，默认开启）**：快速扫描本轮是否发生代码改动（基于环境 git status / diff 摘要或工具轨迹指纹）、收集线程元数据并写入 `data.db` 的 `capture_queue`，不消耗额外模型 Token；
       2. **阶段 B（按需后台模型提炼，可配置）**：当捕获信号达到阈值（如存在实质代码变更/多轮排错，或用户点击“立即提炼”）时，通过后台非阻塞任务/只读隔离线程（`visibility: "hidden"` 或直接驱动上游 `harvestConversation` / `retrospective`）从对话文本中抽取结构化记忆、Wiki 更新提案与 Rule Overlay 候选，写入外置 `Pending Candidates` 队列等待用户在左栏/右侧面板一键审阅（或按项目配置自动入库高置信度事实）。
     - `experimental_environment.removed`：清理对应 Worktree 的 CodeGraph 外部索引目录，释放磁盘空间。

### 4.3 桥接三：Project Rule Overlays + 外置私有 Git 仓（Skill 自进化闭环）

**解决痛点**：用户希望既保留上游 `ew-*` Skill 生态及 `bindWorkflowSkill`（Git commit 钉扎）与 `workflow-evolve` / `skill-replay` 自我演进闭环，又不许向业务项目写入任何 `skills/` 目录或产生 commit。

1. **双轨 Skill & Rule 架构**：
   - **全局底座 Skills**：上游仓库的 `skills/`（`ew-orchestrate`、`ew-knowledge`、`ew-odyssey`、`ew-swarm`、`ew-skill-design`、`workflow-evolve` 等）作为插件自带技能注册到 `package.json -> bb.skills`，由 BB 分发给线程。
   - **项目规则 Overlay（Project Rule Overlays）**：项目在多次开发与 Closeout 复盘中提炼出的特定规范、架构禁忌、领域词汇与 Skill 行为微调，以声明式规则/补丁片形式存放在外置 `<evolveRoot>/overlays/` 下，通过 `bb.agents.configure` 实时叠加上下文。
2. **外置 `<evolveRoot>` 私有 Git 仓桥接上游 `workflow-skills`**：
   - 初始化 `<evolveRoot>` 时将其建为一个独立的插件私有 Git 仓（`.gitignore` 忽略 `.evolve/*.db*` / `.lock` 等二进制或锁文件），承载 `overlays/`、`wiki/` 与从插件内置镜像过来的项目微调 `skills/`。
   - 通过 `git diff --cached --name-only` 精确检测暂存区变更，并以 `--no-verify -c commit.gpgsign=false -c core.hooksPath=/dev/null` 在 `<evolveRoot>` 内执行私仓提交与 SHA 生成，不受宿主用户全局 GPG/Hooks 影响。
   - 当运行上游 `WorkflowStore` / `bindWorkflowSkill` / `skill-replay` 时，传入 `<evolveRoot>` —— 上游的 Git commit 钉扎、版本回放对比与回滚功能**原封不动生效**，而业务仓的 Git 工作区始终保持干净（`git status` 零感知）。

### 4.4 桥接四：CodeGraph 外部沙盒桥接与原生二进制运行时策略

**解决痛点**：上游 `./code`（`CodeGraph`）底层调用 `@colbymchenry/codegraph`，其默认行为存在两个硬约束：
1. 默认在扫描根目录下生成 `<root>/.codegraph/`，且上游 `src/code.ts` 会调用 `ensureGitLocalExcludes(this.root)` 向 `<root>/.git/info/exclude` 写入条目；
2. `@colbymchenry/codegraph` 将平台原生二进制放在 `optionalDependencies` 中，而 **BB 托管 Git 安装插件时会执行 `npm install --omit=dev --omit=optional --ignore-scripts`**，导致 `optionalDependencies` 不会随 Git 安装自动下载。

**已实测锁定的核心实现**：

1. **宿主侧 Symlink-Forest 沙盒（Zero-Patch 上游源码，已完成端到端实测验证）**：在 `bb.host` 私有数据目录 `<hostDataDir>/sandboxes/<projectKey>/<worktreeKey>/` 下基于工作树文件清单维护轻量级软链接/硬链接文件视图（排除 `.git`、`.codegraph`、`node_modules`），并将 `sandboxRoot` 传给上游 `CodeGraph`。所有 `.codegraph/` SQLite 数据库与本地 git exclude 写入全部隔离在 `sandboxRoot` 内部，实测业务仓 `git status` 与 `.git/info/exclude` 零字节变动。
2. **BB 隔离 Host 工件寻址（`pluginRootHint`）与 `--omit=optional` 运行时恢复**：
   - BB 运行插件 Host 时仅将 `dist/host.js` 拷贝到独立的 `~/.bb/plugin-host-artifacts/evolve/<digest>/` 沙盒目录中运行，默认不含 `vendor/` 与 `node_modules/`。
   - 因此服务端调用 Host RPC（`probeRuntime`、`setupCodegraphRuntime`、`codegraphIndex`、`searchCodegraph`、`neighborsCodegraph` 等）时显式传入 `pluginRootHint`；本机直接复用内置 `vendor/`，远端 Host 或 `--omit=optional` 环境自动回落到 `<hostDataDir>/native-runtime` 并支持一键安装原生包（`@node-rs/jieba`、`@colbymchenry/codegraph`）。
3. **诚实降级**：若当前宿主机尚未就绪 `CodeGraph` 原生二进制，Memory、Wiki、Rule Overlays、Topic Session、Closeout 与 Skills 功能**仍 100% 正常工作**；仅 `evolve_code` 与 CodeGraph 面板提示“待初始化宿主机 CodeGraph 运行时”并提供一键安装指引，绝不静默伪造结果。

---

## 5. 前端 UI 组件机制：借鉴 Harbor + 完整引入 `@bb-ui/*`

### 5.1 `@bb-ui/*` 全量组件集成机制

完全沿用 `euanguo-plugins` 仓库既定的组件共享流水线，不在 `plugins/evolve` 内重复造基础组件轮子：

1. **声明与同步**：在 `plugins/evolve/bb-ui.json` 声明引入全套 BB UI 组件库（覆盖布局、表单、表格、数据展示、导航、浮层、Toast/Dialog 等来自 `packages/bb-ui` 的完整组件清单），执行：
   ```sh
   node scripts/sync-bb-ui.mjs --sync-plugins
   ```
   自动将组件及闭包依赖同步至 `plugins/evolve/bb-ui/`；CI 与开发提交前必须通过 `node scripts/sync-bb-ui.mjs --check`（0 drift）。
2. **构建依赖隔离**：在 `plugins/evolve/package.json` 中与 `plugins/harbor` 保持一致的依赖分界：
   - 宿主已 shim 的包（如 `react`、`react-dom`、`@get-bb/plugin-sdk`）保留在 `devDependencies`；
   - `bb-ui` 自身依赖（如 `lucide-react`、`clsx`、`tailwind-merge`、`class-variance-authority` 等 Radix / UI 辅助库）放进 `dependencies`，确保独立 Vite 构建零缺失。

### 5.2 复用 Harbor 检验过的 5 项插件前端工程模式

1. **Browser-Safe RPC 契约分离（`lib/schemas/rpc-contract.ts`）**：
   - 定义全部前后端 RPC 方法名、入参与返回 DTO（`defineRpcContract`），前端只 `import type`，绝不引入 `node:*`、SQLite 或上游服务端包到 Vite bundle 中。
2. **浮层作用域与 Z-Index 防串层（Portal & Overlay Coordinator）**：
   - 复用 Harbor 的 `portal-scope.ts`、`overlay-layers.ts`、`overlay-coordinator.ts` 模式，为本插件所有 Popover / Modal / Dropdown 附加 `[data-bb-plugin="evolve"]` 属性与统一 z-index 阶梯，避免与 BB 主界面或其他插件弹窗冲突或穿透关闭。
3. **语义色调 CSS 与宿主变量（`semantic-tones.css`）**：
   - 使用 `light-dark(...)` 与 BB 宿主提供的 CSS variables（`--foreground`、`--muted-foreground`、`--border`、`--primary`、`--card` 等），原生自适应亮暗主题，不使用硬编码色值。
4. **防抖实时刷新 + 断连重试 Hooks**：
   - 复用 `useCoalescedRealtime`：对高频事件（如后台 Closeout 批量入库、CodeGraph 增量构建进度、Wiki 索引重建）做渲染帧/窗口期合并防抖（coalescing），避免列表闪烁；
   - 复用 `useRetryingRead`：应对插件热重载或 Host 重连瞬间的短暂 RPC 失败。
5. **左侧栏几何规范与宿主交互组件**：
   - 对齐 BB 左侧栏紧凑几何尺寸，并与宿主提供的 `Markdown`、`experimental_SourceCode`、`experimental_Diff`、`experimental_FileLink` 深度组合渲染 Wiki、代码片段、Rule Overlay Diff 与文件直达跳转。

---

## 6. 交互逻辑与界面布局设计

### 6.1 全局心智模型：“项目感知 → 自动装配 → 沉淀审阅 → 规则演进”

```mermaid
flowchart LR
  A["用户在业务项目/任意 Worktree 开启对话"] --> B["自动识别 projectKey & worktreeKey<br/>(0 文件写入业务仓)"]
  B --> C["实时注入上下文<br/>(Project Rule Overlays + 相关记忆/Wiki + 开放 Session)"]
  C --> D["右侧 Tab 可随时查看当前注入了什么 / 手动查写记忆与图谱"]
  A --> E["对话 idle / archived"]
  E --> F["轻量确定性捕获 → 按需后台 Closeout 提炼"]
  F --> G["左栏徽章 +1<br/>进入 Pending Candidates 待审队列"]
  G -->|Approve| H["写入外置 Memory / Wiki"]
  G -->|Promote| I["升级为 Project Rule Overlay 或外置私有 Git 定制 Skill<br/>并即时刷新下一轮注入"]
```

### 6.2 入口 A：BB 左侧导航工作台（`navPanel` + `experimental_sidebar` + `experimental_useBadge`）

1. **左栏图标与待审徽章**：
   - 在 BB 主导航条注册 **Evolve** 入口；
   - `experimental_useBadge` 动态显示当前全库或聚焦项目的 `待审候选（Pending Candidates）+ 失败提炼提醒` 数量（无待办时不显示干扰红点）。
2. **`experimental_sidebar`（项目演化树侧边栏）**：
   - 顶部工具栏：搜索项目/关键词过滤框 + “仅看当前活跃项目”开关 + 一键触发全项目校验按钮。
   - **项目导航树**（支持按最近活跃 / Harbor 分组组织）：
     - 第一层：**已识别 BB 项目**（显示项目名、外置库健康徽标、待审数角标、记忆/Wiki/Rules 计数）；
     - 第二层（展开项目）：
       - **工作树分组（Worktrees）**：列出关联的主仓 + 所有 BB/Harbor/磁盘手工 Worktree（标识分支名、活跃线程数、CodeGraph 索引状态）；
       - **功能区快捷导航**：`总览 Overview` · `记忆与待审 Memory` · `外置 Wiki` · `规则与技能 Rules & Skills` · `工作流会话 Sessions` · `代码图谱 CodeGraph`。
   - 支持 **Context Menu / 操作项**：打开该项目的 BB Thread、重建外置 Wiki 索引、刷新/清理已移除 Worktree 的外部 CodeGraph 缓存、导出外置库备份。
3. **主工作区（右侧内容面板，6 个清晰子视图）**：
   - **Overview（演化总览）**：
     - 顶部 KPI Row：外置记忆总数、Wiki 条目数、激活 Rule Overlays 数、待审 Candidate 数、CodeGraph 已索引 Worktree 数；
     - **实时 Worktree 感知矩阵**：直观展示哪些工作树当前被识别并共享同一外置 `evolveRoot`，验证“业务仓零改动”状态；
     - **待处理优先队列**：高亮显示最新自动提炼出的 Candidate，支持直接点击 Approve / Reject / Promote。
   - **Memory & Candidates（记忆库与 Closeout 审阅队列）**：
     - 上半部 **Pending Candidates 审阅流**：展示来源线程链接、抽取依据摘要、推荐分类（`constraint` / `decision` / `pitfall` / `fact` / `preference`）、推荐去向，提供 **Approve（入库记忆） / Promote to Rule Overlay（升格为强约束） / Promote to Wiki / Edit / Reject** 按钮；
     - 下半部 **记忆浏览器**：直接调用上游 `MemoryStore.search` 执行关键词 + 语义关联混合检索，支持按 kind、置信度、命中次数排序、手动新增、修订或遗忘/归档。
   - **Wiki（外置知识百科）**：
     - 左侧显示 `purpose.md`、`schema.md` 及 `entries/` 目录树；
     - 右侧使用 BB `Markdown` 渲染内容与关联引文，显示条目关联的来源线程与最近更新时间戳，提供 **触发增量整理 / 重建索引 / 运行 Lint 校验** 按钮。
   - **Rules & Skills（Project Rule Overlays & 内置 Evolve Skills）**：
     - **Project Rule Overlays 编辑器**：查看、排序、启停、编辑本项目的外置约束规则，并提供 **Effective Injection Preview** 面板（精确显示当前下发给 Agent `configure()` 的最终文本与字符占用预算）；
     - **Bundled Evolve Skills & 外置私有 Git 仓**：展示插件内置上游 `ew-*` Skills 列表，以及本项目的外置 `skills-repo` Git Commit 历史、版本号钉扎状态与 `skill-replay` 演进回放对比。
   - **Sessions & Runs（主题工作流会话）**：
     - 直接读取上游 `WorkflowStore` 展示所有 `Topic Session`（Open / Paused / Done）及其下挂载的 `Workflow Run` 步骤、绑定 Skill Commit、关联的多个 BB 线程链接（可跨 Worktree 接力同一 Topic）。
   - **CodeGraph（外部代码图谱控制台）**：
     - 选择项目下任一 Worktree 查看图谱构建进度、宿主机二进制/沙盒健康状态；
     - 提供 **增量索引 / 全量重建 / 清理沙盒** 按钮，以及交互式 **Symbol Search / Impact 影响面分析 / Dead Code** 检查器。

### 6.3 入口 B：线程右侧 Tab 面板（`experimental_tab` — 对话陪伴视窗）

用户无需切换离开正在编码的线程，打开右侧 **Evolve** Tab 即可获得完整透明性：

1. **识别状态头（Context Identity Bar）**：
   - 显示当前线程所属 `Project`、`Worktree（分支与路径别名）` 以及映射到的外置 `evolveRoot`（明确标识 `Zero-Intrusion Active`）。
2. **本线程注入快照（What Agent Sees）**：
   - 可折叠展示本回合通过 `bb.agents.configure` 注入给模型的 **Project Rule Overlays + 命中的记忆 + 开放 Topic Session** 精确内容，帮助用户随时排查“为什么 Agent 知道或没遵守某条规则”。
3. **随手查与随手记（Quick Recall & Capture）**：
   - 快捷检索框同时查询本项目 `Memory + Wiki + CodeGraph`；结果卡片支持 **一键插入到当前对话框（`useComposer`）** 或定位到文件行号（`experimental_FileLink`）；
   - 轻量快速记录表单（选 Kind + 输入一行内容 → 立刻入库外置 `MemoryStore` 并刷新当前缓存）。
4. **线程 Closeout & 关联开关**：
   - 展示当前线程绑定的 Topic Session、本轮已被确定性捕获到的改动摘要；
   - 提供 **“立即提炼本线程记忆（Closeout Now）”** 按钮（直接查看本次产出的 Candidate 并就地 Approve）。

### 6.4 入口 C：轻量辅助融合位

- **`experimental_threadContextCardRow`**：在线程概览卡片内精简显示 `Evolve: <project> · <N> rules · <M> pending`，点击直接打开对应线程 Tab 或左栏面板；
- **`commandPaletteAction`**：提供 `Evolve: Quick Recall`、`Evolve: Record Constraint`、`Evolve: Closeout Current Thread` 快捷命令；
- **`settingsSection` & `sidebarFooterAction`**：全局配置：
  - Closeout 模式选择（仅轻量确定性捕获 / 达阈值自动后台提炼 / 每次 idle 自动提炼），确定性规则过滤纯疑问句且按项目去重（已忽略或已入库内容不再重复触发）；
  - 通过 `experimental_useProviders()` + `useSdk().providers.models()` 级联下拉直接选择 BB 支持的 **供应商（Provider）/ 模型（Model）/ 思考强度（Reasoning Level）**，并在派发隐藏 Closeout 线程时透传 `reasoningLevel`；
  - `configure()` 注入字符上限设置（始终安全小于 SDK 32,768 字符上限）；
  - 上游能力探测矩阵与宿主机 `CodeGraph` 运行时诊断（含一键安装与工作台快捷跳转）；
  - 按项目启停配置（`ProjectActivationManager`：`all_except_excluded` / `allowlist`、单项目开关、批量全开/全闭）；
  - 左下角 `sidebarFooterAction` 使用专属 `experimental_icons` 注册图标 `"evolve-mark"`，避免与宿主或 Harbor 的齿轮图标碰撞。

### 6.5 桌面与移动端响应式渲染及原生 BB 组件规范

- **移动端与桌面端自适应 + 原生 BB 基础组件**：
  - `EvolveWorkbenchPage` 外层采用 `h-full min-h-0 w-full overflow-y-auto overflow-x-hidden`，顶部提供 `@bb-ui/select` 项目切换与 `开启项目 (X/Y)` 弹窗，桌面端展示 `<Table>`、移动端（`< md`）自动切换卡片视图消除横向溢出；
  - `MemoryView` 待审队列支持单条编辑审批以及 `ConfirmDeleteDialog` 二次确认的“全部忽略”批量清理；
  - 全部文本/代码/确认弹窗复用 `@get-bb/plugin-sdk/app` 的 `Markdown`、`experimental_SourceCode`、`experimental_DetailRow`、`experimental_ProviderIcon` 与 `@bb-ui/*`（`ConfirmDeleteDialog`、`SettingsSection`、`Select`、`Switch`、`Alert`、`Button`），禁用手写 `<pre>` 与裸 `<button>`；
  - 通过 `app.experimental_icons.register({ name: "evolve-mark", component: EvolveMarkGlyph })` 统一宿主机槽位与侧栏图标标识，并支持在 [`project-activation-manager.tsx`](../components/settings/project-activation-manager.tsx) / 设置页 / CLI (`bb evolve enable|disable`) 按项目开关 Evolve。

---

## 7. 插件实际目录结构（`plugins/evolve/`）

```text
plugins/evolve/
├── package.json                  # 插件 manifest (bb.server/app/host/skills/cli) & 依赖隔离定义
├── tsconfig.json
├── tsconfig.source-strict.json   # 插件源码严格类型检查（排除上游生成 @bb-ui）
├── biome.json
├── bb-ui.json                    # packages/bb-ui 全量同步清单 (70 项闭包)
├── AGENTS.md                     # 本插件工程规则与文档同步约束
├── README.md / PLUGIN_OVERVIEW.md
├── docs/
│   └── ARCHITECTURE.md           # 本文档（唯一架构设计真相源）
├── vendor/
│   ├── UPSTREAM.json             # 锁定上游 commit 与版本号
│   └── self-evolving-workflow/   # 内置上游仓库快照（dist/、skills/、agents/、rules/、workflows/）
├── skills/
│   └── evolve/SKILL.md           # BB 零侵入桥接总览 Skill
├── bb-ui/                        # 由 scripts/sync-bb-ui.mjs 自动生成维护（禁止手改）
├── server.ts                     # BB 服务端入口（settings, storage, events, cli, agents, rpc）
├── host.ts                       # BB Host 侧入口（Git worktree probe, symlink sandbox, CodeGraph）
├── app.tsx                       # 前端入口（navPanel + experimental_sidebar + experimental_tab + settings）
├── host/
│   ├── contract.ts               # Server <-> Host RPC & Signal 契约
│   ├── workspace-facts.ts        # Git commonDir / remoteUrl / worktree 列表探测
│   └── codegraph-sandbox.ts      # Symlink-Forest 外部沙盒映射与 CodeGraph 运行时加载/安装
├── bridge/
│   ├── upstream-loader.ts        # Export-First 上游加载、可选能力探测与 native-runtime 叠加
│   ├── external-root.ts          # <evolveRoot> 初始化与私有 Git（wiki/overlays/skills）提交管理
│   ├── overlay-manager.ts        # Rule Overlays CRUD 与 Bundled/Upstream Skills 枚举
│   ├── sync-index-cache.ts       # ProjectSyncIndexCache（O(1) 同步上下文快照缓存）
│   ├── runtime-context.ts        # Context Envelope 拼装 & 字符预算裁剪
│   └── closeout-pipeline.ts      # 轻量确定性捕获(去重/过滤纯疑问) + 按需模型+Reasoning提炼 + Candidate晋升
├── scripts/
│   └── sync-upstream.mjs         # 上游版本兼容自检与增量同步辅助脚本
├── server/
│   ├── db.ts                     # SQLite migrations & repository CRUD（projects/worktrees/candidates/captures/bindings）
│   ├── contract.ts               # Browser-safe 前后端 RPC 契约
│   ├── evolve-service.ts         # 核心业务协调服务（含项目识别合并、过期空行清理、Worktree 生命周期）
│   └── tools-and-cli.ts          # 6 个 evolve_* Agent Tools 与 bb evolve CLI 注册
├── lib/
│   ├── realtime-channels.ts
│   ├── domain/
│   │   ├── project-activation.ts # 按项目启停策略 (all_except_excluded / allowlist)
│   │   └── project-identity.ts   # git-remote / git-common-dir 规范化与纯 CJK ASCII Slug 回退
│   ├── schemas/
│   │   ├── evolve.ts
│   │   └── rpc-contract.ts
│   └── ui/
│       ├── realtime-coalesce.ts
│       └── subpath.ts
├── hooks/
│   ├── use-coalesced-realtime.ts
│   ├── use-retrying-read.ts
│   └── use-evolve-data.ts
├── components/
│   ├── sidebar/evolve-sidebar.tsx
│   ├── workbench/
│   │   ├── evolve-workbench-page.tsx
│   │   ├── overview-view.tsx
│   │   ├── memory-view.tsx
│   │   ├── wiki-view.tsx
│   │   ├── rules-skills-view.tsx
│   │   ├── sessions-view.tsx
│   │   └── codegraph-view.tsx
│   ├── thread-tab/
│   │   ├── tab-ref.ts
│   │   └── evolve-thread-tab.tsx
│   ├── thread-context/evolve-context-card-row.tsx
│   ├── settings/
│   │   ├── evolve-settings.tsx
│   │   └── project-activation-manager.tsx
│   └── ui/
│       ├── evolve-icon.tsx       # 专用 Evolve 矢量标志（evolve-mark，避开通用 Gear 碰撞）
│       └── semantic-tones.css
└── test/                         # 自动化单测与零侵入集成测试（通过 npm run check 校验）
    ├── project-activation.test.ts
    ├── project-identity.test.ts
    ├── external-bridge.test.ts
    ├── codegraph-sandbox.test.ts
    └── ui-subpath-coalesce.test.ts
```

---

## 8. 分阶段落地路线图（M1–M4，已全部完成并自循环验收）

- **M1（已完成）**：内置 `self-evolving-workflow@0.8.3`、`bb-ui.json` 70 项组件全量同步、`project-identity`（Git remote / commonDir 归一、纯 CJK ASCII Slug 回退与跨宿主 Worktree 折叠）、`data.db` 与 `<evolveRoot>` 私有 Git 外置库搭建。
- **M2（已完成）**：`ProjectSyncIndexCache` + `bb.agents.configure` 零侵入上下文注入（含真实分支解析）、6 个 `evolve_*` 工具与 `bb evolve` CLI、两阶段 Closeout 捕获与提炼管线、Rule Overlays + 私有 Git Skill 钉扎、Host Symlink-Forest CodeGraph 沙盒（含 `pluginRootHint` 隔离工件定位与 `--omit=optional` 运行时恢复）。
- **M3（已完成）**：左栏 `navPanel` + `experimental_sidebar` + 待审徽章、6 大桌面/移动端自适应工作台视图、线程右侧 `experimental_tab`、上下文卡片行、Command Palette 与 Settings 面板全部交付并实测截图验收。
- **M4（已完成）**：零侵入红线测试、上游桥接测试、`@bb-ui/*` 0 漂移校验、`scripts/check-sanitization.mjs` 脱敏门禁、以及真机 BB 桌面端 + CLI RPC + 日志零报错自循环验收全部通过。

---

## 9. 架构同步与迭代守则

1. 每当修改以下任一层面时，**必须在同一变更内同步更新本文档**（由 [`plugins/evolve/AGENTS.md`](../AGENTS.md) 强制约束）：
   - 上游 `self-evolving-workflow` 嵌入版本或桥接 API 契约；
   - `projectKey` / `worktreeKey` 识别规则或外置 `evolveRoot` 目录结构；
   - `bb.agents.configure` 注入结构、`evolve_*` 工具签名或 `bb evolve` CLI 子命令；
   - Closeout 提炼策略、Rule Overlay 合成机制或 CodeGraph 沙盒策略；
   - `rpc-contract.ts` 接口、左栏/右侧面板交互流程或 `@bb-ui/*` 引入方式。
2. 文档严禁使用任何真实本机用户名、私有仓库名或公司内部域名（遵守仓库根 [`AGENTS.md`](../../../AGENTS.md) 脱敏规范）。
