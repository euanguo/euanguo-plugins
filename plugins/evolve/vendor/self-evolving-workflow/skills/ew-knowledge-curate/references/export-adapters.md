# 可扩展导出适配器规范

Evolve 知识导出采用「**标准 Export IR + 可插拔 Adapter + 同步状态账本**」三层解耦模型，支持内置目标（`json`、`markdown`、`notion`）以及项目/全局自定义脚本扩展。

## 1. 标准导出中间表示（`evolve-kb-export/1.0`）

执行 `evolve kb export --target json` 会生成自包含 JSON IR，核心字段包括：

- `schema_version`: `"evolve-kb-export/1.0"`
- `analytics`: 本次导出范围对应的 `evolve-kb-analytics/1.0`（热点查询、零命中词、未决冲突汇总）
- `entries[]`: 每条知识的统一视图：
  - **身份与元数据**: `local_id`（`wiki|memory:scope:raw_id`）、`id`、`kind`、`scope`、`status`、`authority`、`title`、`categories`、`entry_scope`、`sources`
  - **内容与差异指纹**: `content`、`content_sha256`、`metadata_sha256`、`telemetry_sha256`
  - **使用遥测**: `usage`（`search_hits`、`read_count`、`helpful_count`、`adopted_count`、`ineffective_count`、`not_applicable_count`、`conflict_count`、`freshness`、`top_queries`）
  - **治理关系**: `lineage`（`supersedes` / `superseded_by` / `merges` / `merged_into` / `promotes_to` / `promoted_from`）、`conflicts[]`、`wikilinks[]`

## 2. 增量同步账本（`export_sync_state`）

`.evolve/telemetry.db` 中的 `export_sync_state` 按 `(target_profile, local_id)` 记录上次成功同步的三重哈希与远端版本：

| 差异情况 | 判定动作 | 典型行为 |
| --- | --- | --- |
| 本地不存在同步记录 | `create` | 新建远端页面/文件并保存 `external_id` |
| `status === 'deprecated'` | `archive` | 更新远端状态为 `deprecated` / `superseded` |
| `content_sha256` 变更（或 `--force`） | `update_content` | 更新属性并重写正文块 |
| 仅 `metadata_sha256` 或 `telemetry_sha256` 变更 | `update_props` | 仅刷新属性/热度字段，保留正文批注 |
| 三重哈希全匹配 | `skip` | 零写入跳过 |

## 3. 编写自定义导出适配器（`.evolve/exporters/*.mjs`）

将任意自定义 ESM 模块放入 `<project>/.evolve/exporters/<name>.mjs` 或 `~/.evolve/exporters/<name>.mjs`（或通过 `--exporter <file.mjs>` 显式加载）：

1. 复制 [自定义导出器模板](../scripts/custom-exporter-template.mjs) 作为起点；
2. 导出包含 `name`、`description` 与 `async export(bundle, context)` 的对象（`default` 或命名导出 `adapter`）；
3. 通过 `evolve kb export --list-targets` 验证已被自动发现，再用 `--target <name> --dry-run` 预演 diff；
4. 若需要增量状态，可从 `self-evolving-workflow` 导入 `readSyncStateMap` 与 `upsertSyncState` 复用 `.evolve/telemetry.db`。

## 完成标准

- 目标适配器通过 `--list-targets` 可见，且 `--dry-run` 与真实导出均返回规范 `evolve-kb-export-report/1.0` 结果。
