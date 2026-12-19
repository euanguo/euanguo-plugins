# Workflow Harness v2

BB plugin providing **Routing Playbooks (路由 Skill) + 4+1 Deterministic Primitives**:

- **Soft Playbooks & Skill Packs**: 4-tier stores (`builtin < global < project_external < project_repo`) compiled to `< 1.4 KB` Routing Skill guidance and fair-budget atomic Skill Pack prompts.
- **Host-Verified Gates**: `wh_gate` runs project gate tiers with inline waiting (`<= 60s`), automatic background `HostJobManager` handoff, spill logs, and one completion wakeup.
- **Heterogeneous Blind Review**: `wh_review` spawns read-only review seats across distinct vendor families with `parentNotifications: "off"`, immediate `wh_submit_review` schema feedback, failure cascade retry, fail-closed `incomplete` handling, `P0 | P1 | P2 | P3` findings (`P3` non-blocking), and one consolidated wakeup.
- **Guarded Local Commits & Honest Audit**: `wh_workspace` manages checkpoints, isolated worktrees (pre/post-merge Anti-Goodhart + `protectedGlobs`), and local-only multi-commit delivery (`git push` is physically blocked). `wh_session.status` compares live git state against gate ledgers to report honest `auditStatus`.
- **UI-Only High-Authority Locks**: `p0_waiver` and `policy_relaxation` (plus opt-in `delivery_signoff`) are strictly enforced against verified BB UI clients.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full layer contract.
