import {
  experimental_saveFile,
  experimental_showErrorToast,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { Point } from "fabric";
import {
  ImageEditor,
  SCENE_REFERENCE_SIZE,
  type ButtonProps as FabriButtonProps,
  type EditorAction,
  type EditorComponents,
  type EditorLabels,
  type EditorLayout,
  type ImageEditorController,
  type ImageEditorProps,
  type SelectProps as FabriSelectProps,
  type SliderProps as FabriSliderProps,
} from "fabri-pix";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { toast } from "sonner";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Slider } from "@bb-ui/slider";
import { Textarea } from "@bb-ui/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@bb-ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import {
  addMarkupToComposerDraft,
  formatMarkupQuote,
  type MarkupUploadBlob,
  type UploadMarkupAttachment,
} from "../lib/add-to-chat.ts";
import type {
  ImageElementContext,
  ImageFingerprintResult,
} from "../lib/browser-fingerprint.ts";
import { DEFAULT_MARKUP_TOOLS } from "../lib/constants.ts";
import {
  rekeyDraft,
  resolveDraftKey,
  type MarkupDraftCache,
} from "../lib/draft-cache.ts";
import {
  copyImageBlobToClipboard,
  exportCompositedPng,
  exportLayeredImages,
  extractNormalizedItemsFromCanvas,
} from "../lib/export-markup.ts";
import {
  deriveAssetKey,
  deriveScopeKey,
} from "../lib/image-identity.ts";
import type {
  ImageAnnotationAsset,
  ImageFingerprintInput,
  ImageMarkupSettings,
  ImageMatchResult,
  MarkupDraftEntry,
  MatchKind,
  NormalizedAnnotationItem,
  OutputMode,
  SaveScope,
} from "../lib/types.ts";
import { SimilarMatchBanner } from "./SimilarMatchBanner.tsx";

const NOTE_STATE_KEY = "__imageMarkupNote";
const LOAD_TIMEOUT_MS = 20_000;

const MARKUP_TOOLS: string[] = [...DEFAULT_MARKUP_TOOLS];
const MARKUP_ACTIONS: EditorAction[] = [];
const MARKUP_LAYOUT: EditorLayout = {
  menu: "left",
  header: "top",
  toolbar: "bottom",
  contextPanel: "bottom",
  actions: "none",
};

const MARKUP_LABELS: NonNullable<ImageEditorProps["labels"]> = {
  undo: "撤销",
  redo: "重做",
  history: "历史记录",
  zoomIn: "放大",
  zoomOut: "缩小",
  fit: "适应窗口",
  pan: "拖动画布",
  reset: "重置",
  cancel: "取消",
  save: "导出",
  exportJson: "导出 JSON",
  delete: "删除",
  more: "更多",
  fill: "填充",
  stroke: "描边",
  text: "文字",
  size: "大小",
  bold: "加粗",
  italic: "斜体",
  alignLeft: "左对齐",
  alignCenter: "水平居中",
  alignRight: "右对齐",
  stepNumber: "步骤编号",
  initialState: "初始状态",
  created: "新增",
  modified: "修改",
  deleted: "删除",
  cropApplied: "已裁剪",
  cropRemoved: "已取消裁剪",
  imageEdited: "已调整图片",
  loading: "正在加载图片…",
  underline: "下划线",
  strikethrough: "删除线",
  font: "字体",
  color: "颜色",
  rotateLeft: "向左旋转",
  rotateRight: "向右旋转",
  rotation: "旋转角度",
  flipHorizontal: "水平翻转",
  flipVertical: "垂直翻转",
  resetImage: "重置旋转",
  ratio: "裁剪比例",
  ratioCustom: "自由",
  ratioSquare: "正方形",
  apply: "应用",
  load: "加载图片",
  deleteAll: "清空标注",
  clearFilters: "清除",
  duplicate: "复制",
  bringForward: "上移一层",
  sendBackward: "下移一层",
  bringToFront: "置于顶层",
  sendToBack: "置于底层",
  opacity: "不透明度",
  shadow: "阴影",
  dashed: "虚线",
  cornerRadius: "圆角",
  width: "宽度",
  height: "高度",
  keepAspect: "保持比例",
  originalSize: "原始尺寸",
  resetAdjustments: "重置调整",
  tools: {
    circle: "圆 / 椭圆",
    rectangle: "矩形",
    arrow: "箭头",
    line: "直线",
    draw: "画笔",
    text: "文字",
    steps: "编号步骤",
    comment: "备注气泡",
    redact: "打码模糊",
    crop: "裁剪",
    transform: "旋转 / 翻转",
    shapes: "形状",
  },
  menus: {
    annotate: "标注",
    crop: "裁剪",
    transform: "旋转翻转",
    redact: "打码模糊",
  },
};

function MarkupButton({
  active,
  danger,
  slot: _slot,
  className: _className,
  style: _style,
  title,
  type = "button",
  ...props
}: FabriButtonProps) {
  return (
    <Button
      {...props}
      type={type}
      variant={danger ? "destructive" : active ? "secondary" : "ghost"}
      size="sm"
      aria-label={props["aria-label"] ?? title}
      aria-pressed={active}
    />
  );
}

function MarkupSlider({
  value,
  min,
  max,
  step = 1,
  onChange,
  onChangeComplete,
  "aria-label": ariaLabel,
}: FabriSliderProps) {
  const safeValue =
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : min;
  return (
    <div className="flex w-32 items-center">
      <Slider
        min={min}
        max={max}
        step={step}
        value={[safeValue]}
        onValueChange={(values) => {
          const first = values[0];
          if (typeof first === "number") onChange(first);
        }}
        onValueCommit={(values) => {
          const first = values[0];
          if (typeof first === "number") onChangeComplete?.(first);
        }}
        aria-label={ariaLabel}
      />
    </div>
  );
}

function MarkupSelect({
  value,
  options,
  onChange,
  "aria-label": ariaLabel,
}: FabriSelectProps) {
  return (
    <div className="w-40">
      <Select value={value ?? ""} onValueChange={onChange}>
        <SelectTrigger aria-label={ariaLabel}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const MARKUP_COMPONENTS: Partial<EditorComponents> = {
  Button: MarkupButton,
  Slider: MarkupSlider,
  Select: MarkupSelect,
};

export interface ImageMarkupEditorLaunch {
  src: string;
  context: ImageElementContext;
  fingerprintResult: ImageFingerprintResult;
  match: ImageMatchResult | null;
  settings: ImageMarkupSettings;
  existingAsset: ImageAnnotationAsset | null;
  draft: MarkupDraftEntry | null;
  draftKey: string;
  projectId: string | null;
  threadId: string | null;
}

export interface SaveMarkupAnnotationInput {
  editorStateJson: Record<string, unknown>;
  items: NormalizedAnnotationItem[];
  scope?: SaveScope;
  scopeKey?: string;
  sceneAspectRatio?: number | null;
  expectedRevision?: number;
}

export interface MigrateMarkupAnnotationInput {
  sourceAssetKey: string;
  sourceScopeKey?: string;
  targetScope?: SaveScope;
  expectedRevision?: number;
}

export interface ImageMarkupEditorProps {
  launch: ImageMarkupEditorLaunch;
  draftCache: MarkupDraftCache;
  composer: PluginComposerApi | null;
  uploadAttachment: UploadMarkupAttachment;
  onClose: () => void;
  onSaved: (asset: ImageAnnotationAsset | null) => void;
  onReprepare?: () => Promise<ImageFingerprintResult | null>;
  saveAnnotation?: (
    input: SaveMarkupAnnotationInput,
  ) => Promise<ImageAnnotationAsset>;
  migrateAnnotation?: (
    input: MigrateMarkupAnnotationInput,
  ) => Promise<ImageAnnotationAsset>;
  /** Parent can invoke this before an external host close to flush drafts. */
  flushDraftRef?: MutableRefObject<(() => void) | null>;
}

type BusyState = "download" | "copy" | "save" | "add" | "migrate" | null;

interface InitialEditorData {
  editorState: Record<string, unknown>;
  items: NormalizedAnnotationItem[];
  userNote: string;
  draftKey: string;
  bannerMatch: ImageMatchResult | null;
  quoteMatchKind: MatchKind;
  usedCrossThread: boolean;
  hasDraft: boolean;
  activeAsset: ImageAnnotationAsset | null;
  migratedAsset: ImageAnnotationAsset | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function sanitizeEditorState(
  state: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...state };
  if (isRecord(next.backgroundImage)) {
    const background = { ...next.backgroundImage };
    delete background.src;
    next.backgroundImage = background;
  }
  let cloned: unknown;
  try {
    cloned = JSON.parse(JSON.stringify(next)) as unknown;
  } catch {
    cloned = next;
  }
  if (!isRecord(cloned)) return {};
  return cloned;
}

function readUserNote(state: Record<string, unknown>): string {
  const note = state[NOTE_STATE_KEY];
  return typeof note === "string" ? note.trim() : "";
}

function withUserNote(
  state: Record<string, unknown>,
  note: string | null | undefined,
): Record<string, unknown> {
  const trimmed = typeof note === "string" ? note.trim() : "";
  const next = { ...state };
  if (trimmed) {
    next[NOTE_STATE_KEY] = trimmed;
  } else {
    delete next[NOTE_STATE_KEY];
  }
  return next;
}

function deriveTargetAssetKey(
  fingerprint: ImageFingerprintInput,
): string | null {
  try {
    return deriveAssetKey(fingerprint).assetKey;
  } catch {
    return null;
  }
}

function createWeakMatch(): ImageMatchResult {
  return {
    kind: "weak_url",
    asset: null,
    hammingDistance: null,
    isCrossThread: false,
    reason: "跨域受限，当前为 URL 弱绑定",
  };
}

function resolveInitialData(
  launch: ImageMarkupEditorLaunch,
): InitialEditorData {
  const fingerprint = launch.fingerprintResult.fingerprint;
  const weak =
    !fingerprint.contentHash && Boolean(fingerprint.weakUrlKey);
  const match = launch.match;
  const matchedAsset = match?.asset ?? null;
  const isPromptCrossThread =
    Boolean(match?.isCrossThread) &&
    launch.settings.crossThreadPolicy === "prompt" &&
    (match?.kind === "exact" || match?.kind === "weak_url");
  const isIsolatedCrossThread =
    Boolean(match?.isCrossThread) &&
    launch.settings.crossThreadPolicy === "isolate-thread";

  if (launch.draft) {
    const note = readUserNote(launch.draft.editorStateJson);
    const sameTargetAsset =
      matchedAsset &&
      (match?.kind === "exact" || match?.kind === "weak_url")
        ? matchedAsset
        : null;
    const canUseMatchedAsset =
      Boolean(sameTargetAsset) &&
      !isPromptCrossThread &&
      !isIsolatedCrossThread;
    return {
      editorState: sanitizeEditorState(launch.draft.editorStateJson),
      items: launch.draft.items,
      userNote: note,
      draftKey: launch.draft.draftKey,
      bannerMatch: isIsolatedCrossThread
        ? null
        : weak
          ? (match?.kind === "weak_url" ? match : createWeakMatch())
          : null,
      quoteMatchKind: weak ? "weak_url" : "none",
      usedCrossThread: Boolean(
        canUseMatchedAsset && match?.isCrossThread,
      ),
      hasDraft: true,
      activeAsset: canUseMatchedAsset ? sameTargetAsset : null,
      migratedAsset: null,
    };
  }

  const autoLoad =
    Boolean(matchedAsset) &&
    (match?.kind === "exact" || match?.kind === "weak_url") &&
    !isPromptCrossThread &&
    !isIsolatedCrossThread;

  if (autoLoad && matchedAsset && match) {
    const note = readUserNote(matchedAsset.editorStateJson);
    return {
      editorState: sanitizeEditorState(matchedAsset.editorStateJson),
      items: matchedAsset.items,
      userNote: note,
      draftKey: launch.draftKey,
      bannerMatch:
        match.kind === "weak_url"
          ? match
          : weak
            ? createWeakMatch()
            : null,
      quoteMatchKind: match.kind,
      usedCrossThread: match.isCrossThread,
      hasDraft: false,
      activeAsset: matchedAsset,
      migratedAsset: null,
    };
  }

  return {
    editorState: {},
    items: [],
    userNote: "",
    draftKey: launch.draftKey,
    bannerMatch: isIsolatedCrossThread
      ? null
      : match && match.kind !== "none"
        ? match
        : weak
          ? createWeakMatch()
          : null,
    quoteMatchKind: match?.kind === "weak_url" ? "weak_url" : "none",
    usedCrossThread: false,
    hasDraft: false,
    activeAsset: null,
    migratedAsset: null,
  };
}

function getAssetSceneSize(
  asset: ImageAnnotationAsset,
): { width: number; height: number } | null {
  const background = asset.editorStateJson.backgroundImage;
  if (isRecord(background)) {
    const width =
      Math.abs(finiteNumber(background.width) ?? 0) *
      Math.abs(finiteNumber(background.scaleX) ?? 1);
    const height =
      Math.abs(finiteNumber(background.height) ?? 0) *
      Math.abs(finiteNumber(background.scaleY) ?? 1);
    if (width > 0 && height > 0) {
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
  }
  if (asset.width && asset.height) {
    const scale = Math.min(
      SCENE_REFERENCE_SIZE.width / asset.width,
      SCENE_REFERENCE_SIZE.height / asset.height,
    );
    return {
      width: asset.width * scale,
      height: asset.height * scale,
    };
  }
  return null;
}

function transformCanvasAnnotations(
  editor: ImageEditorController,
  sourceScene: { width: number; height: number },
  targetScene: { width: number; height: number },
): void {
  const canvas = editor.canvas;
  if (
    !canvas ||
    sourceScene.width <= 0 ||
    sourceScene.height <= 0 ||
    targetScene.width <= 0 ||
    targetScene.height <= 0
  ) {
    return;
  }
  if (
    Math.abs(sourceScene.width - targetScene.width) <= 0.01 &&
    Math.abs(sourceScene.height - targetScene.height) <= 0.01
  ) {
    return;
  }

  const sourceAspect = sourceScene.width / sourceScene.height;
  const targetAspect = targetScene.width / targetScene.height;
  const containScaleX =
    targetAspect > sourceAspect ? sourceAspect / targetAspect : 1;
  const containScaleY =
    targetAspect < sourceAspect ? targetAspect / sourceAspect : 1;
  const widthRatio =
    (targetScene.width / sourceScene.width) * containScaleX;
  const heightRatio =
    (targetScene.height / sourceScene.height) * containScaleY;

  const mapCenter = (x: number, y: number) => {
    const normalizedX = x / sourceScene.width;
    const normalizedY = y / sourceScene.height;
    return {
      x:
        (0.5 + (normalizedX - 0.5) * containScaleX) *
        targetScene.width,
      y:
        (0.5 + (normalizedY - 0.5) * containScaleY) *
        targetScene.height,
    };
  };

  for (const object of canvas.getObjects()) {
    const center = object.getCenterPoint();
    const mapped = mapCenter(center.x, center.y);
    object.set({
      scaleX: (object.scaleX ?? 1) * widthRatio,
      scaleY: (object.scaleY ?? 1) * heightRatio,
    });
    object.setPositionByOrigin(
      new Point(mapped.x, mapped.y),
      "center",
      "center",
    );
    object.setCoords();
    const shapeType = (object as unknown as { shapeType?: string }).shapeType;
    if (shapeType === "blur") {
      object.fire("modified");
    }
  }

  const clip = canvas.clipPath;
  if (clip) {
    const clipWidth = Math.abs(
      (clip.width ?? 0) * (clip.scaleX ?? 1),
    );
    const clipHeight = Math.abs(
      (clip.height ?? 0) * (clip.scaleY ?? 1),
    );
    const clipCenterX = (clip.left ?? 0) + clipWidth / 2;
    const clipCenterY = (clip.top ?? 0) + clipHeight / 2;
    const mappedCenter = mapCenter(clipCenterX, clipCenterY);
    const nextWidth = clipWidth * widthRatio;
    const nextHeight = clipHeight * heightRatio;
    clip.set({
      left: mappedCenter.x - nextWidth / 2,
      top: mappedCenter.y - nextHeight / 2,
      width: nextWidth,
      height: nextHeight,
      scaleX: 1,
      scaleY: 1,
    });
    clip.setCoords();
  }

  canvas.requestRenderAll();
}

function snapshotSignature(snapshot: {
  state: Record<string, unknown>;
  items: NormalizedAnnotationItem[];
}): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (isRecord(value)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(value).sort()) {
        sorted[key] = stable(value[key]);
      }
      return sorted;
    }
    return value;
  };
  try {
    return JSON.stringify({
      state: stable(snapshot.state),
      items: stable(snapshot.items),
    });
  } catch {
    return "";
  }
}

function sceneAspectRatioOf(
  editor: ImageEditorController | null,
): number | null {
  if (!editor) return null;
  try {
    const scene = editor.getSceneSize();
    if (
      typeof scene.width === "number" &&
      typeof scene.height === "number" &&
      Number.isFinite(scene.width) &&
      Number.isFinite(scene.height) &&
      scene.width > 0 &&
      scene.height > 0
    ) {
      return scene.width / scene.height;
    }
  } catch {
    // Fall through to null.
  }
  return null;
}

const EDITABLE_OR_RADIX_SELECTOR = [
  "textarea",
  "input:not([type='hidden']):not([type='button']):not([type='submit']):not([type='reset'])",
  "[contenteditable='true']",
  "[role='textbox']",
  "[role='combobox']",
  "[role='listbox']",
  "[role='menu']",
  "[role='menuitem']",
  "[role='option']",
  "[role='slider']",
  "[data-radix-popper-content-wrapper]",
].join(",");

const RADIX_OVERLAY_SELECTOR = [
  "[role='listbox']",
  "[role='menu']",
  "[data-radix-menu-content]",
  "[data-slot='dialog-content']",
].join(",");

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "button:not([disabled])",
  "iframe",
  "object",
  "embed",
  "[contenteditable='true']",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function isVisibleElement(element: Element): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.hidden || element.getAttribute("aria-hidden") === "true") {
    return false;
  }
  const style = window.getComputedStyle(element);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.visibility === "collapse"
  ) {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isInsideElement(root: HTMLElement | null, target: EventTarget | null) {
  return Boolean(
    root && target instanceof Node && root.contains(target),
  );
}

function isEditableOrRadixTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest(EDITABLE_OR_RADIX_SELECTOR));
}

function isRadixOverlayTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      "[data-radix-popper-content-wrapper], [role='listbox'], [role='menu']",
    ),
  );
}

function hasOpenNestedRadixOverlay(root?: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  for (const wrapper of document.querySelectorAll<HTMLElement>(
    "[data-radix-popper-content-wrapper]",
  )) {
    if (root && (wrapper === root || wrapper.contains(root))) continue;
    const content = wrapper.firstElementChild;
    if (!content) continue;
    if (content.getAttribute("role") === "tooltip") continue;
    if (content.querySelector(":scope > [role='tooltip']")) continue;
    if (content.getAttribute("data-state") === "closed") continue;
    if (isVisibleElement(wrapper)) return true;
  }
  const candidates = document.querySelectorAll<HTMLElement>(
    RADIX_OVERLAY_SELECTOR,
  );
  for (const candidate of candidates) {
    if (root && (candidate === root || candidate.contains(root))) continue;
    if (candidate.getAttribute("data-state") === "closed") continue;
    if (isVisibleElement(candidate)) return true;
  }
  return false;
}

function isInsideCanvasStage(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(".fp-stage-canvas, .canvas-container, canvas"),
  );
}

function isScrollableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      "textarea, input, [contenteditable='true'], [data-radix-scroll-area-viewport], [role='listbox'], [role='menu']",
    )
  ) {
    return true;
  }
  let current: Element | null = target;
  while (current && current !== document.body) {
    const style = window.getComputedStyle(current);
    const canScrollY =
      /(auto|scroll|overlay)/u.test(style.overflowY) &&
      current.scrollHeight > current.clientHeight + 1;
    const canScrollX =
      /(auto|scroll|overlay)/u.test(style.overflowX) &&
      current.scrollWidth > current.clientWidth + 1;
    if (canScrollY || canScrollX) return true;
    current = current.parentElement;
  }
  return false;
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const focusables: HTMLElement[] = [];
  for (const element of root.querySelectorAll<HTMLElement>(
    FOCUSABLE_SELECTOR,
  )) {
    if (!isVisibleElement(element)) continue;
    if (element.closest("[inert]")) continue;
    if (element.getAttribute("aria-disabled") === "true") continue;
    focusables.push(element);
  }
  return focusables;
}

function baseNameOf(fileName: string | null | undefined): string {
  const raw =
    (fileName ?? "")
      .replace(/\\/gu, "/")
      .split("/")
      .pop()
      ?.trim() ?? "";
  const withoutExt = raw.replace(/\.[a-z0-9]{1,8}$/iu, "");
  const sanitized = withoutExt
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, "_")
    .trim();
  return (sanitized || "image").slice(0, 100);
}

function normalizeOriginalFileName(
  fileName: string | null | undefined,
  mimeType: string,
): string {
  const raw =
    (fileName ?? "")
      .replace(/\\/gu, "/")
      .split("/")
      .pop()
      ?.trim() ?? "";
  const fallbackExtension =
    mimeType === "image/jpeg"
      ? ".jpg"
      : mimeType === "image/webp"
        ? ".webp"
        : mimeType === "image/gif"
          ? ".gif"
          : ".png";
  if (!raw) return `image${fallbackExtension}`;
  if (/\.[a-z0-9]{1,8}$/iu.test(raw)) return raw.slice(0, 120);
  return `${raw.slice(0, 110)}${fallbackExtension}`;
}

export function ImageMarkupEditor({
  launch,
  draftCache,
  composer,
  uploadAttachment,
  onClose,
  onSaved,
  onReprepare,
  saveAnnotation,
  migrateAnnotation,
  flushDraftRef,
}: ImageMarkupEditorProps) {
  const editorTitleId = useId();
  const [initial] = useState(() => resolveInitialData(launch));
  const [targetAssetKey] = useState(() =>
    deriveTargetAssetKey(launch.fingerprintResult.fingerprint),
  );

  const [renderSource, setRenderSource] = useState(
    launch.fingerprintResult,
  );
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [items, setItems] = useState<NormalizedAnnotationItem[]>(
    initial.items,
  );
  const latestItemsRef = useRef<NormalizedAnnotationItem[]>(initial.items);
  const [userNote, setUserNote] = useState(initial.userNote);
  const userNoteRef = useRef(initial.userNote);
  const [outputMode, setOutputMode] = useState<OutputMode>(
    launch.settings.defaultOutputMode,
  );
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [hasDraft, setHasDraft] = useState(initial.hasDraft);
  const [usedCrossThread, setUsedCrossThread] = useState(
    initial.usedCrossThread,
  );
  const [bannerMatch, setBannerMatch] = useState<ImageMatchResult | null>(
    initial.bannerMatch,
  );
  const [quoteMatchKind, setQuoteMatchKind] = useState<MatchKind>(
    initial.quoteMatchKind,
  );
  const [busy, setBusy] = useState<BusyState>(null);
  const busyRef = useRef<BusyState>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const clearConfirmOpenRef = useRef(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const closeConfirmOpenRef = useRef(false);
  const [editorMountKey, setEditorMountKey] = useState(0);

  const editorRef = useRef<ImageEditorController | null>(null);
  const latestStateRef = useRef<Record<string, unknown>>(
    withUserNote(initial.editorState, initial.userNote),
  );
  const draftKeyRef = useRef(initial.draftKey);
  const activeAssetRef = useRef<ImageAnnotationAsset | null>(
    initial.activeAsset,
  );
  const migratedAssetRef = useRef<ImageAnnotationAsset | null>(
    initial.migratedAsset,
  );
  const explicitScopeRef = useRef<"project" | "thread" | null>(null);
  const explicitReuseRef = useRef(false);
  const independentRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inertElementsRef = useRef<
    Array<{ element: HTMLElement; wasInert: boolean }>
  >([]);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  readyRef.current = ready;
  dirtyRef.current = dirty;
  busyRef.current = busy;
  clearConfirmOpenRef.current = clearConfirmOpen;
  closeConfirmOpenRef.current = closeConfirmOpen;

  const isWeakBinding = !renderSource.fingerprint.contentHash;
  const bindingLabel = isWeakBinding
    ? "URL 弱绑定"
    : usedCrossThread
      ? "跨线程复用"
      : "精确 SHA-256";
  const fileName =
    launch.context.fileName ??
    renderSource.fingerprint.fileName ??
    "未命名图片";

  const computeDraftScope = useCallback((): "project" | "thread" => {
    if (explicitScopeRef.current === "thread") return "thread";
    if (explicitScopeRef.current === "project") return "project";
    return launch.settings.crossThreadPolicy === "share-project"
      ? "project"
      : "thread";
  }, [launch.settings.crossThreadPolicy]);

  const computeScopeKey = useCallback(
    (assetKey: string | null, scope: "project" | "thread"): string | null => {
      if (!assetKey) return null;
      try {
        return deriveScopeKey({
          assetKey,
          threadId: launch.threadId,
          scope,
        });
      } catch {
        return scope === "thread" && launch.threadId?.trim()
          ? `thr:${launch.threadId.trim()}::${assetKey}`
          : `proj::${assetKey}`;
      }
    },
    [launch.threadId],
  );

  const computeDraftKey = useCallback((): string => {
    const scope = computeDraftScope();
    const scopeKey = computeScopeKey(targetAssetKey, scope);
    return resolveDraftKey({
      assetKey: targetAssetKey,
      weakUrlKey: renderSource.fingerprint.weakUrlKey,
      canonicalPath: renderSource.fingerprint.canonicalPath,
      imageSrc: launch.src,
      projectId: launch.projectId,
      threadId: launch.threadId,
      scope,
      scopeKey,
    });
  }, [
    computeDraftScope,
    computeScopeKey,
    launch.projectId,
    launch.src,
    launch.threadId,
    renderSource.fingerprint.canonicalPath,
    renderSource.fingerprint.weakUrlKey,
    targetAssetKey,
  ]);

  const persistDraft = useCallback(
    (
      state: Record<string, unknown>,
      nextItems: NormalizedAnnotationItem[],
      noteOverride?: string,
    ) => {
      const note = noteOverride ?? userNoteRef.current;
      const stateWithNote = withUserNote(state, note);
      latestStateRef.current = stateWithNote;
      latestItemsRef.current = nextItems;
      const scope = computeDraftScope();
      const scopeKey = computeScopeKey(targetAssetKey, scope);
      const nextDraftKey = computeDraftKey();
      const nextEntry: MarkupDraftEntry = {
        draftKey: nextDraftKey,
        projectId: launch.projectId,
        threadId: launch.threadId,
        scopeKey,
        assetKey: targetAssetKey,
        fileName: launch.context.fileName,
        imageSrc: launch.src,
        editorStateJson: stateWithNote,
        items: nextItems,
        updatedAt: Date.now(),
      };
      const previousKey = draftKeyRef.current;
      if (
        previousKey &&
        previousKey !== nextDraftKey &&
        draftCache.get(previousKey)
      ) {
        rekeyDraft(draftCache, previousKey, nextEntry);
      } else {
        draftCache.set(nextEntry);
      }
      draftKeyRef.current = nextDraftKey;
      setHasDraft(true);
    },
    [
      computeDraftKey,
      computeDraftScope,
      computeScopeKey,
      draftCache,
      launch.context.fileName,
      launch.projectId,
      launch.src,
      launch.threadId,
      targetAssetKey,
    ],
  );

  const removeDraftEntries = useCallback(() => {
    const activeScope = computeDraftScope();
    const keys = new Set<string>();
    if (draftKeyRef.current) keys.add(draftKeyRef.current);
    const currentKey = resolveDraftKey({
      assetKey: targetAssetKey,
      weakUrlKey: renderSource.fingerprint.weakUrlKey,
      canonicalPath: renderSource.fingerprint.canonicalPath,
      imageSrc: launch.src,
      projectId: launch.projectId,
      threadId: launch.threadId,
      scope: activeScope,
      scopeKey: computeScopeKey(targetAssetKey, activeScope),
    });
    keys.add(currentKey);
    if (launch.draftKey && launch.draftKey === currentKey) {
      keys.add(launch.draftKey);
    }
    if (launch.draft?.draftKey && launch.draft.draftKey === currentKey) {
      keys.add(launch.draft.draftKey);
    }
    for (const key of keys) {
      draftCache.remove(key);
    }
  }, [
    computeDraftScope,
    computeScopeKey,
    draftCache,
    launch.draft?.draftKey,
    launch.draftKey,
    launch.projectId,
    launch.src,
    launch.threadId,
    renderSource.fingerprint.canonicalPath,
    renderSource.fingerprint.weakUrlKey,
    targetAssetKey,
  ]);

  const handleEditorReady = useCallback(
    (editor: ImageEditorController) => {
      editorRef.current = editor;
      readyRef.current = true;
      setReady(true);
      setLoadError(null);
    },
    [],
  );

  const handleEditorError = useCallback((error: unknown) => {
    if (readyRef.current) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "图片标注操作失败",
      });
      return;
    }
    const message =
      error instanceof Error && error.message.trim()
        ? error.message
        : "无法加载图片";
    readyRef.current = false;
    setReady(false);
    setLoadError(message);
  }, []);

  const handleEditorChange = useCallback(
    (json: Record<string, unknown>) => {
      if (busyRef.current) return;
      const editor = editorRef.current;
      const sanitized = sanitizeEditorState(json);
      const state = withUserNote(sanitized, userNoteRef.current);
      latestStateRef.current = state;
      const scene = editor?.getSceneSize?.() ?? {
        width: renderSource.fingerprint.width ?? 1,
        height: renderSource.fingerprint.height ?? 1,
      };
      const nextItems = extractNormalizedItemsFromCanvas(
        editor?.canvas ?? sanitized,
        scene.width,
        scene.height,
      );
      latestItemsRef.current = nextItems;
      setItems(nextItems);
      setDirty(true);
      dirtyRef.current = true;
      if (launch.settings.retainUnsentDrafts) {
        persistDraft(state, nextItems);
      } else {
        setHasDraft(true);
      }
    },
    [
      launch.settings.retainUnsentDrafts,
      persistDraft,
      renderSource.fingerprint.height,
      renderSource.fingerprint.width,
    ],
  );

  const handleNoteChange = useCallback(
    (nextNote: string) => {
      if (busyRef.current) return;
      setUserNote(nextNote);
      userNoteRef.current = nextNote;
      setDirty(true);
      dirtyRef.current = true;
      setHasDraft(true);
      const state = withUserNote(latestStateRef.current, nextNote);
      latestStateRef.current = state;
      if (launch.settings.retainUnsentDrafts) {
        persistDraft(state, latestItemsRef.current, nextNote);
      }
    },
    [launch.settings.retainUnsentDrafts, persistDraft],
  );

  const getCurrentSnapshot = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return null;
    try {
      const state = withUserNote(
        sanitizeEditorState(editor.toJSON()),
        userNoteRef.current,
      );
      latestStateRef.current = state;
      const scene = editor.getSceneSize();
      const nextItems = extractNormalizedItemsFromCanvas(
        editor.canvas,
        scene.width,
        scene.height,
      );
      latestItemsRef.current = nextItems;
      setItems(nextItems);
      return { editor, state, items: nextItems };
    } catch {
      return {
        editor,
        state: withUserNote(
          latestStateRef.current,
          userNoteRef.current,
        ),
        items: latestItemsRef.current,
      };
    }
  }, []);

  const persistLatestSnapshot = useCallback((): void => {
    const snapshot = getCurrentSnapshot();
    const state = snapshot?.state ?? latestStateRef.current;
    const nextItems = snapshot?.items ?? latestItemsRef.current;
    persistDraft(state, nextItems, userNoteRef.current);
  }, [getCurrentSnapshot, persistDraft]);

  useEffect(() => {
    if (!flushDraftRef) return;
    flushDraftRef.current = () => {
      persistLatestSnapshot();
    };
    return () => {
      if (flushDraftRef.current) {
        flushDraftRef.current = null;
      }
    };
  }, [flushDraftRef, persistLatestSnapshot]);

  const requestClose = useCallback(() => {
    if (busyRef.current) return;
    if (dirtyRef.current) {
      setCloseConfirmOpen(true);
    } else {
      onClose();
    }
  }, [onClose]);

  const handleKeepDraftAndClose = useCallback(() => {
    const snapshot = getCurrentSnapshot();
    const state = snapshot?.state ?? latestStateRef.current;
    const nextItems = snapshot?.items ?? latestItemsRef.current;
    persistDraft(state, nextItems, userNoteRef.current);
    setCloseConfirmOpen(false);
    onClose();
  }, [getCurrentSnapshot, onClose, persistDraft]);

  const handleDiscardAndClose = useCallback(() => {
    removeDraftEntries();
    setCloseConfirmOpen(false);
    setDirty(false);
    dirtyRef.current = false;
    setHasDraft(false);
    onClose();
  }, [onClose, removeDraftEntries]);

  const handleClearAnnotations = useCallback(() => {
    if (busyRef.current) return;
    const editor = editorRef.current;
    if (!editor) return;
    editor.clearAnnotations();
    setClearConfirmOpen(false);
    setUserNote("");
    userNoteRef.current = "";
    setDirty(true);
    dirtyRef.current = true;
    const scene = editor.getSceneSize();
    const nextItems = extractNormalizedItemsFromCanvas(
      editor.canvas,
      scene.width,
      scene.height,
    );
    latestItemsRef.current = nextItems;
    setItems(nextItems);
    const state = withUserNote(
      sanitizeEditorState(editor.toJSON()),
      "",
    );
    latestStateRef.current = state;
    if (launch.settings.retainUnsentDrafts) {
      persistDraft(state, nextItems, "");
    } else {
      setHasDraft(true);
    }
  }, [launch.settings.retainUnsentDrafts, persistDraft]);

  const handleStartBlank = useCallback(() => {
    const isPromptCrossThread =
      launch.settings.crossThreadPolicy === "prompt" &&
      Boolean(launch.match?.isCrossThread) &&
      (launch.match?.kind === "exact" ||
        launch.match?.kind === "weak_url");
    explicitScopeRef.current = isPromptCrossThread ? "thread" : null;
    explicitReuseRef.current = false;
    independentRef.current =
      isPromptCrossThread ||
      launch.settings.crossThreadPolicy === "isolate-thread";
    setBannerMatch(null);
    setQuoteMatchKind("none");
    setUsedCrossThread(false);
    migratedAssetRef.current = null;
    activeAssetRef.current = null;
    queueMicrotask(() => rootRef.current?.focus({ preventScroll: true }));
  }, [launch.match, launch.settings.crossThreadPolicy]);

  const handleMigrate = useCallback(
    async (match: ImageMatchResult) => {
      const asset = match.asset;
      const editor = editorRef.current;
      if (!asset || !editor || busyRef.current) return;
      busyRef.current = "migrate";
      setBusy("migrate");
      try {
        const assetState = sanitizeEditorState(asset.editorStateJson);
        await editor.loadState(assetState);
        if (!editorRef.current) return;

        const sourceScene = getAssetSceneSize(asset);
        const targetScene = editor.getSceneSize();
        if (sourceScene) {
          transformCanvasAnnotations(editor, sourceScene, targetScene);
        }
        if (
          match.isCrossThread &&
          (launch.settings.crossThreadPolicy === "prompt" ||
            launch.settings.crossThreadPolicy === "share-project")
        ) {
          explicitScopeRef.current = "project";
          explicitReuseRef.current =
            launch.settings.crossThreadPolicy === "prompt";
        } else {
          explicitScopeRef.current = null;
          explicitReuseRef.current = false;
        }
        independentRef.current = false;

        const note = readUserNote(assetState);
        setUserNote(note);
        userNoteRef.current = note;
        migratedAssetRef.current = asset;
        activeAssetRef.current =
          asset.assetKey === targetAssetKey ? asset : null;
        setBannerMatch(null);
        setQuoteMatchKind(match.kind);
        setUsedCrossThread(match.isCrossThread);
        setDirty(true);
        dirtyRef.current = true;
        editor.notifyObjectChanged({ commit: true });

        const scene = editor.getSceneSize();
        const nextItems = extractNormalizedItemsFromCanvas(
          editor.canvas,
          scene.width,
          scene.height,
        );
        latestItemsRef.current = nextItems;
        setItems(nextItems);
        const state = withUserNote(
          sanitizeEditorState(editor.toJSON()),
          note,
        );
        latestStateRef.current = state;
        if (launch.settings.retainUnsentDrafts) {
          persistDraft(state, nextItems, note);
        } else {
          setHasDraft(true);
        }
        toast.success("已迁移历史批注，请核对位置");
      } catch (error) {
        experimental_showErrorToast({
          error,
          fallbackMessage: "迁移历史批注失败",
        });
      } finally {
        busyRef.current = null;
        setBusy(null);
        queueMicrotask(() => rootRef.current?.focus({ preventScroll: true }));
      }
    },
    [
      launch.settings.crossThreadPolicy,
      launch.settings.retainUnsentDrafts,
      persistDraft,
      targetAssetKey,
    ],
  );

  const handleApplyDone = useCallback(async () => {
    if (busyRef.current) return;
    const snapshot = getCurrentSnapshot();
    if (!snapshot) return;
    const savedSignature = snapshotSignature(snapshot);
    const sceneAspectRatio = sceneAspectRatioOf(snapshot.editor);
    busyRef.current = "save";
    setBusy("save");
    try {
      if (launch.projectId && saveAnnotation) {
        const policy = launch.settings.crossThreadPolicy;
        const match = launch.match;
        const crossThreadPromptConflict =
          policy === "prompt" &&
          Boolean(match?.isCrossThread) &&
          (match?.kind === "exact" || match?.kind === "weak_url");
        let desiredScope: SaveScope =
          explicitScopeRef.current ??
          (policy === "isolate-thread"
            ? "thread"
            : policy === "share-project"
              ? "project"
              : crossThreadPromptConflict && !explicitReuseRef.current
                ? "thread"
                : "auto");
        const selected = activeAssetRef.current;
        const selectedScope: "project" | "thread" | null = selected
          ? selected.scopeKey?.startsWith("thr:")
            ? "thread"
            : "project"
          : null;
        if (desiredScope === "auto" && selectedScope) {
          desiredScope = selectedScope;
        }
        const explicitTargetScope: "project" | "thread" | null =
          desiredScope === "auto" ? null : desiredScope;
        const targetScopeKey = explicitTargetScope
          ? computeScopeKey(targetAssetKey, explicitTargetScope)
          : null;
        const sameScopeSelected = Boolean(
          selected &&
            targetAssetKey &&
            targetScopeKey &&
            selected.assetKey === targetAssetKey &&
            selected.scopeKey === targetScopeKey,
        );
        const sourceForMigration = migratedAssetRef.current;
        const needsScopeMigration = Boolean(
          !sourceForMigration &&
            selected &&
            migrateAnnotation &&
            targetAssetKey &&
            targetScopeKey &&
            selected.assetKey === targetAssetKey &&
            selected.scopeKey !== targetScopeKey,
        );
        const migrationSource =
          sourceForMigration ?? (needsScopeMigration ? selected : null);
        const alreadyInTargetScope = Boolean(
          migrationSource &&
            targetAssetKey &&
            targetScopeKey &&
            migrationSource.assetKey === targetAssetKey &&
            migrationSource.scopeKey === targetScopeKey,
        );

        let migrated: ImageAnnotationAsset | null = null;
        if (
          migrateAnnotation &&
          migrationSource &&
          !alreadyInTargetScope
        ) {
          const source = migrationSource;
          migrated = await migrateAnnotation({
            sourceAssetKey: source.assetKey,
            ...(source.scopeKey ? { sourceScopeKey: source.scopeKey } : {}),
            ...(explicitTargetScope
              ? { targetScope: explicitTargetScope }
              : {}),
          });
          activeAssetRef.current = migrated;
        }

        const saveInput: SaveMarkupAnnotationInput = {
          editorStateJson: snapshot.state,
          items: snapshot.items,
          scope: desiredScope,
          sceneAspectRatio,
        };
        if (migrated) {
          saveInput.scopeKey = migrated.scopeKey;
          saveInput.expectedRevision = migrated.revision;
        } else if (sameScopeSelected && selected) {
          saveInput.scopeKey = selected.scopeKey;
          saveInput.expectedRevision = selected.revision;
        } else if (
          desiredScope === "thread" &&
          (independentRef.current ||
            policy === "isolate-thread" ||
            (crossThreadPromptConflict && !explicitReuseRef.current))
        ) {
          // Creating an independent thread row: never reuse a cross-thread
          // scopeKey and assert that the target row starts at revision 0.
          saveInput.expectedRevision = 0;
        } else if (desiredScope === "auto" && !selected) {
          // Let server resolve auto ownership safely; never silently overwrite
          // another thread's existing proj:: row.
          saveInput.expectedRevision = 0;
        }

        const asset = await saveAnnotation(saveInput);
        activeAssetRef.current = asset;
        migratedAssetRef.current = null;

        const latest = getCurrentSnapshot();
        const unchanged =
          !latest || snapshotSignature(latest) === savedSignature;
        if (!unchanged) {
          persistDraft(
            latest?.state ?? latestStateRef.current,
            latest?.items ?? latestItemsRef.current,
            userNoteRef.current,
          );
          toast.message("保存期间检测到新的改动，已保留为草稿");
          return;
        }

        removeDraftEntries();
        setDirty(false);
        dirtyRef.current = false;
        setHasDraft(false);
        toast.success("已保存图片标注（未发送）");
        onSaved(asset);
        onClose();
      } else {
        persistDraft(snapshot.state, snapshot.items, userNoteRef.current);
        setDirty(false);
        dirtyRef.current = false;
        toast.success("已保存到本地草稿");
        onSaved(null);
        onClose();
      }
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "保存图片标注失败",
      });
      persistLatestSnapshot();
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  }, [
    getCurrentSnapshot,
    launch,
    migrateAnnotation,
    onClose,
    onSaved,
    computeScopeKey,
    persistDraft,
    persistLatestSnapshot,
    removeDraftEntries,
    saveAnnotation,
    targetAssetKey,
  ]);

  const buildOutputBlobs = useCallback(async (): Promise<
    MarkupUploadBlob[]
  > => {
    const editor = editorRef.current;
    if (!editor) throw new Error("编辑器尚未就绪");
    const base = baseNameOf(launch.context.fileName);
    if (outputMode === "composited") {
      const blob = await exportCompositedPng(editor);
      return [
        {
          blob,
          fileName: `${base}-markup.png`,
          mimeType: "image/png",
        },
      ];
    }

    const layered = await exportLayeredImages(editor, {
      originalSource: renderSource.safeBlob ?? renderSource.editorSrc,
    });
    if (!layered) {
      throw new Error("无法导出分层图片，请切换到合成图模式或重试");
    }
    const baseMimeType =
      layered.base.type ||
      renderSource.fingerprint.mimeType ||
      "image/png";
    const baseFileName =
      layered.baseMode === "processed"
        ? `${base}-base.png`
        : normalizeOriginalFileName(
            launch.context.fileName,
            baseMimeType,
          );
    return [
      {
        blob: layered.base,
        fileName: baseFileName,
        mimeType: baseMimeType,
      },
      {
        blob: layered.overlay,
        fileName: `${base}-markup.png`,
        mimeType: "image/png",
      },
    ];
  }, [
    launch.context.fileName,
    outputMode,
    renderSource.editorSrc,
    renderSource.fingerprint.mimeType,
    renderSource.safeBlob,
  ]);

  const handleDownload = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = "download";
    setBusy("download");
    try {
      const outputs = await buildOutputBlobs();
      let started = 0;
      let failed = 0;
      const failedNames: string[] = [];
      for (const output of outputs) {
        try {
          const outcome = await experimental_saveFile({
            fileName: output.fileName,
            blob: output.blob,
          });
          if (outcome === "started") {
            started += 1;
          } else {
            failed += 1;
            failedNames.push(output.fileName);
          }
        } catch {
          failed += 1;
          failedNames.push(output.fileName);
        }
      }
      if (started === outputs.length && failed === 0) {
        toast.success(
          outputs.length > 1
            ? "已开始下载原图与透明标注层"
            : "已开始下载 PNG",
        );
      } else if (started > 0) {
        toast.warning(
          `部分文件未能开始下载（成功 ${started} 个，失败 ${failed} 个）：${failedNames.join("、")}`,
        );
      } else {
        toast.error("未能开始下载文件");
      }
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "导出 PNG 失败",
      });
      persistLatestSnapshot();
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  }, [buildOutputBlobs, persistLatestSnapshot]);

  const handleCopy = useCallback(async () => {
    if (busyRef.current) return;
    const editor = editorRef.current;
    if (!editor) return;
    busyRef.current = "copy";
    setBusy("copy");
    try {
      const blob = await exportCompositedPng(editor);
      const copied = await copyImageBlobToClipboard(blob);
      if (copied) {
        toast.success("已复制合成图片到剪贴板");
      } else {
        toast.error("当前环境不支持复制图片，请使用下载 PNG");
      }
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "复制图片失败",
      });
      persistLatestSnapshot();
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  }, [persistLatestSnapshot]);

  const handleAddToChat = useCallback(async () => {
    if (
      busyRef.current ||
      !launch.projectId ||
      !composer
    ) {
      return;
    }
    const snapshot = getCurrentSnapshot();
    if (!snapshot) return;
    busyRef.current = "add";
    setBusy("add");
    try {
      const blobs = await buildOutputBlobs();
      const aliasAsset =
        migratedAssetRef.current ??
        activeAssetRef.current ??
        (launch.match?.asset?.assetKey === targetAssetKey
          ? launch.match.asset
          : null);
      const quote = launch.settings.includeTextQuote
        ? formatMarkupQuote({
            fileName:
              launch.context.fileName ??
              renderSource.fingerprint.fileName,
            aliases: aliasAsset?.aliases ?? [],
            matchKind: quoteMatchKind,
            items: snapshot.items,
            outputMode,
            userNote: userNoteRef.current,
          })
        : userNoteRef.current.trim();
      await addMarkupToComposerDraft({
        composer,
        uploadAttachment,
        projectId: launch.projectId,
        fileName: launch.context.fileName ?? "image.png",
        quote,
        blobs,
      });
      if (launch.settings.retainUnsentDrafts) {
        persistDraft(
          snapshot.state,
          snapshot.items,
          userNoteRef.current,
        );
      }
      setDirty(false);
      dirtyRef.current = false;
      toast.success("已添加到聊天草稿（未发送）");
      onClose();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "添加到聊天草稿失败",
      });
      persistLatestSnapshot();
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  }, [
    buildOutputBlobs,
    composer,
    getCurrentSnapshot,
    launch.context.fileName,
    launch.match?.asset,
    launch.projectId,
    launch.settings.retainUnsentDrafts,
    onClose,
    outputMode,
    persistDraft,
    persistLatestSnapshot,
    quoteMatchKind,
    renderSource.fingerprint.fileName,
    targetAssetKey,
    uploadAttachment,
  ]);

  const handleRetryLoad = useCallback(async () => {
    setRetrying(true);
    setLoadError(null);
    readyRef.current = false;
    setReady(false);
    editorRef.current = null;
    try {
      const next = await onReprepare?.();
      if (next) setRenderSource(next);
      setEditorMountKey((key) => key + 1);
    } catch (error) {
      setLoadError(
        error instanceof Error && error.message.trim()
          ? error.message
          : "无法重新加载图片",
      );
    } finally {
      setRetrying(false);
    }
  }, [onReprepare]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const editorHost = root.parentElement;
    const hostDialog =
      editorHost?.parentElement?.closest<HTMLElement>('[role="dialog"]') ??
      editorHost?.parentElement ??
      null;
    const records: Array<{ element: HTMLElement; wasInert: boolean }> = [];
    if (editorHost && hostDialog) {
      for (const sibling of Array.from(hostDialog.children)) {
        if (sibling === editorHost || sibling === root) continue;
        if (!(sibling instanceof HTMLElement)) continue;
        records.push({
          element: sibling,
          wasInert: sibling.hasAttribute("inert"),
        });
        try {
          sibling.inert = true;
        } catch {
          // Fall back to the attribute below.
        }
        sibling.setAttribute("inert", "");
      }
    }
    inertElementsRef.current = records;
    root.focus({ preventScroll: true });

    return () => {
      for (const record of records) {
        if (record.wasInert) {
          try {
            record.element.inert = true;
          } catch {
            // Ignore environments without the inert property.
          }
          record.element.setAttribute("inert", "");
        } else {
          try {
            record.element.inert = false;
          } catch {
            // Ignore environments without the inert property.
          }
          record.element.removeAttribute("inert");
        }
      }
      inertElementsRef.current = [];
      const previous = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      queueMicrotask(() => {
        if (previous?.isConnected) {
          previous.focus({ preventScroll: true });
        }
      });
    };
  }, []);

  useEffect(() => {
    if (ready || loadError) return;
    const timer = window.setTimeout(() => {
      if (!readyRef.current) {
        setLoadError("图片加载超时，请重试。");
      }
    }, LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [editorMountKey, loadError, ready]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }
    const root = rootRef.current;
    if (!root) return;

    const onKeyDownCapture = (event: KeyboardEvent) => {
      const target = event.target;

      if (event.key === "Tab") {
        if (
          hasOpenNestedRadixOverlay(root) ||
          closeConfirmOpenRef.current ||
          clearConfirmOpenRef.current
        ) {
          return;
        }
        const focusables = getFocusableElements(root);
        if (focusables.length === 0) {
          event.preventDefault();
          root.focus({ preventScroll: true });
          return;
        }
        const active = document.activeElement;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (!(active instanceof HTMLElement) || !root.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus({ preventScroll: true });
          return;
        }
        if (active === root) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus({ preventScroll: true });
          return;
        }
        if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (isRadixOverlayTarget(target)) {
          // Preserve Radix Select/DropdownMenu arrow navigation.
          return;
        }
        if (!isInsideElement(root, target)) return;
        if (isEditableOrRadixTarget(target)) {
          // Preserve caret movement; the root bubble listener below stops the
          // host lightbox from seeing the key after the target handles it.
          return;
        }
        const activeObject =
          editorRef.current?.canvas?.getActiveObject?.();
        const isEditingText = Boolean(
          activeObject &&
            ((activeObject as unknown as { isEditing?: boolean })
              .isEditing ||
              (activeObject as unknown as { shapeType?: string })
                .shapeType === "comment_box_textbox"),
        );
        if (isEditingText) return;

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (activeObject && editorRef.current) {
          const step = event.shiftKey ? 10 : 1;
          editorRef.current.nudgeSelection(
            event.key === "ArrowLeft" ? -step : step,
            0,
          );
        }
        return;
      }

      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229) return;
      if (hasOpenNestedRadixOverlay(root)) {
        // Radix Select/DropdownMenu/Dialog layers close themselves first. If
        // Radix prevents the event during its document capture handler, stop
        // the bubble at document so the host lightbox cannot also close.
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          document.removeEventListener("keydown", bubbleGuard, false);
        };
        const bubbleGuard = (bubbleEvent: KeyboardEvent) => {
          if (bubbleEvent !== event) return;
          if (bubbleEvent.defaultPrevented) {
            bubbleEvent.stopPropagation();
          }
          cleanup();
        };
        document.addEventListener("keydown", bubbleGuard, false);
        window.setTimeout(cleanup, 0);
        return;
      }
      if (isRadixOverlayTarget(target)) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (busyRef.current) return;
      if (closeConfirmOpenRef.current) {
        setCloseConfirmOpen(false);
        return;
      }
      if (clearConfirmOpenRef.current) {
        setClearConfirmOpen(false);
        return;
      }
      if (
        target instanceof HTMLElement &&
        isEditableOrRadixTarget(target)
      ) {
        target.blur();
        return;
      }
      if (dirtyRef.current) {
        setCloseConfirmOpen(true);
      } else {
        onClose();
      }
    };

    const onWheelCapture = (event: WheelEvent) => {
      const target = event.target;
      if (
        !isInsideElement(root, target) &&
        !isRadixOverlayTarget(target)
      ) {
        return;
      }
      if (
        isRadixOverlayTarget(target) ||
        isEditableOrRadixTarget(target) ||
        isScrollableTarget(target) ||
        isInsideCanvasStage(target)
      ) {
        // Keep internal scroll, textarea scrolling, and fabri-pix canvas
        // zoom/pan working; the root bubble listener stops the host zoom.
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };

    const onRootBubbleGuard = (event: Event) => {
      if (event.type === "wheel") {
        event.stopPropagation();
        return;
      }
      if (
        event instanceof KeyboardEvent &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        event.stopPropagation();
      }
    };

    window.addEventListener("keydown", onKeyDownCapture, true);
    window.addEventListener("wheel", onWheelCapture, {
      capture: true,
      passive: false,
    });
    root.addEventListener("wheel", onRootBubbleGuard, false);
    root.addEventListener("keydown", onRootBubbleGuard, false);
    return () => {
      window.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("wheel", onWheelCapture, true);
      root.removeEventListener("wheel", onRootBubbleGuard, false);
      root.removeEventListener("keydown", onRootBubbleGuard, false);
    };
  }, [onClose]);

  const addDisabledReason = !launch.projectId
    ? "当前页面没有项目上下文，仅支持本地草稿、下载和复制"
    : !composer
      ? "当前没有可用的聊天输入框"
      : null;
  const addDisabled =
    !ready || busy !== null || addDisabledReason !== null;
  const addButton = (
    <Button
      variant="default"
      size="sm"
      disabled={addDisabled}
      onClick={() => void handleAddToChat()}
    >
      <Icon name="MessageSquare" aria-hidden />
      {busy === "add" ? "上传中…" : "Add to chat"}
    </Button>
  );

  const stopPropagation = (event: { stopPropagation(): void }) => {
    event.stopPropagation();
  };

  return (
    <TooltipProvider delayDuration={300}>
      <div
        ref={rootRef}
        data-image-markup-editor="true"
        role="dialog"
        aria-modal="true"
        aria-labelledby={editorTitleId}
        aria-busy={busy !== null || undefined}
        tabIndex={-1}
        className="fixed inset-0 z-[60] flex flex-col bg-background text-foreground outline-none"
        onClick={stopPropagation}
        onPointerDown={stopPropagation}
        onMouseDown={stopPropagation}
        onDoubleClick={stopPropagation}
      >
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <h2
              id={editorTitleId}
              className="min-w-0 truncate text-sm font-medium"
              title={fileName}
            >
              {fileName}
            </h2>
            <Badge variant="secondary">{bindingLabel}</Badge>
            {renderSource.frameTimestampDegraded ? (
              <Badge
                variant="outline"
                title={renderSource.frameDegradedReason ?? undefined}
                aria-label={
                  renderSource.frameDegradedReason ??
                  "动图未提供帧时间戳，已保守匹配"
                }
              >
                动图保守匹配
              </Badge>
            ) : null}
            {hasDraft ? (
              <Badge variant="outline">未保存草稿</Badge>
            ) : null}
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={outputMode}
              disabled={busy !== null}
              onValueChange={(value) => {
                if (value === "composited" || value === "layered") {
                  setOutputMode(value);
                }
              }}
              aria-label="导出模式"
            >
              <ToggleGroupItem value="composited">
                合成图
              </ToggleGroupItem>
              <ToggleGroupItem value="layered">
                原图 + 透明标注层
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={!ready || busy !== null}
              onClick={() => void handleDownload()}
            >
              <Icon name="Download" aria-hidden />
              {busy === "download" ? "导出中…" : "下载 PNG"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!ready || busy !== null}
              onClick={() => void handleCopy()}
            >
              <Icon name="Copy" aria-hidden />
              {busy === "copy" ? "复制中…" : "复制图片"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!ready || busy !== null || items.length === 0}
              onClick={() => setClearConfirmOpen(true)}
            >
              <Icon name="Trash2" aria-hidden />
              清空标注
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!ready || busy !== null}
              onClick={() => void handleApplyDone()}
            >
              <Icon name="Check" aria-hidden />
              {busy === "save" ? "保存中…" : "保存并关闭"}
            </Button>
            {addDisabledReason ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">{addButton}</span>
                </TooltipTrigger>
                <TooltipContent>{addDisabledReason}</TooltipContent>
              </Tooltip>
            ) : (
              addButton
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled={busy !== null}
              onClick={requestClose}
            >
              <Icon name="X" aria-hidden />
              关闭
            </Button>
          </div>
        </header>

        {bannerMatch ? (
          <div className="border-b border-border px-3 py-2">
            <SimilarMatchBanner
              match={bannerMatch}
              crossThreadPolicy={launch.settings.crossThreadPolicy}
              busy={busy !== null}
              onMigrate={handleMigrate}
              onStartBlank={handleStartBlank}
            />
          </div>
        ) : null}

        <div className="relative min-h-0 flex-1 overflow-hidden">
          {loadError ? (
            <div className="flex h-full items-center justify-center p-6">
              <div className="flex max-w-md flex-col items-center gap-3">
                <EmptyState
                  icon="CircleX"
                  message={`无法加载图片：${loadError}`}
                />
                <div className="flex items-center gap-2">
                  <Button
                    variant="default"
                    size="sm"
                    disabled={retrying}
                    onClick={() => void handleRetryLoad()}
                  >
                    <Icon name="RotateCcw" aria-hidden />
                    重试
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={requestClose}
                  >
                    <Icon name="X" aria-hidden />
                    关闭
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div
              className="image-markup-editor-shell h-full w-full"
              style={
                busy !== null
                  ? { pointerEvents: "none", opacity: 0.82 }
                  : undefined
              }
              inert={busy !== null ? true : undefined}
              aria-busy={busy !== null || undefined}
            >
              <ImageEditor
                key={editorMountKey}
                ref={editorRef}
                src={renderSource.editorSrc}
                crossOrigin={renderSource.editorCrossOrigin}
                initialState={initial.editorState}
                tools={MARKUP_TOOLS}
                labels={MARKUP_LABELS}
                components={MARKUP_COMPONENTS}
                layout={MARKUP_LAYOUT}
                actions={MARKUP_ACTIONS}
                width="100%"
                height="100%"
                onReady={handleEditorReady}
                onChange={handleEditorChange}
                onError={handleEditorError}
              />
            </div>
          )}
        </div>

        <div className="border-t border-border px-3 py-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <Label htmlFor="image-markup-overall-note">
              整体备注（可选）
            </Label>
            <span className="text-xs text-muted-foreground">
              {items.length} 条标注
            </span>
          </div>
          <Textarea
            id="image-markup-overall-note"
            rows={2}
            value={userNote}
            disabled={busy !== null}
            readOnly={busy !== null}
            onChange={(event) => handleNoteChange(event.target.value)}
            placeholder="补充整体说明，将随批注一起写入聊天草稿"
          />
        </div>

        <ConfirmDeleteDialog
          open={clearConfirmOpen}
          onOpenChange={(open) => {
            if (!open) {
              setClearConfirmOpen(false);
            }
          }}
        >
          {clearConfirmOpen ? (
            <ConfirmDeleteDialogContent
              title="清空当前画布标注"
              description="将清空当前画布上的所有标注（可通过编辑器撤销恢复），并清空整体备注；裁剪和图片调整保持不变。"
              confirmLabel="清空标注"
              pending={false}
              onConfirm={handleClearAnnotations}
              onCancel={() => setClearConfirmOpen(false)}
            />
          ) : null}
        </ConfirmDeleteDialog>

        <Dialog
          open={closeConfirmOpen}
          onOpenChange={(open) => {
            if (!open && !busy) setCloseConfirmOpen(false);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>关闭图片标注</DialogTitle>
              <DialogDescription>
                当前图片有未保存的改动。可以保留为草稿，下次打开继续编辑；也可以放弃本次改动。
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCloseConfirmOpen(false)}
              >
                继续编辑
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={handleDiscardAndClose}
              >
                放弃改动
              </Button>
              <Button
                variant="default"
                size="sm"
                onClick={handleKeepDraftAndClose}
              >
                保留草稿并关闭
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}
