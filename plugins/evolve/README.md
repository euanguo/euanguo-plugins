# BB Evolve (`bb-plugin-evolve`)

**Zero-Intrusion Self-Evolving Memory, Wiki, Workflow & CodeGraph Workbench for BB**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/euanguo/euanguo-plugins/blob/main/plugins/evolve/LICENSE)
[![Version](https://img.shields.io/badge/version-0.4.2-green.svg)](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/evolve)

**Evolve** 将 [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow)（`v0.12.0 + PR #6`）的完整记忆演化、外置 Wiki、话题 Session 工作流、Skill 自进化体检与 CodeGraph 语义调用图原生嵌入 **BB**，并严格遵循 **「业务仓 0 文件侵入」** 契约：所有持久化索引、私有 Git、Rule Overlays、导出产物与代码沙盒均隔离在外置存储中，不污染任意业务仓库的 `.git` 与工作目录。

![Evolve v0.4.1 ChatGPT 主题全览拼图](./docs/media/00-chatgpt-overview-sheet.png)

---

## 核心特性（v0.4.1）

### 1. BB 原生 Worktree 别名同步与 `别名 · 分支` 并显（v0.4.1）
- **准确分离别名与真实分支**：完整修复并分离 BB `environment.name`（用户可编辑 Worktree 别名）与 `environment.branchName`（真实 Git 分支），不再把别名错当分支名覆盖存储。
- **全链路统一并显**：在左栏 Worktree 胶囊、侧栏过滤检索（同时匹配别名、分支、路径）、总览台 `Worktree / 分支` 表格、CodeGraph 选择器、线程右侧面板及 Agent 动态上下文 `Active Worktree` 注入行中统一展示 `别名 · 分支`（同值自动去重）。
- **实时追平改名**：打开工作台、切换项目详情或开启对话时，通过节流同步自动拉取 Harbor / BB 侧最新 Worktree 别名，无需手工全量扫描。

![ChatGPT Dark 总览台与侧栏 Worktree 别名](./docs/media/01-overview-dark.png)

![ChatGPT Light Worktree 别名矩阵与外置存储槽位](./docs/media/06-worktrees-light.png)

---

### 2. 四层工作记忆引擎与 Context Gate 模拟
- **分层记忆自动收敛**：内置 `hot` / `warm` / `fuzzy` / `deep` 四层架构；`bb.agents.configure` 注入阶段自动隔离折叠 `deep` 细节并输出紧凑 `[FUZZY]` 轮廓，防上下文膨胀。
- **Context Gate 三级预演**：支持按关键字、层级、Topic 与 `expandFuzzy` 开关模拟 `constraints / references / episodic` 命中权重与注入顺序；支持批量分诊待审候选、智能语义去重及卡片内联编辑。
- **Agent 协同治理**：支持从总览或待审队列一键派发 BB Agent 协同治理线程（含 `Scope` 范围选择、多供应商/模型/推理强度级联及 `testExtractorModel` 一键探活）。

![Context Gate 三层检索模拟](./docs/media/02-context-gate-dark.png)

---

### 3. 外置存储自定义、Wiki Diff 提案与 SVG 血缘洞察
- **逐项目自定义外置存储**：默认隔离于 `<pluginDataDir>/evolve-storage/projects/<projectKey>/`；支持按项目配置并安全迁移至自定义目录，内置零侵入路径校验（拦截业务仓、Worktree、家目录、根目录及未受管 Git 仓）与 6 槽位占用透视。
- **Wiki 与 Diff 提案闭环**：外置私有 Git 仓托管 Wiki 与规则条目；支持 `proposeWikiChange`、`experimental_Diff` 逐行对比与 SHA-256 基线校验提交。
- **SVG 血缘冲突图与主动治理**：`Health & Export` 提供内联 SVG 新鲜度/命中仪表、可点击交互血缘与冲突有向图（全部/血缘/冲突过滤 + 已裁决历史回溯）、遥测 `promotionCandidates` 晋升提示、Lint 内联聚簇、增量导出至 `<evolveRoot>/exports/`，以及 `Rules & Skills` 中的 **Skill 经验膨胀体检（`skillLearnings`）**。

![洞察与导出及 SVG 知识血缘图](./docs/media/03-health-lineage-dark.png)

---

### 4. Sessions Run 知识溯源与 Host 沙盒 CodeGraph
- **Sessions 溯源与产物预览**：展示话题 Session 目标、边界合约与步骤时间线，展开 Run 命中溯源 `readIds`（点击直达对应 Wiki / 记忆），并在弹窗内原位渲染封闭产物 Markdown、源码与只读多语翻译。
- **Symlink-Forest 外部沙盒 CodeGraph**：Host 侧在私有沙盒镜像工程文件树，完全绕开对业务仓 `.codegraph/` 与 `.git/info/exclude` 的写入；提供符号类型配比条、高频文件↔枢纽映射图，以及 **1–3 hop 双向 `Callers ↔ Center ↔ Callees` 沙漏调用图**。

![Sessions 步骤溯源与边界契约](./docs/media/04-sessions-provenance-dark.png)

![CodeGraph Worktree 别名选择器与 2-hop 沙漏调用图](./docs/media/05-codegraph-hourglass-dark.png)

---

## 快速安装与日常命令

### 安装与重载

```sh
# 方式 A：通过 BB 市场或 Git 源安装
bb plugin install github:euanguo/euanguo-plugins/plugins/evolve

# 方式 B：本地开发构建后安装 / 原地热重载（保留已有外置库与配置）
cd plugins/evolve && npm run check
bb plugin install /path/to/euanguo-plugins/plugins/evolve --yes
bb plugin reload evolve
```

### 常用 CLI（`bb evolve`）

| 命令 | 用途 |
| --- | --- |
| `bb evolve status` | 查看当前已识别项目、成员仓角色、待审候选与外置存储根路径 |
| `bb evolve sync` | 主动扫描 BB 项目、活跃 Worktree 别名与磁盘多仓拓扑 |
| `bb evolve enable / disable` | 按项目粒度开启或暂停 Evolve 上下文注入与 Closeout |
| `bb evolve storage` | 查看或校验按项目配置的外置存储目录与各槽位占用情况 |

### Agent 对话内置工具

- `evolve_recall` — 跨 Tier 记忆 + 外置 Wiki + CodeGraph 语义检索（支持 `expandFuzzy` 与多仓联邦）
- `evolve_record` — 捕获新记忆约束或直接写入项目 Rule Overlay
- `evolve_wiki` — 查询、创建或基于 SHA-256 Diff 提议更新外置 Wiki
- `evolve_session` — 查询或更新多步话题 Session 进度、边界契约与 Run 溯源
- `evolve_code` — 检索沙盒 CodeGraph 符号定义与上下游调用邻域
- `evolve_closeout` — 手动触发当前线程增量 Closeout 经验提炼

---

## 开发、测试与校验门禁

在 `plugins/evolve/` 或仓库根目录提交变更前，请依次执行以下门禁：

```sh
# 1. 类型检查（常规 + source-strict）、Biome lint、37 项单测与插件打包
cd plugins/evolve && npm run check

# 2. 上游契约与双语 Skill 前缀校验
node scripts/sync-upstream.mjs --check

# 3. 共享 @bb-ui 组件漂移检查与公开仓库脱敏校验（仓库根目录）
node scripts/sync-bb-ui.mjs --check
node scripts/check-sanitization.mjs

# 4. BB 市场发布自检
cd plugins/evolve && bb plugin publish --check
```

更多底层设计与状态机说明请参阅：[架构设计文档 (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)。

---

## 致谢与许可证

- **上游演化内核**：[`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow)
- **交互与可视化灵感参考**：[`zhao-wuyan/evolve-orca`](https://github.com/zhao-wuyan/evolve-orca)
- **协议**：[MIT License](../../LICENSE)（上游第三方声明见 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)）
