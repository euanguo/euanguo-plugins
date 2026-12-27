# CSS Snippets

Write your own CSS for BB in named pieces, or subscribe to local JSON manifests
(and referenced `.css` files) tracked in your own Git repository.

## What you get

**External snippet sources.** Add one or more paths (directories or `.json`
files) on the BB server host. Manifests reuse the plugin's export format and
also support relative `file` references to standalone `.css` files for clean
syntax highlighting and Git diffs.

**Non-destructive local overrides.** Toggle individual external snippets on or
off without editing the source JSON files. Copy any external snippet into your
local list if you want to customize it further.

**Live refresh and watching.** Enabled sources can watch for file changes
(debounced) or be refreshed manually. A broken or missing path reports its
error inline without breaking other sources or local snippets.

**Predictable cascade.** Enabled external sources apply first (in list order),
followed by local manual snippets (highest priority). A master switch turns
everything off at once.

**Instant preview & structural checks.** Edits apply as you type, cached
snapshots inject before first paint on reload, and unbalanced braces, quotes,
or comments are highlighted without blocking saves.

**Import and export.** Export copies local snippets as JSON. Importing replaces
local snippets while preserving configured external sources.

## Where it sits

Settings → Plugins → CSS Snippets. Nothing appears in the sidebar or the thread.

## How it works

The plugin owns a single `<style id="bb-css-snippets">` element synced from
BB's SQLite store plus any resolved external sources. It never touches a
theme's CSS file, so a skin update cannot wipe your snippets, and switching
themes does not turn them off.

## Requirements

BB 0.51 or newer. No account, no network access, no external service.
