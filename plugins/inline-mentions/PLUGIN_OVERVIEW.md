Restyle BB's inline mention pills across messages, thread titles, and composers into natural inline typography with category-aware colors and 40 built-in icons.

## What you get

- **Four style presets, split by surface.** Choose independently for **Messages & thread titles** and the **Composer**: **ChatGPT Inline** (borderless, inherits surrounding font size and line height, subtle hover tint and unified selection highlight), **Soft Tint** (borderless 11% wash), **Outline Tint** (colored hairline pill), or **BB Native**.
- **Natural line wrapping in chat.** Long `@thread` titles and paths in prose can wrap inline across lines instead of breaking the line into a wide oval capsule.
- **40 built-in icons across 13 customizable color groups, synced with `@` and `/` popups.** Distinguishes skills (`/skill`), `/plan`, `/goal`, slash commands, threads (`@thread`), projects (`@project`), sections (`@section`), folders, PDFs, Word/Excel/PowerPoint/Markdown/text docs, 11+ code ecosystems (TS/JS, Python, Rust, Go, Java/Kotlin, Swift, C/C++/C#, HTML/Vue/Svelte, CSS/SCSS), config/data/infra formats (JSON, YAML/TOML/env, SQL/DB, Shell/Makefile, Dockerfile/Compose, `.gitignore`), media/fonts (SVG, raster images, video, audio, fonts), archives/lockfiles/certs, and plugin mentions — rendering matching colored icons inside both the autocomplete popup and inserted mentions.
- **Plugin skill icon continuity.** When a plugin contributes its own branding icon in the `/` Skills popup, Inline Mentions preserves that custom icon, applies the Skill color tint, and mirrors the exact icon shape onto selected `/skill` pills in the composer and chat timeline. Keep BB's icons tinted by type or follow your active theme's `--primary` accent.
- **Live preview and zero-flash reload.** Edit settings in **Settings → Plugins → Inline Mentions** with a side-by-side light and dark preview of both messages, composers, and the full icon gallery. Cached styles apply before React mounts and sync across windows over realtime.

## How it works

A lightweight content script observes `.prompt-mention-pill` elements and `[class~="@container/mention-menu"]` autocomplete rows in the DOM, stamping semantic `data-im-*` and `data-im-menu-*` attributes without mutating React's own nodes. When a plugin-contributed skill row is seen in the `/` popup, its icon asset URL or normalized SVG geometry is cached to `localStorage` (`bb-inline-mentions:skill-icons:v1`) and exposed to selected pills via `--im-custom-icon`. A single `<style id="bb-inline-mentions">` element renders the active preset, palette, and vector icon masks/badges on top of any BB theme, and removing or disabling the plugin strips both the stylesheet, custom properties, and attributes cleanly.

## Requirements

BB 0.51 or newer. No account, API key, or network access required.
