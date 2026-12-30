# Gangway — Multi-Machine Repo Topology, Incremental Sync & Zero-GitHub Migration for BB

> Status: **v3.1 Implemented & Active (`plugins/gangway/`)**  
> Package path: `plugins/gangway/` (graduated from `labs/gangway/`, indexed in `.bb/plugins.json`).  
> Implemented surfaces: **15 UI RPC**, **23 Host RPC**, **3 authenticated binary relay HTTP routes** (`/transfers/probe`, `/transfers/chunk`), **5 ACI tools**, **10 CLI subcommands** (`status`, `topology`, `diff`, `pull`, `push`, `migrate`, `offload`, `jobs`, `cleanup`, `traffic`), Mention Provider (`gangway-peer`), `ApprovalCard` (`gangway-approval`), non-thread `ApprovalConfirmDialog` (`approvalResolve`), and `OffloadManager` (`experimental_thread.settled` auto-cleanup).  
> Transport: **`HttpBinaryRelayTransport` is active by default** (zero Base64 framing, per-chunk 256-bit Bearer tickets, HTTP `413` auto-halving, automatic fallback to `BbHostRpcTransport` when unreachable).

---

## 1. Locked Product & Architecture Decisions (v3.0)

| # | Decision | v3.0 Specification | Why (SDK & Physics Verified) |
| :-: | :--- | :--- | :--- |
| 1 | **Plugin ID & Manifest** | `gangway` declared inside `package.json["bb"]` (`server`, `host`, `app`, `skills`, `branding`; **no `bb.plugin.json`**) | BB's manifest is `package.json["bb"]`; CLI registers at runtime via `bb.cli.register(defineCli(...))`. |
| 2 | **Per-Thread Peer Context (Default OFF)** | **Composer `+` Menu (`plusMenu`) + `Mod+Shift+G` Shortcut + `bb.ui.registerMentionProvider` Mention Chip** (works identically on `new-thread`, existing threads, and active sessions, without occupying an inline composer toolbar slot!) | Solves two hard BB SDK constraints cleanly: `composer.customize` cannot intercept native Enter/Send, and `bb.agents.configure` never hot-mutates a running provider session. Inserting a Mention Chip via the `+` menu, shortcut, or `@` picker fires `resolve(itemId)` **at send time on that exact turn** (0 tokens when omitted, instant live context when attached, zero `message.dispatch` global lock, survives draft reload and queue retries). |
| 3 | **Tool Exposure Model** | **Static 5-tool compact set (~600 tokens total)** registered on Git project threads (`gangway_inspect` marked `experimental_alwaysListed: true` for Antigravity) | Because BB never hot-adds tools mid-session, toggling tools dynamically in `configure()` silently fails on warm/running sessions. Instead, all 5 compact tools stay statically mounted while **0 bytes of peer context** are injected until the user clicks the Composer button; calling write tools without an active peer binding or explicit `peerHost` returns a 1-line self-correcting hint. |
| 4 | **Bidirectional Push + Pull** | Unified directed `SourceHost → TargetHost` pipeline with **asymmetric safety** | Commits always land in `refs/gangway/<hostId>/<safeBranchOrDetached>` via CAS (`git update-ref` with `expectedOldSha`). Working-tree deltas always default to an isolated worktree under `dataDir/worktrees/<jobId>` or a staging patch—never overwriting an active peer branch or dirty working tree. |
| 5 | **Adaptive Congestion Control & Speed** | **`auto` (zero-config adaptive)** default, with explicit **`lan-fast`** (unthrottled), **`relay-safe`**, and **`metered-cellular`** (`5 MiB` soft wire guard) presets in `bb.settings.define` | Fast Lane (`< 128 KiB`) is always unthrottled. On fast LAN (`RTT < 15 ms`), `auto` runs full speed (`512 KiB–1 MiB` chunks, `inFlight = 2`). On steady WAN/relayed links (`15 ms <= RTT < 250 ms`), `auto` stays unthrottled with `256 KiB` chunks and read-ahead pipelining (`inFlight = 2`), engaging AIMD backoff (`128 KiB` chunks, `inFlight = 1`, `elapsedMs`-compensated pacing) only on true link-RTT spikes (`> 1.8×`), chunk duration collapse (`> max(1500ms, 2.5× baseline)`), or errors—recovering to unthrottled after 3 consecutive clean chunks. |
| 6 | **Poka-Yoke Security Boundary** | SQLite `thread_peer_bindings` as authority (never `pluginMetadata`); **no `includeSecrets`, no direct-overwrite, no unapproved `verifyCommand` in agent tool schemas** | `thread.pluginMetadata` is writable by the thread's own agent and `bb.rpc` reports `{ kind: "client" }` for UI/CLI/agent alike. High-risk operations stay UI/CLI-only or gated behind server-enforced `bb.ui.requestInput` (`<= 16 KiB` summary payload) plus strict `allowedCloneRoots` path confinement. |

---

## 2. Capability Architecture (6 Deep Modules)

```mermaid
flowchart TB
  subgraph UI["Layer 6 · BB UI Surfaces (@bb-ui/* via bb-ui.json)"]
    COMP["Composer + Menu & Shortcut + Peer Branch Picker Popup + Mention Chip + Sticky Banner"]
    TAB["Thread Right-Panel Tab (Current Repo Peer Sync · useTabVisible)"]
    NAV["navPanel (path: mesh · Matrix · Resumable Queue · Migration Wizard)"]
    APPR["pendingInteraction (Thread Approval Card <=16KiB · Esc-safe)"]
    SET["bb.settings.define (Scalars) + settingsSection (Host Roles & Traffic Ledger)"]
  end

  subgraph SERVER["BB Server Process"]
    ACI["Layer 5 · ACI & Mention Layer\nregisterMentionProvider (Turn-Time Context) · 5 Tools · bb gangway CLI · SKILL.md"]
    POLICY["Layer 4 · Policy & Safety Gate\n3-Tier Authority · allowedCloneRoots · CAS Guard · requestInput Bridge"]
    TOPO["Layer 1 · Topology & Identity Registry\nComposite Fingerprint (rootCommitSet + remoteUrl) · SQLite SWR Cache"]
    XFER["Layer 3 · Transfer & Adaptive Congestion Coordinator\nTransferTransport · Dynamic Chunker (128K–1M) · Resume Journal · Traffic Ledger"]
  end

  subgraph HOST["Host Entry Workers (Enrolled Machines via bb.hosts · Node 22+ ESM)"]
    GIT["Layer 2 · Git & Delta Engine\nAsync Bundle Jobs (retainWorker) · baseBlobOid Patch · Multi-File zstd/gzip · Safe FS"]
  end

  UI --> TOPO
  UI --> POLICY
  ACI --> TOPO
  ACI --> POLICY
  POLICY --> XFER
  XFER -->|"HttpBinaryRelayTransport (Default, 0-Base64) / BbHostRpcTransport (Auto-Fallback)"| GIT
  GIT -.->|"Host Signals (whileWatched-scoped repoChanged & jobProgress)"| TOPO
```

### Deep Module Contracts (Hardened)

#### Layer 1 · Topology & Identity Registry (`src/server/topology/`)
- **Discovery reuse**: Combines `bb.sdk.projects.list({ includePersonal: true })`, `bb.sdk.hosts.experimental_discoverRepos`, and `bb--git` RPC (`status`/`files`/`branches` for managed environments) before falling back to Host Entry `git-probe.ts` for unmanaged paths and root-commit fingerprinting.
- **Composite Repo Fingerprinting (Zero-GitHub safe)**:
  - Runs `git rev-list --max-parents=0 --branches --tags` → deduplicated sorted set `rootCommitShas: string[]` (gracefully returns `[]` on unborn `HEAD` instead of exiting `128`). When deriving `repoKey` across multiple instances, prefers root commits shared by the maximum subset (`>= 2`) before falling back to remote URL or union.
  - Computes `normalizedRemoteUrl` (lowercase host, strip `.git`, unify SSH/HTTPS).
  - **Anti-collision mutex rule**: If both repos have non-empty `normalizedRemoteUrl` values that **disagree**, automatic pairing is **refused** even if `rootCommitShas` overlap (prevents pairing two distinct repos bootstrapped from the same starter template!). Such pairs surface as `ambiguous` until explicitly linked by the user in SQLite `manual_repo_links`.
  - Records `isShallow` and `gangway.diet` flags on cropped migrations so shallow repos are never blindly used as full-history seeds.
- **SWR Cache & Single-Flight**: SQLite caches `machines`, `repo_instances`, `thread_peer_bindings`, `sync_jobs`, `managed_worktrees`, and `traffic_ledger`. Concurrent reads coalesce via `15s` TTL single-flight with a `3s` bounded remote timeout (`stale: true` fallback for sleeping/offline hosts).

#### Layer 2 · Git & Delta Engine (`src/host/`)
- **Async long-running pack/apply jobs**: Large `git bundle create` or `git clone` runs asynchronously via `startBundleJob` + `context.experimental_retainWorker()` (preventing 30s RPC timeouts and premature 5-min idle eviction; lease disposed in `finally`), emitting progress via `hostSignals`.
- **Safe `have`/`want` negotiation & exact zero-disk estimation**:
  - Prioritizes current branch, default branch, `refs/gangway/*`, `refs/heads/*`, `refs/remotes/*`, and tags (`includeHaveShas` decoupled from `includeRefs`; surfaces `haveShasTruncated` when capped).
  - Source filters incoming `have` SHAs through `git cat-file --batch-check` (drops any unknown OIDs so `git bundle create` never fatals with `bad object`), passes exclusions via **`--stdin`** (avoiding `ARG_MAX`/`E2BIG`), and recognizes empty-bundle exit as a clean `0 commits / 0 B` no-op.
  - Dry-run estimation (`estimateRefObjects`) streams `git bundle create - --stdin` through a zero-disk byte counter (`5s` cap) for `<= 500` commits to report exact bundle bytes (`approximate: false`), falling back to `cat-file --batch-check=%(objectsize:disk)` (`approximate: true`) for `> 500` commits or timeout. `TransferCoordinator` caches `dryRun` probe/inspect/manifest results for `15s` so an immediate `dryRun: false` skips duplicate preflight RPCs.
  - `probeCapabilities` caches local Git/Node/encoding capability detection per worker process, and `bundleJobStatus` records best-effort uncompressed object bytes (`uncompressedBytes`) alongside the packed bundle size.
  - All git invocations pass `-c core.quotepath=false -c core.autocrlf=false` and `-z` NUL-delimited output for CJK/special paths.
- **Safe `refs/gangway/*` & Isolated Worktrees**:
  - Namespace: `refs/gangway/<sanitizedHostId>/<safeBranchOrDetachedShortSha>`, verified with `git check-ref-format`, updated atomically via `git update-ref <ref> <newSha> <expectedOldSha>` (with bounded retry on transient `index.lock`).
  - Isolated worktrees live under `context.experimental_paths.dataDir/worktrees/<jobId>` (outside user repo directories). Removal always runs `experimental_killProcessesWithCwdUnder` → `git worktree remove --force` → `git worktree prune`.
- **Hardened Working-Tree Delta (`file-delta.ts`)**:
  - Manifest records `(relativePathNfc, status: M|A|D|R, mode, sizeBytes, baseBlobOid?, sha256, isBinary, isUntracked, isSubmodule, isLfs)`.
  - **Patch-over-file** only activates when target confirms exact `baseBlobOid` via single-subprocess `git cat-file --batch` (`probeTargetTreeEntries`) AND `compressedPatchBytes < 0.65 * compressedFullBytes`; otherwise ships full compressed file and verifies `targetSha256`.
  - **Multi-file batch compression**: Bundles small changed text/patch files into one length-prefixed frame before a single `zstd` (or negotiated `gzip`/`identity` for older Node 22 daemons) pass—achieving 3×–5× cross-file compression that more than cancels Base64 +33% RPC tax. Never double-compresses `.bundle` packfiles or compressed binaries.
  - **Filesystem edge cases**: Walks every parent directory with `fs.realpathSync` anchored to `repoRoot` (blocking parent-dir symlink traversal); explicitly skips `mode === "160000"` submodules (reporting a notice); detects `.gitattributes` `filter=lfs` & NUL bytes; normalizes macOS NFD ↔ Linux NFC paths; preflights case-insensitive FS collisions (`Foo.ts` vs `foo.ts`); applies executable bit (`chmod`) directly inside Host Entry (because `bb.sdk.files.write` preserves existing mode on overwrite); enforces `expectedSha256` CAS on both writes and deletions (`D`).
- **Idle-safe watching (`watcher.ts`)**: `context.experimental_watch` is **only** active while a frontend consumer holds a `bb.rpc.experimental_whileWatched` subscription (coupled with `experimental_useTabVisible()` + server heartbeat TTL auto-`dispose()`), handles `rescan-required` via full rescan, and never blocks 5-minute idle worker exit when no UI is viewing.

#### Layer 3 · Transfer & Adaptive Congestion Coordinator (`src/server/transfer/`)
- **Streaming atomic chunks & immediate terminal GC**: Source reads positional file slices (`fs.open` + `read(offset, len)`) into persistent `dataDir/transfers/<jobId>/` (survives worker idle eviction!). Target writes `chunk-<n>.part` → atomic `rename` + bitmap manifest (`manifest.json`) without per-chunk `fsync`, performing durable `fsync` once at `assembleVerifiedArtifact`, with per-chunk SHA-256 verification and strict **`experimental_retryable: false`** on write/chunk RPCs. Completed and cancelled jobs pass `removeJobIds: [jobId]` to `cleanupTransfers` for immediate transfer-directory reclamation, while paused resumable jobs remain protected in `preserveJobIds` under an LRU disk cap.
- **Zero-Base64 HTTP Binary Relay (`HttpBinaryRelayTransport` + `BinaryRelayHub`)**:
  - Active by default via three plugin HTTP routes registered with `bb.http.route(..., { auth: "none" })`: `GET /transfers/probe`, `PUT /transfers/chunk`, and `GET /transfers/chunk`.
  - **Security & RAM invariants**: Every operation requires a fresh 256-bit random Bearer ticket verified via `timingSafeEqual` against its SHA-256 hash and strictly bound to `(hostId, jobId, artifactKind, chunkIndex, maxBytes)`. Upload & probe tickets are single-use; Host Entry enforces an SSRF URL path allowlist (`^/api/v1/plugins/[a-z0-9._-]+/http/transfers/(?:probe|chunk)$`). In-memory relay buffers are capped at `16 MiB` and released immediately after each chunk download (and on job exit).
  - **Route ranking & resilience**: Uses `bb.server.loopbackBaseUrl` on `primaryHostId` and tries ranked non-relay routes (`matchedHost.route` → `local-network` → `private-overlay` → `custom` → `serverAccess.effectiveUrl` → `experimental_appUrl`) on remote hosts, caching probe results for 5 minutes. Caps default binary chunks at `512 KiB` (safely below nginx's `1 MiB` default `client_max_body_size`), auto-halves down to `64 KiB` on HTTP `413`, short-circuits HTTP download on local-disk SHA-256 resume hits (`alreadyPresent`), and falls back transparently to `BbHostRpcTransport` whenever either host cannot reach the endpoint or fails on chunk 0.
- **Adaptive Chunking, Pipelining & Dual-Lane Congestion Control (`auto` default)**:
  - **Fast Lane (`< 128 KiB`)**: Always unthrottled for instant metadata, diff, and tiny edits.
  - **Fast LAN (`RTT < 15 ms`)**: `512 KiB–1 MiB` raw chunks (capped at `512 KiB` on HTTP relay), `inFlight = 2` read-ahead pipelining (`pushChunkHttp(i+1)` / `readChunk(i+1)` overlapped with chunk `i` delivery), unthrottled.
  - **Steady WAN / Relayed (`15 ms <= RTT < 250 ms`)**: Stays unthrottled (`0 ms` artificial sleep) with `256 KiB` chunks and `inFlight = 2` pipelining. Bulk chunk wall-clock duration is never confused with link RTT.
  - **Congestion Backoff & Recovery**: Real link-RTT spikes (`> 1.8×`), chunk duration collapse (`> max(1500ms, 2.5× baseline)`), or chunk errors engage AIMD (`128 KiB`, `inFlight = 1`, `elapsedMs`-compensated inter-chunk pacing, floored at `128 KB/s`, halved on double-hop), and 3 consecutive clean chunks recover back to unthrottled `inFlight = 2`. Dynamic `ExperimentalHostCallOptions.timeoutMs` stays clamped to `120_000–300_000 ms`.
- **Honest wire & control-plane accounting**: Soft confirmation thresholds (`20 MiB` default, `5 MiB` in `metered-cellular`) scale by active transport overhead (`1.02×` binary relay vs `1.34×` Base64 RPC, ×2 on double-hop). SQLite `traffic_ledger` records true uncompressed `raw_bytes`, compressed `payload_bytes`, `wire_bytes`, `control_bytes`, honest `encoding` (`git-zlib` for commit bundles vs `zstd`/`gzip`/`identity` for file deltas), and `transport_kind` (`http-binary-relay` vs `bb-host-rpc`).

#### Layer 4 · Policy & Safety Gate (`src/server/policy/`)
- **Three authority tiers**:
  - **Tier 0 (Read-only)**: Topology, diff, dry-run byte estimate.
  - **Tier 1 (Isolated write, under wire threshold)**: Fetch to `refs/gangway/<hostId>/*`, apply delta to isolated worktree (`dataDir/worktrees/<jobId>`) or staging patch.
  - **Tier 2 (Human-gated)**: Direct working-tree overwrite (UI/CLI only, mandatory `expectedSha256` CAS), migrations/transfers exceeding wire threshold, or secret-file transfer (UI/CLI only; **never exposed in agent tool schemas**).
- **Hard exclusions**: `.git/`, cross-OS dependency/build dirs (`node_modules`, `.pnpm-store`, `.venv`, `target`, `.next`, `DerivedData`), escaping symlinks, and secret patterns (`.env*` except `.env.example`/`.sample`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `credentials*.json`, `.aws/**`).
- **Path confinement**: Migration/clone target paths must resolve strictly beneath user-configured `allowedCloneRoots` per machine.
- **Approval surface constraints**: Thread-context approvals use `bb.ui.requestInput` with strict `<= 16 KiB` summary payloads (well under BB's `64 KiB` cap; full file lists paginate via RPC), persisting verdicts in SQLite so idle agents can read outcomes even if disconnected. Non-thread surfaces (`navPanel` / `MigrateDialog`) issue a `pending` record bound to a canonical SHA-256 operation digest (`10 min` TTL, one-time atomic `consumed` transition) via `transferStart` -> `approvalResolve` (`ApprovalConfirmDialog`) -> resubmit with `approvalRequestId`. CLI non-thread overrides require explicit `--yes`.
- **UI RPC contract (15 methods)**: `topologyGet` (includes `defaultAllowedCloneRoots`), `threadRepoSummary`, `threadPeerBindingGet`, `threadPeerBindingSet`, `diffGet`, `transferStart` (accepts `dryRun`, `threadId`, `projectId`, `verifyPrompt`, `approvalRequestId`), `approvalResolve`, `manualRepoLinkSet` (`link`/`unlink`), `jobsList`, `jobControl`, `worktreesList`, `worktreeCleanup`, `trafficLedgerGet`, `machineConfigGet` (includes `defaultAllowedCloneRoots`), `machineConfigSet`. Frontend hooks use `experimental_useRpcQuery` so `experimental_whileWatched` and `experimental_invalidateAll()` stay live.

#### Layer 5 · Thread Context, Mention Provider & ACI (`src/server/aci/`)
- **Mention Provider (`bb.ui.registerMentionProvider`, id: `"gangway-peer"`)**:
  - Invoked either via the **Composer Toolbar Button** (which opens `experimental_popups` and calls `composer.insert` with a plugin Mention Chip) or by typing `@` directly in the composer.
  - `resolve(itemId)` runs **at send time on every turn containing the chip** and returns a fresh, bounded (`<= 400 B`), data-escaped `agent-only` context block with selected peer host, branch, ahead/behind, and dirty file summary—working seamlessly on `new-thread`, idle threads, and active sessions without session restarts.
  - Optional *"Sticky for thread"* writes to SQLite `thread_peer_bindings` (never trusting `pluginMetadata` for authorization) and displays a calm removable `bare` banner above the composer with 1-click refresh/clear.
- **Five Task-Level Strong-Typed Agent Tools (`z.strictObject`, `<= 5` per `docs/AGENT_TOOL_DESIGN.md`)**:

| Tool | Authority | Core Params (`z.strictObject`) | Output & Safety |
| :--- | :--- | :--- | :--- |
| **`gangway_inspect`** (`experimental_alwaysListed: true`) | Read-only | `{ scope?: "current_repo" \| "topology" \| "jobs" \| "worktrees" \| "traffic", peerHost?: string, format?: "concise" \| "detailed", limit?: number }` | Auto-binds `projectId`/`environmentId`/`hostId`. TOON table `< 1.5 KB` with peer branches, `ahead/behind`, dirty counts, worktrees, and estimated wire bytes. |
| **`gangway_diff`** | Read-only | `{ peerHost?: string, target: "commits" \| "working_tree" \| "file", sourceBranch?: string, paths?: string[], glob?: string, statOnly?: boolean, offset?: number, limit?: number, format?: "concise" \| "detailed" }` | Server-side filtering & pagination. Outputs `> 4 KB` spill atomically to `bb.storage.experimental_directory()/spills/` (for server-local threads) or via `bb.sdk.files.write` onto the **calling thread's own host** (so remote agents can always `read_file`!). |
| **`gangway_sync`** | Safe isolated Pull & Push | `{ direction: "pull" \| "push", peerHost?: string, mode: "commits" \| "files" \| "both", sourceBranch?: string, targetBranch?: string, paths?: string[], glob?: string, destination?: "isolated_ref" \| "isolated_worktree" \| "staging_patch", dryRun?: boolean }` | Bidirectional minimal delta. Never overwrites active branches/working trees or moves secrets; escalates `> wireThreshold` to `bb.ui.requestInput`. |
| **`gangway_job`** | Job & Worktree Lifecycle | `{ action: "resume" \| "cancel" \| "cleanup_worktree" \| "cleanup_ref", jobId?: string, worktreeId?: string, refName?: string }` | Resumes interrupted chunked transfers, cancels in-flight jobs, or safely tears down managed isolated worktrees (killing cwd processes first) and `refs/gangway/*` refs. |
| **`gangway_offload`** | Controlled Migration & Offload Verify | `z.discriminatedUnion("action", [migrate_repo, offload_verify])` — **structurally excludes `includeSecrets` and `direct_apply`** | `migrate_repo` validates `allowedCloneRoots` and registers `type: "local_path"` project source; `offload_verify` lands minimal delta in an isolated target worktree and spawns a linked worker thread via `{ type: "host", hostId, workspace: { type: "unmanaged", path } }` (without bypassing target permission mode; `verifyCommand` requires human approval or runs only as prompt guidance). |

- **Companion CLI & Skill**: `bb gangway status|topology|diff|pull|push|migrate|offload|jobs|cleanup|traffic` (10 subcommands) via `defineCli` + lean `skills/gangway/SKILL.md` (`<= 60` lines).

#### Layer 6 · UI Surface Set (`@bb-ui/*` + `ai-ux-iron-laws`)
- **Composer `+` Menu (`plusMenu`), Shortcut (`Mod+Shift+G`), Picker Popup, Mention Chip & Sticky Banner** (`app.composer.customize`, `scopes: ["thread", "new-thread"]`; intentionally omits inline `actions` so narrow mobile composers keep full model-picker visibility; `PeerContextPopup` skips auto-focusing the search box on compact viewports so the mobile soft keyboard does not crush the candidate list).
- **Thread Peer Sync Tab** (`experimental_tab`, `context: { kind: "thread" }`, `availability: "action"`): respects `experimental_useTabVisible()` to pause watches when hidden; gates diff/sync calls on both local and peer online state (`bothOnline`) to avoid spurious error cards when the thread's own host is offline; switches from desktop side-by-side split to a two-step mobile drill-down (`list <-> detail` with back bar) and a unified sticky bottom action bar (thumb zone with primary pull/push + overflow menu); feeds single-file patches to `experimental_Diff` (metadata placeholder for binaries).
- **Repo Mesh & Migrations Page** (`navPanel`, `path: "mesh"` → `/plugins/gangway/mesh`): compact horizontal machine chip strip on mobile (`useIsCompactViewport()`) vs full cards on desktop; non-clipping 3-tab bar (`仓库` / `队列` / `工作树`); search + status filter bar (`全部` / `已配对` / `需确认` / `仅单机`); mobile repository & worktree card lists (replacing horizontally clipped desktop tables) paired with `QuickSyncDialog` (direction swap, commits vs commits+files preset, live exact dry-run preview, pinned bottom-sheet footer); unified page scroll for the transfer queue showing repository names on each job; Zero-GitHub Migration Wizard (`MigrateDialog` with quick-pick allowed-root chips and pinned `max-h-[85dvh]` sheet footer).
- **High-Risk Approval Card** (`pendingInteraction` & `ApprovalConfirmDialog`): `<= 16 KiB` unfolded impact summary, `Escape`-safe, pinned bottom-sheet footer, always offers isolated-worktree alternative.
- **Settings**: Scalar preferences via `bb.settings.define` (`auto`/`lan-fast`/`metered-cellular`/`relay-safe`, wire guard threshold, max file cap, ignore globs, `allowedCloneRoots`); custom `settingsSection` renders per-machine role/root controls and 30-day traffic ledger (responsive cards on mobile vs table on desktop). All mutations broadcast `bb.rpc.experimental_invalidate`.

---

## 3. Repository Layout (`plugins/gangway/`)

```text
plugins/gangway/
├── package.json                      # Manifest in "bb" field (server, host, app, skills, branding) + repo metadata
├── PLUGIN_OVERVIEW.md                # User-facing plugin summary
├── README.md                         # Development & links
├── LICENSE                           # MIT license
├── bb-ui.json                        # Synced via: npm run sync:bb-ui
├── tsconfig.json                     # Maps "@bb-ui/*" -> "./bb-ui/components/ui/*"
├── styles.d.ts                       # CSS import typing
├── server.ts                         # Server entry: 15 UI RPC, 3 binary relay HTTP routes, mention provider, 5 ACI tools, 10 CLI commands, signals
├── host.ts                           # Host entry: 23 Host RPC handlers (cached capabilities + HTTP relay chunk I/O) + watcher/bundle lifecycle disposal
├── app.tsx                           # App entry (experimental_lazy): composer, thread tab, mesh panel, approval card, settings
├── assets/icon.svg                   # Plugin branding glyph
├── docs/
│   └── ARCHITECTURE.md               # Living architecture spec (this doc)
├── skills/gangway/
│   └── SKILL.md                      # <= 60 lines operator routing + safety boundaries
├── bb-ui/                            # Generated mirror (never hand-edited)
├── src/
│   ├── shared/                       # contract.ts (23 Host RPC), rpc-contract.ts (15 UI RPC), policy-rules.ts, runtime-utils.ts, types.ts
│   ├── host/                         # git-exec.ts, git-probe.ts, bundle-ops.ts, file-delta.ts, transfer-store.ts, worktree-ops.ts, watcher.ts
│   ├── server/
│   │   ├── storage.ts                # SQLite schema, append-only migrations, traffic ledger, LRU GC
│   │   ├── topology/                 # fingerprint.ts, registry.ts (SWR cache, single-flight + 3s timeout)
│   │   ├── transfer/                 # binary-relay.ts, transport.ts, congestion.ts (auto/AIMD), coordinator.ts
│   │   ├── policy/                   # gate.ts (3-tier + CAS + allowedCloneRoots), error-classifier.ts, approval.ts
│   │   └── aci/                      # context.ts, mentions.ts, formatter.ts (TOON + remote-aware spill), offload.ts, tools.ts, cli.ts
│   └── app/                          # constants.ts, format.ts, hooks/, components/, composer/, thread-tab/, mesh-panel/, interaction/, settings/
└── test/                             # m0-contracts, host-engine, server-core, aci, app-ui, seam-integration tests
```

---

## 4. Hardened 0→1 Delivery Roadmap (M0 → M6)

| Milestone | Scope | Exit Verification Gate |
| :--- | :--- | :--- |
| **M0 · Skeleton & SDK Probes** | Scaffold `plugins/gangway/` (`package.json["bb"]`, `README.md`, `LICENSE`, root `README.md` entry, UI sync, Zod contracts) + SDK boundary probes. | Done (`bb plugin build .`, `experimental_scanPublicSdkOnly`). |
| **M1 · Host Probe & Composite Topology** | `git-probe.ts`, SQLite SWR store, single-flight `15s` TTL + `3s` timeout fallback, `bb.sdk.hosts.experimental_discoverRepos`. | Done (`host-engine.test.ts`, `server-core.test.ts`). |
| **M2 · Bidirectional Delta Engine + Minimal CLI/Policy** | Async `bundle-ops.ts` (`retainWorker`, `--stdin` filtered `have`), `file-delta.ts` (`baseBlobOid` patch threshold, multi-file `zstd`/`gzip` batch, parent `realpathSync`, NFC/case/mode/submodule/LFS/CAS), adaptive `128K–1M` chunker + resume + `policy/gate.ts`. | Done (`host-engine.test.ts`, `server-core.test.ts`). |
| **M3 · Composer Button/Mentions + 5 ACI Tools** | `registerMentionProvider` + Composer Action/Popup/Sticky Banner, static 5 tools, TOON `< 1.5 KB`, `SKILL.md <= 60 lines`, 10-command `bb gangway` CLI. | Done (`aci.test.ts`, `seam-integration.test.ts`). |
| **M4 · Visual Surfaces, Zero-GitHub Migration & Approvals** | Thread `PeerSyncTab` (`useTabVisible` + single-file `experimental_Diff`), `navPanel` (`path: "mesh"`), `pendingInteraction` approval card (`<= 16 KiB` + Esc-safe + isolated fallback), `settingsSection`, `whileWatched`-scoped `experimental_watch`. | Done (`app-ui.test.ts`, `seam-integration.test.ts`). |
| **M5 · Offload Verify & Graduation to `plugins/gangway/`** | `OffloadManager` (`experimental_thread.settled` cleanup), cross-seam fixes (no explicit `undefined` RPC inputs, aligned mention codec, `diffGet("commits")` formatting, approval fallback handling), graduated to `plugins/gangway/` + `.bb/plugins.json` + `PLUGIN_OVERVIEW.md`. | Live 2-machine smoke + standalone check + `npm run check`. |
| **M6 · Post-1.0 Transport Fast-Path (Optional)** | `DirectLanSshTransport` for >50 MiB bulk migrations on LAN/Tailnet with automatic fallback to `HttpBinaryRelayTransport` / `BbHostRpcTransport`. | Verified automatic fast-path selection on LAN and seamless fallback across NAT without changing upper layers. |
