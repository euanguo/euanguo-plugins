import {
  classifyMentionMenuRowHints,
  classifyMentionPillDetails,
  extractSkillNameFromPill,
  inspectMentionAncestors,
  isNativeMentionIconName,
} from "./classify.ts";
import { SKILL_ICONS_STORAGE_KEY } from "./constants.ts";
import { serializeSvgElementToMaskUrl, toSafeCssMaskUrl } from "./icons.ts";

const PILL_CLASS_NAME = "prompt-mention-pill";
const MENU_CLASS_NAME = "@container/mention-menu";
const MENU_CONTAINER_SELECTOR = '[class~="@container/mention-menu"]';
const PREVIEW_ROOT_SELECTOR = "[data-im-preview-root]";

const ATTR_KIND = "data-im-kind";
const ATTR_ICON = "data-im-icon";
const ATTR_SURFACE = "data-im-surface";
const ATTR_CUSTOM_ICON = "data-im-has-custom-icon";
const ATTR_INTERACTIVE = "data-im-interactive";
const ATTR_SKILL_NAME = "data-im-skill-name";
const ATTR_CUSTOM_SKILL_ICON = "data-im-custom-skill-icon";

const ATTR_MENU_KIND = "data-im-menu-kind";
const ATTR_MENU_ICON = "data-im-menu-icon";
const ATTR_MENU_PRESERVE = "data-im-menu-preserve-icon";

const CSS_CUSTOM_ICON_VAR = "--im-custom-icon";
const MAX_CACHED_SKILL_ICONS = 200;
const MAX_CACHED_MASK_URL_CHARS = 8192;

export interface SkillIconRegistry {
  get(skillName: string): string | null;
  set(skillName: string, maskUrl: string): boolean;
  clear(): void;
}

function isValidCachedMaskUrl(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_CACHED_MASK_URL_CHARS &&
    value.startsWith('url("') &&
    value.endsWith('")')
  );
}

export function createSkillIconRegistry(options?: {
  persist?: boolean;
}): SkillIconRegistry {
  const persist = options?.persist ?? true;
  const map = new Map<string, string>();

  if (persist && typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(SKILL_ICONS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            const key = k.trim().toLowerCase();
            if (!key || !isValidCachedMaskUrl(v)) continue;
            map.set(key, v);
            if (map.size >= MAX_CACHED_SKILL_ICONS) break;
          }
        }
      }
    } catch {
      // Ignore corrupt cache; menu observation repopulates it cleanly.
    }
  }

  const flushStorage = () => {
    if (!persist || typeof localStorage === "undefined") return;
    try {
      const payload = Object.fromEntries(map.entries());
      localStorage.setItem(SKILL_ICONS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Restricted storage or quota reached.
    }
  };

  return {
    get(skillName: string): string | null {
      const key = skillName.trim().toLowerCase();
      return key ? (map.get(key) ?? null) : null;
    },
    set(skillName: string, maskUrl: string): boolean {
      const key = skillName.trim().toLowerCase();
      if (!key || !isValidCachedMaskUrl(maskUrl)) return false;
      if (map.get(key) === maskUrl) return false;
      if (map.has(key)) {
        map.delete(key);
      } else if (map.size >= MAX_CACHED_SKILL_ICONS) {
        const oldestKey = map.keys().next().value;
        if (oldestKey !== undefined) map.delete(oldestKey);
      }
      map.set(key, maskUrl);
      flushStorage();
      return true;
    },
    clear(): void {
      map.clear();
    },
  };
}

let sharedSkillRegistry: SkillIconRegistry | null = null;
function getDefaultSkillRegistry(): SkillIconRegistry {
  sharedSkillRegistry ??= createSkillIconRegistry();
  return sharedSkillRegistry;
}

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

function setCssVarIfChanged(el: Element, prop: string, value: string | null): void {
  const style = (el as { style?: CSSStyleDeclaration }).style;
  if (!style) return;
  const current = style.getPropertyValue(prop);
  if (value === null) {
    if (current) style.removeProperty(prop);
    return;
  }
  if (current !== value) {
    style.setProperty(prop, value);
  }
}

function findMenuGroupLabel(buttonEl: Element): string | null {
  let cursor = buttonEl.parentElement;
  for (let depth = 0; depth < 4 && cursor; depth += 1) {
    if (cursor.classList.contains(MENU_CLASS_NAME)) break;
    const prev = cursor.previousElementSibling;
    if (prev && prev.classList.contains("sticky")) {
      const labelSpan = prev.querySelector("span > span");
      const text = (labelSpan?.textContent ?? prev.textContent ?? "").trim();
      if (text) return text;
    }
    cursor = cursor.parentElement;
  }
  return null;
}

/**
 * BB renders icons registered via `app.experimental_icons.register({ name, component })`
 * as `<span data-icon="..." data-icon-root=""><svg class="size-full">...</svg></span>`
 * (without `data-plugin-icon-asset`), whereas built-in icons render a direct `<svg data-icon-root>`.
 */
function isComponentRegisteredIconEl(el: Element): boolean {
  return (
    el.hasAttribute("data-icon-root") &&
    el.tagName.toLowerCase() !== "svg" &&
    !el.hasAttribute("data-plugin-icon-asset") &&
    el.firstElementChild !== null
  );
}

function extractLeadingPluginIconMaskUrl(iconEl: Element): string | null {
  const assetUrl = iconEl.getAttribute("data-plugin-icon-asset");
  if (assetUrl) {
    return toSafeCssMaskUrl(assetUrl);
  }
  if (iconEl.tagName.toLowerCase() === "svg") {
    return serializeSvgElementToMaskUrl(iconEl);
  }
  if (isComponentRegisteredIconEl(iconEl)) {
    const innerSvg = iconEl.querySelector("svg");
    if (innerSvg) {
      return serializeSvgElementToMaskUrl(innerSvg);
    }
  }
  return null;
}

function clearSingleMenuRowMarks(el: Element): void {
  setAttrIfChanged(el, ATTR_MENU_KIND, null);
  setAttrIfChanged(el, ATTR_MENU_ICON, null);
  setAttrIfChanged(el, ATTR_MENU_PRESERVE, null);
}

export function stampMentionPill(
  el: Element,
  skillRegistry: SkillIconRegistry = getDefaultSkillRegistry(),
): void {
  const { inPreviewRoot, surface } = inspectMentionAncestors(el);
  if (inPreviewRoot) return;

  // Read direct children via DOM properties instead of two CSS :scope queries.
  let iconEl: Element | null = null;
  let hasCustomIcon = false;
  for (const child of el.children) {
    const childTag = child.tagName.toLowerCase();
    if (
      child.hasAttribute("data-plugin-icon-asset") ||
      childTag === "img" ||
      isComponentRegisteredIconEl(child)
    ) {
      hasCustomIcon = true;
    }
    if (
      !iconEl &&
      (child.hasAttribute("data-icon-root") ||
        childTag === "svg" ||
        childTag === "img")
    ) {
      iconEl = child;
    }
  }
  const iconName = iconEl?.getAttribute("data-icon") ?? null;

  const resourceJson = el.getAttribute("data-prompt-mention-resource");
  const serializedText = el.getAttribute("data-prompt-mention-serialized-text");

  const { category, icon } = classifyMentionPillDetails({
    resourceJson,
    serializedText,
    iconName,
    title: el.getAttribute("title"),
    textContent: el.textContent,
  });

  if (
    !hasCustomIcon &&
    category === "plugin" &&
    iconEl &&
    iconName &&
    !isNativeMentionIconName(iconName)
  ) {
    hasCustomIcon = true;
  }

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

  if (category === "skill" && !hasCustomIcon) {
    const skillName = extractSkillNameFromPill({
      resourceJson,
      serializedText,
      textContent: el.textContent,
    });
    setAttrIfChanged(el, ATTR_SKILL_NAME, skillName);
    const learnedMask = skillName ? skillRegistry.get(skillName) : null;
    setAttrIfChanged(el, ATTR_CUSTOM_SKILL_ICON, learnedMask ? "true" : null);
    setCssVarIfChanged(el, CSS_CUSTOM_ICON_VAR, learnedMask);
  } else {
    setAttrIfChanged(el, ATTR_SKILL_NAME, null);
    setAttrIfChanged(el, ATTR_CUSTOM_SKILL_ICON, null);
    setCssVarIfChanged(el, CSS_CUSTOM_ICON_VAR, null);
  }
}

/**
 * Classify a row inside BB's `@container/mention-menu` (`/` or `@` popup).
 * Returns the skill name if a plugin-contributed skill icon was newly cached.
 */
export function stampMentionMenuRow(
  buttonEl: Element,
  skillRegistry: SkillIconRegistry = getDefaultSkillRegistry(),
): string | null {
  if (buttonEl.closest(PREVIEW_ROOT_SELECTOR)) return null;
  if (!buttonEl.closest(MENU_CONTAINER_SELECTOR)) {
    clearSingleMenuRowMarks(buttonEl);
    return null;
  }

  let layoutRow: Element | null = null;
  for (const child of buttonEl.children) {
    if (child.tagName.toLowerCase() === "div") {
      layoutRow = child;
      break;
    }
  }
  const iconEl = layoutRow?.firstElementChild ?? null;
  if (!iconEl) {
    clearSingleMenuRowMarks(buttonEl);
    return null;
  }

  const iconTag = iconEl.tagName.toLowerCase();
  const hasIconNode =
    iconEl.hasAttribute("data-icon-root") ||
    iconTag === "svg" ||
    iconTag === "img";
  if (!hasIconNode) {
    clearSingleMenuRowMarks(buttonEl);
    return null;
  }

  const groupLabel = findMenuGroupLabel(buttonEl);
  const primaryText = iconEl.nextElementSibling?.textContent?.trim() ?? "";
  const iconName = iconEl.getAttribute("data-icon");
  const hasPluginAsset = iconEl.hasAttribute("data-plugin-icon-asset");
  const hasCustomComponentIcon = isComponentRegisteredIconEl(iconEl);

  const classified = classifyMentionMenuRowHints({
    groupLabel,
    title: buttonEl.getAttribute("title"),
    primaryText,
    iconName,
    hasPluginAsset,
    hasCustomComponentIcon,
    isSvg: iconTag === "svg",
    isImg: iconTag === "img",
  });

  if (!classified) {
    clearSingleMenuRowMarks(buttonEl);
    return null;
  }

  setAttrIfChanged(buttonEl, ATTR_MENU_KIND, classified.category);
  setAttrIfChanged(buttonEl, ATTR_MENU_ICON, classified.icon);
  setAttrIfChanged(
    buttonEl,
    ATTR_MENU_PRESERVE,
    classified.preserveIcon ? "true" : null,
  );

  if (classified.learnSkillName) {
    const maskUrl = extractLeadingPluginIconMaskUrl(iconEl);
    if (maskUrl && skillRegistry.set(classified.learnSkillName, maskUrl)) {
      return classified.learnSkillName;
    }
  }
  return null;
}

export function clearMentionPillMarks(root: ParentNode): void {
  const markedPills = root.querySelectorAll(
    `[${ATTR_KIND}], [${ATTR_ICON}], [${ATTR_SURFACE}], [${ATTR_CUSTOM_ICON}], [${ATTR_INTERACTIVE}], [${ATTR_SKILL_NAME}], [${ATTR_CUSTOM_SKILL_ICON}]`,
  );
  for (const el of markedPills) {
    if (el.closest(PREVIEW_ROOT_SELECTOR)) continue;
    el.removeAttribute(ATTR_KIND);
    el.removeAttribute(ATTR_ICON);
    el.removeAttribute(ATTR_SURFACE);
    el.removeAttribute(ATTR_CUSTOM_ICON);
    el.removeAttribute(ATTR_INTERACTIVE);
    el.removeAttribute(ATTR_SKILL_NAME);
    el.removeAttribute(ATTR_CUSTOM_SKILL_ICON);
    setCssVarIfChanged(el, CSS_CUSTOM_ICON_VAR, null);
  }

  const markedMenuRows = root.querySelectorAll(
    `[${ATTR_MENU_KIND}], [${ATTR_MENU_ICON}], [${ATTR_MENU_PRESERVE}]`,
  );
  for (const el of markedMenuRows) {
    if (el.closest(PREVIEW_ROOT_SELECTOR)) continue;
    clearSingleMenuRowMarks(el);
  }
}

export interface ClassifierMountOptions {
  root?: Element | null;
  signal?: AbortSignal;
  skillRegistry?: SkillIconRegistry;
}

export function mountMentionClassifier(
  options: ClassifierMountOptions = {},
): () => void {
  if (typeof document === "undefined") return () => undefined;
  const root = options.root ?? document.body ?? document.documentElement;
  if (!root) return () => undefined;

  const skillRegistry = options.skillRegistry ?? getDefaultSkillRegistry();
  let disposed = false;
  let flushScheduled = false;
  const pendingPills = new Set<Element>();
  const pendingMenuButtons = new Set<Element>();
  // Keep text/icon observers strictly scoped to open popup menus so streaming chat tokens incur zero characterData work.
  const menuObservers = new Map<Element, MutationObserver>();

  const restampMatchingSkillPills = (learnedNames: Set<string>) => {
    if (learnedNames.size === 0) return;
    const pills = root.getElementsByClassName(PILL_CLASS_NAME);
    for (const pill of pills) {
      if (pill.getAttribute(ATTR_KIND) !== "skill") continue;
      const name = pill.getAttribute(ATTR_SKILL_NAME);
      if (name && learnedNames.has(name)) {
        stampMentionPill(pill, skillRegistry);
      }
    }
  };

  const flush = () => {
    flushScheduled = false;
    if (disposed) {
      pendingPills.clear();
      pendingMenuButtons.clear();
      return;
    }

    const newlyLearned = new Set<string>();
    for (const btn of pendingMenuButtons) {
      if (btn.isConnected) {
        const learned = stampMentionMenuRow(btn, skillRegistry);
        if (learned) newlyLearned.add(learned);
      }
    }
    pendingMenuButtons.clear();

    for (const el of pendingPills) {
      if (el.isConnected && el.classList.contains(PILL_CLASS_NAME)) {
        stampMentionPill(el, skillRegistry);
      }
    }
    pendingPills.clear();

    if (newlyLearned.size > 0) {
      restampMatchingSkillPills(newlyLearned);
    }
  };

  const scheduleFlush = () => {
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(flush);
    }
  };

  const enqueuePill = (el: Element) => {
    pendingPills.add(el);
    scheduleFlush();
  };

  const enqueueMenuButton = (el: Element) => {
    pendingMenuButtons.add(el);
    scheduleFlush();
  };

  const detachDisconnectedMenus = () => {
    for (const [menuEl, obs] of menuObservers) {
      if (!menuEl.isConnected) {
        obs.disconnect();
        menuObservers.delete(menuEl);
      }
    }
  };

  const attachMenuObserver = (menuEl: Element) => {
    if (
      disposed ||
      menuObservers.has(menuEl) ||
      menuEl.closest(PREVIEW_ROOT_SELECTOR)
    ) {
      return;
    }

    const learned = new Set<string>();
    const buttons = menuEl.getElementsByTagName("button");
    for (const btn of buttons) {
      if (btn.getAttribute("type") === "button") {
        const name = stampMentionMenuRow(btn, skillRegistry);
        if (name) learned.add(name);
      }
    }
    if (learned.size > 0) {
      restampMatchingSkillPills(learned);
    }

    const menuObserver = new MutationObserver((mutations) => {
      if (disposed) return;
      for (const mutation of mutations) {
        if (mutation.type === "attributes" && mutation.target instanceof Element) {
          const btn = mutation.target.closest('button[type="button"]');
          if (btn) enqueueMenuButton(btn);
          continue;
        }
        if (mutation.type === "characterData") {
          const btn = mutation.target.parentElement?.closest('button[type="button"]');
          if (btn) enqueueMenuButton(btn);
          continue;
        }
        if (mutation.type === "childList") {
          if (mutation.target instanceof Element) {
            const btn = mutation.target.closest('button[type="button"]');
            if (btn) enqueueMenuButton(btn);
          }
          for (const added of mutation.addedNodes) {
            if (!(added instanceof Element)) continue;
            if (added.tagName.toLowerCase() === "button") {
              if (added.getAttribute("type") === "button") enqueueMenuButton(added);
            } else if (added.firstElementChild !== null) {
              const nestedBtns = added.getElementsByTagName("button");
              for (const btn of nestedBtns) {
                if (btn.getAttribute("type") === "button") enqueueMenuButton(btn);
              }
            }
          }
        }
      }
    });

    menuObserver.observe(menuEl, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["title", "data-icon", "data-plugin-icon-asset"],
    });
    menuObservers.set(menuEl, menuObserver);
  };

  const scanSubtree = (node: Element) => {
    if (node.closest(PREVIEW_ROOT_SELECTOR)) return;

    if (node.classList.contains(MENU_CLASS_NAME)) {
      attachMenuObserver(node);
    } else {
      const menus = node.getElementsByClassName(MENU_CLASS_NAME);
      for (const menu of menus) {
        attachMenuObserver(menu);
      }
    }

    if (node.classList.contains(PILL_CLASS_NAME)) {
      stampMentionPill(node, skillRegistry);
    }
    const pills = node.getElementsByClassName(PILL_CLASS_NAME);
    for (const pill of pills) {
      stampMentionPill(pill, skillRegistry);
    }
  };

  scanSubtree(root);

  const rootObserver = new MutationObserver((mutations) => {
    if (disposed) return;
    let shouldPruneMenus = false;

    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (mutation.target instanceof Element) {
          const target = mutation.target;
          if (target.classList.contains(PILL_CLASS_NAME)) {
            enqueuePill(target);
          } else if (
            (mutation.attributeName === "data-plugin-icon-asset" ||
              mutation.attributeName === "data-icon") &&
            target.parentElement?.classList.contains(PILL_CLASS_NAME)
          ) {
            enqueuePill(target.parentElement);
          }
        }
        continue;
      }

      if (mutation.type === "childList") {
        if (menuObservers.size > 0 && mutation.removedNodes.length > 0) {
          shouldPruneMenus = true;
        }
        if (mutation.target instanceof Element) {
          if (mutation.target.classList.contains(PILL_CLASS_NAME)) {
            enqueuePill(mutation.target);
          } else if (
            mutation.target.hasAttribute("data-icon-root") &&
            mutation.target.parentElement?.classList.contains(PILL_CLASS_NAME)
          ) {
            enqueuePill(mutation.target.parentElement);
          }
        }
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          // Leaf fast-path: skip syntax-highlighting / plain text spans in O(1).
          if (node.firstElementChild === null) {
            if (node.classList.contains(PILL_CLASS_NAME)) {
              enqueuePill(node);
            }
            continue;
          }
          if (node.classList.contains(PILL_CLASS_NAME)) {
            enqueuePill(node);
          } else {
            const nested = node.getElementsByClassName(PILL_CLASS_NAME);
            for (const pill of nested) {
              enqueuePill(pill);
            }
          }
          if (node.classList.contains(MENU_CLASS_NAME)) {
            attachMenuObserver(node);
          } else {
            const menus = node.getElementsByClassName(MENU_CLASS_NAME);
            for (const menu of menus) {
              attachMenuObserver(menu);
            }
          }
        }
      }
    }

    if (shouldPruneMenus) {
      detachDisconnectedMenus();
    }
  });

  rootObserver.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "data-prompt-mention-resource",
      "data-prompt-mention-serialized-text",
      "data-plugin-icon-asset",
      "data-icon",
      "role",
      "title",
    ],
  });

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    rootObserver.disconnect();
    for (const obs of menuObservers.values()) {
      obs.disconnect();
    }
    menuObservers.clear();
    pendingPills.clear();
    pendingMenuButtons.clear();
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
