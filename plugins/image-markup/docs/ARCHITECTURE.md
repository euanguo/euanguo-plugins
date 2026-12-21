# Image Markup Architecture

## 1. Scope & Non-Goals

`plugins/image-markup` adds universal visual annotation and non-sending **Add to chat** to BB's shared image preview layer (`ImageLightbox`).

- **In scope**: Markdown inline images, message/draft attachments, tool outputs, galleries, side-panel file previews, and Git diff images rendered via BB's `ImageLightbox`.
- **Non-goals**: overwriting original files on disk, modifying BB host source code, auto-sending messages on save/add-to-chat, or bundling commercial/linkware drawing libraries.

## 2. Three-Layer Content-Addressed Identity

Image identity never relies solely on filename, relative path, or rotating preview URLs:

1. **Magic-byte verified MIME**
   - Before fetched/proxied bytes can become `resolvedBlob`, `safeBlob`, or `editorSrc`, `detectImageMimeType()` inspects real bytes for PNG / JPEG / GIF / WebP / SVG (plus BMP/ICO/AVIF markers).
   - HTTP(S) fetches use `credentials: "same-origin"` for the current origin and `"omit"` cross-origin. A 200 HTML login page or JSON error is rejected instead of being relabeled as an image.
   - SVG bytes must start with a valid `<svg>` root after optional XML declaration/comments/doctype; a generic HTML document containing `<svg>` is rejected. Only verified SVG bytes go through `normalizeSvgText` before hashing.
   - `fileNameFromUrl` / `canonicalPathFromUrl` prioritize non-signature query parameters `path`, `file`, `filename`, `name`. Attachment endpoints such as `/attachments/content?path=a.png` and `?path=b.png` therefore get distinct filenames (`a.png` / `b.png`) and distinct canonical paths (`/attachments/content/a.png` vs `/attachments/content/b.png`). Remote HTTP(S) URLs without a path parameter rely on `weakUrlKey` (which retains sorted non-signature query params) instead of a collision-prone query-stripped path.
2. **Exact hash (`sha256:<hex>`)**
   - Binary images: SHA-256 of raw verified bytes.
   - SVG images: SHA-256 after deterministic XML comment stripping and whitespace normalization (only when magic bytes confirmed `image/svg+xml`).
   - Animated GIF / video frames: bound together with `frameTimestampMs` when present. If an animated GIF has no `data-frame-timestamp-ms`, the fingerprint marks `isAnimatedGif: true`, `frameTimestampDegraded: true`, records a reason, and suppresses dHash so frames cannot be silently cross-migrated.
3. **Perceptual hash (`dHash`, 64-bit / 16 hex chars)**
   - 9×8 grayscale horizontal gradient hash.
   - Detects re-encoded, compressed, EXIF-stripped, or resized variants (default Hamming distance ≤ 5/64 with compatible aspect ratio).
   - Never silently attaches old marks; surfaces an explicit migration banner using normalized `[0, 1]` coordinates.
4. **Weak path / URL index**
   - Normalized workspace/attachment path (`canonicalPath`) or signature-stripped URL (`weakUrlKey`) for CORS-blocked external images where bytes cannot be read in browser or proxy.
   - If the same `canonicalPath` matches an existing asset whose SHA-256 changed and dHash distance exceeds the threshold, returns `path_overwritten` to prevent misleading stale overlays.

### Match Outcomes

| Scenario | Outcome | UX Behavior |
| --- | --- | --- |
| Rename (`a.png` → `hero-v2.png`) | `exact` | Auto-loads annotations and records alias |
| Move directory / switch worktree | `exact` | Auto-loads annotations across paths |
| Rotating preview URL / different entry | `exact` | Shares one asset across Markdown, Diff, FilePreview, Attachment |
| Re-encode / compress / resize | `similar` | Banner offers 1-click normalized migration or new blank layer |
| Same path overwritten by different image | `path_overwritten` | Banner warns content changed: view old / migrate / start fresh |
| Same bytes or weak URL in another thread | `exact` / `weak_url` (`isCrossThread: true`) | Follows `crossThreadPolicy`: `prompt` shows「复用批注」/「新建独立批注」for both `exact` and `weak_url`; `share-project` auto-loads; `isolate-thread` stays thread-scoped |
| CORS-blocked external image | `weak_url` | Attempts server `proxyImage`; falls back to stripped URL key with weak badge |
| SVG / animated GIF frame | `exact` | Normalized SVG text hash / frame-timestamp scoped key |
| Animated GIF without frame timestamp | conservative | `isAnimatedGif` + `frameTimestampDegraded` metadata, dHash suppressed, editor shows「动图保守匹配」 |

## 3. Storage Schema (`bb.storage.database()`, SQLite)

- `image_markup_assets`: rows are identified by `project_id` + `scope_key`, where `scopeKey = proj::<assetKey>` for project-shared annotations and `scopeKey = thr:<threadId>::<assetKey>` for thread-isolated annotations (`thr:` only when a non-empty `threadId` exists). Columns include `thread_id`, `content_hash`, `dhash`, `aspect_ratio`, `scene_aspect_ratio`, `canonical_path`, `weak_url_key`, `aliases_json`, `origin_refs_json`, `editor_state_json`, `items_json`, `revision`, and timestamps, with indexes for lookup and LRU pruning (`maxAssets`).
- `image_markup_settings`: single-row JSON configuration (`defaultOutputMode`, `crossThreadPolicy`, `dHashThreshold`, `maxAssets`, `retainUnsentDrafts`, `includeTextQuote`).
- Corrupt stored JSON payloads are backed up before returning safe defaults.
- RPC scope contract (`lib/rpc-contract.ts`):
  - `saveAnnotation` accepts optional `scope` (`"auto" | "project" | "thread"`), `scopeKey`, `sceneAspectRatio`, and `expectedRevision`.
  - `migrateAnnotation` accepts `sourceAssetKey`, optional `sourceScopeKey`, `targetFingerprint`, optional `targetScope`, `sourceKind`, and `expectedRevision`; it merges source aliases/origin refs and updates the target scope row.
  - `deleteAsset` accepts `scopeKey` so project and thread rows for the same asset can be deleted independently.
  - `clearProjectAssets({ projectId })` clears one project; `clearAllAssets({ confirmAll: true })` clears all projects only with explicit confirmation.

## 4. Presentation Layer & Editor

- `app.tsx` registers `experimental_appOverlay` (`LightboxInjector`) and `settingsSection` (`AnnotationSettings`), lazy-loading the heavy editor and settings chunks via `experimental_lazy`.
- `LightboxInjector`:
  - Detects only full-screen (`≥ 80%` viewport width/height) fixed/overlay `role="dialog"[aria-modal="true"]` nodes, skipping video dialogs and dialogs containing form inputs/textareas/selects/contenteditable surfaces. When multiple candidates exist, the topmost is chosen by effective `z-index`, `[data-bb-portaled-overlay]` preference, then DOM order.
  - Uses a ~100 ms debounced/throttled `MutationObserver` that ignores text-only streaming mutations and plugin-owned nodes. If the cached dialog and image are still connected with the same `src`, the scan returns early without `querySelectorAll` or forced layout.
  - Places the「批注」trigger at the bottom-right using `calc(16px + env(safe-area-inset-*))` so it never overlaps BB's top-left Fit control, and stops pointer/click/wheel propagation from the trigger host.
  - Guards every async step against dialog/image reference changes and `src` changes (`isCurrentActive`), and always mounts the editor host on `activeRef.current.dialog`.
  - If the host dialog closes or is replaced (or its image `src` changes) while the editor is open, invokes the editor's flush callback to persist the latest draft before tearing down the editor and rescanning.
- `ImageMarkupEditor` wraps `fabri-pix` + `fabric@6` (MIT):
  - Tools: `circle`, `rectangle`, `arrow`, `line`, `draw`, `text`, `steps`, `comment`, `redact`, `crop`, `transform` (intentionally excludes `emoji` so `emoji-picker-react` is never loaded at runtime).
  - UI controls replaced/themed through `fabri-pix` `components` prop and `:where()` CSS bound to live BB theme variables; `.fp-dropdown-content` uses the live `--shadow-md` token instead of a hardcoded black shadow.
  - The primary action is「保存并关闭」. While `busy` (save/download/copy/upload/migrate), the canvas wrapper gets `pointer-events: none` + `inert` and the note textarea is disabled/read-only; change handlers also reject updates while busy.
  - Save snapshots are processed with a stable signature. A failure persists the newest snapshot (`getCurrentSnapshot()` or latest refs); a save clears the draft and closes only if the snapshot is unchanged after the await.
- Save scope resolution:
  - `isolate-thread`,「新建独立批注」/「从空白开始」, and unreused cross-thread `prompt` matches (`exact` or `weak_url`) save with `scope: "thread"`. A new independent thread row sends `expectedRevision: 0` and never sends the cross-thread row's `scopeKey`.
  - 「复用批注」and `share-project` save with `scope: "project"`.
  - Updating an explicitly selected same-scope row sends its `scopeKey` and `expectedRevision`. Migrating a source asset or moving across scopes calls `migrateAnnotation` first, then `saveAnnotation` with the migrated row's `scopeKey`/`revision` and the editor's current `sceneAspectRatio`.
- Keyboard, focus, and host isolation:
  - `aria-labelledby` points at the filename heading; the editor temporarily sets `inert` on sibling nodes of the host lightbox and restores them on unmount. Focus is initially placed on the editor root, trapped with `Tab` / `Shift+Tab`, and restored to the trigger button on close.
  - `window` capture listeners isolate `ArrowLeft`/`ArrowRight` from the host lightbox while preserving textarea caret movement, Radix arrow navigation, and fabri-pix selection nudging. Wheel handling preserves `ScrollArea`/textarea scrolling and canvas zoom/pan while blocking host zoom on editor chrome and stopping bubble leakage.
  - `Escape` checks for open nested Radix poppers/menus/selects/dialogs first and lets them close themselves. Only then does it handle the editor's own close/clear confirmations or request close. No unconditional `document` `stopImmediatePropagation()` is used.
- Draft cache (`lib/draft-cache.ts`):
  - Stored in `localStorage` under `bb.image-markup.drafts.v1`. Each `MarkupDraftEntry` carries `projectId`, `threadId`, `scopeKey`, `assetKey`, `imageSrc`, `editorStateJson`, `items`, and `updatedAt`.
  - `draftKey` always includes `projectId` when available; isolation mode adds `threadId`. `findDraftForImage` matches both strong `assetKey` and weak/path/src fallbacks, and `rekeyDraft` upgrades a weak draft to a strong key without losing the latest snapshot.
  - Writes read and merge the latest storage payload first (tombstones preserve removals), so multiple tabs do not overwrite each other's drafts. `storage` events sync other tabs.
  - On `QuotaExceededError`, the oldest draft (excluding the just-written key) is evicted one by one with retries; if persistence still fails, the error is reported through `onError`/console while keeping the newest draft in memory.

## 5. Dual-Track Export & Non-Sending Add to chat

- **Composited PNG** (`composited`): renders base image + annotations at full resolution for universal multimodal model compatibility; `ensurePngBlob` verifies PNG magic bytes and re-encodes non-PNG bytes through a canvas instead of relabeling them.
- **Layered PNG** (`layered`): `exportLayeredImages` computes one crop/scene region and one target pixel size for both layers.
  - The overlay hides background/background color/overlay image and renders only annotations (excluding `blur_inner_part`, crop helpers, and transient objects).
  - The processed base keeps background/filters/clip/rotation/flip/output scaling but hides annotations; `baseLayerObjectFilter` retains only `blur_inner_part` raster patches so redactions are baked into the base image.
  - When the image has no crop, rotation, flip, resize, filter, background/overlay color, or blur, verified original bytes are reused (preserving original MIME). Otherwise the processed base is PNG with the same geometry as the overlay.
  - `canvas.toCanvasElement` is wrapped so a throw restores `elements.upper.ctx` (Fabric v6 otherwise leaves it undefined and breaks the canvas); all canvas state is restored in `finally`, and disposed/destroyed canvases are skipped.
- **Original bytes & MIME**: `exportOriginalBlob` validates magic bytes for both Blob and fetched sources, applies same-origin vs cross-origin fetch credentials, and returns the detected MIME instead of trusting `blob.type` or extensions.
- **Add to chat**: resolves and validates every blob (non-empty, ≤ 20 MiB) before the first `useSdk().projects.attachments.upload` call. By default (`includeTextQuote: false`), only image attachment(s) are inserted (preserving an explicit `userNote` when present); when `includeTextQuote: true`, numbered notes are formatted as a Markdown blockquote via `composer.replace(draft => experimental_appendQuoteToDraft(draft, quote, attachments))`. Never invokes `submit()`.
- **Download feedback**: layered download counts `started` vs failed outcomes for both files; only an all-`started` run reports full success, partial failures show an explicit success/failure count and filenames.
- **Proxy & SVG**: the server image proxy resolves addresses safely, enforces image Content-Type and byte limits, validates response bytes, and rejects active SVG/HTML payloads (scripts/event handlers/unverified bytes). When the browser cannot read bytes directly, browser-side magic-byte checks still reject non-image proxy payloads before they become `safeBlob`/`editorSrc`.
