# Concierge (`plugins/concierge`)

Calm Personal Agent command desk for BB — completely standalone with zero cross-plugin dependencies and zero intrusion into developer thread sidebars.

## What it does

- **Zero-pollution left navigation (`navPanel`)**: Lives under its own `Concierge` sidebar icon and never replaces BB's developer thread list. Every managed front-desk, worker, peer-exchange, and `#Channel` projection thread runs with `visibility: "hidden"`, and hooks/event handlers ignore ordinary developer threads.
- **Zero-Reload Mobile & Remote Cache Engine**: SWR in-memory cache paired with bounded `localStorage` warm hydration, detail-view LRU (cap 8), single-flight request deduplication, non-blocking top shimmer revalidation, eager + hover/drawer prefetching, and persisted composer drafts — keeping mobile & remote route switches instant without skeleton flashing.
- **Machine Pinning & Cross-Host Continuity**: Pin runs globally or per assistant (`Auto` vs explicit enrolled machine) with strict offline guards + one-click online fallback, seamless continuity rollover (preserving Soul, curated memories, and a recent context summary into a fresh hidden thread on the new machine), and top-bar **AgentRuntimeCapsule** with host-routed model picking, semantic presets (`fast` / `balanced` / `deep`), and PII-free quota bars.
- **Live Avatars & Quick Team Onboarding**: Default animated `open-bot-avatar` WebGL2/SVG characters reactive to thread runtime state (`idle / thinking / working / waiting / failed`), bundled offline CC0 `DiceBear` styles (`notionists`, `lorelei`, `open-peeps`), local image uploads (`<= 256 KB`), and generative `boring-avatars` channel covers via the 3-axis Avatar Studio — paired with prompt-driven **Quick Hire** ("一句话建助理") and one-click **Ready-Made Teams** ("一键雇佣团队").
- **Command & Desk UX (Desktop + Mobile)**: A calm left rail (`Today`, `Tasks`, `Briefings`, `Routines`, `Usage`, grouped assistants with host status dots, and `#Channels`), a centered reading column (`max-w-3xl`), toggleable wide-desktop (`>= 1180px`) right **Live Desk Pane** (now including a live thread-storage **Artifacts** tab), mobile bottom navigation (`今日 / 任务 / 助理 / 简报`, auto-hidden in chat/channels) with Vaul `MobileAgentsDrawer`, and adaptive `ResponsiveInspector` drawers (`@bb-ui/sheet` desktop, Vaul `@bb-ui/drawer` mobile).
- **Native Thread-first dual-mode chat + Message Actions**: Defaults to BB's native `<ThreadChat />` (`原生线程`) with inline message actions to capture rules/memories into `CreateLessonDialog` or forward insights into team `#Channels`, cold-start `experimental_VoiceInputTextarea`, unified **Global Tasks / Needs You Inbox**, and one-click toggle to structured IM cards (`对话流`).
- **Multi-Agent `#Channels` & Collaboration Topologies**: Dedicated multi-assistant collaboration rooms backed by separate hidden `(channel_id, agent_id)` BB threads (zero leakage into 1-on-1 DM history), `@mention` / Lead routing, structured Task Handoff cards, and orchestrated **Sequential / Peer Review / Debate** multi-step flows with a live sticky Stepper banner.
- **Quiet Routines & Self-Improving Lesson Loop**: L0–L3 graduated autonomy, `message.dispatch` pause/quiet-hours/daily-budget gate, `interaction.pending` 3-tier evaluator, Human Tasks completion auto-wake + `"Let Agent Try"` worker delegation, **`quietWhenOk`** silent sweep scheduling, background + manual **Memory Review** reflection (`>= 20` turns or `>= 15m` idle w/ `>= 3` turns), and **Lesson Proposals** previewed via `<experimental_Diff>` with rollbackable Soul revisions.
- **Schedule Calendar, Usage & Budget Ring, and 4+1 Read-Only Sources**: Cron (`cron-parser` v5) + one-time (`once`) date-click scheduling calendar, watermarked token/turn Usage & daily autonomy budget rings with sanitized cached BB `usageLimits`, and live RSS/Atom, Calendar, Email (`Keep unread`), Markdown/Notion, and safe `execFile` CLI probe sources.
- **100% BB Native SDK & `@bb-ui/*` parity**: Built on BB SDK native primitives (`<ThreadChat>`, `experimental_messageActions`, `<Markdown>`, `<UrlLink>`, `<experimental_FileLink>`, `experimental_useThreadStorageFiles()`, `<experimental_Diff>`, `<experimental_ProviderModelPicker>` w/ `routing`, `<experimental_ProviderIcon>`, `<experimental_VoiceInputTextarea>`, `<experimental_ThreadStatusGlyph>`, `experimental_useThread`, `experimental_usePageTitle`, `experimental_copyToClipboard`, `experimental_showErrorToast`, 32 supplemental `app.experimental_icons`) plus 70 `@bb-ui/*` items synced via `scripts/sync-bb-ui.mjs --check`.

## Development

```sh
node ../../scripts/sync-bb-ui.mjs --sync-plugins
npm install
npm run check
```
