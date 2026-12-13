# euanguo-plugins

My [BB](https://getbb.app), Hermes Desktop, and Pi plugins in one repository.

- BB plugins live under `plugins/<id>/` as ordinary plugin packages, indexed as
  a collection in `.bb/plugins.json`.
- Shared BB base UI primitives live at [`packages/bb-ui`](packages/bb-ui)
  (synced from `get-bb/bb`'s `packages/plugin-registry/r` via
  `node scripts/sync-bb-ui.mjs`), and subscribed plugins mirror their declared
  closure cleanly into `<plugin>/bb-ui/` (`--check` verified).
- Hermes Desktop plugins live under `hermes-plugins/<id>/`, each carrying a
  `plugin.yaml` manifest plus the `desktop/` half the app loads. That layout is
  what both `hermes plugins validate` and the desktop plugin installer accept.
- Pi extensions live under `pi-extensions/<id>/`, each packaged with a
  `"pi": { "extensions": [...] }` manifest for symlink or `pi install` usage.

| Plugin | Directory | What it does |
| --- | --- | --- |
| Antigravity Pro | [`plugins/antigravity-pro`](plugins/antigravity-pro) | Runs Antigravity CLI (`agy acp`) in BB with ACP proxy session controls, 5h/7d quotas, Auto/Plan/Full modes, sticky plan progress, cache metrics, tip fork, `/compact`, live `/swarm` board, background task tracking, and extended async quiet hold. |
| ChatGPT Skin | [`plugins/chatgpt-skin`](plugins/chatgpt-skin) | A BB palette that reproduces the ChatGPT desktop app's surfaces, typography, and component states. |
| Concierge | [`plugins/concierge`](plugins/concierge) | Calm Personal Agent command desk for BB ([README](plugins/concierge/README.md)): clean-room fusion built on [`denya/bb-plugin-agents`](https://github.com/denya/bb-plugin-agents) orchestration invariants and [`serjdrej/bb-pals`](https://github.com/serjdrej/bb-pals) relational governance, featuring balanced 4-Tab Desktop/Mobile UX (`Chats`, `Inbox`, `Routines`, `Console`), L0–L3 autonomy, machine pinning, live avatars, `#Channels`, and `@bb-ui`. |
| CSS Snippets | [`plugins/css-snippets`](plugins/css-snippets) | Theme-independent CSS manager: named snippets with an order, a switch each, a master switch, structural validation and JSON import/export. |
| Default Full Access | [`plugins/default-full-access`](plugins/default-full-access) | Lightweight helper that automatically selects **Full Access** on New Thread composers across providers while keeping Accept Edits and Approve for me selectable. |
| Evolve | [`plugins/evolve`](plugins/evolve) | Zero-intrusion BB plugin edition of `catlog22/self-evolving-workflow`: shared external Memory, Wiki, Rule Overlays, Topic Sessions, Closeout & sandboxed CodeGraph across all Git worktrees without touching repo files. |
| Harbor | [`plugins/harbor`](plugins/harbor) | Multi-repo Feature Hub & Parallel Workbench for BB: active/parked features, 3-tab Feature Hub (Threads / Delivery / Brief), decoupled projects/workspaces, and agent access control. |
| Hermes ChatGPT Skin | [`hermes-plugins/hermes-chatgpt-skin`](hermes-plugins/hermes-chatgpt-skin) | The same ChatGPT desktop language as a Hermes Desktop theme plugin. |
| Nest *(deprecated)* | [`plugins/nested-sidebar`](plugins/nested-sidebar) | Deprecated group-first sidebar (removed from `.bb/plugins.json`; superseded by Harbor with one-click migration). |
| Pi Bash Guard | [`pi-extensions/pi-bash-guard`](pi-extensions/pi-bash-guard) | Zero-dependency Pi runtime guard that injects finite `bash` timeouts (300s / 900s / 1800s max) and blocks hang-prone shell anti-patterns (`find /`, missing GNU `timeout`, `>=60s` `sleep` polling). |

## Install

Install Harbor or other BB plugins from the BB Plugin Marketplace or directly from this repository:

```sh
bb plugin install harbor
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin antigravity-pro
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin concierge
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin default-full-access
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin evolve
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin harbor
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin chatgpt-skin
```

Or pin a semver range over that plugin's release tags:

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git@^0.1.1 \
  --subdirectory plugins/harbor --tag-prefix harbor/
```

Install the Hermes theme by linking its desktop half into the desktop plugin
folder:

```sh
mkdir -p "$HOME/.hermes/desktop-plugins"
ln -s "$PWD/hermes-plugins/hermes-chatgpt-skin/desktop" \
  "$HOME/.hermes/desktop-plugins/hermes-chatgpt-skin"
```

Install a Pi extension either by symlinking into Pi's extensions folder or as
a local Pi package:

```sh
mkdir -p "$HOME/.pi/agent/extensions"
ln -s "$PWD/pi-extensions/pi-bash-guard/extensions/bash-guard.ts" \
  "$HOME/.pi/agent/extensions/bash-guard.ts"
# or: pi install "$PWD/pi-extensions/pi-bash-guard"
```

## Releases

Each plugin is versioned and tagged on its own as `<id>/vX.Y.Z` (for example
`harbor/v0.2.0` or `concierge/v0.1.0`). Bump the plugin's `package.json`
version, commit, then tag that commit with the matching prefix.

## Submitting a Hermes plugin to the catalog

The Hermes plugin catalog is human-reviewed and merged upstream, so listing is
a PR to `NousResearch/hermes-agent`, not a local step.
`hermes-plugins/hermes-chatgpt-skin/CATALOG.md` records the exact procedure and
the admission rules that apply to a theme plugin.

## Development

Each plugin directory is self-contained. The Hermes theme needs no install or
build. For BB plugins, run `npm install` inside the directory, then
`npm run build` (or the scripts its `package.json` defines). See each plugin's
README for details.

## Privacy & Sanitization

Because this repository is public, real company repositories, internal group
names, real requirement titles, personal home paths, and non-public git remotes
are prohibited in tracked files. See [AGENTS.md](AGENTS.md) for the full policy
and neutral placeholder rules.

Enable the repository pre-commit guard once per clone:

```sh
git config core.hooksPath .githooks
node scripts/check-sanitization.mjs
```

On work machines, create a gitignored `.sanitization-blocklist.local` file at the
repository root with any employer-specific keywords or regex patterns you want
blocked locally before commit.

## History

The two BB plugins were previously published from their own repositories
(`bb-plugin-chatgpt-skin` and `bb-plugin-nested-sidebar`). Their full commit
history was merged into this repository with `git subtree`.

## License

Each plugin carries its own MIT license under its directory.
