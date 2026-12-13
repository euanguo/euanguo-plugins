Restyle BB's inline mention pills across messages, thread titles, and composers into natural inline typography with category-aware colors and 40 built-in icons.

## What you get

- **Four style presets, split by surface.** Choose independently for **Messages & thread titles** and the **Composer**: **ChatGPT Inline** (borderless, inherits surrounding font size and line height, subtle hover tint and unified selection highlight), **Soft Tint** (borderless 11% wash), **Outline Tint** (colored hairline pill), or **BB Native**.
- **Natural line wrapping in chat.** Long `@thread` titles and paths in prose can wrap inline across lines instead of breaking the line into a wide oval capsule.
- **40 built-in icons across 13 customizable color groups.** Distinguishes skills (`/skill`), `/plan`, `/goal`, slash commands, threads (`@thread`), projects (`@project`), sections (`@section`), folders, PDFs, Word/Excel/PowerPoint/Markdown/text docs, 11+ code ecosystems (TS/JS, Python, Rust, Go, Java/Kotlin, Swift, C/C++/C#, HTML/Vue/Svelte, CSS/SCSS), config/data/infra formats (JSON, YAML/TOML/env, SQL/DB, Shell/Makefile, Dockerfile/Compose, `.gitignore`), media/fonts (SVG, raster images, video, audio, fonts), archives/lockfiles/certs, and plugin mentions. Keep BB's icons tinted by type or follow your active theme's `--primary` accent.
- **Live preview and zero-flash reload.** Edit settings in **Settings → Plugins → Inline Mentions** with a side-by-side light and dark preview of both messages, composers, and the full icon gallery. Cached styles apply before React mounts and sync across windows over realtime.

## How it works

A lightweight content script observes `.prompt-mention-pill` elements in the DOM and stamps semantic `data-im-*` attributes from BB's `data-prompt-mention-resource` payload without mutating React's own nodes. A single `<style id="bb-inline-mentions">` element renders the active preset, palette, and vector icon masks/badges on top of any BB theme, and removing or disabling the plugin strips both the stylesheet and attributes cleanly.

## Requirements

BB 0.51 or newer. No account, API key, or network access required.
