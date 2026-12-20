# bb-plugin-belay

Deterministic verification & anti-drift harness for [BB](https://getbb.app) powered by [Belay](https://github.com/euanguo/belay).

- **Flat Acceptance Contracts**: Three-state `PASS | FAIL | BLOCKED` scenarios (zero DAG) bound to registered host producers or signed Ed25519 external evidence receipts.
- **Host-Verified Gates & Anti-Goodhart**: Detached `fast | milestone | holdout` gate execution against clean trusted `.belay/config.json`, bridging AST checks through the external `belay` CLI so native `@ast-grep/napi` binaries are never bundled into `esbuild`.
- **Heterogeneous Blind Review**: Isolated read-only snapshot review rounds with hashed one-time seat tokens (`nonceHash` only), deduplicated `P0–P3` findings, and explicit closure proofs.
- **Cross-Session Branch Debt & CircuitBreaker**: Deferrable debt bound to `(repoPath, targetBranch)` to block merge laundering, plus oscillation/no-progress/error-repeat breaker protection.
- **Complete BB UI Surfaces**: Composer cascading `@belay` picker (`⌘⇧B`), 360px Thread Cockpit sidebar, 3-space Workbench (`任务总览` | `技能体检` | `配置`), `agentskills.io` L1–L3 skill security audit, and UI-only high-authority confirmation dialogs.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin belay
```

## Development

```sh
npm install
npm run sync:core       # mirrors ../belay (override with BELAY_SOURCE_DIR)
npm run check           # check:core + typecheck + lint + lint:boundaries + test + build
npx bb plugin doctor .
```

## Documentation

- [`PLUGIN_OVERVIEW.md`](PLUGIN_OVERVIEW.md) — Concise capability summary
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Layer boundaries, RPC contracts, ACI tools, and UI architecture
- [`skills/belay/SKILL.md`](skills/belay/SKILL.md) — Progressive-disclosure operator guide
