# Belay

BB plugin delivering **deterministic verification & anti-drift engineering** on top of Belay's pure core (`belay-core/`) and non-native host physics (`belay-host/`):

- **Flat Acceptance Contracts (`PASS | FAIL | BLOCKED`)**: No DAG orchestration or silent `SKIP`. Register acceptance scenarios bound to `expectedProducer` and `requiredChecks`, execute host producers (`belay.accept.run`), or verify Ed25519 signed receipts against an out-of-repo keyring (`belay.accept.verify`).
- **Host-Verified Detached Gates**: `fast | milestone | holdout` tiers execute on clean trusted `.belay/config.json` via host jobs with cancellation, log handles, and fingerprint digests. Anti-Goodhart auditing bridges to the external `belay` CLI so native `@ast-grep/napi` binaries stay out of the plugin bundle.
- **Heterogeneous Blind Review**: Read-only snapshot rounds spawn independent seat threads (`belay_submit_review` only) using hashed one-time tokens (`nonceHash` only, never plaintext), deduplicating `P0–P3` findings with dispute and closure proof tracking.
- **Cross-Session Branch Debt & CircuitBreaker**: `deferred_debt` records bind to `(repoPath, targetBranch)` and surface directly in both Thread Cockpit and Full Workbench alongside the `CLOSED | HALF_OPEN | TRIPPED` loop breaker.
- **UI-Only High-Authority Enforcement**: `review.waive`, `debt.waive`, `session.approve_signoff`, `loop.reset_breaker`, and `policy.update` are structurally excluded from agent tools and CLI, gated server-side on `ctx?.experimental_caller?.kind === "client"` (denying plugin-to-plugin `{ kind: "plugin" }` and missing callers) and returning structured `experimental_PluginRpcRefusal` codes.
- **Complete BB UI Surfaces**: Composer cascading `@belay` picker (`⌘⇧B`) for 6 built-in verification recipes (including `poteto-flow` and read-only `release-story-hunt`) and audited `agentskills.io` L1–L3 skills (including 4 bundled portable atomic skills `poteto-daily-frame`, `poteto-daily-build`, `poteto-daily-review`, `story-path-hunt`), 360px Thread Cockpit sidebar, 3-space Workbench (`任务总览` | `技能体检` | `配置`), monotonic policy editor with live gate detection, and blind-review seat profile editor.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the complete architecture and layer contract.
