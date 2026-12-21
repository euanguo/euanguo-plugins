# Belay BB 插件内核与适配层演进计划（双仓对齐版 · Rev 2）

> **文档状态**：规划定稿且经独立对抗评审加固（Architecture & Implementation Plan；**暂未改动代码**）  
> **权威主真相源**：核心领域模型、纯净内核状态机、SQLite 单基线 DDL、Host 物理原语与 CLI/MCP/Loop/Hook 契约以独立上游仓库 **`@euanguo/belay`** 的 `docs/EVOLUTION_PLAN.md`（Rev 2）为唯一主真相源；本文档聚焦 **`plugins/belay/` 作为薄 BB 适配层与 UI 工作台的同步、迁移、专属加固、拆分与门禁清单**。  
> **现网基线**：现网已实现契约见 [`ARCHITECTURE.md`](ARCHITECTURE.md)；后续每落地一个 Wave 须在同一变更中更新 `ARCHITECTURE.md` 与 `PLUGIN_OVERVIEW.md`。

---

## 1. 双仓分工、镜像边界与迁移解耦纪律

| 层次 | 归属仓库 | 演进与门禁纪律 |
| --- | --- | --- |
| **纯净内核 & 非原生 Host** (`belay-core/`, `belay-host/`) | 上游 `@euanguo/belay` (`src/{domain,kernel,ports,core}`, `src/host/*`) | **严禁在 `plugins/belay/` 内手改**。上游保持单一干净基线 DDL（本地 `belay.db` 用 `PRAGMA user_version` 对旧库 fail-closed），所有新增导出须在上游 `cli`/`mcp`/`loop`/`hook`/`adapters/local` 全接线通过 `knip`；合入后在 `plugins/belay/` 运行 `npm run sync:core` 零漂移镜像。下游 `scripts/check-boundaries.mjs` 与 `scripts/sync-belay-core.mjs` 同步补齐 `belay-core/kernel` 仅导入 `belay-core/domain` 的架构墙校验 |
| **已有上游活态引擎** | 上游 `@euanguo/belay` | `CircuitBreaker`（`src/loop/iteration.ts`）、`belay_repo_leases`（`src/adapters/local/lease.ts`）与 `verifierTemplates`（`src/adapters/local/subprocess-verifier.ts`）在上游均处于正式使用态，**绝不删表或删字段**；BB 插件在交互式会话侧通过独立 `scope = "interactive"` 接入 |
| **BB SQLite 迁移历史解耦** (`server/bb-sqlite-migrations.ts`) | 本仓库 `plugins/belay/` | **核心硬规**：BB SDK `bb.storage.migrate` 按语句索引哈希校验且严格 append-only。严禁再把镜像 `belay-core/core/ledger/schema.ts` 直接展开进 `BELAY_BB_MIGRATIONS`；必须将现网 v1 DDL 原样冻结为下游自有常量 `BELAY_BB_V1_FROZEN_STATEMENTS`，后续 Wave 仅在其后追加 v2/v3/v4 语句，并让 `options.db` 走同一版本化迁移器（支持老库升级、全新安装、重复重启三类测试） |
| **BB 插件专属适配与 UI** (`lib/`, `host/`, `server/`, `hooks/`, `components/`, `skills/`) | 本仓库 `plugins/belay/` | 负责多项目单调策略（`policy.gates` / `policy.producers` Host RPC / `SeatProfile`）、UI-Only 高权限锁（含 `profile.upsert`）、Runtime 层 `CircuitBreaker` 守卫、盲审超时看门狗、`@belay` Mention Provider、`@bb-ui/*` 界面与应用层 Recipes |

### 已锁定的核心架构拍板（Rev 2）

1. **全局 `minSeatCount` & `minDistinctVendorFamilies` 默认 `1` + 封死越权**：兼容单席 `light` 档，项目策略可单调收紧至 `2+`；同步把 `profile.upsert` 升格为 `ui_only_high_authority`，统一 `seats[]` 与 `profileIds[]` 校验路径，缺省 `reasoningLevel` 自动回填匹配 profile 值且未知值 fail-closed，移除默认 profile 里的占位 `"primary"`/`"secondary"` `vendorFamily`。
2. **`allowAutoCloseDisprovedP1` 默认 `false`**：任何 `P0` 永不由 AI 自动关闭；默认 `P1` 证伪亦一律落 `disproved_candidate`（持续阻断），由 UI-Only `review.waive` 一键确认并写 `resolution_kind = "ui_waiver"`；跨轮关闭规则③严格收窄为 **P2/P3 only**（P1 维持原提出者或全席一致门槛）。
3. **Wave E2a 纳入 `instructionsFile` + `HostPort.readBoundedTextFile` + 信任分级**：
   - **`mode="disprove"`** 物理禁止 Agent 传入自由 `instructions` / `instructionsFile` / `skillNames`（服务端固定反证模板）；
   - **`mode="review"`** 允许受审计模板与技能（`guidanceTrust: "trusted"`）；若 Agent 附带自由 `instructions` 或快照 `instructionsFile`（经 fd 级 `O_NOFOLLOW` + `.md`/`.txt` 白名单 + 16 KB 上限从快照读取），标记 `guidanceTrust: "untrusted_agent"` 并**剥夺其关闭历史 P0/P1 的权威**。
4. **`stale_head_closure` 覆盖 `P0` 与 `P1` + `CanonicalTreeContentAnchor` 逻辑或（`||`）拒绝**：以 `CanonicalTreeContentAnchor`（`treeSha` + 受控 tracked diff + 非 ignored untracked，排除 `branch`/`localConfig`/`ignoredDigest`/`dirty`）替代全量指纹比对，要求新 HEAD **且** 规范树内容发生真实变化。
5. **决策账本内核瘦身**：`belay_decisions.kind` 收窄为 `decision | experiment`；移除 `belay_events` 冗余 `decision_recorded` 双写；`evidenceRef` 改为结构化 `{ kind, ref, sha? }`；Agent 仅可 supersede 自身非 `reverted`/非 `blocked`/非 `one_way` 决策。

---

## 2. 分波次对齐清单（Wave E0 → Wave E4）

> 每个功能 Wave 严格按 **`@euanguo/belay` 落地并过 `npm run check` → `plugins/belay` 运行 `npm run sync:core` → 本节 BB 适配与 UI 落地 → `plugins/belay` 与根仓 `npm run check`** 执行；每波次单仓生产文件变动控制在 `<= 18` 个且零文件超 500 行。

### Wave E0：前置高水位文件拆分与边界门禁对齐（零行为变化）
- 在写入任何新功能前，先拆分已逼近 500 行上限的下游文件：
  1. `server/runtime.ts`（483 行）→ 拆出 `server/runtime-review.ts`（盲审生命周期与席位提交）与 `server/runtime-breaker.ts`（服务层断路器包装骨架）；
  2. `server/action-handlers-high.ts`（482 行）→ 拆出 `server/action-handlers-accept.ts` 与 `server/action-handlers-review.ts`；
  3. `server/agent-tools.ts`（470 行）→ 拆出 `server/agent-tool-session.ts`；
  4. `server/action-router.ts`（455 行）→ 拆出 `server/action-serializers.ts`（`toRoundDetail` 等 DTO 投影）；
  5. 在 `scripts/check-boundaries.mjs` 与 `scripts/sync-belay-core.mjs` 补齐 `belay-core/kernel/**` 禁止导入 `belay-core/(core|ports|host)/**` 规则，与上游 `depcruise` 保持一致。

### Wave E1b：地基真接通、迁移解耦与防绕过加固（紧接上游 E1a）
- **镜像继承（来自上游 E1a）**：`CanonicalTreeContentAnchor`（`treeContentDigest`）、`SessionService.inspectLiveStatus()` + `finish()` 内部实时抓取、`stale_scenario`、`protected_violation` 事件持久化与清除生命周期、`minBlockingSeverity` 持久化到 round 并全链路透传、`stale_head_closure` P0+P1 `||` 双锚点、`belay_review_seats.vendor_family`、`CoreServiceContext.spillPort`。
- **BB 插件专属改造**：
  1. **冻结 v1 迁移快照与统一迁移器**（新建 `server/bb-sqlite-migrations.ts`，更新 `server/bb-sqlite-adapter.ts`、`server/runtime.ts`）：冻结 `BELAY_BB_V1_FROZEN_STATEMENTS`（解耦镜像 `schema.ts`）；追加 v2 迁移语句（`vendor_family`、`min_blocking_severity`、`tree_content_digest`、`belay_loop_state.scope`）；开启 `PRAGMA recursive_triggers = ON`；让 `options.db` 与生产库走同一版本化迁移器并补「老库升级 / 全新安装 / 重复重启」三组测试。
  2. **异步 `inspectLiveStatus` 与撤销顺序修复**（`server/session-detail.ts`、`server/action-router.ts`、`server/cli-register.ts`）：先执行 `revokeEscalatedWaivers` 再 `await sessions.inspectLiveStatus(...)`（透传 `hostId` 与项目收紧后的 `minBlockingSeverity`）；移除 `session-detail.ts:233` 的手工 `auditStatus` 覆盖，防止 `protected_violation` 被降级。
  3. **不可绕过的 Runtime 层交互式 `CircuitBreaker`**（`server/runtime-breaker.ts`、`server/runtime.ts`）：把 `TRIPPED` 拦截（`CIRCUIT_BREAKER_TRIPPED`）下沉到 runtime 服务包装层，统一覆盖 `workspace.commit` / `worktreeCreate` / `worktreeMerge`、`reviews.start` / `submitSeatFromTool`、`gates.run`、`accept.run`（封死 `agent-tool-workspace.ts` 等直连绕过）；在 `jobProgress` 异步对账终态触发断路器评估；使用独立 `scope = "interactive"` 避免与 Mode B Loop 串台。
  4. **零侵入 `policy.producers` Host RPC**（`lib/bb-policy.ts`、`lib/host-contract.ts`、`lib/host-schemas.ts`、`host/accept-bridge.ts`、`server/action-handlers-accept.ts`、`components/settings/`）：在 `runRegisteredProducerInputSchema` 增加受严格 `BelayProducerConfigSchema`（argv-only）校验的 `policyProducers`，由 Server 透传 UI-Only 策略并在 Host 侧于仓内 `.belay/config.json` 之后兜底合并。
  5. **席位底线、防降级与 `profile.upsert` 提权**（新建 `server/review-seat-policy.ts`，更新 `server/action-router.ts`、`lib/rpc-schemas-ops.ts`、`lib/bb-policy.ts`）：统一校验 `seats[]` 与 `profileIds[]`（支持 `minSeatCount=1` 子集选择、缺省 `reasoningLevel` 回填匹配 profile、未知秩 fail-closed）；**将 `profile.upsert` 提升为 `ui_only_high_authority`**；移除 `DEFAULT_SEAT_PROFILES` 中的合成 `"primary"`/`"secondary"` `vendorFamily`。
  6. **可清理超时看门狗与主线程软提醒**（`server/runtime-review.ts`、`server/runtime.ts`）：维护按 `roundId` 索引的 timer 表并在 submit/cancel/settle/dispose 时 `clearTimeout`；硬超时走「DB `status='running'` 条件更新 + stop actors + `spawnNonces.revokeSeat` + cleanup snapshot + 记事件」统一路径；主线程 `thread.idle` 软提醒先排除 `findRunningSeatByActorId` 避免盲审席位误触发。

### Wave E2a：可插拔 Lens、`readBoundedTextFile` RPC 与信任分级提示词
- **镜像继承（来自上游 E2a）**：`belay-host/support/read-bounded.ts`、`belay-core/domain/redact.ts`、`review-prompt-builder.ts`（信任分级 `<seat_guidance>`、完整 diff 溢出）、自由标签 `LensTagSchema`、独立 `corroboratedCount`、`lensVerdicts` 与 P2/P3-only 跨轮规则③。
- **BB 插件专属改造**：
  1. **完整 `readBoundedTextFile` Host RPC 接线**（`lib/host-contract.ts`、`lib/host-schemas.ts`、`host/workspace-inspect.ts`、`host.ts`、`server/bb-adapters.ts`、`test/belay-server-e2e.test.ts` `createFakeHost`）：透传快照级 `readBoundedTextFile` RPC，保留 Server 与目标仓磁盘的物理隔离。
  2. **Schema 与 TOON 投影同步**（`lib/bb-domain.ts`、`lib/rpc-schemas-ops.ts`、`server/tool-schemas.ts`、`server/action-serializers.ts`、`server/session-detail.ts`、`server/agent-format.ts`）：`belay_review` 增 `intent` / `diffBaseRef` / `lensFilter` / `seats[].{lens,reviewGuidanceId,instructions,instructionsFile,skillNames}`；TOON 输出增 `lenses[]` 与 `corrob`。

### Wave E2b：独立反证引擎（`mode="disprove"`）与 Cockpit 确认流
- **镜像继承（来自上游 E2b）**：`disprove-reducer.ts`、`review-disprove-guards.ts`、原子 `disprove_attempts`、双时点活树锚点校验、快照文件与 quote 真实性校验、`disproved_candidate` 全链路阻塞态。
- **BB 插件专属改造**：
  1. **BB SQLite v3 迁移**（`server/bb-sqlite-migrations.ts`）：在冻结 v1 + v2 后追加 v3 语句，新增 `belay_review_rounds`（`mode`/`intent`/`target_finding_keys_json`）、`belay_review_seats`（`lens`/`guidance_trust`/`instructions_digest`/`skill_names_json`/`disproofs_json`，注意 `vendor_family` 已在 E1b 落库不重复添加）、`belay_findings`（`raised_by_lenses_json`/`resolution_kind`/`disproof_evidence_json`/`disproved_by_json`/`disprove_attempts`）及 `resolution_kind` 存量回填。
  2. **完整 `disproofs[]` 链路与 Waiver 收紧**（`lib/bb-policy.ts`、`lib/bb-domain.ts`、`server/tool-schemas.ts`、`server/agent-tools.ts`、`server/runtime-review.ts`、`server/action-handlers-review.ts`、`server/bb-sqlite-adapter.ts`）：单调策略新增 `maxDisproveRoundsPerFinding`（默认 `1`）与 `allowAutoCloseDisprovedP1`（默认 `false`）；`belay_review(mode="disprove")` 物理拒绝自由指导字段；`belay_submit_review` 与 `submitSeatFromTool` 全链路透传 `disproofs[]`（严格禁止传入 `mode`/`lens`/`vendorFamily`/`guidanceTrust`）；`revokeEscalatedWaivers` 覆盖 `open | disputed | disproved_candidate`；`handleReviewWaive` 写 `resolution_kind = "ui_waiver"` 并保留反证证据。
  3. **Cockpit UI**：高亮 `disproved_candidate` 并列呈现原证据 vs. 快照已验证反证证据，复用 UI-Only `review.waive` 提供一键确认入口（对 2+ 独立席位交叉命中 P0 强化警示）。

### Wave E3：精简不可变决策账本（`belay_decisions`）与确定性续跑胶囊
- **镜像继承（来自上游 E3）**：`domain/decision.ts`（`kind: decision | experiment`、结构化 `evidenceRef`）、`kernel/decision.ts`、纯 domain-only `kernel/resume-capsule.ts`、`core/format/resume-capsule-format.ts`（UTF-8 字节预算 `<= 1,500 B` + 直写 `SpillPort`）、`store-decision.ts`、`decision-service.ts`（Agent supersede 权限守卫、零 `belay_events` 双写）与盲审反锚定 `<decision_audit_digest>`。
- **BB 插件专属改造**：
  1. **BB SQLite v4 迁移**（`server/bb-sqlite-migrations.ts`）：追加 `belay_decisions` 表、索引与 `BEFORE UPDATE/DELETE` 触发器（含 `ON DELETE RESTRICT`，审计测试清理夹具避免直连删父 session）。
  2. **工具、Action 与 CLI 接线**：在已拆出的 `server/agent-tool-session.ts` 扩展 `belay_session`（`resume | decision_add | decision_list`），新建 `server/action-handlers-decision.ts` 承接对应 RPC（其中覆盖系统/人类/`reverted`/`blocked`/`one_way` 决策的 supersede 走 UI-Only 高权限），注册 `bb belay resume [--detailed]` 与 `bb belay decision list|add` CLI。
  3. **Cockpit UI**（新建 `components/cockpit/ResumeAndDecisions.tsx`，保持 `SessionCockpitView.tsx < 440` 行）：Header 嵌入 `@bb-ui/button`「复制续跑胶囊」；新增独立「决策」Tab（高亮 `one_way` 与 `reverted/blocked` 死胡同，默认折叠取代链；因已取消 `belay_events` 双写，无需 `EventsBlock` 去重）。

### Wave E4：契约深化、技能双层调度与 6 阶段 SDLC 体检
- **镜像继承（来自上游 E4）**：`AcceptanceScenario` 可选 `seam`/`catches`/`misses`/`benchmarkRequirement`（持久化并锁入 `SCENARIO_CONTRACT_LOCKED`）、`belay_commits.reversibility`、洁净树 `verifyTreeInvariant`、`AcceptReport.benchmark` 量化门禁。
- **BB 插件专属改造**：
  1. **BB 迁移与 Host/Domain 对齐**：追加 v5 迁移列（`belay_scenarios` 与 `belay_commits`）；同步更新 `host/accept-helpers.ts`、`host/accept-bridge.ts`（基准校验与上游一致）和 `lib/bb-domain.ts`（`BelaySignoffSchema.reversibility`）。
  2. **配方依赖就绪门禁**（`lib/belay-recipes.ts`、Composer 配方选择器与启动前弹窗）：`BelayRecipeSchema` 新增可选 `requiredSkills` / `recommendedSkills` / `defaultSeatLenses`，在配方选择与启动前显式校验文件存在非空且安全审计无 `error`，缺项直接阻断启动并给出修复提示。
  3. **双层 `@belay` Mention**（`server/mention-provider.ts`）：支持 `full`（公平预算全文）与 `index`（轻量触发器目录 `name + trigger + read_file path`，作为提示性索引引导按需 `read_file`）。
  4. **6 阶段 SDLC 覆盖/空白体检**（`components/skills/SkillsAuditView.tsx`）：在 10 条安全审计之上，读取 `agentskills.io` `frontmatter.metadata`（`sdlcStage`、`invocation`、`strictness`），对未知/非法元数据做白名单降级（`anytime`/`unknown`）防页面崩溃，渲染 6 阶段只读覆盖图并灰显未覆盖阶段。
  5. **应用层配方升级（零内核耦合）**：升级 `poteto-flow` 2.0、`release-story-hunt` 2.0，并按需提供 `architect-arena`、`hillclimb/overnight`、`post-session-retro` 与 Trigger-Index 工程原则包。

---

## 3. BB 插件手写文件水位控制与验收门禁

### 3.1 500 行水位拆分表（`scripts/check-structure.mjs`）

| 高水位现有文件 | 当前行数 | 拆分波次 | 拆分旁路文件 | 目标水位 |
| --- | ---: | --- | --- | --- |
| `server/runtime.ts` | 483 | **Wave E0** | `server/runtime-review.ts`、`server/runtime-breaker.ts` | 均 `< 320` 行 |
| `server/action-handlers-high.ts` | 482 | **Wave E0** | `server/action-handlers-accept.ts`、`server/action-handlers-review.ts` | 均 `< 300` 行 |
| `server/agent-tools.ts` | 470 | **Wave E0** | `server/agent-tool-session.ts` | 均 `< 340` 行 |
| `server/action-router.ts` | 455 | **Wave E0 / E3** | `server/action-serializers.ts`（E0）、`server/action-handlers-decision.ts`（E3） | 均 `< 360` 行 |
| `server/bb-sqlite-adapter.ts` | ~300 | **Wave E1b** | `server/bb-sqlite-migrations.ts` | 均 `< 340` 行 |
| `components/workbench/SessionCockpitView.tsx` | 414 | **Wave E3** | `components/cockpit/ResumeAndDecisions.tsx` | 均 `< 440` 行 |
| `server/policy-guards.ts` | 182 | **Wave E1b** | `server/review-seat-policy.ts` | 均 `< 220` 行 |

### 3.2 每波次必过命令流水线

```sh
# 1. 上游 @euanguo/belay 完整门禁（上游仓库根目录）
npm run check

# 2. 同步核心镜像并校验 BB 插件门禁（euanguo-plugins/plugins/belay）
npm run sync:core
npm run check

# 3. 根仓全量治理门禁（euanguo-plugins 根目录）
npm run check
```
