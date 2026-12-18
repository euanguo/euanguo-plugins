# Adding New Packages & Extensions

Follow this guide whenever adding a new BB plugin, harness extension, or future host integration to `euanguo/euanguo-plugins`.

---

## 1. Pick the Right Location

| Type | Path | Manifest / Registry |
| --- | --- | --- |
| BB Plugin (Active) | `plugins/<id>/` | Register alphabetically in `.bb/plugins.json` |
| Hermes Desktop Plugin | `harnesses/hermes/<id>/` | `plugin.yaml` + `desktop/plugin.js` + `desktop/LICENSE` |
| Pi Agent Extension | `harnesses/pi/<id>/` | `package.json` with `"pi": { "extensions": [...] }` |
| WIP Experiment / Lab | `labs/<id>/` | Excluded from `.bb/plugins.json` & blocking CI; graduate to `plugins/` or `harnesses/` once ready |
| New Non-BB Host | `harnesses/<host>/<id>/` | Add host conventions to `scripts/check-repo.mjs` if needed |

---

## 2. Scaffold from Template

Use the built-in zero-dependency scaffolder:

```sh
# BB plugin
npm run scaffold -- bb my-plugin

# Pi extension
npm run scaffold -- pi pi-my-guard

# Hermes Desktop plugin
npm run scaffold -- hermes hermes-my-theme

# WIP experiment / prototype (stays outside .bb/plugins.json)
npm run scaffold -- lab my-experiment
```

The scaffolder generates a compliant directory with `package.json`, `LICENSE`, `README.md`, tests, and standard `repository` metadata pointing to `euanguo/euanguo-plugins`.

---

## 3. Standard Package Contract

Every package checked into `plugins/*` or `harnesses/*/*` must satisfy `node scripts/check-repo.mjs`:

1. **Metadata**:
   - `package.json` defines `repository.url` (`https://github.com/euanguo/euanguo-plugins.git`), exact `repository.directory`, `homepage`, and `bugs`.
   - `package.json` defines `scripts.test` and `scripts.check` (plus `scripts.typecheck` for TypeScript packages).
   - Runtime dependencies use permissive SPDX licenses (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `0BSD`, `CC0-1.0`).
2. **Documentation & Licensing**:
   - `README.md` and `LICENSE` (`desktop/LICENSE` for Hermes).
   - For BB plugins: `PLUGIN_OVERVIEW.md` and `bb.branding.icon` SVG asset.
   - Add the new package to root [`README.md`](../README.md) (catalog table + install snippet).
3. **BB Shared UI (`@bb-ui/*`)** (for BB plugins with UI):
   - **Base-component-first rule**: Always inspect [`packages/bb-ui/src/components/ui/`](../packages/bb-ui/src/components/ui/) first and subscribe to every applicable BB primitive in `bb-ui.json` (controls, `dialog` / `confirm-delete-dialog`, `settings-section` rows, `empty-state`, `skeleton`, `pill` / `badge`, `tabs`, `tooltip`, `dropdown-menu`, `collapsible`, `overflow-fade`, etc.), then run `npm run sync:bb-ui`.
   - **No parallel controls or size overrides**: Do not hand-write custom buttons, inputs, selects, modals/drawers, or settings rows, and do not override `@bb-ui/*` native heights, typography, or touch targets with custom CSS or ad-hoc `h-*` / `text-xs` classes — use native `size`/`variant` props and `@bb-ui/coarse-pointer-sizing` helpers instead.
   - Never hand-edit mirrored files under `bb-ui/`.
4. **Agent Tools, Mentions & `SKILL.md` (ACI)** (for packages exposing agent tools or skills):
   - Follow [`docs/AGENT_TOOL_DESIGN.md`](AGENT_TOOL_DESIGN.md) from Day 1: 3–5 task-level strongly-typed tools per thread role (no CRUD sprawl, no untyped mega-dispatcher), strict JSON Schema inputs + compact plain-text/TOON outputs (`format: "concise" | "detailed"`), server-side filtering (`sections`/`query`/`limit`), spill-to-file handles for `> 4 KB` payloads (never mid-JSON truncation), implicit thread/project context binding, Poka-Yoke omission of UI-only actions, plain-text self-correcting errors, and a lean `SKILL.md` (`<= 60` lines).
5. **No inner `.github/`**:
   - Do not create `.github/` inside a package directory; root [`.github/workflows/packages-ci.yml`](../.github/workflows/packages-ci.yml) automatically picks up your package.

---

## 4. Verify Before Committing

```sh
# Inside your new package directory
npm install          # skip for zero-dependency packages
npm run check

# From repository root
npm run check        # sanitization + bb-ui parity + repo governance + runtime licenses
npm run check:changed
```
