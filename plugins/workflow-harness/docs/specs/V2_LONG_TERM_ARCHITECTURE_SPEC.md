# Workflow Harness v2 长期架构演进规范（Spec v2 · Review 修订定稿）

- **状态**：v2（已吸收 `gemini-helium xhigh` 独立对抗式 Spec Review 的全部 **12 P0 · 10 P1 · 5 P2** 实证修订；待确认后启动 Wave 0–3）
- **适用范围**：`plugins/workflow-harness/`（依赖基线 `@get-bb/plugin-sdk >= 0.6.255`、`node >= 22.16`）
- **前置基线**：`ARCHITECTURE.md`（v2 Routing Playbook + 4+1 确定性原语 + 4 层单向依赖；58 项现有回归测试）

---

## 0. 目标、非目标与系统不变量

### 0.1 核心目标
在**绝不引入新心智模型、绝不回退重型静态 DAG 编排引擎**的前提下，彻底解决当前 `workflow-harness` v2 与 BB 底座之间残留的 7 处深层架构缝隙：

1. **Pillar 1**：Worktree 统一并入 BB 原生 Environment（消除双轨制与孤儿大目录）。
2. **Pillar 2**：多主机路由彻底去单态化（显式 `hostId` 路由，原生兼容 BB Connect 多机并行）。
3. **Pillar 3**：Gate 引擎升级为可取消、事件驱动、插件重载可续接、带结构化证据与同指纹复用。
4. **Pillar 4**：盲审机制升级为硬只读快照隔离、按席位持久化两段超时状态机、`roundId` 非重入单飞锁与内容树增量复审。
5. **Pillar 5**：轻量 Wave 血缘只读聚合与安全受控的跨父线程交棒（`session.rebind`）。
6. **Pillar 6**：Anti-Goodhart 守卫升级为分语言零依赖双流词法感知，并真正接通 `scopeGlobs` / `frozenSiblingScopes` 跨 Host RPC 契约。
7. **Pillar 7**：Action 穷尽式路由表与类型感知 CLI 解析、大文件拆壳及 4 分区结构预算重构。

### 0.2 明确非目标
- 不重建 v1 静态 DAG 编译器、节点状态机、React Flow 画布或全自动调度循环。
- 不将 `wh_session` / `wh_gate` / `wh_review` / `wh_workspace` 拆散成 1:1 REST CRUD 工具，也不合并成无类型黑盒 mega-dispatcher（严格遵循 `docs/AGENT_TOOL_DESIGN.md`）。
- 不新增重型运行时外部依赖（`package.json#dependencies` 保持零新增解析器依赖，禁止引入 `typescript` / `@babel/parser` 到运行时）。
- 永不放开 `git push`、永不削弱 `uiOnlyLocks`（`p0_waiver`、`policy_relaxation`、`delivery_signoff`）服务端校验。

### 0.3 不可违背的架构不变量
1. **单向依赖墙（`scripts/check-boundaries.mjs`）**：
   - `lib/`：纯 TypeScript + Zod，零 `node:*` / BB SDK / SQLite / React。
   - `kernel/`：纯确定性算法，仅依赖 `lib/`，零 IO / BB SDK。
   - `host/`：机器物理层，仅依赖 `lib/` + `node:*`，零 BB SDK / React。
   - `components/`：仅使用 `@bb-ui/*` 原语与 `@get-bb/plugin-sdk/app`，零原始 `<button>/<input>/<select>/<textarea>`。
2. **SQLite 迁移严格 Append-Only（`server/migrations.ts`）**：
   - 严禁修改或重排现有 **47 条语句（索引 `0..46`）**。
   - 所有新增持久化字段统一从索引 `47` 起末尾追加 `CREATE TABLE IF NOT EXISTS wh_*` 侧表与索引，不依赖易失败的 `ALTER TABLE ADD COLUMN`。
3. **单文件硬上限**：所有生产文件严格 `<= 500` 行，零豁免。
4. **ACI 预算纪律**：`wh_*` 工具默认 `concise` 输出严格 `<= 1,500` 字符；`skills/workflow-harness/SKILL.md` 严格 `<= 60` 行且 `<= 3,072` 字节；大负载一律原子落盘 `<dataDir>/spills/` 返回路径句柄。

---

## 1. Pillar 1 — Worktree 统一并入 BB 原生 Environment

### 1.1 现状根因
`server/workspace-service.ts` 与 `host/worktree/lifecycle.ts` 在插件私有 `<hostDataDir>/worktrees/` 下创建独立 git worktree：
- BB 侧边栏 Changes/Diff、Warm Worktree Pool、线程归档 teardown 与 Environment 删除完全不可见，极易遗留数 GB 孤儿目录；
- `wh_review` 跨树派席位时，由于私有目录无对应 BB Environment，只能降级为 `unmanaged` 路径运行。

### 1.2 备选方案对比与选型
| 方案 | 机制 | 结论 |
| --- | --- | --- |
| 方案 A：自定义 `PluginEnvironmentProvider` | 插件注册独立 environment provider | **放弃**：与 BB 内置 `git-worktree` provider 重叠，无法共享 BB Warm Worktree Pool，UI 出现重复环境类型 |
| **方案 B：复用 BB 原生 `git-worktree` Environment + 插件语义叠加（选定）** | 通过 `bb.sdk.environments.experimental_create` 优先命中热池创建原生环境并保留 BB 自带分支名（零分支漂移/零孤立分支），插件叠加快照播种与合入前后门禁 | **选定**：单一环境真相源，原生进入 BB 侧边栏与回收链路，保留无 BB SDK 时的离线降级能力 |

### 1.3 精确 BB SDK 契约（已逐条核对 `@get-bb/plugin-sdk@0.6.255`）
1. **Holder 约束**：`PluginBbSdk["environments"]["experimental_create"]` 仅允许 `hold: "user"` 或 `hold: "plugin"`；而 `hold: "plugin"` 明确禁止线程加入（`bb-plugin-sdk.d.ts:21192-21199`）。供子线程与盲审席位复用的 worktree **必须使用 `hold: "user"`**，并通过侧表 `wh_worktree_meta` 记录 `environment_id`、`host_id` 与 `backing = 'bb_environment'`。
2. **原生 `git-worktree` Provider 输入契约（实机 `bb environment providers --json` 验证）**：
   - 新建/热池：`{ branch: { kind: "default" }, folders: [] }` 或 `{ branch: { kind: "named", name: string }, folders: [] }`；
   - 接管已有目录：`{ kind: "existing", path: string }`。
3. **创建流水线（`workspace.worktree_create`）—— 零分支漂移设计**：
   - **路径 1（默认，BB SDK 支持 `environments.experimental_create`）**：
     1. 调用 `bb.sdk.environments.experimental_create({ projectId: session.projectId, hostId: session.hostId, name: label, provider: { id: "git-worktree", inputs: { branch: { kind: "default" }, folders: [] } }, wait: true, hold: "user" })`——直接命中 BB Warm Worktree Pool，获得原生 `env.id`、`env.path` 与 BB 分配的 `env.branchName`；
     2. **保持 `env.branchName` 不切分支（消除孤立默认分支与 BB 元数据漂移）**：调用 host 层新方法 `prepareNativeWorktree({ repoPath: session.repoPath, worktreePath: env.path, expectedBranch: env.branchName, baseRef, seedMode })`：
        - 校验 `env.path` 存在于 `listRegisteredWorktrees(repoPath)` 且当前签出分支等于 `env.branchName` 且初始干净；
        - 若 `baseRef` 指定的 `<baseSha>` 不同于当前 `HEAD`，在该全新零提交分支上原地执行 `git reset --hard <baseSha>`（不创建新分支、不留孤立分支、`env.branchName` 与 Git HEAD 100% 一致）；
        - 若 `seedMode === "working_tree_snapshot"`，用 `git stash create` + `git stash apply --index`（含 `--binary` 退化）+ `copyUntrackedFiles` 安全播入未提交改动（绝不修改主 checkout）；
        - 任一步骤失败立即调用 `bb.sdk.environments.delete({ environmentId: env.id })` 回滚；
     3. 尝试调用 `bb.sdk.environments.update({ environmentId: env.id, mergeBaseBranch: session.baseBranch })`（best-effort），并将 `worktree.branch = env.branchName`（持久化到 `wh_session_worktrees` + `wh_worktree_meta(backing='bb_environment', environment_id=env.id, host_id=session.hostId)`）。
   - **路径 2（无 `git-worktree` provider 或离线测试桩降级）**：
     - 保持现有 `host.createWorktree` 创建于 `<hostDataDir>/worktrees/`（分支 `wh/<session>/<slug>`）；若环境 API 可用且仅为非热池场景，可尝试 `{ kind: "existing", path }` 登记；否则记录 `backing = 'legacy_host', environment_id = null`。
4. **合并流水线（`workspace.worktree_merge` 与 `host/worktree/seed-and-merge.ts`）**：
   - 更新 `host/worktree/seed-and-merge.ts#mergeWorktree`：新增输入 `expectedBranch?: string`，强制调用 `listRegisteredWorktrees(repoPath)` 验证 `worktreePath` 确实属于 `repoPath` 的已注册 worktree，并验证：
     - 若 `backing === "bb_environment"`：当前分支 `=== expectedBranch` 且不等于目标主分支；
     - 若 `backing === "legacy_host"`：同时满足 `isManagedWorktreeBranch(branch)` 与 `assertManagedWorktreePath`。
   - 保留现有合入前/合入后 Anti-Goodhart 与 `protectedGlobs` 门禁及自动回滚保护。
   - `host/worktree/lifecycle.ts#listPluginWorktrees` 显式定位为 **`legacy_host` 遗留私有树扫描器**（并在文档与注释写明原生树由 SQLite `wh_worktree_meta` + `bb.sdk.environments.list` 统一管理）。
5. **清理流水线（`workspace.worktree_cleanup`）**：
   - 输入新增可选 `archiveThreads?: boolean`（默认 `false`）与 `force?: boolean`（默认 `false`）；
   - 当 `backing === 'bb_environment'` 且 `environmentId` 非空时：
     1. 分页查询未归档线程：`bb.sdk.threads.list({ environmentId, archived: false, limit: 100, offset })`（循环至 `page.length < 100`）；
     2. 依据真实 `threadStatusSchema`（`bb-plugin-sdk.d.ts:5148-5156`）判定在途运行态线程：`status === "active" || status === "pending" || status === "starting" || status === "stopping"`；若存在此类线程且 `force !== true`，fail-closed 抛出 `WORKTREE_HAS_ACTIVE_THREADS`（附具体 `threadId`）；
     3. 若存在其他未归档线程（`idle` / `error`）：当 `archiveThreads === true` 或 `force === true` 时先调 `bb.sdk.environments.archiveThreads({ environmentId })`，否则抛出 `WORKTREE_HAS_UNARCHIVED_THREADS` 提示用户先归档或传 `archiveThreads: true`；
     4. 调用 `bb.sdk.environments.delete({ environmentId })` 触发 BB 原生 teardown 删除目录与环境记录；
     5. 若 `deleteBranch !== false`：在对应 `hostId` 上检查该分支未被任何剩余 worktree 签出后删除分支（仅删该 worktree 专属分支，绝不删 `session.baseBranch`）；
     6. 更新 `wh_session_worktrees.state = "cleaned"`。
   - 当 `backing === 'legacy_host'` 时，走原有 `host.cleanupWorktree`（仍受 `assertManagedWorktreePath` 保护）。
6. **双向生命周期同步（终结幽灵记录）**：
   - 使用真实服务端订阅 API **`bb.sdk.subscribe({ event: "environment:changed", callback })`**（位于 `BbSdkAreas extends BbRealtime`，`bb-plugin-sdk.d.ts:23128`；注意 `bb.sdk` 为 bind-gated，须做防御性存在校验并将返回的 unsubscribe 句柄在 `runtime.dispose()` 中释放）：
     - `EnvironmentRealtimeEvent` 载荷为 `{ type: "changed", entity: "environment", id?: string, changes: readonly EnvironmentChangeKind[] }`（不含 `status`/`lifecycle`）；
     - 收到 `id` 命中 `store.findWorktreeByEnvironmentId(id)` 时：
       - 若 `event.changes.includes("environment-deleted")`，立即将对应 worktree 收敛为 `cleaned` 并写 `worktree_external_cleaned` 事件；
       - 若 `event.changes.includes("status-changed")`，调用 `bb.sdk.environments.get({ environmentId: id })`，若返回 404 或 `status === "destroyed"` / `lifecycle.phase === "destroyed"`，同样收敛为 `cleaned`；
   - 在 `session.status`、`workspace.worktree_list` 与启动对账中对未清理的 `bb_environment` 记录执行同样的懒核验兜底。

---

## 2. Pillar 2 — 多主机路由彻底去单态化

### 2.1 现状根因
除 `server.ts:102-141` 的 `let hostId` / `let lastProjectKey` 与 `bb-adapters.ts:78-90` 外，实测源码中存在 **10 处隐式单主机耦合或静默 `hosts[0]` 回退**：
1. `server/tiered-store.ts`、`server/playbook-store.ts`、`server/skill-pack-store.ts` 构造期绑定单一 `host`；
2. `server/bb-catalog.ts:65,95,139` 构造期绑定单一 `host`，且行 95 回退 `hosts[0]?.id`；
3. `server/mention-provider.ts:35,56,70,105` 依赖 `getDefaultProjectKey()` 与 `projects.list({ limit: 1 })`，未解析 `hostId`；
4. `server/tool-target.ts:20,29,32` 依赖 `getDefaultProjectKey()` 并硬编码 `"host_unresolved"`；
5. `server/run-target.ts:98-99` 跨主机回退 `ready[0].hostId`；
6. `server/agent-tools.ts:186`（`wh_gate(detect)`）漏透传 `target.hostId`；
7. `server/bb-adapters.ts:124,245` 保留 `"host_unresolved"` 哨兵且 `createSkillPort` 回退 `projects.list({ limit: 1 })`；
8. `server/session-service.ts`、`server/gate-service.ts`、`server/review-service.ts`、`server/workspace-service.ts` 全部持有构造期单态 `deps.host`；
9. `server/review-seat-spawner.ts` 与 `ReviewThreadPort` 隐式依赖 `getHostId()` 闭包；
10. `server/store-sqlite.ts:69-81` 的 `putSession` `ON CONFLICT(id) DO UPDATE` 不更新 `host_id` / `environment_id` / `origin_thread_id`，导致历史遗留会话的 `host_id` 懒回写静默失效。

### 2.2 目标接口设计
用显式 `WorkflowHostRouter` 全面替代进程级单态 `WorkflowHostPort`：

```ts
export interface WorkflowHostRouter {
  /** 返回绑定到指定 hostId 的纯 WorkflowHostPort 视图，绝不修改任何全局状态。 */
  forHost(hostId: string): WorkflowHostPort;
  /** 显式优先；无显式值时仅当恰好 1 台活跃主机（或测试注入 defaultHostId）时返回，否则 fail-closed 抛出 HOST_AMBIGUOUS。 */
  resolveDefaultHostId(preferredHostId?: string | null): Promise<string>;
  /** 订阅来自任意主机 daemon 的 host signal（事件载荷自带 hostId）。 */
  onSignal<K extends keyof typeof workflowHarnessHostSignals>(
    signal: K,
    handler: (event: { readonly hostId: string; readonly payload: SignalPayload<K> }) => void | Promise<void>,
  ): () => void;
  /** 订阅某台主机上插件 worker 的意外退出事件。 */
  onWorkerExit(handler: (event: { readonly hostId: string }) => void | Promise<void>): () => void;
}
```

### 2.3 全量解耦清单与 Fail-Closed 边界
1. **彻底删除进程级可变状态**：删除 `server.ts` 中的 `let hostId`、`let hostResolved`、`let lastProjectKey`、`WorkflowActionRuntime.getDefaultProjectKey()` 以及 `"host_unresolved"` 魔术哨兵（历史库中读到 `"host_unresolved"` 或 `""` 时视为未解析并走下方懒回写）。
2. **显式 SQLite 更新方法（修复 `ON CONFLICT` 静默丢更新）**：
   - 在 `store-sqlite.ts` 新增专用方法：
     - `updateSessionHostId(sessionId: string, hostId: string, environmentId?: string): void`
     - `rebindSessionOriginThread(sessionId: string, originThreadId: string, updatedAt: number): void`
3. **全链路改造清单**：
   - **4 个领域服务**（`session-service`、`gate-service`、`review-service`、`workspace-service`）：构造注入 `hosts: WorkflowHostRouter`，每次调 host 前使用 `resolveSessionHostId(session)` 获取确定 `hostId` 后调用 `deps.hosts.forHost(hostId).*`；若历史 session 缺有效 `hostId`，先通过 `bb.sdk.environments.get` 提取并调 `store.updateSessionHostId` 持久化；若仍缺失且活跃主机 `> 1`，抛出 `HOST_AMBIGUOUS`。
   - **`tiered-store.ts` / `playbook-store.ts` / `skill-pack-store.ts`**：构造注入 `hosts: WorkflowHostRouter`，`list`/`get`/`save`/`delete` 在操作 `project_repo` 作用域时接收可选 `hostId`（显式透传，缺省时通过 `hosts.resolveDefaultHostId()` 解析，绝不读全局缓存）。
   - **`bb-catalog.ts`**：接收 `hosts: WorkflowHostRouter`；仅当活跃主机唯一或显式传入 `hostId` 时调用 `hosts.forHost(hostId).openspecOp`，删除 `hosts[0]` 静默回退（多机且未指定 `hostId` 时 `openspecChanges` 返回空并附诊断提示，或按调用方环境 `hostId` 精确查询）。
   - **`mention-provider.ts`**：移除 `getDefaultProjectKey()` 与 `projects.list({ limit: 1 })` 盲猜，严格从 mention 上下文的 `projectId` / `environmentId` 解析 `(projectKey, repoPath, hostId)`；无项目上下文时仅返回 `builtin + global` 作用域资源。
   - **`run-target.ts` / `tool-target.ts` / `agent-tools.ts`**：移除 `run-target.ts:98-99` 的跨主机 `ready[0]` 回退（多台主机均有 ready 环境且无线程/目录锚定时报 `HOST_AMBIGUOUS`）；`wh_gate(detect)` 透传 `target.hostId`；`createSkillPort` 不再盲退 `projects.list({ limit: 1 })`（缺 `projectId` 直接返回 `[]`）。
   - **测试兼容包装**：`CreateWorkflowServerRuntimeOptions` 接受 `hosts?: WorkflowHostRouter` 或旧单测的 `host?: WorkflowHostPort`（内部自动包装为绑定 `defaultHostId ?? "host_local"` 的单机 `WorkflowHostRouter`）。

---

## 3. Pillar 3 — Gate 引擎升级：可取消、事件驱动、重载可续接、结构化证据与同指纹复用

### 3.1 `gate.cancel` 一等能力
- **新增动作**：`WORKFLOW_ACTIONS["gate.cancel"]`
  - 输入：`{ sessionId?: SessionId, ledgerId: string, reason?: string }`（免 `sessionId` 直接按 `ledgerId` 定位）
  - 输出：`{ sessionId: SessionId, ledger: GateLedgerRecord, cancelled: boolean }`
  - 入口：
    - Agent 工具：`wh_gate(action="cancel", ledgerId="gate_...", reason?="...")`
    - CLI：`bb workflow-harness gate cancel <ledgerId>`
    - Cockpit UI：`EvidenceSections.tsx` 的 `GatesBlock` 对 `status === "running"` 门禁展示 `@bb-ui/button`（`variant="destructive"`）「取消门禁」+ `ConfirmActionDialog`。
- **`session.finish` 联动**：新增可选参数 `cancelRunningGates?: boolean`（默认 `false` 仅告警；传 `true` 时在终态 `completed`/`abandoned` 一并取消全部运行中门禁并返回 `cancelledGateLedgerIds`）。

### 3.2 Detached Gate Worker + Disk Manifest（安全防 PID 复用、无竞态、重载不断联）
1. **打包兼容与内容寻址 Runner**：
   - 由于 `bb plugin build .` 将 `host.ts` 打包为单文件 `dist/host.js`，detached runner 代码以内联常量模板由 `host/gates/detached-runner-source.ts` 导出，按 SHA-256 前 8 位写入 `<hostDataDir>/jobs/runner-<sha8>.mjs`（仅在文件不存在时原子写入，天然避免插件升级后的旧脚本陈旧问题）。
   - 启动方式：`spawn(process.execPath, [runnerPath, manifestPath], { cwd: repoPath, detached: true, stdio: "ignore", env: { ...process.env, CI: "1", WORKFLOW_HARNESS_HOST: "1", ...(isElectronRuntime ? { ELECTRON_RUN_AS_NODE: "1" } : {}) } })`，启动后立即调用 **`child.unref()`**，绝不阻塞 host worker 优雅退出。
   - **跨平台命令执行与超时**：
     - POSIX：`spawn("/bin/sh", ["-c", command], { cwd, detached: true })`，超时/取消时向 `-child.pid` 发 `SIGTERM`，3s 后 `SIGKILL`；
     - Windows：`spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command], { cwd })`，超时/取消时执行 `taskkill /PID <child.pid> /T /F`；
   - **日志与上限一致性**：detached runner 内部沿用 10 MB 单文件上限（含完整 UTF-8 多字节安全截断）并把 `MAX_JOB_LOGS` 统一对齐为 **`64`**（与 `MAX_JOBS = 64` 一致，避免 manifest 指向已清理日志）。
2. **防 PID 复用与无竞态终态协议**：
   - **进程身份与心跳**：manifest（`<hostDataDir>/jobs/<jobId>.json`）记录 `{ version: 1, jobId, runId, nodeExecId, repoPath, pid, pgid, startToken, startedAt, heartbeatAt, processStartTime, commands, commandResults, currentIndex, logPath }`：
     - runner 每 2s 更新 `heartbeatAt`（写临时文件后 `renameSync`）并持有独占文件 `<jobId>.alive`；
     - 每次 `hostJobPoll` 或 `hostJobCancel` 在调用 `process.kill(pid, 0)` / 发信号前，先校验进程启动时间（POSIX `ps -o lstart= -p <pid>` 对比 `processStartTime`，Windows WMIC/PowerShell 或结合 `heartbeatAt` 活性窗口 `<= 15s`）：**身份不匹配绝不向陌生 PID 发信号**，若心跳超时且无 `.done.json` 则判定进程异常死亡。
   - **协作取消 + 原子单次终态文件（`<jobId>.done.json`）**：
     - `hostJobCancel` 先原子写入 `<jobId>.cancel` 哨兵文件；runner 每 250ms 检测哨兵并自行中止子进程、刷新日志后尝试写入 `<jobId>.done.json`；
     - 若 500ms 后 runner 未退出且进程身份校验通过，`hostJobCancel` 再对进程组发 `SIGTERM`（3s 后 `SIGKILL`）；
     - **单调终态仲裁**：任何路径写入最终状态（`succeeded` / `failed` / `cancelled`）一律使用 `openSync("<jobId>.done.json", "wx")`（POSIX `O_EXCL` 原子排他创建）。谁抢先创建成功谁就是唯一权威终态，彻底消灭 `hostJobCancel` 与进程自然结束之间的 manifest 覆写竞态。
     - 将 `lib/host-contract.ts` 中 `hostJobCancel` 的 `experimental_retryable` 设为 `false`（取消本身幂等读取 `.done.json`，但避免网络重试在非预期窗口重复发信号）。
3. **Host Worker 保活与 Signal 事件驱动**：
   - `host.ts` 必须将 `{ hostDataDir: context.experimental_paths.dataDir, retainWorker: () => context.experimental_retainWorker(), onProgress: emitJobProgress }` **同时传入 `hostJobStart` 与 `hostJobPoll`**（`hostJobCancel` 传入 `{ hostDataDir }`）；
   - `host-job-manager.ts` 维护按活跃观察任务计数的单一 `workerLease`：无论任务是刚 `hostJobStart` 创建，还是 `bb plugin reload` 后由 `hostJobPoll` 从磁盘重新接管，只要仍在运行即持有 `experimental_retainWorker()` 租约，全部结束后释放租约；
   - `host.ts#dispose()` 仅关闭内存观察器并释放 `workerLease`，**绝不杀死 detached gate 进程组**；
   - `server.ts` 订阅 `hosts.onSignal("jobProgress", ...)` 与 `hosts.onWorkerExit(({ hostId }) => gates.reconcileHost(hostId))`；
   - `gate-service.ts` 增加按 `ledgerId` 的单飞串行锁（`finalizeQueue`），防止 `gate.status` 轮询调用 `finalizeFromJob(..., false)` 与异步 `jobProgress` finished 信号调用 `finalizeFromJob(..., true)` 竞态吞掉调用方唤醒通知！
   - `gate-service.ts` 后台保底轮询降频至 `15,000 ms`（防 ephemeral signal 丢失）；`reconcileRunning()` 对失联/异常退出的 detached 任务标记 **`status: "failed"`**（修复现有 `gate-service.ts:278` 误标 `"cancelled"` 的问题）。

### 3.3 Host Schema 扩展、结构化证据与同指纹安全复用
1. **严格 Schema 更新（`lib/host-schemas.ts` & `lib/domain-types.ts`）**：
   - 新增 `GateCommandResultSchema`: `{ command, exitCode, durationMs, timedOut, failureExcerpt? }`；
   - `hostJobPollOutputSchema` 与 `jobProgressSignalSchema` 新增可选字段 `timedOut?: boolean`、`commandResults?: GateCommandResult[]`、`logPath?: string`、`status?: HostJobStatusValue`；
   - `GateLedgerRecordSchema` 新增可选字段 `commandResults?: GateCommandResult[]`、`reusedFromLedgerId?: string | null`；`gate-service.ts` 优先使用 `job.timedOut` 而非仅硬编码 `job.exitCode === 124`。
2. **Policy 单调性扩展（`lib/policy-schema.ts` & `lib/domain-types.ts`）**：
   - `GlobalPolicySchema` / `ProjectPolicySchema` 新增 `gateReuseMaxAgeMin: z.number().int().min(0).max(1440).default(60)`（`0` 表示禁用复用）；
   - 单调合并规则：项目配置**提高** `gateReuseMaxAgeMin`（超过全局上限）属于放宽策略，纳入 `RELAXATION_WARNING_FIELDS` 且受 `allowRelaxation` / `policy_relaxation` 护栏约束。
3. **同指纹安全复用条件（`gate.run` 新增 `force?: boolean`, `reuseIfFresh?: boolean`）**：
   - 仅当以下 **5 项全部成立** 时命中复用并返回 `reused: true`（写 `gate_reused` 事件）：
     1. `force !== true` 且 `reuseIfFresh !== false` 且 `policy.gateReuseMaxAgeMin > 0`；
     2. 同一 `sessionId`、同一 `tier`、同一 `repoPath`、同一 `commandSetHash`；
     3. **`diffTreeFingerprints(candidate.treeFingerprint, currentFingerprint, { includeIgnored: false }).length === 0`**（严格对齐 `lib/domain-types.ts:99-113` 与 `commit-guard.ts`：覆盖 `statusDigest`、`untrackedDigest`、`gitMetaDigest`、`externalSpecDigest?`，不因 `.gitignore`d 日志/WAL 产生假失效）；
     4. 该指纹上不存在更新时间晚于该 `passed` ledger 的**同 tier** 失败记录（跨 tier 的最新失败仍由 `commit-guard.ts` 独立拦截提交）；
     5. `now - (candidate.finishedAt ?? candidate.createdAt) <= policy.gateReuseMaxAgeMin * 60_000`。

---

## 4. Pillar 4 — 盲审硬只读隔离、持久化席位级超时状态机、非重入单飞锁与内容树增量复审

### 4.1 硬只读快照隔离（Host 层实现，彻底防主树并发误杀与软链越界）
- **新增 Host RPC 方法**（`lib/host-contract.ts` + `host/worktree/review-snapshot.ts`）：
  - `createReviewSnapshot({ repoPath, roundId, maxUntrackedFileBytes?, maxUntrackedTotalBytes? }) -> { snapshotPath, headSha, snapshotTreeSha, snapshotDigest, skippedUntrackedCount }`
  - `cleanupReviewSnapshot({ repoPath, snapshotPath }) -> { cleaned: boolean }`
  - `pruneReviewSnapshots({ maxAgeMs, activeRoundIds }) -> { prunedCount: number }`（由服务端 `bb.background.schedule` 每日按各活跃 `hostId` 经 Host RPC 派发，绝不在 server 侧直接碰本地文件系统！）
- **安全构建与清理细节**：
  1. 快照根目录严格限定在 `<hostDataDir>/review-snapshots/<sanitizedRoundId>`；
  2. 执行 `git worktree add --detach <snapshotPath> HEAD`（仅签出 Git 追踪文件，零 `node_modules` / `dist/` / `target/` 拷贝）；
  3. 同步未提交变更：
     - 追踪变更：调用 `git stash create`；若返回非空 `stashSha`，在 `snapshotPath` 内执行 `git stash apply --index <stashSha>`（实测完美保留 staged+unstaged `MM`、staged delete、binary、staged-only）；若因极罕见冲突失败，退化使用 **`git diff --binary HEAD`** + `git apply --binary`；
     - 非忽略 untracked 文件：按单文件 `<= 2 MB`、总计 `<= 32 MB` 拷贝（跳过软链越界，超限计数记入 `skippedUntrackedCount`）；
  4. **计算内容树 SHA（`snapshotTreeSha`）供多轮增量复审**：在 `snapshotPath` 内使用临时 `GIT_INDEX_FILE` 执行 `git add -A && git write-tree` 生成不可变 `snapshotTreeSha`，并写入轻量引用 `refs/wh-review/<sessionId>/<roundId>`（防止 `git gc` 回收，在 `session.finish` 与 `pruneReviewSnapshots` 时一并清理）；
  5. **软链安全的只读提示**：仅对 **`lstatSync(p).isFile()`**（严禁对 `isSymbolicLink()` 调用 `chmodSync`，防沿软链修改仓库外文件权限！）且非 git 内部目录的普通文件记录原 mode 并在清理前统一 `chmod 0o644` 恢复（保障 macOS/Linux/Windows 均能干净删除）；
  6. **只读完整性校验改为 Fail-Closed**：修复现有 `review-service.ts:288` 在 `afterDigest === null` 时静默放行的隐患——当快照/工作树被损坏（如席位删了 `.git`）导致 `captureReadonlyDigest` 返回 `null` 时，一律视为 `READONLY_VIOLATION` 失败；
  7. **Prompt 与 Skill 兼容修正**：
     - `kernel/review-prompt.ts` 显式告知席位：当前位于**无 `node_modules` / 构建产物的隔离只读快照**，只做代码静态审查与只读检索，**严禁执行 `npm install` / 构建或修改文件**（测试验证由父线程 `wh_gate` 负责）；
     - `server/review-seat-spawner.ts` 解析 skills 时始终传入 `session.environmentId`（而非因快照 `repoPath` 置空成 `null`），保证项目级 skill 正常加载；
  8. **降级模式**：`review.start` 支持 `isolationMode?: "snapshot" | "inplace"`（默认 `"snapshot"`）；当 `repoPath` 非 git 仓库、无初始 commit（unborn HEAD）或显式指定 `"inplace"` 时退化为主树 `readonlyDigest` 检查。

### 4.2 按席位持久化两段超时状态机 + 级联保留 `instructions`
1. **将截止时间下沉至席位级（修复级联立即超时与兄弟席位被静默延期）**：
   - `wh_review_round_runtime`（轮次级）仅存不变配置与总天花板：`round_id, instructions, isolation_mode, snapshot_path, snapshot_tree_sha, prev_round_id, prev_round_tree_sha, diff_spill_path, soft_timeout_min, hard_timeout_min, round_hard_cap_at`。
   - `wh_review_seat_meta`（席位级）存每个席位独立生命周期：`seat_id, soft_deadline_at, hard_deadline_at, nudged_at, cascade_reason`。
2. **合法的超时窗口夹紧公式**：
   - 常量 `MIN_CASCADE_WINDOW_MS = 2 * 60_000`（剩余轮次总预算不足 2 分钟时不再盲目级联）；
   - 若 `policy.maxActiveDurationMin === 1`：跳过软催促（`soft_deadline_at = null`），`hard_deadline_at = now + 60_000`；
   - 若 `policy.maxActiveDurationMin >= 2`：`softTimeoutMin = clamp(input.softTimeoutMin ?? 12, 1, policy.maxActiveDurationMin - 1)`，`hardTimeoutMin = clamp(input.hardTimeoutMin ?? Math.min(policy.maxActiveDurationMin, softTimeoutMin + 6), softTimeoutMin + 1, policy.maxActiveDurationMin)`，保证严格 `softTimeoutMin < hardTimeoutMin`（绝不出现 soft == hard 零宽限期）。
3. **两段状态机与级联上下文保真**：
   - **Soft Deadline**：`now >= seat.softDeadlineAt && seat.nudgedAt === null` → 在 `roundId` 锁内发 steer 催促，落盘 `nudged_at = now`，排程该席位 `hardDeadlineAt`；
   - **Hard Deadline**：`now >= seat.hardDeadlineAt && seat.status === "running"` → 在 `roundId` 锁内校验 `round_hard_cap_at - now >= MIN_CASCADE_WINDOW_MS`，执行 `handleThreadFailedLocked`（将超时席位标 `stale` 并派生 `fence + 1` 新席位授予新独立 `soft_deadline_at`/`hard_deadline_at` 且封顶 `round_hard_cap_at`，或在预算不足/无候选模型时结案 `incomplete`），**释放锁后再异步调用 `threads.stop(oldSeat.threadId)`**；
   - **级联保真**：替换席位时强制从 `wh_review_round_runtime` 读取 `instructions`、`snapshot_path`、`diff_spill_path`，绝不丢失首轮审查指令也不重复生成快照；
   - **重启恢复**：`rearmTimer(roundId)` 遍历该轮所有 `running` 席位的 `wh_review_seat_meta`，按 `Math.max(0, nextDeadline - now)` 排程，过期即触发。

### 4.3 非重入 `roundId` 单飞串行队列（零自死锁、零双级联竞态）
- 在 `server/review-lifecycle.ts` 实现 `createKeyedSerialQueue()`，并严格执行**内外分层规范**：
  1. 公开入口（`submitReview`, `handleThreadIdle`, `handleThreadFailed`, `cancel`, `handleSoftTimeout`, `handleHardTimeout`）负责解析 `roundId` 并进入 `roundQueue.runExclusive(roundId, ...)`；
  2. 所有内部流转一律调用无锁后缀助手（`handleThreadFailedLocked`, `trySettleRoundLocked`, `cancelLocked`），**严禁持锁函数再次调用 `runExclusive(roundId)`**（彻底消除自死锁）；
  3. `handleThreadIdle` / `handleThreadFailed` 仅用 `threadId` 定位 `roundId` 拿锁，**入锁后必须重新查询 `store.findActiveSeatByThread(threadId)` 与 `store.getReviewRound(roundId)`**，使同时到达的 `thread.failed` + `turn.failed` 第二次调用自动成为幂等空操作；
  4. **耗时外部停止操作移出锁外**：`cancel` 与 `handleHardTimeout` 先在锁内完成 SQLite 状态落盘（席位标 `cancelled`/`stale`），释放锁后再 `await Promise.allSettled(stopIds.map(id => threads.stop(id)))`，绝不因 30s stop RPC 阻塞 `submitReview`。

### 4.4 内容树增量复审 + 符号锚点稳定 Finding 身份
1. **基于 `snapshot_tree_sha` 的真实增量复审（完美覆盖未提交复审循环）**：
   - Round 2+ 查找同 session 上一轮已完成轮次的 `prev_round_tree_sha`（若存在且 `prev_round_tree_sha !== currentSnapshotTreeSha`）：
   - 调用 `host.readDiff` 对比 `prev_round_tree_sha` 与当前 `snapshot_tree_sha`（纯 Git 树对象 diff，无论 `HEAD` 是否移动过都 100% 精准！），将「Since Previous Round」修复增量优先内联到席位 prompt，全量 `diffBaseRef..current` 保持摘要 + `diffSpillPath`。
2. **符号锚点（`symbolAnchor`）全链路闭环**：
   - `FindingPayloadSchema`（`lib/domain-types.ts:134`）与 `FindingStateSchema` 新增可选 `symbolAnchor?: string | null`（<= 160 字符）；
   - `kernel/review-prompt.ts`（`buildReviewVerdictContractText` 与 `buildReviewVerdictExample`）明确说明可选 `symbolAnchor` 字段；
   - 新增批量 Host RPC `extractSymbolAnchors({ repoPath, locations: readonly { file, line }[] }) -> { anchors: Record<string, string | null> }`（单次结案最多 1 次 RPC，向上回溯 `<= 80` 行匹配最近函数/类/方法声明）；
   - 持久化至 `wh_finding_meta(session_id, finding_key, symbol_anchor)` 并在 `store-sqlite.ts#listFindings` 中 `LEFT JOIN`；
   - `kernel/finding-reducer.ts` 同时升级 **`findMatch` 与 `payloadMatchesTarget`**（保障跨席位否决 cross-seat veto 同样识别 `symbolAnchor`）：
     1. 显式 `chainKey` 精确相等；
     2. 同文件（忽略大小写）+ 非空 `symbolAnchor` 相等 + `titleSimilarity >= 0.45`；
     3. 同文件 + `|lineA - lineB| <= 5` + `titleSimilarity >= 0.5`。

---

## 5. Pillar 5 — 轻量 Wave 血缘只读聚合与安全交棒

### 5.1 Wave 血缘只读聚合
1. **自动关联与显式参数**：
   - `session.start` 新增可选 `parentSessionId?: SessionId`、`waveLabel?: string`（<= 80 字符）、`scopeGlobs?: string[]`（<= 32 条），落盘 `wh_session_lineage`；
   - 未传 `parentSessionId` 且有 `threadId` 时，best-effort 调 `bb.sdk.threads.experimental_listAncestors({ threadIds: [threadId] })` 找最近活跃祖先 session 自动关联。
2. **只读聚合查询与已归档阻塞泳道可见性**：
   - `session.status` 合并两个来源（上限 24 条）：
     - `store.listChildSessionsByParent(session.sessionId)`；
     - `bb.sdk.threads.experimental_listDescendants({ threadIds: [session.originThreadId], includeArchived: true, includeHidden: false })` → `store.listSessionsByOriginThreads(descendantIds)`；
   - 过滤展示规则：未归档子孙线程对应的最近 session 全部保留；**已归档子孙线程仅当仍存在 `active` 会话、未闭环 P0/P1 findings 或未清理 worktree 时保留**（防遗漏阻塞项，同时不污染日常视图）；
   - 聚合 `auditStatus` 仅用纯 DB 快照摘要（零跨主机 git RPC，延迟 `< 50 ms`）。
3. **1,500 字符 `concise` 预算硬保障**：
   - `server/agent-format.ts#formatSessionDetail` 优先输出核心行（`session`/`audit`/`latest_worktree [NEEDS CLEANUP]`/`next`），在剩余字符预算内最多输出 **前 4 条** `wave_lanes` 紧凑行（超额折叠为 `... (+N lanes; use format="detailed")`），确保总长严格 `<= 1,500` 字符且绝不裁掉 `latest_commit` 与 `next:`。
   - Cockpit `SessionCockpitView` / `SessionThreadTab` 用 `@bb-ui/collapsible` 渲染「子泳道总览」。

### 5.2 安全受控的跨父线程交棒（`session.rebind`）
- **新增动作**：`WORKFLOW_ACTIONS["session.rebind"]`
  - 输入：`{ sessionId: SessionId, targetThreadId?: string }`（**明确不提供 `includeChildLineage`**，避免误劫持子泳道线程的独立门禁/盲审唤醒！）
  - 输出：`{ session: SessionSummary, previousOriginThreadId: string | null, handoffSummary: string }`
  - **严格安全校验**：
    1. 解析 `resolvedTarget = input.targetThreadId ?? caller.threadId`，为空报 `MISSING_TARGET_THREAD`；
    2. 校验 `store.findAnySeatByThread(resolvedTarget) === null`（禁止绑定到受管盲审席位线程）；
    3. 调用 `bb.sdk.threads.get({ threadId: resolvedTarget })`（离线测试桩无此方法时跳过远程校验）：要求线程**存在、`deletedAt === null`、`archivedAt === null`、且 `thread.projectId === session.projectId`**（防止跨项目或悬空幽灵绑定）；
    4. 调用专用方法 `store.rebindSessionOriginThread(session.sessionId, resolvedTarget, now)` 持久更新 `origin_thread_id`，写入 `session_rebound` 审计事件。

---

## 6. Pillar 6 — Anti-Goodhart 分语言双流词法守卫与真实契约接通

### 6.1 跨 Host RPC 契约接通与严重级对齐
1. **补齐 Host RPC 传输通道**：
   - `lib/host-schemas.ts#evaluateAntiGoodhartInputSchema` 新增可选 `frozenSiblingScopes` schema（含 `scope: string[]`, `postSubmitFileHashes: Record<string, string>`, `label?: string`）；
   - `host.ts:79-86` 显式向 `evaluateAntiGoodhart` 转发 `frozenSiblingScopes`。
2. **`wh_session_scope_hashes` 完整生命周期（防永久 P0 误锁）**：
   - 仅当 session 在 `wh_session_lineage` 声明了非空 `scopeGlobs` 时启用；
   - **写入/刷新**：每次该 session 执行 `workspace.commit` 或 `workspace.checkpoint` 后，调用 `host.captureScopedFileHashes({ repoPath, scopes: scopeGlobs, includeUntracked: true })` 覆盖写入 `wh_session_scope_hashes(session_id, repo_path, hashes_json, updated_at)`；
   - **自动失效清理**：当 session 进入终态（`completed` / `abandoned`）或被归档/重绑至不同目录时立即删除其 `wh_session_scope_hashes` 行；
   - **读取范围**：仅收集同 `repoPath` 下其他 **`status IN ('active', 'awaiting_signoff')`** 且声明了非空 `scopeGlobs` 且已存有 `hashes_json` 的兄弟会话。
3. **对齐 P0 拦截与 P1 透传（不再静默吞掉 P1 违规）**：
   - **P0 硬拦截**：`protected_path`、`test_skipped`、`test_only`、`frozen_sibling_*`；当本 session 显式声明了非空 `scopeGlobs` 时，无精确单文件 justification 的 `out_of_scope` 升级为 **P0** 拦截（未声明 `scopeGlobs` 时不触发）；
   - **P1 显式透传**：`test_deleted`、`test_todo`、`threshold_relaxed`、`assertions_reduced` 不再被 `workspace.commit` 的 `.filter(v => v.severity === "P0")` 静默丢弃——写入 `CommitOutput.warnings`、`SessionAudit` 与 `local_commit_created` 事件，并自动注入下轮盲审 prompt 提醒复核（同时提供可选策略项 `policy.blockTestDeletion?: boolean`，默认 `false`，开启时无 justification 删测试升级为 P0）；
   - **跨 Commit 删测试防误报**：扫描 `test_deleted` 时给 `git diff --diff-filter=D` 传入 **`-M`（开启重命名检测）** 避免测试文件重构改名误报；并且已在本 session 早期提交中带合法 justification 删除的文件不再于后续提交重复报警。

### 6.2 分语言零依赖双流词法剥离器（`host/gates/code-lexer.ts`）
1. **双流输出彻底修复 `@ts-ignore` 失效缺陷**：
   - `lexSourceForAudit(source: string, filePath: string): { readonly codeLines: readonly string[]; readonly commentLines: readonly string[] }`；
   - 两条流与原文保持严格 **1:1 行号对齐**（换行符原样保留，被剥离区间以空格填充）：
     - `codeLines`：剥离注释与字符串字面量，仅保留真实代码 token → 跑 `TEST_SKIP_PATTERNS`、`THRESHOLD_PATTERN`、`as any`、`as unknown as`；
     - `commentLines`：仅保留注释内容（字符串字面量里的 `"@ts-ignore"` 已被剥离！）→ 跑 `@ts-ignore` / `@ts-nocheck` / `@ts-expect-error` 指令检测。
2. **分语言状态机（严禁混用单一 C-family 规则）**：
   - **JS / TS / TSX / MJS / CJS**：显式维护模板字符串 `${ ... }` 嵌套花括号深度栈，结合前一个非空白 token 类别判定 `/` 是正则字面量还是除法运算符（防止 `a / b; it.skip(); c / d` 绕过！）；
   - **Rust (`.rs`)**：支持嵌套块注释 `/* /* */ */`、带 `#` 计数的原始字符串 `r#"..."#` / `br##"..."##`、以及精确区分字符字面量 `'a'` / `'\\n'` 与生命周期标注 `'a` / `'static` / `'_`（绝不把 `&'a str` 误开为未闭合字符串）；
   - **Go (`.go`)**：支持反引号原始字符串 `` `...` ``（无 `\` 转义、无 `${}` 插值）、双引号字符串、rune、行/块注释；
   - **Java / Kotlin / C#**：支持行/块注释、单/双引号与三引号文本块 `"""..."""`；
   - **Python (`.py`)**：支持 `#`、单/双/三引号及 `r/b/f/u` 前缀组合。
3. **精准行号追踪与断言净降 P1 提示**：
   - 升级 `host/gates/anti-goodhart.ts#collectAddedLines` 并新增 `collectDeletedLines`：完整解析 unified diff 的 `@@ -oldStart,oldCount +newStart,newCount @@` hunk 头，记录每条新增/删除行的精确 `(file, lineNumber, text)`；
   - 对被修改的测试文件按有界读取（`<= 512 KB`，超限时退化为单行词法剥离）使用 `lexSourceForAudit` 按精确 `lineNumber` 取净化行；
   - `assertions_reduced` 覆盖 JS/TS/Go/Rust/Java/Python（含 `^\s*assert\b`、`pytest.raises`），当单文件删除断言 `>= 3`、净减少 `>= 50%`，且同文件新增行中**未引入**表格驱动/循环断言特征（`for (` / `for ` / `.each(` / `test.each` / `it.each`）时，发出 P1 预警。

---

## 7. Pillar 7 — Action 穷尽式路由、类型感知 CLI、大文件拆壳与 4 分区结构治理

### 7.1 Action 路由与 CLI 务实精简
1. **穷尽式 Action Handler Table（`server/action-router.ts`）**：
   - 用 `Record<WorkflowActionName, ActionHandler>` 替代手写 `switch (name)`，TypeScript 编译期强制穷尽所有已注册动作；
   - `lib/action-types.ts#defineAction` 增加可选 `cliPositional?: (token: string) => Record<string, unknown>` 元数据（消除 `cli-register.ts:116-129` 的硬编码 `if/else` 分发）；
   - **保持所有已有 CLI 命令路径 100% 向后兼容**（例如 `workflow-harness session catalog` 保持不变，不做破坏性改组）。
2. **修复 `server/cli-register.ts`（现有 139 行）的类型感知参数解析**：
   - 现状第 71 行对所有 `--flag` 无条件 `JSON.parse(raw)` 会把 `--task 123` 误转成数字 `123` 导致 `z.string()` 校验失败；
   - 改为读取目标动作 Zod input schema 的字段期望类型（递归解包 `optional`/`nullable`/`default` 并兼容 `z.discriminatedUnion`，如 `policy.update`）：仅当字段允许 `number`/`boolean`/`array`/`object` 时才尝试 `JSON.parse`，纯 `string` 字段始终保留原始字符串。
3. **保持严格 ACI 4+1 工具外壳 + 新增可选参数清单**：
   - 拆分 `server/tool-schemas.ts`（纯 Zod 输入 schema），仅在 `server/agent-tools.ts` 抽取共享 `dispatchToolAction`；
   - 新增工具参数（全部可选，保持既有调用 100% 兼容）：
     - `wh_session`：`action` 新增 `"rebind"`；`start` 新增 `parentSessionId`, `waveLabel`, `scopeGlobs`；`finish` 新增 `cancelRunningGates`；`status` 新增 `includeDescendants`；`rebind` 接受 `sessionId`, `targetThreadId?`。
     - `wh_gate`：`action` 新增 `"cancel"`（接受 `ledgerId`, `sessionId?`, `reason?`）；`run` 新增 `force`, `reuseIfFresh`。
     - `wh_review`：`start` 新增 `isolationMode`, `hardTimeoutMin`。
     - `wh_workspace`：`worktree_cleanup` 新增 `archiveThreads`, `force`；`commit` 新增 `justifications`。
     - `wh_submit_review`：finding 对象新增可选 `symbolAnchor`。
   - 同步精简 `skills/workflow-harness/SKILL.md`，硬保 `<= 60` 行且 `<= 3,072` 字节（通过 `test/v2-server-e2e-and-aci.test.ts:459-462` 校验）。
4. **大文件拆壳（全员远离 500 行单文件红线）**：
   - `server/review-service.ts`（476L）→ 拆出 `server/review-lifecycle.ts`（单飞锁 + 席位级超时状态机）与 `server/review-snapshot.ts`（只读快照与内容树管理）；
   - `server/session-service.ts`（458L）→ 拆出 `server/wave-aggregator.ts`（血缘聚合 + `session.rebind`）；
   - `server/agent-tools.ts`（473L）→ 拆出 `server/tool-schemas.ts`。

### 7.2 结构预算 4 分区升级（`scripts/check-structure.mjs` & `test/gates.test.ts`）
- 现状实测：`controlPlane = 8,728`、`host = 4,007`、`ui = 4,529`（含 `hooks/ = 1,005`）、`styles.d.ts = 1`、`total = 17,265`。
- 改造规则：
  - 将根级纯类型声明文件 `*.d.ts`（如 `styles.d.ts`）归入 `ui` 分区（或从运行时行统计排除），确保 **`other === 0`** 恒成立；
  - 同步更新 `test/gates.test.ts:74` 的分区断言名称（`partition "controlPlane"`）并补全 `ui` 与 `host` 超限拒止单测；
  - 维持 **`MAX_FILE_LINES = 500` 零豁免**：

| 分区 | 涵盖目录 / 入口 | 现状基线（行） | 新预算上限（行） |
| --- | --- | --- | --- |
| `controlPlane` | `lib/`、`kernel/`、`server/`、`server.ts`、`host.ts` | `8,728` | `10,400`（Wave 3 终态上限） |
| `host` | `host/` | `4,007` | `5,500` |
| `ui` | `app.tsx`、`hooks/`、`components/`、`styles.d.ts` | `4,530` | `5,000` |
| `total` | 全部生产 `.ts/.tsx` 文件总和 | `17,265` | `20,500`（Wave 3 终态上限） |

---

## 8. SQLite Append-Only 持久化与 Store 查询清单（从 Migration 索引 47 起追加）

### 8.1 新增侧表 DDL（全部 `CREATE TABLE IF NOT EXISTS`，现有 `0..46` 字节不变）
```sql
-- [47] Pillar 1: Native BB Environment backing for worktrees
CREATE TABLE IF NOT EXISTS wh_worktree_meta (
  worktree_id TEXT PRIMARY KEY,
  environment_id TEXT,
  host_id TEXT,
  backing TEXT NOT NULL DEFAULT 'legacy_host'
);
CREATE INDEX IF NOT EXISTS idx_wh_worktree_meta_env ON wh_worktree_meta(environment_id);

-- [49] Pillar 3: Gate structured command evidence & reuse provenance
CREATE TABLE IF NOT EXISTS wh_gate_ledger_evidence (
  ledger_id TEXT PRIMARY KEY,
  command_results_json TEXT,
  reused_from_ledger_id TEXT
);

-- [50] Pillar 4: Review round runtime config, snapshot, & content-tree incremental diff
CREATE TABLE IF NOT EXISTS wh_review_round_runtime (
  round_id TEXT PRIMARY KEY,
  instructions TEXT,
  isolation_mode TEXT NOT NULL DEFAULT 'inplace',
  snapshot_path TEXT,
  snapshot_tree_sha TEXT,
  prev_round_id TEXT,
  prev_round_tree_sha TEXT,
  diff_spill_path TEXT,
  soft_timeout_min INTEGER,
  hard_timeout_min INTEGER,
  round_hard_cap_at INTEGER
);

-- [51] Pillar 4: Per-seat persistent timeout state
CREATE TABLE IF NOT EXISTS wh_review_seat_meta (
  seat_id TEXT PRIMARY KEY,
  soft_deadline_at INTEGER,
  hard_deadline_at INTEGER,
  nudged_at INTEGER,
  cascade_reason TEXT
);

-- [52] Pillar 4: Finding symbol anchor metadata
CREATE TABLE IF NOT EXISTS wh_finding_meta (
  session_id TEXT NOT NULL,
  finding_key TEXT NOT NULL,
  symbol_anchor TEXT,
  PRIMARY KEY(session_id, finding_key)
);

-- [53] Pillar 5 & 6: Session wave lineage & declared scope globs
CREATE TABLE IF NOT EXISTS wh_session_lineage (
  session_id TEXT PRIMARY KEY,
  parent_session_id TEXT,
  wave_label TEXT,
  scope_globs_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_wh_session_lineage_parent ON wh_session_lineage(parent_session_id);

-- [55] Pillar 6: Frozen sibling scope hashes for active parallel sessions on same repo
CREATE TABLE IF NOT EXISTS wh_session_scope_hashes (
  session_id TEXT PRIMARY KEY,
  repo_path TEXT NOT NULL,
  hashes_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wh_session_scope_hashes_repo ON wh_session_scope_hashes(repo_path);
```

### 8.2 `server/store-sqlite.ts` 必改 JOIN 与新增查询方法
- **JOIN 升级**：
  - `GATE_SELECT` 追加 `LEFT JOIN wh_gate_ledger_evidence e ON e.ledger_id = g.id`；
  - `ROUND_SELECT` 追加 `LEFT JOIN wh_review_round_runtime rt ON rt.round_id = r.id`；
  - `listSeatsForRound` / `findActiveSeatByThread` 追加 `LEFT JOIN wh_review_seat_meta sm ON sm.seat_id = s.id`；
  - `listFindings` 追加 `LEFT JOIN wh_finding_meta fm ON fm.session_id = f.session_id AND fm.finding_key = f.finding_key`；
  - `listWorktrees` 追加 `LEFT JOIN wh_worktree_meta wm ON wm.worktree_id = w.id`；
  - `getSession` / `listSessions` 关联或按需读 `wh_session_lineage`。
- **新增查询与专用更新方法**：
  - `updateSessionHostId(sessionId, hostId, environmentId?)`
  - `rebindSessionOriginThread(sessionId, originThreadId, updatedAt)`
  - `findWorktreeByEnvironmentId(environmentId)` & `listOpenWorktrees()`
  - `listChildSessionsByParent(parentSessionId)` & `listSessionsByOriginThreads(threadIds)`
  - `putSessionLineage(...)` / `getSessionLineage(sessionId)`
  - `putSessionScopeHashes(...)` / `deleteSessionScopeHashes(sessionId)` / `listActiveSiblingScopeHashes(repoPath, excludeSessionId)`
  - `putReviewSeatMeta(...)` / `putFindingMeta(...)`

---

## 9. 分波次实施路线图与验证矩阵

### 9.1 交付波次（每波次独立可验证、可回滚、零功能回退）

| 波次 | 涵盖内容 | 关键交付物 | 必过验证门禁 |
| --- | --- | --- | --- |
| **Wave 0：底座解耦** | Pillar 7 + Pillar 2 | Action Handler Table、类型感知 CLI 解析（含 `z.discriminatedUnion` 兼容）、大文件拆壳、4 分区结构门禁（更新 `test/gates.test.ts`）、`WorkflowHostRouter` 全链路去单态 `hostId`/`lastProjectKey`、专用 `updateSessionHostId` SQL | 双主机 mock 并发测试证明 Session A/B 零串机、多机无锚定报 `HOST_AMBIGUOUS`；`cli-register` `--task 123` 保留字符串且 `policy.update` 正常解析；`npm run check` 全绿 |
| **Wave 1：执行底座可靠化** | Pillar 3 | `gate.cancel`（Agent+CLI+Cockpit UI）、`experimental_retainWorker()`（`hostJobStart`+`hostJobPoll`）、`jobProgress` signal + `onWorkerExit`、Detached Gate Worker + 内容寻址 runner + `child.unref()` + 进程身份校验 + `<jobId>.cancel` + `O_EXCL` `.done.json`、`commandResults`/`timedOut` schema、`gateReuseMaxAgeMin` 策略项、`diffTreeFingerprints` 同指纹复用、`ledgerId` 单飞锁 | 实测 `dispose()` 不杀 detached gate 且模拟重载后 `reconcileRunning` 续接并唤醒；`gate.cancel` 杀进程组且不误杀陌生 PID；`gate.status` 与异步 finished 竞态不吞唤醒；同指纹复用与 1 字节漂移失效单测通过 |
| **Wave 2：隔离与原生统一** | Pillar 1 + Pillar 4 | BB 原生 `git-worktree` 热池创建 + 原地 `reset --hard` 零分支漂移 + `bb.sdk.subscribe("environment:changed")` + 分页线程态拦截 + `mergeWorktree` 注册校验；只读快照 `createReviewSnapshot`（`lstatSync` 软链安全 + `--binary` 退化 + `pruneReviewSnapshots` RPC + fail-closed `afterDigest === null`）、席位级两段超时状态机、非重入 `roundQueue`、`snapshot_tree_sha` 内容树增量复审、级联保真 `instructions`、`symbolAnchor` 全链路 | 盲审期间改主树不误杀 `READONLY_VIOLATION`；软链目标权限不受 `0o444` 影响；binary diff 退化与未提交复审增量 diff 实测通过；席位硬超时级联赋予新截止时间且 `roundQueue` 零死锁、`thread.failed`+`turn.failed` 零双级联；BB Environment 创建/外部销毁同步/在途线程阻断测试通过 |
| **Wave 3：多泳道协同与语义守卫** | Pillar 5 + Pillar 6 | `wh_session_lineage`、Wave 血缘只读聚合（含已归档阻塞泳道）、1,500 字符预算内 TOON 渲染、`session.rebind` 安全校验、Cockpit 子泳道折叠面板；`frozenSiblingScopes` Host RPC 接通 + `wh_session_scope_hashes` 生命周期、`code-lexer.ts` 分语言双流词法器、hunk 行号追踪、`-M` 删测试与 P1 透传 | 多层父子线程 Wave 聚合与预算测试；`rebind` 防跨项目/归档/席位提权；对抗词法单测覆盖 JS 正则/模板栈、`@ts-ignore` 注释流命中+字符串零误报、Rust `'a` 生命周期与 `r#"..."#`、Go 反引号、Python 三引号与 `assert`；并行兄弟冻结文件被改触发 P0 拦截 |

### 9.2 发布前全仓门禁
1. `cd plugins/workflow-harness && npm run check`（`typecheck`, `typecheck:strict`, `biome lint`, `check-boundaries`, `check-structure`, `node --test`, `bb plugin build .`）退出码 0。
2. 仓库根目录 `npm run check`（`check:sanitize` + `check:ui` + `check:repo` + `check:licenses`）退出码 0。
3. `skills/workflow-harness/SKILL.md` 满足 `<= 60` 行与 `<= 3,072` 字节；同步更新 `docs/ARCHITECTURE.md` 与 `PLUGIN_OVERVIEW.md`。
4. 实机 `bb plugin install . --yes && bb plugin reload workflow-harness` 验证真实 BB 环境与原生 `git-worktree` 行为。
