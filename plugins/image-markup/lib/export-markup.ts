import type { Canvas, FabricObject } from "fabric";
import type { ExportOptions } from "fabri-pix";
import { detectImageMimeType } from "./browser-fingerprint.ts";
import type { NormalizedAnnotationItem } from "./types.ts";

type AnnotationKind = NormalizedAnnotationItem["kind"];

interface BoundingBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface ExportRegion {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface PlainRecord {
  [key: string]: unknown;
}

const MAX_MULTIMODAL_PIXELS = 16_000_000;

const TRANSIENT_OR_HELPER_SHAPES = new Set([
  "blur_inner_part",
  "advanced_arrow_head",
  "temp_advanced_arrow",
  "temp_advanced_arrow_head",
  "temp_line_path",
  "comment_box_textbox",
  "rect_steps_creator",
  "text_steps_creator",
  "crop_rectangle",
  "crop_greyed_top",
  "crop_greyed_left",
  "crop_greyed_right",
  "crop_greyed_bottom",
]);

const OVERLAY_EXCLUDED_SHAPES = new Set([
  "blur_inner_part",
  "comment_box_textbox",
  "temp_advanced_arrow",
  "temp_advanced_arrow_head",
  "temp_line_path",
  "crop_rectangle",
  "crop_greyed_top",
  "crop_greyed_left",
  "crop_greyed_right",
  "crop_greyed_bottom",
]);

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

export interface MarkupExportEditor {
  canvas: Canvas | null;
  exportImage(options?: ExportOptions): Promise<Blob>;
  getNaturalSize?(): { width: number; height: number };
  getOutputSize?(): { width: number; height: number };
  getOutputScale?(): { x: number; y: number };
  getSceneSize?(): { width: number; height: number };
}

interface ShapeLike {
  type?: unknown;
  shapeType?: unknown;
  left?: unknown;
  top?: unknown;
  width?: unknown;
  height?: unknown;
  scaleX?: unknown;
  scaleY?: unknown;
  angle?: unknown;
  originX?: unknown;
  originY?: unknown;
  stroke?: unknown;
  fill?: unknown;
  text?: unknown;
  test?: unknown;
  id?: unknown;
  order?: unknown;
  excludeFromExport?: unknown;
  helper?: unknown;
  transient?: unknown;
  visible?: unknown;
  objects?: unknown;
  getBoundingRect?: () => BoundingBox;
}

function isRecord(value: unknown): value is PlainRecord {
  return typeof value === "object" && value !== null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : null;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function roundUnit(value: number): number {
  return Math.round(clampUnit(value) * 100_000) / 100_000;
}

function positiveDimension(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

function mapShapeKind(
  shapeType: string | null,
  fabricType: string | null,
): AnnotationKind {
  const normalizedShape = shapeType?.toLowerCase() ?? null;
  switch (normalizedShape) {
    case "circle":
    case "ellipse":
      return "circle";
    case "rectangle":
    case "rect":
      return "rectangle";
    case "arrow":
    case "advanced_arrow":
      return "arrow";
    case "line":
    case "line_path":
      return "line";
    case "draw":
      return "draw";
    case "text":
      return "text";
    case "step":
    case "steps":
    case "steps_creator":
      return "step";
    case "comment":
    case "comment_box":
      return "comment";
    case "blur":
    case "redact":
      return "redact";
    default:
      break;
  }

  const normalizedType = fabricType?.toLowerCase() ?? null;
  if (normalizedType === "rect" || normalizedType === "rectangle") {
    return "rectangle";
  }
  if (normalizedType === "circle" || normalizedType === "ellipse") {
    return "circle";
  }
  if (normalizedType === "line") return "line";
  if (normalizedType === "path" || normalizedType === "polyline") {
    return "draw";
  }
  if (
    normalizedType === "itext" ||
    normalizedType === "textbox" ||
    normalizedType === "text"
  ) {
    return "text";
  }
  return "other";
}

function childObjects(raw: unknown): unknown[] {
  if (!isRecord(raw)) return [];
  if (Array.isArray(raw.objects)) return raw.objects;
  if (Array.isArray(raw._objects)) return raw._objects;
  const getObjects = raw.getObjects;
  if (typeof getObjects === "function") {
    try {
      const result = (getObjects as () => unknown[]).call(raw);
      return Array.isArray(result) ? result : [];
    } catch {
      return [];
    }
  }
  return [];
}

function objectBoxFromSerialized(shape: ShapeLike): BoundingBox | null {
  let width = Math.abs(finiteNumber(shape.width) ?? 0);
  let height = Math.abs(finiteNumber(shape.height) ?? 0);
  const children = childObjects(shape);
  if ((width === 0 || height === 0) && children.length > 0) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const child of children) {
      if (!isRecord(child)) continue;
      const box = objectBoxFromSerialized(child as ShapeLike);
      if (!box) continue;
      minX = Math.min(minX, box.left);
      minY = Math.min(minY, box.top);
      maxX = Math.max(maxX, box.left + box.width);
      maxY = Math.max(maxY, box.top + box.height);
    }
    if (Number.isFinite(minX) && Number.isFinite(minY)) {
      width = maxX - minX;
      height = maxY - minY;
    }
  }

  const scaleX = Math.abs(finiteNumber(shape.scaleX) ?? 1);
  const scaleY = Math.abs(finiteNumber(shape.scaleY) ?? 1);
  const scaledWidth = width * scaleX;
  const scaledHeight = height * scaleY;
  const left = finiteNumber(shape.left) ?? 0;
  const top = finiteNumber(shape.top) ?? 0;
  const originX = stringValue(shape.originX) ?? "left";
  const originY = stringValue(shape.originY) ?? "top";
  const centerX =
    originX === "center"
      ? left
      : originX === "right"
        ? left - scaledWidth / 2
        : left + scaledWidth / 2;
  const centerY =
    originY === "center"
      ? top
      : originY === "bottom"
        ? top - scaledHeight / 2
        : top + scaledHeight / 2;

  const angle = finiteNumber(shape.angle) ?? 0;
  const radians = (angle * Math.PI) / 180;
  const rotatedWidth =
    Math.abs(scaledWidth * Math.cos(radians)) +
    Math.abs(scaledHeight * Math.sin(radians));
  const rotatedHeight =
    Math.abs(scaledWidth * Math.sin(radians)) +
    Math.abs(scaledHeight * Math.cos(radians));
  return {
    left: centerX - rotatedWidth / 2,
    top: centerY - rotatedHeight / 2,
    width: rotatedWidth,
    height: rotatedHeight,
  };
}

function objectBox(raw: unknown): BoundingBox | null {
  if (!isRecord(raw)) return null;
  const shape = raw as ShapeLike;
  if (typeof shape.getBoundingRect === "function") {
    try {
      const bounds = shape.getBoundingRect();
      if (
        Number.isFinite(bounds.left) &&
        Number.isFinite(bounds.top) &&
        Number.isFinite(bounds.width) &&
        Number.isFinite(bounds.height)
      ) {
        return bounds;
      }
    } catch {
      // Fall through to serialized geometry.
    }
  }
  return objectBoxFromSerialized(shape);
}

function meaningfulColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower === "transparent" ||
    lower === "none" ||
    /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)$/u.test(
      lower,
    )
  ) {
    return null;
  }
  return trimmed.slice(0, 64);
}

function objectColor(shape: ShapeLike, kind: AnnotationKind): string | null {
  const test = isRecord(shape.test) ? shape.test : null;
  const candidates =
    kind === "text" || kind === "comment" || kind === "step"
      ? [
          shape.fill,
          test?.fill,
          test?.textColor,
          shape.stroke,
        ]
      : [
          shape.stroke,
          shape.fill,
          test?.fill,
          test?.stroke,
        ];
  for (const candidate of candidates) {
    const color = meaningfulColor(candidate);
    if (color) return color;
  }
  return null;
}

function collectObjectText(raw: unknown, depth = 0): string | null {
  if (depth > 4 || !isRecord(raw)) return null;
  const direct = stringValue(raw.text);
  if (direct) return direct;

  if (isRecord(raw.test)) {
    const testText = stringValue(raw.test.text);
    if (testText) return testText;
  }

  const parts: string[] = [];
  for (const child of childObjects(raw)) {
    const childText = collectObjectText(child, depth + 1);
    if (childText) parts.push(childText);
  }
  if (parts.length > 0) {
    return parts.join(" ").replace(/\s+/gu, " ").trim();
  }
  return null;
}

function shouldIgnoreObject(shape: ShapeLike): boolean {
  if (shape.helper === true || shape.transient === true) return true;
  if (shape.excludeFromExport === true) return true;
  const shapeType = stringValue(shape.shapeType)?.toLowerCase();
  return shapeType ? TRANSIENT_OR_HELPER_SHAPES.has(shapeType) : false;
}

function isFabricCanvas(value: unknown): value is Canvas {
  return (
    isRecord(value) &&
    typeof (value as { getObjects?: unknown }).getObjects === "function"
  );
}

function resolveObjects(
  canvasOrJson: Canvas | PlainRecord | null | undefined,
): unknown[] {
  if (!canvasOrJson) return [];
  if (isFabricCanvas(canvasOrJson)) {
    try {
      return canvasOrJson.getObjects() as unknown[];
    } catch {
      return [];
    }
  }
  return Array.isArray(canvasOrJson.objects) ? canvasOrJson.objects : [];
}

export function extractNormalizedItemsFromCanvas(
  canvasOrJson: Canvas | PlainRecord | null | undefined,
  imgWidth: number,
  imgHeight: number,
): NormalizedAnnotationItem[] {
  const width =
    positiveDimension(imgWidth) ??
    (isFabricCanvas(canvasOrJson)
      ? positiveDimension(canvasOrJson.getWidth())
      : null);
  const height =
    positiveDimension(imgHeight) ??
    (isFabricCanvas(canvasOrJson)
      ? positiveDimension(canvasOrJson.getHeight())
      : null);
  if (!width || !height) return [];

  const rawObjects = resolveObjects(canvasOrJson);
  const collected: Array<{
    item: NormalizedAnnotationItem;
    sourceIndex: number;
  }> = [];
  const usedIds = new Map<string, number>();

  rawObjects.forEach((raw, sourceIndex) => {
    if (!isRecord(raw)) return;
    const shape = raw as ShapeLike;
    if (shouldIgnoreObject(shape)) return;

    const box = objectBox(raw);
    if (!box) return;

    const shapeType = stringValue(shape.shapeType);
    const fabricType = stringValue(shape.type);
    const kind = mapShapeKind(shapeType, fabricType);
    const centerX = box.left + box.width / 2;
    const centerY = box.top + box.height / 2;
    const declaredOrder = finiteNumber(shape.order);
    const order =
      declaredOrder !== null && declaredOrder >= 0
        ? Math.trunc(declaredOrder)
        : sourceIndex;

    const baseId =
      stringValue(shape.id)?.slice(0, 120) ?? `item-${sourceIndex + 1}`;
    const idCount = (usedIds.get(baseId) ?? 0) + 1;
    usedIds.set(baseId, idCount);
    const id = idCount === 1 ? baseId : `${baseId}-${idCount}`.slice(0, 128);

    const text = collectObjectText(raw);
    collected.push({
      sourceIndex,
      item: {
        id,
        order,
        kind,
        x: roundUnit(centerX / width),
        y: roundUnit(centerY / height),
        w: roundUnit(box.width / width),
        h: roundUnit(box.height / height),
        color: objectColor(shape, kind),
        text: text ? text.slice(0, 4000) : null,
      },
    });
  });

  return collected
    .sort((left, right) => {
      if (left.item.order !== right.item.order) {
        return left.item.order - right.item.order;
      }
      return left.sourceIndex - right.sourceIndex;
    })
    .map((entry) => entry.item);
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIGNATURE.length) return false;
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (bytes[index] !== PNG_SIGNATURE[index]) return false;
  }
  return true;
}

async function reencodeBlobToPng(blob: Blob): Promise<Blob | null> {
  if (typeof document === "undefined") return null;

  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.drawImage(bitmap, 0, 0);
        return await canvasToPngBlob(canvas);
      } finally {
        bitmap.close?.();
      }
    } catch {
      // Fall back to HTMLImageElement decoding below.
    }
  }

  if (
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  ) {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const element = document.createElement("img");
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error("image decode failed"));
        element.src = objectUrl;
      });
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth || image.width;
      canvas.height = image.naturalHeight || image.height;
      if (canvas.width <= 0 || canvas.height <= 0) return null;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(image, 0, 0);
      return await canvasToPngBlob(canvas);
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  return null;
}

/**
 * Ensures the returned blob's bytes are a real PNG (not merely relabeled).
 * Non-PNG bytes are decoded and re-encoded through a canvas; environments
 * without canvas support fail loudly instead of returning mislabeled bytes.
 */
export async function ensurePngBlob(blob: Blob): Promise<Blob> {
  if (blob.size === 0) {
    throw new Error("导出的 PNG 为空");
  }
  const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  if (isPngBytes(header)) {
    return blob.type === "image/png"
      ? blob
      : new Blob([blob], { type: "image/png" });
  }
  const reencoded = await reencodeBlobToPng(blob);
  if (!reencoded) {
    throw new Error("导出结果不是有效的 PNG 数据");
  }
  const reencodedHeader = new Uint8Array(
    await reencoded.slice(0, 16).arrayBuffer(),
  );
  if (!isPngBytes(reencodedHeader)) {
    throw new Error("导出结果重编码为 PNG 失败");
  }
  return reencoded.type === "image/png"
    ? reencoded
    : new Blob([reencoded], { type: "image/png" });
}

export async function exportCompositedPng(
  editor: Pick<MarkupExportEditor, "exportImage">,
): Promise<Blob> {
  const blob = await editor.exportImage({ format: "png" });
  if (!(blob instanceof Blob)) {
    throw new Error("导出结果不是有效的图片数据");
  }
  return ensurePngBlob(blob);
}

function backgroundSceneSize(background: FabricObject | undefined): {
  width: number;
  height: number;
} | null {
  if (!background) return null;
  const width = Math.abs(
    (finiteNumber(background.width) ?? 0) *
      Math.abs(finiteNumber(background.scaleX) ?? 1),
  );
  const height = Math.abs(
    (finiteNumber(background.height) ?? 0) *
      Math.abs(finiteNumber(background.scaleY) ?? 1),
  );
  if (width <= 0 || height <= 0) return null;
  const radians =
    ((finiteNumber(background.angle) ?? 0) * Math.PI) / 180;
  return {
    width:
      Math.abs(width * Math.cos(radians)) +
      Math.abs(height * Math.sin(radians)),
    height:
      Math.abs(width * Math.sin(radians)) +
      Math.abs(height * Math.cos(radians)),
  };
}

function exportRegion(
  canvas: Canvas,
  editor: MarkupExportEditor,
): ExportRegion | null {
  const clip = canvas.clipPath;
  if (clip) {
    const width = Math.abs(
      (finiteNumber(clip.width) ?? 0) *
        Math.abs(finiteNumber(clip.scaleX) ?? 1),
    );
    const height = Math.abs(
      (finiteNumber(clip.height) ?? 0) *
        Math.abs(finiteNumber(clip.scaleY) ?? 1),
    );
    if (width > 0 && height > 0) {
      return {
        left: finiteNumber(clip.left) ?? 0,
        top: finiteNumber(clip.top) ?? 0,
        width,
        height,
      };
    }
  }

  const scene =
    editor.getSceneSize?.() ?? backgroundSceneSize(canvas.backgroundImage);
  if (!scene || scene.width <= 0 || scene.height <= 0) return null;
  return {
    left: 0,
    top: 0,
    width: scene.width,
    height: scene.height,
  };
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), "image/png");
    } catch {
      resolve(null);
    }
  });
}

interface LayerGeometry {
  region: ExportRegion;
  targetWidth: number;
  targetHeight: number;
}

interface UpperCanvasElements {
  ctx?: CanvasRenderingContext2D;
  el?: {
    isConnected?: boolean;
    getContext?: (contextId: "2d") => CanvasRenderingContext2D | null;
  };
}

interface CanvasLikeWithState {
  disposed?: unknown;
  destroyed?: unknown;
  elements?: { upper?: UpperCanvasElements };
  backgroundColor?: unknown;
  overlayColor?: unknown;
  overlayImage?: unknown;
  getObjects?: () => unknown[];
}

function isCanvasDisposed(canvas: unknown): boolean {
  if (!isRecord(canvas)) return true;
  const candidate = canvas as CanvasLikeWithState;
  if (candidate.disposed === true || candidate.destroyed === true) return true;
  const upperEl = candidate.elements?.upper?.el;
  if (isRecord(upperEl) && upperEl.isConnected === false) return true;
  return false;
}

/**
 * Fabric v6's Canvas.toCanvasElement clears `elements.upper.ctx` before
 * rendering and only restores it after a normal return. If rendering throws,
 * `upper.ctx` stays undefined and the live canvas becomes unusable. Restore it
 * explicitly and skip disposed canvases.
 */
function safeToCanvasElement(
  canvas: Canvas,
  multiplier: number,
  options: {
    left: number;
    top: number;
    width: number;
    height: number;
    filter: (object: unknown) => boolean;
  },
): HTMLCanvasElement | null {
  if (isCanvasDisposed(canvas)) return null;
  const upper = (canvas as unknown as CanvasLikeWithState).elements?.upper;
  const previousUpperCtx = upper?.ctx;
  try {
    return canvas.toCanvasElement(multiplier, options);
  } finally {
    if (upper && (upper.ctx === undefined || upper.ctx === null)) {
      const restored =
        previousUpperCtx ??
        (typeof upper.el?.getContext === "function"
          ? upper.el.getContext("2d") ?? undefined
          : undefined);
      if (restored) {
        upper.ctx = restored;
      }
    }
  }
}

export function overlayLayerObjectFilter(object: unknown): boolean {
  if (!isRecord(object)) return true;
  const shape = object as ShapeLike;
  if (shape.visible === false) return false;
  if (shape.transient === true) return false;
  const shapeType = stringValue(shape.shapeType)?.toLowerCase();
  return !shapeType || !OVERLAY_EXCLUDED_SHAPES.has(shapeType);
}

/**
 * Processed base layer: hide every annotation (including crop/selection
 * helpers) but keep `blur_inner_part` raster patches so redactions are baked
 * into the base image rather than lost in the transparent overlay.
 */
export function baseLayerObjectFilter(object: unknown): boolean {
  if (!isRecord(object)) return false;
  const shape = object as ShapeLike;
  if (shape.visible === false) return false;
  const shapeType = stringValue(shape.shapeType)?.toLowerCase();
  return shapeType === "blur_inner_part";
}

export function canReuseOriginalLayeredBase(
  canvas: Canvas,
  editor: Pick<
    MarkupExportEditor,
    "getNaturalSize" | "getOutputScale" | "getOutputSize"
  >,
): boolean {
  const background = canvas.backgroundImage;
  if (!background) return false;
  if (canvas.clipPath) return false;
  const angle =
    (((finiteNumber(background.angle) ?? 0) % 360) + 360) % 360;
  if (angle > 0.001 && angle < 359.999) return false;
  if (background.flipX || background.flipY) return false;

  const outputScale = editor.getOutputScale?.() ?? { x: 1, y: 1 };
  if (
    Math.abs(outputScale.x - 1) > 0.001 ||
    Math.abs(outputScale.y - 1) > 0.001
  ) {
    return false;
  }
  const naturalSize = editor.getNaturalSize?.();
  if (
    naturalSize &&
    naturalSize.width * naturalSize.height > MAX_MULTIMODAL_PIXELS
  ) {
    return false;
  }
  const outputSize = editor.getOutputSize?.();
  if (
    naturalSize &&
    outputSize &&
    (Math.abs(naturalSize.width - outputSize.width) > 1 ||
      Math.abs(naturalSize.height - outputSize.height) > 1)
  ) {
    return false;
  }

  const filters = (
    background as unknown as { filters?: unknown[] }
  ).filters;
  const fpFilters = (
    background as unknown as { fpFilters?: Record<string, unknown> }
  ).fpFilters;
  if (Array.isArray(filters) && filters.length > 0) return false;
  if (
    fpFilters &&
    typeof fpFilters === "object" &&
    Object.keys(fpFilters).length > 0
  ) {
    return false;
  }

  const state = canvas as unknown as CanvasLikeWithState;
  if (
    typeof state.backgroundColor === "string" &&
    state.backgroundColor.trim() &&
    state.backgroundColor.trim().toLowerCase() !== "transparent"
  ) {
    return false;
  }
  if (state.overlayImage) return false;
  if (
    typeof state.overlayColor === "string" &&
    state.overlayColor.trim() &&
    state.overlayColor.trim().toLowerCase() !== "transparent"
  ) {
    return false;
  }

  const objects =
    typeof state.getObjects === "function" ? state.getObjects() : [];
  for (const object of objects) {
    if (!isRecord(object)) continue;
    const shapeType = stringValue(
      (object as ShapeLike).shapeType,
    )?.toLowerCase();
    if (shapeType === "blur_inner_part" || shapeType === "blur") {
      return false;
    }
  }
  return true;
}

function computeLayerGeometry(
  canvas: Canvas,
  editor: MarkupExportEditor,
): LayerGeometry | null {
  const region = exportRegion(canvas, editor);
  if (!region) return null;

  const backgroundScaleX = Math.abs(
    finiteNumber(canvas.backgroundImage?.scaleX) ?? 1,
  ) || 1;
  const backgroundScaleY = Math.abs(
    finiteNumber(canvas.backgroundImage?.scaleY) ?? 1,
  ) || 1;
  const outputScale = editor.getOutputScale?.() ?? { x: 1, y: 1 };
  const naturalSize = editor.getNaturalSize?.();
  const outputSize = editor.getOutputSize?.();

  let targetWidth = Math.max(
    1,
    Math.round(
      (region.width / backgroundScaleX) * Math.max(0.01, outputScale.x),
    ),
  );
  let targetHeight = Math.max(
    1,
    Math.round(
      (region.height / backgroundScaleY) * Math.max(0.01, outputScale.y),
    ),
  );
  if (outputSize && outputSize.width > 0 && outputSize.height > 0) {
    targetWidth = Math.max(1, Math.round(outputSize.width));
    targetHeight = Math.max(1, Math.round(outputSize.height));
  } else if (
    naturalSize &&
    naturalSize.width > 0 &&
    naturalSize.height > 0
  ) {
    targetWidth = Math.max(
      1,
      Math.round(naturalSize.width * Math.max(0.01, outputScale.x)),
    );
    targetHeight = Math.max(
      1,
      Math.round(naturalSize.height * Math.max(0.01, outputScale.y)),
    );
  }

  const pixelCount = targetWidth * targetHeight;
  if (pixelCount > MAX_MULTIMODAL_PIXELS) {
    const shrink = Math.sqrt(MAX_MULTIMODAL_PIXELS / pixelCount);
    targetWidth = Math.max(1, Math.floor(targetWidth * shrink));
    targetHeight = Math.max(1, Math.floor(targetHeight * shrink));
  }
  return { region, targetWidth, targetHeight };
}

async function renderLayerPng(
  canvas: Canvas,
  geometry: LayerGeometry,
  options: {
    hideBackground: boolean;
    filter: (object: unknown) => boolean;
  },
): Promise<Blob | null> {
  if (isCanvasDisposed(canvas)) return null;
  const { region, targetWidth, targetHeight } = geometry;
  const previousBackgroundImage = canvas.backgroundImage;
  const previousBackgroundColor = canvas.backgroundColor;
  const previousOverlayColor = canvas.overlayColor;
  const previousOverlayImage = canvas.overlayImage;
  const previousWidth = canvas.width;
  const previousHeight = canvas.height;
  const privateCanvas = canvas as unknown as {
    skipControlsDrawing?: boolean;
  };
  const previousSkipControlsDrawing = privateCanvas.skipControlsDrawing;
  const previousEnableRetinaScaling = canvas.enableRetinaScaling;
  const previousViewport = [
    ...canvas.viewportTransform,
  ] as typeof canvas.viewportTransform;

  try {
    if (options.hideBackground) {
      canvas.backgroundImage = undefined;
      canvas.backgroundColor = "";
      canvas.overlayColor = "";
      canvas.overlayImage = undefined;
    }
    canvas.setViewportTransform([1, 0, 0, 1, 0, 0]);

    const scaleX = targetWidth / region.width;
    const scaleY = targetHeight / region.height;
    const sourceScale = Math.max(scaleX, scaleY);
    const sourceCanvas = safeToCanvasElement(canvas, sourceScale, {
      left: region.left,
      top: region.top,
      width: region.width,
      height: region.height,
      filter: options.filter,
    });
    if (!sourceCanvas) return null;

    let finalCanvas = sourceCanvas;
    if (
      Math.abs(sourceCanvas.width - targetWidth) > 1 ||
      Math.abs(sourceCanvas.height - targetHeight) > 1
    ) {
      const stretched = document.createElement("canvas");
      stretched.width = targetWidth;
      stretched.height = targetHeight;
      const context = stretched.getContext("2d");
      if (!context) return null;
      context.clearRect(0, 0, targetWidth, targetHeight);
      context.imageSmoothingEnabled = true;
      context.drawImage(
        sourceCanvas,
        0,
        0,
        sourceCanvas.width,
        sourceCanvas.height,
        0,
        0,
        targetWidth,
        targetHeight,
      );
      finalCanvas = stretched;
    }

    const blob = await canvasToPngBlob(finalCanvas);
    return blob ? await ensurePngBlob(blob) : null;
  } catch {
    return null;
  } finally {
    if (!isCanvasDisposed(canvas)) {
      canvas.backgroundImage = previousBackgroundImage;
      canvas.backgroundColor = previousBackgroundColor;
      canvas.overlayColor = previousOverlayColor;
      canvas.overlayImage = previousOverlayImage;
      canvas.width = previousWidth;
      canvas.height = previousHeight;
      privateCanvas.skipControlsDrawing = previousSkipControlsDrawing;
      canvas.enableRetinaScaling = previousEnableRetinaScaling;
      canvas.setViewportTransform(previousViewport);
      canvas.calcViewportBoundaries?.();
      canvas.requestRenderAll?.();
    }
  }
}

export async function exportTransparentOverlayPng(
  editor: MarkupExportEditor,
): Promise<Blob | null> {
  const canvas = editor.canvas;
  if (
    !canvas ||
    !canvas.backgroundImage
  ) {
    return null;
  }
  if (isCanvasDisposed(canvas)) return null;
  const geometry = computeLayerGeometry(canvas, editor);
  if (!geometry) return null;
  return renderLayerPng(canvas, geometry, {
    hideBackground: true,
    filter: overlayLayerObjectFilter,
  });
}

export interface LayeredExportOptions {
  /** Verified original bytes or URL; reused when no geometry/filters/blur apply. */
  originalSource?: string | Blob | null;
}

export interface LayeredExportResult {
  base: Blob;
  overlay: Blob;
  baseMode: "original" | "processed";
}

/**
 * Exports a layered pair with identical pixel geometry. The overlay is always
 * rendered from the same region/target size; the base reuses original bytes
 * only when no crop/rotation/flip/resize/filter/blur requires reprocessing.
 * When a redaction blur patch exists, it is baked into the processed base.
 */
export async function exportLayeredImages(
  editor: MarkupExportEditor,
  options: LayeredExportOptions = {},
): Promise<LayeredExportResult | null> {
  const canvas = editor.canvas;
  if (
    !canvas ||
    !canvas.backgroundImage
  ) {
    return null;
  }
  if (isCanvasDisposed(canvas)) return null;
  const geometry = computeLayerGeometry(canvas, editor);
  if (!geometry) return null;

  const overlay = await renderLayerPng(canvas, geometry, {
    hideBackground: true,
    filter: overlayLayerObjectFilter,
  });
  if (!overlay) return null;

  if (
    canReuseOriginalLayeredBase(canvas, editor) &&
    options.originalSource != null
  ) {
    const original = await exportOriginalBlob(options.originalSource);
    if (original && original.size > 0) {
      return { base: original, overlay, baseMode: "original" };
    }
  }

  const base = await renderLayerPng(canvas, geometry, {
    hideBackground: false,
    filter: baseLayerObjectFilter,
  });
  if (!base) return null;
  return { base, overlay, baseMode: "processed" };
}

function imageBlobFromBytes(bytes: Uint8Array, mimeType: string): Blob {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return new Blob([buffer], { type: mimeType });
}

function fetchOptionsForImage(src: string): RequestInit | undefined {
  let url: URL;
  try {
    const base =
      typeof window !== "undefined" && window.location?.href
        ? window.location.href
        : "http://example.invalid/";
    url = new URL(src, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.origin === new URL(base).origin
      ? { credentials: "same-origin", cache: "force-cache" }
      : { mode: "cors", credentials: "omit", cache: "force-cache" };
  } catch {
    return undefined;
  }
}

export async function exportOriginalBlob(
  src: string | Blob | null | undefined,
): Promise<Blob | null> {
  if (src == null) return null;
  try {
    let bytes: Uint8Array;
    let originalBlob: Blob | null = null;
    if (src instanceof Blob) {
      if (src.size === 0) return null;
      originalBlob = src;
      bytes = new Uint8Array(await src.arrayBuffer());
    } else if (typeof src === "string" && src.trim()) {
      const response = await fetch(src, fetchOptionsForImage(src));
      if (!response.ok) return null;
      const blob = await response.blob();
      if (blob.size === 0) return null;
      bytes = new Uint8Array(await blob.arrayBuffer());
    } else {
      return null;
    }
    const mimeType = detectImageMimeType(bytes);
    if (!mimeType) return null;
    if (originalBlob) {
      return originalBlob.type === mimeType
        ? originalBlob
        : new Blob([originalBlob], { type: mimeType });
    }
    return imageBlobFromBytes(bytes, mimeType);
  } catch {
    return null;
  }
}

export async function copyImageBlobToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (typeof navigator === "undefined") return false;
    const clipboard = navigator.clipboard;
    const ClipboardItemCtor = (
      globalThis as {
        ClipboardItem?: typeof ClipboardItem;
      }
    ).ClipboardItem;
    if (
      !clipboard ||
      typeof clipboard.write !== "function" ||
      typeof ClipboardItemCtor !== "function"
    ) {
      return false;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const mimeType =
      detectImageMimeType(bytes) ??
      (blob.type && blob.type.startsWith("image/") ? blob.type : null);
    if (!mimeType) return false;
    const supports = (
      ClipboardItemCtor as unknown as {
        supports?: (type: string) => boolean;
      }
    ).supports;
    if (typeof supports === "function" && !supports(mimeType)) {
      return false;
    }
    const clipboardBlob =
      blob.type === mimeType
        ? blob
        : new Blob([blob], { type: mimeType });
    await clipboard.write([
      new ClipboardItemCtor({ [mimeType]: clipboardBlob }),
    ]);
    return true;
  } catch {
    return false;
  }
}
