# ChatGPT Skin Selector Audit

## Baseline

- Local BB: `0.51.0`
- Upstream source: `get-bb/bb@20f9ae86a07e9ee9609d3dac93945f8e490a4def` (`2026-12-06`)
- Theme entry: `themes/chatgpt.css`
- Code themes: `themes/chatgpt-code-light.json`, `themes/chatgpt-code-dark.json`

A local `get-bb/bb` checkout is evidence for selector ownership. The plugin
build does not read from that checkout and has no runtime dependency on it.

## Selector Policy

Selectors are chosen in this order:

1. **Semantic BB token.** Prefer overriding `--token` variables so every BB
   surface and `@bb-ui/*` plugin mirror inherits the value automatically.
2. **Real source/Radix DOM hook.** Only match attributes actually emitted by
   BB or `@radix-ui/*` at runtime (`data-bb-portaled-overlay`,
   `data-radix-popper-content-wrapper`, `data-radix-menu-content`,
   `data-radix-menubar-content`, `data-persistent-drawer-content`,
   `data-promptbox`, `data-promptbox-shell`, `data-promptbox-submit-label`,
   `data-tab-pill`, `data-page-scroll-viewport`). Never invent phantom
   `data-radix-*-content` attributes.
3. **Single shell root.** BB renders `<body class="bb-app-shell">`
   (`apps/app/index.html`), so every portal appended to `document.body` is
   already a descendant of `.bb-app-shell`; avoid redundant dual-scoped rules.
4. **Independent class token & narrow exclusions.** Match independent class
   tokens with `[class~="..."]` and keep exclusions inside `:where(...)` so
   downstream component overrides keep predictable specificity.

## Source Map (`bb@20f9ae86a0`)

| Surface | Primary source | Selector contract |
| --- | --- | --- |
| Theme tokens & shadows | `apps/app/src/components/ui/theme.css` | `:root, .light, .dark`, `:root, .light`, `.dark` |
| Markdown code fences | `apps/app/src/components/ui/markdown-code-highlight.css` | `.bb-app-shell .bb-code-highlight`, `.dark .bb-app-shell .bb-code-highlight` (higher specificity than lazy-loaded `markdown-code-highlight.css`) |
| Diff / Monaco code theme | `packages/domain/src/code-theme.ts`, `plugins/monaco-editor/lib/monaco-theme.ts` | `tokenColors[].settings.foreground` + hex workbench `colors` |
| Portaled overlays & poppers | `packages/shared-ui/src/lib/portal-scope.ts` | `[data-radix-popper-content-wrapper]`, `[data-bb-portaled-overlay]` |
| Dropdown / Context / Menubar | `packages/shared-ui/src/components/ui/{dropdown-menu,context-menu,menubar}.tsx` | `[data-radix-menu-content]`, `[data-radix-menubar-content]`, `[role="menu"]` |
| Select / Popover / TimelineSelectionMenu | `packages/shared-ui/src/components/ui/{select,popover}.tsx`, `TimelineSelectionMenu.tsx` | `[data-radix-popper-content-wrapper] > :where(:not(...))`, `[role="listbox"]` |
| Hover card (BB & `@bb-ui`) | `packages/shared-ui/src/components/ui/hover-card.tsx` | `[data-radix-popper-content-wrapper] > :not([role]):not(:has(> [role="tooltip"]))` |
| Tooltip (BB & `@bb-ui`) | `packages/shared-ui/src/components/ui/tooltip.tsx` | `[data-radix-popper-content-wrapper] > :is([role="tooltip"], :has(> [role="tooltip"]))` |
| Centered Dialog / AlertDialog | `packages/shared-ui/src/components/ui/{dialog,alert-dialog}.tsx` | `[data-bb-portaled-overlay][role="dialog"]:where(:not(...))`, `[role="alertdialog"]` |
| Edge Sheets | `packages/shared-ui/src/components/ui/sheet.tsx` | `[data-bb-portaled-overlay][role="dialog"]:is([class~="inset-y-0"], [class~="inset-x-0"]):not([data-testid="secondary-panel-shelf"])` |
| Excluded full-bleed dialogs | `image-lightbox.tsx`, `CompactSecondaryPanelShelf.tsx` | Explicitly excluded via `:not([class~="inset-0"]):not([data-testid="secondary-panel-shelf"])` |
| Responsive drawer | `packages/shared-ui/src/components/ui/responsive-overlay.tsx`, `drawer.tsx` | `[data-persistent-drawer-content]`, `[data-vaul-drawer-direction="bottom"]`, `[data-persistent-drawer-handle]` |
| Navigation menu | `packages/shared-ui/src/components/ui/navigation-menu.tsx` | `[class~="origin-top-center"][class~="bg-popover"]` |
| Tab pill | `apps/app/src/components/ui/tab-pill.tsx` | `[data-tab-pill]`, `[data-tab-pill-close]` |
| Composer & New Thread footer | `plugins/composer/src/PromptBoxInternal.tsx`, `NewThreadPromptBox.tsx` | `[data-promptbox]`, `[data-promptbox-shell]`, `[data-promptbox-submit-action]`, `[data-promptbox-submit-label]`, `[data-promptbox-send-menu]` |
| Prompt stack / queued / inline edit | `PromptStackCard.tsx`, `QueuedMessagesList.tsx`, `InlineMessageEditorFrame.tsx` | `[data-promptbox-shell] :is(.rounded-lg.border.border-border.bg-surface-raised-solid, .rounded-xl.bg-surface-raised-solid.shadow-lift)` + scoped `--surface-raised-solid` sync for action docks & `OverflowFade` |
| Follow-up footer | `apps/app/src/components/promptbox/FollowUpPromptBox.tsx`, `apps/app/src/app.css` | `[data-follow-up-composer-footer]` + compact `@container` collapse guard |
| Command palette & cmdk | `apps/app/src/components/commands/*`, `packages/shared-ui/src/components/ui/command.tsx` | `[data-testid="command-palette"]`, `[data-palette-input-band]`, `[data-palette-results-clip]`, `[cmdk-root]` |
| Mention/slash menu & plugin composer popups | `plugins/composer/src/ComposerPopupHost.tsx`, `MentionMenu.tsx`, `PluginComposerPopup.tsx` | `[data-promptbox-typeahead-menu] > [class~="@container/mention-menu"]` + `[data-promptbox-typeahead-menu] > :has(> [data-bb-plugin-root])` + mobile drawer `[data-persistent-drawer-content] [data-promptbox-typeahead-menu] > *` reset + `[data-persistent-drawer-content][class~="p-0"]` safe-area restoration |
| Inline composer mention pills | `apps/app/src/components/promptbox/...`, `MentionPill.tsx` | `.bb-app-shell .prompt-mention-pill`, `.prompt-mention-pill--selected`, `> :is([data-icon-root], svg)` |
| Resource browse card | `packages/shared-ui/src/components/ui/resource/collection.tsx` | Card class tokens + direct inset overlay button |
| App toast | `apps/app/src/components/ui/app-toast.tsx` | `[data-sonner-toast].bb-app-toast > div` |
| Conversation scroll | `apps/app/src/components/ui/bottom-anchored-scroll-body.tsx` | `[data-page-scroll-viewport].thread-scrollbar` |

## Audit & Refactor Fixes (`bb@20f9ae86a0`)

### P0 Fixes
- **Code theme TextMate schema**: Migrated `chatgpt-code-{light,dark}.json` from invalid `{ fg, scope }` entries to standard `{ scope, settings: { foreground } }` plus full workbench colors so `@pierre/diffs` / Shiki syntax highlighting renders properly and `plugins/monaco-editor` no longer throws on `rule.settings.foreground`.
- **Native BB Tooltip matching**: Matched both `@radix-ui/react-tooltip` DOM shapes (`> [role="tooltip"]` for string/ariaLabel tooltips and direct `[role="tooltip"]` for JSX tooltips), fixing native BB tooltips that previously stayed bright blue `bg-primary`.
- **Protected full-bleed `role="dialog"` surfaces**: Excluded `ImageLightbox` (`inset-0`), `CompactSecondaryPanelShelf` (`data-testid="secondary-panel-shelf"`), and edge `SheetContent` (`inset-y-0` / `inset-x-0`) from the 20px frosted floating dialog rule, and replaced the dead `[data-radix-dialog-content]` sheet override with real `[role="dialog"]` hooks.
- **Labeled composer submit pills**: Restricted the 28×28 square submit width/padding lock to `:not(:has([data-promptbox-submit-label]))` so Handoff (`New thread`) and Bulk Reply (`Send to N`) keep readable pill width.
- **Compact follow-up footer collapse**: Added the `@container follow-up-composer style(--follow-up-composer-container-compact: true)` guard so narrow/short split panes collapse `[data-follow-up-composer-footer]` to `0` instead of leaving a 28px empty strip.

### Coverage Additions
- Declared `--font-sans`, `--font-mono`, `--font-terminal`, and `--radius` on `:root, .light, .dark` so nested `.dark` containers (e.g. Theme Preview) never revert to BB's `.dark` Inter/8px re-declarations, while deriving `--ring` symmetrically per mode for WCAG 1.4.11 focus-ring contrast against light `--sidebar` and dark `--canvas`.
- Replaced BB's brutalist 2px hard-offset `--shadow-2xs`..`--shadow-2xl` and `--shadow-lift` tokens with ChatGPT's diffused shadows across both modes.
- Added `.bb-app-shell .bb-code-highlight` / `.dark .bb-app-shell .bb-code-highlight` (and nested `.light`/`.dark` variants) `--sh-*` overrides for fenced Markdown code blocks in chat messages so specificity beats BB's lazy-loaded `markdown-code-highlight.css`.
- Covered native `HoverCardContent` (15px rich-card radius), `TimelineSelectionMenu`, `MenubarContent`, `NavigationMenuViewport`, `QueuedMessagesList` / `LazyQueuedMessagesList` / `InlineMessageEditorFrame` (`rounded-xl`), command palette async loading placeholders (`LazyCommandPaletteBody`, `ThreadSearchPalettePlaceholder`), and `[data-persistent-drawer-handle]` opaque top strips.
- Aligned symmetric status text tokens across both modes: light `--success-foreground` (`#1e7e45`, >= 4.7:1 AA), light `--warning-text` (`#b84a14`, >= 5.0:1 AA), dark `--success-foreground` (`var(--success)` = `#40c977`, >= 9.4:1 AAA), and dark `--warning-text` (`#ff8549`, >= 6.5:1 AA) so neither mode bleeds into the other in root or nested previews.

### Redundancy & Dead-Code Cleanup
- Removed all 45 phantom `data-radix-*-content` references (`dropdown-menu`, `context-menu`, `select`, `popover`, `hover-card`, `dialog`, `alert-dialog`, `tooltip`) that neither `@radix-ui/*` nor BB emits.
- Removed 4 dead BB/Nest rules: obsolete Markdown right-panel scroll hack (`FilePreview.tsx` natively sets `overflow-y-auto`), obsolete `[data-testid="app-window-title-bar"] > div` transform reset (`titleBarHeight = 2 * centerY`), dead `[cmdk-root] [class~="rounded-{t,b}-[inherit]"]`, and deprecated Nest `.w-72.rounded-lg` hover card.
- Removed the Nest-era menu `:hover` override that conflicted with BB's `MenuHoverProvider` single-highlight behavior.
- Moved New Thread footer chip hooks from `[data-promptbox]` to `[data-promptbox-shell]` so they match controls inside `[data-new-thread-footer]`.
- Collapsed 29 redundant `.bb-app-shell` + `[data-bb-portaled-overlay]` descendant duplicates, 11 identical token aliases already derived by BB's `theme.css`, redundant `button.rounded-{l,r}-none` duplicates, redundant switch `background-color: var(--muted)`, and split `[data-promptbox]` blocks (`91.6 KB` -> `43.9 KB`, `-52.1%`).

## Intentional Limits

- Light `--warning-text` uses `#b84a14` (a darkened shade of ChatGPT's `#ff8549`) so warning text clears WCAG AA on `#f6f6f6` / `#ffffff` while keeping Light and Dark custom-property sets strictly symmetric.
- `[data-bb-icon-button]` remains for Harbor sidebar icon affordances, and `[aria-label="Enhance prompt"]` / `[aria-label^="Skills"]` remain for composer toolbar integration.

## Verification

```sh
cd plugins/chatgpt-skin
npm run check:tokens
npm run typecheck
npm test
npm run audit:source -- /path/to/get-bb/bb
npm run build
bb plugin reload chatgpt-skin
```
