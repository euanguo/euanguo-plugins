import type { StewardCardPayload, StewardItemQuickOption } from "./types.ts";

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseQuickOptions(raw: unknown): StewardItemQuickOption[] {
  if (!Array.isArray(raw)) return [];
  const options: StewardItemQuickOption[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const label = asOptionalString(obj.label);
    const value = asOptionalString(obj.value) ?? label;
    if (!label || !value) continue;
    const style =
      obj.style === "primary" || obj.style === "destructive" || obj.style === "default"
        ? obj.style
        : "default";
    options.push({
      id: asOptionalString(obj.id) ?? `opt_${i}`,
      label,
      value,
      style,
    });
  }
  return options;
}

/** Parse a fenced ```` ```steward-card ```` JSON block without runtime zod. */
export function parseStewardCardFence(code: string): StewardCardPayload | null {
  try {
    const parsed: unknown = JSON.parse(code);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const title = asOptionalString(obj.title);
    if (!title) return null;
    return {
      kind: asOptionalString(obj.kind),
      title,
      summary: asOptionalString(obj.summary),
      status: asOptionalString(obj.status),
      itemUid: asOptionalString(obj.itemUid),
      actions: parseQuickOptions(obj.actions),
    };
  } catch {
    return null;
  }
}

/** Parse a leaf `::steward-card{...}` directive's attribute map without runtime zod. */
export function parseStewardCardDirective(
  attributes: Readonly<Record<string, string>>,
): StewardCardPayload | null {
  const title = asOptionalString(attributes.title);
  if (!title) return null;
  return {
    kind: asOptionalString(attributes.kind),
    title,
    summary: asOptionalString(attributes.summary),
    status: asOptionalString(attributes.status),
    itemUid: asOptionalString(attributes.itemUid ?? attributes.item),
    actions: [],
  };
}
