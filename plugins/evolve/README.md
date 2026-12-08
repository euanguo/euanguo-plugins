# BB Evolve (`bb-plugin-evolve`)

**Zero-intrusion BB plugin edition of [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) (`v0.12.0 + PR #6`).**

BB Evolve **embeds and bridges** the upstream `self-evolving-workflow` engine (Tiered `MemoryStore` with `hot`/`warm`/`fuzzy`/`deep` lifecycle & transactional Fuzzy consolidation, Markdown Wiki, KnowledgeStore, SHA-256 Wiki Diff governance, Knowledge Telemetry & Lineage/Conflicts ledger, Knowledge Export, Topic Sessions, WorkflowStore skill commit pinning, Closeout extraction with L1 `batchCompare`, CodeGraph AST graph + architectural overview, and bundled `ew-*` skills) directly inside [BB](https://getbb.app) **without ever writing a single file into your target business repositories or worktrees**.

## Zero-Intrusion Guarantees

- **Zero files touched in business repositories**: Never creates or edits `.evolve/`, `wiki/`, `.codegraph/`, `AGENTS.md`, `CLAUDE.md`, `skills/`, or `.git/info/exclude` inside any project checkout or Git worktree.
- **Automatic multi-worktree folding**: Main checkouts, BB managed worktrees, Harbor Feature worktrees, and manual `git worktree add` directories sharing the same repository identity (`git-remote` or `git-common-dir`) automatically resolve to a shared external `<evolveRoot>` under `<pluginDataDir>/projects/<projectKey>/`.
- **Per-project opt-in / opt-out activation**: Configure which BB projects enable Evolve (or exclude unwanted projects via `all_except_excluded` / `allowlist` modes) in Settings, the Workbench scope dialog, sidebar quick switch, or `bb evolve enable|disable` — hiding disabled projects from the sidebar and keeping their agents and Closeout pipelines silent.
- **Sandboxed CodeGraph**: Host workers index each worktree through an isolated external symlink-forest sandbox under `<hostDataDir>/sandboxes/<projectKey>/<worktreeKey>/` so `.codegraph/` and Git exclude writes stay strictly outside user repositories.
- **External Private Git Skill & Overlay Versioning & Custom Per-Project Storage**: Project Rule Overlays (`overlays/RULES_OVERLAY.md`) and mirrored `skills/` live inside an isolated private Git repo inside `<evolveRoot>`, allowing upstream `WorkflowStore` / `bindWorkflowSkill` commit pinning cleanly offline. Each project can also relocate to a custom external `evolveRoot` (`setProjectStorageRoot`) with automatic zero-intrusion validation (blocking business repos, worktrees, root, and homedir) and non-destructive content migration.
- **Graceful `--omit=optional` Runtime Recovery & Upgrade-Resilient Bridge**: Resolves upstream `package.json` `exports` first and capability-probes optional modules cleanly; validate future upstream releases with `npm run sync:upstream -- --check`. Memory, Wiki, Overlays, Sessions, and Closeout run out of the box even when optional native platform addons were skipped; users can install native `@node-rs/jieba` + `@colbymchenry/codegraph` binaries into plugin-private runtime storage with one click or `bb evolve setup`.

## Features & Surfaces

- **Left Sidebar & Workbench (`navPanel` + `experimental_sidebar` + `experimental_useBadge`)**:
  - Compact single-click project list with global pending-inbox shortcut, "仅看有待审" filter, clickable pending badge jump, composite member drilldown chips, and selected-project activation switch.
  - Compact Command Bar with global **Task Activity Center** (live elapsed timer, execution log stream, `AbortController` abort), `⌘K` quick governance commands + unified cross-source search (`Memory` + `Wiki` + `CodeGraph`), **Agent Collaborative Governance Thread Launcher** (`spawnGovernanceThread` with zero-intrusion prompt framing), and seven focused views powered by `@bb-ui/*`: **Overview** (KPI strip, inline SVG 4-tier bar, 6-slot external storage matrix), **Memory & Candidates** (multi-select batch resolve, inline edit, promote to Overlay/Wiki, tier & topic filters, explicit `expandFuzzy` toggle, **Context Gate** injection simulator, Fuzzy consolidation modal, and `MemoryDetailSheet` drawer), **Wiki** (Master-Detail with inline edit, SHA-256 `propose → experimental_Diff → apply`), **Rules & Skills** (authoritative injection preview, bilingual skills, and **Skill Learnings bloat/contract diagnostics**), **Health & Export** (proactive telemetry promotion banners, inline SVG freshness meters & interactive lineage/conflict directed graph, conflict grouping & resolved history, inline Lint consolidation buttons, and `<evolveRoot>/exports/` export), **Sessions** (expandable step/run knowledge provenance timeline & **ArtifactPreviewDialog** with read-only translation), and **CodeGraph** (SVG symbol kind/file-hub overview, group-by-file results, and interactive 1–3 hop hourglass Callers↔Center↔Callees SVG).
  - Responsive desktop & mobile layout with SWR client caching, in-page project switching (`<Select>`), wrapped tabs, and full-page scroll.
- **Thread Right Panel (`experimental_tab`) & Context Row (`experimental_threadContextCardRow`)**:
  - Sticky compact header with real `contextBudgetChars` progress bar and 3-tab companion: **检索 & 快记** (unified Memory + Wiki + CodeGraph recall with one-click Composer insert, plus Memory/Overlay quick capture), **待审** (in-place candidate approval/rejection), and **注入透视** (*"What Agent Sees"*).
  - On-demand Closeout extraction directly from the thread panel.
- **Settings & Cascading Model Picker (`settingsSection` + dedicated `evolve-mark` footer button)**:
  - Cascading BB Provider / Model / Reasoning Level dropdowns sourced live from BB's installed provider registry and model catalog (`experimental_useProviders()` + `sdk.providers.models()`), with live **connectivity probe** (`testExtractorModel`) and forwarded to Closeout extraction & governance threads.
  - Commit-on-release Sliders (`onValueCommit`), per-project opt-in/out and custom external directory management, runtime capability matrix (`SkillLearnings`, `Telemetry`, `Export`, `WikiDiff`, `CodeGraph`, etc.), and one-click navigation back to the Evolve Workbench.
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
