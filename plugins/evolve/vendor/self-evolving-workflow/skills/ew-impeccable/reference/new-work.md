<!-- Modified for Self-Evolving Workflow. See UPSTREAM.md. -->

# Contracted New Visual Work

Use this playbook to build or extend a frontend surface inside an **approved visual contract** (`DESIGN.md`, `design-ref/MASTER.md`, `.impeccable/design.json`, and `PRODUCT.md`). Style invention, world rolling, and raster comp pipelines belong upstream to **`ew-prototype` (`frontend` track)** rather than `ew-impeccable`.

## 1. Verify Visual & Product Authority

Check `PRODUCT.md`, `DESIGN.md`, `design-ref/MASTER.md`, and existing CSS tokens/components:

- **Established `DESIGN.md` / `MASTER.md` (Standard Path)**: Inherit the approved palette, typography, spacing, radii, shadows, component specs, and mode (`Operate` / `Persuade` / `Read` / `Experience`) verbatim. Never re-roll styles or fall back to generic defaults.
- **No `DESIGN.md`, Coherent Code Exists**: Run [document.md](document.md) (Scan mode) or [extract.md](extract.md) to capture incumbent tokens first rather than inventing conflicting primitives.
- **Greenfield Surface with No `DESIGN.md` and No Approved Prototype**: Stop visual coding and invoke **`ew-prototype`** (`frontend` track) first so the user compares candidates (`?variant=` or token preview) and locks `DESIGN.md` + `PRODUCT.md` + `design-ref/MASTER.md` before `ew-impeccable` builds production UI.

## 2. Confirm Surface Purpose & Constraints

Ask concise clarifying questions ONLY for unresolved surface behavior not already answered by `PRODUCT.md`, `DESIGN.md`, or upstream artifacts:

- **Operate**: task workflow, key data states (empty/loading/error/overflow), keyboard shortcuts, constraints.
- **Persuade**: audience offer, primary action, real verifiable proof/assets (no fabricated claims or placeholder hype).
- **Read**: reader's primary question, document hierarchy, navigation wayfinding.
- **Experience**: focal artifact presentation and primary interaction flow.

## 3. Build to Contract + Craft Floor

1. Read [craft-floor.md](craft-floor.md) (and [operate.md](operate.md) for Operate/Read surfaces; [ios.md](ios.md) or [android.md](android.md) on native platforms) immediately before editing UI source.
2. Bind layout spacing, color tokens, radii, and type scales directly to CSS variables (`design-ref/tokens.css`) or `DESIGN.md` tokens; verify `contrast >= 4.5:1` and `prefers-reduced-motion` safety.
3. Build real interactive states (`default`, `hover`, `focus-visible`, `disabled`, `loading`, `empty`, `error`) with authentic domain data ranges.
4. Keep any development-only notes strictly out of shipped client bundles/DOM.

## 4. Verify, Review & Sync Documentation

1. Inspect rendered views across desktop and mobile/narrow breakpoints (`browser` subagent or dev preview), verifying layout, state transitions, zero console errors, and clean keyboard navigation.
2. On web projects without an active edit hook, run the mechanical detector once:
   ```bash
   node <impeccable-base>/scripts/impeccable.mjs detect --json [target]
   ```
   Resolve mechanical defects before shipping.
3. Spawn a fresh isolated finish reviewer (`impeccable-finish-reviewer` or [degraded/finish-reviewer.md](degraded/finish-reviewer.md), always joined/cancelled cleanly) comparing built screenshots + changed files against `DESIGN.md`, `PRODUCT.md`, and `craft-floor.md`. Apply ordered material fixes if `disposition: fix`.
4. If the build intentionally refined tokens or introduced reusable system components, run [document.md](document.md) (or `impeccable-documenter` / [degraded/documenter.md](degraded/documenter.md)) with user confirmation (`refresh` / `merge` / `overwrite`) so `DESIGN.md` and `.impeccable/design.json` remain accurate.
