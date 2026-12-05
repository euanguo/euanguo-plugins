# 知识整理诊断手册

本手册定义如何消费 `.evolve/telemetry.db` 遥测数据与冲突/血缘账本执行结构化知识整理。

## 1. 采集与诊断信号

执行只读诊断命令收集待整理工作集：

```text
evolve kb analytics --root <project> --since 30d --format compact
evolve kb lint --root <project> --scope local --format compact
evolve kb conflicts --root <project> --status unresolved
```

重点关注 `analytics` 输出的 5 类整理信号：

1. **零命中高频词（`zero_hit_queries`）**：近期多次搜索却命中 `0` 条结果的查询词，通常对应缺失的 `reference` 指南或 `aliases`/`keywords` 缺口。
2. **高命中低阅读（`high_hit_low_read`）**：`search_hits >= 3` 且 `read_count / search_hits <= 0.25`，说明条目 `title`、`snippet` 或标签误导召回，需重写标题或收窄 `scope`。
3. **负反馈与冲突高发（`high_negative_feedback` + `conflicts`）**：包含 `ineffective` / `conflict` 反馈以及 `open` / `contested` 冲突对，需核对最新代码锚点与实践结论后裁决。
4. **待晋升 Episodic（`promotion_candidates`）**：高频被检索、读取或采纳（`helpful` / `adopted`）但尚未在 `knowledge_lineage` 建立 `promotes_to` 边的工作记忆，适合提炼为正式 Wiki。
5. **高截断约束查询（`truncated_queries`）**：`--mode context` 下频繁触发约束字符/条数预算截断的场景，应考虑合并冗余约束或补充更精细的 `--task` / `--path` 作用域。

## 2. 受治理的整理动作

在向用户呈现固定候选与操作清单并取得授权后，按场景执行受治理变更：

### A. 替换旧条目（Supersede）

1. 通过 `evolve kb lineage <old-id>` 检查既有替换与冲突记录。
2. 编写变更 JSON 提案（使用 `kb get` 返回的规范完整 ID）：
   - 新条目声明 `supersedes: ["entries/old-rule"]`；
   - 旧条目通过 `operation: "retire"` + `superseded_by: "entries/new-rule"` 退役。
3. 暂存并人工确认后应用：`evolve kb propose <change.json> --evidence <ref>` → `evolve kb apply <change-id>`（自动写入 `knowledge_lineage` 并把相关冲突标记为 `resolved_superseded`）。

### B. 合并多条重叠知识（Merge）

1. 创建或更新主条目，在提案中指定 `merged_from: ["entries/part-a", "entries/part-b"]`；
2. 对被合并的旧条目执行 `retire` 并设置 `superseded_by` 指向主条目；
3. `kb apply` 会自动写入 `merges` 血缘并将涉及冲突标记为 `resolved_merged`。

### C. 将高频 Episodic 晋升为 Wiki（Promote）

1. 通过 `evolve kb get <memory-id>` 与 `evolve kb sources <memory-id>` 核对原始依据；
2. 提案创建新 Wiki `reference` 或 `constraint`，设置 `promoted_from: ["memory:<memory-id>"]` 与真实 `--evidence`；
3. 应用后系统自动写入 `promotes_to` 边，后续 `analytics` 不再重复将其列为 `promotion_candidates`。

### D. 单独裁决冲突状态

对经核实属于误报或已在外部解决的冲突，可执行：

```text
evolve kb conflicts resolve <conflict-id> --status dismissed --reason "<rationale>"
```

## 完成标准

- 诊断输出涵盖热点查询、零命中缺口、待晋升记忆及未决冲突；
- 所有正式 Wiki 修改均有 `kb propose` → 人类确认 → `kb apply` 闭环，且通过 `evolve kb lineage <id>` 回读验证血缘和冲突状态已更新。
