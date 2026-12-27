# bb-plugin-css-snippets

Named CSS snippets and external JSON/`.css` snippet sources for BB. Each
snippet has a name, an enable switch and a position in the cascade; one master
switch turns the whole thing off.

## Layout

```
app.tsx                     frontend entry: overlay + settings section
server.ts                   backend entry: SQLite store, source loader, watchers, RPC
lib/
  types.ts                  shared shapes (local snippets, sources, snapshots)
  constants.ts              ids, channels, limits, new-snippet template
  snippets.ts               pure helpers: normalize, order, move, compose, validate
  runtime-dom.ts            <style> injection + localStorage snapshot mirror
server/
  contract.ts               zod RPC schema
  store.ts                  persistence with corrupt-payload backup
  sources.ts                path expansion, manifest scanning, .css loader, fs.watch
components/
  SnippetsOverlay.tsx       headless injector, renders null
  SourcesSection.tsx        external source paths, overrides, preview, copy-to-local
  SnippetsSettings.tsx      manager UI
test/
  snippets.test.ts          pure-function tests
  sources.test.ts           filesystem loader, safety, store preservation & repo pack tests
docs/ARCHITECTURE.md        design notes and limits
```

## External source manifest format

A source may be a remote HTTPS URL (`https://github.com/<owner>/<repo>/tree/<ref>/<dir>`,
`https://github.com/<owner>/<repo>/blob/<ref>/<path>.json`, or any direct HTTPS
`.json` URL) or a local path (absolute or `~/...` on the BB server host)
pointing to a single `.json` manifest or a directory containing manifests
(scanned up to depth 2; unrelated JSON files without a `snippets` array are
ignored). Remote HTTPS fetches enforce SSRF checks and cache the last successful
snapshot in SQLite for offline resilience.

```json
{
  "version": 1,
  "enabled": true,
  "snippets": [
    {
      "id": "optional-stable-id",
      "name": "Snippet name",
      "description": "Optional description",
      "file": "./css/example.css",
      "enabled": true
    }
  ]
}
```

Inline `css` strings continue to work alongside `file` references.

## Develop

```sh
npm install
npm test
npm run typecheck
npm run build
bb plugin install . --yes
bb plugin reload css-snippets
```

`bb-ui/` is a mirror of `packages/bb-ui`; regenerate it with
`node scripts/sync-bb-ui.mjs --sync-plugins` from the repository root after
changing `bb-ui.json`.
