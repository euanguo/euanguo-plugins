# Default Full Access (`bb-plugin-default-full-access`)

A lightweight BB helper plugin that automatically selects **Full Access** (`full`) on New Thread composers across all providers that support it, while keeping **Accept Edits** and **Approve for me** selectable.

## How it works

1. Registers a single `enabled` boolean setting (`Settings -> Installed plugins -> Default Full Access`, enabled by default).
2. Mounts a headless `experimental_appOverlay` that watches mounted composers via `useComposers()`.
3. When a `new-thread` composer starts in `auto` (**Approve for me**) for a provider whose `capabilities.permissionModes` includes `"full"`, it calls `composer.setSelection({ permissionMode: "full" })` once.
4. If you manually switch back to **Accept Edits** or **Approve for me**, it leaves your selection alone until you switch back to **Full Access** or toggle the plugin setting off and back on.

## Scope & limitations

- Applies to **New Thread** composers in BB Desktop and Web UI across all providers.
- Does not modify existing threads or CLI `bb thread spawn` / background agent spawns.

## Development

```sh
npm install
npm run check
npm test
npm run build
```

## Install locally

```sh
bb plugin install . --yes
```
