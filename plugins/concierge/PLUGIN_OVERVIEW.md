# Concierge (`plugins/concierge`)

Calm Personal Agent command desk for BB — completely standalone with zero cross-plugin dependencies and zero intrusion into developer thread sidebars.

## What it does

- **Zero-pollution left navigation (`navPanel`)**: Lives under its own `Concierge` sidebar icon and never replaces BB's developer thread list. Every managed front-desk, worker, and peer-exchange thread runs with `visibility: "hidden"`, and hooks/event handlers ignore ordinary developer threads.
- **Command & Desk UX (Option A)**: A calm left rail (`Today`, `Briefings`, `Routines`, and grouped agents), a centered comfortable reading column (`max-w-3xl`), and an on-demand right drawer (`@bb-ui/sheet`) for guided persona interviews, Soul version diff/rollback, 32 curated memory blocks, background workers/exchanges, 3-tier policy rules, and agent settings.
- **Hybrid dual-mode chat + Worker inspector**: Default light IM card stream (`对话流`) with inline worker result, approval, human-task, briefing, and collapsible peer-exchange cards, one-click toggle to native `<ThreadChat />` (`原生线程`), and Sheet drill-down inspection for background workers.
- **Multi-worker front-desk orchestration**: 8 native `concierge_*` tools (`concierge_task_start/tell/stop/read`, `concierge_ask_agent`, `concierge_remember`, `concierge_human_task_create`, `concierge_approval_request`), 3-slot per-agent concurrent worker pool with FIFO queue, cost-guarded rate-limit model failover, 128K context rollover, and bounded inter-agent exchanges (`depth <= 3`, pair rate limits, taint propagation).
- **Unrestricted Provider routing**: Supports all BB Catalog providers (`claude-code`, `codex`, `antigravity-cli`, `pi`, etc.) including `full` permission mode where required by the provider, without hardcoded provider allowlists.
- **Autonomous Governance, Human Tasks & Cron Routines**: L0–L3 graduated autonomy, `message.dispatch` pause/quiet-hours/daily-budget gate, `interaction.pending` 3-tier evaluator, Human Tasks completion auto-wake + `"Let Agent Try"` worker delegation, and `cron-parser` v5 scheduled routines.
- **Live 4+1 Read-Only Personal Data Sources**: RSS/Atom (ETag/304), Calendar (macOS / `.ics` / Google read-only), Email (Maildir / Gmail / IMAP read-only + `Keep unread` audit + draft-only), Local Markdown/Obsidian Vault + Notion read-only, and safe `execFile` CLI probe sources with preflight checks and `Now / Next / Later / Nice to Know` horizon briefings.
- **100% `@bb-ui/*` primitive parity**: Every control and overlay mirrors root `packages/bb-ui` via `scripts/sync-bb-ui.mjs --check` for full theme and `chatgpt-skin` compatibility.

## Development

```sh
node ../../scripts/sync-bb-ui.mjs --sync-plugins
npm install
npm run check
```
