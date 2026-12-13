# Concierge (`bb-plugin-concierge`)

> [!NOTE]
> **Status: Shelved in `labs/`** — Moved to `labs/concierge/` outside the active `.bb/plugins.json` catalog. Historical releases remain tagged through `concierge/v0.1.4`.

**Calm Personal Agent command desk for [BB](https://getbb.app) — clean-room fused rewrite combining the multi-agent orchestration invariants of [`denya/bb-plugin-agents`](https://github.com/denya/bb-plugin-agents) (`agents`) with the relational governance backbone of [`serjdrej/bb-pals`](https://github.com/serjdrej/bb-pals) (`bb-pals`), rebuilt natively on `@bb-ui/*`.**

Concierge is completely standalone with zero cross-plugin dependencies and zero intrusion into developer thread sidebars.

---

## Architectural Roots & Upstream Attribution

Concierge builds directly on the design lessons and core architecture of two foundational BB Personal Agent plugins:

| Base Plugin | Upstream Repository & BB Marketplace ID | Contributed Foundations |
| --- | --- | --- |
| **Agents** | [`denya/bb-plugin-agents`](https://github.com/denya/bb-plugin-agents) (`id: agents`) | Front-desk multi-agent orchestration, light context seed (`<= 32,000` chars), `128K` token rollover, concurrent hidden worker pool (cap `3` per assistant + FIFO queue), cost-guarded fallback model chains, 5-minute stale-worker watchdog, inter-agent ask depth (`<= 3`) / rate limiting (`<= 6` / 10m), and taint tracking. |
| **BB Pals** | [`serjdrej/bb-pals`](https://github.com/serjdrej/bb-pals) (`id: bb-pals`) | BB-native SQLite relational backbone, Today / Inbox focus model, L0–L3 graduated autonomy policies, quiet hours, daily run budgets, decision audit log, Human Tasks ("Let Agent Try" / completion auto-wake), 32 curated Soul & Memory blocks, and bilingual (`zh` / `en`) command desk workflows. |
| **BB Host & `@bb-ui/*`** | [`get-bb/bb`](https://github.com/get-bb/bb) (`@get-bb/plugin-sdk`) | Native `<ThreadChat />`, `experimental_messageActions`, `<experimental_Diff />`, `<experimental_ProviderModelPicker />`, and 70 UI primitives mirrored from BB's `packages/plugin-registry/r` via [`packages/bb-ui`](../../packages/bb-ui). |

Visual avatars and scheduling also rely on open-source packages (`open-bot-avatar`, `@dicebear/core` + CC0 `@dicebear/styles`, `boring-avatars`, `cron-parser`); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for full license notices.

---

## Key Capabilities

- **Zero Developer-Sidebar Pollution**: Lives inside its own `Concierge` left navigation panel (`navPanel`). All managed front-desk, worker, peer-exchange, and `#Channel` projection threads run with `visibility: "hidden"`, and `message.dispatch` / `interaction.pending` hooks immediately pass through on non-Concierge threads.
- **Balanced 4-Tab Architecture (Desktop + Mobile)**:
  - **Chats (`对话`)**: First-class mobile home listing pinned/active assistants and `#Channels` with search, filter toggles, and conditional urgency alerts.
  - **Inbox (`收件箱`)**: Single consolidated triage surface (`Needs You | Running | Briefings`) with one unified badge sink, approval cards, Human Tasks modal, and inline worker thread viewer.
  - **Routines (`巡检`)**: Cron + one-time date-click **Schedule Calendar** (`quietWhenOk` silent sweep support) paired with **4+1 read-only personal sources** (RSS/Atom, ICS Calendar, Email `Keep unread`, Markdown/Notion Vault, and sandboxed `execFile` CLI probes w/ preflight).
  - **Console (`面板`)**: Global Emergency Pause toggle, quiet hours, daily autonomy budget rings, enrolled machine online status, 7d/30d token & turn metrics, and live BB quota rings.
- **Unified 4-Tab `AgentInspectorPane` & Single-Layer Mobile Ergonomics**:
  - Contextual docked rail (`>= 900px` container width) or single-layer bottom sheet (`Activity | Files | Soul & Memory | Config`) with inline `2×2` autonomy grid and inline machine radio selector (zero nested bottom drawers), plus true LIFO `goBack()` origin-stack navigation.
- **Machine Pinning, SWR Mobile Cache & Native Thread Chat**:
  - Pin runs to `Auto` or an explicit enrolled machine with offline guards and continuity rollover (preserving Soul, memories, and recent context summary onto a fresh hidden thread on the new machine), backed by an SWR + warm `localStorage` cache (`lib/ui/concierge-cache.ts`) and host-routed **AgentRuntimeCapsule**.
  - Defaults to BB's native `<ThreadChat />` with one-click message actions (**Capture Lesson** via `<experimental_Diff />` / **Forward to #Channel**) and `⋯` toggle to structured IM card flow.
- **Live Avatars, Quick Hire & Isolated `#Channels`**:
  - Reactive `open-bot-avatar` SVG/WebGL2 mascots, offline CC0 `DiceBear` character packs, local uploads (`<= 256 KB`), `Quick Hire` ("一句话建助理"), `Ready-Made Teams`, and isolated multi-agent `#Channels` supporting **Sequential / Peer Review / Debate** collaboration topologies.

---

## Install

Because Concierge lives under `labs/` (outside `.bb/plugins.json`), install by subdirectory or pin a historical release tag (`concierge/v0.1.4`):

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --subdirectory labs/concierge
```

---

## Development & Verification

```sh
node ../../scripts/sync-bb-ui.mjs --sync-plugins --include-labs
cd labs/concierge
npm install
npm run check
```

From repository root, verify shared UI mirror parity and public-repo sanitization rules:

```sh
node scripts/sync-bb-ui.mjs --check
node scripts/check-sanitization.mjs
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for SQLite schemas (`26` tables across `6` migrations), RPC contracts, and module boundaries.

## License

MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
