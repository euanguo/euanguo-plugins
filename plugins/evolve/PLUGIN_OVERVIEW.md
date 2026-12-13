## Overview

Evolve embeds the full [self-evolving-workflow](https://github.com/catlog22/self-evolving-workflow) knowledge, workflow, Wiki, and CodeGraph stack directly inside BB while keeping target project repositories clean. Every database, Wiki repository, Rule Overlay, export bundle, and CodeGraph symlink sandbox is stored externally outside user repos and Git worktrees.

## Core Capabilities

- **Zero-Intrusion External Storage**: Keeps business repositories untouched (`git status` clean, zero dot-folders or `.git/info/exclude` mutations). Supports per-project custom external storage directories (`customEvolveRoot`) with overlap validation, safe migration, and a 6-slot disk usage breakdown.
- **Native Worktree Alias Sync**: Separates BB `environment.name` (worktree alias) from `environment.branchName` (Git branch), formats `alias · branch` across the sidebar, workbench tables, CodeGraph picker, thread companion tab, and agent runtime prompt header, and automatically syncs renames across BB surfaces.
- **Four-Tier Memory & Context Gate**: Organizes memories into `hot`, `warm`, `fuzzy`, and `deep` tiers, isolates folded `deep` details via `[FUZZY]` outlines during prompt assembly, supports dynamic classification, fuzzy consolidation, and interactive Context Gate retrieval previews.
- **External Wiki, Lineage Graph & Exports**: Edits Wiki pages in an isolated plugin-managed Git repo, reviews `proposeWikiChange` proposals via native diffs with SHA-256 baseline verification, inspects interactive SVG lineage/conflict graphs and telemetry promotion prompts, checks Skill bloat, and writes exports under `<evolveRoot>/exports/`.
- **Sessions, Governance & Sandboxed CodeGraph**: Tracks topic workflow runs with per-step knowledge provenance (`readIds` and closed artifacts), spawns multi-provider BB governance threads with connectivity probes, and builds host-side symlink sandboxes with 1–3 hop bidirectional SVG call graphs.

## Entry Points & CLI

- **Left Sidebar & Workbench**: Multi-repo project switcher, global pending candidate inbox, 7-section workbench (`Overview`, `Memory`, `Wiki`, `Rules & Skills`, `Health & Export`, `Sessions`, `CodeGraph`), and `Cmd/Ctrl+K` quick governance palette.
- **Thread Right Tab & Agent Tools**: Live token budget bar, cross-source recall (`evolve_recall`), constraint capture (`evolve_record`), Wiki queries (`evolve_wiki`), workflow sessions (`evolve_session`), symbol lookup (`evolve_code`), and manual closeout (`evolve_closeout`).
- **CLI**: Run `bb evolve status`, `bb evolve sync`, `bb evolve enable`, `bb evolve disable`, or `bb evolve storage`.

More architecture notes and documentation live in the [Evolve repository directory](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/evolve).
