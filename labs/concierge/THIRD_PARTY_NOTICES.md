# Third-Party Notices

## Upstream Architectural Foundations

`bb-plugin-concierge` is a clean-room implementation written for [BB](https://getbb.app) that builds upon architectural designs and invariants established by two foundational BB plugins:

- **bb-plugin-agents (`denya/bb-plugin-agents`)** — <https://github.com/denya/bb-plugin-agents> (BB Marketplace id: `agents`)
  - Inspiration & architectural basis for front-desk orchestration, bounded hidden worker pools, context-size rollover, rate-limit model failover, stale-worker watchdogs, and inter-agent exchange depth/rate/taint safeguards.
- **bb-pals (`serjdrej/bb-pals`)** — <https://github.com/serjdrej/bb-pals> (BB Marketplace id: `bb-pals`)
  - Inspiration & architectural basis for SQLite-backed Personal Agent command-desk governance (Today/Inbox triage, L0–L3 autonomy, quiet hours, daily budgets, decision audit log, Human Tasks, curated soul/memory blocks, and bilingual UX).
- **BB & `@bb-ui/*` (`get-bb/bb`)** — <https://github.com/get-bb/bb>
  - Built on `@get-bb/plugin-sdk` and UI components synced from BB's `packages/plugin-registry/r` via root `packages/bb-ui`.

---

## Bundled Open-Source Packages & Assets

`bb-plugin-concierge` bundles or uses the following open-source libraries and vector asset packs:

1. **open-bot-avatar** (`^0.5.2`) — MIT License
   - Copyright (c) Dominik Scholz (`https://github.com/DominikScholz/open-bot-avatar`)
   - Includes 7 built-in shapes plus 10 silhouettes (`cat`, `rocket`, `ghost`, `brain`, `shield`, `star`, `bunny`, `cloud`, `magnifier`, `book`) sourced from the upstream MIT `gallery/` collection.
   - Materials (`glass`, `fluffy`) and DOM runtime (`open-bot-avatar/dom`) are used under the MIT License.

2. **@dicebear/core** (`^11.2.0`) — MIT License
   - Copyright (c) Florian Körner (`https://github.com/dicebear/dicebear`)

3. **@dicebear/styles** (`^11.2.0`) — Individual Style Collections (CC0 1.0 Public Domain)
   - Only CC0 1.0 Public Domain illustrated character styles are imported:
     - `notionists.json` — Artist: Zoish, License: CC0 1.0 (`https://creativecommons.org/publicdomain/zero/1.0/`)
     - `lorelei.json` — Artist: Lisa Wischofsky, License: CC0 1.0 (`https://creativecommons.org/publicdomain/zero/1.0/`)
     - `open-peeps.json` — Artist: Pablo Stanley, License: CC0 1.0 (`https://creativecommons.org/publicdomain/zero/1.0/`)

4. **boring-avatars** (`^2.0.4`) — MIT License
   - Copyright (c) boringdesigners (`https://github.com/boringdesigners/boring-avatars`)
