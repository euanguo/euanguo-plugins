# CSS Snippets — Architecture

## 1. What this plugin is

A theme-independent CSS injector for BB. The user keeps a list of named CSS
snippets, each with its own switch, and a single master switch. Nothing here
knows about palettes: the injected stylesheet applies whatever theme is active.

Deliberately out of scope:

- It does not contribute a theme, a palette, or code themes.
- It does not read or rewrite another plugin's managed theme files
  (`chatgpt-skin` owns `~/.bb/theme/ChatGPT-Studio/theme.css`; this plugin never
  touches it, which is exactly why it survives a skin save).
- It does not scope snippets per project or per theme. One list, one cascade.

## 2. Data model

```ts
interface CssSnippet {
  id: string;          // stable, server-assigned
  name: string;        // shown in the list and as the CSS comment header
  css: string;
  enabled: boolean;
  order: number;       // 0-based; array position is the source of truth
  createdAt: number;
  updatedAt: number;
}

interface CssSnippetsConfig {
  version: 1;
  enabled: boolean;    // master switch
  snippets: CssSnippet[];
  updatedAt: number;
}
```

`order` is derived, never trusted: `normalizeSnippets` renumbers from array
position, and `saveConfig` renumbers again on the server. Two sources of truth
for ordering would eventually disagree.

## 3. Storage

One JSON document in `css_snippets_kv` (`key`, `value`, `updated_at`).

A reorder touches every row, the list is small, and the whole document has to
move atomically — a normalized table would buy nothing and cost a transaction.
A payload that fails schema validation is copied to
`config_v1__corrupt_<timestamp>` before the plugin falls back to an empty
config, so a bad migration never silently destroys the user's CSS.

## 4. Injection pipeline

There are three entry points, in order of when they run:

1. **Module load** (`app.tsx`) — `applyConfigToDom(readCachedConfig())` reads the
   localStorage mirror and injects before React mounts, so a reload never
   flashes unstyled content.
2. **Overlay** (`components/SnippetsOverlay.tsx`) — an `experimental_appOverlay`
   component that renders `null`. It fetches the server config once, writes the
   mirror, applies the stylesheet, and re-fetches on the realtime channel. Its
   effect cleanup removes the `<style>`, so disabling or removing the plugin
   takes its CSS with it.
3. **Settings page** — applies edits optimistically on every keystroke, before
   the debounced save. The overlay is not involved, so typing never waits on an
   RPC round trip.

`applyConfigToDom` owns exactly one element, `<style id="bb-css-snippets"
data-plugin="css-snippets">`, and mutates `textContent` in place. Re-creating
the element would re-run every rule and cause a visible flash; comparing the
string first avoids needless style recalculations.

## 5. Save and sync

```
edit → commit(next)            optimistic: state + localStorage + <style>
     → debounce 500ms
     → rpc saveConfig({ enabled, snippets: drafts })
     → server renumbers, stamps timestamps, persists, publishes realtime
     → response adopted only if no newer edit landed while in flight
```

- Reorders, the master switch and deletes save immediately; text edits debounce.
- `latestRef.current !== next` after an await means the user kept typing, so the
  stale response is dropped instead of clobbering the newer draft.
- A dirty window ignores realtime fan-out from another window until its own save
  lands, so an open editor is never rewritten mid-sentence.
- Unmount flushes a pending edit.

## 6. Cascade semantics

`composeCss` sorts ascending by `order`, keeps `enabled` snippets with non-empty
CSS, and prefixes each with `/* <name> */`. Later snippets win — that is the
order the list shows, top to bottom. The name is escaped (`*/` → `* /`, newlines
→ spaces) so a snippet name can never terminate the comment and inject raw CSS
outside its own block.

Disabled snippets and a disabled master switch both produce `""`, which removes
the element rather than injecting an empty stylesheet.

## 7. Validation

Two layers, both advisory — an invalid snippet still saves, because half-written
CSS is a normal editing state:

- `checkCssBalance` (pure, tested): balanced braces and quotes, skipping comment
  and string contents. Reports the line number.
- `parseCssInBrowser`: `CSSStyleSheet.replaceSync`, which throws on rules the
  browser rejects outright. Silently dropped properties are not errors.

## 8. Limits

| Limit | Value | Why |
| --- | --- | --- |
| Snippets | 100 | Keeps the settings list and the composed stylesheet sane |
| One snippet | 64 KB | A runaway paste fails loudly instead of bloating every page |
| Total CSS | 256 KB | Same ceiling BB uses for its own custom CSS |
| Name | 60 chars | Fits one row |

## 9. Extension points

- **CLI**: `bb css-snippets list/add/enable/disable/remove` over the same store.
- **Agent tool**: let a thread add a snippet after diagnosing a layout problem.
- **Scopes**: per-project or per-theme lists, if global ever proves too blunt.

None of these require changing the storage shape: `enabled` + `order` already
express everything the UI needs.
