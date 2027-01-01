# Gangway

Multi-machine repository topology, adaptive incremental sync, and zero-GitHub migration for [BB](https://getbb.app).

## What you get

- **Cross-machine topology matrix (`Mesh` panel)**: Discovers Git repositories across enrolled BB machines using composite fingerprints (root commit set + normalized remote URL) with an anti-collision mutex that refuses false pairings across starter-template clones.
- **Adaptive zero-Base64 bidirectional delta sync**: Transfers minimal `git bundle` commits and multi-file compressed (`zstd` / `gzip`) working-tree deltas over an authenticated zero-Base64 HTTP binary relay (with automatic fallback to BB Host RPC), featuring exact zero-disk dry-run estimation, read-ahead pipelining (`128 KiB–512 KiB` chunks with HTTP `413` auto-halving), per-chunk SHA-256 verification, resumable queues, and immediate completed-job disk cleanup.
- **Zero-GitHub migration wizard**: Seeds a local repository onto another machine strictly inside configured `allowedCloneRoots` using `full`, `shallow`, or `code_only` snapshot strategies, then registers the new `local_path` project source without requiring a remote host.
- **Zero-noise per-thread peer context**: Attach a peer branch from the Composer `+` menu (`plusMenu`), shortcut (`Mod+Shift+G`), or `@` mention picker (`gangway-peer`) without occupying an inline composer toolbar slot. Context resolves at send time for that exact turn (0 tokens when omitted) without restarting active sessions, with optional sticky thread bindings stored in SQLite.
- **Thread Peer Sync tab & safe approvals**: Inspect commit and working-tree divergence right inside a thread (with hidden-tab watch pausing and single-file diff slicing). High-impact transfers, direct overwrites, and wire-guard overflows surface an unfolded, `Escape`-safe approval card that always offers an isolated-worktree fallback.
- **Offload verification**: Push minimal incremental deltas to an isolated worktree on another machine, optionally spawn a linked verification child thread, and automatically archive, stop, and remove the temporary worktree when the thread settles.

## Safety boundaries

- Commits always land under `refs/gangway/<hostId>/<safeBranchOrDetached>` via compare-and-swap (`expectedOldSha`).
- Working-tree deltas default to isolated worktrees or staging patches and never overwrite active branches or dirty checkouts without explicit human approval and `expectedSha256` CAS.
- Secret and credential files (`.env*` except `.env.example`/`.sample`, private keys, `.npmrc`, `.pypirc`, `credentials*.json`, `.aws/**`) and dependency/build directories are excluded automatically and cannot be enabled by agent tools.
- Migration and clone destinations are strictly confined to each machine's configured `allowedCloneRoots`.

## For agents & CLI

Git project threads receive five statically mounted, strongly typed tools (`gangway_inspect`, `gangway_diff`, `gangway_sync`, `gangway_job`, `gangway_offload`) paired with the bundled `gangway` skill (`skills/gangway/SKILL.md`). Companion CLI commands run under `bb gangway <status|topology|diff|pull|push|migrate|offload|jobs|cleanup|traffic>`.

See [`docs/ARCHITECTURE.md`](https://github.com/euanguo/euanguo-plugins/blob/main/plugins/gangway/docs/ARCHITECTURE.md) for the complete architecture, RPC contracts, and safety model.
