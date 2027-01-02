# euanguo-plugins

Personal multi-harness collection of plugins, themes, guards, and shared UI primitives for [BB](https://getbb.app), Hermes Desktop, and Pi.

## Repository Map

| Directory | Purpose |
| --- | --- |
| [`plugins/`](plugins) | Active, self-contained BB plugins indexed in [`.bb/plugins.json`](.bb/plugins.json). |
| [`harnesses/`](harnesses) | Active addons for non-BB agent harnesses, grouped by host (`harnesses/hermes/`, `harnesses/pi/`, and future hosts). |
| [`labs/`](labs) | Experimental WIP prototypes and shelved/archived addons kept outside `.bb/plugins.json` and blocking CI (still enforced by sanitization checks). |
| [`packages/bb-ui/`](packages/bb-ui) | Canonical mirror of `get-bb/bb`'s shared UI primitives (`packages/plugin-registry/r`), distributed cleanly into subscribing BB plugins via `npm run sync:bb-ui`. |
| [`templates/`](templates) | Starter scaffolds for adding compliant BB plugins or harness extensions (`npm run scaffold`). |
| [`docs/`](docs) | Repository-level [architecture](docs/ARCHITECTURE.md), [onboarding](docs/ADDING_PACKAGES.md), and [release](docs/RELEASING.md) guides. |
| [`scripts/`](scripts) | Zero-dependency governance, sanitization, license audit, UI sync, and cross-package test runners. |

---

## BB Plugins (`plugins/`)

### Workbenches & Orchestration

| Plugin | Directory | What it does |
| --- | --- | --- |
| Belay | [`plugins/belay`](plugins/belay) | Deterministic verification & anti-drift harness for BB: flat `PASS`/`FAIL`/`BLOCKED` acceptance scenarios, host-verified detached gates, isolated snapshot blind review, guarded local commits, cross-session branch debt, CircuitBreaker, `agentskills.io` L1–L3 security audit, Composer `@belay` picker (`⌘⇧B`), Thread Cockpit, and 3-space Workbench. |
| Evolve | [`plugins/evolve`](plugins/evolve) | Zero-intrusion BB plugin edition of `catlog22/self-evolving-workflow`: shared external Memory, Wiki, Rule Overlays, Topic Sessions, Closeout, and sandboxed CodeGraph across Git worktrees without touching repo files. |
| Gangway | [`plugins/gangway`](plugins/gangway) | Multi-machine repo topology, adaptive incremental sync, and zero-GitHub migration for BB: composite repo fingerprinting, adaptive `128 KiB–1 MiB` chunked `git bundle` and `zstd`/`gzip` delta transfers, Composer `@` mention chips (`gangway-peer`), Thread Peer Sync tab, `Mesh` matrix & migration wizard, offload verification, 5 ACI tools, and `bb gangway` CLI. |
| Harbor | [`plugins/harbor`](plugins/harbor) | Multi-repo Feature Hub & Parallel Workbench for BB: active/parked features, 3-tab Feature Hub (`Threads` / `Delivery` / `Brief`), decoupled projects/workspaces, and agent access control. |
| Spec Harness | [`plugins/spec-harness`](plugins/spec-harness) | Deterministic OpenSpec delivery gate for BB: adaptive `lite`/`standard`/`strict` tracks, ordered per-stage model cascades with same-provider thread reuse and cross-provider handoff, host-run Fast/Milestone/Holdout gates, Anti-Goodhart diff guards, and Fail-Closed heterogeneous review. |
| Steward | [`plugins/steward`](plugins/steward) | Autonomous file-backed stewards for BB with persistent `hold: "user"` Steward Home folders, three-tier markdown memory with CAS writes, six-state work items, hidden Home/Topic sessions, git worktree workers, PR watch loops, and a native 3-pane chat-first workspace. |
| Workflow Harness | [`plugins/workflow-harness`](plugins/workflow-harness) | Routing Playbook + 4+1 deterministic primitives for BB: 4-tier soft Playbooks (`< 1.4 KB` Routing Skill) and atomic Skill Packs, host-verified gates, heterogeneous blind review, guarded local-only commits, honest git audits, Composer cascading picker, 360px Thread Cockpit sidebar, and 3-space Workbench & Studio with live Routing Skill preview. |

### Agent & Composer Workflows

| Plugin | Directory | What it does |
| --- | --- | --- |
| Antigravity Pro | [`plugins/antigravity-pro`](plugins/antigravity-pro) | Runs Antigravity CLI (`agy acp`) in BB with ACP proxy session controls, 5h/7d quotas, Auto/Plan/Full modes, sticky plan progress, cache metrics, tip fork, `/compact`, live `/swarm` board, and background task tracking. |
| Default Full Access | [`plugins/default-full-access`](plugins/default-full-access) | Lightweight helper that automatically selects **Full Access** on New Thread composers across providers while keeping Accept Edits and Approve for me selectable. |
| Magpie AI Services | [`plugins/magpie-ai-services`](plugins/magpie-ai-services) | Server-only OpenAI-compatible AI service bridge (`magpie`) for BB thread titles and commit messages, defaulting to local Magpie (`http://127.0.0.1:3425/v1`) so desktop updates never wipe local routing. |
| Model Picker Pro | [`plugins/model-picker-pro`](plugins/model-picker-pro) | Enhances BB's desktop and mobile model picker with toggleable **Favorites** stars, **most-recently-used (MRU)** ordering inside native provider lists, and a unified **Favorites & Recent** tab backed by server-wide thread tracking. |
| Poteto Guide | [`plugins/poteto-guide`](plugins/poteto-guide) | Interactive right-side sheet (bottom drawer on mobile) explaining `poteto-help`, 34 `pstack` skills, 22 playbooks, and 22 principles in plain Chinese with clickable relations, composer insert/copy, and live local install checks. |
| Spawn Target | [`plugins/spawn-target`](plugins/spawn-target) | Composer popup (`Mod+Shift+M`) and `!` mention picker for child-thread `providerId`, `model`, `reasoningLevel`, and `serviceTier`, resolving into verified BB child-thread spawn contracts. |

### Themes, Visuals & Rendering

| Plugin | Directory | What it does |
| --- | --- | --- |
| ChatGPT Skin | [`plugins/chatgpt-skin`](plugins/chatgpt-skin) | BB palette reproducing the ChatGPT desktop app's surfaces, typography, 29 official presets, 8 accents, and live custom theme studio. |
| CSS Snippets | [`plugins/css-snippets`](plugins/css-snippets) | Theme-independent CSS manager: named snippets with cascade order, per-snippet switches, master switch, structural validation, and JSON import/export. |
| Image Markup | [`plugins/image-markup`](plugins/image-markup) | Universal image annotation overlay for BB's `ImageLightbox` (Markdown, attachments, previews, diffs): circles, arrows, text, callouts, numbered steps, blur, crop, content-addressed identity across renames/moves, layered transparent overlay export, and non-sending Add to chat. |
| Inline Mentions | [`plugins/inline-mentions`](plugins/inline-mentions) | ChatGPT-style inline mention rendering across messages and composers: borderless equal-size typography, natural line wrapping, switchable presets, and category-aware colored icons. |

---

## Harnesses (`harnesses/`)

| Addon | Host | Directory | What it does |
| --- | --- | --- | --- |
| Hermes ChatGPT Skin | Hermes Desktop | [`harnesses/hermes/hermes-chatgpt-skin`](harnesses/hermes/hermes-chatgpt-skin) | The ChatGPT desktop visual language packaged as a standalone Hermes Desktop theme plugin (`plugin.yaml` + `desktop/`). |
| Pi Bash Guard | Pi Agent | [`harnesses/pi/pi-bash-guard`](harnesses/pi/pi-bash-guard) | Zero-dependency Pi runtime guard injecting finite `bash` timeouts (300s / 900s / 1800s max) and blocking hang-prone shell anti-patterns (`find /`, missing GNU `timeout`, `>=60s` `sleep` polling). |

---

## Labs & Archived (`labs/`)

Work-in-progress experiments and shelved addons live under `labs/`. They are excluded from `.bb/plugins.json` and blocking CI until graduated into `plugins/` or `harnesses/`, while remaining covered by repository sanitization checks.

| Addon | Status | Directory | Notes |
| --- | --- | --- | --- |
| Atmosphere | Archived | [`labs/atmosphere`](labs/atmosphere) | Theme Hub, T3/GitHub/BB theme browser, and opt-in visual FX compositor prototype (`bb-fx-pack-v1`, 3-dialect GLSL sandbox, composer particles). Preserved for reference. |
| Concierge | Shelved | [`labs/concierge`](labs/concierge) | Personal Agent command desk (`Chats` / `Inbox` / `Routines` / `Console`, L0–L3 autonomy, machine pinning, `#Channels`). Historical releases tagged through `concierge/v0.1.4`. |

---

## Install

### BB Plugins

Install from the BB Plugin Marketplace (where listed) or directly from this repository:

```sh
bb plugin install harbor
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin antigravity-pro
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin belay
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin chatgpt-skin
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin css-snippets
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin default-full-access
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin evolve
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin gangway
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin harbor
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin image-markup
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin inline-mentions
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin magpie-ai-services
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin model-picker-pro
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin poteto-guide
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin spawn-target
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin spec-harness
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin steward
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin workflow-harness
```

Or pin a semver range over a plugin's release tags:

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git@^0.4.0 \
  --subdirectory plugins/harbor --tag-prefix harbor/
```

### Hermes Desktop

Link the plugin's `desktop/` directory into Hermes Desktop's plugin folder (see [`harnesses/hermes/hermes-chatgpt-skin/CATALOG.md`](harnesses/hermes/hermes-chatgpt-skin/CATALOG.md) for upstream catalog submission):

```sh
mkdir -p "$HOME/.hermes/desktop-plugins"
ln -s "$PWD/harnesses/hermes/hermes-chatgpt-skin/desktop" \
  "$HOME/.hermes/desktop-plugins/hermes-chatgpt-skin"
```

### Pi Agent

Symlink into Pi's extensions folder or install as a local Pi package:

```sh
mkdir -p "$HOME/.pi/agent/extensions"
ln -s "$PWD/harnesses/pi/pi-bash-guard/extensions/bash-guard.ts" \
  "$HOME/.pi/agent/extensions/bash-guard.ts"
# or: pi install "$PWD/harnesses/pi/pi-bash-guard"
```

---

## Development, Governance & Adding Addons

Each package directory is **self-contained** (no root `node_modules` hoisting), so standalone installs build cleanly in isolation. Root [`package.json`](package.json) provides zero-dependency orchestration and governance scripts:

```sh
# Enable repository git hooks once per clone (pre-commit + commit-msg sanitization)
npm run prepare

# Run full repository governance checks (sanitization, bb-ui parity, catalog/metadata, SPDX licenses)
npm run check

# Run source checks (typecheck / lint / test) across changed or all packages
npm run check:changed
npm run check:packages

# Re-mirror packages/bb-ui/src into subscribing BB plugins
npm run sync:bb-ui

# Scaffold a new active BB plugin, Pi extension, Hermes plugin, or WIP lab experiment
npm run scaffold -- bb my-plugin
npm run scaffold -- pi pi-my-guard
npm run scaffold -- hermes hermes-my-theme
npm run scaffold -- lab my-experiment
```

For full engineering standards, see:
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Multi-harness layout, BB self-contained packaging invariant, and CI model
- [`docs/ADDING_PACKAGES.md`](docs/ADDING_PACKAGES.md) — Step-by-step onboarding checklist for new addons
- [`docs/RELEASING.md`](docs/RELEASING.md) — Per-package tagging (`<id>/vX.Y.Z`) and release verification
- [`AGENTS.md`](AGENTS.md) — Public-repo sanitization policy and living-doc rules

## Privacy & Sanitization

Because this repository is public, real company repositories, internal identifiers, live BB environment/thread/project IDs, personal home paths, credentials, and non-public git remotes are prohibited in tracked files and commit messages. See [`AGENTS.md`](AGENTS.md) for `.sanitization-blocklist.local` setup and placeholder conventions.

## History

This repository began when `bb-plugin-chatgpt-skin` and `bb-plugin-nested-sidebar` were merged via `git subtree`, and later grew to host additional BB plugins, Hermes Desktop plugins, Pi extensions, shared UI primitives, and `labs/` prototypes. The deprecated `nested-sidebar` (Nest) plugin has been removed from the active tree and superseded by [`plugins/harbor`](plugins/harbor) (with one-click migration); its complete commit history remains available at tag `nested-sidebar/v0.7.1`.

## License

Each package carries its own MIT license under its directory.
