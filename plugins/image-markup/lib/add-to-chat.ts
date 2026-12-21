import {
  experimental_appendQuoteToDraft as sdkAppendQuoteToDraft,
  type ComposerAttachment,
  type ComposerDraftSnapshot,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import type {
  MatchKind,
  NormalizedAnnotationItem,
  OutputMode,
} from "./types.ts";

/** Matches the plugin's 20 MiB image proxy boundary so oversized blobs fail before any upload. */
export const MAX_MARKUP_UPLOAD_BYTES = 20 * 1024 * 1024;

const KIND_LABELS: Record<NormalizedAnnotationItem["kind"], string> = {
  step: "步骤",
  comment: "备注",
  text: "文字",
  circle: "圆/椭圆标记",
  rectangle: "矩形标记",
  arrow: "箭头",
  line: "直线",
  draw: "手绘",
  redact: "打码/模糊",
  other: "标记",
};

const MATCH_NOTES: Partial<Record<MatchKind, string>> = {
  similar: "注：批注由相似历史图片迁移，请核对位置。",
  path_overwritten: "注：同路径图片内容已更新，当前批注可能需要调整。",
  weak_url: "注：跨域受限，当前按 URL 弱绑定。",
};

export interface FormatMarkupQuoteInput {
  fileName: string | null | undefined;
  aliases?: readonly string[] | null;
  matchKind?: MatchKind | null;
  items: readonly NormalizedAnnotationItem[];
  outputMode: OutputMode;
  userNote?: string | null;
}

export interface MarkupUploadBlob {
  blob: Blob;
  fileName: string;
  mimeType?: string;
}

export type MarkupUploadBlobInput =
  | Blob
  | {
      blob: Blob;
      fileName?: string;
      name?: string;
      mimeType?: string;
    };

export interface UploadedMarkupAttachment {
  path: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
}

export type UploadMarkupAttachment = (input: {
  projectId: string;
  blob: Blob;
  fileName: string;
  mimeType: string;
}) => Promise<UploadedMarkupAttachment>;

export interface AddMarkupToComposerDraftInput {
  composer: Pick<PluginComposerApi, "replace" | "focus">;
  uploadAttachment: UploadMarkupAttachment;
  projectId: string;
  fileName: string;
  quote: string;
  blobs: readonly MarkupUploadBlobInput[];
  appendQuoteToDraft?: typeof sdkAppendQuoteToDraft;
}

function normalizeFileName(value: string | null | undefined): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return "未命名图片";
  const basename = trimmed.replace(/\\/gu, "/").split("/").pop() ?? "";
  return basename.trim() || "未命名图片";
}

function cleanAliasList(
  aliases: readonly string[] | null | undefined,
  currentName: string,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>([currentName]);
  for (const raw of aliases ?? []) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeSingleLine(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/gu, " ").trim();
}

function normalizeMultiline(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/gu, "\n").trim();
}

function truncateText(value: string, maxLength: number): string {
  return value.length > maxLength
    ? `${value.slice(0, Math.max(0, maxLength - 1))}…`
    : value;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(1, Math.max(0, value)) * 100);
}

function baseNameOf(fileName: string): string {
  const normalized = normalizeFileName(fileName);
  const lastDot = normalized.lastIndexOf(".");
  const base = lastDot > 0 ? normalized.slice(0, lastDot) : normalized;
  const sanitized = base.replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, "_").trim();
  return sanitized || "image";
}

function extensionForMime(mimeType: string | null | undefined): string {
  const normalized = (mimeType ?? "").toLowerCase();
  if (normalized.includes("jpeg") || normalized.includes("jpg")) return ".jpg";
  if (normalized.includes("webp")) return ".webp";
  if (normalized.includes("gif")) return ".gif";
  if (normalized.includes("svg")) return ".svg";
  return ".png";
}

function ensureFileNameExtension(
  fileName: string,
  mimeType: string | null | undefined,
): string {
  const normalized = normalizeFileName(fileName);
  if (/\.[a-z0-9]{1,8}$/iu.test(normalized)) return normalized;
  return `${normalized}${extensionForMime(mimeType)}`;
}

function resolveUploadBlob(
  input: MarkupUploadBlobInput,
  index: number,
  total: number,
  fallbackFileName: string,
): MarkupUploadBlob {
  const fallbackBase = baseNameOf(fallbackFileName);
  if (input instanceof Blob) {
    const mimeType = input.type || "image/png";
    const markupExtension =
      mimeType === "image/png" ? ".png" : extensionForMime(mimeType);
    const fileName =
      total === 1
        ? `${fallbackBase}-markup${markupExtension}`
        : index === 0
          ? ensureFileNameExtension(fallbackFileName, mimeType)
          : `${fallbackBase}-markup${markupExtension}`;
    return { blob: input, fileName, mimeType };
  }
  const blob = input.blob;
  const mimeType = input.mimeType ?? (blob.type || "image/png");
  const explicitName =
    input.fileName ?? input.name ?? (index === 0 ? fallbackFileName : "");
  const fileName =
    explicitName.trim() ||
    (total === 1
      ? `${fallbackBase}-markup.png`
      : index === 0
        ? ensureFileNameExtension(fallbackFileName, mimeType)
        : `${fallbackBase}-markup.png`);
  return { blob, fileName, mimeType };
}

function assertUploadableBlob(blob: Blob, fileName: string): void {
  if (
    !(blob instanceof Blob) &&
    (typeof blob !== "object" ||
      blob === null ||
      typeof (blob as Blob).size !== "number" ||
      typeof (blob as Blob).arrayBuffer !== "function")
  ) {
    throw new Error(`待上传的批注图片无效：${fileName}`);
  }
  if (!Number.isFinite(blob.size) || blob.size <= 0) {
    throw new Error(`待上传的批注图片为空：${fileName}`);
  }
  if (blob.size > MAX_MARKUP_UPLOAD_BYTES) {
    throw new Error(
      `待上传的批注图片超过 ${Math.round(
        MAX_MARKUP_UPLOAD_BYTES / (1024 * 1024),
      )} MiB 上限：${fileName}`,
    );
  }
}

function isMissingPluginRuntimeError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("needs the bb app's plugin runtime")
  );
}

function appendQuoteToDraftFallback(
  draft: ComposerDraftSnapshot,
  quote: string,
  attachments: readonly ComposerAttachment[],
): ComposerDraftSnapshot {
  const lines = quote.replace(/\r\n?/gu, "\n").split("\n");
  const trimmed = lines.join("\n").trim();
  let nextText = draft.text;
  if (trimmed) {
    const block = trimmed
      .split("\n")
      .map((line) => (line.length > 0 ? `> ${line}` : ">"))
      .join("\n");
    nextText =
      draft.text === ""
        ? `${block}\n`
        : `${draft.text}\n${block}\n`;
  }
  const mergedAttachments = mergeAttachmentsDedupe(
    draft.attachments,
    attachments,
  );
  return {
    ...draft,
    text: nextText,
    attachments: mergedAttachments,
  };
}

function appendQuoteToDraft(
  draft: ComposerDraftSnapshot,
  quote: string,
  attachments: readonly ComposerAttachment[],
  injected?: typeof sdkAppendQuoteToDraft,
): ComposerDraftSnapshot {
  if (injected) return injected(draft, quote, attachments);
  try {
    return sdkAppendQuoteToDraft(draft, quote, attachments);
  } catch (error) {
    if (isMissingPluginRuntimeError(error)) {
      return appendQuoteToDraftFallback(draft, quote, attachments);
    }
    throw error;
  }
}

export function formatMarkupQuote({
  fileName,
  aliases,
  matchKind,
  items,
  outputMode,
  userNote,
}: FormatMarkupQuoteInput): string {
  const cleanedAliases = (aliases ?? [])
    .map((alias) => (typeof alias === "string" ? alias.trim() : ""))
    .filter(Boolean);
  const currentName =
    (typeof fileName === "string" ? normalizeFileName(fileName) : "") ||
    cleanedAliases[0] ||
    "未命名图片";
  const historicalAliases = cleanAliasList(cleanedAliases, currentName);
  const aliasSummary =
    historicalAliases.length > 0
      ? `，曾用名：${historicalAliases.slice(0, 5).join("、")}${
          historicalAliases.length > 5
            ? ` 等 ${historicalAliases.length} 个`
            : ""
        }`
      : "";

  const lines: string[] = [`图片批注（${currentName}${aliasSummary}）`];
  const note = normalizeMultiline(userNote);
  if (note) lines.push(`整体备注：${note}`);

  const matchNote = matchKind ? MATCH_NOTES[matchKind] : undefined;
  if (matchNote) lines.push(matchNote);

  const sortedItems = [...items].sort((left, right) => {
    if (left.order !== right.order) return left.order - right.order;
    return 0;
  });
  if (sortedItems.length === 0) {
    if (!note) lines.push("未添加具体标注。");
  } else {
    sortedItems.forEach((item, index) => {
      const label = KIND_LABELS[item.kind] ?? "标记";
      const text = normalizeSingleLine(item.text);
      const position = `(${clampPercent(item.x)}%, ${clampPercent(item.y)}%)`;
      lines.push(
        `${index + 1}. [${label}] ${text ? truncateText(text, 240) : position}`,
      );
    });
  }

  if (outputMode === "layered") {
    lines.push(
      "已附原图与透明标注层，红圈/箭头仅指示位置，请不要将其保留在最终输出中。",
    );
  }

  // Callers pass this directly to experimental_appendQuoteToDraft, which adds
  // the leading "> " blockquote prefix to every line.
  return lines.join("\n");
}

export function mergeAttachmentsDedupe(
  existing: readonly ComposerAttachment[],
  additions: readonly ComposerAttachment[],
): ComposerAttachment[] {
  const seen = new Set<string>();
  const merged: ComposerAttachment[] = [];
  for (const attachment of [...existing, ...additions]) {
    if (!attachment || typeof attachment.path !== "string") continue;
    if (!attachment.path || seen.has(attachment.path)) continue;
    seen.add(attachment.path);
    merged.push(attachment);
  }
  return merged;
}

export async function addMarkupToComposerDraft({
  composer,
  uploadAttachment,
  projectId,
  fileName,
  quote,
  blobs,
  appendQuoteToDraft: injectedAppendQuoteToDraft,
}: AddMarkupToComposerDraftInput): Promise<ComposerAttachment[]> {
  const normalizedProjectId = projectId.trim();
  if (!normalizedProjectId) {
    throw new Error("当前页面没有项目上下文，无法把图片添加到聊天草稿");
  }

  if (!Array.isArray(blobs) || blobs.length === 0) {
    throw new Error("没有可上传的批注图片");
  }

  // Resolve and validate every blob before the first upload so a bad second
  // image cannot leave an orphaned first attachment behind.
  const prepared = blobs.map((input, index) => {
    const output = resolveUploadBlob(
      input,
      index,
      blobs.length,
      fileName,
    );
    const mimeType = output.mimeType ?? (output.blob.type || "image/png");
    assertUploadableBlob(output.blob, output.fileName);
    return { ...output, mimeType };
  });

  const attachments: ComposerAttachment[] = [];
  for (const output of prepared) {
    const uploaded = await uploadAttachment({
      projectId: normalizedProjectId,
      blob: output.blob,
      fileName: output.fileName,
      mimeType: output.mimeType,
    });
    if (!uploaded || typeof uploaded.path !== "string" || !uploaded.path) {
      throw new Error("上传批注图片失败：未返回文件路径");
    }
    const attachment: ComposerAttachment = {
      type: "localImage",
      path: uploaded.path,
      name: uploaded.name ?? output.fileName,
      mimeType: uploaded.mimeType ?? output.mimeType,
      sourceProjectId: normalizedProjectId,
      ...(uploaded.sizeBytes && uploaded.sizeBytes > 0
        ? { sizeBytes: uploaded.sizeBytes }
        : {}),
    };
    attachments.push(attachment);
  }

  composer.replace((draft) => {
    const nextAttachments = mergeAttachmentsDedupe(
      draft.attachments,
      attachments,
    );
    if (!quote.trim()) {
      return {
        ...draft,
        attachments: nextAttachments,
      };
    }
    return appendQuoteToDraft(
      draft,
      quote,
      nextAttachments,
      injectedAppendQuoteToDraft,
    );
  });
  // Deliberately never call composer.submit(): adding markup only populates
  // the composer draft for human review.
  composer.focus();
  return attachments;
}
