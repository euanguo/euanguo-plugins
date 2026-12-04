## What you get

Concierge adds a dedicated left sidebar workspace (`navPanel`) inside BB for non-coding personal assistants, daily triage, scheduled monitoring, and multi-assistant collaboration without altering your developer thread sidebar.

- **Consolidated Inbox & Human Tasks**: Review `L0–L3` action approvals, blocking Human Tasks (`Mark Done` or `Let Agent Try`), lesson proposals with visual diffs, and time-horizon briefings from one triage queue.
- **Hidden Multi-Model Orchestration**: Chat through BB's native thread view or structured cards while front-desk assistants delegate bounded background workers (`<= 3` concurrent per assistant) and roll context cleanly past `128K` tokens.
- **Machine Pinning & Instant Mobile Switching**: Pin each assistant to `Auto` or a specific enrolled BB machine with continuous context handover, backed by warm SWR caching for rapid navigation on desktop and mobile.
- **Quiet Routines & 4+1 Read-Only Sources**: Schedule recurring `Cron` or one-shot sweeps on a visual calendar with `quietWhenOk` alert suppression alongside read-only RSS, ICS Calendar, Email (`Keep unread`), Markdown/Notion, and sandboxed CLI feeds.
- **Isolated `#Channels` & Living Avatars**: Run `Sequential`, `Peer Review`, and `Debate` workflows across multiple assistants in shared `#channels` that never leak into 1-on-1 direct chats, paired with reactive `open-bot-avatar` mascots and bundled offline `DiceBear` styles.

## How it works

All assistant sessions, background workers, peer queries, and `#channel` projections run on hidden BB threads and dedicated local SQLite tables, keeping `message.dispatch` and `interaction.pending` hooks strictly scoped away from ordinary project threads. Each assistant maintains versioned Soul instructions, up to `32` curated memory blocks, three-tier command rules, and real-time quota and token usage rings on the Console dashboard.

## Upstream attribution

Concierge is a clean-room fused rewrite that builds directly on the multi-agent orchestration invariants of [denya/bb-plugin-agents](https://github.com/denya/bb-plugin-agents) (`agents`) and the relational governance backbone of [serjdrej/bb-pals](https://github.com/serjdrej/bb-pals) (`bb-pals`), rebuilt natively over [BB](https://github.com/get-bb/bb) UI primitives. Full source and notices live at [euanguo/euanguo-plugins](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/concierge#readme).

## Requirements

BB `0.51` or newer, Plugin SDK `0.6.216` or newer, and Node.js `22.16` or newer. Core state runs in local BB SQLite storage with no external account required; optional personal feed sources read credentials from local environment variables.
