# BB Evolve (`bb-plugin-evolve`)

**Zero-intrusion BB plugin edition of [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) (`v0.12.0 + PR #6`).**

BB Evolve **embeds and bridges** the upstream `self-evolving-workflow` engine (Tiered `MemoryStore` with `hot`/`warm`/`fuzzy`/`deep` lifecycle & transactional Fuzzy consolidation, Markdown Wiki, KnowledgeStore, SHA-256 Wiki Diff governance, Knowledge Telemetry & Lineage/Conflicts ledger, Knowledge Export, Topic Sessions, WorkflowStore skill commit pinning, Closeout extraction with L1 `batchCompare`, CodeGraph AST graph + architectural overview, and bundled `ew-*` skills) directly inside [BB](https://getbb.app) **without ever writing a single file into your target business repositories or worktrees**.

## Zero-Intrusion Guarantees

- **Zero files touched in business repositories**: Never creates or edits `.evolve/`, `wiki/`, `.codegraph/`, `AGENTS.md`, `CLAUDE.md`, `skills/`, or `.git/info/exclude` inside any project checkout or Git worktree.
- **Automatic multi-worktree folding**: Main checkouts, BB managed worktrees, Harbor Feature worktrees, and manual `git worktree add` directories sharing the same repository identity (`git-remote` or `git-common-dir`) automatically resolve to a shared external `<evolveRoot>` under `<pluginDataDir>/projects/<projectKey>/`.
- **Per-project opt-in / opt-out activation**: Configure which BB projects enable Evolve (or exclude unwanted projects via `all_except_excluded` / `allowlist` modes) in Settings, the Workbench scope dialog, sidebar quick switch, or `bb evolve enable|disable` — hiding disabled projects from the sidebar and keeping their agents and Closeout pipelines silent.
- **Sandboxed CodeGraph**: Host workers index each worktree through an isolated external symlink-forest sandbox under `<hostDataDir>/sandboxes/<projectKey>/<worktreeKey>/` so `.codegraph/` and Git exclude writes stay strictly outside user repositories.
- **External Private Git Skill & Overlay Versioning**: Project Rule Overlays (`overlays/RULES_OVERLAY.md`) and mirrored `skills/` live inside an isolated private Git repo inside `<evolveRoot>`, allowing upstream `WorkflowStore` / `bindWorkflowSkill` commit pinning cleanly offline.
- **Graceful `--omit=optional` Runtime Recovery & Upgrade-Resilient Bridge**: Resolves upstream `package.json` `exports` first and capability-probes optional modules cleanly; validate future upstream releases with `npm run sync:upstream -- --check`. Memory, Wiki, Overlays, Sessions, and Closeout run out of the box even when optional native platform addons were skipped; users can install native `@node-rs/jieba` + `@colbymchenry/codegraph` binaries into plugin-private runtime storage with one click or `bb evolve setup`.

## Features & Surfaces

- **Left Sidebar & Workbench (`navPanel` + `experimental_sidebar` + `experimental_useBadge`)**:
  - Compact single-click project list with global pending-inbox shortcut, "仅看有待审" filter, clickable pending badge jump, composite member drilldown chips, and selected-project activation switch.
  - Compact Command Bar with `⌘K` unified cross-source search (`Memory` + `Wiki` + `CodeGraph`) and seven focused views powered by `@bb-ui/*`: **Overview** (KPI strip + 4-tier memory & topic summary strip), **Memory & Candidates** (multi-select batch resolve, inline edit, promote to Overlay/Wiki, tier & topic filters, Fuzzy consolidation & Dry-Run modal, and right-side `MemoryDetailSheet` with lineage/usage/feedback promotion & member drilldown), **Wiki** (Master-Detail with inline edit, SHA-256 `propose → experimental_Diff → apply` governance, and outlinks/backlinks navigation), **Rules & Skills** (authoritative backend injection preview & searchable bilingual skills), **Health & Export** (Telemetry query hotspots/zero-hit gaps, P0/P1/P2 Lint with 4-tier summary, Wiki Diff & Conflict adjudication, and external `<evolveRoot>/exports/` export), **Sessions**, and **CodeGraph** (architectural hub overview & interactive Callers/Callees drilldown trail).
  - Responsive desktop & mobile layout with SWR client caching, in-page project switching (`<Select>`), wrapped tabs, and full-page scroll.
- **Thread Right Panel (`experimental_tab`) & Context Row (`experimental_threadContextCardRow`)**:
  - Sticky compact header with real `contextBudgetChars` progress bar and 3-tab companion: **检索 & 快记** (unified Memory + Wiki + CodeGraph recall with one-click Composer insert, plus Memory/Overlay quick capture), **待审** (in-place candidate approval/rejection), and **注入透视** (*"What Agent Sees"*).
  - On-demand Closeout extraction directly from the thread panel.
- **Settings & Cascading Model Picker (`settingsSection` + dedicated `evolve-mark` footer button)**:
  - Cascading BB Provider / Model / Reasoning Level dropdowns sourced live from BB's installed provider registry and model catalog (`experimental_useProviders()` + `sdk.providers.models()`), forwarded to Closeout extraction threads.
  - Commit-on-release Sliders (`onValueCommit`), per-project opt-in / opt-out management, runtime capability matrix (`Telemetry`, `Export`, `WikiDiff`, `CodeGraph`, etc.), and one-click navigation back to the Evolve Workbench.
- **Agent Tools (`evolve_*`) & Bundled Skills**:
  - Native tools: `evolve_recall`, `evolve_record`, `evolve_wiki`, `evolve_session`, `evolve_code`, `evolve_closeout`.
  - Bundled upstream skills: `ew-orchestrate`, `ew-knowledge`, `ew-knowledge-curate`, `ew-odyssey`, `ew-swarm`, `ew-impeccable`, `ew-prototype`, `ew-skill-design`, `workflow-evolve`, plus BB bridge guide `evolve`.
- **CLI**:
  - `bb evolve status [--json]`
  - `bb evolve sync`
  - `bb evolve enable <projectKey|displayName>`
  - `bb evolve disable <projectKey|displayName>`
  - `bb evolve recall <projectKey> [query] [--tier hot|warm|fuzzy|deep|top|all] [--topic <name>] [--fuzzy <id>]`
  - `bb evolve topics <projectKey>`
  - `bb evolve consolidate <projectKey> [--mode auto|extractive|llm] [--dry-run] [--force-fold]`

## Development & Verification

```sh
cd plugins/evolve
npm install
npm run check
```

From repository root, verify `@bb-ui/*` registry parity and public-repo sanitization:

```sh
node scripts/sync-bb-ui.mjs --check
node scripts/check-sanitization.mjs
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [AGENTS.md](AGENTS.md) for architecture details and sync constraints.

## License & Upstream Attribution

Licensed under the MIT License ([LICENSE](LICENSE)). Embeds and bridges [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) under MIT License; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
