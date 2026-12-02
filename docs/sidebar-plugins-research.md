# BB Sidebar 插件调研与架构对比记录

> 调研日期：2026-12-02  
> 目标场景：日常双机协作（主力笔记本 + 备机/桌面主机等持久化设备）+ 单项目多 Git worktree 并行开发，在不按设备强制切分大组的前提下，直接在默认视图（Project / 时间线 / 状态）中一眼识别“跨设备线程”，同时保持足够的工作区、分支、PR、diff 与状态信息密度。

---

## 一、BB 原生基线能力（避免重复造轮子）

检查 BB 内置 `thread-list` 插件源码后，原生已具备与缺失的能力边界如下：

- **原生已支持**：
  - 支持 `Project` / `Chronological` / `Machine` 三种分组切换（`sidebar.organizationMode`）。
  - 在非 `Chronological` 模式下默认开启 `environmentGrouping: "auto"`，自动把同一 worktree 下的兄弟线程折叠成一组。
  - 原生提供 `showRowMetadata` 开关与 `<experimental_ThreadRowMetadata />` 扩展位，允许外部插件在标题下方追加小徽章。
- **原生缺失**：
  - 在 `Project` / `Chronological` 视图的单行线程上**不渲染任何 `host.name` / 跨设备标记**；想要看线程在哪个机器，只能切换到 `Machine` 全局分组或逐个点开看。
- **行级扩展插件补充能力边界**：
  - `metadata-tags`（`99Lys/bb-plugin-metadata-tags`）：通过 `experimental_threadRowMetadata` 注入项目色点、PR 图标与未提交 diff 行数，支持任意消费该 slot 的侧边栏。
  - `thread-badges`（`matthewdias/bb-plugins`）：注入 PR 状态、CI Checks、worktree 本地端口占用（配合 `worktree-ports`）等徽章。
  - **缺口**：社区目前没有专门利用 `experimental_threadRowMetadata` 提供“远端设备标识”的独立小插件。

---

## 二、重点侧边栏插件源码级对比

| 插件 ID | 仓库（GitHub） | 版本 / 最近活跃 | 跨设备行内标识 | 多 Worktree 处理 | 信息密度与核心特色 | 主要局限 |
| --- | --- | --- | --- | --- | --- | --- |
| `workspace-sidebar` (**Ultra Sidebar**) | `dillionverma/bb-plugin-ultra-sidebar` | `v1.0.0` / `2026-10-30` | **有（专用设备图标）**：`MachineIndicator` 按主机名识别笔记本（`LaptopIcon`）/ 台式桌面（`ComputerIcon`）/ 通用终端，悬停显示完整机器名 | 行内展示 `FolderGit` 分支徽章（悬停显示路径 + 机器名，本地可点击打开文件管理器），同项目多 worktree 平铺展示 | **密度最高**：行内含设备图标、项目名、分支、**`+add -del` 改动行数**、**PR 状态/Checks**（支持 `bb-pr-stacks`）、模型简称、Goal/Plan/Scheduled 芯片、任意深度子线程、`Your turn` 琥珀徽章、Snoozed/Scheduled 停靠区、`Cmd+Z` 撤销、`bb sidebar` CLI | 同项目下多个 worktree 不再做二级折叠头；11 月暂无新功能提交 |
| `radar-sidebar` (**Radar Sidebar**) | `MacHatter1/bb-plugin-radar-sidebar` | `v0.1.12`（另有 `v0.5.3` tag）/ `2026-10-18` | **有（仅标非主力机）**：自动统计线程最多的主机为 `primaryHostId` 并隐藏，**仅在异地主机行上显示主机名** | **严格区分图标**：`isWorktree === true` 用 `FolderGit`，普通 checkout 用 `GitBranch`，点击分支一键复制 | 按真实活动时间（不因点开阅读重排）/ Project / Section 分组；运行中显示 Provider + 模型 + Thinking 等级芯片；强视觉状态高亮（Waiting/Failed/Unread）；悬停卡带上下文占用条；Smart Views；支持 `experimental_threadRowMetadata` | 行内 3 行元素较密；仓库历史上 `v0.5.3`（10-10）tag 版本号高于 `v0.1.12`（10-18） |
| `dockside` (**Dockside**) | `MateoCerquetella/bb-plugins` (`plugins/dockside`) | `v0.1.8` / `dockside` 到 `2026-11-13`（仓库到 `2026-11-17`） | **有（组头 + 行内文字）**：分组头标为 `<worktree名> · <host名>`，行内显示 `branch · host` | **原生两级结构**：`sidebar-sections.ts` 以 `[projectId, host?.id, environment?.id]` 建组，天然把多机器 / 多 worktree 分开 | 紧凑 Project-first + Worktree 分组、内联子 agent 栈、6 态语义色、Snooze/Settle 折叠区、移动端导航条 | 比平铺列表仍多一层结构；`harbor` 已吸收并演化了这套形态 |
| `cursor-sidebar` (**Cursor Sidebar**) | `wy3z/bb-cursor-suite` (`plugins/cursor-sidebar`) | `v0.3.5` / `2026-11-24` | **偏弱**：`Cloud` 图标只给临时云 VM（`ephemeral` / 非 `manual`）；持久化物理机仅在副行淡灰字中写 `Host: <name>` | worktree 与普通目录统一打平在项目下，副行拼接 `workspace · branch · Host` | Cursor 极简视觉、5 种分组切换、工作区图标自定义、与 `bb-cursor-suite` 其他插件（`agent-pills`、`projects`、`pull-requests`）联动 | 单行信息较简略（无行内 diff 数、模型、PR checks）；默认把顶部导航也改成 Cursor 极简风 |
| `switchboard` (**Switchboard**) | `kalindudc/bb-marketplace` (`plugins/switchboard`) | `v0.5.0` / `2026-11-30` | **行内无**：`thread.host?.name` 只出现在悬停 Info Card 内 | 支持按分支搜索、Info Card 区分 Managed worktree 与 Checkout | **作者迭代极活跃**；彩色 BB Section 分组 + Status Lanes 状态泳道 + Needs-you 搁架 + 树形引导线 + 消费 `experimental_ThreadRowMetadata` | 必须悬停才能看到属于哪台机器 |
| `thread-tree` (**Thread Tree**) | `kartollikaa/bb-plugins` (`plugins/thread-tree`) | `v0.2.x` / `2026-11` 活跃 | **无** | 检测到两个活跃线程共用同一分支或 worktree 时在行内显示 `⚠` 冲突警示 | 强在无限深度子线程树、子 agent 计数、Needs you 聚合条、PR 与 Automations 折叠摘要 | 无跨设备标识 |
| `machine-sidebar` (**Machine Sidebar**) | `regenrek/bb-plugin-machine-sidebar` | `v0.4.0` / `2026-10-04` | 设备优先树（`Machine → Project → Thread`） | 行内显示分支 + `GitFork` worktree 图标 | 自带正则自动标签规则、静默线程折叠 | 强制按机器分大树，且 10 月初之后无新功能提交 |
| `agent-inbox` (**Agent Inbox**) | `KaviiSuri/bb-plugin-inbox` | `v0.1.x` / `2026-11-25` | 仅依赖原生 `Machine` 视图 | 继承原生 `ProjectList` 的 `Worktree group` 折叠 | 双 Tab：Inbox（`answer / approve / failed / verify / fyi`）+ 原生全量树，支持多端同步 Verify 状态 | 在 Project / Inbox 视图中行内不标出异地主机 |
| `threadspace` (**Threadspace**) | `KosachMax/threadspace` | `v0.2.2` / `2026-11-01` | **无** | 悬停预览卡区分 Worktree 与 Checkout | Notion 风格项目色块与 emoji、Waiting for you 置顶、父线程折叠交互 | 无行级设备标识 |
| `better-sidebar` / `beside` / `bb-thread-inbox` | 各自仓库 | 10 月底 ~ 12 月初 | **无**（`better-sidebar` 仅支持按 host 关键字搜索过滤） | 基础分支/原生字段 | 主打 T3 Code / Inbox 稳定性（Working / Active / Settled / Snooze，列表不随完成跳动） | 侧重收件箱节律，不侧重跨设备与多 worktree 辨识 |

---

## 三、不同偏好下的选型结论

1. **最全面、一眼辨识两台设备 + 信息密度最高 → `workspace-sidebar`（Ultra Sidebar）**
   - 行内用图标直接区分 `laptop` / `desktop`，配合分支链接、`+add -del`、PR 状态、模型、Goal/Plan 与 Snoozed/Scheduled 停靠区，无需多仓库 Cockpit 负担，同时保留 BB 原生导航。
2. **只高亮“另一台设备”避免本机刷屏 + 强提示待办 → `radar-sidebar`（Radar Sidebar）**
   - 自动把线程最多的主力机作为 home 隐藏文字，只在非本机行上显示机器名，并显式区分 `FolderGit`（worktree）与 `GitBranch`（checkout）。
3. **保留“Project → Worktree”二级折叠结构 → `dockside`（Dockside）**
   - 直接在分组头标注 `<worktree> · <host>`，形态最接近 `harbor` 的单仓精简版。

---

## 四、对自研插件（Harbor / Nest / 后续迭代）的启发与落地建议

若后续在 `euanguo-plugins` 中为 `harbor`（或新的轻量家庭版模式 / 独立小插件）补齐双机体验，可直接吸收上述最有效的设计组合：

1. **低噪声跨设备标识策略（Radar + Ultra 结合）**：
   - 获取系统 `primaryHostId`（或统计主设备）；**主设备线程在行内静默**，仅当 `thread.host?.id !== primaryHostId` 时渲染紧凑设备图标 + 简短设备名（依据 host name 启发式匹配笔记本 / 桌面机 / 云端图标）。
   - 若不想另写整套 Sidebar，甚至可以做一个只注册 `experimental_threadRowMetadata` 的轻量插件，专门为原生 `thread-list` / `switchboard` / `radar-sidebar` 补上“非本机徽章”。
2. **Worktree 区分与安全护栏（Radar + Thread Tree 结合）**：
   - 在行内严格区分 `environment.isWorktree`（`FolderGit`）与主仓库 checkout（`GitBranch`）。
   - 参考 `thread-tree`：当同一 `environment.id` 或同分支被多个 `working` 线程同时占用时给出 `⚠` 冲突提示。
3. **DOM 兼容性注意**：
   - 第三方图标注入类插件（如 `thread-provider-icons` 直接注入 `[data-sidebar-thread-id] > span`）容易与自定义 Sidebar 的状态槽冲突；自研侧边栏应原生渲染 Provider 图标并做好 DOM 隔离或明确互斥提示。
