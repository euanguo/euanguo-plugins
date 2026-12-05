# General Architecture Patterns, Ownership & Technology Selection Guide

Synthesizes methodology from `magnus919/agent-skills`, `wshobson/agents`, `alirezarezvani/senior-architect`, and `sauljabin/agentskills`.

## 1. Frame Drivers, Quality Scenarios & Coupling Ownership

Before comparing boxes on a diagram:
- **Quality Scenarios**: Express non-functional goals as concrete pairs `(Stimulus, Boundary, Response Measure)` (e.g., *"Under 10k concurrent rows, UI table sort completes < 16ms"*). Never invent ungrounded scale or SLA targets.
- **Granularity Test**: Split a boundary into an independent service/process ONLY when it has: (1) a coherent policy, (2) distinct operational scaling or release cadence, (3) an authoritative non-shared data store, and (4) acceptable failure/latency across the boundary. Otherwise prefer a **Modular Monolith** with enforced import boundaries.
- **Deletion & Depth Test (Ousterhout)**: Favor **deep modules** (simple narrow external interface hiding substantive complexity) over **shallow pass-through wrappers**.

## 2. Structural Style Matrix

| Pattern / Style | Best Applied When | Avoid / Anti-Pattern Warning |
| --- | --- | --- |
| **Modular Monolith** | Single deployable unit needed with strict module encapsulation and future extractability | Avoid sharing mutable tables directly across modules (`coupling -> hidden distributed state`) |
| **Hexagonal (Ports & Adapters)** | Core domain invariants must execute in unit tests without live DB/network/OS UI | Avoid 1:1 shallow pass-through interfaces around trivial CRUD (`YAML/DTO tax`) |
| **Vertical Slice / Feature-Based** | Fast feature delivery with low cross-feature overlap (e.g. SaaS CRUD, admin routes) | Extract shared domain primitives once `>= 3` slices duplicate core invariants |
| **Control Plane + Worker Pipeline** | Long-running solvers, LLM/agent tasks, heavy I/O decoupled from responsive API/UI | Do not stream multi-MB intermediate state through control-plane RPC JSON |
| **CQRS / Outbox / Event-Driven** | High write/read asymmetry or reliable cross-boundary side effects after DB commit | Do not adopt full Event Sourcing merely to store audit logs (`append-only log` suffices) |

## 3. Infrastructure & Technology Selection Cheatsheet

- **Database**:
  - `PostgreSQL`: general multi-user relational + JSONB + vector + strong ACID transactions.
  - `SQLite (WAL + FTS5)`: local-first desktop/CLI apps, single-node state stores, embedded workflow runtimes.
  - `DuckDB (+ Parquet/Arrow)`: local OLAP, scientific telemetry, multi-GB column scans.
  - `MongoDB`: fast-evolving schema with horizontal sharding needs (avoid complex cross-collection joins).
- **API Style**: `REST/OpenAPI` (public interoperability) | `tRPC/RPC` (TypeScript monorepo end-to-end safety) | `gRPC` (internal binary service-to-service, strict protobuf contracts) | `GraphQL` (deeply nested multi-client aggregation).
- **Distributed Workflows & Failure Behavior**: Explicitly state **authoritative state owner**, **idempotency keys**, **ordering guarantees**, **timeout/retry bounds**, and **partial-failure recovery** before finalizing any async/queue design.

## 4. Production Readiness & ADR Checklist

Every accepted architecture decision in `docs/adr/` should state:
1. Context, drivers, and rejected simpler alternatives (with evidence or explicit `evidence_gap`).
2. Authoritative data ownership & interaction boundaries.
3. Evolutionary **fitness functions** (deterministic CI checks: import-boundary lint, `arch-scan.mjs`, `evolve code`, p99 benchmark gate).
4. Failure modes, observability metrics, rollout plan, and concrete rollback strategy.
