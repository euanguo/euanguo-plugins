# Inline Mentions (`bb-plugin-inline-mentions`)

A [BB](https://getbb.app) plugin that restyles `.prompt-mention-pill` references (`@thread`, `/skill`, `/command`, `.pdf`, code files, images, folders, projects, and plugin mentions) into ChatGPT-style borderless inline typography with category-aware colors and matching icons.

## Features

- **Independent Timeline & Composer presets**: Pick `ChatGPT 行内` (borderless, inherits font size and line height), `轻量色块` (soft tint), `彩色细框` (colored hairline pill), or `BB 原生` separately for messages/titles and the composer.
- **Natural prose wrapping**: Long `@thread` titles inside messages wrap smoothly inline instead of breaking lines with a rigid pill capsule.
- **Category icons & light/dark palettes**: Classifies `skill`, `thread`, `pdf`, `code`, `image`, `file`, `folder`, `command`, `plugin`, and `attachment`, with an optional `跟随主题色` mode and per-category light/dark color pickers.
- **Zero React DOM conflicts**: Stamps `data-im-*` attributes via a scoped `MutationObserver` and renders custom icons via CSS `::before` masks / data-URI badges so TipTap/ProseMirror node views and streaming markdown never collide with React.
- **Live preview & zero-flash boot**: Mirrors config in `localStorage` for immediate pre-mount injection and persists the canonical config in SQLite (`inline_mentions_kv`) with realtime multi-window fan-out.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin inline-mentions
```

Or from a local checkout:

```sh
cd plugins/inline-mentions
npm install
npm run build
bb plugin install .
```

## Development

```sh
npm run typecheck
npm test
npm run build
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the DOM classification, cascade precedence, and storage design.
