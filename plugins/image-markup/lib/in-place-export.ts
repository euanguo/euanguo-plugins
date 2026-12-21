import type { Canvas } from "fabric";
import { detectImageMimeType } from "./browser-fingerprint.ts";
import { ensurePngBlob } from "./export-markup.ts";
import type { NormalizedAnnotationItem } from "./types.ts";

export type MarkupTool =
  | "select"
  | "circle"
  | "rectangle"
  | "arrow"
  | "draw"
  | "text"
  | "steps"
  | "redact"
  | "crop";

export interface ImageTransformState {
  /** Rotation in degrees (0, 90, 180, 270). */
  rotation: number;
  flipX: boolean;
  /** Normalized crop rect in post-rotation/flip [0..1] image space, or null for full image. */
  crop: NormalizedCropRect | null;
}

export interface NormalizedCropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PaintedImageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const DEFAULT_TRANSFORM_STATE: ImageTransformState = {
  rotation: 0,
  flipX: false,
  crop: null,
};

const MAX_EXPORT_PIXELS = 16_000_000;

export function normalizeRotation(deg: number): number {
  const m = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  return m;
}

export function isIdentityTransform(t: ImageTransformState): boolean {
  return (
    normalizeRotation(t.rotation) === 0 &&
    !t.flipX &&
    (!t.crop ||
      (t.crop.x <= 0.001 &&
        t.crop.y <= 0.001 &&
        t.crop.w >= 0.999 &&
        t.crop.h >= 0.999))
  );
}

/**
 * Computes the exact painted rectangle of an <img> element using object-contain
 * semantics so annotations stay pixel-locked to the image content.
 */
export function computePaintedImageRect(
  img: Pick<
    HTMLImageElement,
    "getBoundingClientRect" | "naturalWidth" | "naturalHeight"
  >,
): PaintedImageRect | null {
  const rect = img.getBoundingClientRect();
  if (rect.width <= 1 || rect.height <= 1) return null;
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (!nw || !nh) {
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }
  const boxRatio = rect.width / rect.height;
  const imgRatio = nw / nh;
  if (imgRatio > boxRatio) {
    const imgHeight = rect.width / imgRatio;
    return {
      left: rect.left,
      top: rect.top + (rect.height - imgHeight) / 2,
      width: rect.width,
      height: imgHeight,
    };
  }
  const width = rect.height * imgRatio;
  return {
    left: rect.left + (rect.width - width) / 2,
    top: rect.top,
    width,
    height: rect.height,
  };
}

export interface CropOutputDimensions {
  baseWidth: number;
  baseHeight: number;
  cropPxX: number;
  cropPxY: number;
  cropPxW: number;
  cropPxH: number;
  outWidth: number;
  outHeight: number;
}

export function computeExportDimensions(
  naturalWidth: number,
  naturalHeight: number,
  transform: ImageTransformState,
): CropOutputDimensions {
  const rot = normalizeRotation(transform.rotation);
  const swap = rot === 90 || rot === 270;
  const baseWidth = Math.max(1, swap ? naturalHeight : naturalWidth);
  const baseHeight = Math.max(1, swap ? naturalWidth : naturalHeight);

  const crop = transform.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const cx = Math.max(0, Math.min(0.99, crop.x));
  const cy = Math.max(0, Math.min(0.99, crop.y));
  const cw = Math.max(0.01, Math.min(1 - cx, crop.w));
  const ch = Math.max(0.01, Math.min(1 - cy, crop.h));

  const cropPxX = Math.round(cx * baseWidth);
  const cropPxY = Math.round(cy * baseHeight);
  const cropPxW = Math.max(1, Math.round(cw * baseWidth));
  const cropPxH = Math.max(1, Math.round(ch * baseHeight));

  let outWidth = cropPxW;
  let outHeight = cropPxH;
  const pixels = outWidth * outHeight;
  if (pixels > MAX_EXPORT_PIXELS) {
    const scale = Math.sqrt(MAX_EXPORT_PIXELS / pixels);
    outWidth = Math.max(1, Math.floor(outWidth * scale));
    outHeight = Math.max(1, Math.floor(outHeight * scale));
  }
  return {
    baseWidth,
    baseHeight,
    cropPxX,
    cropPxY,
    cropPxW,
    cropPxH,
    outWidth,
    outHeight,
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function isRedactObject(obj: unknown): boolean {
  if (!obj || typeof obj !== "object") return false;
  const rec = obj as { data?: { markupKind?: unknown } };
  return rec.data?.markupKind === "redact";
}

function objectMarkupKind(obj: unknown): NormalizedAnnotationItem["kind"] {
  if (!obj || typeof obj !== "object") return "other";
  const rec = obj as {
    type?: unknown;
    data?: { markupKind?: unknown };
  };
  const kind = rec.data?.markupKind;
  if (
    kind === "step" ||
    kind === "comment" ||
    kind === "text" ||
    kind === "circle" ||
    kind === "rectangle" ||
    kind === "arrow" ||
    kind === "line" ||
    kind === "draw" ||
    kind === "redact"
  ) {
    return kind;
  }
  const type = typeof rec.type === "string" ? rec.type.toLowerCase() : "";
  if (type === "ellipse" || type === "circle") return "circle";
  if (type === "rect") return "rectangle";
  if (type === "path") return "draw";
  if (type === "i-text" || type === "textbox" || type === "text") return "text";
  if (type === "line") return "line";
  return "other";
}

export function extractItemsFromOverlayCanvas(
  canvas: Canvas,
): NormalizedAnnotationItem[] {
  const width = Math.max(1, canvas.getWidth());
  const height = Math.max(1, canvas.getHeight());
  const items: NormalizedAnnotationItem[] = [];
  const objects = canvas.getObjects();
  let order = 1;
  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i];
    const kind = objectMarkupKind(obj);
    const bounds = obj.getBoundingRect();
    const rec = obj as unknown as {
      stroke?: unknown;
      fill?: unknown;
      text?: unknown;
      data?: { id?: unknown; note?: unknown; stepNumber?: unknown };
    };
    const id =
      typeof rec.data?.id === "string" && rec.data.id.trim()
        ? rec.data.id
        : `item-${order}`;
    const color =
      typeof rec.stroke === "string" && rec.stroke.startsWith("#")
        ? rec.stroke
        : typeof rec.fill === "string" && rec.fill.startsWith("#")
          ? rec.fill
          : null;
    const text =
      typeof rec.text === "string" && rec.text.trim()
        ? rec.text.trim()
        : typeof rec.data?.note === "string" && rec.data.note.trim()
          ? rec.data.note.trim()
          : kind === "step" && typeof rec.data?.stepNumber === "number"
            ? `步骤 ${rec.data.stepNumber}`
            : null;
    items.push({
      id,
      order,
      kind,
      x: clamp01((bounds.left + bounds.width / 2) / width),
      y: clamp01((bounds.top + bounds.height / 2) / height),
      w: clamp01(bounds.width / width),
      h: clamp01(bounds.height / height),
      color,
      text,
    });
    order++;
  }
  return items;
}

/**
 * Applies a genuine pixelated mosaic effect to a rectangular region on a 2D context.
 */
function applyMosaicRegion(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  canvasWidth: number,
  canvasHeight: number,
): void {
  const rx = Math.max(0, Math.floor(x));
  const ry = Math.max(0, Math.floor(y));
  const rw = Math.min(canvasWidth - rx, Math.ceil(w));
  const rh = Math.min(canvasHeight - ry, Math.ceil(h));
  if (rw <= 2 || rh <= 2) return;

  const block = Math.max(8, Math.round(Math.min(canvasWidth, canvasHeight) / 48));
  const smallW = Math.max(1, Math.ceil(rw / block));
  const smallH = Math.max(1, Math.ceil(rh / block));

  const temp = document.createElement("canvas");
  temp.width = smallW;
  temp.height = smallH;
  const tctx = temp.getContext("2d");
  if (!tctx) return;

  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(ctx.canvas, rx, ry, rw, rh, 0, 0, smallW, smallH);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(temp, 0, 0, smallW, smallH, rx, ry, rw, rh);
  ctx.restore();
}

function drawTransformedSource(
  source: HTMLImageElement,
  transform: ImageTransformState,
): HTMLCanvasElement {
  const nw = Math.max(1, source.naturalWidth || source.width);
  const nh = Math.max(1, source.naturalHeight || source.height);
  const dims = computeExportDimensions(nw, nh, transform);

  const full = document.createElement("canvas");
  full.width = dims.baseWidth;
  full.height = dims.baseHeight;
  const fctx = full.getContext("2d");
  if (!fctx) throw new Error("无法创建导出画布上下文");

  const rot = normalizeRotation(transform.rotation);
  fctx.save();
  fctx.translate(dims.baseWidth / 2, dims.baseHeight / 2);
  if (rot !== 0) {
    fctx.rotate((rot * Math.PI) / 180);
  }
  if (transform.flipX) {
    fctx.scale(-1, 1);
  }
  fctx.drawImage(source, -nw / 2, -nh / 2, nw, nh);
  fctx.restore();

  if (
    dims.cropPxX === 0 &&
    dims.cropPxY === 0 &&
    dims.cropPxW === dims.baseWidth &&
    dims.cropPxH === dims.baseHeight &&
    dims.outWidth === dims.baseWidth &&
    dims.outHeight === dims.baseHeight
  ) {
    return full;
  }

  const out = document.createElement("canvas");
  out.width = dims.outWidth;
  out.height = dims.outHeight;
  const octx = out.getContext("2d");
  if (!octx) throw new Error("无法创建裁剪画布上下文");
  octx.drawImage(
    full,
    dims.cropPxX,
    dims.cropPxY,
    dims.cropPxW,
    dims.cropPxH,
    0,
    0,
    dims.outWidth,
    dims.outHeight,
  );
  return out;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("PNG 导出失败（可能受跨域限制）"));
      }
    }, "image/png");
  });
}

function collectCachingEntries(
  obj: unknown,
  out: Array<{ obj: { objectCaching?: boolean }; prev: boolean }>,
): void {
  if (!obj || typeof obj !== "object") return;
  const rec = obj as {
    objectCaching?: boolean;
    getObjects?: () => unknown[];
  };
  if (typeof rec.objectCaching === "boolean") {
    out.push({ obj: rec, prev: rec.objectCaching });
    rec.objectCaching = false;
  }
  if (typeof rec.getObjects === "function") {
    for (const child of rec.getObjects()) {
      collectCachingEntries(child, out);
    }
  }
}

async function renderOverlayCanvas(
  canvas: Canvas,
  outWidth: number,
  outHeight: number,
  includeRedact: boolean,
): Promise<HTMLCanvasElement> {
  const srcWidth = Math.max(1, canvas.getWidth());
  const srcHeight = Math.max(1, canvas.getHeight());
  const scaleX = outWidth / srcWidth;
  const scaleY = outHeight / srcHeight;

  const hidden: Array<{ obj: { visible: boolean }; prev: boolean }> = [];
  const cachingOverrides: Array<{
    obj: { objectCaching?: boolean };
    prev: boolean;
  }> = [];
  for (const obj of canvas.getObjects()) {
    collectCachingEntries(obj, cachingOverrides);
    if (!includeRedact && isRedactObject(obj)) {
      hidden.push({ obj, prev: obj.visible });
      obj.visible = false;
    }
  }

  const prevBg = canvas.backgroundColor;
  const prevUpperCtx = (
    canvas as unknown as {
      elements?: { upper?: { ctx?: CanvasRenderingContext2D | null } };
    }
  ).elements?.upper?.ctx;
  const prevActive = canvas.getActiveObject();
  try {
    canvas.discardActiveObject();
    canvas.backgroundColor = "";
    const out = document.createElement("canvas");
    out.width = outWidth;
    out.height = outHeight;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("无法创建标注层画布上下文");
    const rendered = canvas.toCanvasElement(Math.max(scaleX, scaleY));
    ctx.drawImage(rendered, 0, 0, outWidth, outHeight);
    return out;
  } finally {
    const upper = (
      canvas as unknown as {
        elements?: { upper?: { ctx?: CanvasRenderingContext2D | null } };
      }
    ).elements?.upper;
    if (upper && !upper.ctx && prevUpperCtx) {
      upper.ctx = prevUpperCtx;
    }
    canvas.backgroundColor = prevBg;
    for (const entry of hidden) {
      entry.obj.visible = entry.prev;
    }
    for (const entry of cachingOverrides) {
      entry.obj.objectCaching = entry.prev;
    }
    if (prevActive) {
      try {
        canvas.setActiveObject(prevActive);
      } catch {
        // Ignore stale selection after disposal.
      }
    }
    try {
      canvas.renderAll();
    } catch {
      // Ignore if canvas is already disposed.
    }
  }
}

export async function exportInPlaceCompositedPng(params: {
  sourceImage: HTMLImageElement;
  canvas: Canvas | null;
  transform: ImageTransformState;
}): Promise<Blob> {
  const base = drawTransformedSource(params.sourceImage, params.transform);
  const ctx = base.getContext("2d");
  if (!ctx) throw new Error("无法创建合成画布上下文");

  if (params.canvas) {
    const cw = Math.max(1, params.canvas.getWidth());
    const ch = Math.max(1, params.canvas.getHeight());
    for (const obj of params.canvas.getObjects()) {
      if (!isRedactObject(obj)) continue;
      const b = obj.getBoundingRect();
      applyMosaicRegion(
        ctx,
        (b.left / cw) * base.width,
        (b.top / ch) * base.height,
        (b.width / cw) * base.width,
        (b.height / ch) * base.height,
        base.width,
        base.height,
      );
    }
    const overlay = await renderOverlayCanvas(
      params.canvas,
      base.width,
      base.height,
      false,
    );
    ctx.drawImage(overlay, 0, 0, base.width, base.height);
  }
  return ensurePngBlob(await canvasToPngBlob(base));
}

export async function exportInPlaceLayeredImages(params: {
  sourceImage: HTMLImageElement;
  sourceBlob?: Blob | null;
  canvas: Canvas | null;
  transform: ImageTransformState;
}): Promise<{ baseBlob: Blob; overlayBlob: Blob }> {
  const hasRedacts = Boolean(
    params.canvas?.getObjects().some((obj) => isRedactObject(obj)),
  );
  const baseCanvas = drawTransformedSource(params.sourceImage, params.transform);
  const bctx = baseCanvas.getContext("2d");
  if (!bctx) throw new Error("无法创建底图画布上下文");

  let baseBlob: Blob;
  if (
    !hasRedacts &&
    isIdentityTransform(params.transform) &&
    params.sourceBlob &&
    params.sourceBlob.size > 0
  ) {
    const head = new Uint8Array(await params.sourceBlob.slice(0, 64).arrayBuffer());
    const detected = detectImageMimeType(head);
    if (
      detected === "image/png" ||
      detected === "image/jpeg" ||
      detected === "image/gif" ||
      detected === "image/webp"
    ) {
      baseBlob = new Blob([params.sourceBlob], { type: detected });
    } else {
      baseBlob = await ensurePngBlob(await canvasToPngBlob(baseCanvas));
    }
  } else {
    if (params.canvas && hasRedacts) {
      const cw = Math.max(1, params.canvas.getWidth());
      const ch = Math.max(1, params.canvas.getHeight());
      for (const obj of params.canvas.getObjects()) {
        if (!isRedactObject(obj)) continue;
        const b = obj.getBoundingRect();
        applyMosaicRegion(
          bctx,
          (b.left / cw) * baseCanvas.width,
          (b.top / ch) * baseCanvas.height,
          (b.width / cw) * baseCanvas.width,
          (b.height / ch) * baseCanvas.height,
          baseCanvas.width,
          baseCanvas.height,
        );
      }
    }
    baseBlob = await ensurePngBlob(await canvasToPngBlob(baseCanvas));
  }

  let overlayBlob: Blob;
  if (params.canvas) {
    const overlayCanvas = await renderOverlayCanvas(
      params.canvas,
      baseCanvas.width,
      baseCanvas.height,
      false,
    );
    overlayBlob = await ensurePngBlob(await canvasToPngBlob(overlayCanvas));
  } else {
    const empty = document.createElement("canvas");
    empty.width = baseCanvas.width;
    empty.height = baseCanvas.height;
    overlayBlob = await ensurePngBlob(await canvasToPngBlob(empty));
  }

  return { baseBlob, overlayBlob };
}
