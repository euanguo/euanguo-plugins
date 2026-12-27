# CSS Snippets — Architecture

## 1. What this plugin is

A theme-independent CSS injector for BB. It combines two ordered layers behind
one master switch:

1. **External snippet sources** — HTTPS URLs (direct JSON, GitHub `blob/`
   `.json`, or GitHub `tree/` directories) or absolute / `~/` paths on the BB
   server host (each snippet can inline `css` or reference a relative `.css`
   `file`).
2. **Local manual snippets** — edited directly in Settings and concatenated
   after external sources so personal overrides always win.

Nothing here knows about palettes: the injected stylesheet applies whatever
theme is active.

Deliberately out of scope:

- It does not contribute a theme, a palette, or code themes.
- It does not read or rewrite another plugin's managed theme files
  (`chatgpt-skin` owns `~/.bb/theme/ChatGPT-Studio/theme.css`; this plugin never
  touches it, which is exactly why it survives a skin save).
- It never writes back to external source files; per-snippet toggles live in
  `sourceOverrides` inside SQLite.

## 2. Data model

```ts
interface CssSnippetSource {
  id: string;
  path: string;        // absolute or ~/... path on the BB server host
  label: string;       // optional display name
  enabled: boolean;
  watch: boolean;      // debounced fs.watch
  order: number;       // 0-based; array position is the source of truth
  createdAt: number;
  updatedAt: number;
}

type CssSourceOverrides = Record<string, boolean>; // `${sourceId}::${snippetId}`

interface CssSnippetsConfig {
  version: 1;
  enabled: boolean;    // master switch
  snippets: CssSnippet[];
  sources?: CssSnippetSource[];
  sourceOverrides?: CssSourceOverrides;
  updatedAt: number;
}

interface CssSnippetsSnapshot {
  config: CssSnippetsConfig;
  sources: ResolvedCssSource[]; // loaded read-only from disk
  loadedAt: number;
}
```

External manifest format (compatible with JSON export):

```json
{
  "version": 1,
  "enabled": true,
  "snippets": [
    {
      "id": "optional-stable-id",
      "name": "Snippet name",
      "description": "Optional summary",
      "file": "./css/example.css",
      "enabled": true
    }
  ]
}
```

- Directory scans ignore unrelated `.json` files without a `snippets` array
  (such as `package.json` or `tsconfig.json`), skip `.git` / `node_modules` /
  `dist` / `.bb` / dotfiles, and block symlinks or relative `file` paths that
  escape the source root.
- Single-file sources resolve relative `file` entries against the manifest's
  parent directory and report invalid JSON or missing `snippets` explicitly.
- When `id` is omitted, a deterministic fallback id is derived from the relative
  manifest path and snippet name so local overrides survive reloads.

## 3. Storage & Sync

One JSON document in `css_snippets_kv` (`key`, `value`, `updated_at`). Legacy
v1 rows without `sources` / `sourceOverrides` normalize cleanly. A payload that
fails validation is backed up to `config_v1__corrupt_<timestamp>` before falling
back to defaults.

- `saveConfig` preserves `sources` / `sourceOverrides` when omitted.
- `saveSources` persists source paths + overrides, prunes overrides for removed
  sources, re-syncs file watchers, and publishes `CONFIG_CHANNEL`.
- `importConfig` preserves existing external sources when importing a legacy
  snippet-only JSON backup.
- `server/sources.ts` runs debounced `fs.watch` (300 ms) on enabled watched
  local sources, watching the parent directory for single-file sources so atomic
  editor saves keep firing. Changes publish `CONFIG_CHANNEL` only when the
  resolved SHA-256 fingerprint changes. Watchers close cleanly in `bb.onDispose`.
- `server/remote-sources.ts` validates HTTPS-only URLs with DNS + IP SSRF
  blocking (loopback, RFC1918, CGNAT, link-local, multicast, IPv4-mapped IPv6),
  follows at most 5 manual redirects (re-validating every hop), enforces
  same-origin prefix containment on relative `.css` `file` references, caps
  response streams (`512 KB` manifest / `64 KB` CSS, 10 s timeout), and stores
  last-known-good snapshots under `remote_cache_v1` in `css_snippets_kv`.
  `saveSources` prunes cache entries for deleted or repointed sources.

## 4. Injection pipeline

1. **Module load** (`app.tsx`) — `applySnapshotToDom(readCachedSnapshot())`
   reads the localStorage mirror (also accepting legacy `CssSnippetsConfig`
   payloads) and injects before React mounts.
2. **Overlay** (`components/SnippetsOverlay.tsx`) — fetches `getSnapshot`,
   updates the mirror and `<style id="bb-css-snippets">`, re-fetches on
   `CONFIG_CHANNEL`, and removes the `<style>` on unmount.
3. **Settings page** (`components/SnippetsSettings.tsx` +
   `components/SourcesSection.tsx`) — manages external sources, local override
   switches, host-owned `Markdown` fenced CSS syntax-highlighted read-only
   previews (`.bb-code-highlight`, zero worker latency or Shadow DOM collapse),
   copy-to-local, and manual snippet editing with a toggleable `Markdown`
   preview.

## 5. Cascade semantics

`composeCss(config, resolvedSources)` orders:

1. Enabled external sources ascending by `order` (skipping snippets with errors
   or disabled effectively via `sourceOverrides[key] ?? defaultEnabled`).
2. Enabled local snippets ascending by `order` (highest priority).

Disabled master switch or empty output removes `<style id="bb-css-snippets">`.

## 6. Limits

| Limit | Value | Why |
| --- | --- | --- |
| Local snippets | 100 | Keeps the settings list and composed stylesheet sane |
| External sources | 20 | Bounds filesystem watchers and scan work |
| JSON files / dir source | 30 | Caps directory scanning (depth <= 2) |
| Manifest file | 512 KB | Prevents huge accidental JSON parses |
| One snippet / `.css` file | 64 KB | Bounds individual entries |
| Total CSS (budget target) | 256 KB | Matches BB's own custom CSS ceiling |
| Name / label | 60 chars | Fits one row |
| Source path | 512 chars | Fits typical filesystem paths |
