# CSS Snippets

Write your own CSS for BB, in named pieces you can reorder and switch off.

## What you get

**A list, not a blob.** Every snippet has a name, its own switch, and a place in
the order. Turn one off to test whether it caused a problem, without losing the
text.

**Order is priority.** Snippets are concatenated top to bottom, so a later one
overrides an earlier one. Up and down buttons move a snippet; the list you see is
the cascade you get.

**A master switch.** Off means nothing is injected — useful when a snippet breaks
the layout and you need the UI back to find the switch.

**Instant preview.** Edits apply as you type, before they are saved. A reload
never flashes unstyled content, because the last known copy is applied before the
app renders.

**Structural checks.** Unbalanced braces, an unclosed comment or an unclosed
quote is reported with its line number. The check never blocks a save: half-typed
CSS is a normal state.

**Import and export.** Export copies the whole list as JSON, with names and
switches but no ids. Import replaces the list. Good for backups and for sharing a
fix.

## Where it sits

Settings → Plugins → CSS Snippets. Nothing appears in the sidebar or the thread.

## How it works

The plugin owns a single `<style id="bb-css-snippets">` element and keeps it in
sync with a small config stored in BB's SQLite. It never touches a theme's CSS
file, so a skin update cannot wipe your snippets, and switching themes does not
turn them off.

Because it targets BB's rendered DOM, a BB release that renames the elements your
selectors point at can break a snippet until you update it. The plugin itself
keeps working.

## Requirements

BB 0.51 or newer. No account, no network access, no external service.
