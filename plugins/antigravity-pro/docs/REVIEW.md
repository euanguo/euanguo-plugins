# Security and public-source review

Reviewed the provider declaration, host entry, tests, smoke script, manifest, lockfile, documentation, and generated package inventory.

- Plugin-owned runtime code contains no shell execution, HTTP route, credential handling, telemetry collector, credential persistence, or install hook. The shared SDK handles subprocesses and ACP transport.
- Telemetry UI (`lib/telemetry-db.ts`, `lib/telemetry-local.ts`, `components/ui-*.tsx`) reads only thread events and local session metadata (`enrichNativeBridgeDeltas` stays strictly `false` by default).
- Fixed launch arguments preserve vendor approval checks in Accept edits mode (`ask` by default) and disable CLI telemetry. Explicitly selecting Full access makes the shared bridge approve permission requests.
- No account identifiers, personal email addresses, home-directory paths, tokens, CLI state, or session recordings are bundled in release files. Package contents exclude source maps, logs, and local scratch files.
- Verified on macOS and Windows architectures: TypeScript check, telemetry/contract regression tests, BB build, sanitization check, and live UI alignment verification.
