# BB Evolve Plugin (`plugins/evolve`) — 架构与交互设计规范

> **定位声明（Embed & Bridge，而非 Rewrite）**  
> 本插件是上游开源项目 [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow)（基准版本 `v0.14.0`）的 **BB 嵌入式桥接版本（BB Edition）**。  
> 核心原则是 **“完整内置上游仓库能力，通过 BB 插件机制桥接其运行时与存储逻辑，实现 100% 业务仓零侵入”** —— **不重写**上游的记忆存储、混合检索、Wiki、工作流状态机、Closeout 提炼与技能体系，而是在外围构建精准的 BB Bridge（工程识别、Worktree 路由、外置根重定向、生命周期钩子、CodeGraph 外部沙盒）与原生的 `@bb-ui/*` 可视化工作台。

---

## 1. 核心目标与边界约束

### 1.1 五大不可妥协约束

| 维度 | 约束定义 | 实现落点 |
| :--- | :--- | :--- |
| **零侵入业务仓（Zero-Intrusion）** | 禁止向任意业务项目或 Worktree 目录写入/修改/删除任何文件（不创建 `.evolve/`、`.codegraph/`、`wiki/`、`AGENTS.md`、`skills/`、不修改 `.git/info/exclude`、不产生业务仓 Git commit） | 所有上游 `root` 定向至 BB 外置项目库；Runtime Context 通过 BB `configure()` 内存态注入 |
| **内嵌上游内核（Embed, Don't Rewrite）** | 复用上游 `self-evolving-workflow` 的 `./memory`、`./wiki`、`./orchestrator`、`./code`、`.`、`./http` 与 `skills/` 资产 | 仅围绕“外置路径重定向 + BB 生命周期适配 + CodeGraph 外部沙盒 + BB UI”编写薄桥接层 |
| **全 Worktree 与多仓拓扑感知** | 主仓、BB/磁盘 Worktree 共享同一 `projectKey`；非 Git 多仓工作区与容器子目录按纯文件系统物理拓扑独立识别并自动联邦成员仓，绝不串台 | Host 侧只读扫描 `.git` 与 `depth=1` 子仓拓扑（最多 12 仓防误伤大目录）；单仓按 `commonDir` + `remoteUrl` 归一，多仓按 `dir:<realPath>` 隔离并关联成员仓 |
| **Skill 无侵入自进化（Overlay + Bundled）** | 不往业务仓注入 `skills/`；保持上游技能可按 Git commit 钉扎与回放评估 | 插件内置上游 `skills/`；项目专属演进规则与 Skill 补丁落在外置 `<evolveRoot>` 私有 Git 仓中并合成为 Project Rule Overlays |
| **全套 BB UI + Harbor 工程底座** | 左侧主栏 `navPanel`（带 `experimental_sidebar` 与徽章）+ 线程右侧 `experimental_tab` 一期同步交付 | 引入 `packages/bb-ui` 全套组件（`sync-bb-ui.mjs` 同步），复用 Harbor 浮层协调、实时防抖、语义色调与 RPC 契约机制 |

---

## 2. 上游仓库复用清单 vs BB 桥接层职责切分

上游 [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) 的大多数核心模块天然将存储路径参数化在传入的 `root` 或 `dbPath` 上，这使我们可以**零修改或极薄包装地直接复用其引擎逻辑**：

### 2.1 直接内置复用的上游核心资产

1. **`./memory` & `memory-consolidate`（`MemoryStore`、四层分层检索、`classifyMemoryDynamic`、`consolidateMemories`、`maybeAutoConsolidate`、`closeout`）**
   - 直接复用 SQLite `memory.db` / `closeout.db` schema、词法 + FTS + 时间衰减 + 图谱关联检索、中文分词（`@node-rs/jieba`），以及 `v0.12.0 + PR #6` 的四层记忆生命周期（`hot` / `warm` / `fuzzy` / `deep`）、动态主题聚类（`topic` / `tags` / `listTopics()`）、双模式事务聚类整理（`commitFuzzyConsolidation` 乐观并发守卫 + `creation_token`）与阅读/反馈自动晋升机制（`get(..., { trackUsage: true })` / `recordFeedback`）。
   - **桥接方式**：将构造函数目标路径从 `<businessRepo>/.evolve/memory.db` 重定向到 BB 外置 `<evolveRoot>/.evolve/memory.db`，并通过 `lib/domain/memory-helpers.ts` 严格分页读取突破上游单页 `limit <= 100` 限制。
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
   - 直接内置上游 `ew-orchestrate`、`ew-knowledge`、`ew-knowledge-curate`、`ew-odyssey`、`ew-swarm`、`ew-impeccable`、`ew-prototype`（v0.2.0 双轨原型枢纽）、`ew-skill-design`、`workflow-evolve` 等技能包，通过 BB `manifest.bb.skills` + `bb.agents.configure` 暴露给各 Agent Provider。
6. **上游 `v0.10.0 → v0.12.0 + PR #6` 知识治理、血缘遥测与增量导出引擎（`knowledge-telemetry`、`knowledge-export`、`wiki-change`、`closeout` L1 批量对比）**
   - 直接复用上游 `.evolve/telemetry.db` 查询热点/零命中盲区统计、全生命周期血缘（含 `consolidates`、`consolidated_into`、`promotes_tier`）、冲突台账裁决（`listConflicts` / `resolveConflictById` / `syncLintConflicts`）、基线 SHA-256 校验的受治理 Wiki 变更提案（`proposeWikiChange` / `applyWikiChange` / `listWikiChanges`）、Closeout 批量 Wiki 对比（`batchCompare`）以及可扩展增量导出（`buildKnowledgeExportBundle` / `runKnowledgeExport`，所有正式导出文件强制落在 `<evolveRoot>/exports/` 绝不写入业务仓）。

### 2.2 BB 插件独占新增的模块（Thin Bridge + UI Workbench）

1. **`Export-First & Capability-Probed Upstream Loader`（`bridge/upstream-loader.ts` + `scripts/sync-upstream.mjs`）**：
   - 优先通过上游 `package.json` 的 `"exports"`（`.`、`./memory`、`./wiki`、`./code`）解析入口并再按能力签名探测可选子模块（`memoryConsolidate`、`kb`、`closeout`、`workflowRuntime`、`workflowSkills`、`knowledgeLint`、`knowledgeTelemetry`、`knowledgeExport`、`wikiChange`）；自动过滤上游独立 MCP Server 专属依赖（`@modelcontextprotocol/*`、`zod`）并将能力可用状态透出至 `diagnostics.upstreamCapabilities`，提升上游版本升级兼容度。
2. **`Project & Worktree Identity Resolver`**：基于 BB `Project` / `Environment` + Host Git probe 统一解析 `(projectKey, worktreeKey)`。
3. **`External Evolve Root Manager`**：管理默认 `<pluginDataDir>/projects/<projectKey>/` 与**按项目自定义外置存储目录（`custom_evolve_root`）**：提供零侵入路径边界校验（`validateCustomExternalRoot` 拦截业务仓/Worktree/未受管 Git 仓/根目录/家目录）、安全拷贝迁移或原地挂载已有外部库（`migrateExternalRootContents`），以及 6 槽位占用全景巡检（`inspectProjectExternalStorage`）。
4. **`BB Lifecycle & Agent Bridge`**：用 `bb.agents.configure`、`bb.agents.registerTool`、`bb.cli.register`、`bb.events.on` 替代上游侵入式的 `installSkills` / `configureMemory` / `AGENTS.md` / IDE hooks 注入。
5. **`Visual Workbench UI`**：使用 `@bb-ui/*` 与 Harbor 基础设施构建左侧 `navPanel`、`experimental_sidebar`、线程右侧 `experimental_tab` 与 `settingsSection`。

---

## 3. 整体分层架构

```mermaid
flowchart TB
  subgraph UI["Frontend Workbench (plugins/evolve/src/app) — @bb-ui/* + Harbor UI Core"]
    Nav["左栏 navPanel + experimental_sidebar + Badge<br/>(全局待审直达 · 项目/多仓精简切换 · 7 大工作台视图)"]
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
    EvolveRoot["<pluginDataDir>/projects/<projectKey>/ (或按项目自定义外置目录 customEvolveRoot)<br/>├── .evolve/ (memory.db · telemetry · workflow.db · closeout.db · sessions/ · runs/)<br/>├── wiki/ (purpose.md · schema.md · entries/*.md)<br/>├── overlays/rules.md & custom-skills/<br/>├── exports/ (安全增量导出)<br/>└── .git/ (插件私有 Git，专供 Skill commit 钉扎)"]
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

### 4.1 桥接一：纯拓扑工作区识别、按项目/继承启停与外置 `evolveRoot` 映射

**解决痛点**：在单仓多 Worktree 与多仓组合工作区/容器目录场景下，既要让同一仓库的所有 Worktree 自动共享同一 `projectKey` 与外置库，又要避免不同的非 Git 工作区或容器子目录互相坍缩串台——同时**不耦合任何第三方多仓插件的私有格式**。

1. **三类通用物理拓扑 + BB Personal 空间折叠（Host 纯文件系统探测 + `project-identity.ts`）**：
   - **BB `Personal` 沙盒折叠**：当 `project.kind === "personal"` 或 `environment.workspaceProvisionType === "personal"` 时，无条件折叠为唯一的 `bb-project` 身份（`topology = "plain-directory"`、`normalizedRemote = null`），忽略每个 `thr_*` 沙盒目录的路径差异，也不向下扫描或建成员仓；`syncBbProjects()` 过滤 `destroyed` / `teardown` / `removed` 环境并自动清理空的 legacy `thr_*` 噪声行。
   - **`single-repo`**：自身或祖先目录含 `.git`。按 `git-remote` → `git-common-dir` 归一化生成 `projectKey`，绝不向下扫描子目录（保护 monorepo 与 submodule）。
   - **`composite-workspace`**：自身及祖先不含 `.git`，且 `depth = 1` 直接子目录/软链包含 `1..12` 个 Git 仓（超过 `MAX_COMPOSITE_CHILD_REPOS = 12` 自动降级为 `plain-directory`，防止打开大根目录上下文爆炸）。工作区本身按 `dir:<realPath>` 独立建库，同时把每个成员子仓注册为标准 `single-repo` 并写入 `evolve_workspace_members`（保留用户手动覆盖的 `role_override`：`primary | reference | muted`；默认实体子目录 `dir` 为 `primary`，软链 `symlink` 为 `reference`）。其中未正式注册为 BB Project 的纯磁盘子仓标记 **`is_implicit_member = 1`**：参与联邦 Recall / CodeGraph / 多仓总览下钻并直接跟随父工作区启停状态，但从顶层项目列表、统计计数与设置面板中隐藏；若用户后续将其加入 BB Project 则自动升级为 `0`。
   - **`plain-directory`**：已确认非 Git 且无有效组合子仓的目录，优先按 `dir:<realPath>` 隔离；仅当 Host 离线且非容器子路径时，才慎重使用唯一 `bb-project` 兜底（同时 `syncBbProjects` 自动清理已被独立子目录替代的空 `bb-project` 容器壳与失联孤立隐式子仓）。
2. **外置根目录与继承式启停**：
   - 将解析结果写入 `data.db` 的 `evolve_projects`、`evolve_worktrees`（含独立 `alias` 列严格承载 BB `environment.name`，与真实 `branch` 分离存储；调用 `upsertWorktree` 未显式传入 `alias` 时自动保留既有别名）与 `evolve_workspace_members` 表，并分配外置根目录 `<storageRoot>/projects/<projectKey>`。
   - **BB 原生 Worktree 别名同步与并显（v0.4.1）**：在 `syncBbProjects`、`getProjectDetail`（3s 节流 `syncWorktreeAliasesFromBb`）、`getDashboard`（5s 节流）、`bb.agents.configure`（异步微任务与 `patchWorktreeMetadata` 缓存追平）、`handleThreadStart`、`handleThreadIdleOrArchived` 与 `getThreadContextSnapshot` 全链路分离读取 `env.name`（别名）与 `env.branchName`（真实 Git 分支），不再覆写 `branch`；前端侧栏胶囊与过滤检索（`matchesWorktreeFilter`）、总览 `Worktree / 分支` 表格、CodeGraph 选择器、线程右侧面板及动态运行时 `Active Worktree` 注入行统一通过 [`lib/ui/format.ts`](../lib/ui/format.ts) `formatWorktreeLabel` 格式化为 `别名 · 分支`（同名自动去重）。
   - **继承启停（`resolveProjectActivation`）**：优先级为 `explicit-disabled` > `explicit-enabled` > `inherited-member`（多仓工作区任一非 `muted` 且显式注册的成员仓开启即自动激活；`is_implicit_member` 不参与反向拉起，而是跟随父工作区开关） > `default-mode`。
   - 软链成员仓的 `member_worktree_key` 直接对齐其真实路径 `deterministicHex64(realPath)`，从而零重复复用源仓库已有的 worktree 与 CodeGraph 沙盒。

### 4.2 桥接二：两层联邦上下文注入、工具扇出与 Closeout 跨仓回流

**解决痛点**：上游 CLI 通过 `evolve install` 向业务仓写入 `AGENTS.md` / `.claude/hooks.json` / `skills/`，并通过 IDE hook 在每回合拉起提炼。BB 插件全面用 SDK 生命周期能力“无形接管”；同时支持按项目维度显式启停与多仓联邦注入，未开启工作区返回 `{ tools: [], skills: [] }` 且跳过 Closeout 与侧栏展示。

1. **同步缓存驱动 `bb.agents.configure`（含分层记忆过滤、无工作区线程兼容与两层联邦预算装配）**：
   - BB 的 `contributeInstructions(ctx)` 是**同步回调**（严禁异步 I/O，且单次贡献总长度上限为 **32,768 chars**），由 `ProjectSyncIndexCache` 提供 O(1) 同步快照（通过分页拉取全量活跃记忆并按 `hot > fuzzy > warm` 优先级排序，彻底剔除 `deep` 折叠细节）；`projectKeyByBbProject` 仅索引纯 `single-repo` 项目，彻底杜绝容器目录冷启动串台；适配 `bb` `0.52` server-placed / 无工作区线程（`ctx.environment` / `ctx.host` 可为 `null`）。
   - 在注入上下文正文时，`formatMemoryInjectionLine` 对 `fuzzy` 簇渲染 compact `[FUZZY · N folded | topic:...]` 摘要及 `evolve_recall(withinFuzzyId: "...")` 钻取指引；对 `composite-workspace` 继续按 **~70% primary / ~30% workspace** 拆分预算。
2. **原生 Agent Tools 联邦化（`bb.agents.registerTool`）与 CLI**：
   - `evolve_recall`、`evolve_record`、`evolve_wiki`、`evolve_code` 均支持可选 `repo` 联邦参数（`"all" | "workspace" | <dirName>`）：
     - `evolve_recall` 声明 `experimental_alwaysListed: true`（在 `deferBridgeTools` 模式下常驻工具列表），并新增 `action: "search" | "read" | "topics"` 与 `tier` / `recordKind` / `topic` / `tag` / `withinFuzzyId` / `expandFuzzy` 过滤（携带记忆级过滤条件时自动跳过 CodeGraph 噪声；`action="read"` 会记录阅读遥测并触发自动层级晋升）；
     - `evolve_record` 新增 `action: "record" | "feedback" | "consolidate" | "reclassify" | "set_tier"`，支持写前 `classifyMemoryDynamic` 自动分类、写入后轻量 `maybeAutoConsolidate`、正向/负向成效反馈及跨层晋升/血缘记录；
     - `evolve_code` 新增 `action: "overview"` 暴露宿主机 `CodeGraph.getOverview()` 架构枢纽摘要，多仓场景支持多成员合并聚合；
     - CLI 新增 `bb evolve topics <projectKey>`、`bb evolve consolidate <projectKey>` 与增强版 `bb evolve recall`（支持 `--tier` / `--topic` / `--fuzzy`）。
3. **无侵入事件捕获 & 跨仓 Closeout 晋升（Promote）**：
   - 多仓工作区触发 `thread.idle` / `thread.archived` 时，并行读取各启用 `primary` 成员仓的 `getWorktreeActivity` 汇总 `<dirName>/...` 脏文件，并在写入 Candidate 时自动推断 `suggested_target_project_key`；
   - 用户可在待审队列中选择直接沉淀在本工作区，或调用 `resolveCandidate(targetProjectKey)` 一键回流写入目标成员子仓的永久 Memory / Rule Overlay / Wiki；
   - `experimental_environment.removed` 自动清理对应环境 Worktree 的 CodeGraph 沙盒。

### 4.3 桥接三：Project Rule Overlays + 外置私有 Git 仓（Skill 自进化闭环）

**解决痛点**：用户希望既保留上游 `ew-*` Skill 生态及 `bindWorkflowSkill`（Git commit 钉扎）与 `workflow-evolve` / `skill-replay` 自我演进闭环，又不许向业务项目写入任何 `skills/` 目录或产生 commit。

1. **双轨 Skill & Rule 架构**：
   - **全局底座 Skills**：上游仓库的 `skills/`（`ew-orchestrate`、`ew-knowledge`、`ew-knowledge-curate`、`ew-odyssey`、`ew-swarm`、`ew-impeccable`、`ew-prototype`、`ew-skill-design`、`workflow-evolve`）与插件原生 `evolve` Skill 注册到 `package.json -> bb.skills`，由 BB 分发给线程。通过 `scripts/skill-zh-prefixes.json` + `scripts/sync-upstream.mjs --localize-skills` 在各顶级 `SKILL.md` frontmatter `description` 前置中文短述（保留原始英文摘要与完整英文正文，并在上游同步时自动重新叠加），让用户 `/` 触发时首屏即看清用途且不改 AI 执行语义。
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
  A --> E["线程归档 (thread.archived) / 手动提炼<br/>(默认仅终态，可选含冷却 idle)"]
  E --> F["增量游标切片 → 语义去重 + 限额 (<=5)"]
  F -->|低风险且开启分层自动沉淀| H["直接低优写入外置 MemoryStore"]
  F -->|高约束/规则/冲突或默认模式| G["进入 Pending Candidates 待审队列"]
  G -->|Approve| H
  G -->|Promote| I["升级为 Project Rule Overlay / Wiki / 外置私有 Git 定制 Skill<br/>并即时刷新下一轮注入"]
```

### 6.2 入口 A：BB 左侧导航工作台（`navPanel` + `experimental_sidebar` + `experimental_useBadge`）

1. **左栏图标与待审徽章**：
   - 在 BB 主导航条注册 **Evolve** 入口；
   - `experimental_useBadge` 动态显示当前全库或聚焦项目的 `待审候选（Pending Candidates）+ 失败提炼提醒` 数量（无待办时不显示干扰红点）。
2. **`experimental_sidebar`（项目切换与全局待审聚焦侧栏）**：
   - 去除与右侧主区重复的 6 子菜单展开，让左栏专注「项目/多仓切换 + 全局待审热力聚焦」：
   - 顶部集成 **全局待审收件箱直达条**（`待审收件箱 · N 条跨 M 项目`）与「全部 / 仅看有待审」快速过滤；
   - 每个项目以紧凑信息行展示名称、拓扑图标、待审角标（点击直达 `memory` 分诊）、Worktree/成员仓数与知识密度摘要；仅当前选中项目在下方展开成员仓快捷下钻芯片（可点击直接进入子仓）、分支标签与本项目启停开关。
3. **主工作区（紧凑单行 Command Bar + `⌘K` 全局快搜 + 7 个高内聚视图）**：
   - **单行 Sticky Command Bar + 任务活动中心 + 增强 `⌘K`**：顶栏常驻 `TaskActivityPillButton`（运行中显示实时秒数 `运行中 · Ns`，弹窗查看实时日志/模型上下文并支持 `AbortController` 中止等待）；`⌘K` 弹窗空查询时提供一键直达治理快捷动作（派发 AI 综合治理、Context Gate 模拟、Fuzzy 整理、健康/血缘图、导出、Skill 体检、外置存储目录）。
   - **Overview（演化总览）**：顶部紧凑 6 格态势指标条（可点击直达各视图）+ **内联 SVG 四层记忆分布比例条（`MemoryTierDistributionBar`）** + 治理待办提醒条（支持**一键派发 BB Agent 协同治理线程** `GovernanceLaunchDialog`）+ 行动优先的「待审候选快处（支持直达原线程 `toThread`）」与「最近 Closeout 动态」+ Worktree 共享矩阵 / 多仓联邦控制台 + **外置存储 6 槽位矩阵卡（`ExternalStorageCard`：`memory.db` / `telemetry` / `workflow.db` / `wiki/` / `overlays/` / `exports/`，支持更换自定义外置路径与迁移）**。
   - **Memory & Candidates（待审分诊 & 分层工作记忆）**：支持全选/多选复选框批量审批（批量入记忆 / 批量升格规则 / 批量忽略）、**一键「智能去重」**、卡片内联编辑（`⌘+Enter` 快捷落盘）、原线程直达、多仓目标回流以及可折叠「已处理历史」回溯；下方工作记忆区提供 **Tier 分层分段**、**动态 Topic 主题标签快筛**、**显式 `展开 Fuzzy 成员` 开关（`expandFuzzy`）**、**检索模式切换（合并排序 vs `Context Gate` 三级上下文注入模拟 `simulateContextGate`）**、Fuzzy 聚簇一键钻取与 **整理与聚类对话框**（接入全局任务追踪），以及右侧滑动抽屉 **`MemoryDetailSheet`**；并支持一键拉起 **AI 协同治理弹窗**。
   - **Closeout 防膨胀与联邦去重治理（`lib/domain/candidate-dedup.ts` + `bridge/closeout-pipeline.ts` + `evolve_thread_bindings`）**：默认 `closeoutTriggerPolicy: "terminal_only"` 严格对齐上游协议，仅在 `thread.archived` 或显式手动提炼时触发模型 Closeout（`thread.idle` 静默）；`dedupCorpus` 跨当前项目、`composite-workspace` 启用成员仓与 `Personal` 联合查重，同时纳入活跃记忆（全量分页 `paginatedMemoryList`）、启用中的 Rule Overlays 与 Wiki 条目；`normalizeCandidateText` + `stripVolatileAnchors` 在对比前剥离 commit SHA、`thr_*`/`cand_*`、单号与行号等易变锚点；`stripTaskPromptWrappers` 与 `isTaskInstructionOrEphemeralNoise` 过滤子线程只读派发指令和一次性 PR/E2E 流水账；默认开启 `ignoreEphemeralWorkspaces`（纯临时目录跳过自动收尾、临时工作区禁用静默自动沉淀）与 `autoRouteTempWorkspaceCandidates`（可唯一归因至成员仓的候选直接归巢至目标仓），支持 `pendingCandidateTtlDays`（默认 14 天、强约束 28 天）待审自动过期与 `cleanupPendingBacklog({ mode: "expire_stale" })`；单次最多保留 `5` 条高价值提案并默认启用 L1 批量 Wiki 对比（`batchCompareOnCloseout`）；支持在设置页按需开启 **分层自动沉淀（`autoSettleLowRiskMemories`）** 与 **写入后轻量自动聚类（`autoConsolidateOnWrite`）**。
   - **Wiki（外置知识百科 & SHA-256 Diff 治理）**：内容驱动自适应双栏，支持类型/关键字快筛、原位 Markdown 编辑并通过上游 `proposeWikiChange` 生成变更草案、借助 BB 原生 `experimental_Diff` 核对 Before/After Diff 与基线 SHA-256 后一键 `applyWikiChange` 发布提交，底部支持正/反向链接点击漫游。
   - **Rules & Skills（规则 Overlay & Skill 膨胀体检）**：支持单行独立开关与快捷优先级步进调节；右侧预览直接读取后端 `buildEvolveDynamicInstructions` 组装出的真实上下文与字符预算进度条；底部双语卡片新增 **Skill 经验膨胀体检（`inspectSkillLearnings`：`inline/total`、`consolidateRecommended`、可选 `validateWorkflowSkill` 合约校验）** 与一键派发 AI 自进化整改。
   - **Health & Export（洞察、SVG 血缘冲突图、主动治理与增量导出）**：展示 **内联 SVG 新鲜度/活跃度/命中率仪表（`HealthFreshnessBars`）与 4 层分布条**、**遥测主动治理横幅（`promotionCandidates` 晋升推荐、结构失衡提示、全零命中警告）**、**可点击交互 SVG 知识血缘与冲突有向图（`KnowledgeLineageGraph`：全部/血缘/冲突切换 + 显示已裁决开关）**、P0/P1/P2 Lint 告警（**`consolidation_candidate` 内嵌「预演聚簇 / 立即聚簇」按钮**）、待应用 Wiki Diff 提案审核、知识冲突台账（支持**按目标分组 / 平铺** 与 **显示已裁决历史** `resolutionRationale`/`resolvedAt`），以及接入任务追踪的安全外置导出（`<evolveRoot>/exports/`）。
   - **Sessions & Runs（步骤溯源与封闭产物预览）**：支持状态筛选、步骤进度条、展开 **步骤时间线与 Run 知识命中溯源（`getWorkflowSessionDetail`：`goals`、`boundaryContract`、`queryCount`、可点击 `readIds` 直达 Wiki/Memory、`priorsReuseIds`）**，点击封闭产物打开 **`ArtifactPreviewDialog`**（支持原生 `Markdown` 渲染/源码切换、复制及只读多语翻译 `translateArtifactText`），并支持一键派发 **AI 续跑线程**。
   - **CodeGraph（双向调用链 SVG & 语义分组）**：空查询态展示 **SVG 符号类型配比（`SymbolKindDistributionBar`）与文件↔核心枢纽关系图（`FileDependencyGraphSvg`）**；搜索结果支持 **按文件分组 / 扁平列表**；选中符号后支持 **1-hop / 2-hop / 3-hop 双向 Callers ↔ Center ↔ Callees 沙漏调用图 SVG（`CodeCallGraphSvg`）** 并点击跳转源码与上下游。

### 6.3 入口 B：线程右侧 Tab 面板（`experimental_tab` — 三段式对话陪伴视窗）

采用「固定紧凑身份头（含真实 `budgetChars` 占比进度条、`立即提炼`、`打开工作台`）+ 3 个内部分段 Tab」结构，告别窄栏纵向无限堆叠：

1. **检索 & 快记（默认）**：防抖跨源检索（同步查询 `Memory + Wiki + CodeGraph`，携带主题过滤时支持 `expandFuzzy` 展开并展现 `Tier / Topic` 徽标），Fuzzy 聚簇卡片支持就地「钻取」底层成员、反馈按钮（`有用` 触发正向统计与晋升）及一键插入当前输入框（`useComposer`）；下方内嵌快记框支持选择「存工作记忆（可选填 Topic）」或「直接存 Rule Overlay」并支持 `⌘+Enter` 秒存。
2. **待审（带角标）**：就地直接审批本项目的 Pending Candidates（入记忆 / 升规则 / 忽略），无需切离当前编码线程。
3. **注入透视**：展示当前回合激活的规则/记忆/技能数、多仓联邦成员权重、完整注入指令 Markdown 预览（支持一键复制）与本线程 Closeout 捕获记录。

### 6.4 入口 C：轻量辅助融合位

- **`experimental_threadContextCardRow`**：在线程概览卡片内精简显示 `Evolve: <project> · <N> rules · <M> pending`，点击直接打开对应线程 Tab 或左栏面板；
- **`commandPaletteAction`**：提供 `Evolve: Quick Recall`、`Evolve: Record Constraint`、`Evolve: Closeout Current Thread` 快捷命令；
- **`settingsSection` & `sidebarFooterAction`**：全局配置：
  - Closeout 模式选择（仅轻量确定性捕获 / 达阈值自动后台提炼 / 每次 idle 自动提炼），确定性规则过滤纯疑问句且按项目去重（已忽略或已入库内容不再重复触发）；
  - 通过 `experimental_useProviders()` + `useSdk().providers.models()` 级联下拉直接选择 BB 支持的 **供应商（Provider）/ 模型（Model）/ 思考强度（Reasoning Level）**，支持一键 **「探测模型连通性（`testExtractorModel`）」** 返回实时延时与回复验证；
  - `configure()` 注入字符上限设置（始终安全小于 SDK 32,768 字符上限）；
  - 上游能力探测矩阵（含 `SkillLearnings`）与宿主机 `CodeGraph` 运行时诊断（含一键安装与工作台快捷跳转）；
  - 按项目启停配置（`ProjectActivationManager`：`all_except_excluded` / `allowlist`、单项目开关、批量全开/全闭，以及**逐项目「外置目录」配置开关与迁移弹窗**）；
  - 左下角 `sidebarFooterAction` 使用专属 `experimental_icons` 注册图标 `"evolve-mark"`，避免与宿主或 Harbor 的齿轮图标碰撞。

### 6.5 桌面与移动端响应式渲染及原生 BB 组件规范

- **移动端与桌面端自适应 + 原生 BB 基础组件**：
  - `EvolveWorkbenchPage` 外层采用 `h-full min-h-0 w-full overflow-y-auto overflow-x-hidden`，顶栏在 `< sm` 移动端合并项目选择器与精简操作按钮消除项目名重复与三行堆叠，主导航 Tab 栏采用单行横向平滑滚动条（`.evolve-no-scrollbar` + 激活项 `scrollIntoView`），避免移动端分段控件折成两排；
  - `WikiView` 与 `CodegraphView` 在桌面端（`lg:`）保持双栏并列与独立滚动，在移动端（`< lg`）自动切换为「目录/搜索结果 ↔ 正文/源码详情（含返回按钮）」单栏视图并解除嵌套 `overscroll-contain` 滚动锁死；
  - 所有 `<DropdownMenuItem>` 统一使用 `onSelect`（兼容 `@bb-ui/dropdown-menu` 移动端底部抽屉），所有长 ID/长路径/Markdown 正文通过 `min-w-0`、`overflow-wrap: anywhere`、`.evolve-prose-safe`、`formatCompactTargetId` 与 `ExpandableText` 防溢出与按需展开，并在写入及展示侧自动去重截断标题前缀；
  - `MemoryView` 待审队列支持单条编辑审批以及 `ConfirmDeleteDialog` 二次确认的“全部忽略”批量清理；
  - 全部文本/代码/确认弹窗复用 `@get-bb/plugin-sdk/app` 的 `Markdown`、`experimental_SourceCode`、`experimental_DetailRow`、`experimental_ProviderIcon` 与 `@bb-ui/*`（`ConfirmDeleteDialog`、`SettingsSection`、`Select`、`Switch`、`Alert`、`Button`），禁用手写 `<pre>` 与裸 `<button>`；
  - 通过 `app.experimental_icons.register({ name: "evolve-mark", component: EvolveMarkGlyph })` 统一宿主机槽位与侧栏图标标识，并支持在 [`project-activation-manager.tsx`](../components/settings/project-activation-manager.tsx) / 设置页 / CLI (`bb evolve enable|disable`) 按项目开关 Evolve；
  - 多仓工作区交互支持：侧栏分组展示「多仓工作区」与「代码仓与目录」；设置页展示成员数与「继承开启 / 手动关闭」状态；工作台 `OverviewView` 展示「联邦成员仓库」卡片支持角色切换与进入子仓、支持 `@bb-ui/rename-dialog` 重命名显示名；`MemoryView` 待审队列支持目标子仓 Promote；`CodegraphView` 支持全部成员仓联合搜索与单仓建图；`EvolveThreadTab` 展示联邦注入明细。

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
│   ├── ARCHITECTURE.md           # 本文档（唯一架构设计真相源）
│   └── media/                    # ChatGPT 主题高亮截图集（00-overview-sheet + 01..06）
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
│   │   ├── candidate-dedup.ts    # Closeout 语义去重、增量水位线、低风险分层规则与清理规划
│   │   ├── memory-helpers.ts     # MemoryRecord DTO 映射、1..100 安全分页器与分层预算优先队列
│   │   ├── project-activation.ts # 按项目启停策略 (all_except_excluded / allowlist)
│   │   └── project-identity.ts   # git-remote / git-common-dir 规范化与纯 CJK ASCII Slug 回退
│   ├── schemas/
│   │   ├── evolve.ts
│   │   └── rpc-contract.ts
│   └── ui/
│       ├── format.ts             # 共享相对时间、分类语义标、双语描述拆分与剪贴板工具
│       ├── provider-options.ts   # Provider/Model/Reasoning 解析与字节/路径脱敏格式化
│       ├── realtime-coalesce.ts
│       ├── subpath.ts
│       └── unified-diff.ts       # 无依赖行级 unified diff 构造器（供 experimental_Diff 渲染）
├── hooks/
│   ├── use-coalesced-realtime.ts
│   ├── use-retrying-read.ts
│   ├── use-evolve-tasks.tsx      # 后台重任务进度、耗时计数、实时日志与 AbortController 中止中心
│   └── use-evolve-data.ts        # SWR 缓存 + 竞态保护 + 按需健康遥测 Hook
├── components/
│   ├── charts/
│   │   └── evolve-charts.tsx     # 主题自适应内联 SVG 图表（4层分布/健康仪表/血缘图/双向调用链图）
│   ├── sidebar/evolve-sidebar.tsx
│   ├── workbench/
│   │   ├── evolve-workbench-page.tsx
│   │   ├── overview-view.tsx
│   │   ├── memory-view.tsx
│   │   ├── memory-detail-sheet.tsx       # 记忆详情抽屉（Tier 调节、Topic/Tags 编辑、反馈晋升、成员钻取与血缘链）
│   │   ├── memory-consolidate-dialog.tsx # Fuzzy 聚簇整理与 Dry-Run 预览弹窗
│   │   ├── governance-launch-dialog.tsx  # 可选 scope + Provider/Model 的 BB Agent 协作治理启动器
│   │   ├── storage-root-dialog.tsx       # 6 槽位外置存储矩阵与按项目自定义存储路径/迁移弹窗
│   │   ├── artifact-preview-dialog.tsx   # Workflow 封闭产物 Markdown/源码预览与只读多语翻译弹窗
│   │   ├── wiki-view.tsx
│   │   ├── rules-skills-view.tsx
│   │   ├── health-view.tsx       # 遥测热点、SVG 仪表与血缘图、Lint 四层统计、分组冲突与外置导出
│   │   ├── sessions-view.tsx     # 步骤轨迹、Run 知识命中溯源、边界合约与封闭产物弹窗
│   │   └── codegraph-view.tsx    # CodeGraph 架构概览 Hubs + 1-3 hop 双向调用图 SVG + 按文件分组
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
    ├── workspace-topology.test.ts
    ├── federated-context.test.ts
    ├── external-bridge.test.ts
    ├── codegraph-sandbox.test.ts
    ├── tiered-memory-and-pr6.test.ts
    ├── orca-absorptions.test.ts
    ├── worktree-alias.test.ts    # BB 原生 Worktree 别名同步、SQLite 保留策略与双显检索单测
    └── ui-subpath-coalesce.test.ts
```

---

## 8. 分阶段落地路线图（M1–M8，已全部完成并自循环验收）

- **M1（已完成）**：内置 `self-evolving-workflow@0.8.3`、`bb-ui.json` 70 项组件全量同步、`project-identity`（Git remote / commonDir 归一、纯 CJK ASCII Slug 回退与跨宿主 Worktree 折叠）、`data.db` 与 `<evolveRoot>` 私有 Git 外置库搭建。
- **M2（已完成）**：`ProjectSyncIndexCache` + `bb.agents.configure` 零侵入上下文注入（含真实分支解析）、6 个 `evolve_*` 工具与 `bb evolve` CLI、两阶段 Closeout 捕获与提炼管线、Rule Overlays + 私有 Git Skill 钉扎、Host Symlink-Forest CodeGraph 沙盒（含 `pluginRootHint` 隔离工件定位与 `--omit=optional` 运行时恢复）。
- **M3（已完成）**：左栏 `navPanel` + `experimental_sidebar` + 待审徽章、6 大桌面/移动端自适应工作台视图、线程右侧 `experimental_tab`、上下文卡片行、Command Palette 与 Settings 面板全部交付并实测截图验收。
- **M5（已完成，v0.2.0）**：上游内核升级至 `self-evolving-workflow@0.10.0`（commit `7145023f`），同步新增 `ew-knowledge-curate` 与 v0.2.0 双轨 `ew-prototype` 技能；桥接 `knowledgeTelemetry`、`knowledgeExport`、`wikiChange` 能力并全面重构全套交互与展示架构。
- **M6（已完成，v0.3.0）**：上游内核升级至 `self-evolving-workflow@0.12.0 + PR #6`（commit `4b6a56d2`），完整打通四层分层工作记忆（`hot` / `warm` / `fuzzy` / `deep`）、全量分页与 `selectTopInjectionMemories`（隔离 `deep` 噪音并注入 `[FUZZY]` 钻取提示）、动态分类（`classifyMemoryDynamic`）与事务性 Fuzzy 聚类整理（`consolidateMemories`）、阅读与成效反馈触发层级晋升及血缘边（`promotes_tier`）、Closeout L1 批量对比（`batchCompare`）、`CodeGraph.getOverview()` 架构枢纽总览，以及全面重构的 `MemoryView`（分层切换、Topic 快筛、整理弹窗、`MemoryDetailSheet` 血缘抽屉）、`OverviewView`、`HealthView`、`CodegraphView`、`EvolveThreadTab` 与 `Settings` 配置项。
- **M7（已完成，v0.4.0）**：参考 `zhao-wuyan/evolve-orca` 交互精华并严格落实 BB 零侵入适配：交付 **Agent 协作治理线程启动器**（`spawnGovernanceThread`）、**工作台全局后台任务活动中心**（`TaskActivityDialog` + 实时计时）、**`MemoryView` 显式 Fuzzy 展开与 `Context Gate` 注入模拟**、**`HealthView` 冲突按目标分组 + 已裁决历史回溯**、**主题自适应内联 SVG 图表体系**（4 层配比、`HealthFreshnessBars`、可点击知识血缘/冲突有向图、CodeGraph 1–3 hop 双向 `Callers↔Center↔Callees` 调用链与文件依赖图 + 按文件分组）、**遥测主动治理横幅与 Lint 内联一键聚簇**、**`SessionsView` Step Run 知识命中溯源 + `ArtifactPreviewDialog` 原位渲染与只读多语翻译**、**`⌘K` 快捷治理命令**、**`Skill` 经验膨胀检测（`skillLearnings`）与模型一键探活（`testExtractorModel`）**，以及 **按项目维度配置自定义外置存储目录（`customEvolveRoot` + 零侵入路径防呆校验 + 迁移 + 6 槽位占用矩阵）**。
- **M8（已完成，v0.4.1）**：补齐 BB 原生 Worktree 别名（`environment.name`）全链路分离存储与并显检索（`evolve_worktrees.alias`、`syncWorktreeAliasesFromBb`、`patchWorktreeMetadata`、`formatWorktreeLabel`、`matchesWorktreeFilter`、`buildEvolveDynamicInstructions`、`worktree-alias.test.ts`），完成 ChatGPT Dark/Light 实景截图验证（`docs/media/`），重写插件文档与 `PLUGIN_OVERVIEW.md` 市场发布清单并通过校验。
- **M9（已完成）**：上游内核升级至 `self-evolving-workflow@0.14.0`（commit `f3da4209`），全面升级 Closeout 联邦去重与反膨胀治理：跨 `composite-workspace` 成员仓 + `Personal` + 活跃记忆 + Wiki + Rule Overlays 联合查重；自动识别 `draft-*`/`tmp-*` 临时工作区（纯临时目录跳过自动收尾、禁用临时工作区静默沉淀、`autoRouteTempWorkspaceCandidates` 自动归巢至真实目标仓）；`stripTaskPromptWrappers` / `isTaskInstructionOrEphemeralNoise` 拦截只读子线程派发提示词与一次性流水账；`stripVolatileAnchors` 消除 SHA/opaque ID 对相似度的稀释；新增 `pendingCandidateTtlDays` 待审 TTL 自动过期收口、`MemoryView` 「清理过期」按钮、`bb evolve cleanup --mode expire-stale` 及修复 `cleanupPendingBacklog` 100 条分页上限截断问题。

---

## 9. 架构同步与迭代守则

1. 每当修改以下任一层面时，**必须在同一变更内同步更新本文档**（由 [`plugins/evolve/AGENTS.md`](../AGENTS.md) 强制约束）：
   - 上游 `self-evolving-workflow` 嵌入版本或桥接 API 契约；
   - `projectKey` / `worktreeKey` 识别规则或外置 `evolveRoot` 目录结构；
   - `bb.agents.configure` 注入结构、`evolve_*` 工具签名或 `bb evolve` CLI 子命令；
   - Closeout 提炼策略、Rule Overlay 合成机制或 CodeGraph 沙盒策略；
   - `rpc-contract.ts` 接口、左栏/右侧面板交互流程或 `@bb-ui/*` 引入方式。
2. 文档严禁使用任何真实本机用户名、私有仓库名或公司内部域名（遵守仓库根 [`AGENTS.md`](../../../AGENTS.md) 脱敏规范）。
