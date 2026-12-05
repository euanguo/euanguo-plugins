# Evolve Plugin (`plugins/evolve`) Engineering & Architecture Sync Rules

All work inside `plugins/evolve/` MUST preserve the zero-intrusion contract and keep [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) synchronized with the implementation.

---

## 1. Embed-Upstream & Zero-Intrusion Invariants

1. **Embed & Bridge upstream, do not rewrite**: Core Memory, Hybrid Search, Wiki, KnowledgeStore, Topic Sessions/Runs, Closeout/Retrospective, CodeGraph, and built-in `skills/` MUST come from the embedded [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) upstream core under `vendor/self-evolving-workflow/` rather than reimplementing engines. Keep bridge adapters under `bridge/`, `host/`, and `server/`.
2. **Never write into target business repositories**: `plugins/evolve` MUST NEVER create or edit `AGENTS.md`, `CLAUDE.md`, `skills/`, `.agents/`, `.claude/`, `.codex/`, `.evolve/`, `wiki/`, `.codegraph/`, or `.git/info/exclude` inside any user project or Git worktree.
3. **External `evolveRoot` & sandbox storage**: All project-scoped upstream `.evolve/` DBs, `wiki/`, `overlays/`, and private `skills-repo` Git history live under `<pluginDataDir>/evolve-storage/projects/<projectKey>/` (managed via `data.db` registry & `ProjectSyncIndexCache`). Private external Git commits (`bridge/external-root.ts`) MUST inspect `git diff --cached --name-only` and commit with `-c commit.gpgsign=false -c core.hooksPath=/dev/null --no-verify` so untracked `.evolve/` DBs or global user hooks never break external commits.
4. **Upstream contract & host artifact resilience**:
   - BB copies standalone `dist/host.js` into isolated `~/.bb/plugin-host-artifacts/evolve/<digest>/` without `vendor/` or `node_modules/`. Always forward `pluginRootHint` from Server to Host RPCs on local hosts and probe `<hostDataDir>/native-runtime` cleanly for remote hosts / `--omit=optional` environments.
   - Upstream `MemoryStore.list({ limit })` strictly requires integer `1 <= limit <= 100`.
   - `computeProjectIdentity` derives ASCII slugs from canonical `normalizedRemote` / `commonDir` repo names first (never let CJK display names or misfiled BB project labels split a Git repo into multiple keys). BB `Personal` spaces (`bbProjectKind === "personal"` or `workspaceProvisionType === "personal"`) unconditionally collapse into one canonical `bb-project` row (`plain-directory`) without splitting `thr_*` thread sandboxes or scanning child repos. For confirmed non-Git directories (`hostFact.isDirectory && !commonDir`) and strict container children (`bbProjectSourcePath`), `directory` (`dir:<realPath>`) takes precedence over `bb-project` so distinct workspaces under container BB projects never collide. Host scans `depth = 1` child Git repos (`MAX_COMPOSITE_CHILD_REPOS = 12`) purely via filesystem topology (zero third-party plugin coupling), reconciles `evolve_workspace_members`, marks unregistered disk-only children with `is_implicit_member = 1` (hidden from top-level switchers/counts while participating in federated recall/CodeGraph/drilldown and upgrading to `0` if registered as a BB Project), and `syncBbProjects()` skips destroyed environments and prunes legacy empty container shells, stale `thr_*` sandboxes, and orphan implicit rows without ever deleting rows with persisted knowledge.
   - Verified BB host `experimental_Icon` names also include `Edit` and `ArrowRight` (for workspace rename and member drilldown).
5. **Harbor UI parity & native BB components**: Subscribe to the full BB primitive kit via `bb-ui.json` + `node scripts/sync-bb-ui.mjs --sync-plugins`, import via `@bb-ui/*` and `@get-bb/plugin-sdk/app` (`Markdown`, `experimental_Diff`, `experimental_SourceCode`, `experimental_DetailRow`, `experimental_ProviderIcon`, `ConfirmDeleteDialog`, `SettingsSection`, `Select`, `Button`, `Alert`, `DropdownMenu`, `Checkbox`, etc. — avoid hand-rolled `<pre>` or bare `<button>`), keep `defineRpcContract` browser-safe (`import type` helper), maintain `[data-bb-plugin="evolve"]` on Select/Dialog/DropdownMenu portals + `light-dark(...)` tokens + `h-full overflow-y-auto` + responsive mobile cards/project switcher, never constrain a Radix `<ScrollArea>` with `max-h-*` on Root alone (pass height/max-height on `viewportProps={{ className: "... h-auto overscroll-contain" }}` so its viewport actually scrolls), register dedicated icon `evolve-mark` via `app.experimental_icons.register` (so `sidebarFooterAction` does not collide with `Settings` gear icons), and only use verified BB host `experimental_Icon` names (`Workflow`, `GridView`, `Layers`, `FileText`, `SlidersHorizontal`, `ListTodo`, `Code`, `GitBranch`, `FolderGit`, `FolderSync`, `Lock`, `Loading`, `Clock`, `Check`, `Plus`, `Search`, `Trash2`, `Info`, `Pin`, `Settings`, `AlertTriangle`, `AlertCircle`, `Edit`, `ArrowRight`, `ExternalLink`, `Copy`, `MoreHorizontal`, `RotateCcw`, `Archive`, `X`, `ChevronDown`, `ChevronUp`, `ChevronRight`, `ChevronLeft`) for host-rendered slots.
6. **Per-project & inherited activation isolation & Closeout safety**: `resolveProjectActivation()` (explicit disable > explicit enable > composite-workspace explicit member inheritance > default mode; `is_implicit_member` rows follow their parent composite workspace rather than inflating top-level toggles) is authoritative across `bb.agents.configure`, `evolve_*` tools, `handleThreadIdleOrArchived` Closeout, `EvolveSidebar`, `EvolveWorkbenchPage`, `EvolveContextCardRow`, and `bb evolve enable|disable`. Always ignore internal `Evolve Closeout (` extractor threads during Closeout hooks, filter exploratory questions, and dedupe candidates by `(projectKey, kind, content)`.
   - Composite workspaces split `bb.agents.configure` budget into two tiers (~70% enabled `primary` member constraints + ~30% workspace memories/sessions), keep `reference` repos on-demand only (`evolve_recall` / `evolve_code`), aggregate member git status during Closeout, and support promoting Candidates to any enabled member via `resolveCandidate({ targetProjectKey })`.
7. **Upgrade-resilient bridge loading**: `bridge/upstream-loader.ts` resolves upstream `package.json` `"exports"` first and probes optional sub-capabilities (`kb`, `closeout`, `workflowRuntime`, `workflowSkills`, `knowledgeLint`, `knowledgeTelemetry`, `knowledgeExport`, `wikiChange`) cleanly without crashing if optional internal submodules move, while skipping standalone MCP-only dependencies (`@modelcontextprotocol/*`, `zod`). All formal exports target `<evolveRoot>/exports/` strictly outside business repos. Validate upstream upgrades with `npm run sync:upstream -- --check`, which also verifies bilingual Chinese-prefixed `SKILL.md` descriptions declared in `scripts/skill-zh-prefixes.json` (while preserving original English descriptions and bodies; re-applied automatically on `--from`/`--npm --apply` sync or via `--localize-skills`).

---

## 2. Mandatory Architecture Sync Checklist

Before completing any task that modifies `plugins/evolve/`, verify whether any of the following changed and update [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) in the **same** change:

- Upstream `self-evolving-workflow` embedded version, exposed upstream modules, or directory layout -> update **Section 2 & 7**.
- Project / Worktree resolution (`projectKey`, `git-common-dir`, `remoteUrl`), external `evolveRoot`, or sharing boundaries -> update **Section 3 & 4.1**.
- `ProjectSyncIndexCache`, `bb.agents.configure` / `contributeInstructions`, `evolve_*` tools, bundled `skills/`, `bb evolve` CLI, or Closeout pipeline -> update **Section 4.2**.
- Project Rule Overlays, private `<evolveRoot>` Git skill pinning, or CodeGraph external sandbox / optional native runtime handling -> update **Section 4.3 & 4.4**.
- `bb-ui.json` items, portal/z-index coordination, `rpc-contract.ts`, left-rail `navPanel` / `experimental_sidebar`, thread right-panel `experimental_tab`, Composer integrations, or Settings -> update **Section 5 & 6**.
- Milestone completion or scope changes -> update **Section 8** status.

---

## 3. Verification Gates

Run before finishing any `plugins/evolve/` iteration (from repository root unless noted):
- `node scripts/sync-bb-ui.mjs --check`
- `node scripts/check-sanitization.mjs`
- `cd plugins/evolve && npm run check` (runs `tsc --noEmit`, `tsconfig.source-strict.json`, `biome lint .`, `node --test`, and `bb plugin build .`)
