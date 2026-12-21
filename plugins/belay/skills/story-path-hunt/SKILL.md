---
name: story-path-hunt
description: Read-only pre-release bug hunt expanding User Stories into User Paths and Functional Paths across all target carriers (Web, Server/API, Mobile, CLI), with mandatory adversarial data, perf sampling, and independent repro verification.
metadata:
  sdlcStage: verify,release
  invocation: explicit
  strictness: guarded
---

# Pre-Release Story x Path Live Bug Hunt (Read-Only)

Verify a product from real user perspectives before release by expanding User Stories into User Paths and Functional Paths, dispatching parallel read-only seats to run the real application, and independently re-running every reproduction before reporting.

## Operating Rules (Non-Negotiable)
1. **Strictly read-only repository**: Never modify, create, or delete files inside the target repository. Write all artifacts, isolated databases, logs, screenshots, and repro scripts under an external directory (`$ARTIFACT_ROOT`, e.g., `$TMPDIR/story-path-hunt/<sessionId>`). Stop immediately if the repository becomes dirty.
2. **Zero-proxy live execution**: Boot the real target carriers (real browser for Web, real HTTP/RPC requests for Server, real build or emulator for Mobile, real binary for CLI). Never substitute mocks, static reasoning, or unit-test pass results for runtime evidence. Mark unbootable carriers `blocked` with exact cause.
3. **Evidence bar (E5)**: Only deterministically reproduced runtime failures count as bugs (`P0`–`P3`). Downgrade static or contract suspicions to contract risks. When a lane reports zero bugs, require at least one Too-Clean negative control proving the probe catches failures.
4. **Mandatory adversarial & perf pass**: Every lane must execute boundary/malformed/scale/concurrency inputs plus lightweight latency/FPS/memory measurements (no happy-path-only sign-off).
5. **Read-only stop at triage**: Do not fix code, commit locally, or push; output `REPORT.md` and `findings.json` for human triage.

## Five-Phase Workflow
1. **Phase A (Map)**: Read target repo docs, specs, routes, endpoints, and seed/E2E scripts; build `map.md` and `lanes.json` (`<= 6` disjoint lanes covering every active carrier).
2. **Phase B (Lane Briefs)**: Write `lanes/<seat>.md` with carrier launch commands, free ports, isolated data dirs, seed/auth setup, adversarial/perf plans, and explicit exclusions.
3. **Phase C (Parallel Hunt)**: Launch all read-only seats in one batch via `belay_review(action="start")`, collect `findings/<seat>.json` and `belay_submit_review` submissions.
4. **Phase D (Cross-Check)**: Independently re-run every repro script in isolation, deduplicate by root cause, calibrate `P0`–`P3`, and verify carrier + adversarial + perf coverage.
5. **Phase E (Report)**: Emit `$ARTIFACT_ROOT/REPORT.md` and `findings.json` with Story coverage ledger, verified findings, blind spots, perf observations, and release verdict (`0` open `P0`/`P1`).

## Detailed References
- Phase A–E checklists & artifact schemas: `references/phases.md`
- Adversarial data, lightweight perf & browser/carrier tooling: `references/adversarial-and-perf.md`
- Shared read-only seat charter template: `references/charter-template.md`
