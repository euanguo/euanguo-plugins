# Concierge (`plugins/concierge`)

Calm Personal Agent command desk for BB — completely standalone with zero cross-plugin dependencies and zero intrusion into developer thread sidebars.

## What it does

- **Zero-pollution left navigation (`navPanel`)**: Lives under its own `Concierge` sidebar icon and never replaces BB's developer thread list. Every managed front-desk, worker, peer-exchange, and `#Channel` projection thread runs with `visibility: "hidden"`, and hooks/event handlers ignore ordinary developer threads.
- **Living Avatars & Quick Team Onboarding**: Default animated `open-bot-avatar` WebGL2/SVG characters reactive to thread runtime state (`idle / thinking / working / waiting / failed`), bundled offline CC0 `DiceBear` styles (`notionists`, `lorelei`, `open-peeps`), local image uploads (`<= 256 KB`), and generative `boring-avatars` channel covers via the 3-axis Avatar Studio — paired with prompt-driven **Quick Hire** ("一句话建助理") and one-click **Ready-Made Teams** ("一键雇佣团队").
- **Command & Desk UX (Desktop + Mobile)**: A calm left rail (`Today`, `Tasks`, `Briefings`, `Routines`, `Usage`, grouped assistants, and `#Channels`), a centered reading column (`max-w-3xl`), toggleable wide-desktop (`>= 1180px`) right **Live Desk Pane**, mobile bottom navigation (`今日 / 任务 / 助理 / 简报`, auto-hidden in chat/channels) with Vaul `MobileAgentsDrawer` quick navigation to `Routines` & `Usage`, and adaptive `ResponsiveInspector` drawers (`@bb-ui/sheet` desktop, Vaul `@bb-ui/drawer` mobile).
- **Native Thread-first dual-mode chat + Global Tasks Inbox**: Defaults to BB's native `<ThreadChat />` (`原生线程`) with a cold-start `experimental_VoiceInputTextarea` landing desk, seamless `message.dispatch` sync, unified **Global Tasks / Needs You Inbox** across approvals, human tasks, self-learning lesson proposals, workers, and `#Channel` handoffs, and one-click toggle to structured IM cards (`对话流`).
- **Multi-Agent `#Channels` (Isolated Context Projections)**: Dedicated multi-assistant collaboration rooms backed by separate hidden `(channel_id, agent_id)` BB threads (zero leakage into 1-on-1 DM history), `@mention` / Lead routing, and structured Task Handoff cards (`Continue / Reassign / Inspect / Cancel`).
- **Autonomous Governance & Self-Improving Lesson Loop**: L0–L3 graduated autonomy, `message.dispatch` pause/quiet-hours/daily-budget gate, `interaction.pending` 3-tier evaluator, Human Tasks completion auto-wake + `"Let Agent Try"` worker delegation, plus automatic/manual **Lesson Proposals** (`concierge_lesson_propose`) previewed via `<experimental_Diff>` (`soul.md` / `memory.md`) with rollbackable Soul revisions.
- **Schedule Calendar, Usage & Budget Ring, and 4+1 Read-Only Sources**: Cron (`cron-parser` v5) + one-time (`once`) date-click scheduling calendar, watermarked token/turn Usage & daily autonomy budget rings with sanitized cached BB `usageLimits`, and live RSS/Atom, Calendar, Email (`Keep unread`), Markdown/Notion, and safe `execFile` CLI probe sources.
- **100% BB Native SDK & `@bb-ui/*` parity**: Built on BB SDK native primitives (`<ThreadChat>`, `<Markdown>`, `<UrlLink>`, `<experimental_Diff>`, `<experimental_ProviderModelPicker>`, `<experimental_ProviderIcon>`, `<experimental_VoiceInputTextarea>`, `<experimental_ThreadStatusGlyph>`, `experimental_useThread`, `experimental_usePageTitle`, `experimental_copyToClipboard`, `experimental_showErrorToast`, 22 supplemental `app.experimental_icons`) plus 70 `@bb-ui/*` items synced via `scripts/sync-bb-ui.mjs --check`.

## Development

```sh
node ../../scripts/sync-bb-ui.mjs --sync-plugins
npm install
npm run check
```
