---
name: ew-prototype
description: "【双轨原型枢纽】架构选型与前端 UI 原型对比、离线数据集检索与 DESIGN.md/ADR 锁盘 — Run an architecture or frontend prototype session to select stacks/patterns or visual/interaction directions, compare candidates via pure Node.js tooling and minimal verification spikes, and commit ADRs or DESIGN.md/MASTER.md contracts."
argument-hint: "[arch|frontend|fullstack] [target|brief] [--arch] [--frontend] [--stack <id>] [--brand <slug>] [--preset <slug>] [--variance <1-10>] [--motion <1-10>] [--density <1-10>] [--rtl] [-y]"
wiki_categories: [arch]
search_profile:
  wiki: [constraints, references]
  memory: [decision, correction, work_fact]
session-mode: run
version: 0.2.0
contract:
  contract_version: 2.1
  consumes:
  - kind: context-package
    alias: upstream-context
    required: false
    schema: context-package/1.0
    role: attachment
    accepts_negative_evidence: true
  - kind: brainstorm
    alias: current-brainstorm
    required: false
    schema: brainstorm/1.0
    role: primary
    accepts_negative_evidence: true
  - kind: grill-report
    alias: current-grill
    required: false
    schema: grill-report/1.0
    role: primary
    accepts_negative_evidence: true
  - kind: priors
    alias: session-priors
    required: false
    schema: priors/1.0
    role: evidence
  produces:
  - path: outputs/prototype-decision.json
    kind: prototype-decision
    alias: current-prototype
    role: primary
    required: false
    schema: prototype-decision/1.0
---

# Prototype Hub (`arch` + `frontend`)

Use `ew-prototype` to settle open **architecture/stack decisions** (`arch`) or **visual/interaction design directions** (`frontend`) using evidence, Node.js retrieval/scoring tools, and runnable candidates before locking `ew-blueprint`, `ew-plan`, or `ew-impeccable` production work.

## 1. Track Selection (`Dual Loads`)

Load **only** the playbook required by the request (`SKILL.md` keeps context lean on every track):

- **`arch` (`--arch`, system topology, stack/database selection, desktop/scientific/agent platform design, deep core logic Spike)** -> Read [architecture playbook](playbooks/architecture.md).
- **`frontend` (`--frontend`, visual style selection, brand `DESIGN.md` exploration, `?variant=` layouts, interaction UX sandbox)** -> Read [frontend playbook](playbooks/frontend.md).
- **`fullstack` (both architecture stack and UI system undecided)** -> Run [architecture playbook](playbooks/architecture.md) **first** to lock technology stack constraints (e.g. `Tauri + React`, `PySide6`, `Next.js`), then pass the settled stack into [frontend playbook](playbooks/frontend.md).

When ambiguous and user input is available, ask once which track (`arch`, `frontend`, or `fullstack`) needs verification before loading track playbooks.

## 2. Evolve Session/Run & Knowledge Gate Adapter

- **Knowledge Gate first**: In an Evolve-managed repository, satisfy the Knowledge Gate (`evolve search "<query>" --mode context` or `session-priors` inside a bound Run via `--reads "<run_dir>/knowledge-reads.json"`) before reading code or picking candidates.
- **Resolve `<proto-base>` & verify scripts**:
  - **Standalone**: `<proto-base>` is the directory containing this `SKILL.md` (`skills/ew-prototype` or host skill dir).
  - **Bound Run (`session-mode: run`)**: `evolve run read skill` reads Markdown only from `<bound-commit>`; resolve `<proto-base>` to `<project>/skills/ew-prototype` (or installed host skill dir), keep `cwd` at project root, and verify `git diff --quiet <bound-commit> -- skills/ew-prototype/scripts`.
  - **Tooling runtime**: All scripts under `<proto-base>/scripts/` are pure **Node.js (>=22)** with zero Python or external npm dependencies.
- **Contract handoff & sealing**: Review the schema rules in [contracts spec](references/contracts.md) when emitting workspace deliverables (`DESIGN.md`, `.impeccable/design.json`, `design-ref/MASTER.md`, `PRODUCT.md`, `docs/adr/ADR-*.md`, `architecture-decision.json`). Inside a bound Run, also write `{run_dir}/outputs/prototype-decision.json` (`_meta: { kind: "prototype-decision", schema: "prototype-decision/1.0", role: "primary", alias: "current-prototype" }`) and `{run_dir}/report.md`, run `evolve kb feedback` if Wiki/memory hits were read, then seal via `evolve run complete`.

## 3. Core Invariants

1. **Prototype is evidence, not production**: Keep throwaway variants/shells isolated; preserve losing variants on `prototype/<name>` branches rather than leaving switchers in main code.
2. **Downstream `ew-impeccable` inherits from approved frontend prototypes**: `ew-prototype` owns style/direction selection and `DESIGN.md`/`PRODUCT.md` emission; `ew-impeccable` implements, audits, and polishes strictly within the approved contract.
3. **Verify before sealing**: Run `scripts/validate-tokens.cjs` (frontend when CSS/code exists) or benchmark/spike assertions (arch) and cite exact commands/results before marking decisions locked.

See [third-party notices](NOTICE.md) for upstream attributions (MIT & CC-BY-4.0).
