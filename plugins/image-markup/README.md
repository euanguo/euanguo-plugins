# Image Markup (`plugins/image-markup`)

Universal BB image annotation plugin: click any image opened in BB's `ImageLightbox` (Markdown inline images, attachments, galleries, tool outputs, file previews, Git diff images), mark it up with circles, rectangles, arrows, freehand strokes, text, numbered steps, callouts, blur/redact, crop, and rotate, then **保存并关闭** or **Add to chat** without ever auto-sending.

## Features

- **Universal presentation-layer coverage**: intercepts BB's shared `ImageLightbox` through `experimental_appOverlay` instead of patching a single Markdown renderer. Detection is restricted to full-screen, fixed/overlay `role="dialog"[aria-modal="true"]` lightboxes (excluding small/form dialogs and video), picks the topmost dialog by `z-index`/DOM order, debounces mutations (~100 ms), and caches the active dialog/image for fast early exits.
- **Non-overlapping trigger**: the「批注」button sits at the bottom-right with `env(safe-area-inset-*)` margins so it never collides with BB's top-left Fit control. While the editor is open, the host lightbox behind it is temporarily `inert`.
- **Three-layer content-addressed identity**:
  - Magic-byte verification for PNG / JPEG / GIF / WebP / SVG before bytes become the editor source, safe original, or downloadable attachment. HTTP responses are fetched with `credentials: "same-origin"` on the same origin and `"omit"` cross-origin; 200 HTML login pages and unverified SVG/HTML payloads are rejected.
  - `SHA-256` exact hash → `64-bit dHash` perceptual similarity → canonical path / query-stripped URL weak fallback.
  - Attachment URLs such as `/attachments/content?path=a.png` and `?path=b.png` keep distinct filenames and canonical paths.
  - Animated GIFs without `data-frame-timestamp-ms` are flagged (`isAnimatedGif` / `frameTimestampDegraded`) and skip dHash to avoid cross-frame migration mistakes.
- **Cross-thread scope semantics**:
  - Saved SQLite rows use `scopeKey` `proj::<assetKey>` for project-shared annotations and `thr:<threadId>::<assetKey>` for thread-isolated annotations.
  - `isolate-thread`,「新建独立批注」, and unreused cross-thread `prompt` matches (`exact` or `weak_url`) save in `thread` scope without borrowing the cross-thread `scopeKey`.「复用批注」and `share-project` save in `project` scope; migrations go through the `migrateAnnotation` RPC so aliases/origin refs/scene aspect ratio stay consistent.
- **Save and local drafts**:
  - The primary save button is「保存并关闭」. It saves to plugin SQLite when a project context exists, or to `localStorage` otherwise.
  - Unsent editor drafts live in `localStorage` (`bb.image-markup.drafts.v1`), scoped by `projectId` (and `threadId` in isolation mode), merged before writes across tabs, synced via `storage` events, rekeyed from weak/path keys when a strong hash arrives, capped at 30 entries, and evicted oldest-first one by one on `QuotaExceededError`.
  - While a save/export/upload is busy, the canvas and note textarea are locked. Failures persist the newest snapshot instead of a stale one, and drafts are cleared/closed only when the snapshot has not changed.
- **Dual-track export**:
  - `composited`: renders the annotated image as a verified PNG.
  - `layered`: exports a base + transparent markup overlay with identical crop/rotation/flip/output-size/filter geometry. Redaction `blur_inner_part` patches are baked into the processed base, so the original + overlay pair never loses masking. Untouched images reuse verified original bytes and MIME; `upper.ctx` is restored if Fabric's `toCanvasElement` throws, and disposed canvases are skipped safely.
- **Non-sending `Add to chat`**:
  - Validates every blob (non-empty, ≤ 20 MiB) before the first upload so a bad second image cannot leave an orphan attachment.
  - Appends numbered notes and output blobs via the composer draft API; never calls `submit()`/send.
- **BB native UI (`@bb-ui/*`)**: synced from `packages/bb-ui/` via `npm run sync:bb-ui`, honoring live BB theme tokens and skins. `.fp-dropdown-content` shadows use the live theme `--shadow-md` token.
- **Keyboard and accessibility**:
  - Focus trap (`Tab`/`Shift+Tab`), `aria-labelledby`, `aria-busy`, unique delete labels, and focus restoration to the trigger button.
  - `ArrowLeft`/`ArrowRight` and `wheel` are isolated from the host lightbox while keeping textarea caret movement, `ScrollArea` scrolling, fabri-pix canvas zoom/pan, and arrow nudging working.
  - `Escape` lets open nested Radix menus/selects/dialogs close first; otherwise it closes the editor's own confirmation dialogs or requests close without leaking to the host lightbox.
- **Settings**: history rows delete by `scopeKey`,「清空当前项目」uses `clearProjectAssets({ projectId })`,「清空全部项目」uses `clearAllAssets({ confirmAll: true })`, failed settings loads offer「重试」, and degraded settings show a hint to save once to restore quota management.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin image-markup
```

## Development

```sh
cd plugins/image-markup
npm install
npm run check
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for identity matching rules, storage schema, and export architecture.

## License

MIT
