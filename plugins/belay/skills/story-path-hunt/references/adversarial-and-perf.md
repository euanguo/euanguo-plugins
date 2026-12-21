# Adversarial Data, Lightweight Perf & Carrier Tooling

Every lane MUST run adversarial inputs and lightweight performance sampling after finishing its happy-path stories. A lane missing `adversarial` or `perf` records in `findings/<seat>.json` is incomplete.

## 1. Mandatory Adversarial Data Probes
Place generator scripts under `$ARTIFACT_ROOT/scripts/` and write data strictly through real UI, API, or seed interfaces (never modify the target repository):
- **Boundary & malformed inputs**: empty values/lists, long titles/bodies (`>= 10k` chars), special characters & emoji, CJK/RTL multilingual strings, duplicate names, invalid dates/IDs, oversized uploads (`> 1 MB`), deep nesting or cyclic references, expired or unauthorized tokens, offline edits, and concurrent conflicting writes to the same record.
- **Scale dataset**: at least one large scenario per lane — e.g., `>= 1,000` records/items, long virtualized lists, large documents (`>= 50k` chars) with editing and scrolling, multi-namespace/tag filtering, or batch import/sync roundtrips.

## 2. Lightweight Performance Sampling
- **Server / API / CLI**: sample key endpoints `>= 20` times (report P50/P95 latency) or run a short `5–10` concurrency burst for `10–30s`; log exact commands, raw numbers, and RSS/heap delta.
- **Web UI**: record scroll smoothness / frame drops and interaction latency on large lists or heavy editors, plus Web Vitals / console errors / failed network requests.
- **Sync / Realtime**: measure multi-client batch push/pull roundtrip latency and conflict convergence.
- **Reporting threshold**: file `P2`/`P3` findings only for clear regressions (freeze, timeout, sustained memory growth, severe frame drop, or outlier P95 such as `> 1s` / sharp regression vs baseline) backed by measurements and repro steps; record smaller observations in `findings/<seat>.json` (`perf[]`) and the report's Performance Observations section.

## 3. Carrier Execution & Evidence Guidance
- **Web carrier**:
  - Prefer an isolated browser workspace tool (e.g., `warren` Agent Space if available, keeping every lane in its own isolated browser environment with independent storage/cookies, releasing environments on exit).
  - Capture accessibility snapshots, console logs, network traces, vitals, and annotated screenshots; use network fault injection (latency, 500, offline, malformed body) and a11y checks where supported.
  - Never read or log plaintext passwords/TOTP/tokens; use controlled auth flows or disposable test fixtures.
  - Fall back to Playwright or BB browser automation when the preferred browser tool is unavailable, noting the tool used and reason.
  - Never pass a narrow desktop browser viewport off as a true Mobile carrier.
- **Server / API / MCP carrier**:
  - Boot the real server against isolated storage and free ports; send real HTTP/SSE/RPC calls and inspect actual persisted state.
- **Mobile carrier**:
  - Use the repository's real mobile build, smoke driver, or emulator/simulator workflow when available; if unavailable in the current environment, mark the carrier `blocked` with exact commands and environment reason.
- **Reuse existing E2E harnesses for boot patterns only**: passing existing E2E suites does not count as bug-hunting evidence — explore uncovered branches, adversarial inputs, and live telemetry.
