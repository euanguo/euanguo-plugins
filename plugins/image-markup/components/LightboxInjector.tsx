import {
  experimental_lazy,
  experimental_showErrorToast,
  experimental_useActiveComposer,
  experimental_usePluginId,
  useBbContext,
  useRealtime,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import type { UploadMarkupAttachment } from "../lib/add-to-chat.ts";
import {
  extractImageContext,
  fingerprintImage,
  type ImageElementContext,
  type ImageFingerprintResult,
} from "../lib/browser-fingerprint.ts";
import { STATE_CHANNEL } from "../lib/constants.ts";
import {
  createDraftCache,
  findDraftForImage,
  rekeyDraft,
  resolveDraftKey,
  type MarkupDraftCache,
} from "../lib/draft-cache.ts";
import {
  deriveAssetKey,
  deriveScopeKey,
  stripSignatureParams,
} from "../lib/image-identity.ts";
import type { imageMarkupRpcContract } from "../lib/rpc-contract.ts";
import type {
  ImageAnnotationAsset,
  ImageFingerprintInput,
  ImageMarkupSettings,
  ImageMatchResult,
  MarkupDraftEntry,
} from "../lib/types.ts";
import type {
  ImageMarkupEditorLaunch,
  MigrateMarkupAnnotationInput,
  SaveMarkupAnnotationInput,
} from "./ImageMarkupEditor.tsx";

const ImageMarkupEditorLazy = experimental_lazy(() =>
  import("./ImageMarkupEditor.tsx").then((module) => ({
    default: module.ImageMarkupEditor,
  })),
);

const FALLBACK_SETTINGS: ImageMarkupSettings = {
  version: 1,
  defaultOutputMode: "composited",
  crossThreadPolicy: "prompt",
  dHashThreshold: 5,
  maxAssets: 300,
  retainUnsentDrafts: true,
  updatedAt: 0,
};

interface ActiveLightbox {
  dialog: HTMLElement;
  img: HTMLImageElement;
  src: string;
  context: ImageElementContext;
}

interface PreparedImage {
  key: string;
  fingerprintResult: ImageFingerprintResult;
}

interface CachedLightbox {
  dialog: HTMLElement;
  img: HTMLImageElement;
  src: string;
}

const DIALOG_SELECTOR = '[role="dialog"][aria-modal="true"]';
const FORM_CONTROL_SELECTOR = [
  "form",
  "textarea",
  "select",
  "input:not([type='hidden']):not([type='button']):not([type='submit']):not([type='reset']):not([type='checkbox']):not([type='radio']):not([type='file']):not([type='range']):not([type='color'])",
  "[contenteditable='true']",
  "[role='textbox']",
  "[role='searchbox']",
].join(",");

function isOwnMarkupNode(node: Node | null): boolean {
  return Boolean(
    node instanceof Element &&
      (node.closest('[data-image-markup-editor="true"]') ||
        node.closest('[data-image-markup-editor-host="true"]') ||
        node.closest('[data-image-markup-trigger-host="true"]')),
  );
}

function isElementRendered(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (element.hidden || element.getAttribute("aria-hidden") === "true") {
    return false;
  }
  if (element.inert) return false;
  const style = window.getComputedStyle(element);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.visibility === "collapse"
  ) {
    return false;
  }
  const opacity = Number.parseFloat(style.opacity);
  if (Number.isFinite(opacity) && opacity <= 0.01) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function effectiveZIndex(element: HTMLElement): number {
  let current: HTMLElement | null = element;
  for (let depth = 0; current && depth < 24; depth += 1) {
    const raw = window.getComputedStyle(current).zIndex;
    if (raw && raw !== "auto") {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed)) return parsed;
    }
    current = current.parentElement;
  }
  return 0;
}

function hasFullscreenFixedAncestor(
  element: HTMLElement,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  let current = element.parentElement;
  for (let depth = 0; current && depth < 12; depth += 1) {
    const style = window.getComputedStyle(current);
    if (style.position === "fixed" || style.position === "absolute") {
      const rect = current.getBoundingClientRect();
      if (
        rect.width >= viewportWidth * 0.8 &&
        rect.height >= viewportHeight * 0.8
      ) {
        return true;
      }
    }
    current = current.parentElement;
  }
  return false;
}

function isLikelyImageLightbox(dialog: HTMLElement): boolean {
  if (!isElementRendered(dialog)) return false;
  if (isOwnMarkupNode(dialog)) return false;
  if (dialog.querySelector("video")) return false;
  if (dialog.querySelector(FORM_CONTROL_SELECTOR)) return false;

  const viewportWidth =
    window.innerWidth || document.documentElement.clientWidth || 0;
  const viewportHeight =
    window.innerHeight || document.documentElement.clientHeight || 0;
  if (viewportWidth <= 0 || viewportHeight <= 0) return false;

  const rect = dialog.getBoundingClientRect();
  const fullscreen =
    rect.width >= viewportWidth * 0.8 &&
    rect.height >= viewportHeight * 0.8;
  if (!fullscreen) return false;

  const computed = window.getComputedStyle(dialog);
  const fixedOrOverlay =
    computed.position === "fixed" ||
    dialog.hasAttribute("data-bb-portaled-overlay") ||
    Boolean(dialog.closest("[data-bb-portaled-overlay]")) ||
    hasFullscreenFixedAncestor(dialog, viewportWidth, viewportHeight);
  return fixedOrOverlay;
}

function pickLightboxImage(dialog: HTMLElement): HTMLImageElement | null {
  const images = Array.from(
    dialog.querySelectorAll<HTMLImageElement>("img"),
  ).filter((img) => {
    if (!(img.currentSrc || img.src || "").trim()) return false;
    if (!isElementRendered(img)) return false;
    const rect = img.getBoundingClientRect();
    return rect.width * rect.height >= 48 * 48;
  });
  if (images.length === 0) return null;
  let best = images[0]!;
  let bestScore = 0;
  for (const image of images) {
    const rect = image.getBoundingClientRect();
    const renderedScore = rect.width * rect.height;
    const naturalScore = image.naturalWidth * image.naturalHeight;
    const parent = image.parentElement;
    const computed = window.getComputedStyle(image);
    const score =
      renderedScore +
      Math.min(naturalScore, 4_000_000) * 0.05 +
      (parent === dialog ? 1_000_000 : 0) +
      (computed.position === "fixed" || computed.position === "absolute"
        ? 500_000
        : 0);
    if (score >= bestScore) {
      bestScore = score;
      best = image;
    }
  }
  return best;
}

function findImageLightbox(): {
  dialog: HTMLElement;
  img: HTMLImageElement;
} | null {
  if (typeof document === "undefined") return null;
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>(DIALOG_SELECTOR),
  );
  const candidates: Array<{
    dialog: HTMLElement;
    img: HTMLImageElement;
    index: number;
    zIndex: number;
    portaled: number;
  }> = [];
  for (let index = 0; index < dialogs.length; index += 1) {
    const dialog = dialogs[index]!;
    if (!isLikelyImageLightbox(dialog)) continue;
    const img = pickLightboxImage(dialog);
    if (!img) continue;
    candidates.push({
      dialog,
      img,
      index,
      zIndex: effectiveZIndex(dialog),
      portaled:
        dialog.hasAttribute("data-bb-portaled-overlay") ||
        Boolean(dialog.closest("[data-bb-portaled-overlay]"))
          ? 1
          : 0,
    });
  }
  candidates.sort((left, right) => {
    if (right.zIndex !== left.zIndex) return right.zIndex - left.zIndex;
    if (right.portaled !== left.portaled) {
      return right.portaled - left.portaled;
    }
    return right.index - left.index;
  });
  const top = candidates[0];
  if (top) {
    return { dialog: top.dialog, img: top.img };
  }
  return null;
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

function resolveDraftIdentity(
  fingerprint: ImageFingerprintInput,
  asset: ImageAnnotationAsset | null,
  src: string,
  context: {
    projectId: string | null;
    threadId: string | null;
    scope: "project" | "thread";
  },
): { assetKey: string | null; draftKey: string; scopeKey: string | null } {
  const assetKey =
    deriveTargetAssetKey(fingerprint) ?? asset?.assetKey ?? null;
  const scopeKey = deriveScopeKeySafe(
    assetKey,
    context.threadId,
    context.scope,
  );
  const draftKey = resolveDraftKey({
    assetKey,
    weakUrlKey: fingerprint.weakUrlKey,
    canonicalPath: fingerprint.canonicalPath,
    imageSrc: src,
    projectId: context.projectId,
    threadId: context.threadId,
    scope: context.scope,
    scopeKey,
  });
  return { assetKey, draftKey, scopeKey };
}

function deriveScopeKeySafe(
  assetKey: string | null,
  threadId: string | null,
  scope: "project" | "thread",
): string | null {
  if (!assetKey) return null;
  try {
    return deriveScopeKey({ assetKey, threadId, scope });
  } catch {
    return scope === "thread" && threadId?.trim()
      ? `thr:${threadId.trim()}::${assetKey}`
      : `proj::${assetKey}`;
  }
}

function effectiveMatchForDisplay(
  match: ImageMatchResult | null,
  fingerprint: ImageFingerprintInput,
  frameTimestampDegraded = false,
): ImageMatchResult | null {
  if (
    match &&
    match.kind === "similar" &&
    frameTimestampDegraded
  ) {
    return {
      kind: "none",
      asset: null,
      hammingDistance: null,
      isCrossThread: false,
      reason: "动图未提供帧时间戳，已跳过 dHash 相似迁移",
    };
  }
  if (match && match.kind !== "none") return match;
  if (!fingerprint.contentHash && fingerprint.weakUrlKey) {
    return {
      kind: "weak_url",
      asset: null,
      hammingDistance: null,
      isCrossThread: false,
      reason: "跨域受限，当前为 URL 弱绑定",
    };
  }
  return match;
}

function updateTriggerHostPosition(host: HTMLElement): void {
  host.style.position = "fixed";
  host.style.zIndex = "80";
  host.style.pointerEvents = "auto";
  host.style.top = "auto";
  host.style.left = "auto";
  // Avoid BB's top-left Fit control and respect notch / home-indicator insets.
  host.style.right = "calc(16px + env(safe-area-inset-right, 0px))";
  host.style.bottom = "calc(16px + env(safe-area-inset-bottom, 0px))";
}

function configureEditorHost(host: HTMLElement): void {
  host.style.position = "fixed";
  host.style.left = "50%";
  host.style.top = "50%";
  host.style.transform = "translate(-50%, -50%)";
  host.style.width = "100vw";
  host.style.height = "100vh";
  if (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("height", "100dvh")
  ) {
    host.style.height = "100dvh";
  }
  host.style.zIndex = "80";
  host.style.pointerEvents = "auto";
}

export function LightboxInjector() {
  const rpc = useRpc<typeof imageMarkupRpcContract>();
  const sdk = useSdk();
  const pluginId = experimental_usePluginId();
  const { projectId, threadId } = useBbContext();
  const activeComposer = experimental_useActiveComposer();
  const [draftCache] = useState<MarkupDraftCache>(() =>
    createDraftCache(),
  );

  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const sdkRef = useRef(sdk);
  sdkRef.current = sdk;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  const pluginIdRef = useRef(pluginId);
  pluginIdRef.current = pluginId;
  const mountedRef = useRef(true);

  const [settings, setSettings] = useState<ImageMarkupSettings | null>(
    null,
  );
  const settingsRef = useRef<ImageMarkupSettings | null>(null);
  settingsRef.current = settings;

  const [active, setActive] = useState<ActiveLightbox | null>(null);
  const activeRef = useRef<ActiveLightbox | null>(null);
  const preparedRef = useRef<PreparedImage | null>(null);
  const preparePromiseRef = useRef<{
    key: string;
    promise: Promise<ImageFingerprintResult>;
  } | null>(null);
  const [matchPreview, setMatchPreview] =
    useState<ImageMatchResult | null>(null);
  const [draftPreview, setDraftPreview] =
    useState<MarkupDraftEntry | null>(null);

  const [triggerMount, setTriggerMount] = useState<HTMLElement | null>(
    null,
  );
  const triggerHostRef = useRef<HTMLDivElement | null>(null);
  const triggerDialogRef = useRef<HTMLElement | null>(null);
  const [editorMount, setEditorMount] = useState<HTMLElement | null>(
    null,
  );
  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const editorOpenRef = useRef(false);
  const [editorLaunch, setEditorLaunch] =
    useState<ImageMarkupEditorLaunch | null>(null);
  const editorLaunchRef = useRef<ImageMarkupEditorLaunch | null>(null);
  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);
  const scanTimerRef = useRef<number | null>(null);
  const cachedLightboxRef = useRef<CachedLightbox | null>(null);
  const triggerButtonRef = useRef<HTMLButtonElement | null>(null);
  const editorFlushRef = useRef<(() => void) | null>(null);
  const restoreFocusOnTriggerMountRef = useRef(false);

  const currentDraftScope = useCallback((): "project" | "thread" => {
    return settingsRef.current?.crossThreadPolicy === "share-project"
      ? "project"
      : "thread";
  }, []);

  const isCurrentActive = useCallback((current: ActiveLightbox): boolean => {
    const activeNow = activeRef.current;
    if (!mountedRef.current || !activeNow) return false;
    if (
      activeNow.dialog !== current.dialog ||
      !activeNow.dialog.isConnected ||
      activeNow.img !== current.img ||
      !activeNow.img.isConnected
    ) {
      return false;
    }
    const currentSrc = (
      current.img.currentSrc ||
      current.img.src ||
      ""
    ).trim();
    return currentSrc === current.src && activeNow.src === current.src;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const next = await rpcRef.current.call("getSettings", {});
      if (!mountedRef.current) return;
      settingsRef.current = next;
      setSettings(next);
    } catch {
      // Fall back to neutral defaults when opening the editor.
    }
  }, []);

  useEffect(() => {
    void refreshSettings();
  }, [refreshSettings]);

  useRealtime(STATE_CHANNEL, () => {
    void refreshSettings();
  });

  const proxyFetcher = useCallback(
    async (url: string) =>
      rpcRef.current.call("proxyImage", { url }),
    [],
  );

  const fingerprintCurrent = useCallback(
    (current: ActiveLightbox): Promise<ImageFingerprintResult> => {
      if (preparedRef.current?.key === current.src) {
        return Promise.resolve(preparedRef.current.fingerprintResult);
      }
      if (preparePromiseRef.current?.key === current.src) {
        return preparePromiseRef.current.promise;
      }
      const promise = fingerprintImage({
        img: current.img,
        proxyImage: proxyFetcher,
      })
        .then((fingerprintResult) => {
          preparedRef.current = {
            key: current.src,
            fingerprintResult,
          };
          return fingerprintResult;
        })
        .finally(() => {
          if (preparePromiseRef.current?.promise === promise) {
            preparePromiseRef.current = null;
          }
        });
      preparePromiseRef.current = { key: current.src, promise };
      return promise;
    },
    [proxyFetcher],
  );

  const uploadAttachment = useCallback<UploadMarkupAttachment>(
    async ({ projectId: targetProjectId, blob, fileName, mimeType }) => {
      const uploaded = await sdkRef.current.projects.attachments.upload({
        projectId: targetProjectId,
        clientFile: blob,
        filename: fileName,
        mimeType,
      });
      return {
        path: uploaded.path,
        name: uploaded.name,
        mimeType: uploaded.mimeType,
        sizeBytes: uploaded.sizeBytes,
      };
    },
    [],
  );

  const refreshDraftPreview = useCallback(() => {
    const current = activeRef.current;
    if (!current) return;
    const prepared =
      preparedRef.current?.key === current.src
        ? preparedRef.current.fingerprintResult
        : null;
    const fingerprint = prepared?.fingerprint ?? null;
    const assetKey = fingerprint
      ? deriveTargetAssetKey(fingerprint)
      : null;
    const scope = currentDraftScope();
    const draft = findDraftForImage(draftCache, {
      assetKey,
      weakUrlKey:
        fingerprint?.weakUrlKey ?? stripSignatureParams(current.src),
      canonicalPath:
        fingerprint?.canonicalPath ?? current.context.canonicalPath,
      imageSrc: current.src,
      projectId: projectIdRef.current,
      threadId: threadIdRef.current,
      scope,
      scopeKey: deriveScopeKeySafe(
        assetKey,
        threadIdRef.current,
        scope,
      ),
    });
    setDraftPreview(draft);
  }, [currentDraftScope, draftCache]);

  const removeTriggerHost = useCallback(() => {
    triggerHostRef.current?.remove();
    triggerHostRef.current = null;
    triggerDialogRef.current = null;
    setTriggerMount(null);
  }, []);

  const removeEditorHost = useCallback(() => {
    editorHostRef.current?.remove();
    editorHostRef.current = null;
    setEditorMount(null);
  }, []);

  const ensureTriggerHost = useCallback((dialog: HTMLElement) => {
    let host = triggerHostRef.current;
    if (
      !host ||
      !host.isConnected ||
      triggerDialogRef.current !== dialog
    ) {
      host?.remove();
      host = document.createElement("div");
      host.setAttribute("data-image-markup-trigger-host", "true");
      host.setAttribute("data-bb-portaled-overlay", "");
      host.setAttribute("data-bb-plugin-root", "");
      if (pluginIdRef.current) {
        host.setAttribute("data-bb-plugin", pluginIdRef.current);
      }
      const stopHostEvent = (event: Event) => {
        event.stopPropagation();
      };
      host.addEventListener("pointerdown", stopHostEvent);
      host.addEventListener("click", stopHostEvent);
      host.addEventListener("wheel", stopHostEvent, { passive: false });
      triggerHostRef.current = host;
      triggerDialogRef.current = dialog;
      dialog.appendChild(host);
      setTriggerMount(host);
    }
    updateTriggerHostPosition(host);
  }, []);

  const ensureEditorHost = useCallback((): boolean => {
    const dialog = activeRef.current?.dialog;
    if (!dialog || !dialog.isConnected || typeof document === "undefined") {
      return false;
    }
    let host = editorHostRef.current;
    if (!host || !host.isConnected) {
      host?.remove();
      host = document.createElement("div");
      host.setAttribute("data-image-markup-editor-host", "true");
      host.setAttribute("data-bb-portaled-overlay", "");
      host.setAttribute("data-bb-plugin-root", "");
      if (pluginIdRef.current) {
        host.setAttribute("data-bb-plugin", pluginIdRef.current);
      }
      configureEditorHost(host);
      editorHostRef.current = host;
      dialog.appendChild(host);
      setEditorMount(host);
      return true;
    }
    if (host.parentElement !== dialog) {
      dialog.appendChild(host);
    }
    return true;
  }, []);

  const scanNow = useCallback(() => {
    if (!mountedRef.current || typeof document === "undefined") return;

    if (editorOpenRef.current) {
      const activeNow = activeRef.current;
      const editorDialog = activeNow?.dialog;
      const editorHidden =
        editorDialog &&
        (editorDialog.getAttribute("aria-hidden") === "true" ||
          editorDialog.inert === true);
      const hostImageChanged = Boolean(
        activeNow &&
          (!activeNow.img.isConnected ||
            (activeNow.img.currentSrc || activeNow.img.src || "").trim() !==
              activeNow.src),
      );
      if (
        editorDialog &&
        editorDialog.isConnected &&
        !editorHidden &&
        !hostImageChanged
      ) {
        ensureEditorHost();
        return;
      }
      // The host dialog closed or was replaced: flush the editor's latest
      // draft before tearing the editor down.
      try {
        editorFlushRef.current?.();
      } catch {
        // Continue closing even if draft persistence fails.
      }
      editorOpenRef.current = false;
      setEditorOpen(false);
      editorLaunchRef.current = null;
      setEditorLaunch(null);
      removeEditorHost();
    }

    const cached = cachedLightboxRef.current;
    if (
      cached &&
      cached.dialog.isConnected &&
      cached.img.isConnected &&
      (cached.img.currentSrc || cached.img.src || "").trim() === cached.src &&
      activeRef.current?.dialog === cached.dialog &&
      activeRef.current?.img === cached.img &&
      triggerHostRef.current?.isConnected &&
      triggerHostRef.current.parentElement === cached.dialog
    ) {
      return;
    }

    const found = findImageLightbox();
    if (!found) {
      cachedLightboxRef.current = null;
      activeRef.current = null;
      setActive(null);
      preparedRef.current = null;
      setMatchPreview(null);
      setDraftPreview(null);
      removeTriggerHost();
      return;
    }

    const src = (found.img.currentSrc || found.img.src || "").trim();
    cachedLightboxRef.current = {
      dialog: found.dialog,
      img: found.img,
      src,
    };
    const context = extractImageContext(found.img);
    const nextActive: ActiveLightbox = {
      dialog: found.dialog,
      img: found.img,
      src,
      context,
    };
    const previous = activeRef.current;

    ensureTriggerHost(found.dialog);

    const sourceChanged =
      !previous ||
      previous.src !== src ||
      previous.dialog !== found.dialog ||
      previous.img !== found.img;
    if (sourceChanged) {
      activeRef.current = nextActive;
      setActive(nextActive);
      preparedRef.current = null;
      setMatchPreview(null);
      const scope = currentDraftScope();
      const preliminaryDraft = findDraftForImage(draftCache, {
        weakUrlKey: stripSignatureParams(src),
        canonicalPath: context.canonicalPath,
        imageSrc: src,
        projectId: projectIdRef.current,
        threadId: threadIdRef.current,
        scope,
      });
      setDraftPreview(preliminaryDraft);
      return;
    }

    activeRef.current = nextActive;
    const previousContext = previous.context;
    if (
      previousContext.sourceKind !== context.sourceKind ||
      previousContext.fileName !== context.fileName ||
      previousContext.canonicalPath !== context.canonicalPath ||
      previousContext.width !== context.width ||
      previousContext.height !== context.height
    ) {
      setActive(nextActive);
    }
  }, [
    currentDraftScope,
    draftCache,
    ensureEditorHost,
    ensureTriggerHost,
    removeEditorHost,
    removeTriggerHost,
  ]);

  const scheduleScan = useCallback(() => {
    if (scanTimerRef.current !== null || typeof window === "undefined") {
      return;
    }
    scanTimerRef.current = window.setTimeout(() => {
      scanTimerRef.current = null;
      scanNow();
    }, 100);
  }, [scanNow]);

  useEffect(() => {
    if (typeof document === "undefined" || !document.body) return;
    const shouldIgnoreMutation = (mutation: MutationRecord): boolean => {
      if (isOwnMarkupNode(mutation.target)) return true;
      if (mutation.type === "childList") {
        const nodes = [
          ...mutation.addedNodes,
          ...mutation.removedNodes,
        ];
        if (nodes.length === 0) return true;
        return nodes.every((node) => {
          if (node.nodeType === Node.TEXT_NODE) return true;
          if (!(node instanceof Element)) return true;
          if (isOwnMarkupNode(node)) return true;
          if (
            node.matches(
              "img, picture, video, [role='dialog'], [data-bb-portaled-overlay]",
            )
          ) {
            return false;
          }
          return (
            node.querySelector(
              "img, picture, video, [role='dialog'], [data-bb-portaled-overlay]",
            ) === null
          );
        });
      }
      return false;
    };
    const observer = new MutationObserver((mutations) => {
      if (mutations.every(shouldIgnoreMutation)) return;
      scheduleScan();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "role",
        "aria-modal",
        "aria-hidden",
        "inert",
        "hidden",
        "src",
        "srcset",
        "sizes",
      ],
    });

    const updatePosition = () => {
      const host = triggerHostRef.current;
      if (host) updateTriggerHostPosition(host);
    };
    window.addEventListener("resize", updatePosition);
    scanNow();

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updatePosition);
      if (scanTimerRef.current !== null) {
        window.clearTimeout(scanTimerRef.current);
        scanTimerRef.current = null;
      }
      try {
        editorFlushRef.current?.();
      } catch {
        // Ignore cleanup persistence failures.
      }
      triggerHostRef.current?.remove();
      editorHostRef.current?.remove();
      triggerHostRef.current = null;
      editorHostRef.current = null;
      cachedLightboxRef.current = null;
    };
  }, [scanNow, scheduleScan]);

  useEffect(() => {
    return draftCache.subscribe(() => {
      if (!editorOpenRef.current) refreshDraftPreview();
    });
  }, [draftCache, refreshDraftPreview]);

  useEffect(() => {
    if (
      editorOpen ||
      opening ||
      !restoreFocusOnTriggerMountRef.current
    ) {
      return;
    }
    const button = triggerButtonRef.current;
    if (!button) return;
    restoreFocusOnTriggerMountRef.current = false;
    button.focus({ preventScroll: true });
  }, [active, editorOpen, opening, triggerMount]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const prepare = async () => {
        let fingerprintResult: ImageFingerprintResult;
        try {
          fingerprintResult = await fingerprintCurrent(active);
        } catch {
          return;
        }
        if (
          cancelled ||
          !isCurrentActive(active) ||
          editorOpenRef.current ||
          !mountedRef.current
        ) {
          return;
        }
        preparedRef.current = {
          key: active.src,
          fingerprintResult,
        };
        const fingerprint = fingerprintResult.fingerprint;
        const scope = currentDraftScope();
        const identity = resolveDraftIdentity(
          fingerprint,
          null,
          active.src,
          {
            projectId: projectIdRef.current,
            threadId: threadIdRef.current,
            scope,
          },
        );
        const draft = findDraftForImage(draftCache, {
          assetKey: identity.assetKey,
          weakUrlKey: fingerprint.weakUrlKey,
          canonicalPath: fingerprint.canonicalPath,
          imageSrc: active.src,
          projectId: projectIdRef.current,
          threadId: threadIdRef.current,
          scope,
          scopeKey: identity.scopeKey,
        });
        setDraftPreview(draft);

        const pid = projectIdRef.current;
        if (!pid) {
          setMatchPreview(null);
          return;
        }
        try {
          const match = await rpcRef.current.call("matchImage", {
            projectId: pid,
            threadId: threadIdRef.current,
            fingerprint,
            sourceKind: fingerprintResult.context.sourceKind,
          });
          if (
            cancelled ||
            !isCurrentActive(active) ||
            editorOpenRef.current ||
            !mountedRef.current
          ) {
            return;
          }
          setMatchPreview(
            effectiveMatchForDisplay(
              match,
              fingerprint,
              fingerprintResult.frameTimestampDegraded,
            ),
          );
        } catch {
          if (!cancelled) setMatchPreview(null);
        }
      };
      void prepare();
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    active,
    currentDraftScope,
    draftCache,
    fingerprintCurrent,
    isCurrentActive,
    projectId,
    threadId,
  ]);

  const handleReprepare = useCallback(async () => {
    const current = activeRef.current;
    if (!current) return null;
    try {
      const next = await fingerprintImage({
        img: current.img,
        proxyImage: proxyFetcher,
      });
      if (isCurrentActive(current)) {
        preparedRef.current = {
          key: current.src,
          fingerprintResult: next,
        };
      }
      return next;
    } catch {
      return null;
    }
  }, [isCurrentActive, proxyFetcher]);

  const handleOpenEditor = useCallback(async () => {
    const current = activeRef.current;
    if (!current || openingRef.current || editorOpenRef.current) return;
    openingRef.current = true;
    setOpening(true);
    try {
      let prepared =
        preparedRef.current?.key === current.src
          ? preparedRef.current
          : null;
      if (!prepared) {
        const fingerprintResult = await fingerprintCurrent(current);
        prepared = { key: current.src, fingerprintResult };
        preparedRef.current = prepared;
      }
      if (
        !mountedRef.current ||
        !isCurrentActive(current)
      ) {
        return;
      }

      let currentSettings = settingsRef.current;
      if (!currentSettings) {
        try {
          currentSettings =
            await rpcRef.current.call("getSettings", {});
        } catch {
          currentSettings = {
            ...FALLBACK_SETTINGS,
            updatedAt: Date.now(),
          };
        }
        if (!mountedRef.current || !isCurrentActive(current)) return;
        settingsRef.current = currentSettings;
        setSettings(currentSettings);
      }

      let match: ImageMatchResult | null = null;
      const pid = projectIdRef.current;
      if (pid) {
        try {
          match = await rpcRef.current.call("matchImage", {
            projectId: pid,
            threadId: threadIdRef.current,
            fingerprint: prepared.fingerprintResult.fingerprint,
            sourceKind:
              prepared.fingerprintResult.context.sourceKind,
          });
        } catch {
          match = null;
        }
      }
      if (
        !mountedRef.current ||
        !isCurrentActive(current)
      ) {
        return;
      }

      const fingerprint = prepared.fingerprintResult.fingerprint;
      const effectiveMatch = effectiveMatchForDisplay(
        match,
        fingerprint,
        prepared.fingerprintResult.frameTimestampDegraded,
      );
      const scope = currentDraftScope();
      const identity = resolveDraftIdentity(
        fingerprint,
        effectiveMatch?.asset ?? null,
        current.src,
        {
          projectId: pid,
          threadId: threadIdRef.current,
          scope,
        },
      );
      let draft = findDraftForImage(draftCache, {
        assetKey: identity.assetKey,
        weakUrlKey: fingerprint.weakUrlKey,
        canonicalPath: fingerprint.canonicalPath,
        imageSrc: current.src,
        projectId: pid,
        threadId: threadIdRef.current,
        scope,
        scopeKey: identity.scopeKey,
      });
      if (
        draft &&
        identity.assetKey?.startsWith("sha256:") &&
        draft.assetKey !== identity.assetKey
      ) {
        const draftScope = draft.scopeKey?.startsWith("thr:")
          ? "thread"
          : scope;
        const draftScopeKey = deriveScopeKeySafe(
          identity.assetKey,
          threadIdRef.current,
          draftScope,
        );
        const rekeyed = rekeyDraft(draftCache, draft.draftKey, {
          ...draft,
          draftKey: resolveDraftKey({
            assetKey: identity.assetKey,
            weakUrlKey: fingerprint.weakUrlKey,
            canonicalPath: fingerprint.canonicalPath,
            imageSrc: current.src,
            projectId: pid,
            threadId: threadIdRef.current,
            scope: draftScope,
            scopeKey: draftScopeKey,
          }),
          projectId: pid,
          threadId: threadIdRef.current,
          scopeKey: draftScopeKey,
          assetKey: identity.assetKey,
          fileName:
            draft.fileName ??
            prepared.fingerprintResult.context.fileName,
          updatedAt: draft.updatedAt,
        });
        if (rekeyed) draft = rekeyed;
      }
      setMatchPreview(effectiveMatch);
      setDraftPreview(draft);

      const launch: ImageMarkupEditorLaunch = {
        src: current.src,
        context: prepared.fingerprintResult.context,
        fingerprintResult: prepared.fingerprintResult,
        match: effectiveMatch,
        settings: currentSettings,
        existingAsset: effectiveMatch?.asset ?? null,
        draft: draft ?? null,
        draftKey: identity.draftKey,
        projectId: pid,
        threadId: threadIdRef.current,
      };
      if (!isCurrentActive(current) || !ensureEditorHost()) {
        return;
      }
      editorLaunchRef.current = launch;
      setEditorLaunch(launch);
      editorOpenRef.current = true;
      setEditorOpen(true);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "无法准备图片标注",
      });
    } finally {
      openingRef.current = false;
      if (mountedRef.current) setOpening(false);
    }
  }, [
    currentDraftScope,
    draftCache,
    ensureEditorHost,
    fingerprintCurrent,
    isCurrentActive,
  ]);

  const saveAnnotation = useCallback(
    async (
      input: SaveMarkupAnnotationInput,
    ): Promise<ImageAnnotationAsset> => {
      const current = activeRef.current;
      const prepared = preparedRef.current;
      const launched = editorLaunchRef.current;
      const pid = launched?.projectId ?? null;
      const tid = launched?.threadId ?? null;
      if (
        !current ||
        !prepared ||
        !launched ||
        !pid ||
        projectIdRef.current !== pid ||
        threadIdRef.current !== tid ||
        prepared.key !== current.src ||
        !current.dialog.isConnected ||
        !current.img.isConnected ||
        (current.img.currentSrc || current.img.src || "").trim() !==
          current.src
      ) {
        throw new Error("图片上下文已变化，无法保存标注");
      }
      return rpcRef.current.call("saveAnnotation", {
        projectId: pid,
        threadId: tid,
        fingerprint: prepared.fingerprintResult.fingerprint,
        sourceKind: prepared.fingerprintResult.context.sourceKind,
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.scopeKey ? { scopeKey: input.scopeKey } : {}),
        ...(input.sceneAspectRatio !== undefined
          ? { sceneAspectRatio: input.sceneAspectRatio }
          : {}),
        editorStateJson: input.editorStateJson,
        items: input.items,
        ...(input.expectedRevision !== undefined
          ? { expectedRevision: input.expectedRevision }
          : {}),
      });
    },
    [],
  );

  const migrateAnnotation = useCallback(
    async (
      input: MigrateMarkupAnnotationInput,
    ): Promise<ImageAnnotationAsset> => {
      const current = activeRef.current;
      const prepared = preparedRef.current;
      const launched = editorLaunchRef.current;
      const pid = launched?.projectId ?? null;
      const tid = launched?.threadId ?? null;
      if (
        !current ||
        !prepared ||
        !launched ||
        !pid ||
        projectIdRef.current !== pid ||
        threadIdRef.current !== tid ||
        prepared.key !== current.src ||
        !current.dialog.isConnected ||
        !current.img.isConnected ||
        (current.img.currentSrc || current.img.src || "").trim() !==
          current.src
      ) {
        throw new Error("图片上下文已变化，无法迁移标注");
      }
      return rpcRef.current.call("migrateAnnotation", {
        projectId: pid,
        threadId: tid,
        sourceAssetKey: input.sourceAssetKey,
        ...(input.sourceScopeKey
          ? { sourceScopeKey: input.sourceScopeKey }
          : {}),
        targetFingerprint: prepared.fingerprintResult.fingerprint,
        ...(input.targetScope
          ? { targetScope: input.targetScope }
          : {}),
        sourceKind: prepared.fingerprintResult.context.sourceKind,
        ...(input.expectedRevision !== undefined
          ? { expectedRevision: input.expectedRevision }
          : {}),
      });
    },
    [],
  );

  const handleEditorClose = useCallback(() => {
    const wasOpen = editorOpenRef.current;
    editorOpenRef.current = false;
    setEditorOpen(false);
    editorLaunchRef.current = null;
    setEditorLaunch(null);
    removeEditorHost();
    if (wasOpen) {
      restoreFocusOnTriggerMountRef.current = true;
      refreshDraftPreview();
      if (mountedRef.current) scheduleScan();
    }
  }, [refreshDraftPreview, removeEditorHost, scheduleScan]);

  const handleEditorSaved = useCallback(
    (asset: ImageAnnotationAsset | null) => {
      if (asset) {
        setMatchPreview({
          kind: "exact",
          asset,
          hammingDistance: null,
          isCrossThread: false,
          reason: "已保存当前图片标注",
        });
      }
      setDraftPreview(null);
    },
    [],
  );

  const exactAsset =
    matchPreview &&
    (matchPreview.kind === "exact" || matchPreview.kind === "weak_url")
      ? matchPreview.asset
      : null;
  const savedCount = exactAsset?.items.length ?? 0;
  const draftCount = draftPreview?.items.length ?? 0;
  const badgeText = draftPreview
    ? draftCount > 0
      ? String(draftCount)
      : "草稿"
    : savedCount > 0
      ? String(savedCount)
      : null;
  const badgeLabel = draftPreview
    ? `批注（未发送草稿，${draftCount} 条）`
    : exactAsset
      ? `批注（已保存 ${savedCount} 条）`
      : "批注";

  return (
    <TooltipProvider delayDuration={300}>
      {triggerMount && active && !editorOpen
        ? createPortal(
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  ref={triggerButtonRef}
                  variant="secondary"
                  size="sm"
                  disabled={opening}
                  aria-label={badgeLabel}
                  onClick={() => void handleOpenEditor()}
                >
                  <Icon name="Edit" aria-hidden />
                  <span>{opening ? "准备中…" : "批注"}</span>
                  {badgeText ? (
                    <Pill variant="secondary" size="sm">
                      {badgeText}
                    </Pill>
                  ) : null}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {badgeLabel}
              </TooltipContent>
            </Tooltip>,
            triggerMount,
          )
        : null}

      {editorMount && editorOpen && editorLaunch
        ? createPortal(
            <Suspense
              fallback={
                <div className="flex h-full w-full items-center justify-center bg-background text-sm text-muted-foreground">
                  正在加载标注编辑器…
                </div>
              }
            >
              <ImageMarkupEditorLazy
                launch={editorLaunch}
                draftCache={draftCache}
                composer={activeComposer}
                uploadAttachment={uploadAttachment}
                saveAnnotation={saveAnnotation}
                migrateAnnotation={migrateAnnotation}
                flushDraftRef={editorFlushRef}
                onClose={handleEditorClose}
                onSaved={handleEditorSaved}
                onReprepare={handleReprepare}
              />
            </Suspense>,
            editorMount,
          )
        : null}
    </TooltipProvider>
  );
}
