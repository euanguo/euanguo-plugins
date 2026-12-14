<div align="center">

<img src="assets/logo.svg" alt="Self-Evolving Workflow Logo" width="72" height="72" />

# Self-Evolving Workflow

**面向代码助手的自进化工作流引擎**：用可恢复的 **Session / Run** 编排工程任务，融合本地 **代码图谱 + 受治 Wiki + 工作记忆**，并基于执行证据回放持续改进 Skill。

[![npm version](https://img.shields.io/npm/v/self-evolving-workflow?color=cb3837&logo=npm)](https://www.npmjs.com/package/self-evolving-workflow)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.16.0-339933?logo=node.js&logoColor=white)](package.json)
[![Hosts](https://img.shields.io/badge/Hosts-Codex%20%C2%B7%20Claude%20%C2%B7%20Antigravity-111827)](docs/install.md)
[![Changelog](https://img.shields.io/badge/Changelog-v0.13.0-2563eb)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[快速开始](#快速开始) · [核心能力](#核心能力) · [工作流 Skills](#工作流-skills) · [安装与升级](docs/install.md) · [更新日志](CHANGELOG.md)

</div>

![Self-Evolving Workflow 总览，展示从任务到 Session、Run、验证封存及知识复用的流程](docs/images/workflow-overview.png)

## 核心能力

| 维度 | 设计机制 |
| --- | --- |
| **可恢复编排** | 每个 `Run` 固定绑定 Git Commit、Skill 目录校验和与产物契约，支持 CAS 并发控制、断点续跑与目标闭环。 |
| **三合一上下文底座** | 将本地代码图谱（`.codegraph/`）、受治 Markdown Wiki（`wiki/entries/`）与工作记忆（`.evolve/`）合流检索，每次读取生成 `knowledge-reads.json` 审计回执，并记录查询热点、冲突生命周期、替换血缘与增量导出同步状态（`.evolve/telemetry.db`）。 |
| **多宿主开箱即用** | 统一支持 **Codex CLI**、**Claude Code** 与 **Antigravity**；项目级默认采用 `.agents/skills/`，并支持 `.evolve/` 团队隔离软链与三平台原生插件。 |
| **证据驱动自进化** | 会话收尾自动采集执行信号与记忆候选，经 `skill draft` → 沙盒 `skill replay` 对比验证后再 `skill apply` 或 `rollback`。 |

---

## 快速开始

> 需要 `Node.js >= 22.16.0` 与 `Git`。完整宿主路径映射、隔离软链与升级用法见 [安装与升级指南](docs/install.md)。

```sh
# 1. 全局安装 CLI
npm install -g self-evolving-workflow

# 2. 在项目根目录安装（默认写入 .agents/skills/、.agents/agents/ 与 AGENTS.md）
evolve skill install --scope project --yes

# 3. 写入并检索一条工作记忆，验证 CLI 与本地存储
evolve kb add --kind episodic "发布前运行回归测试。" --id quickstart-regression --type work_method --session quickstart
evolve search "回归测试" --mode context --session quickstart
```

<details>
<summary>更多安装方式：团队隔离软链 / 原生插件（Claude · Codex · Antigravity） / 一键升级</summary>

- **团队隔离与按需软链（团队协作推荐）**：安装到 `.evolve/` 并仅在本机软链到宿主目录（自动写入 `.git/info/exclude`）：
  ```sh
  evolve skill install --scope project --host evolve --yes
  evolve skill link --host agy --install-hook
  ```
- **通过 CLI 安装或导出原生插件包**：
  ```sh
  evolve skill install --plugin --scope project --host all --yes
  evolve skill install --plugin --path ./dist-plugin --yes   # 仅导出干净插件包
  ```
- **从 GitHub / 本地仓库添加到宿主 Marketplace**（请确保全局已安装 `self-evolving-workflow` CLI）：
  ```sh
  claude plugin marketplace add catlog22/self-evolving-workflow
  claude plugin install self-evolving-workflow@self-evolving-workflow --scope user

  codex plugin marketplace add catlog22/self-evolving-workflow
  codex plugin add self-evolving-workflow@self-evolving-workflow

  agy plugin install <path-to-exported-plugin-or-repo>
  ```
- **状态检查与一键增量更新**：
  ```sh
  evolve skill status        # 查看项目级与宿主同步状态
  evolve update              # 自动检测已安装目标并升级、清理退役旧包
  ```

</details>

---

## 工作流 Skills

![编排、知识与自进化核心工作流 Skill](docs/images/workflow-skills.png)

| Skill | 定位与适用场景 |
| --- | --- |
| [ew-orchestrate](skills/ew-orchestrate/SKILL.md) | 串行编排初始化、规划、执行、验证与评审；轻量单步任务自动走内置 `ew-companion`。 |
| [ew-knowledge](skills/ew-knowledge/SKILL.md) | 统一承担 Knowledge Gate 检索、工作记忆同步、收尾沉淀、候选审查与 Wiki 发布/迁移。 |
| [ew-knowledge-curate](skills/ew-knowledge-curate/SKILL.md) | 基于查询热点、零命中缺口、冲突台账与替换血缘执行知识整理，并支持 Notion、Markdown、JSON IR 及自定义插件增量导出。 |
| [ew-odyssey](skills/ew-odyssey/SKILL.md) | 独立多轮迭代排查（`debug`）、质量/架构深化（`improve`/`arch`）、多维评审（`review`）与安全/UI 审计。 |
| [ew-swarm](skills/ew-swarm/SKILL.md) | 对复杂或竞争性方案派出多路探索者并行实验、独立评分筛选与收敛。 |
| [ew-prototype](skills/ew-prototype/SKILL.md) | 双轨原型工作流（`session-mode: run`）：架构选型与量化评估（`arch`）及前端风格/交互原型（`frontend`），随包内置离线 UI/架构数据集与 Node 工具并输出 `DESIGN.md` / ADR 契约。 |
| [ew-skill-design](skills/ew-skill-design/SKILL.md) | 设计或迁移 Skill 包，定义输入/输出契约并校验结构完整性。 |
| [workflow-evolve](skills/workflow-evolve/SKILL.md) | 基于执行日志与记忆提取 Skill 改进草案，经沙盒回放对比后再应用或回滚。 |
| [ew-impeccable](skills/ew-impeccable/SKILL.md) | 继承原型批准的 `DESIGN.md` / `PRODUCT.md`，负责 Web 与原生移动界面的结构对齐、质量审计、细节打磨与收尾文档化。 |

### Impeccable 界面设计引擎

![Impeccable 的四个入口，分别用于定义方向、设计评审、检查质量和打磨细节](docs/images/impeccable-skill.png)

内置 **Impeccable 4.9.2** 设计手册与检测引擎（`impeccable.mjs`），核心链路覆盖 `shape` → `critique` → `audit` → `polish`：

```sh
evolve skill workflows show ew-impeccable
```

---

## 知识检索、代码图谱与常用命令

- **代码图谱（`.codegraph/`）**：在 Git 仓库中按变更增量建库与解析调用关系：
  ```sh
  evolve code search "<symbol>"
  evolve code graph "<symbol-id>" --direction callers --depth 2
  evolve code trace "<from-id>" "<to-id>"
  ```
- **会话与运行恢复**：`evolve session list`、`evolve session get --session <id>`、`evolve run get <run-id> --session <id>`、`evolve run read artifact <run-id> <alias> --session <id>`。
- **知识遥测、整理与可扩展导出**（详见 [知识遥测与可扩展导出指南](docs/knowledge-telemetry-export.md)）：
  ```sh
  evolve kb analytics --since 30d --format compact                # 查询热点、零命中缺口与待晋升记忆
  evolve kb conflicts --status unresolved                         # 查看未决冲突台账
  evolve kb lineage <id>                                          # 查看替换/合并/晋升血缘链
  evolve kb export --target notion --database-id <id> --dry-run   # 预演 Notion 增量导出（支持 markdown / json / 自定义插件）
  ```
- **多宿主同步与进化**：`evolve kb config --host all` / `evolve kb sync --host all` 采集 Codex、Claude Code 与 Antigravity 历史记录，再通过 `kb harvest` → `skill draft` → `skill replay` → `skill apply` 完成迭代。

---

## 文档与开发

- **指南与参考**：[安装与升级](docs/install.md) · [知识遥测与可扩展导出](docs/knowledge-telemetry-export.md) · [Session 与 Run 控制循环](skills/ew-orchestrate/references/orchestrator-run-loop.md) · [知识路由与治理](skills/ew-knowledge/references/knowledge-route.md) · [更新日志](CHANGELOG.md)
- **从 Maestro Flow 迁移**：`evolve kb import --knowhow-only` 预览旧版知识，确认后追加 `--apply` 导入 Wiki；支持 `--root <target>` 与 `--repository "<UUID>"`。
- **源码构建与验证**：
  ```sh
  npm ci && npm test          # 编译 TypeScript 并运行全量单测与集成测试
  npm run test:ew-layout      # 校验 Skill 包结构、文档链接与前端契约
  node dist/workflow-cli.js skill validate --all
  ```

## 致谢与许可

- 工作流设计与代码图谱钩子延续/参考自 [Maestro Flow](https://github.com/catlog22/maestro-flow)（[图谱初始化](https://github.com/catlog22/maestro-flow/blob/master/src/hooks/kg-auto-init.ts) · [图谱同步](https://github.com/catlog22/maestro-flow/blob/master/src/hooks/kg-sync-hook.ts)）。
- 记忆与 Wiki 引擎复用了 [TencentDB Agent Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory/tree/42d4cde50c5a83182fced8c584f9ddb32a620615) 的部分 MIT 实现。
- `ew-impeccable` 保留 Paul Bakaus / Maestro Flow 适配版 Apache-2.0 声明（[来源](skills/ew-impeccable/UPSTREAM.md) · [许可](skills/ew-impeccable/LICENSE) · [说明](skills/ew-impeccable/NOTICE.md)）；其余代码基于 [MIT 许可证](LICENSE) 开源。

## 显式选择 CodeGraph SDK

默认使用随 Evolve 安装的 CodeGraph。需要验证兼容的自定义构建时，可将
`EVOLVE_CODEGRAPH_PATH` 设为已构建的 `@colbymchenry/codegraph` 包根目录绝对路径，
或在项目本机 `.evolve/config.json` 中设置 `codegraphPath`。环境变量优先，
项目设置按实际 `--root` 读取；不从业务项目依赖或 PATH 自动选择 SDK。

`evolve code backend` 返回实际 SDK 来源、版本与入口。显式配置无效时会报错，
不会静默回退。每个进程固定一个后端，切换配置后须重启长驻进程。
配置的包应为可信本地构建；加载 SDK 会执行其中的代码。此选项不负责下载、
构建或更新 SDK，也不改变组件代码索引的范围。
