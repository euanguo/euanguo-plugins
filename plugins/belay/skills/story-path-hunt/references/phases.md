# Story x Path Live Bug Hunt — Phase A–E Playbook

All generated files, isolated databases, logs, screenshots, and reproduction scripts MUST live outside the target repository under `$ARTIFACT_ROOT` (for example `$TMPDIR/story-path-hunt/<sessionId>`).

## Required Artifacts (`$ARTIFACT_ROOT`)
- `map.md` — Story coverage matrix (`Story | Actor | Carrier | User Path | Functional Path | Status`).
- `lanes.json` — Array of `<= 6` disjoint lanes: `[{ seat, carrier, stories, briefPath, seed, launch }]`.
- `lanes/<seat>.md` — Per-seat operational brief.
- `findings/<seat>.json` — Per-seat structured output (`{ seat, carrier, stories, findings, dropped, adversarial, perf }`).
- `repros/<seat>-<n>.sh` — Standalone deterministic reproduction scripts/commands.
- `REPORT.md` + `findings.json` — Coordinator-verified final report.

---

## Phase A — Discover & Map (Repo-Agnostic)
1. **Read the target repository's sources of truth**: architecture docs, UX/design baselines, open specs/requirements, web router/pages, server routes/RPC/API handlers, mobile entrypoints, CLI commands, and existing E2E or seed scripts.
2. **Extract User Stories**: For each story, capture actor, goal, preconditions, success criteria, and failure/edge branches. Prioritize core user journeys and recently changed areas.
3. **Expand each story into two layers**:
   - **User Path**: entry point (URL, navigation, deep link, CLI command, notification) -> step sequence -> branches (empty, error, permission, offline, concurrent) -> expected visible outcome.
   - **Functional Path**: UI/CLI action -> client SDK / HTTP / SSE / RPC -> server handler / command pipeline -> database / search index / storage / sync -> external integration.
4. **Identify seeds & launch prerequisites**: Inspect `package.json`, Makefile, or E2E fixtures for seed commands, database path env vars, and free-port overrides. Never hardcode another repository's commands or ports.
5. **Emit `map.md` and `lanes.json`**: At most 6 non-overlapping lanes, each completable in one seat run, with at least 1 lane per active target carrier (e.g., Web, Server/API, Mobile, CLI).

## Phase B — Lane Briefs (`lanes/<seat>.md`)
Each lane brief MUST specify:
- `seat` ID (lowercase alphanumeric + hyphens, `<= 40` chars, matching `belay_review` seat key).
- `carrier` (`web`, `server`, `mobile`, `cli`, etc.) and assigned story IDs.
- Exact real startup commands with free ports and isolated DB/data directories under `$ARTIFACT_ROOT`.
- Seed dataset creation and authentication steps (never log plaintext secrets/tokens).
- Adversarial data plan (boundary/malformed/scale/concurrency inputs) and lightweight perf measurement plan.
- Step-by-step path checklist (entry, action, expected result, observation points: network, logs, DB state, screenshots, console).
- Explicit exclusions to prevent overlap across lanes.
- Output paths: `findings/<seat>.json` and `repros/<seat>-<n>.sh`.

## Phase C — Parallel Read-Only Hunt
Launch all read-only seats in one batch via `belay_review(action="start", isolationMode="snapshot")` using configured seat profiles and the shared charter from `references/charter-template.md`:
- Wait passively for seat completion notifications (never poll in a loop).
- Collect both `belay_review(action="findings")` and `$ARTIFACT_ROOT/findings/<seat>.json`.
- Severity rubric:
  - `P0`: data loss, security/auth bypass, crash, white screen, or corrupted state.
  - `P1`: broken core user journey or wrong business result.
  - `P2`: secondary feature failure or clear UX/perf regression.
  - `P3`: minor polish or edge cosmetic issue.
- Every finding MUST include: `story`, user path step, functional path, `carrier`, `severity`, `title`, `detail` (expected vs actual + minimal steps), `file:line` (when root cause is located), `proof` (repro command/request + observed output), and `repro` script path.
- **Too-Clean counter-evidence**: If a lane reports 0 bugs, it MUST record at least one negative control proving the probe catches a real failure or invalid input.

## Phase D — Coordinator Cross-Check
1. **Re-run every repro independently** in isolated ports/data directories (serially if shared resources contend). Keep only deterministic failures (non-zero exit, concrete assertion failure, or captured response/screenshot proof). Mark non-reproducing items `dropped` or downgrade to contract risk.
2. **Deduplicate by root cause**: Merge duplicate symptoms onto one chain key, keeping the highest verified severity and strongest evidence.
3. **Verify coverage completeness**: Confirm every target carrier is either `verified` or has an explicit `blocked` reason (record gaps in blind spots), and confirm every lane populated both `adversarial` and `perf` sections (reject or mark `not_run` if omitted).

## Phase E — Final Report & Triage Stop
Write `$ARTIFACT_ROOT/REPORT.md` and `$ARTIFACT_ROOT/findings.json` containing:
- Overview: session ID, timestamp, commit SHA, target carriers, lane count.
- Story Coverage Ledger (`Story x Carrier x Status`: `verified | bug | blocked | not_run`).
- Verified Defect List ordered `P0 -> P3` with story, paths, carrier, evidence, independent repro outcome, `file:line`, and minimal fix direction.
- Blind spots & unverified areas.
- Adversarial data & perf summary table (inputs constructed, commands, raw P50/P95, FPS, memory growth, suspect hotspots).
- Release verdict: releasable only with `0` open `P0`/`P1`. Stop in read-only mode for human triage.
