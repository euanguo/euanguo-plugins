import {
  experimental_saveFile,
  experimental_showErrorToast,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import type { Canvas as FabricCanvas, FabricObject } from "fabric";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { Input } from "@bb-ui/input";
import { Separator } from "@bb-ui/separator";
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
import {
  rekeyDraft,
  resolveDraftKey,
  type MarkupDraftCache,
} from "../lib/draft-cache.ts";
import {
  copyImageBlobToClipboard,
  ensurePngBlob,
} from "../lib/export-markup.ts";
import {
  deriveAssetKey,
  deriveScopeKey,
} from "../lib/image-identity.ts";
import {
  computePaintedImageRect,
  DEFAULT_TRANSFORM_STATE,
  exportInPlaceCompositedPng,
  exportInPlaceLayeredImages,
  extractItemsFromOverlayCanvas,
  isIdentityTransform,
  normalizeRotation,
  type ImageTransformState,
  type MarkupTool,
  type NormalizedCropRect,
  type PaintedImageRect,
} from "../lib/in-place-export.ts";
import type {
  ImageAnnotationAsset,
  ImageMarkupSettings,
  ImageMatchResult,
  MarkupDraftEntry,
  NormalizedAnnotationItem,
  OutputMode,
  SaveScope,
} from "../lib/types.ts";

const NOTE_STATE_KEY = "__imageMarkupNote";
const MAX_HISTORY = 40;
const PRESET_COLORS = [
  { value: "#ef4444", label: "红色" },
  { value: "#f97316", label: "橙色" },
  { value: "#eab308", label: "黄色" },
  { value: "#22c55e", label: "绿色" },
  { value: "#3b82f6", label: "蓝色" },
  { value: "#ffffff", label: "白色" },
] as const;

const STROKE_SIZES = [
  { value: 2, label: "细" },
  { value: 4, label: "中" },
  { value: 7, label: "粗" },
] as const;

const TEXT_FONT_SIZES: Record<number, number> = {
  2: 18,
  4: 26,
  7: 38,
};

const SERIALIZE_PROPS = ["data", "selectable", "evented"];

function getObjectKind(obj: FabricObject | null | undefined): string {
  if (!obj) return "";
  const rec = obj as unknown as {
    type?: unknown;
    data?: { markupKind?: unknown };
  };
  if (typeof rec.data?.markupKind === "string") return rec.data.markupKind;
  const t = typeof rec.type === "string" ? rec.type.toLowerCase() : "";
  if (t === "i-text" || t === "textbox" || t === "text") return "text";
  if (t === "ellipse" || t === "circle") return "circle";
  if (t === "rect") return "rectangle";
  if (t === "path") return "draw";
  return t;
}

function nearestStrokeSize(value: number): number {
  let best: number = STROKE_SIZES[0].value;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const s of STROKE_SIZES) {
    const diff = Math.abs(s.value - value);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = s.value;
    }
  }
  return best;
}

function nearestTextStrokeSize(fontSize: number): number {
  let best: number = STROKE_SIZES[0].value;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const [swKey, fs] of Object.entries(TEXT_FONT_SIZES)) {
    const diff = Math.abs(fs - fontSize);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = Number(swKey);
    }
  }
  return best;
}

function readObjectStyle(
  obj: FabricObject | null | undefined,
): { color?: string; strokeWidth?: number } {
  if (!obj) return {};
  const kind = getObjectKind(obj);
  const rec = obj as unknown as {
    fill?: unknown;
    stroke?: unknown;
    strokeWidth?: unknown;
    fontSize?: unknown;
    getObjects?: () => FabricObject[];
  };
  if (kind === "text") {
    return {
      ...(typeof rec.fill === "string" && rec.fill.startsWith("#")
        ? { color: rec.fill }
        : {}),
      ...(typeof rec.fontSize === "number"
        ? { strokeWidth: nearestTextStrokeSize(rec.fontSize) }
        : {}),
    };
  }
  if (kind === "arrow" && typeof rec.getObjects === "function") {
    for (const child of rec.getObjects()) {
      const cr = child as unknown as {
        type?: string;
        stroke?: unknown;
        strokeWidth?: unknown;
      };
      if ((cr.type ?? "").toLowerCase() === "line") {
        return {
          ...(typeof cr.stroke === "string" && cr.stroke.startsWith("#")
            ? { color: cr.stroke }
            : {}),
          ...(typeof cr.strokeWidth === "number"
            ? { strokeWidth: nearestStrokeSize(cr.strokeWidth) }
            : {}),
        };
      }
    }
    return {};
  }
  if (kind === "step" && typeof rec.getObjects === "function") {
    for (const child of rec.getObjects()) {
      const cr = child as unknown as { type?: string; fill?: unknown };
      if (
        (cr.type ?? "").toLowerCase() === "circle" &&
        typeof cr.fill === "string" &&
        cr.fill.startsWith("#")
      ) {
        return { color: cr.fill };
      }
    }
    return {};
  }
  if (kind === "circle" || kind === "rectangle" || kind === "draw") {
    return {
      ...(typeof rec.stroke === "string" && rec.stroke.startsWith("#")
        ? { color: rec.stroke }
        : {}),
      ...(typeof rec.strokeWidth === "number"
        ? { strokeWidth: nearestStrokeSize(rec.strokeWidth) }
        : {}),
    };
  }
  return {};
}

function configureObjectForTool(
  obj: FabricObject,
  tool: MarkupTool | null,
  isActive: boolean,
): void {
  const kind = getObjectKind(obj);
  const rec = obj as unknown as { perPixelTargetFind?: boolean };
  if (tool === "select") {
    obj.selectable = true;
    obj.evented = true;
    rec.perPixelTargetFind = false;
    return;
  }
  if (tool === "text") {
    const isTextObj = kind === "text";
    obj.selectable = isTextObj && isActive;
    obj.evented = isTextObj;
    rec.perPixelTargetFind = false;
    return;
  }
  if (tool === "circle" || tool === "rectangle") {
    obj.selectable = isActive;
    obj.evented = isActive;
    // Allow clicking inside the hollow center to start the next shape while
    // still letting users grab handles or the visible border to adjust it.
    rec.perPixelTargetFind = isActive;
    return;
  }
  if (tool === "arrow" || tool === "redact") {
    obj.selectable = isActive;
    obj.evented = isActive;
    rec.perPixelTargetFind = false;
    return;
  }
  obj.selectable = false;
  obj.evented = false;
  rec.perPixelTargetFind = false;
}

function syncCanvasObjectsForTool(
  canvas: FabricCanvas,
  tool: MarkupTool | null,
): void {
  const active = canvas.getActiveObject();
  for (const obj of canvas.getObjects()) {
    configureObjectForTool(obj, tool, obj === active);
  }
}

/**
 * Applies crisp, high-contrast circle handles (touch-friendly), keeps vector
 * strokes uniform when resized, and disables Fabric's low-res offscreen cache
 * on text/step objects so Retina rendering and scaled text always stay sharp.
 */
function applyObjectUX(obj: FabricObject): void {
  const kind = getObjectKind(obj);
  const rec = obj as unknown as {
    objectCaching?: boolean;
    strokeUniform?: boolean;
    getObjects?: () => FabricObject[];
  };
  obj.set({
    borderColor: "#2563eb",
    borderScaleFactor: 1.5,
    cornerStyle: "circle",
    cornerSize: 10,
    touchCornerSize: 26,
    cornerColor: "#ffffff",
    cornerStrokeColor: "#2563eb",
    transparentCorners: false,
    rotatingPointOffset: 24,
    padding: kind === "text" ? 8 : 6,
  });
  if (
    kind === "circle" ||
    kind === "rectangle" ||
    kind === "draw" ||
    kind === "redact"
  ) {
    rec.strokeUniform = true;
  }
  if (kind === "text") {
    rec.objectCaching = false;
    obj.setControlsVisibility?.({
      ml: false,
      mr: false,
      mt: false,
      mb: false,
    });
  } else if (kind === "step") {
    rec.objectCaching = false;
  }
  if (typeof rec.getObjects === "function") {
    for (const child of rec.getObjects()) {
      const childRec = child as unknown as {
        type?: unknown;
        objectCaching?: boolean;
        strokeUniform?: boolean;
      };
      const ct =
        typeof childRec.type === "string" ? childRec.type.toLowerCase() : "";
      if (ct === "line" || ct === "rect" || ct === "ellipse" || ct === "circle") {
        childRec.strokeUniform = true;
      }
      if (ct === "i-text" || ct === "textbox" || ct === "text" || kind === "step") {
        childRec.objectCaching = false;
      }
    }
  }
}

function applyStyleToObject(
  obj: FabricObject,
  patch: { color?: string; strokeWidth?: number },
): boolean {
  const kind = getObjectKind(obj);
  const rec = obj as unknown as {
    set: (props: Record<string, unknown>) => void;
    initDimensions?: () => void;
    getObjects?: () => FabricObject[];
    setCoords: () => void;
  };
  let changed = false;

  if (kind === "text") {
    const props: Record<string, unknown> = {};
    if (patch.color !== undefined) props.fill = patch.color;
    if (patch.strokeWidth !== undefined) {
      props.fontSize = TEXT_FONT_SIZES[patch.strokeWidth] ?? 26;
    }
    if (Object.keys(props).length > 0) {
      rec.set(props);
      rec.initDimensions?.();
      rec.setCoords();
      changed = true;
    }
    return changed;
  }

  if (kind === "arrow" && typeof rec.getObjects === "function") {
    for (const child of rec.getObjects()) {
      const ct = (
        (child as unknown as { type?: string }).type ?? ""
      ).toLowerCase();
      if (ct === "line") {
        const lp: Record<string, unknown> = {};
        if (patch.color !== undefined) lp.stroke = patch.color;
        if (patch.strokeWidth !== undefined) lp.strokeWidth = patch.strokeWidth;
        if (Object.keys(lp).length > 0) {
          child.set(lp);
          changed = true;
        }
      } else if (ct === "triangle") {
        const tp: Record<string, unknown> = {};
        if (patch.color !== undefined) tp.fill = patch.color;
        if (patch.strokeWidth !== undefined) {
          const headSize = Math.max(10, patch.strokeWidth * 3.2);
          tp.width = headSize;
          tp.height = headSize;
        }
        if (Object.keys(tp).length > 0) {
          child.set(tp);
          changed = true;
        }
      }
    }
    if (changed) rec.setCoords();
    return changed;
  }

  if (kind === "step" && typeof rec.getObjects === "function") {
    for (const child of rec.getObjects()) {
      const ct = (
        (child as unknown as { type?: string }).type ?? ""
      ).toLowerCase();
      if (ct === "circle" && patch.color !== undefined) {
        child.set({ fill: patch.color });
        changed = true;
      } else if (
        (ct === "text" || ct === "fabrictext") &&
        patch.color !== undefined
      ) {
        child.set({ fill: patch.color === "#ffffff" ? "#09090b" : "#ffffff" });
        changed = true;
      }
    }
    if (changed) rec.setCoords();
    return changed;
  }

  if (kind === "circle" || kind === "rectangle" || kind === "draw") {
    const props: Record<string, unknown> = {};
    if (patch.color !== undefined) props.stroke = patch.color;
    if (patch.strokeWidth !== undefined) props.strokeWidth = patch.strokeWidth;
    if (Object.keys(props).length > 0) {
      rec.set(props);
      rec.setCoords();
      changed = true;
    }
  }
  return changed;
}

type FabricModule = typeof import("fabric");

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

export interface InPlaceMarkupLaunch {
  dialog: HTMLElement;
  img: HTMLImageElement;
  src: string;
  context: ImageElementContext;
  fingerprintResult: ImageFingerprintResult | null;
  match: ImageMatchResult | null;
  draft: MarkupDraftEntry | null;
  draftKey: string;
  settings: ImageMarkupSettings;
  projectId: string | null;
  threadId: string | null;
  hasCounterBelow: boolean;
}

export interface InPlaceMarkupOverlayProps {
  pluginId: string;
  launch: InPlaceMarkupLaunch;
  activeComposer: PluginComposerApi | null;
  draftCache: MarkupDraftCache;
  uploadAttachment: UploadMarkupAttachment;
  saveAnnotation?: (
    input: SaveMarkupAnnotationInput,
  ) => Promise<ImageAnnotationAsset>;
  migrateAnnotation?: (
    input: MigrateMarkupAnnotationInput,
  ) => Promise<ImageAnnotationAsset>;
  onSaved?: (asset: ImageAnnotationAsset | null) => void;
  flushRef?: MutableRefObject<(() => void) | null>;
}

function readUserNote(state: Record<string, unknown> | null | undefined): string {
  const raw = state?.[NOTE_STATE_KEY];
  return typeof raw === "string" ? raw : "";
}

function withUserNote(
  state: Record<string, unknown>,
  note: string,
): Record<string, unknown> {
  const next = { ...state };
  const trimmed = note.trim();
  if (trimmed) next[NOTE_STATE_KEY] = trimmed;
  else delete next[NOTE_STATE_KEY];
  return next;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

function nextStepNumberFromCanvas(canvas: FabricCanvas): number {
  let max = 0;
  for (const obj of canvas.getObjects()) {
    const rec = obj as unknown as {
      data?: { markupKind?: unknown; stepNumber?: unknown };
    };
    if (
      rec.data?.markupKind === "step" &&
      typeof rec.data.stepNumber === "number" &&
      rec.data.stepNumber > max
    ) {
      max = rec.data.stepNumber;
    }
  }
  return max + 1;
}

function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Crisp 16x16 Lucide-style icons — zero external font/name fragility. */
function SvgIcon({
  children,
  size = 16,
}: {
  children: ReactNode;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      {children}
    </svg>
  );
}

const TOOL_ITEMS: Array<{
  id: MarkupTool;
  label: string;
  tooltip?: string;
  shortcut?: string;
  icon: ReactNode;
}> = [
  {
    id: "select",
    label: "选择",
    tooltip: "选择 / 移动 / 缩放 / 旋转 (V)",
    shortcut: "v",
    icon: (
      <SvgIcon>
        <path d="m4 4 7 16 2.5-6.5L20 11 4 4Z" />
      </SvgIcon>
    ),
  },
  {
    id: "circle",
    label: "圈选",
    tooltip: "圈选 (O)",
    shortcut: "o",
    icon: (
      <SvgIcon>
        <circle cx="12" cy="12" r="8.5" />
      </SvgIcon>
    ),
  },
  {
    id: "rectangle",
    label: "矩形",
    tooltip: "矩形 (R)",
    shortcut: "r",
    icon: (
      <SvgIcon>
        <rect x="4" y="5" width="16" height="14" rx="2" />
      </SvgIcon>
    ),
  },
  {
    id: "arrow",
    label: "箭头",
    tooltip: "箭头 (A)",
    shortcut: "a",
    icon: (
      <SvgIcon>
        <path d="M5 19 19 5" />
        <path d="M10 5h9v9" />
      </SvgIcon>
    ),
  },
  {
    id: "draw",
    label: "画笔",
    tooltip: "画笔 (P)",
    shortcut: "p",
    icon: (
      <SvgIcon>
        <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
      </SvgIcon>
    ),
  },
  {
    id: "text",
    label: "文字",
    tooltip: "文字 (T)",
    shortcut: "t",
    icon: (
      <SvgIcon>
        <path d="M4 7V4h16v3" />
        <path d="M9 20h6" />
        <path d="M12 4v16" />
      </SvgIcon>
    ),
  },
  {
    id: "steps",
    label: "步骤",
    tooltip: "步骤编号 (N)",
    shortcut: "n",
    icon: (
      <SvgIcon>
        <circle cx="12" cy="12" r="9" />
        <path d="M11 9.5 12.5 8v8" />
        <path d="M10.5 16h4" />
      </SvgIcon>
    ),
  },
  {
    id: "redact",
    label: "打码",
    tooltip: "马赛克打码 (B)",
    shortcut: "b",
    icon: (
      <SvgIcon>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M9 5v14M15 5v14M3 12h18" />
      </SvgIcon>
    ),
  },
];

const SHORTCUT_TO_TOOL: Record<string, MarkupTool> = Object.fromEntries(
  TOOL_ITEMS.filter((item) => item.shortcut).map((item) => [
    item.shortcut!,
    item.id,
  ]),
);

function isOverlayState(
  state: Record<string, unknown> | null | undefined,
): boolean {
  if (!state) return false;
  return Array.isArray(state.objects) && state.__inPlaceOverlay === true;
}

export function InPlaceMarkupOverlay({
  pluginId,
  launch,
  activeComposer,
  draftCache,
  uploadAttachment,
  saveAnnotation,
  migrateAnnotation,
  onSaved,
  flushRef,
}: InPlaceMarkupOverlayProps) {
  const [activeTool, setActiveTool] = useState<MarkupTool | null>(null);
  const activeToolRef = useRef<MarkupTool | null>(null);
  activeToolRef.current = activeTool;

  const [color, setColor] = useState<string>("#ef4444");
  const colorRef = useRef(color);
  colorRef.current = color;

  const [strokeWidth, setStrokeWidth] = useState<number>(2);
  const strokeWidthRef = useRef(strokeWidth);
  strokeWidthRef.current = strokeWidth;

  const [outputMode, setOutputMode] = useState<OutputMode>(
    launch.settings.defaultOutputMode,
  );
  const [transform, setTransform] = useState<ImageTransformState>(
    DEFAULT_TRANSFORM_STATE,
  );
  const transformRef = useRef(transform);
  transformRef.current = transform;

  const [noteOpen, setNoteOpen] = useState(false);
  const noteInputRef = useRef<HTMLInputElement | null>(null);
  const focusNoteOnOpenRef = useRef(false);
  const [userNote, setUserNote] = useState<string>(() => {
    const fromDraft = readUserNote(launch.draft?.editorStateJson);
    if (fromDraft) return fromDraft;
    const m = launch.match;
    if (
      m &&
      m.asset &&
      m.kind === "exact" &&
      !(m.isCrossThread && launch.settings.crossThreadPolicy === "prompt")
    ) {
      return readUserNote(m.asset.editorStateJson);
    }
    return "";
  });
  const userNoteRef = useRef(userNote);
  userNoteRef.current = userNote;
  const noteDirtyRef = useRef(false);

  const [moreOpen, setMoreOpen] = useState(false);
  const [moreSideOffset, setMoreSideOffset] = useState(18);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const bannerDismissedRef = useRef(false);

  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null);
  busyRef.current = busy;

  const [itemCount, setItemCount] = useState<number>(
    launch.draft?.items.length ??
      (launch.match?.kind === "exact" &&
      !launch.match.isCrossThread
        ? launch.match.asset?.items.length ?? 0
        : 0),
  );
  const [hasSelection, setHasSelection] = useState(false);
  const [selectedKind, setSelectedKind] = useState<string | null>(null);
  const [isEditingText, setIsEditingText] = useState(false);
  const isEditingTextRef = useRef(false);
  isEditingTextRef.current = isEditingText;
  const isInteractingRef = useRef(false);
  const suppressBackdropClickUntilRef = useRef(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const [imgRect, setImgRect] = useState<PaintedImageRect | null>(() =>
    computePaintedImageRect(launch.img),
  );
  const imgRectRef = useRef<PaintedImageRect | null>(imgRect);
  imgRectRef.current = imgRect;

  // Crop draft state
  const [cropDraft, setCropDraft] = useState<NormalizedCropRect | null>(null);
  const cropStartRef = useRef<{ x: number; y: number } | null>(null);

  // Match / draft banner state
  const [pendingBanner, setPendingBanner] = useState<{
    kind: "draft" | "similar" | "cross-thread" | "exact-loaded";
    text: string;
    asset?: ImageAnnotationAsset | null;
  } | null>(() => {
    if (launch.draft) {
      const hasNote = Boolean(readUserNote(launch.draft.editorStateJson));
      if (launch.draft.items.length > 0) {
        return {
          kind: "draft",
          text: `已恢复草稿（${launch.draft.items.length} 条${hasNote ? " + 备注" : ""}）`,
        };
      }
      if (hasNote) {
        return {
          kind: "draft",
          text: "已恢复草稿（含整体备注）",
        };
      }
    }
    const m = launch.match;
    if (!m || !m.asset) return null;
    const assetNote = Boolean(readUserNote(m.asset.editorStateJson));
    if (m.kind === "similar") {
      return {
        kind: "similar",
        text: `发现相似图批注（${m.asset.items.length} 条${assetNote ? " + 备注" : ""}）`,
        asset: m.asset,
      };
    }
    if (
      m.isCrossThread &&
      launch.settings.crossThreadPolicy === "prompt" &&
      (m.kind === "exact" || m.kind === "weak_url")
    ) {
      return {
        kind: "cross-thread",
        text: `跨线程批注（${m.asset.items.length} 条${assetNote ? " + 备注" : ""}）`,
        asset: m.asset,
      };
    }
    if (m.kind === "exact" && (m.asset.items.length > 0 || assetNote)) {
      return {
        kind: "exact-loaded",
        text:
          m.asset.items.length > 0
            ? `已载入批注（${m.asset.items.length} 条${assetNote ? " + 备注" : ""}）`
            : "已载入批注（含整体备注）",
        asset: m.asset,
      };
    }
    return null;
  });

  // Canvas & history refs
  const overlayHostRef = useRef<HTMLDivElement | null>(null);
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const fabricModRef = useRef<FabricModule | null>(null);
  const fabricCanvasRef = useRef<FabricCanvas | null>(null);
  const canvasReadyPromiseRef = useRef<Promise<FabricCanvas | null> | null>(
    null,
  );
  const initialRestoredRef = useRef(false);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef<number>(-1);
  const applyingHistoryRef = useRef(false);
  const activeAssetRef = useRef<ImageAnnotationAsset | null>(
    launch.match &&
      (launch.match.kind === "exact" || launch.match.kind === "weak_url") &&
      !(
        launch.match.isCrossThread &&
        launch.settings.crossThreadPolicy === "prompt"
      )
      ? launch.match.asset
      : null,
  );
  const explicitScopeRef = useRef<"project" | "thread" | null>(null);
  const independentRef = useRef(false);
  const explicitReuseRef = useRef(false);
  const lastSavedSignatureRef = useRef<string | null>(null);
  const draftKeyRef = useRef<string>(launch.draftKey);
  const mountedRef = useRef(true);

  const blurBackgroundEditable = useCallback(() => {
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      !launch.dialog.contains(active) &&
      isEditableTarget(active)
    ) {
      active.blur();
    }
  }, [launch.dialog]);

  const computeMarkupSignature = useCallback(
    (canvas: FabricCanvas | null): string => {
      const objects = canvas
        ? (canvas.toObject(SERIALIZE_PROPS) as { objects?: unknown[] }).objects ??
          []
        : [];
      return JSON.stringify({
        objects,
        transform: transformRef.current,
        note: userNoteRef.current,
      });
    },
    [],
  );

  const fingerprint = launch.fingerprintResult?.fingerprint ?? null;
  const targetAssetKey = fingerprint
    ? deriveAssetKey(fingerprint)?.assetKey ?? null
    : null;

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
      return deriveScopeKey({
        assetKey,
        threadId: launch.threadId,
        scope,
      });
    },
    [launch.threadId],
  );

  const computeDraftKey = useCallback((): string => {
    const scope = computeDraftScope();
    const scopeKey = computeScopeKey(targetAssetKey, scope);
    return resolveDraftKey({
      assetKey: targetAssetKey,
      weakUrlKey: fingerprint?.weakUrlKey ?? null,
      canonicalPath: fingerprint?.canonicalPath ?? null,
      imageSrc: launch.src,
      projectId: launch.projectId,
      threadId: launch.threadId,
      scope,
      scopeKey,
    });
  }, [
    computeDraftScope,
    computeScopeKey,
    fingerprint?.canonicalPath,
    fingerprint?.weakUrlKey,
    launch.projectId,
    launch.src,
    launch.threadId,
    targetAssetKey,
  ]);

  const serializeCanvasState = useCallback(
    (canvas: FabricCanvas | null): Record<string, unknown> => {
      const base = canvas
        ? (canvas.toObject(SERIALIZE_PROPS) as Record<string, unknown>)
        : { objects: [] };
      const withMeta: Record<string, unknown> = {
        ...base,
        __inPlaceOverlay: true,
        __transform: transformRef.current,
        __designWidth: canvas ? canvas.getWidth() : imgRectRef.current?.width ?? 1,
        __designHeight: canvas ? canvas.getHeight() : imgRectRef.current?.height ?? 1,
      };
      return withUserNote(withMeta, userNoteRef.current);
    },
    [],
  );

  const removeCurrentDraft = useCallback(() => {
    const activeScope = computeDraftScope();
    const currentKey = resolveDraftKey({
      assetKey: targetAssetKey,
      weakUrlKey: fingerprint?.weakUrlKey ?? null,
      canonicalPath: fingerprint?.canonicalPath ?? null,
      imageSrc: launch.src,
      projectId: launch.projectId,
      threadId: launch.threadId,
      scope: activeScope,
      scopeKey: computeScopeKey(targetAssetKey, activeScope),
    });
    if (draftKeyRef.current) draftCache.remove(draftKeyRef.current);
    draftCache.remove(currentKey);
  }, [
    computeDraftScope,
    computeScopeKey,
    draftCache,
    fingerprint?.canonicalPath,
    fingerprint?.weakUrlKey,
    launch.projectId,
    launch.src,
    launch.threadId,
    targetAssetKey,
  ]);

  const persistDraftNow = useCallback(() => {
    if (!launch.settings.retainUnsentDrafts) return;
    const canvas = fabricCanvasRef.current;
    const items = canvas ? extractItemsFromOverlayCanvas(canvas) : [];
    const hasTransform = !isIdentityTransform(transformRef.current);
    if (items.length === 0 && !userNoteRef.current.trim() && !hasTransform) {
      // Remove stale draft if the user cleared the last item or note.
      removeCurrentDraft();
      return;
    }
    if (
      lastSavedSignatureRef.current !== null &&
      computeMarkupSignature(canvas) === lastSavedSignatureRef.current
    ) {
      // Do not resurrect a fake draft for state already persisted to SQLite.
      removeCurrentDraft();
      return;
    }
    const state = serializeCanvasState(canvas);
    const scope = computeDraftScope();
    const scopeKey = computeScopeKey(targetAssetKey, scope);
    const nextDraftKey = computeDraftKey();
    const entry: MarkupDraftEntry = {
      draftKey: nextDraftKey,
      projectId: launch.projectId,
      threadId: launch.threadId,
      scopeKey,
      assetKey: targetAssetKey,
      fileName: launch.context.fileName,
      imageSrc: launch.src,
      editorStateJson: state,
      items,
      updatedAt: Date.now(),
    };
    const prevKey = draftKeyRef.current;
    if (prevKey && prevKey !== nextDraftKey && draftCache.get(prevKey)) {
      rekeyDraft(draftCache, prevKey, entry);
    } else {
      draftCache.set(entry);
    }
    draftKeyRef.current = nextDraftKey;
  }, [
    computeDraftKey,
    computeDraftScope,
    computeMarkupSignature,
    computeScopeKey,
    draftCache,
    launch.context.fileName,
    launch.projectId,
    launch.settings.retainUnsentDrafts,
    launch.src,
    launch.threadId,
    removeCurrentDraft,
    serializeCanvasState,
    targetAssetKey,
  ]);

  useEffect(() => {
    if (!flushRef) return;
    flushRef.current = () => {
      try {
        persistDraftNow();
      } catch {
        // Ignore flush failures on teardown.
      }
    };
    return () => {
      if (flushRef.current) flushRef.current = null;
    };
  }, [flushRef, persistDraftNow]);

  const syncHistoryFlags = useCallback(() => {
    setCanUndo(historyIndexRef.current > 0);
    setCanRedo(historyIndexRef.current < historyRef.current.length - 1);
  }, []);

  const pushHistory = useCallback(
    (canvas: FabricCanvas) => {
      if (applyingHistoryRef.current) return;
      const json = JSON.stringify(canvas.toObject(SERIALIZE_PROPS));
      const next = historyRef.current.slice(0, historyIndexRef.current + 1);
      if (next[next.length - 1] === json) return;
      next.push(json);
      if (next.length > MAX_HISTORY) next.shift();
      historyRef.current = next;
      historyIndexRef.current = next.length - 1;
      setItemCount(canvas.getObjects().length);
      syncHistoryFlags();
      persistDraftNow();
    },
    [persistDraftNow, syncHistoryFlags],
  );

  // Restore serialized overlay JSON (scales smoothly to current canvas size).
  const loadStateIntoCanvas = useCallback(
    async (
      canvas: FabricCanvas,
      state: Record<string, unknown>,
    ): Promise<void> => {
      if (!isOverlayState(state)) return;
      applyingHistoryRef.current = true;
      try {
        const objects = Array.isArray(state.objects) ? state.objects : [];
        const designW =
          typeof state.__designWidth === "number" && state.__designWidth > 0
            ? state.__designWidth
            : canvas.getWidth();
        const designH =
          typeof state.__designHeight === "number" && state.__designHeight > 0
            ? state.__designHeight
            : canvas.getHeight();
        await canvas.loadFromJSON({ objects });
        const sx = canvas.getWidth() / Math.max(1, designW);
        const sy = canvas.getHeight() / Math.max(1, designH);
        const tool = activeToolRef.current;
        for (const obj of canvas.getObjects()) {
          if (Math.abs(sx - 1) > 0.005 || Math.abs(sy - 1) > 0.005) {
            obj.scaleX = (obj.scaleX ?? 1) * sx;
            obj.scaleY = (obj.scaleY ?? 1) * sy;
            obj.left = (obj.left ?? 0) * sx;
            obj.top = (obj.top ?? 0) * sy;
          }
          applyObjectUX(obj);
          configureObjectForTool(obj, tool, obj === canvas.getActiveObject());
          obj.setCoords();
        }
        canvas.calcOffset();
        canvas.renderAll();
        const snap = JSON.stringify(canvas.toObject(SERIALIZE_PROPS));
        historyRef.current = [snap];
        historyIndexRef.current = 0;
        setItemCount(canvas.getObjects().length);
        syncHistoryFlags();
      } finally {
        applyingHistoryRef.current = false;
      }
    },
    [syncHistoryFlags],
  );

  // Ensure the transparent fabric.Canvas is initialized lazily.
  const ensureCanvas = useCallback(async (): Promise<FabricCanvas | null> => {
    if (fabricCanvasRef.current) return fabricCanvasRef.current;
    if (canvasReadyPromiseRef.current) return canvasReadyPromiseRef.current;

    const task = (async () => {
      const fabric = await import("fabric");
      if (!mountedRef.current) return null;
      fabricModRef.current = fabric;

      const el = canvasElRef.current;
      if (!el) return null;
      const rect = computePaintedImageRect(launch.img) ?? {
        left: 0,
        top: 0,
        width: 400,
        height: 300,
      };
      const canvas = new fabric.Canvas(el, {
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
        enableRetinaScaling: true,
        targetFindTolerance: 8,
        selection: true,
        preserveObjectStacking: true,
        renderOnAddRemove: true,
      });
      fabricCanvasRef.current = canvas;

      // Baseline history state
      const emptySnap = JSON.stringify(canvas.toObject(SERIALIZE_PROPS));
      historyRef.current = [emptySnap];
      historyIndexRef.current = 0;
      syncHistoryFlags();

      const syncSel = () => {
        const active = canvas.getActiveObject();
        setHasSelection(Boolean(active));
        setSelectedKind(active ? getObjectKind(active) : null);
        if (active) {
          const style = readObjectStyle(active);
          if (style.color) {
            setColor(style.color);
            colorRef.current = style.color;
          }
          if (style.strokeWidth !== undefined) {
            setStrokeWidth(style.strokeWidth);
            strokeWidthRef.current = style.strokeWidth;
          }
        }
      };
      canvas.on("selection:created", syncSel);
      canvas.on("selection:updated", syncSel);
      canvas.on("selection:cleared", syncSel);
      canvas.on("object:modified", () => pushHistory(canvas));
      canvas.on("object:removed", () => {
        if (!applyingHistoryRef.current) pushHistory(canvas);
      });
      canvas.on("path:created", (evt) => {
        const path = evt.path as FabricObject & {
          data?: Record<string, unknown>;
        };
        if (path) {
          path.data = {
            id: createId("draw"),
            markupKind: "draw",
          };
          path.selectable = false;
          path.evented = false;
          applyObjectUX(path);
        }
        pushHistory(canvas);
      });

      // Clean text editing lifecycle (empty auto-remove, IME-safe, crisp handles on finish)
      canvas.on("text:editing:entered", () => {
        setIsEditingText(true);
      });
      canvas.on("text:editing:exited", (opt) => {
        setIsEditingText(false);
        const target = opt.target as
          | (FabricObject & { text?: string; data?: Record<string, unknown> })
          | undefined;
        if (!target) return;
        const text = typeof target.text === "string" ? target.text.trim() : "";
        if (!text) {
          applyingHistoryRef.current = true;
          try {
            canvas.remove(target);
            canvas.discardActiveObject();
            canvas.renderAll();
            setItemCount(canvas.getObjects().length);
            syncSel();
          } finally {
            applyingHistoryRef.current = false;
          }
          return;
        }
        applyObjectUX(target);
        target.setCoords();
        canvas.setActiveObject(target);
        // Stay in the current tool (never jump away from 文字!).
        syncCanvasObjectsForTool(canvas, activeToolRef.current);
        syncSel();
        canvas.renderAll();
        pushHistory(canvas);
      });

      // Drawing gesture state for circle / rect / arrow / redact / text / steps
      let startPoint: { x: number; y: number } | null = null;
      let activeShape: FabricObject | null = null;

      canvas.on("mouse:down", (opt) => {
        isInteractingRef.current = true;
        const tool = activeToolRef.current;
        if (!tool || tool === "select" || tool === "draw" || tool === "crop") {
          return;
        }
        // Always let resize/rotate handles modify the active object.
        if ((opt as unknown as { transform?: unknown }).transform) {
          return;
        }
        const currentActive = canvas.getActiveObject();
        // Clicking the currently active object lets users drag/resize/rotate (or
        // double-click text to edit) without spawning a duplicate shape.
        if (opt.target && opt.target === currentActive) {
          return;
        }
        // In text mode, clicking any existing (unselected) text edits it directly.
        if (opt.target && tool === "text" && getObjectKind(opt.target) === "text") {
          const existing = opt.target as FabricObject & {
            enterEditing?: () => void;
          };
          canvas.setActiveObject(existing);
          syncCanvasObjectsForTool(canvas, tool);
          existing.enterEditing?.();
          canvas.renderAll();
          return;
        }
        if (opt.target) {
          return;
        }
        // Starting a new shape/text on empty space: release the previous active
        // object cleanly while keeping the user locked on the current tool.
        if (currentActive) {
          canvas.discardActiveObject();
          syncCanvasObjectsForTool(canvas, tool);
          syncSel();
        }
        const pt = canvas.getScenePoint(opt.e);
        const col = colorRef.current;
        const sw = strokeWidthRef.current;

        if (tool === "text") {
          const itext = new fabric.IText("", {
            left: pt.x,
            top: pt.y,
            fontSize: TEXT_FONT_SIZES[sw] ?? 26,
            fill: col,
            fontFamily:
              '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif',
            fontWeight: "600",
            objectCaching: false,
            lineHeight: 1.25,
          }) as FabricObject & {
            data?: Record<string, unknown>;
            enterEditing?: () => void;
          };
          itext.data = { id: createId("text"), markupKind: "text" };
          applyObjectUX(itext);
          canvas.add(itext);
          canvas.setActiveObject(itext);
          syncCanvasObjectsForTool(canvas, tool);
          itext.enterEditing?.();
          canvas.renderAll();
          return;
        }

        if (tool === "steps") {
          const stepNum = nextStepNumberFromCanvas(canvas);
          const radius = Math.max(13, sw * 2 + 10);
          const circle = new fabric.Circle({
            radius,
            fill: col,
            stroke: "#ffffff",
            strokeWidth: 2,
            originX: "center",
            originY: "center",
            objectCaching: false,
          });
          const label = new fabric.FabricText(String(stepNum), {
            fontSize: Math.round(radius * 1.1),
            fontWeight: "700",
            fill: col === "#ffffff" ? "#09090b" : "#ffffff",
            originX: "center",
            originY: "center",
            objectCaching: false,
            fontFamily:
              '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
          });
          const group = new fabric.Group([circle, label], {
            left: pt.x,
            top: pt.y,
            originX: "center",
            originY: "center",
            objectCaching: false,
          }) as FabricObject & { data?: Record<string, unknown> };
          group.data = {
            id: createId("step"),
            markupKind: "step",
            stepNumber: stepNum,
          };
          applyObjectUX(group);
          group.selectable = false;
          group.evented = false;
          canvas.add(group);
          canvas.renderAll();
          pushHistory(canvas);
          return;
        }

        startPoint = { x: pt.x, y: pt.y };
        if (tool === "circle") {
          const ellipse = new fabric.Ellipse({
            left: pt.x,
            top: pt.y,
            rx: 1,
            ry: 1,
            fill: "transparent",
            stroke: col,
            strokeWidth: sw,
            originX: "left",
            originY: "top",
          }) as FabricObject & { data?: Record<string, unknown> };
          ellipse.data = { id: createId("circle"), markupKind: "circle" };
          applyObjectUX(ellipse);
          activeShape = ellipse;
          canvas.add(ellipse);
        } else if (tool === "rectangle") {
          const rectObj = new fabric.Rect({
            left: pt.x,
            top: pt.y,
            width: 1,
            height: 1,
            rx: 6,
            ry: 6,
            fill: "transparent",
            stroke: col,
            strokeWidth: sw,
          }) as FabricObject & { data?: Record<string, unknown> };
          rectObj.data = { id: createId("rect"), markupKind: "rectangle" };
          applyObjectUX(rectObj);
          activeShape = rectObj;
          canvas.add(rectObj);
        } else if (tool === "redact") {
          const mask = new fabric.Rect({
            left: pt.x,
            top: pt.y,
            width: 1,
            height: 1,
            fill: "rgba(24, 24, 27, 0.78)",
            stroke: "rgba(255, 255, 255, 0.55)",
            strokeWidth: 1,
            strokeDashArray: [4, 3],
          }) as FabricObject & { data?: Record<string, unknown> };
          mask.data = { id: createId("redact"), markupKind: "redact" };
          applyObjectUX(mask);
          activeShape = mask;
          canvas.add(mask);
        } else if (tool === "arrow") {
          const line = new fabric.Line([pt.x, pt.y, pt.x, pt.y], {
            stroke: col,
            strokeWidth: sw,
            strokeLineCap: "round",
          }) as FabricObject & { data?: Record<string, unknown> };
          line.data = { id: createId("arrow-preview"), markupKind: "arrow" };
          activeShape = line;
          canvas.add(line);
        }
      });

      canvas.on("mouse:move", (opt) => {
        if (!startPoint || !activeShape) return;
        const tool = activeToolRef.current;
        const pt = canvas.getScenePoint(opt.e);
        const left = Math.min(startPoint.x, pt.x);
        const top = Math.min(startPoint.y, pt.y);
        const width = Math.abs(pt.x - startPoint.x);
        const height = Math.abs(pt.y - startPoint.y);

        if (tool === "circle") {
          activeShape.set({
            left,
            top,
            rx: Math.max(1, width / 2),
            ry: Math.max(1, height / 2),
          } as Partial<FabricObject>);
        } else if (tool === "rectangle" || tool === "redact") {
          activeShape.set({
            left,
            top,
            width: Math.max(1, width),
            height: Math.max(1, height),
          } as Partial<FabricObject>);
        } else if (tool === "arrow") {
          activeShape.set({
            x2: pt.x,
            y2: pt.y,
          } as Partial<FabricObject>);
        }
        activeShape.setCoords();
        canvas.renderAll();
      });

      canvas.on("mouse:up", (opt) => {
        suppressBackdropClickUntilRef.current = Date.now() + 360;
        isInteractingRef.current = false;
        if (!startPoint || !activeShape) return;
        const tool = activeToolRef.current;
        const pt = canvas.getScenePoint(opt.e);
        const dx = pt.x - startPoint.x;
        const dy = pt.y - startPoint.y;
        const dist = Math.hypot(dx, dy);

        if (dist < 4) {
          canvas.remove(activeShape);
          startPoint = null;
          activeShape = null;
          return;
        }

        let created: FabricObject = activeShape;
        if (tool === "arrow") {
          const sx = startPoint.x;
          const sy = startPoint.y;
          const col = colorRef.current;
          const sw = strokeWidthRef.current;
          canvas.remove(activeShape);
          const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
          const headSize = Math.max(10, sw * 3.2);
          const line = new fabric.Line([sx, sy, pt.x, pt.y], {
            stroke: col,
            strokeWidth: sw,
            strokeLineCap: "round",
          });
          const head = new fabric.Triangle({
            left: pt.x,
            top: pt.y,
            width: headSize,
            height: headSize,
            fill: col,
            originX: "center",
            originY: "center",
            angle: angle + 90,
          });
          const group = new fabric.Group([line, head], {}) as FabricObject & {
            data?: Record<string, unknown>;
          };
          group.data = { id: createId("arrow"), markupKind: "arrow" };
          created = group;
          canvas.add(group);
        }

        applyObjectUX(created);
        created.setCoords();

        startPoint = null;
        activeShape = null;

        // Keep the user on the current tool (never jump back to 选择!).
        // Only the newly drawn shape stays interactive so dragging its handles
        // or border adjusts it directly, while empty clicks draw the next one.
        canvas.setActiveObject(created);
        syncCanvasObjectsForTool(canvas, tool);
        syncSel();
        canvas.renderAll();
        pushHistory(canvas);
      });

      // Restore initial draft or saved annotation if present
      if (!initialRestoredRef.current) {
        initialRestoredRef.current = true;
        const fromDraft = Boolean(launch.draft?.editorStateJson);
        const candidateState =
          launch.draft?.editorStateJson ??
          (activeAssetRef.current?.editorStateJson ?? null);
        if (candidateState && isOverlayState(candidateState)) {
          await loadStateIntoCanvas(canvas, candidateState);
          if (!fromDraft && activeAssetRef.current) {
            lastSavedSignatureRef.current = computeMarkupSignature(canvas);
          }
        }
      }

      return canvas;
    })();

    canvasReadyPromiseRef.current = task;
    return task;
  }, [
    computeMarkupSignature,
    launch.draft,
    launch.img,
    loadStateIntoCanvas,
    pushHistory,
    syncHistoryFlags,
  ]);

  // Apply tool mode to fabric.Canvas whenever activeTool changes.
  useEffect(() => {
    const canvas = fabricCanvasRef.current;
    const fabric = fabricModRef.current;
    if (!canvas || !fabric) return;

    const isDraw = activeTool === "draw";
    const isSelect = activeTool === "select";
    const isText = activeTool === "text";
    canvas.isDrawingMode = isDraw;
    canvas.selection = isSelect;

    if (isDraw) {
      const brush = new fabric.PencilBrush(canvas);
      brush.color = colorRef.current;
      brush.width = strokeWidthRef.current;
      canvas.freeDrawingBrush = brush;
    }

    if (!isSelect && !isEditingTextRef.current) {
      canvas.discardActiveObject();
      setHasSelection(false);
      setSelectedKind(null);
    }
    syncCanvasObjectsForTool(canvas, activeTool);
    canvas.defaultCursor =
      isSelect
        ? "default"
        : isText
          ? "text"
          : activeTool
            ? "crosshair"
            : "default";
    canvas.renderAll();
  }, [activeTool]);

  // Keep live brush color/width synced while drawing.
  useEffect(() => {
    const canvas = fabricCanvasRef.current;
    if (!canvas || activeTool !== "draw" || !canvas.freeDrawingBrush) return;
    canvas.freeDrawingBrush.color = color;
    canvas.freeDrawingBrush.width = strokeWidth;
  }, [activeTool, color, strokeWidth]);

  // Auto-init canvas when initial or async draft/saved overlay arrives so prior annotations appear immediately.
  useEffect(() => {
    const hasOverlay =
      isOverlayState(launch.draft?.editorStateJson) ||
      isOverlayState(activeAssetRef.current?.editorStateJson) ||
      (launch.match?.kind === "exact" &&
        !(
          launch.match.isCrossThread &&
          launch.settings.crossThreadPolicy === "prompt"
        ) &&
        isOverlayState(launch.match.asset?.editorStateJson));
    if (hasOverlay) {
      void ensureCanvas();
    }
  }, [
    ensureCanvas,
    launch.draft?.editorStateJson,
    launch.match,
    launch.settings.crossThreadPolicy,
  ]);

  // Keep banner, userNote, and activeAssetRef synced when background fingerprinting/matching completes.
  useEffect(() => {
    if (bannerDismissedRef.current) return;
    if (launch.draft) {
      const hasNote = Boolean(readUserNote(launch.draft.editorStateJson));
      if (hasNote && !noteDirtyRef.current && !userNoteRef.current.trim()) {
        const draftNote = readUserNote(launch.draft.editorStateJson);
        setUserNote(draftNote);
        userNoteRef.current = draftNote;
      }
      if (launch.draft.items.length > 0) {
        setPendingBanner({
          kind: "draft",
          text: `已恢复草稿（${launch.draft.items.length} 条${hasNote ? " + 备注" : ""}）`,
        });
        return;
      }
      if (hasNote) {
        setPendingBanner({
          kind: "draft",
          text: "已恢复草稿（含整体备注）",
        });
        return;
      }
    }
    const m = launch.match;
    if (!m || !m.asset) return;
    const assetNote = readUserNote(m.asset.editorStateJson);
    const hasAssetNote = Boolean(assetNote);
    const promptCross =
      m.isCrossThread &&
      launch.settings.crossThreadPolicy === "prompt" &&
      (m.kind === "exact" || m.kind === "weak_url");
    if (m.kind === "similar") {
      setPendingBanner({
        kind: "similar",
        text: `发现相似图批注（${m.asset.items.length} 条${hasAssetNote ? " + 备注" : ""}）`,
        asset: m.asset,
      });
      return;
    }
    if (promptCross) {
      setPendingBanner({
        kind: "cross-thread",
        text: `跨线程批注（${m.asset.items.length} 条${hasAssetNote ? " + 备注" : ""}）`,
        asset: m.asset,
      });
      return;
    }
    if (m.kind === "exact" && (m.asset.items.length > 0 || hasAssetNote)) {
      if (!activeAssetRef.current) {
        activeAssetRef.current = m.asset;
      }
      if (hasAssetNote && !noteDirtyRef.current && !userNoteRef.current.trim()) {
        setUserNote(assetNote);
        userNoteRef.current = assetNote;
        lastSavedSignatureRef.current = computeMarkupSignature(
          fabricCanvasRef.current,
        );
      }
      setPendingBanner({
        kind: "exact-loaded",
        text:
          m.asset.items.length > 0
            ? `已载入批注（${m.asset.items.length} 条${hasAssetNote ? " + 备注" : ""}）`
            : "已载入批注（含整体备注）",
        asset: m.asset,
      });
    }
  }, [
    computeMarkupSignature,
    launch.draft,
    launch.match,
    launch.settings.crossThreadPolicy,
  ]);

  // Keep overlay strictly locked to the painted <img> rectangle.
  useLayoutEffect(() => {
    const img = launch.img;
    let rafId = 0;

    const syncRect = () => {
      const next = computePaintedImageRect(img);
      if (!next) return;
      const prev = imgRectRef.current;
      if (
        prev &&
        Math.abs(prev.left - next.left) < 0.5 &&
        Math.abs(prev.top - next.top) < 0.5 &&
        Math.abs(prev.width - next.width) < 0.5 &&
        Math.abs(prev.height - next.height) < 0.5
      ) {
        return;
      }
      imgRectRef.current = next;
      setImgRect(next);

      const canvas = fabricCanvasRef.current;
      if (canvas && prev && prev.width > 1 && prev.height > 1) {
        const sx = next.width / prev.width;
        const sy = next.height / prev.height;
        canvas.setDimensions({
          width: Math.max(1, Math.round(next.width)),
          height: Math.max(1, Math.round(next.height)),
        });
        for (const obj of canvas.getObjects()) {
          obj.scaleX = (obj.scaleX ?? 1) * sx;
          obj.scaleY = (obj.scaleY ?? 1) * sy;
          obj.left = (obj.left ?? 0) * sx;
          obj.top = (obj.top ?? 0) * sy;
          applyObjectUX(obj);
          obj.setCoords();
        }
        canvas.calcOffset();
        canvas.renderAll();
      }
    };

    const schedule = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncRect);
    };

    syncRect();
    const ro = new ResizeObserver(schedule);
    ro.observe(img);
    ro.observe(launch.dialog);

    const mo = new MutationObserver(schedule);
    mo.observe(img, {
      attributes: true,
      attributeFilter: ["style", "class", "src"],
    });
    img.addEventListener("load", schedule);
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("scroll", schedule, {
      passive: true,
      capture: true,
    });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      mo.disconnect();
      img.removeEventListener("load", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [launch.dialog, launch.img]);

  // Dispose fabric canvas cleanly on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const canvas = fabricCanvasRef.current;
      if (canvas) {
        fabricCanvasRef.current = null;
        try {
          canvas.dispose();
        } catch {
          // Ignore disposal race.
        }
      }
    };
  }, []);

  const handleSelectTool = useCallback(
    async (tool: MarkupTool) => {
      if (busyRef.current) return;
      blurBackgroundEditable();
      setMoreOpen(false);
      if (activeToolRef.current === tool) {
        setActiveTool(null);
        return;
      }
      const canvas = await ensureCanvas();
      if (!canvas || !mountedRef.current) return;
      setActiveTool(tool);
      // Apply immediately to avoid a render-frame delay on first click.
      const fabric = fabricModRef.current;
      if (fabric) {
        const isDraw = tool === "draw";
        const isSelect = tool === "select";
        canvas.isDrawingMode = isDraw;
        canvas.selection = isSelect;
        if (isDraw) {
          const brush = new fabric.PencilBrush(canvas);
          brush.color = colorRef.current;
          brush.width = strokeWidthRef.current;
          canvas.freeDrawingBrush = brush;
        }
        if (!isSelect) {
          canvas.discardActiveObject();
          setHasSelection(false);
          setSelectedKind(null);
        }
        syncCanvasObjectsForTool(canvas, tool);
        canvas.renderAll();
      }
    },
    [blurBackgroundEditable, ensureCanvas],
  );

  const handleUndo = useCallback(async () => {
    const canvas = fabricCanvasRef.current;
    if (!canvas || historyIndexRef.current <= 0) return;
    historyIndexRef.current -= 1;
    const snap = historyRef.current[historyIndexRef.current];
    applyingHistoryRef.current = true;
    try {
      await canvas.loadFromJSON(JSON.parse(snap));
      const tool = activeToolRef.current;
      for (const obj of canvas.getObjects()) {
        applyObjectUX(obj);
        configureObjectForTool(obj, tool, obj === canvas.getActiveObject());
        obj.setCoords();
      }
      canvas.renderAll();
      setItemCount(canvas.getObjects().length);
      const active = canvas.getActiveObject();
      setHasSelection(Boolean(active));
      setSelectedKind(active ? getObjectKind(active) : null);
      syncHistoryFlags();
      persistDraftNow();
    } finally {
      applyingHistoryRef.current = false;
    }
  }, [persistDraftNow, syncHistoryFlags]);

  const handleRedo = useCallback(async () => {
    const canvas = fabricCanvasRef.current;
    if (!canvas || historyIndexRef.current >= historyRef.current.length - 1) {
      return;
    }
    historyIndexRef.current += 1;
    const snap = historyRef.current[historyIndexRef.current];
    applyingHistoryRef.current = true;
    try {
      await canvas.loadFromJSON(JSON.parse(snap));
      const tool = activeToolRef.current;
      for (const obj of canvas.getObjects()) {
        applyObjectUX(obj);
        configureObjectForTool(obj, tool, obj === canvas.getActiveObject());
        obj.setCoords();
      }
      canvas.renderAll();
      setItemCount(canvas.getObjects().length);
      const active = canvas.getActiveObject();
      setHasSelection(Boolean(active));
      setSelectedKind(active ? getObjectKind(active) : null);
      syncHistoryFlags();
      persistDraftNow();
    } finally {
      applyingHistoryRef.current = false;
    }
  }, [persistDraftNow, syncHistoryFlags]);

  const handleSelectColor = useCallback(
    (nextColor: string) => {
      setColor(nextColor);
      colorRef.current = nextColor;
      const canvas = fabricCanvasRef.current;
      const active = canvas?.getActiveObject();
      if (canvas && active) {
        if (applyStyleToObject(active, { color: nextColor })) {
          canvas.renderAll();
          pushHistory(canvas);
        }
      }
    },
    [pushHistory],
  );

  const handleSelectStrokeWidth = useCallback(
    (nextWidth: number) => {
      setStrokeWidth(nextWidth);
      strokeWidthRef.current = nextWidth;
      const canvas = fabricCanvasRef.current;
      const active = canvas?.getActiveObject();
      if (canvas && active) {
        if (applyStyleToObject(active, { strokeWidth: nextWidth })) {
          canvas.renderAll();
          pushHistory(canvas);
        }
      }
    },
    [pushHistory],
  );

  const handleEditSelectedText = useCallback(() => {
    const canvas = fabricCanvasRef.current;
    const active = canvas?.getActiveObject() as
      | (FabricObject & { enterEditing?: () => void })
      | null
      | undefined;
    if (!canvas || !active || getObjectKind(active) !== "text") return;
    active.enterEditing?.();
    canvas.renderAll();
  }, []);

  const handleFinishEditingText = useCallback(() => {
    const canvas = fabricCanvasRef.current;
    const active = canvas?.getActiveObject() as
      | (FabricObject & { isEditing?: boolean; exitEditing?: () => void })
      | null
      | undefined;
    if (!canvas || !active?.isEditing) return;
    active.exitEditing?.();
    canvas.renderAll();
  }, []);

  const handleDeleteSelected = useCallback(() => {
    const canvas = fabricCanvasRef.current;
    if (!canvas) return;
    const active = canvas.getActiveObjects();
    if (active.length === 0) return;
    for (const obj of active) canvas.remove(obj);
    canvas.discardActiveObject();
    canvas.renderAll();
    setHasSelection(false);
    setSelectedKind(null);
    pushHistory(canvas);
  }, [pushHistory]);

  const handleClearAll = useCallback(() => {
    const canvas = fabricCanvasRef.current;
    if (canvas) {
      canvas.clear();
      canvas.renderAll();
      pushHistory(canvas);
    }
    setHasSelection(false);
    setSelectedKind(null);
    setIsEditingText(false);
    setUserNote("");
    userNoteRef.current = "";
    noteDirtyRef.current = true;
    lastSavedSignatureRef.current = null;
    setNoteOpen(false);
    bannerDismissedRef.current = true;
    setPendingBanner(null);
    setTransform(DEFAULT_TRANSFORM_STATE);
    transformRef.current = DEFAULT_TRANSFORM_STATE;
    removeCurrentDraft();
    setItemCount(0);
    setClearConfirmOpen(false);
    requestAnimationFrame(() => blurBackgroundEditable());
    toast.success("已清空标注（可撤销恢复）");
  }, [blurBackgroundEditable, pushHistory, removeCurrentDraft]);

  // Release focus from any background composer behind the fullscreen lightbox
  // so single-key shortcuts never leak into the thread draft.
  useEffect(() => {
    blurBackgroundEditable();
  }, [blurBackgroundEditable]);

  // Prevent releasing a brush stroke, shape drag, or resize handle outside the
  // image from bubbling as a backdrop click that closes BB's ImageLightbox.
  useEffect(() => {
    const endInteraction = () => {
      if (!isInteractingRef.current) return;
      isInteractingRef.current = false;
      suppressBackdropClickUntilRef.current = Date.now() + 360;
    };

    const onDialogClickCapture = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      // Allow explicit lightbox controls (close, prev/next) and our own UI.
      if (
        target.closest(
          "button, a, [role='button'], [role='menuitem'], [role='menuitemcheckbox'], .imk-dock, .imk-menu, .imk-confirm-dialog, .imk-overlay-root, .imk-crop-mask",
        )
      ) {
        return;
      }

      if (
        isInteractingRef.current ||
        Date.now() < suppressBackdropClickUntilRef.current
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (activeToolRef.current !== null) {
        event.preventDefault();
        event.stopPropagation();
        const canvas = fabricCanvasRef.current;
        if (canvas) {
          const active = canvas.getActiveObject() as
            | (FabricObject & { isEditing?: boolean; exitEditing?: () => void })
            | null
            | undefined;
          if (active?.isEditing) {
            active.exitEditing?.();
            canvas.renderAll();
          } else if (active) {
            canvas.discardActiveObject();
            setHasSelection(false);
            setSelectedKind(null);
            canvas.renderAll();
          }
        }
      }
    };

    window.addEventListener("pointerup", endInteraction, true);
    window.addEventListener("pointercancel", endInteraction, true);
    window.addEventListener("mouseup", endInteraction, true);
    launch.dialog.addEventListener("click", onDialogClickCapture, true);
    return () => {
      window.removeEventListener("pointerup", endInteraction, true);
      window.removeEventListener("pointercancel", endInteraction, true);
      window.removeEventListener("mouseup", endInteraction, true);
      launch.dialog.removeEventListener("click", onDialogClickCapture, true);
    };
  }, [launch.dialog]);

  // Keyboard isolation: ONLY intercepts while actively editing or menu open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      const editable = isEditableTarget(event.target);
      const canvas = fabricCanvasRef.current;
      const editingText = Boolean(
        (canvas?.getActiveObject() as { isEditing?: boolean } | null | undefined)
          ?.isEditing,
      );

      if (event.key === "Escape") {
        if (clearConfirmOpen) return;
        if (moreOpen) {
          event.preventDefault();
          event.stopPropagation();
          setMoreOpen(false);
          return;
        }
        if (noteOpen) {
          event.preventDefault();
          event.stopPropagation();
          setNoteOpen(false);
          return;
        }
        if (activeToolRef.current === "crop") {
          event.preventDefault();
          event.stopPropagation();
          setCropDraft(null);
          setActiveTool(null);
          return;
        }
        if (editingText) {
          event.preventDefault();
          event.stopPropagation();
          const active = canvas?.getActiveObject() as
            | (FabricObject & { exitEditing?: () => void })
            | null
            | undefined;
          active?.exitEditing?.();
          canvas?.renderAll();
          return;
        }
        if (activeToolRef.current !== null) {
          event.preventDefault();
          event.stopPropagation();
          setActiveTool(null);
          return;
        }
        // In view mode, let BB close the lightbox naturally (draft flushes on teardown).
        return;
      }

      if (
        (event.metaKey || event.ctrlKey) &&
        event.key === "Enter" &&
        editingText
      ) {
        event.preventDefault();
        event.stopPropagation();
        const active = canvas?.getActiveObject() as
          | (FabricObject & { exitEditing?: () => void })
          | null
          | undefined;
        active?.exitEditing?.();
        canvas?.renderAll();
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        if (editable || editingText) return;
        if (!fabricCanvasRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) void handleRedo();
        else void handleUndo();
        return;
      }

      if (
        (event.key === "Delete" || event.key === "Backspace") &&
        !editable &&
        !editingText &&
        hasSelection
      ) {
        event.preventDefault();
        event.stopPropagation();
        handleDeleteSelected();
        return;
      }

      // Single-key tool shortcuts (ignored while typing or with modifier keys).
      if (
        !editable &&
        !editingText &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        const mappedTool = SHORTCUT_TO_TOOL[event.key.toLowerCase()];
        if (mappedTool) {
          event.preventDefault();
          event.stopPropagation();
          void handleSelectTool(mappedTool);
          return;
        }
      }

      // Arrow-key nudging whenever an annotation is selected (2px, Shift = 10px).
      if (
        !editable &&
        !editingText &&
        (event.key === "ArrowLeft" ||
          event.key === "ArrowRight" ||
          event.key === "ArrowUp" ||
          event.key === "ArrowDown")
      ) {
        if (activeToolRef.current !== null && canvas) {
          const active = canvas.getActiveObject();
          if (active) {
            const step = event.shiftKey ? 10 : 2;
            const dx =
              event.key === "ArrowLeft"
                ? -step
                : event.key === "ArrowRight"
                  ? step
                  : 0;
            const dy =
              event.key === "ArrowUp"
                ? -step
                : event.key === "ArrowDown"
                  ? step
                  : 0;
            event.preventDefault();
            event.stopPropagation();
            active.set({
              left: (active.left ?? 0) + dx,
              top: (active.top ?? 0) + dy,
            });
            active.setCoords();
            canvas.renderAll();
            pushHistory(canvas);
            return;
          }
        }
        if (
          (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
          activeToolRef.current !== null
        ) {
          // Prevent BB lightbox from switching images while drawing.
          event.stopPropagation();
        }
        return;
      }

      if (
        (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
        (activeToolRef.current !== null || editable || editingText)
      ) {
        // Prevent BB lightbox from switching images while drawing or typing.
        event.stopPropagation();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    clearConfirmOpen,
    handleDeleteSelected,
    handleRedo,
    handleSelectTool,
    handleUndo,
    hasSelection,
    moreOpen,
    noteOpen,
    pushHistory,
  ]);

  const hintText = isEditingText
    ? "输入文字后点「完成」、按 Esc 或 ⌘/Ctrl+Enter"
    : activeTool === "text"
      ? hasSelection
        ? "拖角点缩放 · 顶圈旋转 · 双击/改字编辑 · 点空白继续加文字"
        : "点击图片添加文字 · 点击已有文字可修改"
      : activeTool === "circle" || activeTool === "rectangle"
        ? hasSelection
          ? "拖角点缩放 · 拖边框移动 · 点空白/框内继续画"
          : null
        : activeTool === "arrow"
          ? hasSelection
            ? "拖角点缩放 · 顶圈旋转 · 拖空白继续画"
            : null
          : activeTool === "redact"
            ? hasSelection
              ? "拖角点缩放 · 拖空白继续打码（导出时真实马赛克）"
              : "框选区域将在导出时真实马赛克打码"
            : activeTool === "steps"
              ? "点击依次放置编号 1、2、3…"
              : activeTool === "select"
                ? selectedKind === "text"
                  ? "拖拽移动 · 角点缩放 · 顶圈旋转 · 双击改字 · 方向键微调"
                  : hasSelection
                    ? "拖拽移动 · 圆点缩放 · 顶圈旋转 · 方向键微调 · Delete 删除"
                    : "点击标注选中，拖拽移动 / 缩放 / 旋转"
                : null;

  const transformedSummary = (() => {
    const parts: string[] = [];
    if (transform.crop) parts.push("已裁剪");
    if (normalizeRotation(transform.rotation) !== 0) {
      parts.push(`旋转 ${normalizeRotation(transform.rotation)}°`);
    }
    if (transform.flipX) parts.push("水平翻转");
    return parts.join(" · ");
  })();

  useLayoutEffect(() => {
    const dock = dockRef.current;
    const bar = barRef.current;
    if (!dock || !bar) return;
    const extraAboveBar = Math.max(0, dock.offsetHeight - bar.offsetHeight);
    setMoreSideOffset(Math.round(extraAboveBar + 12));
  }, [
    activeTool,
    hintText,
    moreOpen,
    noteOpen,
    pendingBanner,
    transformedSummary,
    userNote,
  ]);

  useEffect(() => {
    if (!noteOpen) return;
    const id = requestAnimationFrame(() => {
      const el = noteInputRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        try {
          el.setSelectionRange(len, len);
        } catch {
          // Ignore non-selectable input edge cases.
        }
      }
    });
    return () => cancelAnimationFrame(id);
  }, [noteOpen]);

  // Resolve a CORS-safe HTMLImageElement for canvas export.
  const loadExportImage = useCallback(async (): Promise<HTMLImageElement> => {
    const safeBlob = launch.fingerprintResult?.safeBlob ?? null;
    if (safeBlob && safeBlob.size > 0) {
      const url = URL.createObjectURL(safeBlob);
      try {
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("无法解码原图字节"));
          img.src = url;
        });
        return img;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    return launch.img;
  }, [launch.fingerprintResult?.safeBlob, launch.img]);

  const persistToServer = useCallback(
    async (
      canvas: FabricCanvas | null,
      items: NormalizedAnnotationItem[],
    ): Promise<ImageAnnotationAsset | null> => {
      if (!launch.projectId || !saveAnnotation) return null;
      const policy = launch.settings.crossThreadPolicy;
      const m = launch.match;
      const crossThreadPromptConflict =
        policy === "prompt" &&
        Boolean(m?.isCrossThread) &&
        (m?.kind === "exact" || m?.kind === "weak_url");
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

      const state = serializeCanvasState(canvas);
      const saveInput: SaveMarkupAnnotationInput = {
        editorStateJson: state,
        items,
        scope: desiredScope,
      };
      if (sameScopeSelected && selected) {
        saveInput.scopeKey = selected.scopeKey;
        saveInput.expectedRevision = selected.revision;
      } else if (
        (desiredScope === "thread" &&
          (independentRef.current ||
            policy === "isolate-thread" ||
            (crossThreadPromptConflict && !explicitReuseRef.current))) ||
        (desiredScope === "auto" && !selected)
      ) {
        saveInput.expectedRevision = 0;
      }

      const saved = await saveAnnotation(saveInput);
      activeAssetRef.current = saved;
      lastSavedSignatureRef.current = computeMarkupSignature(canvas);
      onSaved?.(saved);
      return saved;
    },
    [
      computeMarkupSignature,
      computeScopeKey,
      launch.match,
      launch.projectId,
      launch.settings.crossThreadPolicy,
      onSaved,
      saveAnnotation,
      serializeCanvasState,
      targetAssetKey,
    ],
  );

  const handleSaveOnly = async () => {
    if (busyRef.current) return;
    setMoreOpen(false);
    const canvas = fabricCanvasRef.current;
    const items = canvas ? extractItemsFromOverlayCanvas(canvas) : [];
    setBusy("save");
    try {
      const saved = await persistToServer(canvas, items);
      if (saved) {
        removeCurrentDraft();
        toast.success("批注已保存");
      } else {
        persistDraftNow();
        toast.success("已保存到本地草稿");
      }
    } catch (error) {
      persistDraftNow();
      experimental_showErrorToast({
        error,
        fallbackMessage: "保存批注失败，已保留本地草稿",
      });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleAddToChat = async () => {
    if (busyRef.current) return;
    if (!activeComposer) {
      toast.info("当前没有可用的输入框，请先回到会话再添加");
      return;
    }
    setMoreOpen(false);
    setBusy("add");
    try {
      const canvas = fabricCanvasRef.current;
      const items = canvas ? extractItemsFromOverlayCanvas(canvas) : [];
      const srcImg = await loadExportImage();

      let uploads: MarkupUploadBlob[];
      const displayName = launch.context.fileName ?? "image";
      const baseName = displayName.replace(/\.[^.]+$/u, "");
      if (outputMode === "layered") {
        const { baseBlob, overlayBlob } = await exportInPlaceLayeredImages({
          sourceImage: srcImg,
          sourceBlob: launch.fingerprintResult?.safeBlob ?? null,
          canvas,
          transform: transformRef.current,
        });
        const ext = baseBlob.type === "image/jpeg" ? "jpg" : "png";
        uploads = [
          {
            blob: baseBlob,
            fileName: `${baseName}.${ext}`,
            mimeType: baseBlob.type || "image/png",
          },
          {
            blob: overlayBlob,
            fileName: `${baseName}.markup.png`,
            mimeType: "image/png",
          },
        ];
      } else {
        const png = await exportInPlaceCompositedPng({
          sourceImage: srcImg,
          canvas,
          transform: transformRef.current,
        });
        uploads = [
          {
            blob: png,
            fileName: `${baseName}.annotated.png`,
            mimeType: "image/png",
          },
        ];
      }

      if (!launch.projectId) {
        toast.info("当前不在项目上下文中，无法上传附件到聊天");
        return;
      }

      const quote = launch.settings.includeTextQuote
        ? formatMarkupQuote({
            outputMode,
            items,
            fileName: displayName,
            aliases: activeAssetRef.current?.aliases ?? [],
            userNote: userNoteRef.current,
            matchKind: launch.match?.kind ?? "none",
          })
        : userNoteRef.current.trim();

      await addMarkupToComposerDraft({
        composer: activeComposer,
        uploadAttachment,
        projectId: launch.projectId,
        fileName: displayName,
        quote,
        blobs: uploads,
      });

      const hasMeaningfulMarkup =
        items.length > 0 ||
        Boolean(userNoteRef.current.trim()) ||
        !isIdentityTransform(transformRef.current);
      if (hasMeaningfulMarkup && launch.projectId && saveAnnotation) {
        try {
          await persistToServer(canvas, items);
          removeCurrentDraft();
        } catch {
          persistDraftNow();
        }
      } else if (hasMeaningfulMarkup) {
        persistDraftNow();
      }

      toast.success(
        outputMode === "layered"
          ? "已添加原图 + 透明标注层到输入框（未发送）"
          : "已添加到输入框（未发送）",
      );
    } catch (error) {
      persistDraftNow();
      experimental_showErrorToast({
        error,
        fallbackMessage: "添加到聊天失败",
      });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleDownload = async () => {
    if (busyRef.current) return;
    setMoreOpen(false);
    setBusy("download");
    try {
      const canvas = fabricCanvasRef.current;
      const srcImg = await loadExportImage();
      const baseName = (launch.context.fileName ?? "image").replace(
        /\.[^.]+$/u,
        "",
      );
      if (outputMode === "layered") {
        const { baseBlob, overlayBlob } = await exportInPlaceLayeredImages({
          sourceImage: srcImg,
          sourceBlob: launch.fingerprintResult?.safeBlob ?? null,
          canvas,
          transform: transformRef.current,
        });
        const ext = baseBlob.type === "image/jpeg" ? "jpg" : "png";
        const r1 = await experimental_saveFile({
          fileName: `${baseName}.${ext}`,
          blob: baseBlob,
        });
        const r2 = await experimental_saveFile({
          fileName: `${baseName}.markup.png`,
          blob: overlayBlob,
        });
        if (r1 === "started" && r2 === "started") {
          toast.success("已开始下载原图与透明标注层");
        } else if (r1 === "started" || r2 === "started") {
          toast.warning("部分文件下载未启动，请重试");
        } else {
          toast.error("下载失败");
        }
      } else {
        const png = await exportInPlaceCompositedPng({
          sourceImage: srcImg,
          canvas,
          transform: transformRef.current,
        });
        const res = await experimental_saveFile({
          fileName: `${baseName}.annotated.png`,
          blob: png,
        });
        if (res === "started") {
          toast.success("已开始下载标注图");
        } else {
          toast.error("下载失败");
        }
      }
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "导出下载失败",
      });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleCopy = async () => {
    if (busyRef.current) return;
    setMoreOpen(false);
    setBusy("copy");
    try {
      const canvas = fabricCanvasRef.current;
      const srcImg = await loadExportImage();
      const png = await ensurePngBlob(
        await exportInPlaceCompositedPng({
          sourceImage: srcImg,
          canvas,
          transform: transformRef.current,
        }),
      );
      const ok = await copyImageBlobToClipboard(png);
      if (ok) toast.success("已复制标注图到剪贴板");
      else toast.error("剪贴板复制失败");
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "复制失败",
      });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleBannerReuse = async () => {
    const asset = pendingBanner?.asset;
    if (!asset) {
      setPendingBanner(null);
      return;
    }
    explicitReuseRef.current = true;
    explicitScopeRef.current = asset.scopeKey?.startsWith("thr:")
      ? "thread"
      : "project";
    activeAssetRef.current = asset;
    if (migrateAnnotation && launch.match?.kind === "similar") {
      try {
        const migrated = await migrateAnnotation({
          sourceAssetKey: asset.assetKey,
          ...(asset.scopeKey ? { sourceScopeKey: asset.scopeKey } : {}),
        });
        activeAssetRef.current = migrated;
      } catch {
        // Continue applying visually.
      }
    }
    if (isOverlayState(asset.editorStateJson)) {
      const canvas = await ensureCanvas();
      if (canvas) await loadStateIntoCanvas(canvas, asset.editorStateJson);
    }
    setUserNote(readUserNote(asset.editorStateJson));
    userNoteRef.current = readUserNote(asset.editorStateJson);
    lastSavedSignatureRef.current = computeMarkupSignature(
      fabricCanvasRef.current,
    );
    bannerDismissedRef.current = true;
    setPendingBanner(null);
    toast.success("已复用批注");
  };

  const handleBannerIndependent = () => {
    explicitReuseRef.current = false;
    explicitScopeRef.current = "thread";
    independentRef.current = true;
    activeAssetRef.current = null;
    lastSavedSignatureRef.current = null;
    bannerDismissedRef.current = true;
    setPendingBanner(null);
  };

  const handleBannerDiscardDraft = () => {
    removeCurrentDraft();
    const canvas = fabricCanvasRef.current;
    if (canvas) {
      applyingHistoryRef.current = true;
      try {
        canvas.clear();
        canvas.renderAll();
        const emptySnap = JSON.stringify(canvas.toObject(SERIALIZE_PROPS));
        historyRef.current = [emptySnap];
        historyIndexRef.current = 0;
        syncHistoryFlags();
      } finally {
        applyingHistoryRef.current = false;
      }
      setItemCount(0);
    }
    setHasSelection(false);
    setSelectedKind(null);
    setTransform(DEFAULT_TRANSFORM_STATE);
    transformRef.current = DEFAULT_TRANSFORM_STATE;
    setUserNote("");
    userNoteRef.current = "";
    noteDirtyRef.current = false;
    bannerDismissedRef.current = true;
    setPendingBanner(null);
  };

  // Interactive crop drag handlers
  const handleCropPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    isInteractingRef.current = true;
    const bounds = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
    cropStartRef.current = { x, y };
    setCropDraft({ x, y, w: 0.01, h: 0.01 });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCropPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!cropStartRef.current) return;
    e.stopPropagation();
    const bounds = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
    const s = cropStartRef.current;
    setCropDraft({
      x: Math.min(s.x, x),
      y: Math.min(s.y, y),
      w: Math.max(0.01, Math.abs(x - s.x)),
      h: Math.max(0.01, Math.abs(y - s.y)),
    });
  };

  const handleCropPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    isInteractingRef.current = false;
    suppressBackdropClickUntilRef.current = Date.now() + 360;
    cropStartRef.current = null;
  };

  const handleApplyCrop = () => {
    if (!cropDraft || cropDraft.w < 0.05 || cropDraft.h < 0.05) {
      setCropDraft(null);
      setActiveTool(null);
      return;
    }
    setTransform((prev) => ({ ...prev, crop: cropDraft }));
    setCropDraft(null);
    setActiveTool(null);
    toast.success("已应用裁剪（导出与添加到聊天时生效）");
  };

  const transformed = !isIdentityTransform(transform);
  const bottomOffset = launch.hasCounterBelow
    ? "calc(44px + env(safe-area-inset-bottom, 0px))"
    : "calc(16px + env(safe-area-inset-bottom, 0px))";

  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

  const overlayContent = (
    <>
      {/* In-place transform preview (only when rotated / flipped) */}
      {imgRect && (transform.rotation !== 0 || transform.flipX) ? (
        <div
          className="imk-transform-preview"
          style={{
            left: imgRect.left,
            top: imgRect.top,
            width: imgRect.width,
            height: imgRect.height,
          }}
          onClick={stop}
        >
          <img
            src={launch.src}
            alt=""
            style={{
              transform: `${transform.rotation ? `rotate(${transform.rotation}deg)` : ""} ${transform.flipX ? "scaleX(-1)" : ""}`.trim(),
            }}
          />
        </div>
      ) : null}

      {/* Transparent fabric.Canvas overlay locked to painted <img> rect */}
      {imgRect ? (
        <div
          ref={overlayHostRef}
          className="imk-overlay-root"
          data-image-markup-overlay="true"
          data-active={
            activeTool !== null && activeTool !== "crop" ? "true" : "false"
          }
          style={{
            left: imgRect.left,
            top: imgRect.top,
            width: imgRect.width,
            height: imgRect.height,
          }}
          onClick={stop}
          onPointerDown={
            activeTool !== null && activeTool !== "crop"
              ? (e) => {
                  isInteractingRef.current = true;
                  e.stopPropagation();
                }
              : undefined
          }
          onWheel={
            activeTool !== null && activeTool !== "crop" ? stop : undefined
          }
        >
          <canvas ref={canvasElRef} />
        </div>
      ) : null}

      {/* Read-only applied crop preview mask when not actively dragging crop */}
      {imgRect && transform.crop && activeTool !== "crop" ? (
        <div
          className="imk-crop-applied-frame"
          style={{
            left: imgRect.left,
            top: imgRect.top,
            width: imgRect.width,
            height: imgRect.height,
          }}
        >
          <div
            className="imk-crop-applied-window"
            style={{
              left: `${transform.crop.x * 100}%`,
              top: `${transform.crop.y * 100}%`,
              width: `${transform.crop.w * 100}%`,
              height: `${transform.crop.h * 100}%`,
            }}
          />
        </div>
      ) : null}

      {/* Interactive crop selection mask */}
      {activeTool === "crop" && imgRect ? (
        <div
          className="imk-crop-mask"
          style={{
            left: imgRect.left,
            top: imgRect.top,
            width: imgRect.width,
            height: imgRect.height,
          }}
          onClick={stop}
          onPointerDown={handleCropPointerDown}
          onPointerMove={handleCropPointerMove}
          onPointerUp={handleCropPointerUp}
        >
          {cropDraft ? (
            <div
              className="imk-crop-selection"
              style={{
                left: `${cropDraft.x * 100}%`,
                top: `${cropDraft.y * 100}%`,
                width: `${cropDraft.w * 100}%`,
                height: `${cropDraft.h * 100}%`,
              }}
            />
          ) : null}
        </div>
      ) : null}

      {/* Centered bottom minimal dock built with native @bb-ui/* primitives */}
      <TooltipProvider delayDuration={250}>
        <div
          ref={dockRef}
          className="imk-dock"
          data-image-markup-bar="true"
          style={{ bottom: bottomOffset }}
          onClick={stop}
          onPointerDown={stop}
          onWheel={stop}
        >
          {/* Optional compact banner (draft / similar / cross-thread / saved) */}
          {pendingBanner ? (
            <div className="imk-surface imk-banner" role="status">
              <span className="imk-banner-text">{pendingBanner.text}</span>
              {pendingBanner.kind === "draft" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleBannerDiscardDraft}
                >
                  丢弃
                </Button>
              ) : pendingBanner.kind === "similar" ||
                pendingBanner.kind === "cross-thread" ? (
                <>
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    onClick={() => void handleBannerReuse()}
                  >
                    复用
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleBannerIndependent}
                  >
                    独立
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}

          {/* Dedicated overall note row (independent from color/stroke controls & crop) */}
          {noteOpen ? (
            <div className="imk-surface imk-note-bar">
              <span className="imk-note-bar-label">整体备注</span>
              <div className="imk-note-bar-input">
                <Input
                  ref={noteInputRef}
                  value={userNote}
                  placeholder="补充整体修改说明…"
                  aria-label="整体备注"
                  onChange={(e) => {
                    noteDirtyRef.current = true;
                    setUserNote(e.target.value);
                    userNoteRef.current = e.target.value;
                    persistDraftNow();
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      persistDraftNow();
                      setNoteOpen(false);
                    }
                  }}
                />
              </div>
              {userNote.trim() ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="清空整体备注"
                  onClick={() => {
                    noteDirtyRef.current = true;
                    setUserNote("");
                    userNoteRef.current = "";
                    persistDraftNow();
                    noteInputRef.current?.focus();
                  }}
                >
                  清空
                </Button>
              ) : null}
              <Button
                type="button"
                variant="default"
                size="sm"
                aria-label="完成整体备注"
                onClick={() => {
                  persistDraftNow();
                  setNoteOpen(false);
                }}
              >
                完成
              </Button>
            </div>
          ) : userNote.trim() ? (
            <div className="imk-surface imk-status-pill" role="status">
              <button
                type="button"
                className="imk-note-chip-btn"
                title={userNote}
                onClick={() => setNoteOpen(true)}
              >
                备注：{userNote.trim()}
              </button>
            </div>
          ) : null}

          {/* Active crop/transform indicator with one-click reset */}
          {transformedSummary && activeTool !== "crop" ? (
            <div className="imk-surface imk-status-pill" role="status">
              <span>{transformedSummary}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setTransform(DEFAULT_TRANSFORM_STATE)}
              >
                重置
              </Button>
            </div>
          ) : null}

          {/* Contextual concise usage hint (never obscures the image) */}
          {hintText ? (
            <div className="imk-surface imk-hint-pill" role="status">
              {hintText}
            </div>
          ) : null}

          {/* Secondary minimal context sub-bar */}
          {activeTool === "crop" ? (
            <div className="imk-surface imk-subbar">
              <span className="px-1 text-xs text-muted-foreground whitespace-nowrap">
                拖拽框选裁剪区域
              </span>
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={handleApplyCrop}
              >
                应用
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCropDraft(null);
                  setActiveTool(null);
                }}
              >
                取消
              </Button>
            </div>
          ) : activeTool !== null ? (
            <div className="imk-surface imk-subbar">
              {PRESET_COLORS.map((swatch) => (
                <button
                  key={swatch.value}
                  type="button"
                  className="imk-swatch"
                  style={{ backgroundColor: swatch.value }}
                  aria-label={`颜色 ${swatch.label}`}
                  aria-pressed={color === swatch.value}
                  onClick={() => handleSelectColor(swatch.value)}
                />
              ))}
              <Separator orientation="vertical" className="mx-0.5 h-5" />
              {STROKE_SIZES.map((s) => (
                <Button
                  key={s.value}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={
                    selectedKind === "text" || activeTool === "text"
                      ? `字号 ${s.label}`
                      : `粗细 ${s.label}`
                  }
                  aria-pressed={strokeWidth === s.value}
                  onClick={() => handleSelectStrokeWidth(s.value)}
                >
                  {s.label}
                </Button>
              ))}
              {isEditingText ? (
                <>
                  <Separator orientation="vertical" className="mx-0.5 h-5" />
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    aria-label="完成文字编辑"
                    onClick={handleFinishEditingText}
                  >
                    完成
                  </Button>
                </>
              ) : hasSelection && selectedKind === "text" ? (
                <>
                  <Separator orientation="vertical" className="mx-0.5 h-5" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="编辑文字"
                    onClick={handleEditSelectedText}
                  >
                    改字
                  </Button>
                </>
              ) : null}
              {hasSelection ? (
                <>
                  <Separator orientation="vertical" className="mx-0.5 h-5" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    aria-label="删除选中标注"
                    onClick={handleDeleteSelected}
                  >
                    删除
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}

          {/* Single-row primary toolbar */}
          <div
            ref={barRef}
            className="imk-surface imk-bar"
            role="toolbar"
            aria-label="图片批注工具栏"
          >
            <div className="imk-tools-scroll">
              {TOOL_ITEMS.map((item) => (
                <Tooltip key={item.id}>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="rounded-full shrink-0"
                      aria-label={item.label}
                      aria-pressed={activeTool === item.id}
                      disabled={Boolean(busy)}
                      onClick={() => void handleSelectTool(item.id)}
                    >
                      {item.icon}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="imk-tooltip">
                    {item.tooltip ?? item.label}
                  </TooltipContent>
                </Tooltip>
              ))}
              <Separator orientation="vertical" className="mx-1 h-5 shrink-0" />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="rounded-full shrink-0"
                    aria-label="撤销"
                    disabled={!canUndo || Boolean(busy)}
                    onClick={() => void handleUndo()}
                  >
                    <SvgIcon>
                      <path d="M9 14 4 9l5-5" />
                      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11" />
                    </SvgIcon>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" className="imk-tooltip">
                  撤销
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="rounded-full shrink-0"
                    aria-label="重做"
                    disabled={!canRedo || Boolean(busy)}
                    onClick={() => void handleRedo()}
                  >
                    <SvgIcon>
                      <path d="m15 14 5-5-5-5" />
                      <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5 5.5 5.5 0 0 0 9.5 20H13" />
                    </SvgIcon>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" className="imk-tooltip">
                  重做
                </TooltipContent>
              </Tooltip>

              <DropdownMenu
                modal={false}
                open={moreOpen}
                onOpenChange={setMoreOpen}
              >
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="rounded-full shrink-0"
                    aria-label="更多操作"
                    disabled={Boolean(busy)}
                  >
                    <SvgIcon>
                      <circle cx="12" cy="12" r="1" />
                      <circle cx="19" cy="12" r="1" />
                      <circle cx="5" cy="12" r="1" />
                    </SvgIcon>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="top"
                  align="end"
                  sideOffset={moreSideOffset}
                  collisionPadding={12}
                  className="imk-menu min-w-48"
                  onClick={stop}
                  onPointerDown={stop}
                  onCloseAutoFocus={(event) => {
                    if (focusNoteOnOpenRef.current) {
                      event.preventDefault();
                      focusNoteOnOpenRef.current = false;
                    }
                  }}
                >
                  <DropdownMenuLabel>输出模式</DropdownMenuLabel>
                  <DropdownMenuCheckboxItem
                    checked={outputMode === "composited"}
                    onCheckedChange={() => setOutputMode("composited")}
                  >
                    合成单图
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    checked={outputMode === "layered"}
                    onCheckedChange={() => setOutputMode("layered")}
                  >
                    原图 + 透明层
                  </DropdownMenuCheckboxItem>

                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>画面调整</DropdownMenuLabel>
                  <DropdownMenuItem
                    onSelect={() => {
                      void handleSelectTool("crop");
                    }}
                  >
                    裁剪
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      setTransform((prev) => ({
                        ...prev,
                        rotation: normalizeRotation(prev.rotation - 90),
                      }))
                    }
                  >
                    向左旋转 90°
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      setTransform((prev) => ({
                        ...prev,
                        rotation: normalizeRotation(prev.rotation + 90),
                      }))
                    }
                  >
                    向右旋转 90°
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      setTransform((prev) => ({ ...prev, flipX: !prev.flipX }))
                    }
                  >
                    水平翻转
                  </DropdownMenuItem>
                  {transformed ? (
                    <DropdownMenuItem
                      onSelect={() => setTransform(DEFAULT_TRANSFORM_STATE)}
                    >
                      重置变换
                    </DropdownMenuItem>
                  ) : null}

                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      if (!noteOpen) {
                        focusNoteOnOpenRef.current = true;
                        setNoteOpen(true);
                      } else {
                        setNoteOpen(false);
                      }
                    }}
                  >
                    {noteOpen ? "收起整体备注" : "整体备注"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void handleDownload()}>
                    下载图片
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void handleCopy()}>
                    复制到剪贴板
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void handleSaveOnly()}>
                    保存批注
                  </DropdownMenuItem>

                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={
                      itemCount === 0 && !userNote.trim() && !transformed
                    }
                    className="text-destructive focus:text-destructive"
                    onSelect={() => setClearConfirmOpen(true)}
                  >
                    清空标注
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <Button
              type="button"
              variant="default"
              size="sm"
              className="rounded-full shrink-0 gap-1.5"
              disabled={Boolean(busy)}
              onClick={() => void handleAddToChat()}
              aria-label={
                itemCount > 0
                  ? `添加到聊天（${itemCount} 条批注）`
                  : "添加到聊天"
              }
            >
              <span className="imk-cta-long">
                {busy === "add" ? "添加中…" : "添加到聊天"}
              </span>
              <span className="imk-cta-short">
                {busy === "add" ? "…" : "添加"}
              </span>
              {itemCount > 0 ? (
                <Badge
                  variant="secondary"
                  className="imk-cta-badge rounded-full px-1.5 py-0"
                >
                  {itemCount}
                </Badge>
              ) : null}
            </Button>
          </div>
        </div>
      </TooltipProvider>

      {/* Clear confirm dialog using @bb-ui/confirm-delete-dialog */}
      <ConfirmDeleteDialog
        open={clearConfirmOpen}
        onOpenChange={(open) => {
          setClearConfirmOpen(open);
          if (!open) {
            requestAnimationFrame(() => blurBackgroundEditable());
          }
        }}
        className="imk-confirm-dialog"
      >
        <ConfirmDeleteDialogContent
          title="清空标注"
          description="将清空当前图片上的所有标注与备注（可通过撤销恢复）。"
          confirmLabel="确认清空"
          pending={false}
          onConfirm={handleClearAll}
          onCancel={() => {
            setClearConfirmOpen(false);
            requestAnimationFrame(() => blurBackgroundEditable());
          }}
        />
      </ConfirmDeleteDialog>
    </>
  );

  return createPortal(
    <div
      data-bb-plugin={pluginId}
      data-bb-plugin-root="true"
      data-bb-portaled-overlay="true"
    >
      {overlayContent}
    </div>,
    launch.dialog,
  );
}
