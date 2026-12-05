# Notion 无头导出参考（方式 B）

内置 `notion` 适配器通过 Node 原生 `fetch` 调用 Notion REST API（`Notion-Version: 2022-06-28`），无需运行交互式 MCP 工具即可在本地定时任务或 CI 中执行增量同步。

## 1. 鉴权与目标配置

按以下优先级解析配置（建议仅通过环境变量或本地未提交配置保存 Token）：

1. **CLI 参数**：`--database-id <id>`、`--parent-page-id <id>`、`--target-profile <name>`
2. **环境变量**：`NOTION_TOKEN`（或 `NOTION_API_KEY`）、`NOTION_DATABASE_ID`、`NOTION_PARENT_PAGE_ID`
3. **配置文件**（`.evolve/config.json` 或 `~/.evolve/config.json`）：

```json
{
  "exporters": {
    "notion": {
      "databaseId": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      "targetProfile": "notion:team-kb"
    }
  }
}
```

- 首次无目标库时可传 `--parent-page-id <page-id>`，适配器将自动在该页面下创建标题为 `Evolve Knowledge Base` 的 Database；
- 绑定已有 Database 时，适配器会 `GET /v1/databases/:id` 并仅补充缺失的 Evolve 属性列（保留原有标题列 `title` 名称及其他自定义列）。

## 2. 自动对齐的 Database 属性

| Notion 属性名 | 类型 | 来源字段 |
| --- | --- | --- |
| `Name`（或已有 `title` 列） | `title` | `entry.title` |
| `Evolve ID` | `rich_text` | `entry.local_id`（用于无本地缓存时的远端重连去重） |
| `Kind` / `Scope` / `Status` / `Authority` / `Confidence` | `select` | 对应枚举（`deprecated` 且含 `superseded_by` 时映射为 `superseded`） |
| `Categories` | `multi_select` | `entry.categories` |
| `Search Hits` / `Read Count` / `Helpful` / `Adopted` / `Ineffective` / `Conflicts` / `Freshness` | `number` | `entry.usage` 实时指标 |
| `Content SHA` / `Superseded By` / `Sources` | `rich_text` | `content_sha256`、`superseded_by`、`sources` |
| `Updated At` | `date` | `entry.updated_at` |
| `Superseded By Page`（可选，需在库中预设 `relation` 列） | `relation` | 自动关联后继条目的 Notion Page ID |

## 3. 安全同步流程

```text
# 1. 先预演本地待同步变更量（无需修改远端）
evolve kb export --root <project> --target notion --database-id <db-id> --dry-run

# 2. 执行增量同步（仅写入变更项；若仅热度变化则只更新 Properties）
evolve kb export --root <project> --target notion --database-id <db-id>

# 3. 含已退役/被取代条目一并归档同步
evolve kb export --root <project> --target notion --database-id <db-id> --include-deprecated
```

- 若某条记录在 Notion 端被人工编辑过（`last_edited_time` 与本地 `remote_revision` 不一致），内容变更默认报错拦截；确认以本地为准时再显式追加 `--force`。

## 完成标准

- 预演无意外覆盖；真实同步返回 `errors: 0` 且 `.evolve/telemetry.db` 已记录各条目的 `external_id` 与 `remote_revision`。
