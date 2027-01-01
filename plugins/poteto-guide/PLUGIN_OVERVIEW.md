# Poteto Guide

Interactive quick-reference drawer for `poteto-help` and `pstack` inside BB.

## What it does

- Explains what `poteto-help` and all 34 installed `pstack` skills do in plain Chinese, grouped into 6 task-oriented categories.
- Shows each skill's purpose, real-world scenario, likely actions (including token/side-effect caveats), and clickable links to related or commonly confused skills.
- Supports one-click insert directly from collapsed card headers (`+ 插入` on desktop, compact `+` icon on mobile) and inserts native BB `command`/`skill` mention pills (`composer.insert`) with clipboard fallback when no composer is active.
- Includes default-collapsed appendix tables for 22 natural-language playbooks and 22 principles.
- Puts a **Favorites** (`收藏`) tab first, lets you star skills from any card header, and syncs both favorites and your last selected tab across devices via `bb.storage.kv` with instant `localStorage` caching.
- Checks your local BB `global-skills` snapshot and `AGENTS.md` on demand when opened to flag missing skills or missing `pstack-models` configuration.
- Opens as a `640px` right-side sheet on desktop and a bottom swipe-to-dismiss drawer on mobile without cluttering the composer bar.

## Entry points

- Top-right corner icon immediately left of `Show right panel` / `Hide right panel`
- Sidebar footer icon (`Poteto 速查`)
- Composer `+` menu (`Poteto 速查`)
- Command palette (`Poteto 速查: 打开 Skill 导览抽屉`)
