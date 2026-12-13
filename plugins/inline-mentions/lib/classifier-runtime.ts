import { classifyMentionPillDetails, detectMentionSurface } from "./classify.ts";

const PILL_SELECTOR = ".prompt-mention-pill";
const ATTR_KIND = "data-im-kind";
const ATTR_ICON = "data-im-icon";
const ATTR_SURFACE = "data-im-surface";
const ATTR_CUSTOM_ICON = "data-im-has-custom-icon";
const ATTR_INTERACTIVE = "data-im-interactive";

function setAttrIfChanged(el: Element, name: string, value: string | null): void {
  const current = el.getAttribute(name);
  if (value === null) {
    if (current !== null) el.removeAttribute(name);
    return;
  }
  if (current !== value) {
    el.setAttribute(name, value);
  }
}

export function stampMentionPill(el: Element): void {
  const iconEl = el.querySelector(":scope > [data-icon-root], :scope > svg");
  const iconName = iconEl?.getAttribute("data-icon") ?? null;
  const hasCustomIcon = Boolean(
    el.querySelector(":scope > [data-plugin-icon-asset]"),
  );

  const { category, icon } = classifyMentionPillDetails({
    resourceJson: el.getAttribute("data-prompt-mention-resource"),
    serializedText: el.getAttribute("data-prompt-mention-serialized-text"),
    iconName,
    title: el.getAttribute("title"),
    textContent: el.textContent,
  });

  const surface = detectMentionSurface(el);
  const tag = el.tagName.toLowerCase();
  const role = el.getAttribute("role");
  const classAttr = el.getAttribute("class") ?? "";
  const isInteractive =
    tag === "a" ||
    tag === "button" ||
    role === "link" ||
    role === "button" ||
    classAttr.includes("cursor-pointer");

  setAttrIfChanged(el, ATTR_KIND, category);
  setAttrIfChanged(el, ATTR_ICON, icon);
  setAttrIfChanged(el, ATTR_SURFACE, surface);
  setAttrIfChanged(el, ATTR_CUSTOM_ICON, hasCustomIcon ? "true" : null);
  setAttrIfChanged(el, ATTR_INTERACTIVE, isInteractive ? "true" : null);
}

export function clearMentionPillMarks(root: ParentNode): void {
  const marked = root.querySelectorAll(
    `[${ATTR_KIND}], [${ATTR_ICON}], [${ATTR_SURFACE}], [${ATTR_CUSTOM_ICON}], [${ATTR_INTERACTIVE}]`,
  );
  for (const el of marked) {
    el.removeAttribute(ATTR_KIND);
    el.removeAttribute(ATTR_ICON);
    el.removeAttribute(ATTR_SURFACE);
    el.removeAttribute(ATTR_CUSTOM_ICON);
    el.removeAttribute(ATTR_INTERACTIVE);
  }
}

export interface ClassifierMountOptions {
  root?: Element | null;
  signal?: AbortSignal;
}

export function mountMentionClassifier(
  options: ClassifierMountOptions = {},
): () => void {
  if (typeof document === "undefined") return () => undefined;
  const root = options.root ?? document.body ?? document.documentElement;
  if (!root) return () => undefined;

  let disposed = false;
  let flushScheduled = false;
  const pending = new Set<Element>();

  const flush = () => {
    flushScheduled = false;
    if (disposed) {
      pending.clear();
      return;
    }
    for (const el of pending) {
      if (el.isConnected && el.classList.contains("prompt-mention-pill")) {
        stampMentionPill(el);
      }
    }
    pending.clear();
  };

  const enqueue = (el: Element) => {
    pending.add(el);
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(flush);
    }
  };

  const scanSubtree = (node: Element) => {
    if (node.classList.contains("prompt-mention-pill")) {
      stampMentionPill(node);
    }
    const pills = node.querySelectorAll(PILL_SELECTOR);
    for (const pill of pills) {
      stampMentionPill(pill);
    }
  };

  scanSubtree(root);

  const observer = new MutationObserver((mutations) => {
    if (disposed) return;
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (mutation.target instanceof Element) {
          const target = mutation.target;
          if (target.classList.contains("prompt-mention-pill")) {
            enqueue(target);
          } else if (
            mutation.attributeName === "data-plugin-icon-asset" &&
            target.parentElement?.classList.contains("prompt-mention-pill")
          ) {
            enqueue(target.parentElement);
          }
        }
        continue;
      }

      if (mutation.type === "childList") {
        if (
          mutation.target instanceof Element &&
          mutation.target.classList.contains("prompt-mention-pill")
        ) {
          enqueue(mutation.target);
        }
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.classList.contains("prompt-mention-pill")) {
            enqueue(node);
          } else if (node.firstElementChild !== null) {
            const nested = node.querySelectorAll(PILL_SELECTOR);
            for (const pill of nested) {
              enqueue(pill);
            }
          }
        }
      }
    }
  });

  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "data-prompt-mention-resource",
      "data-prompt-mention-serialized-text",
      "data-plugin-icon-asset",
      "title",
      "class",
    ],
  });

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    pending.clear();
    clearMentionPillMarks(root);
  };

  if (options.signal) {
    if (options.signal.aborted) {
      cleanup();
    } else {
      options.signal.addEventListener("abort", cleanup, { once: true });
    }
  }

  return cleanup;
}
