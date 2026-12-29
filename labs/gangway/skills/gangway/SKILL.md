---
name: gangway
description: Inspect cross-machine Git repo topology, diff peer branches or working trees, pull/push minimal isolated deltas, resume chunked transfers, and migrate or offload repos across enrolled BB machines without GitHub.
---

# Gangway

Use Gangway when work spans multiple enrolled BB machines (syncing commits or dirty WIP deltas, checking divergence, resuming transfers, migrating a local repo, or offloading verification).

## Tools

| Tool | Purpose |
| :--- | :--- |
| `gangway_inspect` | Read current repo peers, full topology, jobs, managed worktrees, or traffic ledger. |
| `gangway_diff` | Compare peer commits, working-tree deltas, or a single file (large output spills to a file handle). |
| `gangway_sync` | Pull or push minimal deltas into `refs/gangway/<hostId>/*`, an isolated worktree, or a staging patch. |
| `gangway_job` | Resume/cancel interrupted transfers or clean up managed worktrees and `refs/gangway/*` refs. |
| `gangway_offload` | Migrate a repo under `allowedCloneRoots` or run isolated-worktree offload verification. |

## Recipes

1. **Check divergence**: Call `gangway_inspect` with `scope: "current_repo"` (no opaque IDs needed inside a Git project thread).
2. **Pull peer changes safely**: Call `gangway_diff` (`target: "commits"` or `"working_tree"`), then `gangway_sync` (`direction: "pull"`, `dryRun: true` first when large).
3. **Push WIP for peer verification**: Call `gangway_sync` (`direction: "push"`, `mode: "files"`, `destination: "isolated_worktree"`), or `gangway_offload` (`action: "offload_verify"`).

## Safety Boundaries

- Commits always land under `refs/gangway/<hostId>/<safeBranchOrDetached>` via compare-and-swap.
- Working-tree deltas never overwrite active peer branches or dirty checkouts; always use isolated worktrees or staging patches.
- Secret files (`.env*` except `.env.example`/`.sample`, private keys, `.npmrc`, `.pypirc`, `credentials*.json`, `.aws/**`) and dependency dirs are excluded automatically.
- Direct overwrites, secret transfers, and transfers above the wire guard threshold require human approval in the UI or CLI.
- All target migration paths must stay inside each machine's configured `allowedCloneRoots`.
