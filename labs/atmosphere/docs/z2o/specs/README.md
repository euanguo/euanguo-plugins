# Atmosphere Living Specs (`plugins/atmosphere/docs/z2o/specs/`)

One canonical Living Spec per capability, updated in place during Gate 4 vertical slice delivery (never stack dated `V2-PLAN.md` overlays).

Each Living Spec MUST contain:
1. `## Purpose & Primitives`
2. `## Behavior & Edge Cases`
3. `## Verification Contract` (Goal-Backward `must_haves`: Truths, Artifacts, Wiring, Applicable Adversarial Invariants)
4. `## Decision Log`

## Planned Gate 4 Vertical Slices (Post Gate 3 Human Sign-Off)

| Wave | Living Spec File | Capability Scope |
| :--- | :--- | :--- |
| Wave 1 | `pack-protocol-and-t3-import.md` | Full `bb-fx-pack-v1` share/export, T3 Code `ThemeFile v1` 3-tier importer (colors + whitelisted CSS + multi-layer native FX auto-routing) + `<themeRoot>/Atmosphere-Pack/` managed theme sync, `codex-theme-v1:` compatibility, remote HTTPS pack fetcher, and `bb atmosphere` CLI |
| Wave 1 | `backdrop-frost-and-frame.md` | Single-context WebGL2 backdrop presets (Aurora/Flow/Nebula), custom GLSL 6-uniform sandbox editor w/ preview-before-save, texture filters (Scanlines/Dither/Halftone), Somnus SVG scenes, progressive Frost Glass, Frame Sheen, and Agent lifecycle reactive rim (`idle`/`streaming`/`waiting`/`error`) |
| Wave 2 | `universal-ingestion-and-composer-particles.md` | Consumer-first upstream ingestion (GitHub blob->raw URL rewrite, raw BB/T3 `theme.css` importer, raw 3-dialect GLSL importer, `extraCss` tokenless CSS overlay), removal of hardcoded `pixelScene` widgets, generic `[data-promptbox-shell]` Canvas 2D particle engine (`snow`/`sakura`/`rain`/`firefly`/`embers`, rounded-edge accumulation, edge overlays, IME-safe caret impulse, scroll-up dim), and Studio Composer/Import controls |

> **Scope Trim (`2026-12-08`, Human Approved)**: Cut original Wave 3 (`pixel-micro-scenes-and-studio.md` hardcoded `snow-cabin`/`koi-ripples`/`stargazer` widgets) so Atmosphere focuses strictly on consuming existing T3 Code & BB visual ecosystems. Gate 4 finishes after Wave 2 and advances directly to Gate 5 live verification.
