# Concierge v4 深度开源源码调研与体验演进蓝图

> 调研日期：2026-12-04 · 适用插件：[`plugins/concierge/`](../plugins/concierge/PLUGIN_OVERVIEW.md)  
> 本文基于真实的移动端远程隧道体验痛点与开源 Personal Agent（`nightly-labs/openbot`、`paperclipai/paperclip`、`craft-ai-agents/craft-agents-oss`、`NousResearch/hermes-agent`、`agent0ai/agent-zero`、`lobehub/lobe-chat`、`openclaw/openclaw`）源码/PR 细节拆解，明确 Concierge v4 在**死守既有架构护城河**的前提下需要吸收落地的具体工程设计。

---

## 一、真实使用痛点诊断（Mobile 远程访问 & 多机/模型体验）

### 1. 手机远程每次点进页面都重新加载（Loading / Skeleton 闪烁）

- **现状根因（与远程隧道无关，主要是前端数据层架构缺失）**：
  1. `plugins/concierge/hooks/use-concierge-data.ts` 的 8 个数据 Hook 均采用组件内部局部 `useState(null)` + `useState(true)`。
  2. `ConciergeWorkbenchPage` 在切换子路由（`today` ↔ `tasks` ↔ `briefings` ↔ `routines` ↔ `usage` ↔ `agent` ↔ `channel`）时直接卸载旧视图组件、挂载新组件，状态瞬间清空。
  3. 每次进入任何页面都要等待远程隧道完整往返一次 RPC 后才退出骨架屏，造成「每次点击都从头加载」的卡顿错觉。
  4. 服务端多处变更调用 `publishAll()` 广播全部 5 个 realtime 频道，在弱网下引发无谓的多视图连锁重拉。

- **开源标杆一线工程实践**：
  - **`nightly-labs/openbot` PR `#17893`（`channels-controller.ts`）**：
    - **非驱逐热缓存规则（Non-evicting `keptPages`）**：后台收到频道或状态更新事件时，**绝不删除已缓存的页面数据**，而是保留最近访问的热页（LRU 上限 6–8 页），用户切回瞬间先零延迟渲染旧快照，再在后台按版本号合并更新或并行拉取最新数据。
    - **并行首屏读取**：点击切换频道/助理时，清单读取与详情读取并行发起，不串行阻塞。
  - **`nightly-labs/openbot` `PRIVACY.md` & `workspace-cache.ts`**：
    - 移动端本地持久化每个工作区近期概览、助理列表与最新消息窗口，启动或切回后台立即命中缓存（零白屏/零骨架屏），服务器响应后静默平滑替换；同时在离线/弱网发送前保留本地输入草稿。
  - **BB Host SDK 原生能力**：
    - 结合模块级 SWR 热缓存 + 版本化 `localStorage` 预热快照（仅非敏感摘要、带 LRU 上限）+ 顶部非阻塞微弱刷新指示，将二跳切页延迟降至 **0ms 瞬切**；同时为移动端聊天与频道输入框提供本地草稿持久化。

### 2. 多机器环境下的 Bot 固定与无缝切换（Machine Pinning）

- **现状短板**：
  - `server/service.ts` 中的 `resolveHostAndPersonalProject()` 盲目选取 `bb.sdk.hosts.list()` 返回的首台在线主机。
  - 用户若拥有多台已接入 BB 的机器（例如主力开发本 `dev-laptop` 与 7×24 常驻主机 `home-mini`），无法把「早报巡检 / 常驻追踪助理」固定在 `home-mini`（合上笔记本仍可准时运行），也无法将「本地文档整理助理」固定在 `dev-laptop`。
- **参考标杆实现**：
  - **`NousResearch/hermes-agent`（`apps/desktop/README.md` Gateways 边界）**：明确将执行边界建模为 `Gateway (Machine) -> Agent Profile`，工具、终端与文件操作严格运行在选定机器边界内；远程管理与本地面板共享完全一致的能力面。
- **BB SDK 与 Concierge 衔接策略**：
  - BB 宿主完整暴露 `bb.sdk.hosts.list()`、`bb.sdk.providers.models({ hostId })`、`bb.sdk.threads.spawn({ environment: { type: "host", hostId, ... } })` 与前端 `<experimental_ProviderModelPicker routing={{ kind: "host", hostId }} />`。
  - **换机连续性（用户拍板）**：由于 BB 环境绑定在所在机器上，切换 Bot 固定机器时：**自动将近期对话与上下文压缩为 `machine_handoff_context` 精选记忆块并保留 Soul + 全量长期记忆，在目标机器开启全新轻量隐藏线程续聊，旧线程完整归档保留**。若目标机器离线，默认拦截并提示，同时在聊天顶栏提供一键「临时切至其他在线机」。

### 3. 模型选择 UX 藏太深且缺少场景预设 & 移动端适配

- **现状痛点**：
  - `ConciergeModelSelector` 目前仅位于「人设与记忆抽屉 → 策略与模型」Tab，日常聊天切模型或查看当前跑在哪个机器/模型上需要多次点击；且未向 `<experimental_ProviderModelPicker>` 传入 `routing={{ kind: "host", hostId }}`。
- **开源标杆细节吸收**：
  - **`nightly-labs/openbot` `ProviderModelPicker.tsx` & PR `#10817`（`model-picker-fit.ts`）**：顶栏根据宽度分三档自适应收放胶囊内容（完整模型+思考强度 → 隐藏思考强度 → 紧凑图标），绝不挤压标题与菜单按钮；选择器内透出已采集配额提示。
  - **`paperclipai/paperclip` PR `#14322`**：移动端不用窄 Popover 强塞模型面板，改用舒适可滚动的底部抽屉/Sheet；区分一键恢复全局默认。
  - **`agent0ai/agent-zero` Model Presets**：提供直观的场景档位（如「日常轻量 / 深度推理 / 高速执行」），结合 Concierge `costGuardedProviders` 自动避开高成本供应商。

---

## 二、进一步吸收的高价值开源交互与后端机制

| 吸取来源 | 源码 / PR 核心机制 | Concierge v4 落地方案（融合 BB 原生优势） |
| :--- | :--- | :--- |
| **`paperclipai/paperclip` PR `#17228`** | Artifacts 面板按任务线程统一聚合交付物并支持直接打开 | Live Desk 右侧工作台新增 **「产物文件 (Artifacts)」** Tab，直接绑定 BB `experimental_useThreadStorageFiles(rootThreadId)` + `<experimental_FileLink target={{ kind: "thread-storage" }} />` 实时列出本线程产物。 |
| **`openbot` / `hermes-agent`** | 对话中随时沉淀学习、从纠偏中提取长效记忆 | 利用 BB `<ThreadChat experimental_messageActions />`，为每条助手回复与划词选区挂载 **「沉淀为规则/记忆」**（预填打开 `CreateLessonDialog` + `<experimental_Diff>`）与 **「转发到 #频道」** 快捷动作。 |
| **`nightly-labs/openbot` `memory-review.ts`** | 累计 N 轮或闲置 M 分钟且有足够新增轮次时后台复盘 | 新增 `server/memory-review.ts`：累计 `>= 20` 轮或闲置 `>= 15` 分钟且新增 `>= 3` 轮时自动分析未复盘对话（过滤敏感内容与重复规则），仅生成**待审批 `Lesson Proposal`**，保持 100% 透明与可回滚（绝不静默篡改人设）。 |
| **`craft-ai-agents/craft-agents-oss` `#201/#605`** | 巡检自动化支持「正常时静默归档、有事才提醒」 | Routine 新增 **`quietWhenOk`** 开关：正常执行且无新增审批/人类待办/告警时记录 `quiet_ok` 审计状态并保持角标静默，失败或需人介入时正常提醒。 |
| **`lobehub/lobe-chat` Team Topologies** | 多 Agent 群聊支持显式协同拓扑流 | `#Channels` 支持发起 **串行接力 (`sequential`) / 方案评审 (`review`) / 正反辩论 (`debate`)** 三类多步流程：自动编排步骤并串行驱动每位成员的隔离隐藏 `channel_projection` 线程，顶部展示进度条且随时可取消，继续保持 0 私聊污染。 |

---

## 三、严格保留的核心护城河

1. **零开发者侧边栏污染**：所有前端线程、Worker、Peer Exchange、Channel Projection 依然严格保持 `visibility: "hidden"`，开发者主列表零侵入。
2. **零跨插件耦合**：只调用 `@get-bb/plugin-sdk`（`hosts`、`providers`、`threads`、`experimental_useThreadStorageFiles`、`experimental_messageActions`、`experimental_FileLink` 等），不探测任何其他插件。
3. **100% `@bb-ui/*` 与安全护栏**：无原始表单标签，全部图标显式注册防止 `Zap` 回退，全部敏感过滤（`detectSensitiveContent`）与成本守卫（`costGuardedProviders`）在记忆复盘与快捷预设中同样生效。
