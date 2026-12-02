# Harbor 双层积木重构、预设升级与 Studio 整栏预览实施计划

> **状态**：执行中（Phase 1 → Phase 5 完整落盘）
> **分支**：`feat/harbor-studio-ux`
> **核心准则**：**零 Shim / 零兼容别名 / 严守公开仓库脱敏规范**。直接替换分散的旧扁平开关，用纯净统一的 `sidebarSectionLayout` 驱动整条侧边栏、内置预设、Quick Popover 与 Studio 预览。

---

## 0. 问题诊断与重构目标

前序重构已完成单行内部元素的 4 泳道积木模式（`sidebarRowLayout`），但站在真实用户视角审视整条侧边栏与配置体验，仍存在 5 类结构性痛点：

1. **宏观侧栏结构高度写死**：`Features | Projects`、`Pinned`、`Group Tabs`、`Active`、`Snoozed / Settled` 与底部 `Tree | Workspaces | Focus` 切换条只能靠 6–8 个分散布尔开关隐去，不能独立移动位置、不能按组过滤置顶、也不能把 `Snoozed` 与 `Settled` 拆开控制。
2. **Features 与底栏开关藏得深且联动不干净**：不想频繁使用 Features 或切换底部模式条时，即使把 `showFeaturesSurface` 设为 `off`，Studio 里依然充斥大量 Feature 附属开关（Cross-links、Feature row icons 等）；底部 `modeSwitcher` 隐藏后缺少直观快速的模式恢复入口。
3. **Pinned 区块缺少位置与作用域自由度**：不能放到 `Features | Projects` 上方或分组标签下方随列表滚动；同时无论切换到哪个 Group Tab（如 `Work` / `Personal` / `Side`），Pinned 区总是固定显示全部跨组置顶。
4. **4 套内置预设失真**：`Dual-Host Focus` 实际使用 `threads` 模式、没有任何内置预设使用 `workspaces` 模式、`Ultra Zen` 盲目隐藏了 `status` 状态灯、`Work Cockpit` 与其余预设包含无效的跨模式开关。
5. **Studio 预览与编辑流割裂**：预览组件仅绘制 5 条单行样本，看不到宏观侧栏排布与防锁死工具栏效果；较窄窗口中滚动配置项时预览被顶出视野。

---

## 1. 宏观 + 微观双层积木架构

### 1.1 宏观侧栏结构模型（`sidebarSectionLayout`）

用全新纯域模型 `lib/domain/sidebar-section-layout.ts` 与 schema `lib/schemas/sidebar-section-layout.ts` 接管整条侧栏的所有宏观区域：

- **5 个宏观泳道 + 1 个隐藏池**：
  - `top`：顶部固定区（不随主列表滚动）
  - `before`：主列表上方（位于滚动容器顶部，随列表滚动）
  - *(固定锚点 `🔒 Main List`：项目树 / 工作区 / Focus 泳道主列表，受保护不可隐藏)*
  - `after`：主列表下方（随列表滚动）
  - `bottom`：底部固定区（吸附侧栏底部）
  - `hidden`：隐藏积木池
- **7 大宏观积木块与表单变体**：
  1. `featuresSwitch`（形态：`auto` / `always`）：拖入 `hidden` 即总控关闭 Features（隐藏顶部切换条、禁用 Feature surface、抑制项目树内 `In-Feature cross-links`、自动折叠 Studio 的 Features 子设置）。
  2. `pinned`（形态：`all-groups` / `active-group`）：可放置在 `top`、`before`、`after`、`bottom` 或 `hidden`；`active-group` 变体使置顶列表跟随当前选中的 Group Tab 自动过滤；落在 `top`/`bottom` 时使用独立限高滚动抽屉，落在 `before`/`after` 时融入主列表流动滚动。
  3. `groupTabs`（形态：`auto` / `always`）：可放在 `top`、`bottom` 或 `hidden`；配套顶栏辅助控件拆分（`showBulkSelectButton`、`showGroupManageButton` 独立显隐，`ViewMenu` 按钮受保护永不丢失，当 `groupTabs` 隐藏时自动收敛到极简紧凑工具条）。
  4. `working`（形态：`tree-only`）：`Active` 进行中独立工作条（仅 `Tree` 模式生效）。
  5. `snoozed`（独立货架）：可单独保留或隐藏，可调整位于 `Settled` 上方或下方。
  6. `settled`（独立货架）：与 `Snoozed` 彻底拆分为两块。
  7. `modeSwitcher`（形态：`full` / `compact`）：`Tree | Workspaces | Focus` 切换器，支持放在 `bottom`、`top` 或 `hidden`；无论是否隐藏，均在 `ViewMenu` 弹窗顶部常驻紧凑模式切换胶囊，保证永不锁死。

### 1.2 无 Shim 清理清单

直接从 `appearanceSchema`、`APPEARANCE_DEFAULTS`、`HarborPreferences`、`SidebarPresetAppearance`、`SIDEBAR_PRESET_BLOCK_KEYS` 与各消费组件移除以下旧字段并直接替换为 `sidebarSectionLayout`：
- `showFeaturesSurface`
- `showGroupTabs`
- `showPinnedSection`
- `showWorkingSection`
- `showParkedShelves`
- `showModeSwitcher`

---

## 2. 4 套内置预设重构

重写 `lib/domain/sidebar-presets.ts`，覆盖全 3 大模式与日常极简高频场景：

1. **`Cockpit` (`work-cockpit`, `threads`)**：全功能驾驶舱（Features `auto`、Top 固定 Pinned `all-groups`、Group Tabs、Snoozed + Settled、Bottom 完整模式栏、2 行详细会话卡片）。
2. **`Workspaces` (`workspace-board`, `workspaces`)**：首个原生 `Workspaces` 模式内置预设，突出独立工作区与 PR/Diff 视图，屏蔽仅属于 Tree 的冗余噪音。
3. **`Focus Stream` (`focus-stream`, `focus`)**：名副其实的 `focus` 模式 4 泳道分流台，默认开启 `Pinned: active-group` 跟随分组过滤 + 常显 Project 标签，切换组别时整栏视图完全隔离。
4. **`Clean Slate` (`clean-slate`, `threads`)**：高效低干扰日常版——**默认隐藏 `featuresSwitch` 与底部 `modeSwitcher`**，保留必要 `status` 状态灯与简洁单行布局，通过顶部轻量工具栏与 `ViewMenu` 弹窗随时切换模式与微调积木。

---

## 3. 分阶段实施路线

### Phase 1：纯域层 & Schema 升级
- 新建 [lib/schemas/sidebar-section-layout.ts](../lib/schemas/sidebar-section-layout.ts) 与领域模型 [lib/domain/sidebar-section-layout.ts](../lib/domain/sidebar-section-layout.ts)。
- 更新 [lib/schemas/settings.ts](../lib/schemas/settings.ts)、[lib/schemas/sidebar-preset.ts](../lib/schemas/sidebar-preset.ts)、[lib/domain/appearance.ts](../lib/domain/appearance.ts)、[lib/domain/preferences.ts](../lib/domain/preferences.ts)。
- 升级 [lib/domain/inbox-view.ts](../lib/domain/inbox-view.ts) 支持 `pinned` 分组作用域（`all-groups` / `active-group`）与 `featuresSwitch` 全局总控。

### Phase 2：预设体系与块级 Diff 重构
- 更新 [lib/domain/sidebar-presets.ts](../lib/domain/sidebar-presets.ts)：新版 4 套内置预设、`diffPresetBlocks`、`resolveSidebarCapabilities` 对宏观区块与 Features 隐藏状态的联动说明。

### Phase 3：侧边栏容器编排引擎 & Quick Popover 同步
- 改造 [components/inbox/thread-inbox.tsx](../components/inbox/thread-inbox.tsx)、[components/inbox/inbox-chrome.tsx](../components/inbox/inbox-chrome.tsx)、[components/inbox/inbox-tree-panel.tsx](../components/inbox/inbox-tree-panel.tsx)、[components/inbox/pinned-section.tsx](../components/inbox/pinned-section.tsx)、[hooks/use-inbox-tree-model.ts](../hooks/use-inbox-tree-model.ts)、[hooks/use-inbox-actions.ts](../hooks/use-inbox-actions.ts)：按槽位顺序动态渲染，统一 Features 关闭时的全链路收敛。
- 升级 [components/inbox/view-menu-blocks.tsx](../components/inbox/view-menu-blocks.tsx) 与 [components/inbox/view-menu.tsx](../components/inbox/view-menu.tsx)：顶部永久嵌入 `Tree | Workspaces | Focus` 切换胶囊，提供宏观区块 + 单行高频元素快捷切换。

### Phase 4：Studio 宏微双拼工作台与“整栏实时交互预览”
- 新增 `plugins/harbor/components/settings/sidebar-section-layout-editor.tsx`（Pointer 拖拽换位 + 点击弹窗改区/表单 + 键盘上下移 + 悬浮联动预览高亮）。
- 升级 [components/settings/row-layout-preview.tsx](../components/settings/row-layout-preview.tsx) 为**整栏交互式预览**：真实按 `sidebarSectionLayout` + `sidebarRowLayout` 渲染头部切换条、可点击演示分组过滤的置顶区、分支树/工作区/Focus 列表、`Snoozed`/`Settled` 货架与底栏或防锁死角落工具条。
- 重构 [components/settings/thread-list-panel.tsx](../components/settings/thread-list-panel.tsx)、[components/settings/sidebar-preset-gallery.tsx](../components/settings/sidebar-preset-gallery.tsx)、[components/settings/sidebar-block-sections.tsx](../components/settings/sidebar-block-sections.tsx)：主工作区分 `Sidebar Structure` / `Row Layout` / `Containers & Rules` 三大聚焦标签页；宽屏右侧常驻预览，窄屏提供可折叠常驻预览抽屉。

### Phase 5：测试、静态校验与 EGO 浏览器实机验收闭环
- 全面更新单元测试，验证零旧 shim 残余、纯域契约（`test/architecture-contract.test.ts`）与单文件行数红线（<=900 行）。
- 通过 `npm run check` 与 `node ../../scripts/check-sanitization.mjs`。
- 启动并借助 **EGO 浏览器**连接真实 BB 工作台逐项走查宏观排布、Pinned 位置与分组过滤、Features 与底栏隐藏/恢复、Studio 宽窄屏预览与 4 套预设切换，发现视觉或交互问题后立即修复并复测直到零缺陷收官。
