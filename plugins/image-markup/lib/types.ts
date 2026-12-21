import type {
  CROSS_THREAD_POLICIES,
  MATCH_KINDS,
  OUTPUT_MODES,
} from "./constants.ts";

export type OutputMode = (typeof OUTPUT_MODES)[number];
export type CrossThreadPolicy = (typeof CROSS_THREAD_POLICIES)[number];
export type MatchKind = (typeof MATCH_KINDS)[number];

export interface ImageFingerprintInput {
  /** Exact lowercase hex SHA-256 of raw image bytes (or normalized SVG text). */
  contentHash: string | null;
  /** 16-hex-char (64-bit) difference hash for perceptual similarity. */
  dHash: string | null;
  /** Normalized workspace-relative path or stable local path, if known. */
  canonicalPath: string | null;
  /** Query-stripped URL for weak fallback matching (e.g. CORS-blocked external images). */
  weakUrlKey: string | null;
  /** Display file name (e.g. "hero-v2.png"). */
  fileName: string | null;
  /** Natural image dimensions when available. */
  width: number | null;
  height: number | null;
  /** True for animated GIF or video frame snapshots. */
  frameTimestampMs: number | null;
  /** MIME type when known. */
  mimeType: string | null;
  /** True when the image came from a CORS-tainted external origin. */
  isCorsTainted: boolean;
}

export interface ImageOriginRef {
  threadId: string | null;
  sourceKind:
    | "markdown"
    | "attachment"
    | "file-preview"
    | "git-diff"
    | "tool-output"
    | "gallery"
    | "unknown";
  pathOrUrl: string | null;
  fileName: string | null;
  seenAt: number;
}

export interface NormalizedAnnotationItem {
  id: string;
  order: number;
  kind: "step" | "comment" | "text" | "circle" | "rectangle" | "arrow" | "line" | "draw" | "redact" | "other";
  /** Normalized [0..1] bounding box center/origin relative to uncropped image size. */
  x: number;
  y: number;
  w: number;
  h: number;
  color: string | null;
  text: string | null;
}

export type SaveScope = "auto" | "project" | "thread";

export interface ImageAnnotationAsset {
  /** Content-addressed identity: `sha256:<hex>` (or `url:<hex>` for weak bindings). */
  assetKey: string;
  /** Storage scope key: `proj::<assetKey>` for project-shared, `thr:<threadId>::<assetKey>` for thread-isolated. */
  scopeKey: string;
  projectId: string;
  threadId: string | null;
  contentHash: string | null;
  dHash: string | null;
  aspectRatio: number | null;
  /** Scene aspect ratio after any rotation/crop applied in the editor. */
  sceneAspectRatio?: number | null;
  width: number | null;
  height: number | null;
  mimeType: string | null;
  frameTimestampMs: number | null;
  canonicalPath: string | null;
  weakUrlKey: string | null;
  isWeakBinding: boolean;
  /** Current display name and all historical aliases discovered via content-hash hits. */
  fileName: string | null;
  aliases: string[];
  originRefs: ImageOriginRef[];
  /** Serialized editor JSON state (fabri-pix / Fabric.js JSON). */
  editorStateJson: Record<string, unknown>;
  /** Extracted normalized summary of annotations for notes & cross-ratio migration. */
  items: NormalizedAnnotationItem[];
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface ImageMatchResult {
  kind: MatchKind;
  asset: ImageAnnotationAsset | null;
  /** Hamming distance (0..64) when matched via dHash. */
  hammingDistance: number | null;
  /** True when the matched asset originated from another thread in the same project. */
  isCrossThread: boolean;
  /** Human-readable Chinese reason describing how the match was decided. */
  reason: string;
}

export interface ImageMarkupSettings {
  version: 1;
  defaultOutputMode: OutputMode;
  crossThreadPolicy: CrossThreadPolicy;
  dHashThreshold: number;
  maxAssets: number;
  retainUnsentDrafts: boolean;
  includeTextQuote: boolean;
  /** True when stored settings JSON was corrupt and defaults are active without auto-pruning. */
  degraded?: boolean;
  updatedAt: number;
}

export interface ProxyImageResult {
  ok: boolean;
  contentType: string | null;
  contentHash: string | null;
  base64: string | null;
  byteLength: number;
  error: string | null;
}

export interface MarkupDraftEntry {
  draftKey: string;
  projectId?: string | null;
  threadId?: string | null;
  scopeKey?: string | null;
  assetKey: string | null;
  fileName: string | null;
  imageSrc: string;
  editorStateJson: Record<string, unknown>;
  items: NormalizedAnnotationItem[];
  updatedAt: number;
}
