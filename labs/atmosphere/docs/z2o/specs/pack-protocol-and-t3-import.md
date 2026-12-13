# Living Spec · Pack Protocol, T3/Codex Importers, Managed Theme Sync & CLI

> Capability ID: `pack-protocol-and-t3-import` · Gate 4 Wave 1 (Slice A)
> Upstream contracts: [`CONSTITUTION.md`](../CONSTITUTION.md) · [`DX-SPEC.md`](../DX-SPEC.md) · [`ARCHITECTURE.md`](../ARCHITECTURE.md)

## Purpose & Primitives

Delivers the complete portable pack protocol (`P2`) and backend/CLI pipeline so users and agents can import, validate, persist, sync, export, and activate declarative `bb-fx-pack-v1` packs, T3 Code `ThemeFile v1` themes (with 3-tier color/CSS/FX diagnostics), `codex-theme-v1:` strings, and remote HTTPS pack manifests.

- **Exclusive Write Scope (Slice A)**:
  - `lib/domain/codex-adapter.ts` (new — pure zero-IO `codex-theme-v1:` -> `AtmospherePackV1` adapter)
  - `lib/domain/theme-compiler.ts` (new — pure zero-IO `AtmospherePackV1.tokens` -> BB `theme.css` + `pierre-light.json` + `pierre-dark.json` compiler)
  - `server/pack-fetcher.ts` (new — HTTPS-only, `<= 256 KiB`, timeout-aborted remote pack fetcher with redirect & private-host guard)
  - `server/theme-sync.ts` (new — atomic writer for `<themeRoot>/Atmosphere-Pack/` isolated from `<themeRoot>/ChatGPT-Studio/`)
  - `server/contract.ts`, `server/store.ts`, `server/cli.ts`, `server.ts` (RPC endpoints: `importPack`, `fetchRemotePack`, `savePack`, `deletePack`, `applyPack`, `setMuted`, `toggleYieldSlot`, `exportShareCode`, `getConflicts`, plus full `bb atmosphere` CLI commands: `status`, `packs`, `apply`, `mute`, `import`, `export`, `conflicts`)
  - `test/slice-a-protocol-and-import.test.ts` (new — behavior-first TDD + zero-mock seam tests)

## Behavior & Edge Cases

1. **Unified Universal Importer (`importUniversalPack`)**:
   - Auto-detects format in deterministic order:
     1. `atmosphere-pack-v1:<base64url>` share string → validates via `atmospherePackV1Schema`.
     2. `codex-theme-v1:<json>` share string → parses `theme.{surface,ink,accent,contrast}` + `variant`, builds WCAG AA light/dark `PaletteTokens`, produces `codex-<slug>` `AtmospherePackV1`.
     3. Raw JSON object with `schemaVersion === 1` and `layers` → validates as `bb-fx-pack-v1`.
     4. Raw JSON object with `version === 1` and `colors` → runs `importT3ThemeFileV1` (optional `id`, `canvas`/`accent` derivation, 100 KB lexical CSS sanitizer, 30-hook rule-level translator, `--app-theme-*` bridge, multi-layer native FX auto-routing).
   - Rejects malformed payloads with structured error codes (`E_PACK_SCHEMA_INVALID`, `E_T3_PARSE_FAILED`, `E_CSS_EXTERNAL_URL_BLOCKED`, `E_PACK_SIZE_EXCEEDED`).
2. **Remote HTTPS Pack Fetcher (`server/pack-fetcher.ts`)**:
   - Strictly accepts `https:` URLs only; rejects `http:`, `file:`, `data:`, `javascript:`, loopback (`localhost`, `127.0.0.1`, `::1`), and RFC1918 private IPs fail-closed with `E_FETCH_HOST_SCHEME_FORBIDDEN` (exit code `3`).
   - Enforces `<= 256 KiB` streamed byte ceiling (`E_PACK_SIZE_EXCEEDED`, exit code `3`) and `8s` abort timeout (`E_REMOTE_FETCH_TIMEOUT`, exit code `4`).
3. **Managed Theme Materialization (`server/theme-sync.ts`)**:
   - Writes `theme.css`, `pierre-light.json`, `pierre-dark.json` atomically (`tmp + rename`) exclusively inside `<themeRoot>/Atmosphere-Pack/` when the active pack carries `tokens !== null` and `muted === false`.
   - Never modifies or deletes sibling theme directories (e.g. `<themeRoot>/ChatGPT-Studio/`).
   - Cleans up `<themeRoot>/Atmosphere-Pack/` only when switching to a tokenless pack while `Atmosphere-Pack` is not needed, using exact-case `readdir` checks.
4. **Full `bb atmosphere` CLI (`server.ts`)**:
   - Supports `status`, `packs`, `apply <pack-id>`, `mute <on|off|toggle>`, `import <file-or-url-or-share>`, `export <pack-id> [--format json|share]`, `conflicts`.
   - Deterministic exit codes: `0` success (idempotent), `2` invalid input/schema, `3` security/policy refusal, `4` remote timeout, `1` unexpected fault.
   - Zero log noise on `stdout` (strict JSON output for scripting & agents).

## Verification Contract

- **Truths**:
  1. Importing a `bb-fx-pack-v1` JSON/share string, a T3 `ThemeFile v1` JSON (with or without `id`, with inline SVG/CSS), or a `codex-theme-v1:` string persists the pack in SQLite, optionally activates it, and materializes `<themeRoot>/Atmosphere-Pack/` with valid TextMate `settings.foreground` Pierre JSON when tokens are present.
  2. Deleting or switching away from a custom pack leaves `BUILTIN_PACKS` intact and never writes outside `<themeRoot>/Atmosphere-Pack/`.
  3. Remote fetch rejects `http://`, `file://`, loopback, RFC1918 hosts, oversized (`>256 KiB`) streams, and timeouts deterministically with documented error codes.
  4. All 7 `bb atmosphere` CLI subcommands execute end-to-end against real SQLite with exact exit codes (`0`, `2`, `3`, `4`).
- **Artifacts**:
  - `lib/domain/codex-adapter.ts`
  - `lib/domain/theme-compiler.ts`
  - `server/pack-fetcher.ts`
  - `server/theme-sync.ts`
  - Updated `server/contract.ts`, `server/store.ts`, `server.ts`
  - `test/slice-a-protocol-and-import.test.ts`
- **Wiring**:
  - `server.ts` registers all RPC handlers (`getConfig`, `applyPack`, `setMuted`, `toggleYieldSlot`, `importPack`, `fetchRemotePack`, `savePack`, `deletePack`, `exportShareCode`, `getConflicts`) backed by real `createAtmosphereStore` + `createAtmosphereThemeSync` + `fetchRemotePackText`.
  - `server.ts` registers all 7 CLI subcommands calling the same store/importer/theme-sync pipeline.
  - `server/store.ts` persists and validates `savedPacks` + `activePackId` via `atmosphereConfigSchema` SSOT.
- **Applicable Adversarial Invariants**:
  - Domain 1 (Authz, Trust & Indirect Scope — SSRF/scheme/size/CSS fetch fail-closed)
  - Domain 3 (Cross-Boundary Contract SSOT — RPC, CLI, Store share Zod schemas)
  - Domain 5 (Failure, Interruption & Lifecycle — corrupt JSON backup, atomic tmp+rename theme write)
  - Domain 6 (Presentation & Output SSOT — WCAG AA contrast + valid Pierre TextMate schema)

## Decision Log

- `2026-12-07`: Unified `importPack` RPC accepts all 3 text formats (`atmosphere-pack-v1:`, `codex-theme-v1:`, raw JSON `bb-fx-pack-v1` / T3 `ThemeFile v1`) so Studio UI and CLI share one zero-IO classifier with zero duplication.
- `2026-12-07`: `server/theme-sync.ts` writes exclusively into `<themeRoot>/Atmosphere-Pack/` using atomic temp-file rename and serialized async queue to guarantee zero collision with `plugins/chatgpt-skin`'s `ChatGPT-Studio/`.
