# Atmosphere (`plugins/atmosphere`) — Protocol, Importer & CLI DX Contract (`DX-SPEC`)

> Canonical Gate 2 secondary contract (`archetype: multi-archetype`, secondary `cli-sdk-service`).
> Companion UI/UX contract: [`DESIGN.md`](./DESIGN.md).

---

## 1. Mental Model & Surface Grammar

Atmosphere exposes three clean, deterministic interfaces sharing one canonical Zod schema (`lib/domain/pack-schema.ts`):

1. **Declarative Pack Protocol (`bb-fx-pack-v1`)** — JSON file or `atmosphere-pack-v1:<base64url-json>` share string.
2. **External Theme Importers** — Pure adapters converting T3 Code `ThemeFile v1` (61 color roles + optional `variants` + `css`) and `codex-theme-v1:` strings into `bb-fx-pack-v1` with explicit diagnostics.
3. **BB CLI (`bb atmosphere <noun-verb>`)** — Scriptable control for users and agents (`status`, `packs`, `apply`, `mute`, `import`, `export`, `conflicts`).

### 1.1 `bb-fx-pack-v1` Canonical Schema Shape

```json
{
  "schemaVersion": 1,
  "id": "winter-snowfall",
  "name": "Winter Snowfall",
  "author": "atmosphere-builtin",
  "description": "Winter particle preset with rounded-edge surface accumulation, frost corner overlay, and caret interaction.",
  "tokens": null,
  "layers": {
    "backdrop": {
      "kind": "shader",
      "dialect": "atmosphere",
      "preset": "aurora",
      "customGlsl": null,
      "intensity": 0.42,
      "speed": 0.55,
      "tintMode": "theme-auto",
      "customColors": null
    },
    "frost": {
      "enabled": true,
      "showThrough": 0.35,
      "canvasOpacity": 0.88,
      "sidebarOpacity": 0.88,
      "composerOpacity": 0.90,
      "popoverOpacity": 0.94,
      "blurPx": 12
    },
    "frame": {
      "sheen": { "enabled": true, "motion": "slow", "intensity": "subtle" },
      "agentRim": { "enabled": true, "opacity": 0.75, "reactiveStates": ["streaming", "waiting", "error"] }
    },
    "composerFx": {
      "kind": "particles",
      "preset": "snow",
      "density": "gentle",
      "surfaceAccumulation": true,
      "edgeOverlay": "frost",
      "caretInteraction": "normal"
    }
  },
  "motionPolicy": {
    "fpsCap": 30,
    "pauseWhenHidden": true,
    "reducedMotion": "static",
    "mobileDegrade": true
  }
}
```

- **Default Out-of-Box Pack**: `aurora-glass` (neutral theme-adaptive aurora shader + subtle frost + Agent-reactive frame rim, `composerFx: { kind: "none" }`). Seasonal/stylized packs (`winter-snowfall`, `sakura-breeze`, `cyber-terminal`, `clean-off`) and imported T3 themes sit as peer presets on top of the same generic runtime.

- **Slot Exclusivity Invariant**:
  - `layers.backdrop.kind`: `"none" | "shader" | "gradient" | "image" | "svg" | "texture"` (strictly discriminated union — only one active; covers WebGL2 shaders, multi-stop gradients, data-URI/managed wallpaper images, inline SVG scenes, and texture filters).
  - `layers.composerFx.kind`: `"none" | "particles" | "pixelScene"` (strictly discriminated union — only one active).
  - `tokens`: `null` (inherit active BB theme live via `P1`) OR `{ mode: "dual" | "fixed-dark" | "fixed-light", light: PaletteSpec, dark: PaletteSpec, translatedCss?: string }` (materialized into `<themeRoot>/Atmosphere-Pack/` only when user activates a token-carrying pack).

### 1.2 Multi-Dialect GLSL Fragment Shader Sandbox Contract

Custom `layers.backdrop.customGlsl` (max `32 KiB`, auto-wrapped into WebGL2 `#version 300 es`) natively accepts **3 community shader dialects** with unified uniform injection:
1. **Atmosphere Canonical (`void main()`)**: `u_time`, `u_resolution`, `u_accent`, `u_surface`, `u_dark`, `u_agentState` (`x`: streaming, `y`: waiting, `z`: finishRipple, `w`: errorRipple).
2. **Shadertoy / BB Glass (`void mainImage(out vec4, in vec2)`)**: `iResolution`, `iTime`, `iMouse`, `uColorA`, `uColorB`, `uColorC`, `uRes`, `uTime`, `uC0..uC2`, `uBase`.
3. **BB Ambient (`vec3 scene(vec2 uv, vec2 p)`)**: `u_palette[4]`, `u_canvas`, `u_ink`, `u_dark`, `u_agentCount`, `u_agents[16]`, `u_rippleCount`, `u_ripples[12]`, `u_activity`, `u_pointer`, `p_<param>` plus built-in `hash21`/`noise`/`fbm`/`pal`/`ramp`/`toP` helpers.

Rejected fail-closed: `#include`, external `sampler2D`/`samplerCube`/`sampler3D`, undeclared non-allowlisted uniforms, or `> 32 KiB` source.

### 1.3 T3 Code `ThemeFile v1` Three-Tier Importer Contract

| Tier | Input Component | Deterministic Behavior | Diagnostic Output Field |
| :--- | :--- | :--- | :--- |
| **Tier 1 (Direct & Derived)** | `colors` (up to 61 `THEME_COLOR_ROLES`), optional `id` (slugified from `name` when omitted), top-level `canvas`/`accent` seeds, `variants`, `collection`, `syntax` | Convert all CSS Color 4 formats (`hex`, `rgb`, `hsl`, `oklch`, `oklab`, `display-p3`) via `culori/fn` to sRGB Hex; fall back to `canvas`/`accent` seeds when `colors` is sparse; map onto BB tokens + Pierre Light/Dark code themes; enforce WCAG AA `>= 4.5:1` foreground repair. | `colorsMapped: number`, `contrastAdjustments: string[]` |
| **Tier 2 (Lexical + Rule-Level CSS)** | Full `css` up to `100 KiB` (matching T3 `THEME_CSS_MAX_LENGTH`) | Run T3-compatible lexical CSS scanner (skips string interiors so encoded SVG `url(%23id)` and `data:image/avif` are preserved while blocking external `url()`, `@import`, `image-set()`, `src()`, and escaped `\75rl(`); translate all 30 official `THEME_CSS_HOOKS` per rule-block to verified BB host hooks; auto-prepend `:root { --app-theme-*: var(--...); }` bridge when referenced. | `cssRulesTranslated: number`, `externalUrlsBlocked: number` |
| **Tier 3 (Per-Selector Drop & Native FX Routing)** | Unmapped T3-only layout selectors (`[data-composer-shoulder-tab]`, `[data-composer-banner-surface]`, `[data-model-picker-*]`) | Drop **only** the unmapped selector(s) while keeping all valid rules/keyframes/variables intact; detect multi-layer FX signatures (`frame:agentRim`, `frost:glass`, `backdrop:texture/scanlines`, `backdrop:svg/custom`, `backdrop:image`, `composerFx:particles/*`) and auto-wire native slots. | `unsupportedSelectorsSkipped: string[]`, `nativeFxSuggested: string[]` |

---

## 2. Input/Output, CLI Grammar & Structured Error Contract

### CLI Commands (`bb atmosphere ...`)
- `bb atmosphere status [--json]` — Active pack, muted state, detected BB theme, detected conflicting plugins, runtime policy.
- `bb atmosphere packs [--json]` — List built-in and saved packs.
- `bb atmosphere apply <pack-id> [--json]` — Activate a pack immediately (syncs via SQLite + realtime).
- `bb atmosphere mute <on|off|toggle> [--json]` — Master visual kill-switch without losing current pack selection.
- `bb atmosphere import <file-or-url-or-share-code> [--name <label>] [--apply] [--json]` — Parse/validate `bb-fx-pack-v1`, T3 `ThemeFile v1`, or `codex-theme-v1:`; return 3-tier diagnostics.
- `bb atmosphere export <pack-id> [--format json|share] [--json]` — Emit portable JSON or `atmosphere-pack-v1:` share string.
- `bb atmosphere conflicts [--json]` — Report installed & enabled overlapping visual plugins with slot-level conflict mapping.

### Streams, Exit Codes & Structured Errors
- **`stdout`**: Strictly machine-readable JSON when `--json` is passed (zero log noise on `stdout`).
- **`stderr`**: Concise human diagnostics or structured error JSON `{ "code": string, "message": string, "hint": string }`.
- **Deterministic Exit Codes**:
  - `0` — Success (idempotent: applying an already-active pack or muting when already muted returns `0` with `changed: false`).
  - `2` — Invalid input, schema validation failure, or unsupported format (`E_PACK_SCHEMA_INVALID`, `E_T3_PARSE_FAILED`).
  - `3` — Policy / security refusal (`E_CSS_EXTERNAL_URL_BLOCKED`, `E_FETCH_HOST_SCHEME_FORBIDDEN`, `E_PACK_SIZE_EXCEEDED`, `E_GLSL_UNIFORM_VIOLATION`).
  - `4` — Transient network / timeout failure on remote URL import (`E_REMOTE_FETCH_TIMEOUT`).
  - `1` — Unexpected internal fault.

---

## 3. Golden Transcripts (Authored Before Implementation)

### Transcript 1 — Zero-Config Status & Pack Switch
```sh
$ bb atmosphere status --json
{"activePackId":"aurora-glass","muted":false,"detectedTheme":{"id":"plugin:chatgpt-skin:chatgpt","variant":"dark","accent":"#339cff"},"conflicts":[],"motionPolicy":{"fpsCap":30,"mobileDegrade":true}}

$ bb atmosphere apply sakura-breeze --json
{"ok":true,"activePackId":"sakura-breeze","changed":true}
```

### Transcript 2 — Importing a T3 Code `ThemeFile v1` JSON with 3-Tier Diagnostics
```sh
$ bb atmosphere import ./antigravity-winter.json --json
{"ok":true,"packId":"t3-antigravity-winter","format":"t3-theme-v1","diagnostics":{"colorsMapped":61,"contrastAdjustments":[],"cssRulesTranslated":0,"externalUrlsBlocked":0,"unsupportedSelectorsSkipped":["[data-composer-shoulder-tab]","[data-composer-banner-surface=\"attached\"]"],"nativeFxSuggested":["composerFx:particles/snow"]}}
```

### Transcript 3 — Security Refusal on External Network Fetch Inside CSS
```sh
$ bb atmosphere import ./evil-theme.json --json
# stderr:
{"code":"E_CSS_EXTERNAL_URL_BLOCKED","message":"Imported CSS contains external url() fetch to https://tracker.example/x.png","hint":"Remove external url()/@import references or embed assets as inline data: URLs."}
# exit code: 3
```

### Transcript 4 — Conflict Detection Against Existing BB Visual Plugins
```sh
$ bb atmosphere conflicts --json
{"conflicts":[{"pluginId":"calm","pluginName":"Calm","slot":"composerFx","severity":"warn","recommendation":"Pause Atmosphere composerFx slot or disable Calm to avoid prompt-box overlap."}]}
```

### Transcript 5 — Portable Round-Trip Share String
```sh
$ bb atmosphere export aurora-glass --format share
atmosphere-pack-v1:eyJzY2hlbWFWZXJzaW9uIjoxLCJpZCI6ImF1cm9yYS1nbGFzcyI...
```

---

## 4. Compatibility, Precedence & Versioning Policy

- **Effective Runtime Precedence** (highest to lowest):
  1. System hard safety floor (`prefers-reduced-motion: reduce`, `document.hidden`, coarse-pointer `<= 767px` mobile degradation)
  2. Master Quick Mute switch (`muted === true` → all active FX slots paused with 0 RAF ticks)
  3. Per-slot Conflict Yield override (when user clicks "Pause conflicting slot")
  4. Active Pack's layer configuration (`layers.*`)
  5. Active BB Theme computed tokens (`P1` Theme Token Bridge)
- **Versioning**: `schemaVersion: 1` strictly validated at every boundary (`server/contract.ts`, CLI, localStorage hydration). Under 0-to-1 (`users == 0`), internal schema evolutions update all callers and delete old versions cleanly without legacy shims; once `v1.0` ships publicly, additive optional fields keep `schemaVersion: 1` and breaking renames bump to `schemaVersion: 2` with explicit migration tests.
