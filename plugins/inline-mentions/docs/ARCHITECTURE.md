# Inline Mentions — Architecture

## 1. Purpose and Scope

`inline-mentions` transforms BB's `.prompt-mention-pill` elements across thread messages, thread titles, compact banners, and TipTap/ProseMirror composers from heavy bordered capsules into theme-aware inline references with category-specific colors and icons.

Deliberately out of scope:
- Replacing BB's `experimental_composer` or Markdown renderer slots (leaving other composer plugins and Markdown extensions intact).
- Rewriting theme CSS files on disk (e.g., `chatgpt-skin`'s `theme.css`).

## 2. Classification Pipeline

BB attaches `data-prompt-mention-resource` JSON (and fallback `data-icon` / `title` / `data-prompt-mention-serialized-text`) on every `.prompt-mention-pill`:

1. `lib/classify.ts` maps resources into 13 editable color groups (`skill`, `thread`, `project`, `folder`, `pdf`, `file`, `code`, `config`, `image`, `archive`, `command`, `plugin`, `attachment`) and 40 fine-grained icon types (`ts`, `js`, `python`, `rust`, `go`, `java`, `swift`, `c-cpp`, `html`, `css`, `json`, `yaml`, `sql`, `shell`, `docker`, `git`, `lock`, `font`, `word`, `sheet`, `slide`, `markdown`, `text`, `pdf`, `svg`, `image`, `video`, `audio`, `archive`, `project`, `section`, `folder`, `skill`, `thread`, `command`, `command-plan`, `command-goal`, `plugin`, `attachment`, `code`).
2. `lib/classifier-runtime.ts` registers a `contentScripts` observer (`mention-classifier`) that stamps only attributes (`data-im-kind`, `data-im-icon`, `data-im-surface`, `data-im-has-custom-icon`, `data-im-interactive`) via a microtask-batched `MutationObserver`, never adding or removing child DOM nodes inside React or TipTap `NodeViewWrapper` trees.
3. On disposal / plugin disable, the observer disconnects and strips all `data-im-*` attributes cleanly.

## 3. Stylesheet Cascade & Icon Rendering

- `lib/css.ts` compiles one `<style id="bb-inline-mentions" data-plugin="inline-mentions">` sheet containing:
  - Light (`:root`) and Dark (`html.dark`) CSS custom properties (`--im-<category>`), or `var(--primary)` when `colorMode === "accent"`.
  - High-specificity surface selectors (`html body.bb-app-shell .prompt-mention-pill[data-im-surface="..."]`) that cleanly override `app.css`, `composer.css`, and `chatgpt-skin`'s `.bb-app-shell .prompt-mention-pill` rules, plus fallback attribute selectors (`[data-prompt-mention-resource*='...']`) so initial mounts do not flash uncolored.
  - Surface-safe layout isolation:
    - `timeline`: optionally enables true `display: inline` wrapping (`wrapTimelineLongMentions`).
    - `composer`: preserves `inline-flex` atomic layout for TipTap `NodeViewWrapper` cursor and `.prompt-mention-pill--selected` behavior while removing pill borders/excess height.
    - `title` & `compact`: preserves single-line flex truncation in `.bb-thread-title` and compact bars.
- Custom icons render via `::before` using monochrome CSS `mask-image` SVG data URIs (automatically tinted with `var(--im-color)`), plus a multi-color vector `PDF` badge (`--im-pdf-badge`) in `semantic` color mode. Pills carrying another plugin's custom `[data-plugin-icon-asset]` keep their own icon and only inherit the category tint.

## 4. Persistence & Sync

- `server/store.ts` persists one validated JSON config document (`config_v1`) in `inline_mentions_kv` (`key`, `value`, `updated_at`), backing up corrupt payloads under `config_v1__corrupt_<timestamp>`.
- `server/contract.ts` defines `getConfig`, `saveConfig`, and `resetConfig` RPCs, publishing changes on realtime channel `inline-mentions:config`.
- `app.tsx` injects the `localStorage` mirror (`bb-inline-mentions:config:v1`) synchronously before React mounts, while `components/InlineMentionsOverlay.tsx` synchronizes with the server and cleans up `#bb-inline-mentions` on unmount.
