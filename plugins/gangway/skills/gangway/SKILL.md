---
name: gangway
description: Inspect cross-machine Git repo topology, diff peer branches or working trees, pull/push minimal isolated deltas, resume chunked transfers, and migrate or offload repos across enrolled BB machines without GitHub.
---

# Gangway

Use Gangway when work spans multiple enrolled BB machines (syncing commits or dirty WIP deltas, checking divergence, resuming transfers, migrating a local repo, or offloading verification). Attach a peer via the Composer Gangway button or `@` mention chip for live turn-time context.

## Tools

| Tool | Purpose |
| :--- | :--- |
| `gangway_inspect` | Read current repo peers, full topology, jobs, managed worktrees, or traffic ledger. |
| `gangway_diff` | Compare peer commits, working-tree deltas, or a single file (large output spills >4 KB to a readable file). |
| `gangway_sync` | Pull or push minimal deltas into `refs/gangway/<hostId>/*`, an isolated worktree, or a staging patch. |
| `gangway_job` | Resume/cancel interrupted transfers or clean up managed worktrees and `refs/gangway/*` refs. |
| `gangway_offload` | Migrate a repo inside `allowedCloneRoots` or run isolated-worktree offload verification. |

## Recipes

1. **Check divergence**: Call `gangway_inspect` (`scope: "current_repo"` — no opaque IDs needed in a Git project thread).
2. **Pull peer changes safely**: Call `gangway_diff` (`target: "commits"` or `"working_tree"`), then `gangway_sync` (`direction: "pull"`, `dryRun: true` first when large). Note that `mode: "commits"` excludes peer uncommitted/untracked files—ask or use `mode: "both"` when peer has dirty/untracked files the user needs.
3. **Push WIP for peer verification**: Call `gangway_sync` (`direction: "push"`, `mode: "files"`, `destination: "isolated_worktree"`), or `gangway_offload` (`action: "offload_verify"`).

## Safety Boundaries

- Commits land only under `refs/gangway/<hostId>/<safeBranchOrDetached>` via compare-and-swap.
- Working-tree deltas never overwrite active peer branches or dirty checkouts; always use isolated worktrees or staging patches.
- Secret files (`.env*` except `.env.example`/`.sample`, private keys, `.npmrc`, `.pypirc`, `credentials*.json`, `.aws/**`) and dependency dirs are excluded automatically.
- Direct overwrites, secret transfers, and transfers above the wire guard threshold require human approval in the UI or `bb gangway` CLI.
- All migration target paths must stay strictly inside each machine's configured `allowedCloneRoots`.
