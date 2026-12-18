# Repository Guidelines & Public-Repo Sanitization Policy

This repository (`euanguo/euanguo-plugins`) is a **public** multi-harness addon monorepo. Every contributor and coding agent must ensure that **no internal, proprietary, or machine-specific information** is written into source code, tests, mocks, docs, comments, screenshots, or commit messages — especially when developing on a work machine.

---

## 1. Strictly Forbidden in Tracked Files (严禁提交到公开仓库的内容)

Before staging, committing, or generating docs/tests/fixtures, verify that none of the following appear anywhere in tracked files:

1. **Company & Internal Project Identifiers**:
   - Employer or client repository names, internal monorepo/submodule names, internal product/team/group names or acronyms.
   - Real business requirement titles, internal PRD links, ticket IDs, or unreleased feature codenames.
   - Real local checkout names or live host environment/thread/project snapshots pasted from production BB installs (`env_*`, `thr_*`, `proj_*` opaque IDs copied verbatim from live machines).
2. **Personal Machine Paths & Usernames**:
   - Real OS usernames or absolute home paths such as `/Users/<real-user>/...`, `/home/<real-user>/...`, or `C:\Users\<real-user>\...`.
3. **Internal Network, Remotes & Credentials**:
   - Private/internal Git hostnames or non-public `owner/repo` remote URLs in fixtures, tests, or docs.
   - Private RFC1918 IP addresses (`10.x.x.x`, `172.16-31.x.x`, `192.168.x.x`), internal DNS suffixes (`.corp`, `.internal`, `.intranet`, `.localdomain`), API keys, tokens, or private keys.

---

## 2. Approved Neutral Placeholder Conventions (推荐占位命名)

Use neutral, obviously synthetic names when writing tests, fixtures, architecture docs, or UI prototypes:

- **Repositories / Projects**: `acme-app`, `acme-app-intl`, `acme-web`, `acme-web-shop`, `acme-sdk`, `sample-portal`, `sample-cli`, `sample-ledger`, `sandbox-repo`
- **Groups / Teams**: `Core`, `Infra`, `Apps`, `Work`, `Personal`, `Side`
- **Non-ASCII / CJK Example Feature Names**: `订单通知改造`, `结算流程重构`, `AI 示例插件 2`, `AI 文本摘要 2`, `AI 助手`
- **Synthetic BB IDs**: `thr_sample0001`, `thr_abc12345`, `env_checkout`, `env_primary`, `proj_sample0001`
- **Filesystem Paths**: `/Users/example/...`, `/home/u/...`, `/repos/...`, `/work/...`, `/f/...`
- **Git Remotes**: `git@github.com:example/app.git`, `https://github.com/example-org/sample-portal.git`, `https://github.com/org-a/...` vs `https://github.com/org-b/...`
- **Author & Public Repo Metadata**: Genuine attribution (e.g., `euanguo/euanguo-plugins`, upstream MIT notices) may stay in `README.md`, `package.json`, `LICENSE`, and `THIRD_PARTY_NOTICES.md`.

---

## 3. Automated Guardrails (本地防泄漏与全仓门禁)

1. **Git Hooks (`pre-commit` + `commit-msg`)**:
   ```sh
   npm run prepare
   # equivalent to: git config core.hooksPath .githooks
   ```
   - `.githooks/pre-commit` runs `node scripts/check-sanitization.mjs --staged` on staged files across all tracked text/code/config extensions.
   - `.githooks/commit-msg` runs `node scripts/check-sanitization.mjs --commit-msg "$1"` to block sensitive references in commit messages.

2. **Local Blocklist on Company Machines (强烈建议在公司电脑配置)**:
   Create a gitignored `.sanitization-blocklist.local` file at the repository root (already excluded in `.gitignore`) listing your company's internal repo names, team acronyms, internal domains, and usernames — one entry per line (`#` comments and `/regex/flags` supported):
   ```text
   # Company-only blocklist (never committed to Git)
   my-company-repo-prefix
   internal-domain.example
   /secret-project-[a-z]+/i
   ```
   Both `node scripts/check-sanitization.mjs` and the Git hooks automatically load `.sanitization-blocklist.local` when present.

3. **Mandatory Agent Pre-Commit / Pre-Push Gate**:
   Agents modifying any package, script, or doc in this repository MUST run from the repository root:
   ```sh
   npm run check
   # runs: check:sanitize + check:ui + check:repo + check:licenses
   ```
   and MUST NOT echo company-specific terms even as negative examples inside tracked docs, tests, or scripts.

---

## 4. Repository Layout & Packaging Invariants

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/ADDING_PACKAGES.md`](docs/ADDING_PACKAGES.md) for the complete repository layout and scaffolding guide:

- `plugins/<id>/`: Active, self-contained [BB](https://getbb.app) plugins registered alphabetically in `.bb/plugins.json`. Never hoist dependencies into root `node_modules` or rely on cross-package workspace symlinks — every BB plugin must build cleanly with `npm install --omit=dev && bb plugin build .` inside its own directory.
- `harnesses/<host>/<id>/`: Active non-BB harness addons (`harnesses/hermes/*`, `harnesses/pi/*`, and future hosts).
- `labs/<id>/`: Experimental WIP prototypes and shelved/archived addons excluded from `.bb/plugins.json` and blocking CI, while remaining strictly subject to public-repo sanitization checks.
- `packages/bb-ui/`: Canonical mirror of `get-bb/bb`'s shared UI primitives (`packages/plugin-registry/r`).
- `templates/`: Standard starter scaffolds consumed by `npm run scaffold`.
- `docs/`: Repository-level architecture, onboarding, and release guides only (package-specific design/research docs live inside each package's `docs/`).

---

## 5. Living Documentation & Shared UI Sync

1. **Package Architecture Docs as Source of Truth**:
   - `plugins/antigravity-pro/`: [`plugins/antigravity-pro/docs/FEATURES.md`](plugins/antigravity-pro/docs/FEATURES.md) & [`plugins/antigravity-pro/PLUGIN_OVERVIEW.md`](plugins/antigravity-pro/PLUGIN_OVERVIEW.md)
   - `plugins/css-snippets/`: [`plugins/css-snippets/docs/ARCHITECTURE.md`](plugins/css-snippets/docs/ARCHITECTURE.md) & [`plugins/css-snippets/PLUGIN_OVERVIEW.md`](plugins/css-snippets/PLUGIN_OVERVIEW.md)
   - `plugins/evolve/`: [`plugins/evolve/docs/ARCHITECTURE.md`](plugins/evolve/docs/ARCHITECTURE.md) & [`plugins/evolve/AGENTS.md`](plugins/evolve/AGENTS.md)
   - `plugins/harbor/`: [`plugins/harbor/docs/DESIGN.md`](plugins/harbor/docs/DESIGN.md) & [`plugins/harbor/PLUGIN_OVERVIEW.md`](plugins/harbor/PLUGIN_OVERVIEW.md)
   - `plugins/inline-mentions/`: [`plugins/inline-mentions/docs/ARCHITECTURE.md`](plugins/inline-mentions/docs/ARCHITECTURE.md) & [`plugins/inline-mentions/PLUGIN_OVERVIEW.md`](plugins/inline-mentions/PLUGIN_OVERVIEW.md)
   - `plugins/model-picker-pro/`: [`plugins/model-picker-pro/docs/ARCHITECTURE.md`](plugins/model-picker-pro/docs/ARCHITECTURE.md) & [`plugins/model-picker-pro/PLUGIN_OVERVIEW.md`](plugins/model-picker-pro/PLUGIN_OVERVIEW.md)
   - `plugins/spec-harness/`: [`plugins/spec-harness/docs/ARCHITECTURE.md`](plugins/spec-harness/docs/ARCHITECTURE.md) & [`plugins/spec-harness/PLUGIN_OVERVIEW.md`](plugins/spec-harness/PLUGIN_OVERVIEW.md)
   - `plugins/workflow-harness/`: [`plugins/workflow-harness/docs/ARCHITECTURE.md`](plugins/workflow-harness/docs/ARCHITECTURE.md) & [`plugins/workflow-harness/PLUGIN_OVERVIEW.md`](plugins/workflow-harness/PLUGIN_OVERVIEW.md)
   - `labs/atmosphere/` *(archived)*: [`labs/atmosphere/docs/z2o/ARCHITECTURE.md`](labs/atmosphere/docs/z2o/ARCHITECTURE.md) & [`labs/atmosphere/PLUGIN_OVERVIEW.md`](labs/atmosphere/PLUGIN_OVERVIEW.md)
   - `labs/concierge/` *(shelved)*: [`labs/concierge/docs/ARCHITECTURE.md`](labs/concierge/docs/ARCHITECTURE.md) & [`labs/concierge/PLUGIN_OVERVIEW.md`](labs/concierge/PLUGIN_OVERVIEW.md)
   - Any iteration that changes project/worktree identity, SQLite/storage schemas, RPC/host contracts, agent tools/skills, UI navigation/panel flows, or `@bb-ui/*` component wiring MUST update the corresponding architecture doc in the same change.
2. **BB Shared UI First (`@bb-ui/*`) & Registry Sync**:
   - **Always reuse BB base primitives before writing custom UI**: Before creating any control, overlay, setting row, confirmation dialog, empty state, skeleton, pill/badge, or menu in a BB plugin, inspect [`packages/bb-ui/src/components/ui/`](packages/bb-ui/src/components/ui/). Subscribe via `bb-ui.json` + `npm run sync:bb-ui` and compose directly with `@bb-ui/*` (`button`, `input`, `textarea`, `select`, `switch`, `radio-group`, `checkbox`, `dialog`, `confirm-delete-dialog`, `alert`, `card`, `tabs`, `pill`, `badge`, `empty-state`, `skeleton`, `delayed-loading`, `settings-section` including `SettingsRowList`/`SettingsRow`/`SettingsWithControl`/`SettingsListItem`, `dropdown-menu`, `collapsible`, `tooltip`, `toggle-group`, `overflow-fade`, `scroll-area`, `separator`, etc.). Do NOT hand-roll parallel controls, custom modals/drawers, custom setting-row layouts, or raw `<button>`/`<input>`/`<select>`/`<textarea>` elements when a `@bb-ui/*` primitive exists.
   - **Never override native `@bb-ui/*` sizing, typography, or touch scales**: Use built-in `size`/`variant` props and native coarse-pointer tokens from `@bb-ui/coarse-pointer-sizing` (such as `COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS`, `COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS`, `COARSE_POINTER_INPUT_HEIGHT_CLASS`). Do NOT stack custom CSS touch classes (e.g., global `min-height: 44px`) or ad-hoc `h-*` / `text-xs` overrides on `@bb-ui/*` controls, dialogs, inputs, or tabs that distort BB's native proportions or break third-party BB skins.
   - **Zero-drift mirror sync**: Never hand-edit mirrored files under `bb-ui/`. Whenever `packages/bb-ui/` or any plugin's `bb-ui.json` changes, run `npm run sync:bb-ui` and verify `npm run check:ui` passes with 0 drift.
