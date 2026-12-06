## What you get

Start every new BB thread in **Full Access** without losing the ability to switch to **Accept Edits** or **Approve for me**.

- **All supporting providers**: Watches New Thread composers for any provider whose `capabilities.permissionModes` includes `full` and switches an initial `auto` selection to `full` once ready.
- **All three modes stay intact**: Manually choosing **Accept Edits** or **Approve for me** keeps your selection for that composer and persists `Approve for me` across page reloads until you switch back to **Full Access** or toggle the plugin setting off and back on.
- **Zero sidebar clutter**: Runs as a headless overlay with no extra tabs, sidebar panels, or skills, and only modifies `new-thread` composers.

## Settings

Toggle **Enabled** under **Settings -> Installed plugins -> Default Full Access** to disable or re-arm automatic **Full Access** selection at any time.

## Requirements

Requires BB 0.51 or newer and Node.js 22+. Works locally inside BB Desktop and Web UI with no external service, account, or network requests. Uses BB's `experimental_appOverlay` slot and does not change existing threads or CLI `bb thread spawn` defaults.
