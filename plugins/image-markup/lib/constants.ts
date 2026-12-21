export const PLUGIN_ID = "image-markup";
export const STATE_CHANNEL = "image-markup:changed";

export const SCHEMA_VERSION = 1;
export const DEFAULT_MAX_ASSETS = 300;
export const DEFAULT_DHASH_THRESHOLD = 5;
export const MAX_IMAGE_PROXY_BYTES = 20 * 1024 * 1024; // 20 MiB
export const MAX_STATE_JSON_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_ITEMS_JSON_BYTES = 1 * 1024 * 1024; // 1 MiB
export const MAX_ANNOTATION_ITEMS = 256;
export const MAX_CORRUPT_BACKUP_ROWS = 50;
export const MAX_CORRUPT_BACKUP_CHARS = 8192;

export const OUTPUT_MODES = ["composited", "layered"] as const;
export const CROSS_THREAD_POLICIES = [
  "prompt",
  "share-project",
  "isolate-thread",
] as const;

export const MATCH_KINDS = [
  "exact",
  "similar",
  "path_overwritten",
  "weak_url",
  "none",
] as const;

export const DEFAULT_MARKUP_TOOLS = [
  "circle",
  "rectangle",
  "arrow",
  "line",
  "draw",
  "text",
  "steps",
  "comment",
  "redact",
  "crop",
  "transform",
] as const;

export const LOCAL_STORAGE_DRAFT_KEY = "bb.image-markup.drafts.v1";
export const LOCAL_STORAGE_SETTINGS_KEY = "bb.image-markup.settings.v1";

/** Neutral synthetic defaults — no hardcoded private URLs or host names. */
export const SIGNATURE_QUERY_PARAMS = new Set([
  "token",
  "sig",
  "signature",
  "expires",
  "expire",
  "exp",
  "auth",
  "key",
  "x-amz-signature",
  "x-amz-credential",
  "x-amz-date",
  "x-amz-expires",
  "x-amz-security-token",
  "x-amz-algorithm",
  "x-amz-signedheaders",
  "x-goog-signature",
  "x-goog-expires",
  "x-goog-date",
  "t",
  "v",
  "_",
  "ts",
  "timestamp",
  "nonce",
  "cachebust",
]);
