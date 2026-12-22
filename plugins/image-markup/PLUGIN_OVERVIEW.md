## What you get

Annotate any image opened in BB's shared image preview (Markdown inline images, sent/draft attachments, tool outputs, image galleries, side-panel file previews, and Git diff images) without modifying the original file on disk.

- **Complete markup toolkit** powered by `fabri-pix` + `fabric`: circles, rectangles, arrows, lines, freehand draw, text, numbered steps, callouts, blur/redact, crop, rotate/flip, zoom/pan, and undo/redo.
- **Strict lightbox integration**: attaches only to the full-screen BB image lightbox, places the「批注」trigger at the bottom-right with safe-area insets (clear of the host's top-left Fit control), debounces DOM mutations, caches the active lightbox, and isolates host keyboard/wheel shortcuts while editing.
- **Content-addressed identity** across renames, moves, and entry points: verified magic-byte image sniffing, SHA-256 exact hash + 64-bit perceptual dHash + weak canonical path/URL fallback. Query-parameter attachment URLs (for example `?path=...`) keep distinct filenames/paths; 200 HTML login pages are rejected; animated GIFs without a frame timestamp degrade conservatively by suppressing dHash matching.
- **Explicit cross-thread scopes**: saved annotations live in plugin SQLite under `proj::<assetKey>` (project-shared) or `thr:<threadId>::<assetKey>` (thread-isolated). The `prompt` policy asks before reusing cross-thread `exact` or `weak_url` matches; `share-project`, `isolate-thread`, 「复用批注」, and 「新建独立批注」 map to explicit save scopes without borrowing the wrong `scopeKey`.
- **「保存并关闭」 and local drafts**: saves to SQLite when a project context exists, or to `localStorage` when offline/no project. Unsent editor drafts are kept in `localStorage` (project-scoped, and thread-scoped in isolation mode), merged across tabs, rekeyed when a weak draft gains a strong hash, and evicted oldest-first on quota errors.
- **Non-sending Add to chat** workflow: pre-validates every blob (non-empty and ≤ 20 MiB) before uploading, appends output blobs to the active composer draft (preserving explicit overall notes, with auto-generated text markup quotes opt-in via the `includeTextQuote` setting, defaulting to off), and never auto-submits.
- **Dual-track export**: send a composited PNG (compatible with every multimodal model) or a layered pair whose base and transparent overlay share identical crop/rotation/flip/output-size/filter geometry. Redaction blur patches are baked into the processed base; untouched images reuse verified original bytes and MIME; canvases are restored safely even when Fabric throws.
- **Keyboard and focus behavior**: modal focus trap (`Tab` / `Shift+Tab`), temporary `inert` on the host lightbox behind the editor, `aria-labelledby`, `Escape` closing nested Radix menus/dialogs first, internal scroll/textarea/canvas input preserved, and focus returned to the trigger button on close.

## Requirements

Requires BB 0.51 or newer and Node.js 22.16+. Saved annotations live in BB's plugin SQLite database; unsent drafts live in browser `localStorage`. No external account or cloud service is required.
