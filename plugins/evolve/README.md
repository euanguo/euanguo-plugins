# BB Evolve (`bb-plugin-evolve`)

**Zero-intrusion BB plugin edition of [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) (`v0.8.3`).**

BB Evolve **embeds and bridges** the upstream `self-evolving-workflow` engine (MemoryStore hybrid search, Markdown Wiki, KnowledgeStore, Topic Sessions, WorkflowStore skill commit pinning, Closeout extraction, CodeGraph AST graph, and bundled `ew-*` skills) directly inside [BB](https://getbb.app) **without ever writing a single file into your target business repositories or worktrees**.

## Zero-Intrusion Guarantees

- **Zero files touched in business repositories**: Never creates or edits `.evolve/`, `wiki/`, `.codegraph/`, `AGENTS.md`, `CLAUDE.md`, `skills/`, or `.git/info/exclude` inside any project checkout or Git worktree.
- **Automatic multi-worktree folding**: Main checkouts, BB managed worktrees, Harbor Feature worktrees, and manual `git worktree add` directories sharing the same repository identity (`git-remote` or `git-common-dir`) automatically resolve to a shared external `<evolveRoot>` under `<pluginDataDir>/projects/<projectKey>/`.
- **Per-project opt-in / opt-out activation**: Configure which BB projects enable Evolve (or exclude unwanted projects via `all_except_excluded` / `allowlist` modes) in Settings, the Workbench scope dialog, sidebar quick switch, or `bb evolve enable|disable` — hiding disabled projects from the sidebar and keeping their agents and Closeout pipelines silent.
- **Sandboxed CodeGraph**: Host workers index each worktree through an isolated external symlink-forest sandbox under `<hostDataDir>/sandboxes/<projectKey>/<worktreeKey>/` so `.codegraph/` and Git exclude writes stay strictly outside user repositories.
- **External Private Git Skill & Overlay Versioning**: Project Rule Overlays (`overlays/RULES_OVERLAY.md`) and mirrored `skills/` live inside an isolated private Git repo inside `<evolveRoot>`, allowing upstream `WorkflowStore` / `bindWorkflowSkill` commit pinning cleanly offline.
- **Graceful `--omit=optional` Runtime Recovery & Upgrade-Resilient Bridge**: Resolves upstream `package.json` `exports` first and capability-probes optional modules cleanly; validate future upstream releases with `npm run sync:upstream -- --check`. Memory, Wiki, Overlays, Sessions, and Closeout run out of the box even when optional native platform addons were skipped; users can install native `@node-rs/jieba` + `@colbymchenry/codegraph` binaries into plugin-private runtime storage with one click or `bb evolve setup`.

## Features & Surfaces

- **Left Sidebar & Workbench (`navPanel` + `experimental_sidebar` + `experimental_useBadge`)**:
  - Tree browser of all BB projects, worktrees, pending candidate badges, and quick navigation.
  - Six full views powered by `@bb-ui/*`: **Overview**, **Memory & Candidates**, **Wiki**, **Rules & Skills**, **Sessions**, and **CodeGraph**.
  - Responsive desktop & mobile layout with in-page project switching (`<Select>`), wrapped tabs, and full-page scroll.
- **Thread Right Panel (`experimental_tab`) & Context Row (`experimental_threadContextCardRow`)**:
  - Live *"What Agent Sees"* injection preview (`bb.agents.configure` envelope, budget progress, active Rule Overlays, top constraints).
  - Cross-engine quick recall (`Memory` + `Wiki` + `CodeGraph`) with one-click insert into Composer, quick manual memory capture, and on-demand Closeout extraction.
- **Settings & Cascading Model Picker (`settingsSection` + dedicated `evolve-mark` footer button)**:
  - Cascading BB Provider / Model / Reasoning Level dropdowns sourced live from BB's installed provider registry and model catalog (`experimental_useProviders()` + `sdk.providers.models()`), forwarded to Closeout extraction threads.
  - Per-project opt-in / opt-out management, runtime capability diagnostics, and one-click navigation back to the Evolve Workbench.
- **Agent Tools (`evolve_*`) & Bundled Skills**:
  - Native tools: `evolve_recall`, `evolve_record`, `evolve_wiki`, `evolve_session`, `evolve_code`, `evolve_closeout`.
  - Bundled upstream skills: `ew-orchestrate`, `ew-knowledge`, `ew-odyssey`, `ew-swarm`, `ew-impeccable`, `ew-prototype`, `ew-skill-design`, `workflow-evolve`, plus BB bridge guide `evolve`.
- **CLI**:
  - `bb evolve status [--json]`
  - `bb evolve sync`
  - `bb evolve enable <projectKey|displayName>`
  - `bb evolve disable <projectKey|displayName>`
  - `bb evolve recall <projectKey> <query>`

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
