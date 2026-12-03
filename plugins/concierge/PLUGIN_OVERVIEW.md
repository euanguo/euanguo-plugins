# Concierge (`plugins/concierge`)

Calm Personal Agent command desk for BB — completely standalone with zero cross-plugin dependencies and zero intrusion into developer thread sidebars.

## What it does

- **Zero-pollution left navigation (`navPanel`)**: Lives under its own `Concierge` sidebar icon and never replaces BB's developer thread list. Every managed front-desk, worker, and peer-exchange thread runs with `visibility: "hidden"`, and hooks/event handlers ignore ordinary developer threads.
- **Command & Desk UX (Desktop + Mobile)**: A calm left rail (`Today`, `Briefings`, `Routines`, and grouped agents with touch-friendly coarse-pointer row actions), a centered reading column (`max-w-3xl`), mobile bottom navigation (`今日 / 助理 / 简报 / 巡检`, auto-hidden in chat) with Vaul `MobileAgentsDrawer` and compact `h-13` chat header, and adaptive `ResponsiveInspector` drawers (`@bb-ui/sheet` on desktop, Vaul `@bb-ui/drawer` on mobile) for guided persona interviews, Soul `<experimental_Diff>` (`v1 → v2`) & rollback, 32 curated memory blocks, background workers/exchanges, 3-tier policy rules, and `ConciergeModelSelector` settings.
- **Native Thread-first dual-mode chat + Worker inspector**: Defaults to BB's native `<ThreadChat />` (`原生线程`) with a cold-start `experimental_VoiceInputTextarea` + starter-chip landing screen before first message, seamless `message.dispatch` activity/preview sync, unified top/mobile Attention Strip, Sheet/Drawer drill-down inspection for background workers, and one-click toggle to the structured IM card stream (`对话流`).
- **Multi-worker front-desk orchestration**: 8 native `concierge_*` tools (`concierge_task_start/tell/stop/read`, `concierge_ask_agent`, `concierge_remember`, `concierge_human_task_create`, `concierge_approval_request`), 3-slot per-agent concurrent worker pool with FIFO queue, cost-guarded rate-limit model failover, 128K context rollover, and bounded inter-agent exchanges (`depth <= 3`, pair rate limits, taint propagation).
- **Unrestricted Provider routing**: Supports all BB Catalog providers (`claude-code`, `codex`, `antigravity-cli`, `pi`, etc.) including `full` permission mode where required by the provider, without hardcoded provider allowlists.
- **Autonomous Governance, Human Tasks & Cron Routines**: L0–L3 graduated autonomy, `message.dispatch` pause/quiet-hours/daily-budget gate, `interaction.pending` 3-tier evaluator, Human Tasks completion auto-wake + `"Let Agent Try"` worker delegation, and `cron-parser` v5 scheduled routines.
- **Live 4+1 Read-Only Personal Data Sources**: RSS/Atom (ETag/304), Calendar (macOS / `.ics` / Google read-only), Email (Maildir / Gmail / IMAP read-only + `Keep unread` audit + draft-only), Local Markdown/Obsidian Vault + Notion read-only, and safe `execFile` CLI probe sources with preflight checks and `Now / Next / Later / Nice to Know` horizon briefings.
- **100% BB Native SDK & `@bb-ui/*` primitive parity**: Uses BB SDK native components (`<ThreadChat>`, `<Markdown>`, `<UrlLink>`, `<experimental_Diff>`, `<experimental_ProviderModelPicker>`, `<experimental_ProviderIcon>`, `<experimental_VoiceInputTextarea>`, `<experimental_ThreadStatusGlyph>`, `experimental_useThread`, `experimental_usePageTitle`, `experimental_copyToClipboard`, `experimental_showErrorToast`, supplemental `app.experimental_icons`) plus 62 `@bb-ui/*` primitives synced from root `packages/bb-ui` via `scripts/sync-bb-ui.mjs --check`, deliberately omitting `experimental_NewThreadComposer` / `experimental_ThreadActionsMenu` where coding-repo assumptions diverge from Personal Agent UX.

## Development

```sh
node ../../scripts/sync-bb-ui.mjs --sync-plugins
npm install
npm run check
```
