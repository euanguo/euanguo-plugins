# Verification Ledger — Atmosphere (`plugins/atmosphere`, v0.1.0)

- **Archetype / Lifecycle**: `multi-archetype` (`interactive-app`, `cli-sdk-service`) / `standard` (`G1 -> G2 -> G3 -> G4 -> G5`)
- **Execution / Remediation Mode**: `single` + independent read-only Visual QA subagent / `ask` (human triage approved fixing all `1 P1 + 3 P2` findings)
- **Loaded Playbooks**: `zero-to-one/playbooks/interactive-app/ui-and-input-craft.md`, `zero-to-one/playbooks/web-app/defect-patterns.yaml`
- **Verified Findings Tally**: `4` confirmed (`1 P1`, `3 P2` — all `runtime_e5`; `0` `contract_e2_e4`; `1` `Dropped`)
- **Overall Gate 5 Verdict**: **`passed`** (`bb_web_desktop`: `passed`; `bb_mobile_coarse`: `passed`; `0 P0 / 0 P1 / 0 P2` open)

---

## Carrier × 6-Dimension Honesty Matrix

| Carrier | Build Mode | Launched | Wiring | Steady/Craft | Lifecycle | Security | Fault/Conc | Release Parity | Verdict |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `bb_web_desktop` (`1440×900`) | `release-artifact` (`bb plugin build` + live BB install) | Yes | verified | verified | verified | verified | verified | verified | **passed** |
| `bb_mobile_coarse` (`375×812`, CDP `pointer: coarse` + touch) | `release-artifact` (`bb plugin build` + live BB install) | Yes | verified | verified | verified | verified | verified | verified | **passed** |

---

## Attack-Surface Inventory Coverage (`L5`)

| Exposed Channel / Boundary | Status | Live Evidence |
| :--- | :---: | :--- |
| Live BB CLI (`bb atmosphere` 7 subcommands) | `tested` | 23/23 live probes passed on running BB host (`status`, `packs`, `apply` idempotency, `mute`, `export`, `conflicts`, real T3 JSON / BB `theme.css` / raw GLSL imports, and 7/7 security exit-code `3` refusals: `http://`, `file://`, `data:`, `javascript:`, `.%2e` traversal, bare `@import`, GLSL `sampler2D`) |
| Live BB HTTP RPC (`/api/v1/plugins/atmosphere/rpc/*`) | `tested` | Verified all 10 RPC methods live; loopback, `%2e.` GitHub traversal, remote CSS `url()`, `savePack` `uniform struct` bypass, removed `pixelScene` schema rejection, and built-in `aurora-glass` deletion all failed closed |
| Browser `contentScripts` + `AtmosphereAgentBridge` + `localStorage` + `keepalive` flush | `tested` | `data-atmosphere-active` & live `data-atmosphere-agent` (`streaming`) verified; `0` root style MutationObserver loops/sec; `40ms` mid-debounce reload persisted `custom-winter-snowfall` via `keepalive: true`; mute + reload left `0` residual DOM nodes |
| Managed Theme Filesystem (`<themeRoot>/Atmosphere-Pack/`) | `tested` | Atomic `tmp+rename` sync verified; sibling `<themeRoot>/ChatGPT-Studio/theme.css` verified byte-identical before & after full live test suite |
| Real Upstream Ecosystem Corpus (Zero-Mock) | `tested` | `308/308` real T3 `ThemeFile v1` themes (`227/227` CSS retained), `6/6` real upstream `theme.css` files (full dual BB theme + 5 tokenless CSS overlays), and `12/12` real BB Ambient / Glass GLSL shaders imported & validated cleanly |

---

## Confirmed Defects, Variant Sweeps & Revert-Proven Permanent Gates

| ID | Evidence | Severity | Root Cause & Variant Scope | Live Verification Flip | Permanent Structural Gate | Revert Proof |
| :--- | :---: | :---: | :--- | :--- | :--- | :--- |
| `G5-01` | `runtime_e5` | **P1** | Default shader `intensity` (`0.38`) × `87.8%` opaque canvas yielded `4.6%` visible aurora, and BB's 3 nested sidebar layers (`panel`/`sidebar`/`content`) stacked `var(--sidebar)` to `99.83%` opacity. Fixed single-layer frosted `[data-sidebar="sidebar"]` (`panel`/`content` transparent on desktop, restored opaque on mobile), calibrated desktop `showThrough`/palette depth, and verified desktop WCAG AA legibility. | `shot-4` (`FAIL`) -> `postfix-desktop-thread.jpg` (**PASS**: clearly visible warm-to-teal aurora + frosted sidebar + crisp snowfall & text) | Behavior regression assertions in `test/wave2-ingestion-and-particles.test.ts` locking perceptible desktop frost bounds, single-layer transparent sidebar panel/content CSS, and default shader intensity | **Verified**: re-seeding old `0.35` formula & sidebar fill turned `npm run test` RED (`exit 1`); restoring flipped back to `exit 0` (`23/23`) |
| `G5-02` | `runtime_e5` | **P2** | `variant={active ? "secondary" : "outline"}` inverted visual contrast on dark skins (`secondary` darker than `outline`), and collapsed `展开 4 层微调` used borderless `ghost`. Swept all 4 Studio components (`BackdropLayerTab`, `LayerControls`, `ComposerLayerTab`, `AtmosphereStudio`) to high-contrast `default` vs `outline`. | `shot-3` (`P2`) -> `postfix-desktop-studio.jpg` & `postfix-desktop-navpanel.jpg` (**PASS**: unmistakable bright active pills + framed collapsed toggle) | Unified variant convention across all Studio option groups (`100% @bb-ui/*`, `sync-bb-ui --check` 0 drift) | Verified via live Visual QA post-fix inspection |
| `G5-03` | `runtime_e5` | **P2** | On mobile `375×812` (`pointer: coarse`), `[data-promptbox-shell]` `box-shadow` rim glow rendered as flat-topped straight vertical edge bars around the composer dock during `streaming`. Suppressed composer rim `box-shadow`/`animation` and outer frame sheen inside `@media (max-width: 767.98px), (pointer: coarse)`. | `mobile-thread-v2.jpg` (`P2`) -> `postfix-mobile-thread-v2.jpg` (**PASS**: `shellBoxShadow: "none"`, clean rounded pills, zero edge bars) | Behavior regression assertion in `test/wave2-ingestion-and-particles.test.ts` locking mobile `[data-promptbox-shell]` `box-shadow: none !important` guard | Verified via `node:test` + live mobile Visual QA |
| `G5-04` | `runtime_e5` | **P2** | Wide BB `navPanel` stretched Studio across `1120px` leaving wide horizontal gaps, and built-in pack descriptions mixed English copy into Chinese Studio UI. Constrained Studio to `mx-auto w-full max-w-4xl` (`896px`) and localized all 5 built-in pack descriptions to concise Simplified Chinese. | `shot-1`/`shot-6` (`P2`) -> `postfix-desktop-studio.jpg` & `postfix-desktop-navpanel.jpg` (**PASS**: `896px` centered layout, zero `...` truncation) | Schema-validated localized `builtin-packs.ts` + live Visual QA check | Verified via live Visual QA post-fix inspection |

---

## Dropped Leads & Honest Host Limits

- **Dropped (`1`)**: An initial desktop probe (`deleteEscCancel`) reported a leftover imported pack in SQLite after clicking delete while `ImportPackPanel` was expanded. Independent E5 network trace (`POST /api/v1/plugins/atmosphere/rpc/deletePack -> HTTP 200`, `savedPacks: []`, `activePackId: "aurora-glass"`) proved the product code was clean and classified the initial lead as `harness_nondeterminism`.
- **Host Limit Note**: `bb_mobile_coarse` was verified live against the built BB server using real Chromium CDP `375×812`, `hasTouch: true`, and `Emulation.setEmulatedMedia(pointer: coarse)` (confirming BB's real `15px` coarse-pointer font enlargement, `4px/4px` symmetric `TabsList` centering, opaque anti-bleed `#0b0b0f`, and disabled backdrop/particles/rim). Physical mobile Safari/Chrome inertial scroll feel remains a quick human spot-check on device.
