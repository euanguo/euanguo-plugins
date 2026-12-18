# Repository Architecture (`euanguo/euanguo-plugins`)

This document defines the structural boundaries, packaging invariants, and automation model for `euanguo/euanguo-plugins`.

---

## 1. Top-Level Layout

```text
euanguo-plugins/
├── .bb/plugins.json              # BB multi-plugin collection index (alphabetical SSOT)
├── .githooks/                    # pre-commit + commit-msg sanitization hooks
├── .github/workflows/            # repo-governance.yml + dynamic packages-ci.yml
├── docs/                         # Repository-level docs ONLY (architecture, onboarding, ACI standard, releasing)
├── harnesses/                    # Active non-BB harness addons, grouped by host runtime
│   ├── hermes/<id>/              # Hermes Desktop plugins (plugin.yaml + desktop/)
│   └── pi/<id>/                  # Pi Agent extensions ("pi": { "extensions": [...] })
├── labs/                         # Experimental WIP prototypes & shelved/archived addons
├── packages/
│   └── bb-ui/                    # Canonical mirror of get-bb/bb packages/plugin-registry/r
├── plugins/                      # Active self-contained BB plugins (1:1 with .bb/plugins.json)
├── scripts/                      # Zero-dependency repo governance, sync, scaffold & CI runners
├── templates/                    # Standard starter scaffolds (bb-plugin, harness-pi, harness-hermes)
├── AGENTS.md                     # Sanitization policy & living-doc contract
├── package.json                  # Zero-dep orchestration scripts (no workspace hoisting)
└── README.md                     # Public catalog and quick-start index
```

### Placement Rules

- **BB Plugins** always live at `plugins/<id>/` and must be registered in `.bb/plugins.json`. Keeping `plugins/<id>/` stable preserves `bb plugin install <url> --plugin <id>`, `--subdirectory plugins/<id>`, and historical `<id>/vX.Y.Z` tags.
- **Non-BB Harness Addons** live at `harnesses/<host>/<id>/` (for example `harnesses/hermes/*`, `harnesses/pi/*`, and future hosts such as `harnesses/claude/*` or `harnesses/codex/*`).
- **Labs & Shelved Addons** live at `labs/<id>/` for prototypes still under exploration and completed/shelved experiments you do not actively use day-to-day. Items under `labs/` are excluded from `.bb/plugins.json` and blocking `packages-ci.yml`, remain strictly covered by `check-sanitization.mjs`, and can graduate cleanly into `plugins/<id>/` or `harnesses/<host>/<id>/` whenever promoted to active use.
- **Package-Specific Docs** (design specs, ADRs, research notes, selector audits) live inside `<package>/docs/`. Root `docs/` is reserved exclusively for cross-repository engineering documentation.

---

## 2. Core Packaging Invariant: Zero-Hoist Self-Containment

When BB installs a plugin from Git (`bb plugin install <repo> --plugin <id>`), BB runs `npm install --omit=dev` **inside that single plugin directory** and bundles sources with `esbuild`.

Consequently:

1. **Root `package.json` MUST remain dependency-free and workspace-free.** Never introduce npm/pnpm workspace hoisting or `file:../../packages/...` runtime symlinks that would succeed locally while failing standalone Git installs.
2. **Shared code uses compile-time mirroring + drift verification.** [`packages/bb-ui/`](../packages/bb-ui/README.md) is the canonical source of BB shared UI primitives, mirrored verbatim into each subscribing plugin's `bb-ui/` folder via `node scripts/sync-bb-ui.mjs --sync-plugins` and verified with `node scripts/sync-bb-ui.mjs --check`.
3. **Every package owns its own `package.json`, `LICENSE`, `README.md`, and `check` script.**

---

## 3. Governance & CI Model

Two root GitHub Actions workflows protect every active and future package automatically:

1. **[`repo-governance.yml`](../.github/workflows/repo-governance.yml)** (every push & PR):
   - `node scripts/check-sanitization.mjs` — blocks private paths, RFC1918/internal domains, non-public remotes, credentials/tokens, and leaked live BB IDs (`env_*`/`thr_*`/`proj_*`) across all tracked code/doc/config extensions.
   - `node scripts/sync-bb-ui.mjs --check` — enforces byte-for-byte parity between `packages/bb-ui/src/` and every subscribing plugin's `bb-ui/`.
   - `node scripts/check-repo.mjs` — validates `.bb/plugins.json` alignment, required files (`README.md`, `LICENSE`, `PLUGIN_OVERVIEW.md`), `repository` metadata, `README.md` catalog coverage, and absence of dead inner `.github/` directories.
   - Pinned `gitleaks` full-history secret scan.

2. **[`packages-ci.yml`](../.github/workflows/packages-ci.yml)** (dynamic discovery matrix):
   - Calls `node scripts/check-repo.mjs --json` to discover all active packages under `plugins/*` and `harnesses/*/*`.
   - Filters to changed packages on PRs/pushes (or runs all packages when shared root files like `scripts/` or `packages/bb-ui/` change).
   - For each affected package, installs dependencies (if `package-lock.json` exists), runs `node scripts/run-packages.mjs --only <dir> --ci` (`typecheck`, `typecheck:strict`, `lint`, `lint:boundaries`, `lint:knip`, `check:tokens`, `test`), and audits runtime SPDX licenses via `node scripts/check-licenses.mjs --package <dir>`.
   - New packages automatically inherit CI coverage with **zero workflow edits**.
