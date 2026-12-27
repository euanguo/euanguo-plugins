import {
  experimental_useActiveComposer,
  experimental_usePluginId,
  useBbContext,
  useRealtime,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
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
import {
  InPlaceMarkupOverlay,
  type InPlaceMarkupLaunch,
  type MigrateMarkupAnnotationInput,
  type SaveMarkupAnnotationInput,
} from "./InPlaceMarkupOverlay.tsx";

const FALLBACK_SETTINGS: ImageMarkupSettings = {
  version: 1,
  defaultOutputMode: "composited",
  crossThreadPolicy: "prompt",
  dHashThreshold: 5,
  maxAssets: 300,
  retainUnsentDrafts: true,
  includeTextQuote: false,
  updatedAt: 0,
};

interface ActiveLightbox {
  dialog: HTMLElement;
  img: HTMLImageElement;
  src: string;
  context: ImageElementContext;
  hasCounterBelow: boolean;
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
      (node.closest("[data-image-markup-overlay='true']") ||
        node.closest("[data-image-markup-bar='true']") ||
        node.closest("[data-image-markup-editor='true']") ||
        node.closest(".imk-confirm-dialog") ||
        node.closest(".imk-menu") ||
        node.closest(".imk-tooltip") ||
        node.closest(".imk-crop-mask")),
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
  if (
    Array.from(dialog.querySelectorAll("video")).some(
      (el) => !isOwnMarkupNode(el),
    )
  ) {
    return false;
  }
  if (
    Array.from(dialog.querySelectorAll(FORM_CONTROL_SELECTOR)).some(
      (el) => !isOwnMarkupNode(el),
    )
  ) {
    return false;
  }

  const viewportWidth =
    window.innerWidth || document.documentElement.clientWidth || 0;
  const viewportHeight =
    window.innerHeight || document.documentElement.clientHeight || 0;
  if (viewportWidth <= 0 || viewportHeight <= 0) return false;

  const rect = dialog.getBoundingClientRect();
  const fullscreen =
    rect.width >= viewportWidth * 0.8 && rect.height >= viewportHeight * 0.8;
  if (!fullscreen) return false;

  const computed = window.getComputedStyle(dialog);
  return (
    computed.position === "fixed" ||
    dialog.hasAttribute("data-bb-portaled-overlay") ||
    Boolean(dialog.closest("[data-bb-portaled-overlay]")) ||
    hasFullscreenFixedAncestor(dialog, viewportWidth, viewportHeight)
  );
}

function pickLightboxImage(dialog: HTMLElement): HTMLImageElement | null {
  const images = Array.from(
    dialog.querySelectorAll<HTMLImageElement>("img"),
  ).filter((img) => {
    if (isOwnMarkupNode(img) || img.closest(".imk-transform-preview")) {
      return false;
    }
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
    const score = rect.width * rect.height;
    if (score >= bestScore) {
      bestScore = score;
      best = image;
    }
  }
  return best;
}

function detectCounterBelow(dialog: HTMLElement): boolean {
  const statuses = dialog.querySelectorAll<HTMLElement>('[role="status"]');
  for (const el of statuses) {
    if (isOwnMarkupNode(el)) continue;
    const text = (el.textContent ?? "").trim();
    if (/^\d+\s*\/\s*\d+$/u.test(text)) {
      return true;
    }
  }
  return false;
}

function findActiveLightbox(): ActiveLightbox | null {
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>(DIALOG_SELECTOR),
  );
  let best: { z: number; order: number; lightbox: ActiveLightbox } | null =
    null;
  dialogs.forEach((dialog, order) => {
    if (!isLikelyImageLightbox(dialog)) return;
    const img = pickLightboxImage(dialog);
    if (!img) return;
    const src = (img.currentSrc || img.src || "").trim();
    if (!src) return;
    const z = effectiveZIndex(dialog);
    if (!best || z > best.z || (z === best.z && order >= best.order)) {
      best = {
        z,
        order,
        lightbox: {
          dialog,
          img,
          src,
          context: extractImageContext(img),
          hasCounterBelow: detectCounterBelow(dialog),
        },
      };
    }
  });
  return (best as { lightbox: ActiveLightbox } | null)?.lightbox ?? null;
}

function normalizeMatchResult(
  match: ImageMatchResult | null,
  fingerprint: ImageFingerprintInput | null,
  allowSimilar = true,
): ImageMatchResult | null {
  if (!fingerprint) return match;
  if (match && match.kind === "similar" && !allowSimilar) {
    return null;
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

function isIgnorableMutation(mutation: MutationRecord): boolean {
  if (isOwnMarkupNode(mutation.target)) return true;
  if (mutation.type === "characterData") return true;
  if (mutation.type === "attributes") {
    return !(
      mutation.target instanceof HTMLElement &&
      (mutation.target.matches(DIALOG_SELECTOR) ||
        mutation.target.matches("img") ||
        mutation.target.hasAttribute("data-bb-portaled-overlay"))
    );
  }
  return false;
}

export function LightboxInjector() {
  const rpc = useRpc<typeof imageMarkupRpcContract>();
  const sdk = useSdk();
  const pluginId = experimental_usePluginId();
  const { projectId, threadId } = useBbContext();
  const activeComposer = experimental_useActiveComposer();
  const [draftCache] = useState<MarkupDraftCache>(() => createDraftCache());

  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const sdkRef = useRef(sdk);
  sdkRef.current = sdk;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  const mountedRef = useRef(true);

  const [settings, setSettings] = useState<ImageMarkupSettings>(FALLBACK_SETTINGS);
  const settingsRef = useRef<ImageMarkupSettings>(FALLBACK_SETTINGS);
  settingsRef.current = settings;

  const [launch, setLaunch] = useState<InPlaceMarkupLaunch | null>(null);
  const launchRef = useRef<InPlaceMarkupLaunch | null>(null);
  launchRef.current = launch;

  const activeKeyRef = useRef<string | null>(null);
  const activeRef = useRef<ActiveLightbox | null>(null);
  const flushRef = useRef<(() => void) | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const fingerprintSeqRef = useRef(0);

  const refreshSettings = useCallback(async () => {
    try {
      const next = await rpcRef.current.call("getSettings", {});
      if (mountedRef.current) setSettings(next);
    } catch {
      // Keep fallback settings silently.
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshSettings();
    return () => {
      mountedRef.current = false;
    };
  }, [refreshSettings]);

  useRealtime(STATE_CHANNEL, () => {
    void refreshSettings();
  });

  const currentDraftScope = useCallback((): "project" | "thread" => {
    return settingsRef.current.crossThreadPolicy === "share-project"
      ? "project"
      : "thread";
  }, []);

  const prepareAndUpdate = useCallback(
    async (lb: ActiveLightbox, initialDraftKey: string, seq: number) => {
      const pid = projectIdRef.current;
      const tid = threadIdRef.current;
      const proxyFetch = async (url: string) =>
        rpcRef.current.call("proxyImage", { url });

      let fpResult: ImageFingerprintResult | null = null;
      try {
        fpResult = await fingerprintImage({
          img: lb.img,
          proxyImage: proxyFetch,
        });
      } catch {
        fpResult = null;
      }
      if (!mountedRef.current || fingerprintSeqRef.current !== seq) return;

      let match: ImageMatchResult | null = null;
      const fp = fpResult?.fingerprint ?? null;
      if (pid && fp) {
        try {
          const raw = await rpcRef.current.call("matchImage", {
            projectId: pid,
            threadId: tid,
            fingerprint: fp,
            sourceKind: fpResult?.context.sourceKind ?? "unknown",
          });
          match = normalizeMatchResult(
            raw,
            fp,
            !fpResult?.frameTimestampDegraded,
          );
        } catch {
          match = normalizeMatchResult(null, fp, true);
        }
      }
      if (!mountedRef.current || fingerprintSeqRef.current !== seq) return;

      const scope = currentDraftScope();
      const assetKey = fp ? deriveAssetKey(fp)?.assetKey ?? null : null;
      const scopeKey = assetKey
        ? deriveScopeKey({ assetKey, threadId: tid, scope })
        : null;
      const draft: MarkupDraftEntry | null = settingsRef.current.retainUnsentDrafts
        ? findDraftForImage(draftCache, {
            assetKey,
            weakUrlKey: fp?.weakUrlKey ?? stripSignatureParams(lb.src),
            canonicalPath: fp?.canonicalPath ?? null,
            imageSrc: lb.src,
            projectId: pid,
            threadId: tid,
            scope,
            scopeKey,
          })
        : null;

      setLaunch((prev) => {
        if (!prev || prev.src !== lb.src || prev.dialog !== lb.dialog) {
          return prev;
        }
        return {
          ...prev,
          fingerprintResult: fpResult,
          match,
          draft: draft ?? prev.draft,
          draftKey: draft?.draftKey ?? initialDraftKey,
        };
      });
    },
    [currentDraftScope, draftCache],
  );

  const scanNow = useCallback(() => {
    const next = findActiveLightbox();
    if (!next) {
      // Keep the active overlay mounted while one of our own portaled dialogs/menus
      // temporarily applies aria-hidden/inert to the underlying lightbox dialog.
      const prevActive = activeRef.current;
      if (
        prevActive &&
        prevActive.dialog.isConnected &&
        document.querySelector(".imk-confirm-dialog, .imk-menu")
      ) {
        return;
      }
      if (activeKeyRef.current !== null) {
        try {
          flushRef.current?.();
        } catch {
          // Ignore teardown errors.
        }
        activeKeyRef.current = null;
        activeRef.current = null;
        fingerprintSeqRef.current += 1;
        setLaunch(null);
      }
      return;
    }

    const nextKey = `${next.src}::${next.hasCounterBelow ? "1" : "0"}`;
    const prev = activeRef.current;
    if (
      prev &&
      prev.dialog === next.dialog &&
      prev.img === next.img &&
      prev.src === next.src
    ) {
      if (prev.hasCounterBelow !== next.hasCounterBelow) {
        activeRef.current = next;
        setLaunch((cur) =>
          cur ? { ...cur, hasCounterBelow: next.hasCounterBelow } : cur,
        );
      }
      return;
    }

    // Flush outgoing image draft seamlessly on image switch (`← / →`).
    if (prev) {
      try {
        flushRef.current?.();
      } catch {
        // Ignore teardown errors.
      }
    }

    activeRef.current = next;
    activeKeyRef.current = nextKey;
    const pid = projectIdRef.current;
    const tid = threadIdRef.current;
    const scope = currentDraftScope();
    const initialDraftKey = resolveDraftKey({
      assetKey: null,
      weakUrlKey: stripSignatureParams(next.src),
      canonicalPath: null,
      imageSrc: next.src,
      projectId: pid,
      threadId: tid,
      scope,
      scopeKey: null,
    });
    const initialDraft = settingsRef.current.retainUnsentDrafts
      ? findDraftForImage(draftCache, {
          assetKey: null,
          weakUrlKey: stripSignatureParams(next.src),
          canonicalPath: null,
          imageSrc: next.src,
          projectId: pid,
          threadId: tid,
          scope,
          scopeKey: null,
        })
      : null;

    const nextLaunch: InPlaceMarkupLaunch = {
      dialog: next.dialog,
      img: next.img,
      src: next.src,
      context: next.context,
      fingerprintResult: null,
      match: null,
      draft: initialDraft,
      draftKey: initialDraft?.draftKey ?? initialDraftKey,
      settings: settingsRef.current,
      projectId: pid,
      threadId: tid,
      hasCounterBelow: next.hasCounterBelow,
    };
    setLaunch(nextLaunch);

    const seq = ++fingerprintSeqRef.current;
    void prepareAndUpdate(next, nextLaunch.draftKey, seq);
  }, [currentDraftScope, draftCache, prepareAndUpdate]);

  useEffect(() => {
    const schedule = () => {
      if (scanTimerRef.current !== null) return;
      scanTimerRef.current = window.setTimeout(() => {
        scanTimerRef.current = null;
        scanNow();
      }, 100);
    };

    const nodeCouldAffectLightbox = (node: Node): boolean => {
      if (!(node instanceof Element)) return false;
      if (isOwnMarkupNode(node)) return false;
      if (
        node.matches(DIALOG_SELECTOR) ||
        node.tagName === "IMG" ||
        node.hasAttribute("data-bb-portaled-overlay")
      ) {
        return true;
      }
      if (node.firstElementChild === null) return false;
      return Boolean(
        node.querySelector(
          `${DIALOG_SELECTOR}, [data-bb-portaled-overlay], img`,
        ),
      );
    };

    const mutationCouldAffectLightbox = (mutation: MutationRecord): boolean => {
      if (isIgnorableMutation(mutation)) return false;
      if (mutation.type !== "childList") return true;
      const activeDialog = activeRef.current?.dialog;
      if (activeDialog && mutation.removedNodes.length > 0) {
        for (const removed of mutation.removedNodes) {
          if (removed === activeDialog || removed.contains(activeDialog)) {
            return true;
          }
        }
      }
      for (const added of mutation.addedNodes) {
        if (nodeCouldAffectLightbox(added)) return true;
      }
      if (activeDialog && mutation.target instanceof Element) {
        if (
          mutation.target === activeDialog ||
          activeDialog.contains(mutation.target)
        ) {
          return true;
        }
      }
      return false;
    };

    scanNow();
    const observer = new MutationObserver((mutations) => {
      if (!mutations.some(mutationCouldAffectLightbox)) return;
      schedule();
    });
    // isIgnorableMutation only inspects DIALOG_SELECTOR / img / portaled overlay
    // attributes; watching class/style/hidden globally triggers work on every
    // streaming animation frame.
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "aria-modal", "src"],
    });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      if (scanTimerRef.current !== null) {
        window.clearTimeout(scanTimerRef.current);
        scanTimerRef.current = null;
      }
      try {
        flushRef.current?.();
      } catch {
        // Ignore teardown errors.
      }
    };
  }, [scanNow]);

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

  const saveAnnotation = useCallback(
    async (
      input: SaveMarkupAnnotationInput,
    ): Promise<ImageAnnotationAsset> => {
      const launched = launchRef.current;
      const fp = launched?.fingerprintResult?.fingerprint ?? null;
      const pid = launched?.projectId ?? null;
      const tid = launched?.threadId ?? null;
      if (
        !launched ||
        !fp ||
        !pid ||
        projectIdRef.current !== pid ||
        threadIdRef.current !== tid
      ) {
        throw new Error("图片上下文已变化，无法保存标注");
      }
      return rpcRef.current.call("saveAnnotation", {
        projectId: pid,
        threadId: tid,
        fingerprint: fp,
        sourceKind: launched.fingerprintResult?.context.sourceKind ?? "unknown",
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
      const launched = launchRef.current;
      const fp = launched?.fingerprintResult?.fingerprint ?? null;
      const pid = launched?.projectId ?? null;
      const tid = launched?.threadId ?? null;
      if (
        !launched ||
        !fp ||
        !pid ||
        projectIdRef.current !== pid ||
        threadIdRef.current !== tid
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
        targetFingerprint: fp,
        ...(input.targetScope ? { targetScope: input.targetScope } : {}),
        sourceKind: launched.fingerprintResult?.context.sourceKind ?? "unknown",
        ...(input.expectedRevision !== undefined
          ? { expectedRevision: input.expectedRevision }
          : {}),
      });
    },
    [],
  );

  const handleSaved = useCallback((asset: ImageAnnotationAsset | null) => {
    if (!asset) return;
    setLaunch((prev) =>
      prev
        ? {
            ...prev,
            match: {
              kind: "exact",
              asset,
              hammingDistance: null,
              isCrossThread: false,
              reason: "已保存当前图片标注",
            },
            draft: null,
          }
        : prev,
    );
  }, []);

  if (!launch) return null;

  return (
    <InPlaceMarkupOverlay
      key={launch.src}
      pluginId={pluginId}
      launch={launch}
      activeComposer={activeComposer}
      draftCache={draftCache}
      uploadAttachment={uploadAttachment}
      saveAnnotation={saveAnnotation}
      migrateAnnotation={migrateAnnotation}
      onSaved={handleSaved}
      flushRef={flushRef}
    />
  );
}
