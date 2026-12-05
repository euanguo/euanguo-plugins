const activeTargets = new Map<string, HTMLElement>();
const activeDetachers = new Map<string, () => void>();

/** Clears the active drag insertion indicator for `channel`. */
export function clearDropIndicator(channel: string): void {
  activeDetachers.get(channel)?.();
  activeDetachers.delete(channel);
  const current = activeTargets.get(channel);
  if (current !== undefined) {
    current.removeAttribute("data-harbor-drop-position");
    current.style.boxShadow = "";
    activeTargets.delete(channel);
  }
}

/**
 * Shows a before/after primary edge line on a drag-over target element and
 * automatically clears it when the pointer leaves or the drag ends.
 */
export function setDropIndicator(
  channel: string,
  element: HTMLElement,
  position: "before" | "after",
): void {
  const existing = activeTargets.get(channel);
  if (existing !== element) {
    clearDropIndicator(channel);
    activeTargets.set(channel, element);
    const onDragLeave = (leaveEvent: globalThis.DragEvent) => {
      if (leaveEvent.relatedTarget instanceof Node && element.contains(leaveEvent.relatedTarget)) {
        return;
      }
      clearDropIndicator(channel);
    };
    const onFinish = () => clearDropIndicator(channel);
    element.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onFinish, { once: true });
    window.addEventListener("dragend", onFinish, { once: true });
    activeDetachers.set(channel, () => {
      element.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onFinish);
      window.removeEventListener("dragend", onFinish);
    });
  }
  element.setAttribute("data-harbor-drop-position", position);
  element.style.boxShadow =
    position === "before" ? "inset 0 2px 0 0 var(--primary)" : "inset 0 -2px 0 0 var(--primary)";
}

/** Resolves whether a pointer Y coordinate falls in the upper or lower half of `element`. */
export function dropEdgePosition(element: Element, clientY: number): "before" | "after" {
  const bounds = element.getBoundingClientRect();
  return clientY >= bounds.top + bounds.height / 2 ? "after" : "before";
}

function parseDragPayload<K extends string>(
  raw: string,
  maxLength: number,
  keys: readonly K[],
): Record<K, string> | null {
  if (raw.length === 0 || raw.length > maxLength) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const out = {} as Record<K, string>;
    for (const key of keys) {
      const value = (parsed as Record<string, unknown>)[key];
      if (typeof value !== "string") return null;
      out[key] = value;
    }
    return out;
  } catch {
    return null;
  }
}

export function parseDraggedFamily(raw: string): { projectId: string; rootId: string } | null {
  return parseDragPayload(raw, 1_000, ["projectId", "rootId"]);
}

export function parseDraggedProject(raw: string): { projectId: string } | null {
  return parseDragPayload(raw, 500, ["projectId"]);
}

export function parseDraggedWorkspace(
  raw: string,
): { projectId: string; workspaceKey: string } | null {
  return parseDragPayload(raw, 500, ["projectId", "workspaceKey"]);
}
