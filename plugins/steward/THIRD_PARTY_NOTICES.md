# Third-Party Notices

`bb-plugin-steward` is licensed under the MIT License (see [`LICENSE`](./LICENSE)).
It bundles or depends on the following open-source packages:

## Runtime Dependencies

1. **`@dotcraft/avatar`** (`0.24.1`) — Apache License 2.0
   - Upstream project: **DotHarness/dotcraft** — <https://github.com/DotHarness/dotcraft>
   - Package source: `sdk/typescript/packages/avatar` in the DotHarness/dotcraft repository
   - Copyright: DotHarness/dotcraft contributors
   - Licensed under the Apache License, Version 2.0 (<https://www.apache.org/licenses/LICENSE-2.0>).
   - Used for deterministic, offline SVG micro-mecha Steward avatars and the Avatar Studio
     appearance catalog (`@dotcraft/avatar`, `@dotcraft/avatar/react`, and
     `@dotcraft/avatar/styles.css`). The package is lazy-loaded as a separate frontend chunk.

2. **`cron-parser`** (`^5.12.0`) — MIT License
   - Copyright (c) 2014-2023 Harri Siirak
   - Upstream project: <https://github.com/harrisiirak/cron-parser>
   - Used server-side to parse and validate recurring cron expressions for Steward routines.

## BB Platform & UI Primitives

- **`@get-bb/plugin-sdk`** — MIT License, part of [BB](https://getbb.app) (`get-bb/bb`).
- **`@bb-ui/*`** components are mirrored from BB's shared plugin UI registry (`get-bb/bb`)
  via `npm run sync:bb-ui` and remain under the upstream BB license.
- **Radix UI primitives** (`@radix-ui/react-*`) — MIT License, used through `@bb-ui/*`.
- **React / React DOM** — MIT License (provided by the BB host runtime).
