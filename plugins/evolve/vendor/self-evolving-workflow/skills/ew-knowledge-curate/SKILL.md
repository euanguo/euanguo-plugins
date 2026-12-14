---
name: ew-knowledge-curate
description: "【知识整理导出】热点分析、冲突裁决、血缘替换与 Notion/Markdown/JSON 增量导出 — Curate knowledge from query hotspots, conflicts, and replacement lineage, and export incremental bundles to Notion, Markdown, JSON IR, or custom adapter plugins."
argument-hint: "[intent — e.g. 'curate' | 'consolidate' | 'analytics' | 'export notion' | 'export markdown' | 'scaffold-exporter <name>']"
session-mode: none
version: 0.2.0
---

# Evolve 知识整理与可扩展导出

本 Skill 消费 `.evolve/telemetry.db`（查询热点、零命中词、读取/反馈分布、冲突台账与替换/晋升血缘）及受治理 Wiki / Episodic 知识库，完成诊断整理并支持面向 Notion、Markdown、JSON IR 及自定义插件的增量导出。按需加载参考文档：

- [知识整理诊断手册](references/curation-playbook.md) — 热点分析、零命中补全、冲突裁决、Episodic 晋升与 `supersedes` 替换流程。
- [可扩展导出适配器规范](references/export-adapters.md) — `evolve-kb-export/1.0` IR 结构、`export_sync_state` 增量同步契约与 `.evolve/exporters/*.mjs` 插件编写指南。
- [Notion 无头导出参考](references/notion-adapter.md) — 方式 B REST API 鉴权配置、Database Schema 自动对齐、`--dry-run` 预演与防覆盖机制。
- [自定义导出器模板](scripts/custom-exporter-template.mjs) — 可复制到 `.evolve/exporters/<target>.mjs` 的零依赖适配器骨架。

## 意图路由

| 用户意图 | 路由 | 默认动作与权限 | 主要入口 |
| --- | --- | --- | --- |
| 统计热点、零命中词或健康度 | `analytics` | 只读查询遥测账本 | `evolve kb analytics [--since 7d\|30d] [--format compact]` |
| 诊断并整理冲突、冗余、待晋升知识 | `curate` | 只读诊断 → `kb propose` 预览 → 人工确认后 `kb apply` | `evolve kb analytics` + `kb lint` + `kb conflicts` + `kb lineage` |
| 动态分类与冷记忆模糊聚合 | `consolidate` | 先 `--dry-run` 预演，非冲突冷记忆折叠不删 | `evolve kb consolidate --mode auto\|extractive\|llm [--dry-run]` + `kb topics` |
| 导出到 Notion（方式 B 无头同步） | `export-notion` | 先 `--dry-run` 预演，确认后增量推送 | `evolve kb export --target notion [--database-id <id>] [--dry-run]` |
| 导出本地 Markdown 包或标准 JSON IR | `export-local` | 生成只读快照与同步状态 | `evolve kb export --target markdown\|json [--out <path>]` |
| 扩展自定义导出目标（飞书 / Confluence 等） | `extend` | 列出适配器或基于模板脚手架创建插件 | `evolve kb export --list-targets` / `--exporter <file.mjs>` |

## 核心不变式

1. **整理写入不越过治理**：Wiki 合并、替换（`supersedes` / `superseded_by`）、晋升（`promoted_from`）和退役必须经 `evolve kb propose` 暂存并获得固定 ID 人工授权后执行 `evolve kb apply`（与 `ew-knowledge` 治理边界完全一致）；无论是新建 Wiki 还是更新/合并进现有 Wiki 吸收 `promotion_candidates`，都必须携带 `promoted_from: ["memory:<id>"]` 以写入 `promotes_to` 血缘并消卡。
2. **先诊断再整理**：优先基于 `kb analytics`、`kb conflicts` 与 `kb lineage` 的真实证据提出行动项，禁止为凑条目凭空生成规则。
3. **先预演再远程同步**：向 Notion 或其他外部目标导出前，先使用 `--dry-run` 核对 `create` / `update_content` / `update_props` / `archive` / `skip` 变更量，绝不将密钥硬编码进仓库文件或提交到 Git。
4. **增量非破坏性同步**：远端页面若在外部被人工编辑且晚于本地 `remote_revision`，默认报错保护人工修改，仅在明确确认覆盖时使用 `--force`。
