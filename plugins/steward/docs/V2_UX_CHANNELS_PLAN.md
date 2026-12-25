# Steward v2 重构计划：Concierge 6 波精磨 UI/UX + `#协同频道` × Orca 90+ 底层内核

> 状态：**Wave A–E 已全部实现并完成本地提交与门禁同步，现进入双端实机 QA 验收阶段**（主头像：`@dotcraft/avatar` Apache-2.0；`#协同频道` 群头像：零额外库成员拼贴 / `#` 徽章；实施期间严格保持 `labs/concierge` 零改动、零停用，并遵守本地提交、禁止擅自 `git push` 红线）。

---

## 1. 总体目标与设计原则

将 **Steward 已验证达标（91.5 / 100）的 Orca 级底层引擎** 与 **Concierge 经过 6 轮打磨的高颜值桌面/移动端 UI/UX + `#协同频道`** 做“去芜存菁式强强合体”：

1. **保住 Orca 内核精髓，绝不退回 26 表臃肿模型**：
   - 保留 BB 原生 `hold: "user"` 持久 Markdown 目录（`SOUL.md` / `MEMORY.md` / `memory/<topic>.md` / `memory/journal/YYYY-MM.md` + CAS + `MemoryReaddGuard` + `<steward-memory-data>` 不可信数据围栏）。
   - 保留 **Home 置顶 + 多 Topic 并发标签**、25 分钟空闲回收（保护存活阻塞询问）与跨主机/供应商无损切换。
   - 保留 **统一 6 态事项引擎**（`planned | working | waiting | needs_you | done | canceled` + `snoozed/stale`）、双端幂等阻塞询问（`bb.ui.requestInput` ↔ `Hover-to-Answer 1..N`）与跨主事转派。
   - 保留 **可见 Git Worktree Worker**（`managed-worktree`、2 工具纵深防御）与 `gh` `watch_pr` 两轮 CI/Review 自动修复熔断闭环。
   - 保留 **4 个任务级 TOON ACI 工具**（`<1.5 KB` 紧凑响应 + `>4 KB` 原子 Spill）、`bb steward` CLI 与精简 `SKILL.md`。
2. **完整迁移 Concierge 级高完成度 UI/UX**：
   - 中英双语本地化（`auto | zh | en`，中文开箱即用）。
   - 清空 BB 顶栏 `headerContent`，改用 `experimental_usePageTitle`，彻底杜绝桌面/移动端顶栏叠字与挤飞按钮。
   - 桌面左栏升级为 **3 大全局入口（收件箱 / 巡检 / 面板）+ 主事团队 + `#协同频道`**。
   - 移动端落地原生 **底部 4-Tab 导航栏（对话 / 收件箱 / 巡检 / 面板）+ 全屏对话首屏 + LIFO 来源返回栈 + 极简去重对话顶栏 + `QuickSwitchDrawer`**。
   - 对话页右侧采用 **内嵌自适应 4-Tab 检查器**（宽屏 `>= 900px` 停靠右侧，手机端单层 Vaul 抽屉），**移除对 BB 原生右栏 `appPanel.experimental_tab` 的占用**，把 BB 原生右栏完整还给终端/Diff/浏览器。
   - 升级为 **三模式「新建主事」弹窗**（一句话建主事 / 精选模板与团队一键上岗 / 高级自定义 + 全新开源高颜值头像工坊）。
3. **精准边界裁剪（不迁入的项）**：
   - ❌ **不迁**外部数据源（RSS / 日历 / 邮件简报）与 L0–L3 审批分级表（避免与统一 6 态事项冲突）。
   - ❌ **不沿用**旧版 `open-bot-avatar`（改用 `@dotcraft/avatar` 开源 Agent 微机甲角色库 + 本地图片上传 + 简洁字母回退；`#协同频道` 采用成员 `@dotcraft/avatar` 拼贴群头像，零额外封面库）。
   - ⏳ 外部 IM/SaaS 连接器与零工具后台记忆整理维持二期预留边界。

---

## 2. 极简 11 表数据架构（`STEWARD_MIGRATIONS` 不可变追加 `v3`）

`STEWARD_MIGRATIONS[0..14]`（`v1` + `v2`）**逐字节不可变**；Migration `v3`（`15..31`）仅追加 6 张高内聚表与 4 列（`steward_schedules.quiet_when_ok`、`stewards.avatar_symbol`、`stewards.avatar_color`、`steward_items.channel_id`）：

| 分组 | 表名 | 用途说明 |
| :--- | :--- | :--- |
| **Orca 核心（既有 5 表）** | `stewards`、`steward_chats`、`steward_items`、`steward_item_events`、`steward_schedules`（`v3` 仅增 `quiet_when_ok` 列） | 完整延续既有持久化契约；`steward_items` 额外可选挂接 `channel_id` 承接频道交接任务，避免重复建任务表 |
| **全局安全阀（`v3` 新增 1 表）** | `steward_settings` | 单行配置：`locale`（`auto/zh/en`）、`global_paused`、`quiet_hours_start/end`、`default_host_id`、`updated_at` |
| **`#协同频道`（`v3` 新增 5 表）** | `steward_channels`、`steward_channel_members`、`steward_channel_projections`、`steward_channel_messages`、`steward_channel_runs` | 严格投影隔离：每个 `(channel_id, steward_id)` 拥有独立隐藏投影线程，与单主事 Home/Topic 零串流、零私聊泄露；支持 `free` / `sequential` / `review` / `debate` 拓扑工作流与结构化交接 |

> 相比旧插件 26 张表，本方案以 **11 张正交表** 承载 **Orca 完整单 Bot 能力 + 全局治理 + `#协同频道` 多主事拓扑协同**。

---

## 3. UI/UX 信息架构与交互规范

### 3.1 路由与导航模型（`lib/ui/route.ts` + `lib/ui/nav-history.ts`）

- 顶级路径统一托管在 `/plugins/steward/steward/*`：
  - 桌面端智能根着陆：若有全局 `needs_you` 待办 → 直达 `inbox`；否则恢复上次访问的主事或 `#频道`；回退 `inbox`。
  - 移动端默认首页：一等公民全屏 `chats`（对话列表，底部固定 4-Tab：`对话 / 收件箱 / 巡检 / 面板`）。
  - 子路由：`chats`、`inbox`（`needs_you | active | closed`）、`routines`（`schedules | calendar`）、`console`、`steward/<slug>[/chat/<chatId>]`、`channel/<channelId>`。
  - 返回栈：维护 LIFO 来源栈，移动端进入主事对话或 `#频道` 时隐藏底部 4-Tab，左上角 `<` 准确回到进入前的列表或收件箱。

### 3.2 桌面端与移动端核心视图

1. **左栏（`StewardSidebar`）**：
   - 顶部 3 个全局指挥按钮：`收件箱`（全局唯一角标汇聚：`needs_you` 橙标优先）、`巡检`、`面板`（紧急暂停或主机离线时亮告警点）。
   - 中部 `主事团队` + `+ 新建主事` + 搜索框 + 文件夹分组（保留 `[&>div]:!block` `ScrollArea` 防撑宽修复 + 新动态/高颜值头像 + 主机在线绿点 + 悬停 `Needs you` 快捷卡 + 桌面右键 & 触屏 `...` 菜单）。
   - 下部 `#协同频道` + `+ 新建频道` 列表（带独立封面与进行中拓扑状态徽章）。
2. **对话页（`StewardChatView` — 强强合体）**：
   - BB 顶栏零拥挤：仅经由 `experimental_usePageTitle` 渲染 `Steward / <主事名>`。
   - 页内顶部采用 Concierge 风格 **运行胶囊栏**（桌面：头像 + 名称/副标题 + `● 主机 · 模型 · 配额` 单层胶囊 + `详情` 切换键 + `...`；移动：`< 返回` + 小头像 + 精简模型胶囊 + 单层抽屉键 + `...`）。
   - 紧贴胶囊栏下方保留 **Orca `Home` 置顶 + 多 `Topic` 标签条**（支持新建/重命名/归档 Topic）。
   - 正文保留 `<ThreadChat permissionPolicy="editable" />`、`StewardAskInteraction` 双端阻塞卡、```` ```steward-card ```` 内联卡，消息快捷菜单支持「**转为事项**」与「**转发到 `#协同频道`**」。
3. **内嵌自适应 4-Tab 检查器（`StewardInspectorPane`）**：
   - 容器宽度 `>= 900px` 停靠对话右侧（可一键折叠）；窄屏与移动端一键滑出 **单层 Vaul 抽屉**，**移除 `appPanel.experimental_tab` 占位**。
   - 4 个固定 Tab：
     - **`事项`**：无过滤置顶 `Needs you`（带 `Hover-to-Answer 1..N` 秒回）+ 6 态分组 + 原地钻取 `StewardItemPane`（保留原生 `window` 捕获 `Escape` 守卫、`⌥⌘↑/↓`、转派、Snooze）+ `Upcoming` 快捷调度。
     - **`工作线程`**：以 Concierge 精致卡片展示 Home / Topic 隐藏会话与 **可见 Git Worktree Worker**（分支/PR 胶囊、状态点、`查看线程`、`拉起 Worker`、`关闭 Worker`）。
     - **`人设记忆`**：`SOUL.md` / `MEMORY.md` 独立脏草稿 CAS 编辑器、`memory/<topic>.md` 与月度 `journal/YYYY-MM.md` 预览、`忘记一条事实`（`MemoryReaddGuard`）、`Open in BB Preview`。
     - **`配置`**：单层内联机器单选列表 + 主机路由模型/权限选择器 + 绑定代码仓（`boundProjectId`）+ 暂停/危险区删除（手机端零双层套娃下拉）。
4. **三大全局视图 + `#协同频道` 视图**：
   - **`收件箱 (InboxView)`**：跨全部主事汇聚 `待我处理 (Needs you)`（支持直接作答解阻塞）| `进行中 & 计划` | `已完成`，支持按主事筛选与一键添加事项。
   - **`巡检 (RoutinesView)`**：列表 ↔ 月历（`ScheduleCalendar`）切换，覆盖全部 4 类调度（`cron` / `once` / `event_wait` / `watch_pr`）+ `quietWhenOk` 静默巡检 + 一键 `立即运行`。
   - **`面板 (ConsoleView)`**：全局紧急暂停开关、静默时段设置、接入机器在线健康卡、60s 缓存脱敏 BB 配额环（SVG RingGauge）、7d/30d 各主事活跃与闭单分布。
   - **`#协同频道 (ChannelView)`**：频道封面 + 成员头像组 + `自由讨论 / 顺序接力 / 评审把关 / 正反辩论` 拓扑模式切换 + 吸顶 Stepper 进度条 + `@主事` / Lead 路由 + 结构化交接事项卡（直连 `steward_items`）。

---

## 4. 头像系统选型与抽象契约（已拍板）

- **Steward 主头像库**：**`@dotcraft/avatar`**（`Apache-2.0`，React 19 原生，纯离线确定性 SVG 微机甲角色，minified+gzip `~104 KB`，零外部网络/贴图依赖）。
  - 支持 `Avatar`（按 `name`/seed 确定性生成）与 `AppearanceAvatar`（在头像工坊中按槽位自定义头部装饰、面部护目镜/配饰、外壳漆面材质与姿态表情）。
  - 支持将 Steward 运行态直连微机甲姿态（`idle` / `working` / `needs_you` / `paused`），列表小尺寸默认开启 `motion="reduced"`，配合 `IntersectionObserver` 离屏暂停与 `prefers-reduced-motion` 静态降级，绝不拖慢长列表滚动。
  - 首屏瘦身：将 `@dotcraft/avatar/react` 放入独立 `experimental_lazy` / 动态 chunk，保持 `dist/app.js` 零 Zod 且精简。
- **`#协同频道` 群头像（方案 A · 零额外依赖）**：
  - 直接复用频道内 2–4 位成员的 `@dotcraft/avatar` 微机甲头像拼贴为 2×2 / 叠层群头像（单成员显示该成员头像，空频道显示语义主题色 `#` 徽章），视觉高度统一且零额外依赖。
- **数据契约（`StewardAvatarSpec`）**：保持 JSON 可序列化并向后兼容现有 `symbol` 头像：
  - `kind`: `"dotcraft"`（`seed` + 可选 `appearance` JSON）| `"upload"`（本地裁剪压缩 `<= 256 KB` WebP/PNG/JPEG `dataUrl`）| `"symbol"`（简洁字母色块兜底）。
- **许可与署名**：`@dotcraft/avatar` 及其传递依赖全部落入 `scripts/check-licenses.mjs` 许可白名单（`Apache-2.0` / `MIT`），在 `plugins/steward/THIRD_PARTY_NOTICES.md` 完整署名 `DotHarness/dotcraft` 与 `Apache-2.0`。

---

## 5. 五波次实施与验收计划

| 波次 | 范围 | 核心交付与验收门槛 |
| :--- | :--- | :--- |
| **Wave A** | 后端 `v3` 内核 & 全局 RPC | `STEWARD_MIGRATIONS` v3（`steward_settings` + `quiet_when_ok` + 5 张频道表）、全局收件箱/巡检/面板 RPC、`quietWhenOk` 调度、一句话蓝图合成、`channel-service`（投影线程零泄露 + 4 种拓扑）与全套后端单测 |
| **Wave B** | 视觉基底、双语、新头像工坊与三模式新建 | `semantic-tones.css`、namespaced `steward-*` 图标、`zh/en` 双语引擎、选定开源库头像工坊 + `THIRD_PARTY_NOTICES.md`、`NewStewardDialog`（一句话/模板团队/自定义）与 `NewChannelDialog` |
| **Wave C** | 4 域工作台壳层 + 全局三视图 + 移动端 4-Tab | 移除 BB `headerContent` & `appPanel.experimental_tab`，启用 `experimental_usePageTitle`；重构左栏、移动端底部 4-Tab + `ChatsView` + `QuickSwitchDrawer` + `InboxView` + `RoutinesView`（含月历）+ `ConsoleView` |
| **Wave D** | 对话页合体 + 统一 4-Tab 检查器 + `#协同频道` UI | `StewardChatView`（运行胶囊 + 多 Topic 标签条 + 消息转发）、`StewardInspectorPane`（`>= 900px` 停靠 / 窄屏单层 Vaul 抽屉）、`ChannelView`（拓扑 Stepper + 交接卡）与 SWR 缓存预取 |
| **Wave E** | 全量门禁、文档同步与双端实机验收 | 已更新 `docs/ARCHITECTURE.md`、`PLUGIN_OVERVIEW.md`、`README.md` 与计划状态并完成本地提交；0-Zod 浏览器包 + 图标白名单 + 全仓 `npm run check` + `bb plugin doctor .` 全绿；下一步为双端实机 QA 验收（桌面暗/亮双主题 + 移动端 `390×844` / `375×667` + 免费模型闭环） |

> 当前进度：Wave A–E 实现与文档同步均已完成，等待双端实机 QA 验收签收。
