# Pi Bash Guard (`pi-bash-guard`)

A lightweight, zero-dependency Pi (`@earendil-works/pi-coding-agent`) runtime guard for `bash` tool calls.

It hooks `tool_call` (which Pi also applies to `codemode` `tools.bash` calls) without overriding the built-in `bash` renderer, modifying the system prompt, or triggering interactive prompts in headless/RPC subagent runs.

## What it does

1. **Injects finite process-tree timeouts** whenever the model omits `timeout` (or passes a non-positive value):
   - Default commands: `300s`
   - Heavy build/test suites (`playwright`, `test:e2e`, `test:mutation`, `check:static`, `gradle`/`gradlew`, `xcodebuild`, `cargo build/test/check/clippy`, `expo run`, `adb install`, `bun|npm|pnpm run test|build|verify:*`): `900s`
   - Hard ceiling for explicit `timeout` parameters: `1800s`
2. **Blocks high-waste shell anti-patterns before execution** (ignoring quoted literals and heredoc bodies):
   - Root-level `find /` scans (directs to scoped directories or `rg --files`)
   - GNU `timeout N ...` invocations on hosts without coreutils `timeout` (directs to Pi's `timeout` tool parameter or `perl -e 'alarm 300; exec @ARGV'`)
   - Blind `sleep >= 60s` polling loops (`sleep 60`, `sleep 2m`, `... & sleep 240`)

## Configuration

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `PI_BASH_GUARD_DEFAULT_TIMEOUT` | `300` | Default timeout (seconds) when omitted |
| `PI_BASH_GUARD_HEAVY_TIMEOUT` | `900` | Timeout (seconds) for heavy build/test commands |

Non-positive or non-numeric values fall back to the built-in defaults.

## Install

Option A — symlink the extension into Pi's auto-loaded extensions directory:

```sh
mkdir -p "$HOME/.pi/agent/extensions"
ln -s "$PWD/pi-extensions/pi-bash-guard/extensions/bash-guard.ts" \
  "$HOME/.pi/agent/extensions/bash-guard.ts"
```

Option B — install as a local Pi package (written to `~/.pi/agent/settings.json` `"packages"`):

```sh
pi install "$PWD/pi-extensions/pi-bash-guard"
```

Do not enable both Option A and Option B simultaneously, or Pi will register the `tool_call` hook twice.

## Development

Requires Node.js `>=22.19` (native TypeScript type-stripping + `node:test`, zero `npm install` dependencies):

```sh
npm test
```
