# Inline Mentions — Architecture

## 1. Purpose and Scope

`inline-mentions` transforms BB's `.prompt-mention-pill` elements across thread messages, thread titles, compact banners, and TipTap/ProseMirror composers from heavy bordered capsules into theme-aware inline references with category-specific colors and icons.

Deliberately out of scope:
- Replacing BB's `experimental_composer` or Markdown renderer slots (leaving other composer plugins and Markdown extensions intact).
- Rewriting theme CSS files on disk (e.g., `chatgpt-skin`'s `theme.css`).

## 2. Classification Pipeline

BB attaches `data-prompt-mention-resource` JSON (and fallback `data-icon` / `title` / `data-prompt-mention-serialized-text`) on every `.prompt-mention-pill`:

1. `lib/classify.ts` maps resources into 13 editable color groups (`skill`, `thread`, `project`, `folder`, `pdf`, `file`, `code`, `config`, `image`, `archive`, `command`, `plugin`, `attachment`) and 40 fine-grained icon types (`ts`, `js`, `python`, `rust`, `go`, `java`, `swift`, `c-cpp`, `html`, `css`, `json`, `yaml`, `sql`, `shell`, `docker`, `git`, `lock`, `font`, `word`, `sheet`, `slide`, `markdown`, `text`, `pdf`, `svg`, `image`, `video`, `audio`, `archive`, `project`, `section`, `folder`, `skill`, `thread`, `command`, `command-plan`, `command-goal`, `plugin`, `attachment`, `code`).
2. `lib/classifier-runtime.ts` registers a `contentScripts` observer (`mention-classifier`) using a two-tier `MutationObserver` architecture:
   - The root observer watches `childList`, `subtree`, and mention attributes (`data-prompt-mention-resource`, `data-prompt-mention-serialized-text`, `data-plugin-icon-asset`, `data-icon`, `role`, `title`) without `characterData` or `class` on `document.body`, short-circuits plain leaf nodes (`!node.firstElementChild`), and discovers pills via `getElementsByClassName("prompt-mention-pill")` plus a single-pass `inspectMentionAncestors` walk.
   - Scoped menu sub-observers attach dynamically only while `[class~="@container/mention-menu"]` popups are open (watching virtualized `characterData` and row attributes locally and disconnecting on close), locating `.sticky` group headers strictly so virtualized `div.absolute` rows never match preceding descriptions, classifying path rows (`Folder:` / `Workspace:` / `Thread storage:` / `Storage:` / `File:`) by prefix + `data-icon` (`Folder` vs `File`) via `classifyMentionMenuRowHints` (`data-im-menu-kind`, `data-im-menu-icon`, `data-im-menu-preserve-icon`), preserving both manifest `[data-plugin-icon-asset]` and component-registered (`app.experimental_icons.register`) `<span data-icon-root><svg/></span>` icons, and skipping `[data-im-preview-root]` previews.
   - Extracts safe CSS mask URLs (`toSafeCssMaskUrl` for `data-plugin-icon-asset`, `serializeSvgElementToMaskUrl` for direct monochrome `<svg>` or inner `<svg>` inside component-registered `[data-icon-root]` wrappers) when observing plugin-contributed rows under `"Skills"`, stores them in a bounded cache (`bb-inline-mentions:skill-icons:v1`, <= 200 entries, <= 8 KB each), and mirrors them onto matching `/skill` pills via `--im-custom-icon` (`restampMatchingSkillPills`).
3. On disposal / plugin disable, both the root observer and any active menu sub-observers disconnect and strip all `data-im-*`, `data-im-menu-*`, and `--im-custom-icon` overrides cleanly.

## 3. Stylesheet Cascade & Icon Rendering

- `lib/css.ts` compiles one `<style id="bb-inline-mentions" data-plugin="inline-mentions">` sheet (cached by effective config signature in `lib/runtime-dom.ts` via `lastAppliedKey` to skip duplicate boot writes) containing:
  - Compact Light (`:root`) and Dark (`html.dark`) color tokens (`--im-<category>`, `--im-sub-<icon>`), keeping all SVG mask/badge URLs off `:root` and scoped directly to active elements.
  - Lower-specificity `:where(...)` category fallback rules paired with higher-specificity `:is(body.bb-app-shell, [data-im-preview-root])` rules for exact `[data-im-icon]` / `[data-im-menu-icon]` shapes and surface presets (`inline`, `soft-tint`, `outline-tint`), sharing one unified visual rule whenever timeline and composer use the same preset.
  - Surface-safe layout isolation:
    - `timeline`: optionally enables true `display: inline` wrapping (`wrapTimelineLongMentions`), scoped strictly to `[data-im-surface="timeline"]` (and `[data-message-column]` descendants not marked as `title`/`compact`/`composer`), with text-span rules targeting `> span:not([data-icon-root]):not([data-plugin-icon-asset])` so wrapper spans for component-registered or manifest plugin icons keep explicit `inline-flex` / `inline-block` `1em` boxes.
    - `composer`: preserves `inline-flex` atomic layout for TipTap `NodeViewWrapper` cursor and `.prompt-mention-pill--selected` behavior while removing pill borders/excess height.
    - `title` & `compact`: `inspectMentionAncestors` detects `.bb-thread-title`, `[data-tab-pill]`, `[data-harbor-workspace-header]`, `[data-harbor-workspace-tabs]`, `[data-harbor-sidebar]`, `[data-harbor-inbox]`, `[data-sidebar-thread]`, `role="tab"|"menuitem"|"option"`, and truncating ancestor wrappers (`truncate`, `whitespace-nowrap`, `line-clamp-1`) as `title`, keeping `white-space: nowrap !important` while flattening `title` pills into inline flow (`display: inline`, compact horizontal padding, `transform: none` on `::before`) so parent `.truncate` ellipsis cleanly clips overflowing text/icons without painting `::before` over `...`.
- Custom icons render via `::before` using monochrome CSS `mask-image: var(--im-custom-icon, var(--im-icon))` SVG data URIs (automatically tinted with `var(--im-color)`), plus 9 multi-color vector badges (`pdf`, `word`, `sheet`, `slide`, `ts`, `js`, `python`, `rust`, `go`) in `semantic` color mode. Pills carrying another plugin's custom `[data-plugin-icon-asset]`, a component-registered `app.experimental_icons.register` wrapper (`<span data-icon-root><svg/></span>`), an `<img>`, or a non-native `data-icon` on a `plugin` mention keep their own icon (`data-im-has-custom-icon="true"`) and only inherit the category tint and `1em` inline box sizing; `@` / `/` popup menu rows share the exact same icon masks, badges, and palette tokens while preserving `data-im-menu-preserve-icon="true"` plugin icons with category tinting.

## 4. Persistence & Sync

- `server/store.ts` persists one validated JSON config document (`config_v1`) in `inline_mentions_kv` (`key`, `value`, `updated_at`), backing up corrupt payloads under `config_v1__corrupt_<timestamp>`.
- `server/contract.ts` defines `getConfig`, `saveConfig`, and `resetConfig` RPCs, publishing changes on realtime channel `inline-mentions:config`.
- `app.tsx` injects the `localStorage` mirror (`bb-inline-mentions:config:v1`) synchronously before React mounts, while `components/InlineMentionsOverlay.tsx` synchronizes with the server and cleans up `#bb-inline-mentions` on unmount.
