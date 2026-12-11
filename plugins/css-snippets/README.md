# bb-plugin-css-snippets

Named CSS snippets for BB. Each snippet has a name, an enable switch and a
position in the cascade; one master switch turns the whole thing off.

## Layout

```
app.tsx                     frontend entry: overlay + settings section
server.ts                   backend entry: SQLite store + RPC
lib/
  types.ts                  shared shapes
  constants.ts              ids, channels, limits, new-snippet template
  snippets.ts               pure helpers: normalize, order, move, compose, validate
  runtime-dom.ts            <style> injection + localStorage mirror
server/
  contract.ts               zod RPC schema
  store.ts                  persistence with corrupt-payload backup
components/
  SnippetsOverlay.tsx       headless injector, renders null
  SnippetsSettings.tsx      the manager UI
test/snippets.test.ts       pure-function tests
docs/ARCHITECTURE.md        design notes and limits
```

## Develop

```sh
npm install
npm test          # node --test on lib/snippets.ts
npm run typecheck
npm run build     # bb plugin build
bb plugin install . --yes
bb plugin reload css-snippets
```

`bb-ui/` is a mirror of `packages/bb-ui`; regenerate it with
`node scripts/sync-bb-ui.mjs --sync-plugins` from the repository root after
changing `bb-ui.json`.

## The example snippet

The empty state offers a ready-made snippet that makes a user message as wide as
an agent reply:

```css
[data-message-column]:not([data-message-column="assistant"]) > .group\/message {
  margin-left: 0 !important;
  width: 100% !important;
  max-width: 100% !important;
  align-items: stretch !important;
}
```

It relies on BB's current message markup. If a BB release changes those class
names, edit the snippet — the plugin itself is unaffected.
